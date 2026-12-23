'use strict';

// 编辑器面板可视化：单声明面板 / 全部声明概览面板（依赖 webview.js 中的全局 state、ctx、els、postEdit）

const MODE_LABELS = { table: '表格', value: '值', code: '代码', lint: '体检' };

function isFuncDecl(decl) {
  return !!decl && decl.kind === 'func';
}

function nodeModes(node, decl) {
  if (isFuncDecl(decl)) return ['lint', 'code'];
  if (!node) return ['code'];
  return node.type === 'table' ? ['table', 'value', 'code'] : ['value', 'code'];
}

function defaultMode(node, decl) {
  if (isFuncDecl(decl)) return 'lint';
  if (!node) return 'code';
  return node.type === 'table' ? 'table' : 'value';
}

function createView(path, mode) {
  const resolved = LuaParser.resolveFieldPath(ctx, path);
  const node = resolved ? resolved.node : null;
  const view = {
    path: path.slice(),
    pathKey: LuaParser.pathKey(path),
    mode: mode || null,
    collapsed: new Set(),
    filter: { node: '', columns: {} },
  };
  const modes = nodeModes(node, resolved ? resolved.decl : null);
  if (!view.mode || modes.indexOf(view.mode) < 0) view.mode = defaultMode(node, resolved ? resolved.decl : null);
  return view;
}

function overviewTargets() {
  return ctx.decls.filter((d) => (d.kind === 'var' && d.node) || d.kind === 'func');
}

// 根据面板类型同步视图列表：单声明面板固定 1 个视图；概览面板跟随当前源码中的顶层声明
function syncViews() {
  if (!state.fileName) {
    state.views = [];
    return;
  }
  if (state.panelKind === 'overview') {
    const prev = new Map(state.views.map((v) => [v.pathKey, v]));
    const next = [];
    for (const d of overviewTargets()) {
      const path = [d.name];
      const key = LuaParser.pathKey(path);
      let view = prev.get(key);
      if (view) {
        view.path = path;
        const resolved = LuaParser.resolveFieldPath(ctx, path);
        if (resolved) {
          const modes = nodeModes(resolved.node, resolved.decl);
          if (modes.indexOf(view.mode) < 0) view.mode = defaultMode(resolved.node, resolved.decl);
        }
      } else {
        view = createView(path);
      }
      next.push(view);
    }
    state.views = next;
    return;
  }
  const path = state.rootPath;
  const key = LuaParser.pathKey(path);
  let view = state.views.find((v) => v.pathKey === key);
  if (!view) {
    view = createView(path);
  } else {
    const resolved = LuaParser.resolveFieldPath(ctx, path);
    if (resolved) {
      const modes = nodeModes(resolved.node, resolved.decl);
      if (modes.indexOf(view.mode) < 0) view.mode = defaultMode(resolved.node, resolved.decl);
    }
  }
  state.views = [view];
}

function windowInfo(view) {
  const res = LuaParser.resolveFieldPath(ctx, view.path);
  if (!res) return null;
  let range;
  if (view.path.length === 1) {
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

function buildMissing(view) {
  const miss = document.createElement('div');
  miss.className = 'view-missing';
  miss.textContent = '声明或字段已不存在：' + view.path.join('.');
  const sub = document.createElement('div');
  sub.className = 'sub';
  sub.textContent = '源码中已找不到对应定义，面板暂时无法渲染；恢复定义后会自动重新出现。';
  miss.appendChild(sub);
  return miss;
}

function buildModeSelect(view, info, cls) {
  const select = document.createElement('select');
  select.className = cls;
  select.title = '视图模式';
  const modes = info ? nodeModes(info.node, info.decl) : [view.mode];
  for (const m of modes) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = MODE_LABELS[m];
    if (m === view.mode) opt.selected = true;
    select.appendChild(opt);
  }
  select.addEventListener('change', () => {
    view.mode = select.value;
    renderPanel();
  });
  return select;
}

function buildViewBody(view, info) {
  const body = document.createElement('div');
  body.className = 'view-body';
  view._gridRef = null;
  if (!info) {
    body.appendChild(buildMissing(view));
    return body;
  }
  if (view.mode === 'lint' && isFuncDecl(info.decl)) {
    body.appendChild(buildLintMode(view, info));
  } else if (view.mode === 'table' && info.node && info.node.type === 'table') {
    body.classList.add('table-mode');
    body.appendChild(buildGridMode(view, info));
    renderGridRows(view);
  } else if (view.mode === 'value') {
    body.appendChild(buildValueMode(view, info));
  } else {
    body.appendChild(buildCodeMode(info));
  }
  return body;
}

function buildOverviewSection(view) {
  const info = windowInfo(view);
  const section = document.createElement('section');
  section.className = 'view-section';
  section.dataset.pathKey = view.pathKey;

  const header = document.createElement('div');
  header.className = 'view-header';
  const title = document.createElement('span');
  title.className = 'view-title';
  title.textContent = view.path.join(' › ');
  title.title = view.path.join('.');
  header.appendChild(title);

  const kind = document.createElement('span');
  kind.className = 'view-kind';
  if (!info) {
    kind.textContent = '已失效';
  } else if (info.decl.kind === 'func') {
    const count = LuaLint.analyzeFunction(ctx, info.decl).length;
    kind.textContent = 'function · ' + info.decl.params.length + ' 个参数' +
      (count ? ' · 建议 ' + count : ' · 体检通过');
  } else if (!info.node) {
    kind.textContent = '表达式';
  } else if (info.node.type === 'table') {
    kind.textContent = 'table · ' + info.node.children.length + ' 项';
  } else {
    kind.textContent = info.node.type;
  }
  header.appendChild(kind);

  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  header.appendChild(spacer);
  header.appendChild(buildModeSelect(view, info, 'view-mode'));
  section.appendChild(header);
  section.appendChild(buildViewBody(view, info));
  return section;
}

function renderPanel() {
  syncViews();
  const root = els.panelRoot;
  if (!root) return;
  const overview = state.panelKind === 'overview';
  root.className = overview ? 'panel-overview' : 'panel-single';
  disposeMountedEditors();
  root.innerHTML = '';
  for (const view of state.views) {
    if (overview) {
      root.appendChild(buildOverviewSection(view));
    } else {
      root.appendChild(buildViewBody(view, windowInfo(view)));
    }
  }
  // 重建后 body 是全新元素，需在挂载到文档后再恢复各表格的滚动位置
  for (const view of state.views) {
    const g = view._gridRef;
    if (!g || !g.body) continue;
    if (view._scrollTop) g.body.scrollTop = view._scrollTop;
    if (view._scrollLeft) g.body.scrollLeft = view._scrollLeft;
  }
  updatePanelChrome();
}

function updateModeSelect() {
  const select = els.modeSelect;
  if (!select) return;
  if (state.panelKind !== 'single' || state.views.length === 0) {
    select.hidden = true;
    select.innerHTML = '';
    select.onchange = null;
    return;
  }
  const view = state.views[0];
  const info = windowInfo(view);
  const modes = info ? nodeModes(info.node, info.decl) : [view.mode];
  select.hidden = false;
  select.innerHTML = '';
  for (const m of modes) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = MODE_LABELS[m];
    if (m === view.mode) opt.selected = true;
    select.appendChild(opt);
  }
  select.onchange = () => {
    view.mode = select.value;
    renderPanel();
  };
}

function updatePanelChrome() {
  if (els.panelPath) {
    if (state.panelKind === 'overview') {
      els.panelPath.textContent = '全部声明';
      els.panelPath.title = '当前文件所有顶层声明的可视化概览';
    } else {
      els.panelPath.textContent = state.rootPath.join(' › ');
      els.panelPath.title = state.rootPath.join('.');
    }
  }
  updateModeSelect();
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
  refreshFromText();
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

function renameNodeKey(node, newKey) {
  newKey = String(newKey).trim();
  if (!newKey || newKey === node.key) { renderPanel(); return; }
  const keyIsString = node.keyIsString || !LuaParser.isLuaNumber(newKey);
  postEdit(node.keyStart, node.keyEnd, LuaParser.renderKeyText(newKey, keyIsString), '已重命名键名: ' + newKey);
}

function toggleNodeKeyType(node) {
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

function columnFilterId(col) {
  return (col.isString ? 's:' : 'n:') + String(col.key);
}

function gridRowKeyText(view, row) {
  if (row.depth === 0) return view.path[view.path.length - 1] || '';
  return row.node.keyIsString ? row.node.key : '[' + row.node.key + ']';
}

function scalarSearchText(node) {
  if (node.type === 'string') return (node.value || '') + '\n' + (node.raw || '');
  if (node.type === 'boolean') return node.value ? 'true' : 'false';
  if (node.type === 'nil') return 'nil';
  return node.raw || '';
}

function cellMatchesQuery(node, q) {
  if (!q) return false;
  return scalarSearchText(node).toLowerCase().indexOf(q) >= 0;
}

function cellForColumn(row, col) {
  return row.node.children.find((c) => c.key === col.key && !!c.keyIsString === col.isString && c.type !== 'table') || null;
}

function normalizeGridFilter(view, columns) {
  if (!view.filter || typeof view.filter !== 'object') view.filter = { node: '', columns: {} };
  if (typeof view.filter.node !== 'string') view.filter.node = '';
  if (!view.filter.columns || typeof view.filter.columns !== 'object') view.filter.columns = {};
  const nodeQ = view.filter.node.trim().toLowerCase();
  const colQs = {};
  let hasColumn = false;
  for (const col of columns) {
    const id = columnFilterId(col);
    const q = String(view.filter.columns[id] || '').trim().toLowerCase();
    if (q) {
      colQs[id] = q;
      hasColumn = true;
    }
  }
  return { node: nodeQ, columns: colQs, filtering: !!nodeQ || hasColumn };
}

function rowMatchesFilters(view, row, columns, f) {
  if (f.node && gridRowKeyText(view, row).toLowerCase().indexOf(f.node) < 0) return false;
  for (const col of columns) {
    const q = f.columns[columnFilterId(col)];
    if (!q) continue;
    const child = cellForColumn(row, col);
    if (!child || !cellMatchesQuery(child, q)) return false;
  }
  return true;
}

// 计算筛选后的可见行：只保留命中行及其祖先路径，保持树形层级可读
function computeVisibleGridRows(view, node, columns) {
  const f = normalizeGridFilter(view, columns);
  const allRows = LuaParser.collectGridRows(node, f.filtering ? null : view.collapsed);
  if (!f.filtering) {
    return { rows: allRows, hitKeys: new Set(), queries: f, filtering: false, matched: 0, total: allRows.length };
  }
  const selfMatch = new Set();
  for (const row of allRows) {
    if (rowMatchesFilters(view, row, columns, f)) selfMatch.add(row.pathKey);
  }
  const keep = new Set();
  for (const row of allRows) {
    if (!selfMatch.has(row.pathKey)) continue;
    for (let k = row.path.length; k >= 0; k--) keep.add(LuaParser.pathKey(row.path.slice(0, k)));
  }
  const rows = allRows.filter((row) => keep.has(row.pathKey));
  return { rows, hitKeys: selfMatch, queries: f, filtering: true, matched: selfMatch.size, total: allRows.length };
}

function updateGridFilterStatus(view) {
  const g = view._gridRef;
  if (!g || !g.statusEl) return;
  g.statusEl.textContent = g.filtering
    ? '匹配 ' + g.matched + ' 行 · 显示 ' + g.rows.length + ' / ' + g.total
    : '共 ' + g.total + ' 行';
}

function refreshGridFilter(view) {
  const g = view._gridRef;
  if (!g) return;
  const res = computeVisibleGridRows(view, g.node, g.columns);
  g.rows = res.rows;
  g.hitKeys = res.hitKeys;
  g.queries = res.queries;
  g.filtering = res.filtering;
  g.matched = res.matched;
  g.total = res.total;
  view._scrollTop = 0;
  view._scrollLeft = 0;
  if (g.body) {
    g.body.scrollTop = 0;
    g.body.scrollLeft = 0;
  }
  renderGridRows(view);
  updateGridFilterStatus(view);
}

// 可折叠行：带子表的表节点（只有标量字段时折叠不产生效果）
function foldableRows(node) {
  return LuaParser.collectGridRows(node, null).filter(
    (row) => row.node.children.some((c) => c.type === 'table')
  );
}

// 按层级折叠：level=0 全部展开；否则折叠所有「深度 >= level-1」的表节点，即只展开到第 level 层
function setGridFoldLevel(view, level) {
  const g = view._gridRef;
  if (!g) return;
  view.collapsed.clear();
  if (level > 0) {
    for (const row of foldableRows(g.node)) {
      if (row.depth >= level - 1) view.collapsed.add(row.pathKey);
    }
  }
  refreshGridFilter(view);
}

// 当前折叠状态对应的层级：0=全部展开，正数=展开层数，'custom'=手动折叠
function gridFoldLevel(view, rows) {
  const collapsedRows = rows.filter((row) => view.collapsed.has(row.pathKey));
  if (collapsedRows.length === 0) return 0;
  const minDepth = collapsedRows.reduce((m, row) => Math.min(m, row.depth), Infinity);
  const expected = rows.filter((row) => row.depth >= minDepth);
  return expected.every((row) => view.collapsed.has(row.pathKey)) ? minDepth + 1 : 'custom';
}

function buildGridMode(view, info) {
  const node = info.node;
  const columns = LuaParser.collectGridColumns(node);
  normalizeGridFilter(view, columns);

  const root = document.createElement('div');
  root.className = 'grid-mode';

  const bar = document.createElement('div');
  bar.className = 'grid-filter-bar';

  const hint = document.createElement('span');
  hint.className = 'grid-filter-hint';
  hint.textContent = '按列筛选';

  const statusEl = document.createElement('span');
  statusEl.className = 'grid-filter-status';

  const spacer = document.createElement('span');
  spacer.className = 'grid-filter-spacer';

  const clearBtn = document.createElement('button');
  clearBtn.className = 'grid-filter-clear';
  clearBtn.type = 'button';
  clearBtn.textContent = '清除筛选';
  clearBtn.title = '清除所有列筛选条件';

  // 按层级折叠下拉框：存在可折叠节点时才展示
  const foldRows = foldableRows(node);
  const foldSelect = document.createElement('select');
  if (foldRows.length > 0) {
    const maxDepth = foldRows.reduce((m, row) => Math.max(m, row.depth), 0);
    foldSelect.className = 'grid-fold-level';
    foldSelect.title = '按层级折叠：选择展开到第几层';
    const addOption = (value, text) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = text;
      foldSelect.appendChild(opt);
    };
    addOption('0', '全部展开');
    for (let level = 1; level <= maxDepth + 1; level++) {
      addOption(String(level), '展开到第 ' + level + ' 层');
    }
    const currentLevel = gridFoldLevel(view, foldRows);
    if (currentLevel === 'custom') addOption('custom', '自定义折叠');
    foldSelect.value = String(currentLevel);
    foldSelect.addEventListener('change', () => {
      if (foldSelect.value === 'custom') return;
      setGridFoldLevel(view, Number(foldSelect.value));
    });
  }

  bar.appendChild(hint);
  bar.appendChild(statusEl);
  bar.appendChild(spacer);
  if (foldRows.length > 0) bar.appendChild(foldSelect);
  bar.appendChild(clearBtn);
  root.appendChild(bar);

  const scroll = document.createElement('div');
  scroll.className = 'grid-scroll';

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
        if (e.key === 'Escape') renderPanel();
      });
    });
    hr.appendChild(th);
  }
  thead.appendChild(hr);

  const filterRow = document.createElement('tr');
  filterRow.className = 'grid-filter-row';
  const fNum = document.createElement('th');
  fNum.className = 'col-num';
  filterRow.appendChild(fNum);

  const fNode = document.createElement('th');
  const nodeFilter = document.createElement('input');
  nodeFilter.className = 'col-filter col-filter-node';
  nodeFilter.type = 'text';
  nodeFilter.spellcheck = false;
  nodeFilter.placeholder = '筛选节点…';
  nodeFilter.value = view.filter.node || '';
  nodeFilter.title = '按节点键名筛选（忽略大小写）';
  fNode.appendChild(nodeFilter);
  filterRow.appendChild(fNode);

  const columnFilters = [];
  for (const col of columns) {
    const id = columnFilterId(col);
    const thF = document.createElement('th');
    const input = document.createElement('input');
    input.className = 'col-filter';
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = '筛选…';
    input.value = view.filter.columns[id] || '';
    input.title = '按列「' + (col.isString ? col.key : '[' + col.key + ']') + '」筛选（忽略大小写）';
    input.addEventListener('input', () => {
      view.filter.columns[id] = input.value;
      refreshGridFilter(view);
    });
    thF.appendChild(input);
    filterRow.appendChild(thF);
    columnFilters.push({ el: input, id });
  }
  thead.appendChild(filterRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  wrap.appendChild(table);
  scroll.appendChild(wrap);
  root.appendChild(scroll);

  const result = computeVisibleGridRows(view, node, columns);
  view._gridRef = {
    view, node, columns,
    rows: result.rows, hitKeys: result.hitKeys, queries: result.queries,
    filtering: result.filtering, matched: result.matched, total: result.total,
    tbody, body: scroll, statusEl,
  };
  updateGridFilterStatus(view);

  nodeFilter.addEventListener('input', () => {
    view.filter.node = nodeFilter.value;
    refreshGridFilter(view);
  });
  clearBtn.addEventListener('click', () => {
    view.filter.node = '';
    view.filter.columns = {};
    nodeFilter.value = '';
    for (const item of columnFilters) item.el.value = '';
    refreshGridFilter(view);
  });
  scroll.addEventListener('scroll', () => {
    view._scrollTop = scroll.scrollTop;
    view._scrollLeft = scroll.scrollLeft;
    renderGridRows(view);
  }, { passive: true });

  return root;
}

function buildGridRow(g, i) {
  const view = g.view;
  const columns = g.columns;
  const row = g.rows[i];
  const tr = document.createElement('tr');
  if (g.hitKeys && g.hitKeys.has(row.pathKey)) tr.className = 'row-hit';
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
    if (g.filtering) {
      const staticBtn = document.createElement('span');
      staticBtn.className = 'fold-btn static';
      staticBtn.textContent = '▾';
      staticBtn.title = '筛选时自动展开';
      tdNode.appendChild(staticBtn);
    } else {
      const btn = document.createElement('span');
      btn.className = 'fold-btn';
      const collapsed = view.collapsed.has(row.pathKey);
      btn.textContent = collapsed ? '▸' : '▾';
      btn.title = collapsed ? '展开' : '折叠';
      btn.addEventListener('click', () => {
        if (view.collapsed.has(row.pathKey)) view.collapsed.delete(row.pathKey);
        else view.collapsed.add(row.pathKey);
        renderPanel();
      });
      tdNode.appendChild(btn);
    }
  } else {
    const sp = document.createElement('span');
    sp.className = 'fold-spacer';
    tdNode.appendChild(sp);
  }

  const isRoot = row.depth === 0;
  const keyText = gridRowKeyText(view, row);
  const keySpan = document.createElement('span');
  const nodeQuery = g.queries && g.queries.node;
  const keyHit = nodeQuery && keyText.toLowerCase().indexOf(nodeQuery) >= 0;
  keySpan.className = 'tree-key ' + (isRoot ? 'root' : row.node.keyIsString ? 'str' : 'num') + (keyHit ? ' key-hit' : '');
  keySpan.textContent = keyText;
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
      const commit = () => renameNodeKey(row.node, input.value);
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') renderPanel();
      });
    });

    const typeBtn = document.createElement('button');
    typeBtn.className = 'key-type-btn';
    typeBtn.textContent = row.node.keyIsString ? 'Aa' : '123';
    typeBtn.title = '切换键类型（字符串 / 数字）';
    typeBtn.addEventListener('click', () => toggleNodeKeyType(row.node));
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
    const child = cellForColumn(row, col);
    if (child) {
      const colQuery = g.queries && g.queries.columns[columnFilterId(col)];
      if (colQuery && cellMatchesQuery(child, colQuery)) td.classList.add('cell-hit');
      td.appendChild(buildScalarCell(child, row.node));
    }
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

function fillGridEmpty(g) {
  const colSpan = 2 + g.columns.length;
  g.tbody.textContent = '';
  const tr = document.createElement('tr');
  tr.className = 'grid-empty';
  const td = document.createElement('td');
  td.colSpan = colSpan;
  td.textContent = '没有匹配的行，请调整搜索或筛选条件';
  tr.appendChild(td);
  g.tbody.appendChild(tr);
}

function renderGridRows(view) {
  const g = view._gridRef;
  if (!g) return;
  const total = g.rows.length;
  if (total === 0) {
    if (g.filtering) fillGridEmpty(g);
    else g.tbody.textContent = '';
    return;
  }
  if (total <= GRID_VIRTUALIZE_THRESHOLD) {
    fillGridRows(g, 0, total);
    return;
  }
  const body = g.body;
  const top = view._scrollTop || 0;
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
      renderPanel();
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
      renderPanel();
      return;
    }
    if (node.raw === v) return;
    newRaw = v;
  } else {
    return;
  }
  postEdit(node.valueStart, node.valueEnd, newRaw, '已写回：' + node.raw + ' → ' + newRaw);
}

// ------------------------------- 体检模式 -------------------------------
// 函数静态体检：只做启发式提示，条目点击后回到源码对应位置
function buildLintItem(finding) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'lint-item ' + finding.severity;
  item.title = '规则 ' + finding.id + ' · 第 ' + finding.line + ' 行 · 点击跳转到源码';
  const badge = document.createElement('span');
  badge.className = 'lint-badge';
  badge.textContent = finding.severity === 'warn' ? '警告' : '提示';
  const text = document.createElement('span');
  text.className = 'lint-text';
  text.textContent = finding.message;
  const line = document.createElement('span');
  line.className = 'lint-line';
  line.textContent = 'L' + finding.line;
  item.appendChild(badge);
  item.appendChild(text);
  item.appendChild(line);
  item.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'reveal', start: finding.start, end: finding.end });
  });
  return item;
}

function buildLintMode(view, info) {
  const wrap = document.createElement('div');
  wrap.className = 'lint-mode';
  const findings = LuaLint.analyzeFunction(ctx, info.decl);

  const head = document.createElement('div');
  head.className = 'lint-head';
  const signature = document.createElement('div');
  signature.className = 'lint-signature';
  const paramNames = (info.decl.params || []).map((p) => p.name).join(', ');
  signature.textContent = 'ƒ ' + info.decl.name + '(' + paramNames + ')';
  const meta = document.createElement('div');
  meta.className = 'lint-meta' + (findings.length ? '' : ' ok');
  meta.textContent = findings.length ? findings.length + ' 条建议' : '未发现明显问题';
  head.appendChild(signature);
  head.appendChild(meta);
  wrap.appendChild(head);

  const groups = [
    { key: 'performance', title: '性能提示' },
    { key: 'style', title: '规范提示' },
  ];
  for (const group of groups) {
    const items = findings.filter((f) => f.category === group.key);
    const section = document.createElement('div');
    section.className = 'lint-group';
    const title = document.createElement('div');
    title.className = 'lint-group-title';
    title.textContent = group.title + ' · ' + items.length;
    section.appendChild(title);
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'lint-empty';
      empty.textContent = '未发现';
      section.appendChild(empty);
    } else {
      for (const finding of items) section.appendChild(buildLintItem(finding));
    }
    wrap.appendChild(section);
  }

  const foot = document.createElement('div');
  foot.className = 'lint-foot';
  foot.textContent = '静态启发式检查，共 ' + LuaLint.RULES.length +
    ' 项规则：' + LuaLint.RULES.map((r) => r.name).join('、') +
    '。仅供参考，点击条目可跳转到源码位置。';
  wrap.appendChild(foot);
  return wrap;
}

// ------------------------------- 值模式 -------------------------------
function buildValueMode(view, info) {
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
  nameVal.textContent = view.path.join('.');
  nameRow.appendChild(nameLabel);
  nameRow.appendChild(nameVal);
  panel.appendChild(nameRow);

  if (!node) {
    const hint = document.createElement('div');
    hint.className = 'vf-hint';
    hint.textContent = '该声明没有可展示的表达式节点（如函数定义），请使用「体检」或「代码」模式。';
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
    hint.textContent = '表节点包含 ' + node.children.length + ' 个直接子节点。请切换到「表格」模式查看网格，或「代码」模式在原生编辑器中查看原始代码。';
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
// 面板内嵌可编辑 Monaco：改动按最小差异实时写回源码，不重建面板以免编辑器被销毁
// 面板每次重建都会丢弃旧 DOM，需要先销毁编辑器实例，避免实例泄漏
let mountedViews = [];

function disposeMountedEditors() {
  for (const view of mountedViews) view.destroy();
  mountedViews = [];
}

// 片段写回：只把新旧文本的最小差异替换到源码对应偏移，保留片段外的内容
function commitCodeEdit(target, nextValue) {
  const prev = target.value;
  if (prev === nextValue) return;
  let head = 0;
  const max = Math.min(prev.length, nextValue.length);
  while (head < max && prev[head] === nextValue[head]) head++;
  let tail = 0;
  while (tail < max - head && prev[prev.length - 1 - tail] === nextValue[nextValue.length - 1 - tail]) tail++;
  const start = target.start + head;
  const end = start + prev.length - head - tail;
  const inserted = nextValue.slice(head, nextValue.length - tail);
  target.value = nextValue;
  state.text = state.text.slice(0, start) + inserted + state.text.slice(end);
  ctx = LuaParser.parseLua(state.text);
  sendHostEdit(start, end, inserted);
  updateToolbar();
}

function buildEditorHost(info) {
  const host = document.createElement('div');
  host.className = 'monaco-host';
  const target = { start: info.range.start, value: state.text.slice(info.range.start, info.range.end) };
  const view = window.LuaMonaco.create(host, target.value, (nextValue) => commitCodeEdit(target, nextValue));
  mountedViews.push(view);
  return host;
}

function buildCodeMode(info) {
  const wrap = document.createElement('div');
  wrap.className = 'code-mode';

  const bar = document.createElement('div');
  bar.className = 'code-bar';
  const hint = document.createElement('div');
  hint.className = 'code-hint';
  hint.textContent = info
    ? '可直接编辑，改动会实时写回源码（仅替换当前片段，偏移 ' + info.range.start + '..' + info.range.end + '）'
    : '当前声明没有可展示的表达式节点，可在表格或值视图中查看。';
  bar.appendChild(hint);
  wrap.appendChild(bar);

  const body = document.createElement('div');
  body.className = 'code-body';
  if (info && window.LuaMonaco) {
    body.appendChild(buildEditorHost(info));
  } else if (info) {
    const fallback = document.createElement('div');
    fallback.className = 'code-fallback-hint';
    fallback.textContent = '内嵌编辑器资源缺失，代码无法在内嵌视图中渲染；' +
      '请在扩展源码目录执行 npm run build:editor 重新生成 media/vendor/monaco.js。';
    body.appendChild(fallback);
  }
  wrap.appendChild(body);
  return wrap;
}
