/**
 * 一次性脚本：从 esm.sh 下载 React/ReactDOM 的 ESM 构建到 public/vendor/esm/
 * 递归跟进内部导入（绝对路径 + 相对路径），重写为本地路径，使预览完全离线可用。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const BASE = 'https://esm.sh';
const OUT_DIR = path.join(__dirname, '..', 'public', 'vendor', 'esm');

const ENTRIES = [
  '/react@18.3.1',
  '/react@18.3.1/jsx-runtime',
  '/react-dom@18.3.1',
  '/react-dom@18.3.1/client',
];

// URL 路径 -> 本地扁平文件名（'/' -> '__'，非法字符 -> '_'，保证 .mjs 后缀）
function localName(urlKey) {
  const p = urlKey.split('?')[0].replace(/^\//, '');
  let name = p.replace(/\//g, '__').replace(/[^a-zA-Z0-9@._-]/g, '_');
  if (!/\.(mjs|js)$/.test(name)) name += '.mjs';
  return name;
}

// 匹配 ESM 静态/动态导入与 re-export 的说明符
const SPEC_RE = /((?:from|import)\s*\(?\s*)["']([^"']+)["']/g;

function resolveSpec(spec, fromKey) {
  if (spec.startsWith('//') || /^[a-z]+:/i.test(spec)) return null; // 外部 URL
  if (spec.startsWith('/')) return spec;                             // 站内绝对路径
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const u = new URL(spec, BASE + fromKey);
    return u.pathname + u.search;
  }
  return null; // bare specifier
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'reactforge-vendor' } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

const seen = new Map(); // urlKey(含query) -> localName

async function processEntry(urlKey) {
  if (seen.has(urlKey)) return seen.get(urlKey);
  const name = localName(urlKey);
  seen.set(urlKey, name); // 先占位防环

  const text = await fetchText(BASE + urlKey);

  // 收集并递归下载内部依赖
  const nameMap = {};
  const inner = [];
  SPEC_RE.lastIndex = 0;
  let m;
  while ((m = SPEC_RE.exec(text))) {
    const key = resolveSpec(m[2], urlKey);
    if (key && !key.startsWith('/node/')) inner.push(key);
  }
  for (const dep of inner) {
    nameMap[dep] = await processEntry(dep);
  }

  // 重写说明符为本地绝对路径
  const rewritten = text.replace(SPEC_RE, (all, prefix, spec) => {
    const key = resolveSpec(spec, urlKey);
    const local = key && nameMap[key];
    return local ? `${prefix}"/vendor/esm/${local}"` : all;
  });
  fs.writeFileSync(path.join(OUT_DIR, name), rewritten);
  console.log(`✓ ${urlKey}  ->  ${name}  (${(rewritten.length / 1024).toFixed(1)} KB)`);
  return name;
}

(async () => {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const e of ENTRIES) await processEntry(e);

  const importMap = {
    imports: {
      react: `/vendor/esm/${seen.get('/react@18.3.1')}`,
      'react/jsx-runtime': `/vendor/esm/${seen.get('/react@18.3.1/jsx-runtime')}`,
      'react-dom': `/vendor/esm/${seen.get('/react-dom@18.3.1')}`,
      'react-dom/client': `/vendor/esm/${seen.get('/react-dom@18.3.1/client')}`,
    },
  };
  fs.writeFileSync(path.join(OUT_DIR, 'import-map.json'), JSON.stringify(importMap, null, 2));
  console.log('\nimport-map.json:\n' + JSON.stringify(importMap, null, 2));
})().catch((e) => {
  console.error('下载失败:', e.message);
  process.exit(1);
});
