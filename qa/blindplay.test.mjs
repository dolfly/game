import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  sha256,
  buildVerdict,
  isStale,
  parseArgs,
  isResourceLoadError,
  createSingleFileServer,
  listen,
} from './blindplay.mjs';

// ---- digest ----

test('sha256 与标准向量一致', () => {
  // sha256("abc") 的著名测试向量
  assert.equal(
    sha256(Buffer.from('abc', 'utf8')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('buildVerdict：全过 -> playable，命中理由齐全', () => {
  const checks = [
    { name: 'loaded', pass: true, detail: '页面完成加载' },
    { name: 'render_surface', pass: true, detail: '检测到 <canvas> 1280x720' },
  ];
  const v = buildVerdict({ artifact: 'index.html', digest: 'abc', checks, durationMs: 100 });
  assert.equal(v.verdict, 'playable');
  assert.equal(v.digest, 'sha256:abc');
  assert.equal(v.reasons.length, 2);
  assert.ok(v.reasons.every((r) => r.startsWith('命中：')));
  assert.equal(v.artifact, 'index.html');
});

test('buildVerdict：任一未过 -> unplayable，理由标注未命中', () => {
  const checks = [
    { name: 'loaded', pass: true, detail: 'ok' },
    { name: 'no_runtime_error', pass: false, detail: 'console.error: boom' },
  ];
  const v = buildVerdict({ artifact: 'index.html', digest: 'd', checks, durationMs: 0 });
  assert.equal(v.verdict, 'unplayable');
  assert.ok(v.reasons.some((r) => r.includes('no_runtime_error') && r.startsWith('未命中')));
});

// ---- digest 绑定（产物一变判定作废） ----

test('isStale：无旧判定 -> 不判作废', () => {
  assert.equal(isStale(null, 'aaa'), false);
});

test('isStale：digest 一致 -> 判定仍有效', () => {
  assert.equal(isStale({ digest: 'sha256:aaa' }, 'aaa'), false);
  assert.equal(isStale({ digest: 'aaa' }, 'aaa'), false);
});

test('isStale：digest 不一致 -> 判定作废（产物已变更）', () => {
  assert.equal(isStale({ digest: 'sha256:aaa' }, 'bbb'), true);
});

// ---- 运行时错误 vs 资源加载失败 ----

test('isResourceLoadError：favicon/资源 404 属于资源加载失败，不翻判定', () => {
  assert.equal(isResourceLoadError('Failed to load resource: the server responded with a status of 404 (Not Found)'), true);
  assert.equal(isResourceLoadError('Failed to load resource: net::ERR_CONNECTION_REFUSED'), true);
});

test('isResourceLoadError：游戏主动 console.error 是运行时错误，应翻判定', () => {
  assert.equal(isResourceLoadError('late-error-after-click'), false);
  assert.equal(isResourceLoadError('加载失败：boom'), false);
});

// ---- 参数解析 ----

test('parseArgs：默认值', () => {
  const a = parseArgs([]);
  assert.equal(a.artifact, 'dist/index.html');
  assert.equal(a.json, false);
  assert.equal(a.timeout, 30000);
  assert.equal(a.interval, 400);
});

test('parseArgs：位置参数 + 各选项', () => {
  const a = parseArgs(['cf/dist/index.html', '--json', '--chromium', '/usr/bin/chrome', '--timeout', '8000', '--previous', 'v.json']);
  assert.equal(a.artifact, 'cf/dist/index.html');
  assert.equal(a.json, true);
  assert.equal(a.chromium, '/usr/bin/chrome');
  assert.equal(a.timeout, 8000);
  assert.equal(a.previous, 'v.json');
});

// ---- 单一物理工具面：单文件 HTTP 服务 ----

function request(server, pathname) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
  });
}

test('单文件服务：/ 与 /index.html 返回产物，其余 404（隔离源码/上下文）', async () => {
  const server = createSingleFileServer('dist/index.html', Buffer.from('<html>ok</html>'));
  const addr = await listen(server);
  try {
    const root = await request(server, '/');
    assert.equal(root.status, 200);
    assert.equal(root.body, '<html>ok</html>');

    const idx = await request(server, '/index.html');
    assert.equal(idx.status, 200);

    const src = await request(server, '/src/main.js');
    assert.equal(src.status, 404);

    const assets = await request(server, '/textures/foo.png');
    assert.equal(assets.status, 404);
  } finally {
    server.close();
  }
});

test('单文件服务：非 GET/HEAD 一律 405（单一入口仅允许只读）', async () => {
  const server = createSingleFileServer('dist/index.html', Buffer.from('<html>ok</html>'));
  const addr = await listen(server);
  try {
    const { port } = server.address();
    const post = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/', method: 'POST' }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, allow: res.headers.allow, body }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(post.status, 405);
    assert.equal(post.allow, 'GET, HEAD');
  } finally {
    server.close();
  }
});
