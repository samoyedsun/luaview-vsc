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
  const maxW = Math.max(340, layer.clientWidth - 40);
  const maxH = Math.max(200, layer.clientHeight - 36);
  const w = Math.min(680, maxW);
  const h = Math.min(400, maxH);
  return {
    w,
    h,
    x: Math.max(0, Math.min(24 + (count % 7) * 28, layer.clientWidth - w - 8)),
    y: Math.max(0, Math.min(16 + (count % 7) * 24, layer.clientHeight - h - 8)),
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
  const targets = ctx.decls.filter((d) => d.kind === 'var' && d.node);
  if (targets.length === 0) {
    setStatus('没有可可视化的顶层变量', true);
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
  setStatus('可视化全部：' + targets.length + ' 个顶层变量', false);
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
    const nw = Math.max(340, Math.min(layer.clientWidth - win.x, ow + ev.clientX - sx));
    const nh = Math.max(200, Math.min(layer.clientHeight - win.y, oh + ev.clientY - sy));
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
  els.codeInput.value = state.text;
  refreshForLocalEdit();
  if (statusMsg) setStatus(statusMsg, false);
}

// 重写某个表节点的源码内容（结构编辑用，重新序列化整段 { ... }）
function rewriteTable(node, statusMsg) {
  postEdit(node.rangeStart, node.rangeEnd, LuaParser.serializeNode(node), statusMsg);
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
  const idx = parent.children.indexOf(node);
  if (idx < 0) return;
  parent.children.splice(idx, 1);
  rewriteTable(parent, '已删除节点');
}

function addChild(node) {
  const spec = LuaParser.addChildKey(node);
  const child = {
    type: 'string', key: spec.key, keyIsString: spec.keyIsString,
    value: '', raw: '""', valueStart: -1, valueEnd: -1, keyStart: 0, keyEnd: 0,
  };
  node.children.push(child);
  rewriteTable(node, '已添加子节点: ' + spec.key);
}

function copyNode(node) {
  state.clipboard = LuaParser.cloneNode(node);
  setStatus('已复制节点: ' + node.key, false);
}

function pasteNode(node) {
  if (!state.clipboard) { setStatus('剪贴板为空，请先复制节点', true); return; }
  node.children.push(LuaParser.cloneNode(state.clipboard));
  rewriteTable(node, '已粘贴节点');
}

function deleteField(child, parent) {
  const idx = parent.children.indexOf(child);
  if (idx < 0) return;
  parent.children.splice(idx, 1);
  rewriteTable(parent, '已删除字段');
}

function renameColumn(root, colKey, colIsString, newKey) {
  newKey = String(newKey).trim();
  if (!newKey || newKey === colKey) return;
  const nodes = LuaParser.collectScalarKeyNodes(root).filter((n) => n.keyIsString === colIsString && n.key === colKey);
  if (nodes.length === 0) return;
  applyEdits(nodes.map((n) => ({ start: n.keyStart, end: n.keyEnd, newText: LuaParser.renderKeyText(newKey, colIsString) })),
    '已重命名字段: ' + newKey);
}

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
  for (const row of rows) {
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
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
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

  const ta = document.createElement('textarea');
  ta.className = 'float-code-area';
  ta.spellcheck = false;
  ta.wrap = 'off';
  ta.value = code;
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      ta.blur();
    }
  });
  ta.addEventListener('change', () => {
    const val = ta.value;
    if (val === code) return;
    if (!val.trim()) {
      setStatus('代码内容不能为空', true);
      renderFloats();
      return;
    }
    postEdit(info.range.start, info.range.end, val, '已写回代码：' + win.path.join('.'));
  });
  wrap.appendChild(ta);

  const hint = document.createElement('div');
  hint.className = 'float-code-hint';
  hint.textContent = '编辑后失焦或按 Ctrl+Enter 写回源码（偏移 ' + info.range.start + '..' + info.range.end + '）';
  wrap.appendChild(hint);
  return wrap;
}
