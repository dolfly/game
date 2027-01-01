// 根导航页部署布局冒烟（DO-901 增量，TO 编写，独立于开发单测 qa/nav.test.mjs）。
//
// 开发单测做结构断言（href 覆盖/无外部引用）；本套件做**部署布局实测**：
// 在临时目录镜像 fnnas/game 发布布局（根 index.html + 每张卡链接指向的
// <游戏>/index.html 桩页），起 HTTP 服务，逐一跟随真实 index.html 里的链接，
// 断言每个入口在部署布局下可达。
//
// 运行：node --test qa/nav.e2e.test.mjs（无浏览器依赖）

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function extractHrefs(html) {
  return [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
}

test('导航页部署布局冒烟：镜像 fnnas/game，卡片链接全部可达', async () => {
  const navHtml = await readFile(path.join(repoRoot, 'index.html'), 'utf8');
  const hrefs = extractHrefs(navHtml);

  // 链接形态：相对路径、直达文件（不依赖目录索引）、无 scheme/绝对路径
  assert.ok(hrefs.length >= 3, `至少 3 个链接，实际 ${hrefs.length}`);
  for (const h of hrefs) {
    assert.ok(!/^[a-z][a-z0-9+.-]*:/i.test(h), `链接不得带 scheme: ${h}`);
    assert.ok(!h.startsWith('/'), `链接不得为绝对路径: ${h}`);
    assert.ok(h.endsWith('/index.html'), `链接应直达 index.html 文件（目录索引无关）: ${h}`);
  }

  // 镜像部署布局：fnnas/game/index.html + 每个链接目标一个游戏桩页
  const root = await mkdtemp(path.join(os.tmpdir(), 'nav-e2e-'));
  const gameRoot = path.join(root, 'game');
  await mkdir(gameRoot, { recursive: true });
  await writeFile(path.join(gameRoot, 'index.html'), navHtml);
  for (const h of hrefs) {
    const rel = h.replace(/^\.\//, '');
    const target = path.join(gameRoot, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `<!doctype html><html><body><canvas id="c" width="10" height="10"></canvas></body></html>`);
  }

  // 起静态服务（只服务镜像树，模拟发布面）
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.join(root, p.endsWith('/') ? p + 'index.html' : p);
    if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
    readFile(file)
      .then((buf) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(buf); })
      .catch(() => { res.writeHead(404); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });

  try {
    // 根入口可达，且就是导航页
    const nav = await get('/game/');
    assert.equal(nav.status, 200);
    assert.ok(nav.body.includes('3D') && nav.body.includes('card'), '根页应为导航页');

    // 逐一跟随卡片链接（按部署布局解析相对路径）
    for (const h of hrefs) {
      const target = new URL(h, 'http://localhost/game/').pathname;
      const r = await get(target);
      assert.equal(r.status, 200, `${h} -> ${target} 应可达`);
      assert.ok(r.body.includes('<canvas'), `${target} 应为游戏页（含 canvas）`);
    }
  } finally {
    server.close();
  }
});
