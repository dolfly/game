#!/usr/bin/env node
// 盲玩质检（blind play QA）—— 对单文件 HTML 游戏产物做「能不能玩」判定。
//
// 三件设计：
//   1. 三层隔离：不读源码、不注入游戏上下文、只暴露唯一可玩入口（dist/index.html）。
//   2. build digest 绑定：判定结果记录 sha256(产物文件)，产物一变 digest 即变，旧判定作废。
//   3. 单一物理工具面：判定只经一个无头浏览器页面（一条操作通道）完成。
//
// 产物「能玩」口径（四条全过才判 playable）：
//   - loaded              页面在限定时间内完成加载
//   - no_runtime_error    观察窗口内无未捕获 JS 异常、无 console error
//   - render_surface      存在尺寸 > 0 的 <canvas> 渲染面
//   - interaction_feedback 空闲画面持续推进，或发送一轮代表输入后画面产生变化（游戏对操作有反馈）

import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const isMain = process.argv[1] === __filename;

// ---------------------------------------------------------------------------
// 纯逻辑（无浏览器依赖，可单测）
// ---------------------------------------------------------------------------

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// 资源加载失败（favicon/404/网络）不是 JS 运行时错误，不翻转 no_runtime_error。
export function isResourceLoadError(text) {
  return /failed to load resource/i.test(text);
}

// 判定结果组装：checks 全过 -> playable，否则 unplayable；reasons 为逐条命中/未命中理由。
export function buildVerdict({ artifact, digest, checks, durationMs }) {
  const verdict = checks.every((c) => c.pass) ? 'playable' : 'unplayable';
  const reasons = checks.map((c) => (c.pass ? '命中' : '未命中') + `：${c.name} — ${c.detail}`);
  return {
    artifact,
    digest: `sha256:${digest}`,
    verdict,
    checks,
    reasons,
    duration_ms: durationMs,
    tool: { name: 'blindplay', surface: 'headless-chromium (single page, single file)' },
  };
}

// digest 绑定核验：旧判定与当前产物 digest 不一致 -> 旧判定作废。
export function isStale(previous, currentDigest) {
  if (!previous) return false;
  const prev = typeof previous.digest === 'string'
    ? previous.digest.replace(/^sha256:/, '')
    : '';
  return prev !== currentDigest;
}

export function parseArgs(argv) {
  const args = { artifact: 'dist/index.html', chromium: '', previous: '', json: false, timeout: 30000, interval: 400 };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--chromium' || a === '--browser') args.chromium = argv[++i];
    else if (a === '--previous') args.previous = argv[++i];
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '--interval') args.interval = Number(argv[++i]);
    else if (a === '--help' || a === '-h') { args.help = true; }
    else if (!a.startsWith('-')) pos.push(a);
  }
  if (pos.length) args.artifact = pos[0];
  return args;
}

export function usage() {
  return [
    '盲玩质检：对单文件 HTML 游戏产物做「能不能玩」判定（三层隔离 + digest 绑定 + 单一工具面）',
    '',
    '用法: node qa/blindplay.mjs [产物路径] [选项]',
    '',
    '  产物路径        默认 dist/index.html（游戏目录下构建产物）',
    '  --chromium <p>  指定浏览器可执行文件（或 BLINDPLAY_CHROMIUM 环境变量）',
    '  --previous <f>  旧判定 JSON；其 digest 与当前产物不一致时报「判定作废」',
    '  --timeout <ms>  页面加载超时，默认 30000（重 3D 场景软件渲染初始化可达 ~20s）',
    '  --interval <ms> 画面反馈采样间隔，默认 400',
    '  --json          仅输出判定 JSON 到 stdout',
    '',
    '退出码: 0=能玩  1=不能玩  2=工具错误(缺浏览器/产物不存在等)',
  ].join('\n');
}

// 单一物理工具面：只暴露唯一可玩入口，其余路径一律 404，非 GET/HEAD 一律 405。
export function createSingleFileServer(filePath, content) {
  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/' && url.pathname !== '/index.html') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : content);
  });
}

export function listen(server, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.removeListener('error', reject);
      resolve(server.address());
    });
  });
}

// ---------------------------------------------------------------------------
// 浏览器执行（playwright-core 动态引入，纯逻辑单测不需要浏览器）
// ---------------------------------------------------------------------------

async function resolveBrowserPath(chromium) {
  if (chromium) return chromium; // 显式 --chromium 优先
  if (process.env.BLINDPLAY_CHROMIUM) return process.env.BLINDPLAY_CHROMIUM;
  const { chromium: pwChromium } = await import('playwright-core');
  const bundled = pwChromium.executablePath();
  try {
    await access(bundled);
    return bundled;
  } catch {
    return '';
  }
}

async function runChecks(page, { interval, timeout, url }) {
  const runtimeErrors = [];   // 真正翻判定的运行时错误（pageerror + 非资源加载的 console.error）
  const resourceErrors = [];  // 资源加载失败（favicon/404/网络），仅记录不翻判定

  page.on('pageerror', (e) => runtimeErrors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (isResourceLoadError(text)) resourceErrors.push(`console.error: ${text}`);
    else runtimeErrors.push(`console.error: ${text}`);
  });

  // 1) loaded
  let loaded = false;
  let loadedDetail = '';
  try {
    await page.goto(url, { waitUntil: 'load', timeout });
    loaded = true;
    loadedDetail = '页面完成加载';
  } catch (e) {
    loadedDetail = `加载失败: ${e.message}`;
  }

  // 3) render_surface
  let surface = { width: 0, height: 0 };
  if (loaded) {
    try {
      surface = await page.evaluate(() => {
        const c = document.querySelector('canvas');
        if (!c) return { width: 0, height: 0 };
        return { width: c.width || c.clientWidth || 0, height: c.height || c.clientHeight || 0 };
      });
    } catch (e) {
      runtimeErrors.push(`surface 探测失败: ${e.message}`);
    }
  }
  const hasSurface = surface.width > 0 && surface.height > 0;

  // 4) interaction_feedback：空闲持续渲染 或 输入后画面变化（游戏对一轮操作有反馈）
  let ambient = false;
  let inputResponsive = false;
  if (loaded && hasSurface) {
    const shot = async () => sha256(await page.screenshot({ type: 'png' }));
    try {
      // 预热：让 WebGL 着色器编译完成，避免把「预热过程」误判为画面反馈
      await page.waitForTimeout(Math.min(interval * 2, 1500));
      const t0 = await shot();
      await page.waitForTimeout(interval);
      const t1 = await shot();
      ambient = t0 !== t1;
      await page.mouse.click(surface.width / 2, surface.height / 2);
      for (const key of ['w', 'ArrowUp', 'Space', 'Enter']) {
        await page.keyboard.press(key);
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(interval);
      const t2 = await shot();
      inputResponsive = t1 !== t2;
    } catch (e) {
      runtimeErrors.push(`交互采样失败: ${e.message}`);
    }
  }
  const feedback = ambient || inputResponsive;

  // 组装 checks：no_runtime_error 覆盖整个观察窗口（含交互阶段），不再晚补快照
  const checks = [
    { name: 'loaded', pass: loaded, detail: loadedDetail },
    {
      name: 'no_runtime_error',
      pass: runtimeErrors.length === 0,
      detail: runtimeErrors.length === 0
        ? '观察窗口内无未捕获 JS 异常、无非资源加载的 console error'
        : runtimeErrors[0] + (runtimeErrors.length > 1 ? `（共 ${runtimeErrors.length} 条）` : ''),
    },
    {
      name: 'render_surface',
      pass: hasSurface,
      detail: hasSurface ? `检测到 <canvas> 渲染面 ${surface.width}x${surface.height}` : '未检测到有效 <canvas> 渲染面（黑屏/未挂载）',
    },
    {
      name: 'interaction_feedback',
      pass: feedback,
      detail: feedback
        ? `画面有反馈（空闲推进=${ambient}，输入后变化=${inputResponsive}）`
        : '画面无反馈：空闲不推进，且一轮代表输入（点击+按键）后画面仍无变化',
    },
  ];

  return { checks, runtimeErrors, resourceErrors };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(usage()); process.exit(0); }

  // digest 绑定：只读产物这一版字节，先算 digest
  let buf;
  try {
    buf = await readFile(args.artifact);
  } catch (e) {
    console.error(`[blindplay] 产物不存在或不可读: ${args.artifact} (${e.message})`);
    process.exit(2);
  }
  const digest = sha256(buf);
  const artifactName = path.basename(args.artifact);

  // 单一物理工具面：仅暴露这一个文件
  const server = createSingleFileServer(args.artifact, buf);
  const addr = await listen(server);
  const url = `http://${addr.address}:${addr.port}/`;

  const started = Date.now();
  let exitCode = 0;
  try {
    const execPath = await resolveBrowserPath(args.chromium);
    if (!execPath) {
      console.error('[blindplay] 未找到可用浏览器：请用 --chromium <path> 或设置 BLINDPLAY_CHROMIUM，或 npx playwright install chromium');
      exitCode = 2;
    } else {
      const { chromium } = await import('playwright-core');
      const browser = await chromium.launch({ executablePath: execPath, headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
        const { checks, runtimeErrors, resourceErrors } = await runChecks(page, { interval: args.interval, timeout: args.timeout, url });
        const verdict = buildVerdict({ artifact: artifactName, digest, checks, durationMs: Date.now() - started });

        // digest 绑定核验：旧判定对不上当前产物 -> 作废
        let previous = null;
        if (args.previous) {
          try {
            previous = JSON.parse(await readFile(args.previous, 'utf8'));
          } catch {
            previous = null;
          }
        }
        verdict.stale_from_previous = isStale(previous, digest);
        if (verdict.stale_from_previous) {
          verdict.reasons.unshift(`判定作废：产物已变更（旧 digest ${previous.digest} -> 新 sha256:${digest}）`);
        }

        if (args.json) {
          console.log(JSON.stringify(verdict, null, 2));
        } else {
          const mark = verdict.verdict === 'playable' ? '能玩 ✓' : '不能玩 ✗';
          console.log(`判定: ${mark}  (${verdict.artifact}  digest=${verdict.digest.slice(0, 24)}…)`);
          for (const c of verdict.checks) {
            console.log(`  ${c.pass ? '✓' : '✗'} ${c.name}: ${c.detail}`);
          }
          if (verdict.stale_from_previous) console.log(`  判定作废：产物已变更（旧 digest ${previous.digest}）`);
        }
        exitCode = verdict.verdict === 'playable' ? 0 : 1;
        if (runtimeErrors.length) {
          console.error('[blindplay] 运行时错误（翻判定）:\n' + runtimeErrors.join('\n'));
        }
        if (resourceErrors.length) {
          console.error('[blindplay] 资源加载失败（不翻判定，仅记录）:\n' + resourceErrors.join('\n'));
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    server.close();
  }
  process.exit(exitCode);
}

if (isMain) {
  main().catch((e) => {
    console.error('[blindplay] 工具错误:', e && e.message ? e.message : e);
    process.exit(2);
  });
}
