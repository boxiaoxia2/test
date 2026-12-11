/**
 * ReactForge 预览运行时（运行在沙箱 iframe 内）
 * 职责：
 *  1. 用 Babel 把 JSX/TS 转译为 CommonJS
 *  2. 提供 Node 风格的模块系统（require/module.exports），支持多文件相对导入
 *  3. 通过 import map + esm.sh 加载 react / react-dom 及任意 npm 依赖
 *  4. 捕获 console 与运行时错误，postMessage 回父页面
 *  5. 错误遮罩展示
 */
(function () {
  'use strict';

  var currentRunId = 0;

  /* ---------------- 与父页面通信 ---------------- */

  function post(msg) {
    msg.source = 'runtime';
    parent.postMessage(msg, '*');
  }

  function serialize(v, depth) {
    depth = depth || 0;
    if (v === null) return { k: 'null', v: 'null' };
    if (v === undefined) return { k: 'undefined', v: 'undefined' };
    var t = typeof v;
    if (t === 'string') return { k: 'string', v: v };
    if (t === 'number' || t === 'boolean') return { k: 'primitive', v: String(v) };
    if (t === 'bigint') return { k: 'primitive', v: String(v) + 'n' };
    if (t === 'symbol') return { k: 'primitive', v: v.toString() };
    if (t === 'function') return { k: 'function', v: String(v).slice(0, 300) };
    if (v instanceof Error) return { k: 'error', v: v.stack || v.message || String(v) };
    if (typeof HTMLElement !== 'undefined' && v instanceof HTMLElement) {
      return { k: 'html', v: v.outerHTML.slice(0, 600) };
    }
    // 对象 / 数组：循环引用安全序列化
    try {
      var seen = [];
      var text = JSON.stringify(v, function (key, val) {
        if (typeof val === 'object' && val !== null) {
          if (seen.indexOf(val) !== -1) return '[Circular]';
          seen.push(val);
        }
        if (typeof val === 'function') return '[Function]';
        if (typeof val === 'undefined') return '[undefined]';
        return val;
      }, depth === 0 ? 2 : 0);
      if (text && text.length > 4000) text = text.slice(0, 4000) + ' …';
      return { k: 'object', v: text };
    } catch (e) {
      return { k: 'object', v: String(v) };
    }
  }

  /* ---------------- console 捕获 ---------------- */

  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (m) {
    var orig = console[m] ? console[m].bind(console) : function () {};
    console[m] = function () {
      var args = Array.prototype.slice.call(arguments);
      post({ type: 'console', runId: currentRunId, method: m, args: args.map(function (a) { return serialize(a); }) });
      orig.apply(null, args);
    };
  });

  window.addEventListener('error', function (e) {
    var msg = e.message || '未知错误';
    post({ type: 'console', runId: currentRunId, method: 'error', args: [{ k: 'error', v: msg + (e.filename ? '\n    at ' + e.filename + ':' + e.lineno : '') }] });
    showOverlay('运行时错误', msg);
    post({ type: 'status', runId: currentRunId, status: 'error', message: msg });
  });

  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    var msg = '未处理的 Promise 拒绝: ' + (r && r.message ? r.message : String(r));
    post({ type: 'console', runId: currentRunId, method: 'error', args: [{ k: 'error', v: (r && r.stack) || msg }] });
    showOverlay('未处理的 Promise 拒绝', (r && r.stack) || msg);
    post({ type: 'status', runId: currentRunId, status: 'error', message: msg });
  });

  /* ---------------- 错误遮罩 ---------------- */

  function showOverlay(title, message) {
    var ov = document.getElementById('__overlay');
    if (!ov) return;
    ov.innerHTML =
      '<div class="__ov-card">' +
      '<div class="__ov-title">⚠ ' + escapeHtml(title) + '</div>' +
      '<pre class="__ov-msg">' + escapeHtml(String(message || '')) + '</pre>' +
      '<div class="__ov-hint">修复代码后将自动重新运行</div>' +
      '</div>';
    ov.style.display = 'flex';
  }

  function hideOverlay() {
    var ov = document.getElementById('__overlay');
    if (ov) ov.style.display = 'none';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* ---------------- 路径工具 ---------------- */

  function normalizePath(p) {
    var parts = [];
    p.split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    });
    return '/' + parts.join('/');
  }

  function dirname(p) {
    var i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }

  function joinPath(base, rel) {
    if (rel.charAt(0) === '/') return normalizePath(rel);
    return normalizePath(base.replace(/\/$/, '') + '/' + rel);
  }

  var EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.json', '.css'];
  var INDEX_EXTS = ['/index.js', '/index.jsx', '/index.ts', '/index.tsx'];

  /* ---------------- 模块系统 ---------------- */

  var files = {};      // 规范路径 -> 源码
  var registry = {};   // 规范路径 -> factory 函数
  var moduleCache = {};// 规范路径 -> module
  var deps = {};       // bare specifier -> 模块命名空间
  var styleTags = {};  // css 路径 -> <style>

  function resolvePath(fromFile, spec) {
    var base = dirname(fromFile);
    var target = joinPath(base, spec);
    for (var i = 0; i < EXTS.length; i++) {
      if (files[target + EXTS[i]] !== undefined) return target + EXTS[i];
    }
    for (var j = 0; j < INDEX_EXTS.length; j++) {
      if (files[target + INDEX_EXTS[j]] !== undefined) return target + INDEX_EXTS[j];
    }
    return null;
  }

  function isCode(p) { return /\.(js|jsx|ts|tsx)$/.test(p); }

  function makeRequire(fromFile) {
    return function localRequire(spec) {
      if (spec.charAt(0) !== '.' && spec.charAt(0) !== '/') {
        // bare 依赖
        if (deps[spec] !== undefined) return deps[spec];
        // 允许 react-dom/client 等已加载的子路径
        throw new Error('找不到依赖 "' + spec + '"（来自 ' + fromFile + '）。npm 包会在运行前自动加载，请检查包名是否正确。');
      }
      var resolved = resolvePath(fromFile, spec);
      if (!resolved) throw new Error('找不到模块 "' + spec + '"（来自 ' + fromFile + '）');

      if (/\.css$/.test(resolved)) {
        injectCSS(resolved, files[resolved]);
        return {};
      }
      if (/\.json$/.test(resolved)) {
        return JSON.parse(files[resolved]);
      }
      if (moduleCache[resolved]) return moduleCache[resolved].exports;

      var module = { exports: {} };
      moduleCache[resolved] = module; // 先缓存，支持循环引用
      var factory = registry[resolved];
      if (!factory) throw new Error('模块未编译: ' + resolved);
      factory(makeRequire(resolved), module, module.exports);
      return module.exports;
    };
  }

  function injectCSS(path, css) {
    var tag = styleTags[path];
    if (!tag) {
      tag = document.createElement('style');
      tag.setAttribute('data-path', path);
      document.head.appendChild(tag);
      styleTags[path] = tag;
    }
    tag.textContent = css;
  }

  function clearStyles() {
    Object.keys(styleTags).forEach(function (k) {
      if (styleTags[k].parentNode) styleTags[k].parentNode.removeChild(styleTags[k]);
    });
    styleTags = {};
  }

  /* ---------------- 转译 ---------------- */

  function transpile(path, code) {
    var isTS = /\.tsx?$/.test(path);
    var presets = [
      ['env', { targets: { esmodules: true }, modules: 'commonjs' }],
      ['react', { runtime: 'automatic' }],
    ];
    if (isTS) presets.push(['typescript', { isTSX: true, allExtensions: true }]);
    return Babel.transform(code, {
      presets: presets,
      filename: path,
      sourceType: 'module',
      compact: false,
    }).code;
  }

  /* ---------------- npm 依赖 ---------------- */

  var BARE_IMPORT_RE = /(?:import|export)\s+(?:[\w*{}\s,$]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

  function collectBareSpecs() {
    var specs = { react: 1, 'react-dom': 1, 'react-dom/client': 1, 'react/jsx-runtime': 1 };
    Object.keys(files).forEach(function (p) {
      if (!isCode(p)) return;
      var m;
      var code = files[p];
      BARE_IMPORT_RE.lastIndex = 0;
      while ((m = BARE_IMPORT_RE.exec(code))) {
        var spec = m[1] || m[2] || m[3];
        if (spec && spec.charAt(0) !== '.' && spec.charAt(0) !== '/') specs[spec] = 1;
      }
    });
    return Object.keys(specs);
  }

  // Babel 的 _interopRequireDefault 依赖 __esModule 标记
  function interop(ns) {
    if (ns && ns.__esModule) return ns;
    if (ns && typeof ns === 'object') {
      var out = Object.create(null);
      Object.keys(ns).forEach(function (k) {
        try { out[k] = ns[k]; } catch (e) { /* 忽略不可读导出 */ }
      });
      if (!('default' in ns)) out.default = ns;
      out.__esModule = true;
      return out;
    }
    return { default: ns, __esModule: true };
  }

  function esmURL(spec) {
    // react 系列固定走 import map，保证单实例
    if (spec === 'react' || spec === 'react-dom' || spec.indexOf('react/') === 0 || spec.indexOf('react-dom/') === 0) {
      return null; // 走裸导入 + import map
    }
    return 'https://esm.sh/' + spec + '?bundle&external=react,react-dom';
  }

  function loadDeps(specs) {
    var result = {};
    var chain = Promise.resolve();
    specs.forEach(function (spec) {
      chain = chain.then(function () {
        var url = esmURL(spec);
        return (url ? import(/* @vite-ignore */ url) : import(/* @vite-ignore */ spec))
          .then(function (ns) { result[spec] = interop(ns); })
          .catch(function (e) {
            throw new Error('加载 npm 包 "' + spec + '" 失败: ' + (e && e.message ? e.message : e));
          });
      });
    });
    return chain.then(function () { return result; });
  }

  /* ---------------- 运行 ---------------- */

  function findEntry() {
    var candidates = ['/index.js', '/index.jsx', '/index.ts', '/index.tsx',
      '/src/index.js', '/src/index.jsx', '/src/index.ts', '/src/index.tsx',
      '/main.js', '/main.jsx', '/App.jsx', '/App.js'];
    for (var i = 0; i < candidates.length; i++) {
      if (files[candidates[i]] !== undefined) return candidates[i];
    }
    var keys = Object.keys(files).filter(isCode);
    return keys.length ? keys[0] : null;
  }

  function resetContainer() {
    var old = document.getElementById('root');
    if (old) old.parentNode.removeChild(old);
    var div = document.createElement('div');
    div.id = 'root';
    document.body.appendChild(div);
  }

  function run(fileMap, runId) {
    currentRunId = runId;
    hideOverlay();
    clearStyles();

    files = {};
    Object.keys(fileMap).forEach(function (k) {
      files[normalizePath(k)] = fileMap[k];
    });
    registry = {};
    moduleCache = {};

    var entry = findEntry();
    if (!entry) {
      showOverlay('无法运行', '没有找到入口文件（如 index.js / App.jsx）');
      post({ type: 'status', runId: runId, status: 'error', message: '缺少入口文件' });
      return;
    }

    var start = Date.now();
    Promise.resolve()
      .then(function () {
        post({ type: 'status', runId: runId, status: 'compiling' });
        // 1. 转译全部代码文件（提前暴露语法错误）
        Object.keys(files).forEach(function (p) {
          if (!isCode(p)) return;
          var out;
          try {
            out = transpile(p, files[p]);
          } catch (e) {
            e.message = '[语法错误] ' + p + '\n' + (e.message || e);
            throw e;
          }
          registry[p] = new Function('require', 'module', 'exports', out + '\n//# sourceURL=' + encodeURI(location.href.split('/').slice(0, 3).join('/')) + p);
        });
        // 2. 加载 npm 依赖
        return loadDeps(collectBareSpecs());
      })
      .then(function (loaded) {
        deps = loaded;
        // 3. 重置挂载点并执行入口
        resetContainer();
        makeRequire(entry)(entry);
        var ms = Date.now() - start;
        post({ type: 'status', runId: runId, status: 'ok', message: '运行成功 · ' + ms + 'ms' });
      })
      .catch(function (err) {
        var msg = (err && err.message) || String(err);
        var stack = (err && err.stack) || msg;
        // 清理 Babel 冗长的内部栈
        stack = stack.split('\n').filter(function (line) {
          return line.indexOf('babel.min.js') === -1 && line.indexOf('@babel') === -1;
        }).join('\n');
        showOverlay(err && err.name === 'SyntaxError' ? '编译失败' : '运行失败', stack);
        post({ type: 'console', runId: runId, method: 'error', args: [{ k: 'error', v: stack }] });
        post({ type: 'status', runId: runId, status: 'error', message: msg.split('\n')[0] });
      });
  }

  /* ---------------- 消息入口 ---------------- */

  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (!msg || msg.source !== 'ide') return;
    if (msg.type === 'run') {
      run(msg.files || {}, msg.runId || 0);
    }
  });

  post({ type: 'ready' });
})();
