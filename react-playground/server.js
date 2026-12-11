/**
 * ReactForge — 在线 React 全栈编程开发平台
 * 零依赖 Node 后端：静态文件服务 + 项目 CRUD REST API + JSON 文件持久化
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'projects.json');
const TEMPLATES_DIR = path.join(ROOT, 'templates');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY = 10 * 1024 * 1024; // 10MB

/* ---------------- 持久化 ---------------- */

let db = { projects: [] };

function loadDB() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!Array.isArray(db.projects)) db = { projects: [] };
  } catch {
    db = { projects: [] };
  }
}

function saveDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function genId() {
  return Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

function projectMeta(p) {
  return {
    id: p.id,
    name: p.name,
    template: p.template,
    fileCount: Object.keys(p.files || {}).length,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

/* ---------------- 模板 ---------------- */

function loadTemplates() {
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(TEMPLATES_DIR);
  } catch {
    return out;
  }
  for (const dir of dirs) {
    const tdir = path.join(TEMPLATES_DIR, dir);
    if (!fs.statSync(tdir).isDirectory()) continue;
    let meta = { name: dir, description: '' };
    try {
      meta = JSON.parse(fs.readFileSync(path.join(tdir, 'meta.json'), 'utf8'));
    } catch { /* 使用默认 meta */ }
    const files = {};
    (function walk(d, prefix) {
      for (const name of fs.readdirSync(d)) {
        if (name === 'meta.json') continue;
        const full = path.join(d, name);
        const rel = prefix ? prefix + '/' + name : name;
        if (fs.statSync(full).isDirectory()) walk(full, rel);
        else files[rel] = fs.readFileSync(full, 'utf8');
      }
    })(tdir, '');
    out.push({ key: dir, name: meta.name, description: meta.description, files });
  }
  // react-starter 作为默认模板排在最前
  out.sort((a, b) => (a.key === 'react-starter' ? -1 : b.key === 'react-starter' ? 1 : a.key.localeCompare(b.key)));
  return out;
}

const templates = loadTemplates();

function seedIfEmpty() {
  if (db.projects.length === 0 && templates.length > 0) {
    const t = templates[0];
    db.projects.push({
      id: genId(),
      name: '我的第一个项目',
      template: t.key,
      files: { ...t.files },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    saveDB();
  }
}

/* ---------------- HTTP 工具 ---------------- */

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

// 本地化第三方资源别名（避免依赖公网 CDN）
const VENDOR_ALIASES = [
  { prefix: '/vendor/monaco/', dir: path.join(ROOT, 'node_modules', 'monaco-editor', 'min') },
  { prefix: '/vendor/babel.min.js', file: path.join(ROOT, 'node_modules', '@babel', 'standalone', 'babel.min.js') },
];

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);

  // vendor 别名：monaco / babel 直接映射到 node_modules
  for (const alias of VENDOR_ALIASES) {
    if (rel === alias.prefix || rel.startsWith(alias.prefix)) {
      if (alias.file) return serveFile(res, alias.file);
      const target = path.normalize(path.join(alias.dir, rel.slice(alias.prefix.length)));
      if (!target.startsWith(alias.dir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      return serveFile(res, target);
    }
  }

  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA 回退
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) {
          res.writeHead(404);
          res.end('Not Found');
        } else {
          res.writeHead(200, { 'Content-Type': MIME['.html'] });
          res.end(html);
        }
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

/* ---------------- API 路由 ---------------- */

async function handleAPI(req, res, pathname) {
  const method = req.method;

  // GET /api/templates
  if (method === 'GET' && pathname === '/api/templates') {
    return sendJSON(res, 200, templates.map(({ key, name, description }) => ({ key, name, description })));
  }

  // GET /api/projects
  if (method === 'GET' && pathname === '/api/projects') {
    const list = db.projects.map(projectMeta).sort((a, b) => b.updatedAt - a.updatedAt);
    return sendJSON(res, 200, list);
  }

  // POST /api/projects
  if (method === 'POST' && pathname === '/api/projects') {
    const body = JSON.parse(await readBody(req) || '{}');
    const name = String(body.name || '未命名项目').slice(0, 80);
    const tpl = templates.find((t) => t.key === body.template) || templates[0];
    if (!tpl) return sendJSON(res, 500, { error: '没有可用模板' });
    const p = {
      id: genId(),
      name,
      template: tpl.key,
      files: { ...tpl.files },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    db.projects.push(p);
    saveDB();
    return sendJSON(res, 201, p);
  }

  const m = pathname.match(/^\/api\/projects\/([\w-]+)$/);
  if (!m) {
    return sendJSON(res, 404, { error: '接口不存在' });
  }
  const p = db.projects.find((x) => x.id === m[1]);
  if (!p) return sendJSON(res, 404, { error: '项目不存在' });

  // GET /api/projects/:id
  if (method === 'GET') return sendJSON(res, 200, p);

  // PUT /api/projects/:id  { name?, files? }
  if (method === 'PUT') {
    const body = JSON.parse(await readBody(req) || '{}');
    if (typeof body.name === 'string' && body.name.trim()) p.name = body.name.trim().slice(0, 80);
    if (body.files && typeof body.files === 'object' && !Array.isArray(body.files)) {
      const files = {};
      for (const [k, v] of Object.entries(body.files)) {
        if (typeof v === 'string' && v.length <= 1024 * 1024) files[k] = v;
      }
      p.files = files;
    }
    p.updatedAt = Date.now();
    saveDB();
    return sendJSON(res, 200, projectMeta(p));
  }

  // DELETE /api/projects/:id
  if (method === 'DELETE') {
    db.projects = db.projects.filter((x) => x.id !== p.id);
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  return sendJSON(res, 405, { error: '方法不允许' });
}

/* ---------------- 启动 ---------------- */

loadDB();
seedIfEmpty();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  try {
    if (pathname.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      await handleAPI(req, res, pathname);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (err) {
    sendJSON(res, 500, { error: err.message || '服务器错误' });
  }
});

server.listen(PORT, () => {
  console.log(`\n  ⚛  ReactForge 已启动`);
  console.log(`  ➜  本地访问:  http://localhost:${PORT}\n`);
});
