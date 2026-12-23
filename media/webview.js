'use strict';

// 与扩展宿主通信；在纯浏览器预览（test/preview.html）下是可用的空实现
const vscodeApi = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {} };

let ctx = null;
const state = {
  text: '',
  fileName: '',
  isDirty: false,
  panelKind: 'single',
  rootPath: [],
  views: [],
  pinned: false,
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
// 源码同步与面板刷新
// ---------------------------------------------------------------------------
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
  els.btnPin.textContent = state.pinned ? 'Pinned' : 'Pin';
  els.btnPin.classList.toggle('active', state.pinned);
  els.btnPin.title = state.pinned
    ? 'This tab is pinned; click again to restore it as a reusable preview tab'
    : 'Pin the current tab; when pinned, opening another declaration creates a new tab';
}

// 文本变化后重新解析并整块重绘（init、外部更新、本地编辑共用）
function refreshFromText() {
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
  refreshFromText();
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
    refreshFromText();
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
      refreshFromText();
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
    setStatus('Failed to sync edit: ' + (msg.message || ''), true);
  }
});

// 启动
updateToolbar();
vscodeApi.postMessage({ type: 'ready' });
