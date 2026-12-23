'use strict';

// 与扩展宿主通信；在纯浏览器预览（test/preview.html）下是可用的空实现
const vscodeApi = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {} };

const LUA_KEYWORDS = new Set([
  'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto',
  'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while',
]);
const LUA_BUILTINS = new Set([
  'pairs', 'ipairs', 'print', 'type', 'tostring', 'tonumber', 'require', 'select', 'next',
  'rawget', 'rawset', 'pcall', 'xpcall', 'assert', 'error', 'setmetatable', 'getmetatable',
  'math', 'string', 'table', 'os', 'io',
]);

let ctx = null;
const state = {
  text: '',
  fileName: '',
  isDirty: false,
  panelKind: 'single',
  rootPath: [],
  views: [],
  pinned: false,
  seq: 0,
  pendingEdits: 0,
  clipboard: null,
};

const els = {
  fileName: document.getElementById('fileName'),
  dirtyBadge: document.getElementById('dirtyBadge'),
  panelPath: document.getElementById('panelPath'),
  modeSelect: document.getElementById('modeSelect'),
  btnPin: document.getElementById('btnPin'),
  emptyHint: document.getElementById('emptyHint'),
  panelRoot: document.getElementById('panelRoot'),
  statusOverlay: document.getElementById('statusOverlay'),
};

// ---------------------------------------------------------------------------
// 代码高亮（代码模式使用）
// ---------------------------------------------------------------------------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function span(cls, text) {
  return '<span class="' + cls + '">' + escapeHtml(text) + '</span>';
}

function highlightLua(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];

    // 注释
    if (c === '-' && src[i + 1] === '-') {
      let end;
      if (src[i + 2] === '[') {
        let j = i + 3;
        while (src[j] === '=') j++;
        if (src[j] === '[') {
          const level = j - i - 2;
          const close = ']' + '='.repeat(level) + ']';
          const e = src.indexOf(close, j + 1);
          end = e < 0 ? n : e + close.length;
        }
      }
      if (end === undefined) {
        const e = src.indexOf('\n', i);
        end = e < 0 ? n : e;
      }
      out += span('tok-comment', src.slice(i, end));
      i = end;
      continue;
    }

    // 字符串
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < n) {
        if (src[e] === '\\') {
          e += 2;
          continue;
        }
        if (src[e] === c) {
          e++;
          break;
        }
        if (src[e] === '\n') break;
        e++;
      }
      if (e > n) e = n;
      out += span('tok-string', src.slice(i, e));
      i = e;
      continue;
    }
    if (c === '[' && src[i + 1] === '[') {
      const e = src.indexOf(']]', i + 2);
      const end = e < 0 ? n : e + 2;
      out += span('tok-string', src.slice(i, end));
      i = end;
      continue;
    }

    // 数字
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
      const t = m ? m[0] : c;
      out += span('tok-number', t);
      i += t.length;
      continue;
    }

    // 标识符 / 关键字
    if (/[A-Za-z_]/.test(c)) {
      let e = i + 1;
      while (e < n && /[A-Za-z0-9_]/.test(src[e])) e++;
      const w = src.slice(i, e);
      let cls = '';
      if (LUA_KEYWORDS.has(w)) cls = w === 'true' || w === 'false' || w === 'nil' ? 'tok-boolean' : 'tok-keyword';
      else if (LUA_BUILTINS.has(w)) cls = 'tok-builtin';
      else {
        let j = e;
        while (j < n && (src[j] === ' ' || src[j] === '\t')) j++;
        if (src[j] === '(') cls = 'tok-func';
      }
      out += cls ? span(cls, w) : escapeHtml(w);
      i = e;
      continue;
    }

    out += escapeHtml(c);
    i++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 源码同步与面板刷新
// ---------------------------------------------------------------------------
function computeDiff(oldText, newText) {
  let p = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (p < minLen && oldText[p] === newText[p]) p++;
  let s = 0;
  while (s < oldText.length - p && s < newText.length - p &&
         oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]) s++;
  return { start: p, end: oldText.length - s, newText: newText.slice(p, newText.length - s) };
}

function refresh() {
  ctx = LuaParser.parseLua(state.text);
  renderPanel();
  updateToolbar();
}

function updateToolbar() {
  els.fileName.textContent = state.fileName || '';
  els.fileName.title = state.fileName || '';
  els.dirtyBadge.hidden = !state.isDirty;
  if (els.emptyHint) els.emptyHint.hidden = !!state.fileName;
  updatePinButton();
}

function updatePinButton() {
  if (!els.btnPin) return;
  const show = !!state.fileName && state.panelKind === 'single';
  els.btnPin.hidden = !show;
  els.btnPin.textContent = state.pinned ? '已固定' : '固定';
  els.btnPin.classList.toggle('active', state.pinned);
  els.btnPin.title = state.pinned
    ? '当前页签已固定；再次点击恢复为可复用的预览页签'
    : '固定当前页签；固定后打开其他声明会新建页签';
}

function refreshForLocalEdit() {
  ctx = LuaParser.parseLua(state.text);
  renderPanel();
  updateToolbar();
}

// 把编辑发给扩展，同时本地立即生效（乐观更新）
function postEdit(start, end, newText, statusMsg) {
  state.text = state.text.slice(0, start) + newText + state.text.slice(end);
  state.pendingEdits++;
  state.isDirty = true;
  vscodeApi.postMessage({ type: 'edit', start: start, end: end, newText: newText });
  refreshForLocalEdit();
  if (statusMsg) setStatus(statusMsg, false);
}

function sendHostEdit(start, end, newText) {
  state.pendingEdits++;
  state.isDirty = true;
  vscodeApi.postMessage({ type: 'edit', start: start, end: end, newText: newText });
}

function setStatus(msg, isError) {
  const el = document.createElement('div');
  el.className = 'status-item' + (isError ? ' error' : '');
  el.textContent = msg;
  els.statusOverlay.appendChild(el);
  while (els.statusOverlay.children.length > 4) els.statusOverlay.removeChild(els.statusOverlay.firstChild);
  setTimeout(() => {
    el.classList.add('fade');
    setTimeout(() => el.remove(), 420);
  }, 3600);
}

// ---------------------------------------------------------------------------
// 宿主消息
// ---------------------------------------------------------------------------
if (els.btnPin) {
  els.btnPin.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'pin', pinned: !state.pinned });
  });
}

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    state.text = typeof msg.text === 'string' ? msg.text : '';
    state.fileName = msg.fileName || '';
    state.isDirty = !!msg.isDirty;
    state.panelKind = msg.kind === 'overview' ? 'overview' : 'single';
    state.rootPath = Array.isArray(msg.path) ? msg.path.slice() : [];
    state.views = [];
    state.pinned = !!msg.pinned;
    state.pendingEdits = 0;
    state.clipboard = null;
    refresh();
    return;
  }

  if (msg.type === 'pinned') {
    state.pinned = !!msg.pinned;
    updatePinButton();
    return;
  }

  if (msg.type === 'update') {
    state.isDirty = !!msg.isDirty;
    const text = typeof msg.text === 'string' ? msg.text : '';
    if (state.pendingEdits > 0) {
      state.pendingEdits--;
      updateToolbar();
      if (state.pendingEdits > 0) return;
      if (text === state.text) return; // 自己的编辑回显
    }
    if (text !== state.text) {
      state.text = text;
      refreshForLocalEdit();
    } else {
      updateToolbar();
    }
    return;
  }

  if (msg.type === 'saved') {
    state.isDirty = false;
    updateToolbar();
    return;
  }

  if (msg.type === 'editFailed') {
    state.pendingEdits = Math.max(0, state.pendingEdits - 1);
    setStatus('编辑同步失败: ' + (msg.message || ''), true);
  }
});

// 启动
updateToolbar();
vscodeApi.postMessage({ type: 'ready' });
