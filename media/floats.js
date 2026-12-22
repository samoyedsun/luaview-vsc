'use strict';

// 脚本视图浮窗：表格 / 值 / 代码 三种模式（依赖 webview.js 中的全局 state、ctx、els、postEdit）

function nodeModes(node) {
  if (!node) return ['code'];
  return node.type === 'table' ? ['table', 'value', 'code'] : ['value', 'code'];
}

function findWindow(path) {
  const pk = LuaParser.pathKey(path);
  return state.windows.find((w) => w.pathKey === pk) || null;
}

function defaultRect() {
  const layer = els.floatLayer;
  const count = state.windows.length;
  const lw = layer.clientWidth || 320;
  const lh = layer.clientHeight || 480;
  const w = Math.max(160, Math.min(680, lw - 16));
  const h = Math.max(140, Math.min(400, lh - 32));
  return {
    w,
    h,
    x: Math.max(0, Math.min(8 + (count % 7) * 20, lw - w - 8)),
    y: Math.max(0, Math.min(8 + (count % 7) * 20, lh - h - 8)),
  };
}

function createWindow(path, mode) {
  const rect = defaultRect();
  const resolved = LuaParser.resolveFieldPath(ctx, path);
  const win = {
    id: ++state.seq,
    path: path.slice(),
    pathKey: LuaParser.pathKey(path),
    mode: mode || null,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    z: ++state.zTop,
    collapsed: new Set(),
  };
  const modes = nodeModes(resolved ? resolved.node : null);
  if (!win.mode || modes.indexOf(win.mode) < 0) {
    win.mode = !resolved || !resolved.node ? 'code' : resolved.node.type === 'table' ? 'table' : 'value';
  }
  state.windows.push(win);
  return win;
}

function openWindow(path, mode) {
  const resolved = LuaParser.resolveFieldPath(ctx, path);
  if (!resolved) {
    setStatus('声明或字段不存在: ' + path.join('.'), true);
    return null;
  }
  let win = findWindow(path);
  if (!win) {
    win = createWindow(path, mode);
  } else {
    const modes = nodeModes(resolved.node);
    if (mode && modes.indexOf(mode) >= 0) win.mode = mode;
    win.z = ++state.zTop;
  }
  renderFloats();
  return win;
}

function visualizeAll() {
  const targets = ctx.decls.filter((d) => (d.kind === 'var' && d.node) || d.kind === 'func');
  if (targets.length === 0) {
    setStatus('没有可可视化的顶层声明', true);
    return;
  }
  for (const d of targets) {
    const existing = findWindow([d.name]);
    if (existing) {
      existing.z = ++state.zTop;
    } else {
      createWindow([d.name]);
    }
  }
  renderFloats();
  setStatus('可视化全部：' + targets.length + ' 个顶层声明', false);
}

function windowInfo(win) {
  const res = LuaParser.resolveFieldPath(ctx, win.path);
  if (!res) return null;
  let range;
  if (win.path.length === 1) {
    range = { start: res.decl.declStart, end: res.decl.declEnd };
  } else if (!res.node) {
    return null;
  } else if (res.node.type === 'table') {
    range = { start: res.node.rangeStart, end: res.node.rangeEnd };
  } else {
    range = { start: res.node.valueStart, end: res.node.valueEnd };
  }
  return { decl: res.decl, node: res.node, range };
}

function renderFloats() {
  const layer = els.floatLayer;
  layer.innerHTML = '';
  const sorted = state.windows.slice().sort((a, b) => a.z - b.z);
  for (const win of sorted) layer.appendChild(buildFloatWindow(win));
  // 重建后 body 是全新元素，需在挂载到文档后再恢复各表格的滚动位置
  for (const win of sorted) {
    const g = win._gridRef;
    if (!g || !g.body) continue;
    if (win._scrollTop) g.body.scrollTop = win._scrollTop;
    if (win._scrollLeft) g.body.scrollLeft = win._scrollLeft;
  }
}

function buildFloatWindow(win) {
  const el = document.createElement('div');
  el.className = 'float-window';
  el.dataset.winId = String(win.id);
  el.style.left = win.x + 'px';
  el.style.top = win.y + 'px';
  el.style.width = win.w + 'px';
  el.style.height = win.h + 'px';
  el.style.zIndex = String(win.z);

  el.addEventListener('mousedown', () => {
    win.z = ++state.zTop;
    el.style.zIndex = String(win.z);
  });

  const header = document.createElement('div');
  header.className = 'float-header';
  header.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('select,button')) return;
    startDrag(win, el, e);
  });

  const title = document.createElement('div');
  title.className = 'float-title';
  title.textContent = win.path.join(' › ');
  title.title = win.path.join('.');
  header.appendChild(title);

  const info = windowInfo(win);
  const modes = nodeModes(info ? info.node : null);
  const labels = { table: '表格', value: '值', code: '代码' };
  const select = document.createElement('select');
  select.className = 'float-mode';
  select.title = '视图模式';
  for (const m of modes) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = labels[m];
    if (m === win.mode) opt.selected = true;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => {
    win.mode = select.value;
    renderFloats();
  });
  header.appendChild(select);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'float-close';
  closeBtn.textContent = '×';
  closeBtn.title = '关闭';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.windows = state.windows.filter((w) => w.id !== win.id);
    renderFloats();
  });
  header.appendChild(closeBtn);
  el.appendChild(header);

  const body = document.createElement('div');
  body.className = 'float-body';
  if (!info) {
    const miss = document.createElement('div');
    miss.className = 'float-missing';
    miss.textContent = '声明或字段已不存在：' + win.path.join('.');
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = '源码中已找不到对应定义，窗口暂时无法渲染；恢复定义后会自动重新出现。';
    miss.appendChild(sub);
    body.appendChild(miss);
  } else if (win.mode === 'table' && info.node && info.node.type === 'table') {
    body.appendChild(buildGridMode(win, info));
    win._gridRef.body = body;
    renderGridRows(win);
    body.addEventListener('scroll', () => {
      win._scrollTop = body.scrollTop;
      win._scrollLeft = body.scrollLeft;
      renderGridRows(win);
    }, { passive: true });
  } else if (win.mode === 'value') {
    body.appendChild(buildValueMode(win, info));
  } else {
    body.appendChild(buildCodeMode(win, info));
  }
  el.appendChild(body);

  const grip = document.createElement('div');
  grip.className = 'float-resize';
  grip.title = '拖动调整大小';
  grip.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    startResize(win, el, e);
  });
  el.appendChild(grip);
  return el;
}

function startDrag(win, el, e) {
  e.preventDefault();
  const sx = e.clientX;
  const sy = e.clientY;
  const ox = win.x;
  const oy = win.y;
  const layer = els.floatLayer;
  function onMove(ev) {
    const nx = Math.max(0, Math.min(layer.clientWidth - 80, ox + ev.clientX - sx));
    const ny = Math.max(0, Math.min(layer.clientHeight - 32, oy + ev.clientY - sy));
    win.x = nx;
    win.y = ny;
    el.style.left = nx + 'px';
    el.style.top = ny + 'px';
  }
  function onUp() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  }
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function startResize(win, el, e) {
  e.preventDefault();
  const sx = e.clientX;
  const sy = e.clientY;
  const ow = win.w;
  const oh = win.h;
  const layer = els.floatLayer;
  function onMove(ev) {
    const nw = Math.max(160, Math.min(Math.max(160, layer.clientWidth - win.x), ow + ev.clientX - sx));
    const nh = Math.max(140, Math.min(Math.max(140, layer.clientHeight - win.y), oh + ev.clientY - sy));
    win.w = nw;
    win.h = nh;
    el.style.width = nw + 'px';
    el.style.height = nh + 'px';
  }
  function onUp() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  }
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

// ------------------------------- 表格模式 -------------------------------
// 批量写回：按 offset 从大到小依次替换，避免多次编辑的偏移失效
function applyEdits(edits, statusMsg) {
  const sorted = edits.slice().sort((a, b) => b.start - a.start);
  for (const e of sorted) {
    state.text = state.text.slice(0, e.start) + e.newText + state.text.slice(e.end);
    state.pendingEdits++;
    state.isDirty = true;
    vscodeApi.postMessage({ type: 'edit', start: e.start, end: e.end, newText: e.newText });
  }
  refreshForLocalEdit();
  if (statusMsg) setStatus(statusMsg, false);
}

// 计算单个表项的源码文本（仅用于新增节点），indent 用于嵌套表的续行对齐
function entryRender(child, indent) {
  return LuaParser.serializeEntry(child, indent);
}

// 读取目标表的排版风格
function tableStyle(node) {
  return { multiline: !!node.multiline, indent: node.indent || '    ' };
}

// 原地插入一个表项：只新增文本，不动现有源码，从而保留注释与排版
// rawText 为复制来源的原始文本片段时直接使用，不做任何格式化
function insertEntry(node, child, statusMsg, rawText) {
  const { multiline, indent } = tableStyle(node);
  const text = rawText !== undefined ? rawText : entryRender(child, indent);
  if (node.children.length === 0) {
    if (multiline) {
      // 空的多行表：在右花括号前插入带缩进的一行
      postEdit(node.rangeEnd - 1, node.rangeEnd - 1, indent + text + '\n', statusMsg);
    } else {
      postEdit(node.rangeStart + 1, node.rangeStart + 1, text, statusMsg);
    }
    return;
  }
  const last = node.children[node.children.length - 1];
  if (last.sepEnd !== undefined) {
    // 最后一项后已有分隔符，在其后插入新项
    postEdit(last.sepEnd, last.sepEnd, (multiline ? '\n' + indent : ' ') + text, statusMsg);
  } else {
    // 最后一项后无分隔符，补分隔符再插入
    postEdit(last.entryEnd, last.entryEnd, (multiline ? ',\n' + indent : ', ') + text, statusMsg);
  }
}

// 原地删除一个表项：连同分隔符一起删除，保留其余原文
function deleteEntry(parent, child, statusMsg) {
  const idx = parent.children.indexOf(child);
  if (idx < 0) return;
  const text = state.text;
  let start = child.entryStart;
  let end = child.entryEnd;
  if (child.sepEnd !== undefined) {
    end = child.sepEnd; // 删除项及紧随其后的逗号/分号
  } else if (idx > 0) {
    const prev = parent.children[idx - 1];
    start = prev.sepEnd !== undefined ? prev.sepEnd : prev.entryEnd; // 删除前一项后的分隔符
  }
  // 若该项独占一行（多行表常见排版），连同所在行缩进与换行一并删除，避免留下空行
  if (idx === 0 || child.sepEnd !== undefined) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    let tail = end;
    while (tail < text.length && (text[tail] === ' ' || text[tail] === '\t' || text[tail] === '\r')) tail++;
    if (text[tail] === '\n' && /^[ \t]*$/.test(text.slice(lineStart, start))) {
      start = lineStart;
      end = tail + 1;
    }
  }
  postEdit(start, end, '', statusMsg);
}

function renameNodeKey(node, parent, newKey) {
  newKey = String(newKey).trim();
  if (!newKey || newKey === node.key) { renderFloats(); return; }
  const keyIsString = node.keyIsString || !LuaParser.isLuaNumber(newKey);
  postEdit(node.keyStart, node.keyEnd, LuaParser.renderKeyText(newKey, keyIsString), '已重命名键名: ' + newKey);
}

function toggleNodeKeyType(node, parent) {
  postEdit(node.keyStart, node.keyEnd, LuaParser.renderKeyText(node.key, !node.keyIsString), '已切换键类型');
}

function deleteNode(node, parent) {
  deleteEntry(parent, node, '已删除节点');
}

function addChild(node) {
  const spec = LuaParser.addChildKey(node);
  const child = {
    type: 'string', key: spec.key, keyIsString: spec.keyIsString,
    value: '', raw: '""', valueStart: -1, valueEnd: -1, keyStart: 0, keyEnd: 0,
  };
  insertEntry(node, child, '已添加子节点: ' + spec.key);
}

function copyNode(node) {
  const clip = LuaParser.cloneNode(node);
  // 记录原始源码片段（含尾随分隔符），粘贴时原样插入，避免重新格式化
  const end = node.sepEnd !== undefined ? node.sepEnd : node.entryEnd;
  clip._src = state.text.slice(node.entryStart, end);
  if (node.keyStart !== undefined) {
    clip._keyStart = node.keyStart - node.entryStart;
    clip._keyEnd = node.keyEnd - node.entryStart;
  }
  state.clipboard = clip;
  setStatus('已复制节点: ' + node.key, false);
}

// 粘贴时若键名冲突，只在原始文本中替换键的部分，其余字符保持不变
function patchClipboardKey(clip, spec) {
  if (typeof clip._keyStart !== 'number' || typeof clip._src !== 'string') return null;
  const replacement = clip.keyIsString ? LuaParser.renderKeyText(spec.key, true) : spec.key;
  return clip._src.slice(0, clip._keyStart) + replacement + clip._src.slice(clip._keyEnd);
}

function pasteNode(node) {
  if (!state.clipboard) { setStatus('剪贴板为空，请先复制节点', true); return; }
  const child = LuaParser.cloneNode(state.clipboard);
  let text = child._src;
  if (child.keyStart !== undefined) {
    const spec = LuaParser.uniqueKey(node, child.key, child.keyIsString);
    if (spec.key !== child.key || spec.keyIsString !== child.keyIsString) {
      const patched = patchClipboardKey(child, spec);
      if (patched !== null) text = patched;
      else text = undefined; // 缺少原始片段时退回序列化
    }
    child.key = spec.key;
    child.keyIsString = spec.keyIsString;
  }
  insertEntry(node, child, '已粘贴节点', text);
}

function deleteField(child, parent) {
  deleteEntry(parent, child, '已删除字段');
}

function renameColumn(root, colKey, colIsString, newKey) {
  newKey = String(newKey).trim();
  if (!newKey || newKey === colKey) return;
  const nodes = LuaParser.collectScalarKeyNodes(root).filter((n) => n.keyIsString === colIsString && n.key === colKey);
  if (nodes.length === 0) return;
  applyEdits(nodes.map((n) => ({ start: n.keyStart, end: n.keyEnd, newText: LuaParser.renderKeyText(newKey, colIsString) })),
    '已重命名字段: ' + newKey);
}

const GRID_VIRTUALIZE_THRESHOLD = 200;
const GRID_OVERSCAN = 12;
const GRID_ROW_H = 30; // 与 webview.css 中 table.grid td 的高度保持一致

function buildGridMode(win, info) {
  const node = info.node;
  const columns = LuaParser.collectGridColumns(node);
  const rows = LuaParser.collectGridRows(node, win.collapsed);

  const wrap = document.createElement('div');
  wrap.className = 'grid-wrap';
  const table = document.createElement('table');
  table.className = 'grid';

  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  const thNum = document.createElement('th');
  thNum.className = 'col-num';
  thNum.textContent = '行';
  hr.appendChild(thNum);
  const thNode = document.createElement('th');
  thNode.textContent = '节点';
  hr.appendChild(thNode);
  for (const col of columns) {
    const th = document.createElement('th');
    th.className = col.isString ? 'col-str' : 'col-numeric';
    th.textContent = col.isString ? col.key : '[' + col.key + ']';
    th.title = '点击重命名该字段（全文档生效）';
    th.addEventListener('click', () => {
      const input = document.createElement('input');
      input.className = 'grid-th-edit';
      input.value = col.key;
      th.textContent = '';
      th.appendChild(input);
      input.focus();
      input.select();
      let committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        renameColumn(node, col.key, col.isString, input.value);
      };
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') renderFloats();
      });
    });
    hr.appendChild(th);
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  wrap.appendChild(table);

  win._gridRef = { win, columns, rows, tbody, body: null };
  return wrap;
}

function buildGridRow(g, i) {
  const win = g.win;
  const columns = g.columns;
  const row = g.rows[i];
  const tr = document.createElement('tr');
  const tdNum = document.createElement('td');
  tdNum.className = 'row-num';
  tdNum.textContent = String(row.number);
  tr.appendChild(tdNum);

  const tdNode = document.createElement('td');
  tdNode.className = 'node-cell';
  const indent = document.createElement('span');
  indent.style.display = 'inline-block';
  indent.style.width = row.depth * 14 + 'px';
  tdNode.appendChild(indent);

  const hasChildTables = row.node.children.some((c) => c.type === 'table');
  if (hasChildTables) {
    const btn = document.createElement('span');
    btn.className = 'fold-btn';
    const collapsed = win.collapsed.has(row.pathKey);
    btn.textContent = collapsed ? '▸' : '▾';
    btn.title = collapsed ? '展开' : '折叠';
    btn.addEventListener('click', () => {
      if (win.collapsed.has(row.pathKey)) win.collapsed.delete(row.pathKey);
      else win.collapsed.add(row.pathKey);
      renderFloats();
    });
    tdNode.appendChild(btn);
  } else {
    const sp = document.createElement('span');
    sp.className = 'fold-spacer';
    tdNode.appendChild(sp);
  }

  const isRoot = row.depth === 0;
  const keySpan = document.createElement('span');
  keySpan.className = 'tree-key ' + (isRoot ? 'root' : row.node.keyIsString ? 'str' : 'num');
  keySpan.textContent = isRoot
    ? win.path[win.path.length - 1]
    : row.node.keyIsString ? row.node.key : '[' + row.node.key + ']';
  tdNode.appendChild(keySpan);

  if (!isRoot && row.node.keyStart !== undefined) {
    keySpan.title = '点击重命名键名';
    keySpan.style.cursor = 'pointer';
    keySpan.addEventListener('click', () => {
      const input = document.createElement('input');
      input.className = 'tree-key-edit';
      input.value = row.node.key;
      keySpan.replaceWith(input);
      input.focus();
      input.select();
      const commit = () => renameNodeKey(row.node, row.parent, input.value);
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') renderFloats();
      });
    });

    const typeBtn = document.createElement('button');
    typeBtn.className = 'key-type-btn';
    typeBtn.textContent = row.node.keyIsString ? 'Aa' : '123';
    typeBtn.title = '切换键类型（字符串 / 数字）';
    typeBtn.addEventListener('click', () => toggleNodeKeyType(row.node, row.parent));
    tdNode.appendChild(typeBtn);
  }

  if (row.node.children.length > 0) {
    const cnt = document.createElement('span');
    cnt.className = 'tree-count';
    cnt.textContent = '{' + row.node.children.length + '}';
    tdNode.appendChild(cnt);
  }

  const addBtn = document.createElement('button');
  addBtn.className = 'node-btn';
  addBtn.textContent = '+';
  addBtn.title = '添加子节点';
  addBtn.addEventListener('click', () => addChild(row.node));
  tdNode.appendChild(addBtn);

  const copyBtn = document.createElement('button');
  copyBtn.className = 'node-btn';
  copyBtn.textContent = '复制';
  copyBtn.title = '复制该节点（含子树）';
  copyBtn.addEventListener('click', () => copyNode(row.node));
  tdNode.appendChild(copyBtn);

  const pasteBtn = document.createElement('button');
  pasteBtn.className = 'node-btn';
  pasteBtn.textContent = '粘贴';
  pasteBtn.title = '将剪贴板节点粘贴为子节点';
  pasteBtn.addEventListener('click', () => pasteNode(row.node));
  tdNode.appendChild(pasteBtn);

  if (!isRoot) {
    const delBtn = document.createElement('button');
    delBtn.className = 'node-btn danger';
    delBtn.textContent = 'x';
    delBtn.title = '删除该节点';
    delBtn.addEventListener('click', () => deleteNode(row.node, row.parent));
    tdNode.appendChild(delBtn);
  }
  tr.appendChild(tdNode);

  for (const col of columns) {
    const td = document.createElement('td');
    td.className = 'cell';
    const child = row.node.children.find((c) => c.key === col.key && !!c.keyIsString === col.isString);
    if (child && child.type !== 'table') td.appendChild(buildScalarCell(child, row.node));
    tr.appendChild(td);
  }
  return tr;
}

function fillGridRows(g, first, last) {
  const total = g.rows.length;
  const colSpan = 2 + g.columns.length;
  g.tbody.textContent = '';
  if (first > 0) {
    const tr = document.createElement('tr');
    tr.style.height = (first * GRID_ROW_H) + 'px';
    const td = document.createElement('td');
    td.colSpan = colSpan;
    td.style.padding = '0';
    td.style.border = 'none';
    tr.appendChild(td);
    g.tbody.appendChild(tr);
  }
  for (let i = first; i < last; i++) g.tbody.appendChild(buildGridRow(g, i));
  if (last < total) {
    const tr = document.createElement('tr');
    tr.style.height = ((total - last) * GRID_ROW_H) + 'px';
    const td = document.createElement('td');
    td.colSpan = colSpan;
    td.style.padding = '0';
    td.style.border = 'none';
    tr.appendChild(td);
    g.tbody.appendChild(tr);
  }
}

function renderGridRows(win) {
  const g = win._gridRef;
  if (!g) return;
  const total = g.rows.length;
  if (total <= GRID_VIRTUALIZE_THRESHOLD) {
    fillGridRows(g, 0, total);
    return;
  }
  const body = g.body;
  const top = win._scrollTop || 0;
  const viewH = (body && body.clientHeight) || 400;
  let first = Math.max(0, Math.floor(top / GRID_ROW_H) - GRID_OVERSCAN);
  let last = Math.min(total, Math.ceil((top + viewH) / GRID_ROW_H) + GRID_OVERSCAN);
  if (last <= first) last = Math.min(total, first + GRID_OVERSCAN * 2 + 10);
  fillGridRows(g, first, last);
}

function buildScalarCell(node, parent) {
  const box = document.createElement('div');
  box.className = 'cell-box';

  if (node.type === 'boolean') {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'cell-bool';
    cb.checked = !!node.value;
    cb.addEventListener('change', () => commitScalar(node, cb.checked, 'boolean'));
    box.appendChild(cb);
  } else if (node.type === 'nil') {
    const span = document.createElement('span');
    span.className = 'cell-nil';
    span.textContent = 'nil';
    box.appendChild(span);
  } else {
    const input = document.createElement('input');
    input.className = 'cell-input' + (node.type === 'reference' ? ' cell-ref' : '');
    input.spellcheck = false;
    input.value = node.type === 'string' ? node.value : node.raw;
    input.title = node.type === 'string' ? '字符串' : node.type === 'number' ? '数字' : '表达式引用';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
    });
    input.addEventListener('change', () => commitScalar(node, input.value, node.type));
    box.appendChild(input);
  }

  const typeSel = document.createElement('select');
  typeSel.className = 'cell-type';
  typeSel.title = '类型';
  for (const t of ['string', 'number', 'boolean', 'nil', 'table', 'reference']) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = t;
    if (t === node.type) opt.selected = true;
    typeSel.appendChild(opt);
  }
  typeSel.addEventListener('change', () => convertNodeType(node, typeSel.value));
  box.appendChild(typeSel);

  const delBtn = document.createElement('button');
  delBtn.className = 'cell-del';
  delBtn.textContent = 'x';
  delBtn.title = '删除该字段';
  delBtn.addEventListener('click', () => deleteField(node, parent));
  box.appendChild(delBtn);

  return box;
}

function commitScalar(node, input, type) {
  let newRaw;
  if (type === 'string') {
    if (node.type === 'string' && node.value === input) return;
    newRaw = LuaParser.encodeLuaString(input);
  } else if (type === 'number') {
    const v = String(input).trim();
    if (!/^[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/.test(v)) {
      setStatus('数字格式无效: ' + v, true);
      renderFloats();
      return;
    }
    if (node.raw === v) return;
    newRaw = v;
  } else if (type === 'boolean') {
    newRaw = input ? 'true' : 'false';
    if (node.raw === newRaw) return;
  } else if (type === 'reference') {
    const v = String(input).trim();
    if (!v) {
      setStatus('表达式引用不能为空', true);
      renderFloats();
      return;
    }
    if (node.raw === v) return;
    newRaw = v;
  } else {
    return;
  }
  postEdit(node.valueStart, node.valueEnd, newRaw, '已写回：' + node.raw + ' → ' + newRaw);
}

// ------------------------------- 值模式 -------------------------------
function buildValueMode(win, info) {
  const node = info.node;
  const panel = document.createElement('div');
  panel.className = 'value-panel';

  const nameRow = document.createElement('div');
  nameRow.className = 'vf-row';
  const nameLabel = document.createElement('div');
  nameLabel.className = 'vf-label';
  nameLabel.textContent = '变量名';
  const nameVal = document.createElement('div');
  nameVal.className = 'vf-name';
  nameVal.textContent = win.path.join('.');
  nameRow.appendChild(nameLabel);
  nameRow.appendChild(nameVal);
  panel.appendChild(nameRow);

  if (!node) {
    const hint = document.createElement('div');
    hint.className = 'vf-hint';
    hint.textContent = '该声明没有可展示的表达式节点（如函数定义），仅支持代码模式。';
    panel.appendChild(hint);
    return panel;
  }

  if (node.type === 'table') {
    const typeRow = document.createElement('div');
    typeRow.className = 'vf-row';
    const tl = document.createElement('div');
    tl.className = 'vf-label';
    tl.textContent = '类型';
    const tv = document.createElement('div');
    tv.className = 'vf-name';
    tv.textContent = 'table';
    typeRow.appendChild(tl);
    typeRow.appendChild(tv);
    panel.appendChild(typeRow);
    const hint = document.createElement('div');
    hint.className = 'vf-hint';
    hint.textContent = '表节点包含 ' + node.children.length + ' 个直接子节点。请切换到「表格」模式查看网格，或「代码」模式编辑原始代码。';
    panel.appendChild(hint);
    return panel;
  }

  const typeRow = document.createElement('div');
  typeRow.className = 'vf-row';
  const typeLabel = document.createElement('div');
  typeLabel.className = 'vf-label';
  typeLabel.textContent = '类型';
  const typeSelect = document.createElement('select');
  typeSelect.className = 'vf-select';
  for (const t of ['string', 'number', 'boolean', 'nil', 'reference']) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = t;
    if (t === node.type) opt.selected = true;
    typeSelect.appendChild(opt);
  }
  typeSelect.addEventListener('change', () => convertNodeType(node, typeSelect.value));
  typeRow.appendChild(typeLabel);
  typeRow.appendChild(typeSelect);
  panel.appendChild(typeRow);

  const valRow = document.createElement('div');
  valRow.className = 'vf-row';
  const valLabel = document.createElement('div');
  valLabel.className = 'vf-label';
  valLabel.textContent = '值';
  valRow.appendChild(valLabel);

  if (node.type === 'boolean') {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'vf-check';
    cb.checked = !!node.value;
    cb.addEventListener('change', () => commitScalar(node, cb.checked, 'boolean'));
    valRow.appendChild(cb);
  } else if (node.type === 'nil') {
    const span = document.createElement('span');
    span.className = 'cell-nil';
    span.textContent = 'nil（空值）';
    valRow.appendChild(span);
  } else {
    const input = document.createElement('input');
    input.className = 'vf-input' + (node.type === 'reference' ? ' cell-ref' : '');
    input.spellcheck = false;
    input.value = node.type === 'string' ? node.value : node.raw;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
    });
    input.addEventListener('change', () => commitScalar(node, input.value, node.type));
    valRow.appendChild(input);
  }
  panel.appendChild(valRow);

  const hint = document.createElement('div');
  hint.className = 'vf-hint';
  hint.textContent = '修改后立即写回源码（保留周围注释与格式）；在编辑器中按 Ctrl+S 保存文件。';
  panel.appendChild(hint);
  return panel;
}

function convertNodeType(node, newType) {
  if (newType === node.type) return;
  const defaults = { string: '""', number: '0', boolean: 'true', nil: 'nil', table: '{}', reference: 'nil' };
  postEdit(node.valueStart, node.valueEnd, defaults[newType], '已转换类型：' + node.type + ' → ' + newType);
}

// ------------------------------- 代码模式 -------------------------------
function buildCodeMode(win, info) {
  const code = state.text.slice(info.range.start, info.range.end);
  const wrap = document.createElement('div');
  wrap.className = 'code-mode';

  const editor = document.createElement('div');
  editor.className = 'float-code-wrap';

  // 行号列（独立于滚动区，纵向滚动时用 transform 跟随）
  const gutter = document.createElement('div');
  gutter.className = 'float-code-gutter';
  const gutterInner = document.createElement('div');
  gutterInner.className = 'float-code-gutter-inner';
  gutter.appendChild(gutterInner);
  editor.appendChild(gutter);

  // 滚动区：高亮层 + 透明输入层叠加
  const scroll = document.createElement('div');
  scroll.className = 'float-code-scroll';
  const inner = document.createElement('div');
  inner.className = 'float-code-inner';

  const pre = document.createElement('pre');
  pre.className = 'float-code-highlight';
  pre.setAttribute('aria-hidden', 'true');
  pre.innerHTML = highlightLua(code);

  const ta = document.createElement('textarea');
  ta.className = 'float-code-area';
  ta.spellcheck = false;
  ta.wrap = 'off';
  ta.value = code;

  inner.appendChild(pre);
  inner.appendChild(ta);
  scroll.appendChild(inner);
  editor.appendChild(scroll);
  wrap.appendChild(editor);

  // 生成行号
  const lineCount = code.split('\n').length;
  let g = '';
  for (let i = 1; i <= lineCount; i++) g += '<div class="float-code-gutter-line">' + i + '</div>';
  gutterInner.innerHTML = g;

  scroll.addEventListener('scroll', () => {
    gutterInner.style.transform = 'translateY(' + -scroll.scrollTop + 'px)';
  }, { passive: true });

  // 实时同步状态：片段起点固定，终点随编辑变化
  let curVal = code;

  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart;
      const epos = ta.selectionEnd;
      ta.setRangeText('    ', s, epos, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      ta.blur();
    }
  });

  // 输入时立即同步源码与扩展，不重建浮窗（避免打断编辑）
  ta.addEventListener('input', () => {
    const val = ta.value;
    if (val === curVal) return;
    if (!val.trim()) return; // 清空暂不写回，失焦时统一处理
    const d = computeDiff(curVal, val);
    const gStart = info.range.start + d.start;
    const gEnd = info.range.start + d.end;
    state.text = state.text.slice(0, gStart) + d.newText + state.text.slice(gEnd);
    curVal = val;
    sendHostEdit(gStart, gEnd, d.newText);
    updateToolbar();
    pre.innerHTML = highlightLua(val);
    const lc = val.split('\n').length;
    let g = '';
    for (let i = 1; i <= lc; i++) g += '<div class="float-code-gutter-line">' + i + '</div>';
    gutterInner.innerHTML = g;
    gutterInner.style.transform = 'translateY(' + -scroll.scrollTop + 'px)';
  });

  ta.addEventListener('change', () => {
    const val = ta.value;
    if (val === code) return;
    if (!val.trim()) {
      setStatus('代码内容不能为空', true);
      renderFloats();
      return;
    }
    if (val !== curVal) {
      const d = computeDiff(curVal, val);
      const gStart = info.range.start + d.start;
      const gEnd = info.range.start + d.end;
      state.text = state.text.slice(0, gStart) + d.newText + state.text.slice(gEnd);
      curVal = val;
      sendHostEdit(gStart, gEnd, d.newText);
    }
    setStatus('已写回代码：' + win.path.join('.'), false);
    refreshForLocalEdit();
  });

  const hint = document.createElement('div');
  hint.className = 'float-code-hint';
  hint.textContent = '编辑实时同步到源码（偏移 ' + info.range.start + '..' + info.range.end + '）';
  wrap.appendChild(hint);
  return wrap;
}
