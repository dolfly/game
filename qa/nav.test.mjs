import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// 根导航页 index.html 的结构完整性 + 链接完整性单测（无浏览器依赖）
const here = dirname(fileURLToPath(import.meta.url));
const navHtml = resolve(here, '..', 'index.html');

// 与 README「三个游戏」一致的三款游戏目录
const GAMES = ['pelican-bike', 'cf-transport-ship', 'qq-speed'];

function readNav() {
  return readFileSync(navHtml, 'utf8');
}

function extractHrefs(html) {
  return [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
}

function extractSrcs(html) {
  return [...html.matchAll(/\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
}

test('根导航页 index.html 存在且为完整 HTML 文档', () => {
  const html = readNav();
  assert.ok(/<!doctype html>/i.test(html), '应有 doctype');
  assert.ok(html.includes('<html'), '应有 <html>');
  assert.ok(html.includes('</html>'), '应有 </html>');
  assert.ok(html.includes('<body'), '应有 <body>');
  assert.ok(html.includes('<meta charset="utf-8"'), '应声明 utf-8 编码');
});

test('导航页以相对路径覆盖三款游戏（指向 <game>/index.html）', () => {
  const html = readNav();
  const hrefs = extractHrefs(html);
  for (const game of GAMES) {
    const target = `${game}/index.html`;
    const matched = hrefs.some((h) => h === target || h === `./${target}`);
    assert.ok(matched, `缺少指向 ${target} 的链接（现有 href: ${hrefs.join(', ') || '(无)'}）`);
  }
});

test('导航页无外部依赖（不引用 http(s) 资源、不硬编码在线地址）', () => {
  const html = readNav();
  const refs = [...extractHrefs(html), ...extractSrcs(html)];
  const externals = refs.filter((u) => /^https?:\/\//i.test(u));
  assert.deepEqual(externals, [], `发现外部引用: ${externals.join(', ')}`);
});
