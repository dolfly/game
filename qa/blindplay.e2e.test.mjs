// 盲玩质检端到端验收用例（DO-901，TO 编写，独立于开发单测 blindplay.test.mjs）。
//
// 覆盖：
//   A. CLI 全流程（子进程实跑）：正例 playable / 负例 unplayable / 退出码 0/1/2
//   B. 验收标准 1：判定 JSON 含 verdict + 逐条命中/未命中理由
//   C. 验收标准 2：digest 绑定 —— 产物变更后 --previous 报「判定作废」
//   D. 三层隔离：单文件服务对穿越/大小写/查询串/非 GET 方法的活边界
//   E. 交互期 console.error 修复回归：交互后才出现的非资源 console.error 翻转判定，
//      资源 404（Failed to load resource）只落 stderr 不翻判定（5d7cfa6 修复，DO-901）。
//
// 运行：node --test qa/blindplay.e2e.test.mjs
// 无可用浏览器时浏览器用例自动 skip（纯逻辑/隔离用例照常跑）。

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { access, mkdtemp, writeFile, readFile, appendFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSingleFileServer, listen } from './blindplay.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, 'blindplay.mjs');

// ---------------------------------------------------------------------------
// 环境探测：浏览器不可用则跳过浏览器用例
// ---------------------------------------------------------------------------

async function resolveChromium() {
  const candidates = [];
  if (process.env.BLINDPLAY_CHROMIUM) candidates.push(process.env.BLINDPLAY_CHROMIUM);
  try {
    const require = createRequire(import.meta.url);
    const { chromium } = require('playwright-core');
    candidates.push(chromium.executablePath());
  } catch { /* playwright-core 未装则只靠环境变量 */ }
  for (const c of candidates) {
    try { await access(c); return c; } catch { /* 下一个 */ }
  }
  return '';
}

const CHROMIUM = await resolveChromium();
const browserOpts = CHROMIUM ? {} : { skip: `无可用浏览器（设 BLINDPLAY_CHROMIUM 后启用）` };

// ---------------------------------------------------------------------------
// 夹具：临时目录里生成最小 HTML 产物
// ---------------------------------------------------------------------------

const FIXTURES = {
  // 正例：canvas + rAF 持续渲染
  'anim.html': `<!doctype html><html><body><canvas id="c" width="320" height="180"></canvas>
<script>const x=document.getElementById('c').getContext('2d');let t=0;
(function f(){x.fillRect(t%300,10,20,20);t++;requestAnimationFrame(f);})();</script></body></html>`,
  // 负例：加载即抛未捕获异常
  'throw.html': `<!doctype html><html><body><canvas id="c" width="320" height="180"></canvas>
<script>throw new Error('boom-injected');</script></body></html>`,
  // 负例：无 canvas
  'nocanvas.html': `<!doctype html><html><body><p>not a game</p></body></html>`,
  // 负例：静态 canvas（渲染一次，无动画、不响应输入）
  'static.html': `<!doctype html><html><body><canvas id="c" width="320" height="180"></canvas>
<script>document.getElementById('c').getContext('2d').fillRect(0,0,320,180);</script></body></html>`,
  // 行为记录：动画正常，但交互（点击）后才产生 console.error
  'late-console-error.html': `<!doctype html><html><body><canvas id="c" width="320" height="180"></canvas>
<script>const x=document.getElementById('c').getContext('2d');let t=0;
(function f(){x.fillRect(t%300,10,20,20);t++;requestAnimationFrame(f);})();
document.addEventListener('click',()=>console.error('late-error-after-click'));</script></body></html>`,
};

let tmp;
async function fixture(name) {
  if (!tmp) tmp = await mkdtemp(path.join(os.tmpdir(), 'blindplay-e2e-'));
  const p = path.join(tmp, name);
  await writeFile(p, FIXTURES[name]);
  return p;
}

// 子进程跑 CLI，返回 { code, json, stderr }
function runCli(args, { env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, BLINDPLAY_CHROMIUM: CHROMIUM, ...env },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      let json = null;
      try { json = JSON.parse(out); } catch { /* 非 --json 输出 */ }
      resolve({ code, json, stdout: out, stderr: err });
    });
  });
}

const FAST = ['--interval', '200']; // 夹具很小，缩短采样窗口

// ---------------------------------------------------------------------------
// A+B. 验收标准 1：能判「能不能玩」+ 逐条理由；退出码 0/1
// ---------------------------------------------------------------------------

test('E2E 正例：持续渲染的 canvas 页判 playable，exit 0，四检查全命中且理由齐全', browserOpts, async () => {
  const { code, json } = await runCli([await fixture('anim.html'), '--json', ...FAST]);
  assert.equal(code, 0);
  assert.equal(json.verdict, 'playable');
  assert.equal(json.checks.length, 4);
  assert.deepEqual(
    json.checks.map((c) => c.name),
    ['loaded', 'no_runtime_error', 'render_surface', 'interaction_feedback'],
  );
  assert.ok(json.checks.every((c) => c.pass));
  // 验收标准 1：逐条命中理由
  assert.equal(json.reasons.length, 4);
  assert.ok(json.reasons.every((r) => r.startsWith('命中：')));
  assert.match(json.digest, /^sha256:[0-9a-f]{64}$/);
});

test('E2E 负例：注入 throw 判 unplayable，exit 1，no_runtime_error 未命中', browserOpts, async () => {
  const { code, json } = await runCli([await fixture('throw.html'), '--json', ...FAST]);
  assert.equal(code, 1);
  assert.equal(json.verdict, 'unplayable');
  const c = json.checks.find((x) => x.name === 'no_runtime_error');
  assert.equal(c.pass, false);
  assert.ok(json.reasons.some((r) => r.startsWith('未命中：no_runtime_error')));
});

test('E2E 负例：无 canvas 空页判 unplayable，render_surface 未命中', browserOpts, async () => {
  const { code, json } = await runCli([await fixture('nocanvas.html'), '--json', ...FAST]);
  assert.equal(code, 1);
  assert.equal(json.checks.find((x) => x.name === 'render_surface').pass, false);
});

test('E2E 负例：静态 canvas（无动画无输入响应）判 unplayable，interaction_feedback 未命中', browserOpts, async () => {
  const { code, json } = await runCli([await fixture('static.html'), '--json', ...FAST]);
  assert.equal(code, 1);
  const c = json.checks.find((x) => x.name === 'interaction_feedback');
  assert.equal(c.pass, false);
  // 其余三条应通过——第 4 条有区分度，不是「全过/全不过」
  assert.ok(json.checks.filter((x) => x.pass).length === 3);
});

// ---------------------------------------------------------------------------
// C. 验收标准 2：digest 与产物版本绑定，产物一变判定作废
// ---------------------------------------------------------------------------

test('E2E digest 绑定：产物变更后 --previous 报 stale + 「判定作废」理由', browserOpts, async () => {
  const f = await fixture('anim.html');
  const v1file = path.join(tmp, 'v1.json');
  const r1 = await runCli([f, '--json', ...FAST]);
  assert.equal(r1.code, 0);
  await writeFile(v1file, JSON.stringify(r1.json));

  // 产物变化（追加一行注释）
  await appendFile(f, '\n<!-- v2 -->\n');
  const r2 = await runCli([f, '--json', '--previous', v1file, ...FAST]);
  assert.notEqual(r2.json.digest, r1.json.digest);
  assert.equal(r2.json.stale_from_previous, true);
  assert.ok(r2.json.reasons.some((r) => r.includes('判定作废')));
});

test('E2E digest 绑定：产物未变时 stale_from_previous=false', browserOpts, async () => {
  const f = await fixture('anim.html');
  const v1file = path.join(tmp, 'v1b.json');
  const r1 = await runCli([f, '--json', ...FAST]);
  await writeFile(v1file, JSON.stringify(r1.json));
  const r2 = await runCli([f, '--json', '--previous', v1file, ...FAST]);
  assert.equal(r2.json.digest, r1.json.digest);
  assert.equal(r2.json.stale_from_previous, false);
});

// ---------------------------------------------------------------------------
// 错误路径：退出码 2
// ---------------------------------------------------------------------------

test('E2E 错误路径：产物不存在 exit 2', async () => {
  const { code, stderr } = await runCli([path.join(os.tmpdir(), 'no-such-artifact.html'), '--json']);
  assert.equal(code, 2);
  assert.match(stderr, /产物不存在或不可读/);
});

test('E2E 错误路径：--previous 给垃圾 JSON 不崩溃', browserOpts, async () => {
  const bad = path.join(tmp, 'garbage.json');
  await writeFile(bad, 'not json{{');
  const { code, json } = await runCli([await fixture('anim.html'), '--json', '--previous', bad, ...FAST]);
  assert.equal(code, 0);
  assert.equal(json.stale_from_previous, false);
});

// ---------------------------------------------------------------------------
// D. 三层隔离活边界（开发单测之外的穿越/大小写/查询串/方法用例）
// ---------------------------------------------------------------------------

test('隔离边界：穿越/编码/大小写/查询串/方法', async () => {
  const server = createSingleFileServer('dist/index.html', Buffer.from('<html>artifact</html>'));
  await listen(server);
  const { port } = server.address();
  const hit = (p, method = 'GET') => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', () => resolve('ERR'));
    req.end();
  });
  try {
    assert.equal(await hit('/'), 200);
    assert.equal(await hit('/index.html'), 200);
    assert.equal(await hit('/?x=1'), 200, '查询串不影响唯一入口');
    assert.equal(await hit('/src/main.js'), 404);
    assert.equal(await hit('/../secret'), 404);
    assert.equal(await hit('/%2e%2e/secret'), 404);
    assert.equal(await hit('//src/main.js'), 404);
    assert.equal(await hit('/INDEX.HTML'), 404, '大小写不放宽入口');
    assert.equal(await hit('/textures/a.png'), 404);
    // 非 GET/HEAD 一律 405（5d7cfa6 起；HEAD 返回 200 空体）
    assert.equal(await hit('/', 'POST'), 405);
    assert.equal(await hit('/', 'HEAD'), 200);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// E. 已知行为记录：交互后才出现的 console.error 目前不影响判定（缺陷跟踪中）
// ---------------------------------------------------------------------------

test('回归：交互期非资源 console.error 翻判定 unplayable；资源 404 不翻（5d7cfa6 修复）', browserOpts, async () => {
  const { code, json, stderr } = await runCli([await fixture('late-console-error.html'), '--json', ...FAST]);
  assert.equal(code, 1);
  assert.equal(json.verdict, 'unplayable');
  const c = json.checks.find((x) => x.name === 'no_runtime_error');
  assert.equal(c.pass, false);
  assert.match(c.detail, /late-error-after-click/);
  // 该夹具无资源 404；翻判定的错误须落 stderr「翻判定」栏
  assert.match(stderr, /运行时错误（翻判定）:[\s\S]*late-error-after-click/);
});
