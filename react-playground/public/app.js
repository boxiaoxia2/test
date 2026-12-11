/**
 * ReactForge IDE 前端主逻辑
 * 文件树 / Monaco 编辑器 / 标签页 / 预览调度 / 控制台 / 项目管理
 */
(function () {
'use strict';

/* ================= 工具 ================= */

const $ = (s) => document.querySelector(s);

function debounce(fn, ms) {
  let t = null;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
}

function toast(msg, type) {
  const box = $('#toast-container');
  const el = document.createElement('div');
  el.className = 'toast' + (type ? ' ' + type : '');
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => el.remove(), 3000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ================= API ================= */

const api = {
  async req(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('请求失败 ' + res.status));
    return data;
  },
  listProjects() { return this.req('GET', '/api/projects'); },
  getProject(id) { return this.req('GET', '/api/projects/' + id); },
  createProject(name, template) { return this.req('POST', '/api/projects', { name, template }); },
  saveProject(id, data) { return this.req('PUT', '/api/projects/' + id, data); },
  deleteProject(id) { return this.req('DELETE', '/api/projects/' + id); },
  listTemplates() { return this.req('GET', '/api/templates'); },
};

/* ================= 全局状态 ================= */

const state = {
  project: null,          // { id, name, files: {path: content} }
  projects: [],
  openTabs: [],           // path[]
  activeFile: null,
  autoRun: true,
  collapsedFolders: new Set(),
};

let editor = null;              // monaco editor 实例
let monacoReady = false;
let suppressChange = false;     // setValue 时抑制 change 事件
const models = new Map();       // path -> monaco model

let runtimeSource = null;       // runtime.js 源码（注入 iframe）
let iframeReady = false;
let pendingRun = false;
let currentRunId = 0;
let consoleEntries = 0;

/* ================= 弹窗 ================= */

function openModal({ title, bodyHTML, okText, onOk }) {
  const mask = $('#modal-mask');
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = bodyHTML;
  $('#modal-error').textContent = '';
  $('#modal-ok').textContent = okText || '确定';
  mask.hidden = false;

  const close = () => { mask.hidden = true; cleanup(); };
  const okBtn = $('#modal-ok');
  const cancelBtn = $('#modal-cancel');

  function onOkClick() {
    Promise.resolve(onOk && onOk()).then((keep) => {
      if (keep !== false) close();
    }).catch((err) => {
      $('#modal-error').textContent = err.message || String(err);
    });
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') onOkClick();
  }
  function onMask(e) { if (e.target === mask) close(); }
  function cleanup() {
    okBtn.removeEventListener('click', onOkClick);
    cancelBtn.removeEventListener('click', close);
    mask.removeEventListener('mousedown', onMask);
    document.removeEventListener('keydown', onKey);
  }
  okBtn.addEventListener('click', onOkClick);
  cancelBtn.addEventListener('click', close);
  mask.addEventListener('mousedown', onMask);
  document.addEventListener('keydown', onKey);

  const input = $('#modal-body input[type="text"]');
  if (input) { input.focus(); input.select(); }
}

/* ================= Monaco ================= */

function langFor(path) {
  const ext = path.split('.').pop().toLowerCase();
  return {
    js: 'javascript', jsx: 'javascript', mjs: 'javascript',
    ts: 'typescript', tsx: 'typescript',
    css: 'css', html: 'html', json: 'json', md: 'markdown', svg: 'xml',
  }[ext] || 'plaintext';
}

function initMonaco() {
  return new Promise((resolve) => {
    if (typeof require === 'undefined') return resolve(false);
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(false); } }, 15000);

    window.MonacoEnvironment = {
      getWorkerUrl() {
        const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/';
        return URL.createObjectURL(new Blob([
          `self.MonacoEnvironment={baseUrl:'${base}'};importScripts('${base}vs/base/worker/workerMain.js');`,
        ], { type: 'text/javascript' }));
      },
    };
    require.config({ paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs' } });
    require(['vs/editor/editor.main'], () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: true, noSyntaxValidation: false,
      });
      monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
        jsx: monaco.languages.typescript.JsxEmit.React,
        allowNonTsExtensions: true,
      });
      monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
        noSemanticValidation: true, noSyntaxValidation: false,
      });

      editor = monaco.editor.create($('#editor-container'), {
        theme: 'vs-dark',
        automaticLayout: true,
        fontSize: 13,
        fontFamily: '"Cascadia Code", "SF Mono", Consolas, monospace',
        minimap: { enabled: false },
        tabSize: 2,
        scrollBeyondLastLine: false,
        padding: { top: 8 },
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        renderLineHighlight: 'line',
      });
      monacoReady = true;
      resolve(true);
    }, () => { if (!settled) { settled = true; clearTimeout(timer); resolve(false); } });
  });
}

function enableFallbackEditor() {
  $('#editor-container').style.display = 'none';
  $('#editor-fallback').hidden = false;
  const ta = $('#fallback-textarea');
  ta.addEventListener('input', () => {
    if (!state.activeFile || !state.project) return;
    state.project.files[state.activeFile] = ta.value;
    onFileChanged(state.activeFile);
  });
}

function getModel(path) {
  if (!monacoReady) return null;
  if (!models.has(path)) {
    models.set(path, monaco.editor.createModel(state.project.files[path] || '', langFor(path)));
    models.get(path)._listener = models.get(path).onDidChangeContent(() => {
      if (suppressChange || !state.project) return;
      state.project.files[path] = models.get(path).getValue();
      onFileChanged(path);
    });
  }
  return models.get(path);
}

function disposeModel(path) {
  const m = models.get(path);
  if (m) { m.dispose(); models.delete(path); }
}

function setEditorFile(path) {
  if (monacoReady) {
    suppressChange = true;
    editor.setModel(path ? getModel(path) : null);
    suppressChange = false;
    if (path) editor.focus();
  } else {
    $('#fallback-textarea').value = path ? (state.project.files[path] || '') : '';
  }
}

/* ================= 文件树 ================= */

const FILE_COLORS = {
  js: '#f7df1e', jsx: '#61dafb', ts: '#3178c6', tsx: '#61dafb',
  css: '#a074c4', json: '#cbcb41', html: '#e34c26', md: '#519aba',
};

function buildTree(paths) {
  const root = { dirs: {}, files: [] };
  paths.forEach((p) => {
    const segs = p.split('/');
    let node = root;
    for (let i = 0; i < segs.length - 1; i++) {
      node = node.dirs[segs[i]] = node.dirs[segs[i]] || { dirs: {}, files: [] };
    }
    node.files.push(p);
  });
  return root;
}

function renderTree() {
  const box = $('#file-tree');
  box.innerHTML = '';
  if (!state.project) return;
  const paths = Object.keys(state.project.files).sort();
  const root = buildTree(paths);

  function renderNode(node, prefix, depth, container) {
    Object.keys(node.dirs).sort().forEach((dir) => {
      const full = prefix ? prefix + '/' + dir : dir;
      const collapsed = state.collapsedFolders.has(full);
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.paddingLeft = (8 + depth * 14) + 'px';
      row.innerHTML = `<span class="tree-folder-arrow ${collapsed ? '' : 'open'}">▶</span>
        <span class="tree-icon">📁</span>
        <span class="tree-label">${escapeHtml(dir)}</span>`;
      row.onclick = () => {
        if (collapsed) state.collapsedFolders.delete(full);
        else state.collapsedFolders.add(full);
        renderTree();
      };
      container.appendChild(row);
      if (!collapsed) renderNode(node.dirs[dir], full, depth + 1, container);
    });

    node.files.sort().forEach((full) => {
      const name = full.split('/').pop();
      const ext = name.split('.').pop().toLowerCase();
      const color = FILE_COLORS[ext] || '#8b95a7';
      const row = document.createElement('div');
      row.className = 'tree-row' + (state.activeFile === full ? ' active' : '');
      row.style.paddingLeft = (8 + depth * 14 + 12) + 'px';
      row.title = full;
      row.innerHTML = `
        <span class="tree-icon"><span class="file-ext-dot" style="background:${color}"></span></span>
        <span class="tree-label">${escapeHtml(name)}</span>
        <span class="tree-actions">
          <button class="icon-btn" data-act="rename" title="重命名">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M11 2l3 3L5 14H2v-3l9-9z"/></svg>
          </button>
          <button class="icon-btn" data-act="delete" title="删除">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 4h10M6 4V2h4v2M4 4l1 10h6l1-10"/></svg>
          </button>
        </span>`;
      row.onclick = (e) => {
        const act = e.target.closest('[data-act]');
        if (act) {
          e.stopPropagation();
          if (act.dataset.act === 'rename') renameFileDialog(full);
          else deleteFileDialog(full);
          return;
        }
        openFile(full);
      };
      container.appendChild(row);
    });
  }
  renderNode(root, '', 0, box);
}

/* ================= 标签页 ================= */

function renderTabs() {
  const box = $('#tabs');
  box.innerHTML = '';
  state.openTabs.forEach((p) => {
    const name = p.split('/').pop();
    const dirty = monacoReady && models.has(p) && state.project &&
      models.get(p).getValue() !== undefined && state.project.files[p] !== undefined &&
      models.get(p).getValue() !== state.project.files[p];
    const tab = document.createElement('div');
    tab.className = 'tab' + (state.activeFile === p ? ' active' : '');
    tab.innerHTML = `<span>${escapeHtml(name)}</span>
      <span class="tab-close" title="关闭"><span class="dot">●</span><span class="cross">✕</span></span>`;
    tab.onclick = (e) => {
      if (e.target.closest('.tab-close')) { closeTab(p); return; }
      openFile(p);
    };
    box.appendChild(tab);
  });
}

function openFile(path) {
  if (!state.project || !(path in state.project.files)) return;
  if (!state.openTabs.includes(path)) state.openTabs.push(path);
  state.activeFile = path;
  setEditorFile(path);
  renderTabs();
  renderTree();
}

function closeTab(path) {
  const i = state.openTabs.indexOf(path);
  if (i === -1) return;
  state.openTabs.splice(i, 1);
  if (state.activeFile === path) {
    const next = state.openTabs[Math.min(i, state.openTabs.length - 1)] || null;
    state.activeFile = next;
    setEditorFile(next);
  }
  renderTabs();
  renderTree();
}

/* ================= 文件操作 ================= */

function validateFileName(name, oldPath) {
  if (!name) return '文件名不能为空';
  if (/[\\:*?"<>|]/.test(name)) return '文件名包含非法字符';
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return '路径格式不正确';
  if (name !== oldPath && state.project.files[name] !== undefined) return '文件已存在';
  return null;
}

function createFileDialog() {
  openModal({
    title: '新建文件',
    bodyHTML: `
      <label class="field-label">文件路径（支持子目录，如 components/Button.jsx）</label>
      <input type="text" id="new-file-name" placeholder="App.jsx" spellcheck="false">`,
    okText: '创建',
    onOk() {
      const name = $('#new-file-name').value.trim();
      const err = validateFileName(name, null);
      if (err) { $('#modal-error').textContent = err; return false; }
      state.project.files[name] = defaultContentFor(name);
      openFile(name);
      markDirty();
      scheduleSave();
      scheduleRun();
    },
  });
}

function defaultContentFor(name) {
  if (/\.jsx$/.test(name)) {
    const base = name.split('/').pop().replace(/\.jsx$/, '');
    return `export default function ${base}() {\n  return (\n    <div>\n      <h2>${base}</h2>\n    </div>\n  );\n}\n`;
  }
  if (/\.css$/.test(name)) return '/* ' + name + ' */\n';
  if (/\.json$/.test(name)) return '{\n}\n';
  return '';
}

function renameFileDialog(oldPath) {
  openModal({
    title: '重命名文件',
    bodyHTML: `
      <label class="field-label">新路径</label>
      <input type="text" id="rename-file-name" value="${escapeHtml(oldPath)}" spellcheck="false">`,
    okText: '重命名',
    onOk() {
      const name = $('#rename-file-name').value.trim();
      if (name === oldPath) return;
      const err = validateFileName(name, oldPath);
      if (err) { $('#modal-error').textContent = err; return false; }
      state.project.files[name] = state.project.files[oldPath];
      delete state.project.files[oldPath];
      disposeModel(oldPath);
      const ti = state.openTabs.indexOf(oldPath);
      if (ti !== -1) state.openTabs[ti] = name;
      if (state.activeFile === oldPath) {
        state.activeFile = name;
        setEditorFile(name);
      }
      markDirty();
      scheduleSave();
      renderTabs();
      renderTree();
      scheduleRun();
    },
  });
}

function deleteFileDialog(path) {
  const count = Object.keys(state.project.files).length;
  if (count <= 1) { toast('至少保留一个文件', 'error'); return; }
  openModal({
    title: '删除文件',
    bodyHTML: `<p style="color:var(--text-1)">确定删除 <b style="color:var(--text-0)">${escapeHtml(path)}</b> 吗？此操作不可撤销。</p>`,
    okText: '删除',
    onOk() {
      delete state.project.files[path];
      disposeModel(path);
      closeTab(path);
      markDirty();
      scheduleSave();
      scheduleRun();
    },
  });
}

/* ================= 保存 ================= */

let saving = false;
let dirty = false;

function markDirty() {
  dirty = true;
  setSaveStatus('未保存', 'dirty');
}

function setSaveStatus(text, cls) {
  const el = $('#save-status');
  el.textContent = text;
  el.className = 'save-status' + (cls ? ' ' + cls : '');
}

const scheduleSave = debounce(saveProject, 1500);

async function saveProject() {
  if (!state.project || !dirty || saving) return;
  saving = true;
  setSaveStatus('保存中…');
  try {
    await api.saveProject(state.project.id, {
      name: state.project.name,
      files: state.project.files,
    });
    dirty = false;
    setSaveStatus('已保存 ✓', 'saved');
  } catch (e) {
    setSaveStatus('保存失败', 'dirty');
    toast('保存失败: ' + e.message, 'error');
  } finally {
    saving = false;
  }
}

/* ================= 预览运行 ================= */

const SRCDOC_PREFIX = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html, body { margin: 0; padding: 0; background: #fff; min-height: 100%; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  #root { min-height: 100vh; }
  #__overlay {
    display: none; position: fixed; inset: 0; z-index: 99999;
    background: rgba(20, 12, 14, 0.92); color: #ffd7d7;
    align-items: flex-start; justify-content: center; padding: 40px 20px;
    overflow: auto; font-family: inherit;
  }
  #__overlay .__ov-card { max-width: 780px; width: 100%; background: #2a1215; border: 1px solid #5b1f24; border-radius: 10px; padding: 18px 20px; }
  #__overlay .__ov-title { color: #ff6b6b; font-weight: 700; font-size: 15px; margin-bottom: 10px; }
  #__overlay .__ov-msg { font-family: "SF Mono", Consolas, monospace; font-size: 12.5px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; color: #f0c8c8; }
  #__overlay .__ov-hint { margin-top: 12px; color: #a9717a; font-size: 11px; }
</style>
<script type="importmap">
{
  "imports": {
    "react": "https://esm.sh/react@18.3.1",
    "react/jsx-runtime": "https://esm.sh/react@18.3.1/jsx-runtime",
    "react-dom": "https://esm.sh/react-dom@18.3.1",
    "react-dom/client": "https://esm.sh/react-dom@18.3.1/client"
  }
}
<\/script>
<script src="https://cdn.jsdelivr.net/npm/@babel/standalone@7.26.4/babel.min.js"><\/script>
</head>
<body>
<div id="root"></div>
<div id="__overlay"></div>
<script>
`;

const SRCDOC_SUFFIX = '\n<\/script>\n</body>\n</html>';

async function loadRuntime() {
  if (runtimeSource) return runtimeSource;
  const res = await fetch('/runtime.js');
  runtimeSource = await res.text();
  return runtimeSource;
}

function rebuildIframe() {
  iframeReady = false;
  const iframe = $('#preview');
  iframe.srcdoc = SRCDOC_PREFIX + (runtimeSource || '') + SRCDOC_SUFFIX;
}

function runPreview() {
  if (!state.project) return;
  currentRunId++;
  const msg = {
    source: 'ide',
    type: 'run',
    runId: currentRunId,
    files: state.project.files,
  };
  clearConsole();
  setRunStatus('编译中…', 'compiling');
  if (!iframeReady) {
    pendingRun = true;
    rebuildIframe();
    return;
  }
  $('#preview').contentWindow.postMessage(msg, '*');
}

const scheduleRun = debounce(() => { if (state.autoRun) runPreview(); }, 900);

function setRunStatus(text, cls) {
  const el = $('#run-status');
  el.textContent = text;
  el.className = 'run-status' + (cls ? ' ' + cls : '');
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || m.source !== 'runtime') return;
  if (m.type === 'ready') {
    iframeReady = true;
    if (pendingRun || state.autoRun) {
      pendingRun = false;
      runPreview();
    }
    return;
  }
  if (m.runId !== undefined && m.runId !== currentRunId) return; // 过期消息
  if (m.type === 'console') appendConsole(m.method, m.args || []);
  else if (m.type === 'status') {
    if (m.status === 'ok') setRunStatus(m.message || '运行成功', 'ok');
    else if (m.status === 'error') setRunStatus('出错了', 'error');
    else setRunStatus('编译中…', 'compiling');
  }
});

/* ================= 控制台 ================= */

function appendConsole(method, args) {
  const box = $('#console-entries');
  consoleEntries++;
  if (consoleEntries > 300) {
    box.removeChild(box.firstChild);
  }
  const row = document.createElement('div');
  row.className = 'console-entry ' + (method === 'error' ? 'error' : method === 'warn' ? 'warn' : '');
  const time = new Date();
  const hh = String(time.getHours()).padStart(2, '0');
  const mm = String(time.getMinutes()).padStart(2, '0');
  const ss = String(time.getSeconds()).padStart(2, '0');
  const body = args.map((a) => {
    if (!a || typeof a !== 'object') return escapeHtml(String(a));
    if (a.k === 'object') return `<span class="c-obj">${escapeHtml(a.v)}</span>`;
    return escapeHtml(a.v);
  }).join(' ');
  row.innerHTML = `<span class="c-time">${hh}:${mm}:${ss}</span><span class="c-body">${body || ' '}</span>`;
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
  updateConsoleCount();
}

function clearConsole() {
  $('#console-entries').innerHTML = '';
  consoleEntries = 0;
  updateConsoleCount();
}

function updateConsoleCount() {
  $('#console-count').textContent = consoleEntries > 0 ? String(consoleEntries) : '';
}

/* ================= 项目管理 ================= */

function renderProjectSelect() {
  const sel = $('#project-select');
  sel.innerHTML = '';
  state.projects.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    if (state.project && p.id === state.project.id) opt.selected = true;
    sel.appendChild(opt);
  });
}

async function openProject(id) {
  // 释放旧模型
  models.forEach((m) => m.dispose());
  models.clear();
  state.openTabs = [];
  state.activeFile = null;
  state.collapsedFolders.clear();

  const p = await api.getProject(id);
  state.project = { id: p.id, name: p.name, files: p.files || {} };
  $('#project-name').value = p.name;
  dirty = false;
  setSaveStatus('已加载', 'saved');
  localStorage.setItem('reactforge:lastProject', id);

  // 打开入口文件
  const files = Object.keys(state.project.files);
  const entry = ['index.js', 'index.jsx', 'src/index.js', 'src/index.jsx', 'App.jsx', 'App.js']
    .find((f) => f in state.project.files) || files[0];
  renderProjectSelect();
  renderTree();
  if (entry) openFile(entry); else { renderTabs(); setEditorFile(null); }
  runPreview();
}

function newProjectDialog(templates) {
  const cards = templates.map((t, i) => `
    <div class="tpl-card${i === 0 ? ' selected' : ''}" data-key="${escapeHtml(t.key)}">
      <div class="tpl-name">${escapeHtml(t.name)}</div>
      <div class="tpl-desc">${escapeHtml(t.description || '')}</div>
    </div>`).join('');
  openModal({
    title: '新建项目',
    bodyHTML: `
      <label class="field-label">项目名称</label>
      <input type="text" id="new-project-name" placeholder="我的 React 应用" spellcheck="false">
      <label class="field-label">选择模板</label>
      <div class="tpl-list" id="tpl-list">${cards}</div>`,
    okText: '创建项目',
    onOk() {
      const name = $('#new-project-name').value.trim() || '未命名项目';
      const selected = document.querySelector('.tpl-card.selected');
      const key = selected ? selected.dataset.key : templates[0].key;
      return api.createProject(name, key).then((p) => {
        toast('项目已创建', 'success');
        return refreshProjects().then(() => openProject(p.id));
      }).catch((e) => { $('#modal-error').textContent = e.message; return false; });
    },
  });
  document.querySelectorAll('.tpl-card').forEach((c) => {
    c.addEventListener('click', () => {
      document.querySelectorAll('.tpl-card').forEach((x) => x.classList.remove('selected'));
      c.classList.add('selected');
    });
  });
}

function deleteProjectDialog() {
  if (!state.project) return;
  openModal({
    title: '删除项目',
    bodyHTML: `<p style="color:var(--text-1)">确定删除项目 <b style="color:var(--text-0)">${escapeHtml(state.project.name)}</b> 吗？所有代码将被永久删除。</p>`,
    okText: '永久删除',
    onOk() {
      const id = state.project.id;
      return api.deleteProject(id).then(() => refreshProjects()).then(() => {
        if (state.projects.length > 0) return openProject(state.projects[0].id);
        return api.createProject('我的第一个项目', undefined).then((p) => refreshProjects().then(() => openProject(p.id)));
      });
    },
  });
}

async function refreshProjects() {
  state.projects = await api.listProjects();
  renderProjectSelect();
}

/* ================= 文件变更 ================= */

function onFileChanged() {
  markDirty();
  renderTabs();
  scheduleSave();
  scheduleRun();
}

/* ================= 分隔条 ================= */

function setupResizers() {
  function drag(handle, onMove) {
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      handle.classList.add('active');
      document.body.style.userSelect = 'none';
      const move = (ev) => onMove(ev);
      const up = () => {
        handle.classList.remove('active');
        document.body.style.userSelect = '';
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  drag($('#resizer-left'), (e) => {
    const w = Math.min(480, Math.max(130, e.clientX));
    $('#sidebar').style.width = w + 'px';
  });

  drag($('#resizer-right'), (e) => {
    const w = Math.min(window.innerWidth - 400, Math.max(280, window.innerWidth - e.clientX));
    $('#preview-pane').style.width = w + 'px';
  });

  drag($('#resizer-console'), (e) => {
    const pane = $('#console-pane');
    const rect = pane.getBoundingClientRect();
    const h = Math.min(480, Math.max(60, rect.bottom - e.clientY));
    pane.style.height = h + 'px';
    pane.classList.remove('collapsed');
  });
}

/* ================= 事件绑定 ================= */

function bindEvents() {
  $('#btn-run').onclick = () => runPreview();
  $('#btn-refresh').onclick = () => { pendingRun = true; rebuildIframe(); };
  $('#btn-new-file').onclick = () => createFileDialog();
  $('#btn-new-project').onclick = async () => {
    try {
      const templates = await api.listTemplates();
      newProjectDialog(templates);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#btn-delete-project').onclick = () => deleteProjectDialog();
  $('#btn-clear-console').onclick = (e) => { e.stopPropagation(); clearConsole(); };
  $('#btn-toggle-console').onclick = (e) => {
    e.stopPropagation();
    $('#console-pane').classList.toggle('collapsed');
  };
  $('#console-header').ondblclick = () => $('#console-pane').classList.toggle('collapsed');

  $('#project-select').onchange = (e) => {
    if (state.project && e.target.value === state.project.id) return;
    openProject(e.target.value).catch((err) => toast(err.message, 'error'));
  };

  $('#project-name').onchange = (e) => {
    const name = e.target.value.trim();
    if (!name || !state.project) { e.target.value = state.project ? state.project.name : ''; return; }
    state.project.name = name;
    markDirty();
    scheduleSave();
    renderProjectSelect();
  };

  $('#autorun-toggle').onchange = (e) => {
    state.autoRun = e.target.checked;
    if (state.autoRun) runPreview();
  };

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 's') { e.preventDefault(); saveProject(); }
    if (mod && e.key === 'Enter') { e.preventDefault(); runPreview(); }
  });
}

/* ================= 启动 ================= */

async function boot() {
  bindEvents();
  setupResizers();

  try {
    await loadRuntime();
  } catch (e) {
    toast('运行时加载失败: ' + e.message, 'error');
  }

  const ok = await initMonaco();
  if (!ok) {
    enableFallbackEditor();
    toast('Monaco 加载失败，已切换简易编辑器', 'error');
  }

  rebuildIframe();

  try {
    await refreshProjects();
    if (state.projects.length === 0) {
      const p = await api.createProject('我的第一个项目', undefined);
      await refreshProjects();
      await openProject(p.id);
    } else {
      const last = localStorage.getItem('reactforge:lastProject');
      const target = state.projects.find((p) => p.id === last) || state.projects[0];
      await openProject(target.id);
    }
  } catch (e) {
    toast('初始化失败: ' + e.message, 'error');
  }
}

boot();
})();
