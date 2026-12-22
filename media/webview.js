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
  windows: [],
  seq: 0,
  zTop: 10,
  pendingEdits: 0,
  clipboard: null,
};

const els = {
  fileName: document.getElementById('fileName'),
  dirtyBadge: document.getElementById('dirtyBadge'),
  btnVisualizeAll: document.getElementById('btnVisualizeAll'),
  btnRun: document.getElementById('btnRun'),
  gutterInner: document.getElementById('gutterInner'),
  codePane: document.getElementById('codePane'),
  codeInner: document.getElementById('codeInner'),
  highlight: document.getElementById('highlight'),
  codeInput: document.getElementById('codeInput'),
  floatLayer: document.getElementById('floatLayer'),
  statusOverlay: document.getElementById('statusOverlay'),
  outputPanel: document.getElementById('outputPanel'),
  contextMenu: document.getElementById('contextMenu'),
};

// ---------------------------------------------------------------------------
// 代码高亮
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
// 编辑器渲染与同步
// ---------------------------------------------------------------------------
function renderEditor() {
  els.highlight.innerHTML = highlightLua(state.text);
  const lineCount = state.text.split('\n').length;
  let g = '';
  for (let i = 1; i <= lineCount; i++) g += '<div class="gutter-line">' + i + '</div>';
  els.gutterInner.innerHTML = g;
  els.gutterInner.style.transform = 'translateY(' + -els.codePane.scrollTop + 'px)';
}

function computeDiff(oldText, newText) {
  let p = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (p < minLen && oldText[p] === newText[p]) p++;
  let s = 0;
  while (s < oldText.length - p && s < newText.length - p &&
         oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]) s++;
  return { start: p, end: oldText.length - s, newText: newText.slice(p, newText.length - s) };
}

// 把 state.text 同步到 textarea，并尽量保持原光标位置
function syncCodeInput() {
  if (els.codeInput.value === state.text) return;
  const old = els.codeInput.value;
  const oldPos = els.codeInput.selectionStart;
  const d = computeDiff(old, state.text);
  const oldMidEnd = d.end;
  const newMidEnd = d.start + d.newText.length;
  let pos = oldPos;
  if (oldPos <= d.start) pos = oldPos;
  else if (oldPos >= oldMidEnd) pos = oldPos + (newMidEnd - oldMidEnd);
  else pos = d.start;
  pos = Math.max(0, Math.min(state.text.length, pos));
  els.codeInput.value = state.text;
  if (document.activeElement === els.codeInput) {
    try {
      els.codeInput.setSelectionRange(pos, pos);
    } catch (e) { /* ignore */ }
  }
}

function refresh() {
  ctx = LuaParser.parseLua(state.text);
  renderEditor();
  renderFloats();
  updateToolbar();
}

function updateToolbar() {
  els.fileName.textContent = state.fileName || '';
  els.dirtyBadge.hidden = !state.isDirty;
}

function refreshForLocalEdit() {
  ctx = LuaParser.parseLua(state.text);
  renderEditor();
  renderFloats();
  updateToolbar();
}

// 把编辑发给扩展，同时本地立即生效（乐观更新）
function postEdit(start, end, newText, statusMsg) {
  state.text = state.text.slice(0, start) + newText + state.text.slice(end);
  state.pendingEdits++;
  state.isDirty = true;
  vscodeApi.postMessage({ type: 'edit', start: start, end: end, newText: newText });
  els.codeInput.value = state.text;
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
// 右键菜单与定位
// ---------------------------------------------------------------------------
function hideMenu() {
  els.contextMenu.hidden = true;
  els.contextMenu.innerHTML = '';
}

function showMenu(items, x, y) {
  els.contextMenu.innerHTML = '';
  for (const it of items) {
    const div = document.createElement('div');
    div.className = 'ctx-item' + (it.enabled === false ? ' disabled' : '');
    div.textContent = it.label;
    if (it.enabled !== false) {
      div.addEventListener('click', () => {
        hideMenu();
        it.action();
      });
    }
    els.contextMenu.appendChild(div);
  }
  els.contextMenu.hidden = false;
  els.contextMenu.style.left = x + 'px';
  els.contextMenu.style.top = y + 'px';
  const rect = els.contextMenu.getBoundingClientRect();
  if (rect.right > window.innerWidth) els.contextMenu.style.left = Math.max(4, window.innerWidth - rect.width - 6) + 'px';
  if (rect.bottom > window.innerHeight) els.contextMenu.style.top = Math.max(4, window.innerHeight - rect.height - 6) + 'px';
}

// 用高亮层（与源码逐字符对应）反算鼠标位置对应的文本偏移（UTF-16 下标）
function offsetFromPoint(x, y) {
  let offset = -1;
  const prevVisibility = els.codeInput.style.visibility;
  els.codeInput.style.visibility = 'hidden';
  try {
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      if (range && els.highlight.contains(range.startContainer)) {
        const pre = document.createRange();
        pre.selectNodeContents(els.highlight);
        pre.setEnd(range.startContainer, range.startOffset);
        offset = pre.toString().length;
      }
    }
  } catch (e) {
    offset = -1;
  }
  els.codeInput.style.visibility = prevVisibility;
  if (offset < 0) offset = els.codeInput.selectionStart || 0;
  return Math.max(0, Math.min(state.text.length, offset));
}

function gotoOffset(pos) {
  pos = Math.max(0, Math.min(state.text.length, pos));
  const line = state.text.slice(0, pos).split('\n').length;
  els.codePane.scrollTop = Math.max(0, (line - 4) * 22);
  els.codeInput.focus();
  try {
    els.codeInput.setSelectionRange(pos, pos);
  } catch (e) { /* ignore */ }
  setStatus('已跳转到定义（第 ' + line + ' 行）', false);
}

function onContextMenu(e) {
  e.preventDefault();
  openMenuForOffset(offsetFromPoint(e.clientX, e.clientY), e.clientX, e.clientY);
}

function openMenuForOffset(offset, x, y) {
  const r = LuaParser.analyzeIdentifier(ctx, offset);
  const items = [];
  if (r.kind === 'FieldDef') {
    items.push({ label: '可视化字段: ' + r.fieldPath.join('.'), action: () => openWindow(r.fieldPath) });
  } else if (r.kind === 'TopLevelDef') {
    items.push({ label: '可视化变量: ' + r.name, action: () => openWindow([r.name]) });
  } else if (r.kind === 'LocalDef') {
    items.push({ label: '局部变量暂不支持可视化: ' + r.name, enabled: false });
  } else if (r.kind === 'Reference') {
    if (r.hasDefinition && r.defPos >= 0) {
      items.push({ label: '跳转到定义: ' + r.defLabel, action: () => gotoOffset(r.defPos) });
    } else {
      items.push({ label: '未找到定义: ' + r.name, enabled: false });
    }
  } else {
    items.push({ label: '可视化全部', action: () => visualizeAll() });
  }
  showMenu(items, x, y);
}

// ---------------------------------------------------------------------------
// 事件绑定
// ---------------------------------------------------------------------------
els.codeInput.addEventListener('input', () => {
  const newText = els.codeInput.value;
  if (newText === state.text) return;
  const d = computeDiff(state.text, newText);
  state.text = newText;
  sendHostEdit(d.start, d.end, d.newText);
  refreshForLocalEdit();
});

els.codeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const s = els.codeInput.selectionStart;
    const epos = els.codeInput.selectionEnd;
    els.codeInput.setRangeText('    ', s, epos, 'end');
    els.codeInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
});

els.codeInput.addEventListener('contextmenu', onContextMenu);
els.codeInput.addEventListener('scroll', () => {
  els.gutterInner.style.transform = 'translateY(' + -els.codePane.scrollTop + 'px)';
});

els.codePane.addEventListener('scroll', () => {
  els.gutterInner.style.transform = 'translateY(' + -els.codePane.scrollTop + 'px)';
});

els.btnVisualizeAll.addEventListener('click', () => visualizeAll());

// 运行 Lua：把当前文本发给扩展端执行，结果回填输出面板
function showOutput(output, ok) {
  const panel = els.outputPanel;
  panel.hidden = false;
  panel.className = 'output-panel ' + (ok ? 'ok' : 'err');
  panel.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'output-head';
  const title = document.createElement('span');
  title.className = 'output-title';
  title.textContent = ok ? '运行完成' : '执行错误';
  head.appendChild(title);
  const close = document.createElement('button');
  close.className = 'output-close';
  close.textContent = '×';
  close.title = '关闭输出面板';
  close.addEventListener('click', () => { panel.hidden = true; });
  head.appendChild(close);
  panel.appendChild(head);

  const body = document.createElement('pre');
  body.className = 'output-body';
  const MAX_LINES = 200;
  let text = String(output == null ? '' : output);
  const lines = text.split('\n');
  let omitted = 0;
  if (lines.length > MAX_LINES) {
    omitted = lines.length - MAX_LINES;
    lines.splice(0, omitted);
    text = lines.join('\n');
  }
  body.textContent = text || (ok ? '（无输出）' : '（无错误信息）');
  panel.appendChild(body);

  if (omitted > 0) {
    const note = document.createElement('div');
    note.className = 'output-note';
    note.textContent = '已省略开头的 ' + omitted + ' 行';
    panel.appendChild(note);
  }
}

els.btnRun.addEventListener('click', () => {
  setStatus('正在运行…', false);
  els.outputPanel.hidden = true;
  vscodeApi.postMessage({ type: 'run', text: els.codeInput.value });
});

document.addEventListener('mousedown', (e) => {
  if (!els.contextMenu.hidden && !els.contextMenu.contains(e.target)) hideMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideMenu();
});
window.addEventListener('resize', () => hideMenu());
window.addEventListener('blur', () => hideMenu());

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    state.text = typeof msg.text === 'string' ? msg.text : '';
    state.fileName = msg.fileName || '';
    state.isDirty = !!msg.isDirty;
    state.windows = [];
    state.pendingEdits = 0;
    els.codeInput.value = state.text;
    refresh();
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
      syncCodeInput();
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

  if (msg.type === 'runResult') {
    const output = typeof msg.output === 'string' ? msg.output : '';
    const ok = !!msg.ok;
    if (ok && output.trim() === '') setStatus('运行完成（无输出）', false);
    else setStatus(ok ? '运行完成' : '执行错误', !ok);
    showOutput(output, ok);
  }
});

// 启动
updateToolbar();
vscodeApi.postMessage({ type: 'ready' });
