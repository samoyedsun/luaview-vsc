'use strict';

const vscode = require('vscode');
const path = require('path');
const LuaParser = require('./media/parser.js');

const OUTLINE_VIEW_ID = 'luaview.outline';
const PANEL_VIEW_TYPE = 'luaview.panel';
const OVERVIEW_KEY = '__overview__';
const CODE_SCHEME = 'luaview-code';

function isLuaDocument(doc) {
  if (!doc) return false;
  return doc.languageId === 'lua' || /\.lua$/i.test(doc.uri.fsPath || doc.uri.path);
}

function baseName(doc) {
  return path.basename(doc.uri.fsPath || doc.uri.path);
}

function shortHash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// 声明对应的源码区间：顶层声明取整条赋值语句，嵌套字段取表范围或值区间
function fragmentRange(res, pathLength) {
  if (pathLength === 1 || !res.node) {
    return { start: res.decl.declStart, end: res.decl.declEnd };
  }
  if (res.node.type === 'table') {
    return { start: res.node.rangeStart, end: res.node.rangeEnd };
  }
  return { start: res.node.valueStart, end: res.node.valueEnd };
}

// 只读代码片段文档：以 luaview-code: 虚拟文档在原生编辑器中展示声明源码，源码变化时自动刷新
class CodeFragmentProvider {
  constructor() {
    this.entries = new Map(); // uriString -> { uri, docUri, path, text }
    this.emitter = new vscode.EventEmitter();
    this.onDidChange = this.emitter.event;
  }

  provideTextDocumentContent(uri) {
    const entry = this.entries.get(uri.toString());
    return entry ? entry.text : '';
  }

  update(entry, doc) {
    const text = doc.getText();
    const res = LuaParser.resolveFieldPath(LuaParser.parseLua(text), entry.path);
    if (!res) {
      entry.text = '-- 源码中已找不到该声明：' + entry.path.join('.') + '\n';
      return;
    }
    const range = fragmentRange(res, entry.path.length);
    entry.text = text.slice(range.start, range.end);
  }

  async open(doc, path) {
    const uri = vscode.Uri.parse(
      CODE_SCHEME + ':/' + shortHash(doc.uri.toString()) + '/' + shortHash(JSON.stringify(path)) + '/' +
      encodeURIComponent(path.join('.')) + '.lua'
    );
    const entry = { uri, docUri: doc.uri.toString(), path: path.slice(), text: '' };
    this.entries.set(uri.toString(), entry);
    this.update(entry, doc);
    const textDoc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(textDoc, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: true,
      preserveFocus: false,
    });
  }

  refresh(doc) {
    const docUri = doc.uri.toString();
    for (const entry of this.entries.values()) {
      if (entry.docUri !== docUri) continue;
      this.update(entry, doc);
      this.emitter.fire(entry.uri);
    }
  }

  forget(doc) {
    const docUri = doc.uri.toString();
    for (const [key, entry] of Array.from(this.entries)) {
      if (entry.docUri !== docUri) continue;
      this.entries.delete(key);
      entry.text = '';
      this.emitter.fire(entry.uri);
    }
  }

  dispose() {
    this.emitter.dispose();
    this.entries.clear();
  }
}

// 可视化面板管理器：每个声明一个编辑器页签（默认作为可复用的预览页签），
// 「可视化全部」使用单独的概览页签；同一文档的编辑串行写回并广播到所有面板。
class VisualizationPanelManager {
  constructor(context) {
    this.context = context;
    this.mediaRoot = vscode.Uri.file(path.join(context.extensionPath, 'media'));
    this.iconPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'icon.svg'));
    this.panels = new Map(); // key -> entry
    this.previewEntry = null; // 当前可复用的预览页签
    this.editQueues = new Map(); // docUri -> Promise
    this.codeFragments = new CodeFragmentProvider();
  }

  panelKey(docUri, suffix) {
    return docUri + '::' + suffix;
  }

  open(doc, path) {
    if (!doc || !Array.isArray(path) || path.length === 0) return null;
    const docUri = doc.uri.toString();
    const pathKey = LuaParser.pathKey(path);
    const key = this.panelKey(docUri, pathKey);

    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(undefined, false);
      return existing;
    }

    // 复用当前预览页签，避免连续单开时页签堆积
    if (this.previewEntry && this.panels.get(this.previewEntry.key) === this.previewEntry) {
      this.navigatePreview(this.previewEntry, doc, path, pathKey);
      return this.previewEntry;
    }

    const panel = this.createPanel(path.join(' › '));
    const entry = {
      key,
      panel,
      docUri,
      pathKey,
      path: path.slice(),
      kind: 'single',
      ready: false,
      pinned: false,
    };
    this.previewEntry = entry;
    this.attach(entry);
    return entry;
  }

  openOverview(doc) {
    if (!doc) return null;
    const docUri = doc.uri.toString();
    const key = this.panelKey(docUri, OVERVIEW_KEY);
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(undefined, false);
      return existing;
    }
    const panel = this.createPanel('全部声明 · ' + baseName(doc));
    const entry = {
      key,
      panel,
      docUri,
      pathKey: OVERVIEW_KEY,
      path: [],
      kind: 'overview',
      ready: false,
      pinned: true,
    };
    this.attach(entry);
    return entry;
  }

  createPanel(title) {
    const panel = vscode.window.createWebviewPanel(
      PANEL_VIEW_TYPE,
      title,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      {
        enableScripts: true,
        localResourceRoots: [this.mediaRoot],
        retainContextWhenHidden: true,
      }
    );
    panel.iconPath = this.iconPath;
    return panel;
  }

  navigatePreview(entry, doc, path, pathKey) {
    const docUri = doc.uri.toString();
    const newKey = this.panelKey(docUri, pathKey);
    this.panels.delete(entry.key);
    entry.key = newKey;
    entry.docUri = docUri;
    entry.pathKey = pathKey;
    entry.path = path.slice();
    entry.kind = 'single';
    entry.panel.title = path.join(' › ');
    this.panels.set(newKey, entry);
    if (entry.ready) this.sendInit(entry);
  }

  attach(entry) {
    const { panel, key } = entry;
    this.panels.set(key, entry);
    panel.webview.html = this.buildHtml(panel.webview);

    panel.webview.onDidReceiveMessage((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready') {
        entry.ready = true;
        this.sendInit(entry);
        return;
      }
      if (msg.type === 'edit') {
        this.enqueueEdit(entry, msg);
        return;
      }
      if (msg.type === 'openCode') {
        const doc = findOpenDocument(entry.docUri);
        const target = Array.isArray(msg.path) && msg.path.length ? msg.path : entry.path;
        if (doc && target.length) this.codeFragments.open(doc, target);
        return;
      }
      if (msg.type === 'pin') {
        entry.pinned = !!msg.pinned;
        if (entry.pinned && this.previewEntry === entry) this.previewEntry = null;
        if (!entry.pinned && entry.kind === 'single' && !this.previewEntry) this.previewEntry = entry;
        panel.webview.postMessage({ type: 'pinned', pinned: entry.pinned });
      }
    });

    panel.onDidDispose(() => {
      if (this.panels.get(key) === entry) this.panels.delete(key);
      if (this.panels.get(entry.key) === entry) this.panels.delete(entry.key);
      if (this.previewEntry === entry) this.previewEntry = null;
    });
  }

  buildHtml(webview) {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'parser.js'));
    const panelUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'panel.js'));
    const uiUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.css'));

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri}">
<title>Lua 视图</title>
</head>
<body>
<div id="app">
  <div id="toolbar">
    <span class="brand">Lua 视图</span>
    <span id="fileName" class="file-name"></span>
    <span id="dirtyBadge" class="dirty-badge" hidden>● 未保存</span>
    <span class="spacer"></span>
    <span id="panelPath" class="panel-path"></span>
    <select id="modeSelect" class="panel-mode" title="视图模式" hidden></select>
    <button id="btnPin" class="tb-btn" hidden title="固定当前页签；固定后打开其他声明会新建页签">固定</button>
  </div>
  <div id="content">
    <div id="emptyHint">在编辑器或侧边栏「顶层声明」中右键选择可视化命令，即可在编辑器页签中查看声明。</div>
    <div id="panelRoot" class="panel-single"></div>
    <div id="statusOverlay"></div>
  </div>
</div>
<script nonce="${nonce}" src="${scriptUri}"></script>
<script nonce="${nonce}" src="${panelUri}"></script>
<script nonce="${nonce}" src="${uiUri}"></script>
</body>
</html>`;
  }

  sendInit(entry) {
    const doc = findOpenDocument(entry.docUri);
    if (!doc) {
      entry.panel.dispose();
      return;
    }
    entry.panel.webview.postMessage({
      type: 'init',
      kind: entry.kind,
      path: entry.kind === 'overview' ? [] : entry.path,
      text: doc.getText(),
      fileName: baseName(doc),
      isDirty: doc.isDirty,
      pinned: !!entry.pinned,
    });
  }

  postToDoc(docUri, msg) {
    for (const entry of this.panels.values()) {
      if (entry.docUri !== docUri || !entry.ready) continue;
      entry.panel.webview.postMessage(msg);
    }
  }

  notifyEditFailed(entry, e) {
    if (!entry.ready) return;
    entry.panel.webview.postMessage({
      type: 'editFailed',
      message: String(e && e.message ? e.message : e),
    });
  }

  enqueueEdit(entry, msg) {
    const doc = findOpenDocument(entry.docUri);
    if (!doc) return;
    const uri = entry.docUri;
    const prev = this.editQueues.get(uri) || Promise.resolve();
    const next = prev.then(async () => {
      const text = doc.getText();
      const start = Math.max(0, Math.min(Number(msg.start) || 0, text.length));
      const end = Math.max(start, Math.min(Number(msg.end) || 0, text.length));
      const newText = typeof msg.newText === 'string' ? msg.newText : '';
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        doc.uri,
        new vscode.Range(doc.positionAt(start), doc.positionAt(end)),
        newText
      );
      try {
        await vscode.workspace.applyEdit(edit);
      } catch (e) {
        this.notifyEditFailed(entry, e);
      }
    }).catch(() => {});
    this.editQueues.set(uri, next);
  }

  onDocumentChanged(doc) {
    this.codeFragments.refresh(doc);
    this.postToDoc(doc.uri.toString(), {
      type: 'update',
      text: doc.getText(),
      isDirty: doc.isDirty,
    });
  }

  onDocumentSaved(doc) {
    this.postToDoc(doc.uri.toString(), { type: 'saved', isDirty: doc.isDirty });
  }

  onDocumentClosed(doc) {
    const docUri = doc.uri.toString();
    this.codeFragments.forget(doc);
    for (const entry of Array.from(this.panels.values())) {
      if (entry.docUri === docUri) entry.panel.dispose();
    }
    this.editQueues.delete(docUri);
  }

  dispose() {
    for (const entry of Array.from(this.panels.values())) {
      try {
        entry.panel.dispose();
      } catch (e) {
        // 忽略已销毁的面板
      }
    }
    this.panels.clear();
    this.previewEntry = null;
    this.editQueues.clear();
    this.codeFragments.dispose();
  }
}

// ---------------------------------------------------------------------------
// 顶层声明列表
// ---------------------------------------------------------------------------
function nodeSummary(node) {
  if (!node) return '表达式';
  if (node.type === 'table') return 'table · ' + node.children.length + ' 项';
  return node.type;
}

function declSummary(decl) {
  if (decl.kind === 'func') return 'function · ' + decl.params.length + ' 个参数';
  return nodeSummary(decl.node);
}

function typeIcon(type) {
  if (type === 'table') return 'symbol-struct';
  if (type === 'string') return 'symbol-string';
  if (type === 'number') return 'symbol-number';
  if (type === 'boolean') return 'symbol-boolean';
  if (type === 'nil') return 'symbol-null';
  if (type === 'reference') return 'symbol-reference';
  return 'symbol-variable';
}

function declIcon(decl) {
  if (decl.kind === 'func') return 'symbol-function';
  return typeIcon(decl.node && decl.node.type);
}

// 表节点有子项时才可展开，其余保持叶子状态
function hasTableChildren(node) {
  return !!(node && node.type === 'table' && node.children.length > 0);
}

function collapsibleState(node) {
  return hasTableChildren(node)
    ? vscode.TreeItemCollapsibleState.Collapsed
    : vscode.TreeItemCollapsibleState.None;
}

// 字段标签沿用源码键文本（标识符裸写，数字/字符串键带方括号或引号）
function fieldLabel(node) {
  return LuaParser.renderKeyText(node.key, node.keyIsString);
}

// 字段的定位起点：显式键用键位置，位置参数项退回值起点
function fieldStart(node) {
  if (node.keyStart !== undefined) return node.keyStart;
  if (node.type === 'table') return node.rangeStart;
  return node.valueStart !== undefined ? node.valueStart : node.rangeStart;
}

class DeclTreeItem extends vscode.TreeItem {
  constructor(document, decl) {
    super(decl.name, collapsibleState(decl.node));
    const line = document.positionAt(decl.nameStart).line + 1;
    this.docUri = document.uri.toString();
    this.declPath = [decl.name];
    this.node = decl.node || null;
    // 稳定 id 让刷新后仍保留展开状态
    this.id = this.docUri + '::decl/' + decl.id;
    this.description = declSummary(decl);
    this.tooltip = decl.name + '\n' + declSummary(decl) + '\n' +
      baseName(document) + ':' + line;
    this.iconPath = new vscode.ThemeIcon(declIcon(decl));
    this.contextValue = 'luaview.decl';
    this.command = {
      command: 'luaScriptView.revealDecl',
      title: '跳转到声明',
      arguments: [{ uri: this.docUri, start: decl.nameStart, end: decl.nameEnd }],
    };
  }
}

// 嵌套字段节点：按层级展开 / 折叠，右键同样可可视化该字段
class FieldTreeItem extends vscode.TreeItem {
  constructor(document, parent, index, node) {
    super(fieldLabel(node), collapsibleState(node));
    const start = fieldStart(node);
    const end = node.keyEnd !== undefined ? node.keyEnd : start;
    this.docUri = parent.docUri;
    this.declPath = parent.declPath.concat([String(node.key)]);
    this.node = node;
    this.id = parent.id + '/' + index;
    this.description = nodeSummary(node);
    const line = document.positionAt(start).line + 1;
    this.tooltip = fieldLabel(node) + '\n' + nodeSummary(node) + '\n' +
      baseName(document) + ':' + line;
    this.iconPath = new vscode.ThemeIcon(typeIcon(node.type));
    this.contextValue = 'luaview.decl';
    this.command = {
      command: 'luaScriptView.revealDecl',
      title: '跳转到声明',
      arguments: [{ uri: this.docUri, start, end }],
    };
  }
}

class LuaOutlineProvider {
  constructor() {
    this.document = null;
    this.items = [];
    this.treeView = null;
    this.changeEmitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changeEmitter.event;
  }

  setDocument(document) {
    if (document === this.document) return;
    this.document = document;
    this.refresh();
  }

  refresh() {
    this.items = [];
    if (this.document && isLuaDocument(this.document)) {
      try {
        const ctx = LuaParser.parseLua(this.document.getText());
        this.items = ctx.decls.map((decl) => new DeclTreeItem(this.document, decl));
      } catch (e) {
        this.items = [];
      }
    }
    this.changeEmitter.fire();
    this.updateView();
  }

  updateView() {
    if (!this.treeView) return;
    if (!this.document) {
      this.treeView.message = '打开一个 .lua 文件以查看顶层声明。';
    } else if (this.items.length === 0) {
      this.treeView.message = '当前文件没有可展示的顶层声明。';
    } else {
      this.treeView.message = undefined;
    }
  }

  getTreeItem(item) {
    return item;
  }

  getChildren(item) {
    if (!item) return this.items;
    if (!item.node || item.node.type !== 'table' || !this.document) return [];
    return item.node.children.map(
      (child, idx) => new FieldTreeItem(this.document, item, idx, child)
    );
  }

  dispose() {
    this.changeEmitter.dispose();
  }
}

function findOpenDocument(uriString) {
  return vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uriString) || null;
}

async function revealDecl(arg) {
  if (!arg || !arg.uri) return;
  let doc = findOpenDocument(arg.uri);
  if (!doc) {
    try {
      doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(arg.uri));
    } catch (e) {
      return;
    }
  }
  const textLength = doc.getText().length;
  const start = Math.max(0, Math.min(Number(arg.start) || 0, textLength));
  const end = Math.max(start, Math.min(Number(arg.end) || start, textLength));
  const range = new vscode.Range(doc.positionAt(start), doc.positionAt(end));
  const editor = await vscode.window.showTextDocument(doc, {
    preview: false,
    preserveFocus: false,
    selection: range,
  });
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

async function visualizeDecl(panels, item) {
  if (!item || !Array.isArray(item.declPath)) return;
  let doc = findOpenDocument(item.docUri);
  if (!doc) {
    try {
      doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(item.docUri));
    } catch (e) {
      return;
    }
  }
  panels.open(doc, item.declPath);
}

async function visualizeAll(panels) {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isLuaDocument(editor.document)) {
    vscode.window.showInformationMessage('请先打开一个 .lua 文件。');
    return;
  }
  panels.openOverview(editor.document);
}

function activate(context) {
  const panels = new VisualizationPanelManager(context);
  const outlineProvider = new LuaOutlineProvider();
  const outlineView = vscode.window.createTreeView(OUTLINE_VIEW_ID, {
    treeDataProvider: outlineProvider,
  });
  outlineProvider.treeView = outlineView;

  const active = vscode.window.activeTextEditor;
  const activeLua = active && isLuaDocument(active.document) ? active.document : null;
  outlineProvider.document = activeLua;
  outlineProvider.refresh();

  let outlineTimer = null;
  const scheduleOutlineRefresh = () => {
    if (outlineTimer) clearTimeout(outlineTimer);
    outlineTimer = setTimeout(() => {
      outlineTimer = null;
      outlineProvider.refresh();
    }, 200);
  };

  context.subscriptions.push(
    outlineView,
    outlineProvider,
    panels,
    vscode.workspace.registerTextDocumentContentProvider(CODE_SCHEME, panels.codeFragments),
    {
      dispose() {
        if (outlineTimer) clearTimeout(outlineTimer);
      },
    },
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const doc = editor && isLuaDocument(editor.document) ? editor.document : null;
      outlineProvider.setDocument(doc);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === outlineProvider.document) scheduleOutlineRefresh();
      panels.onDocumentChanged(e.document);
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc === outlineProvider.document) scheduleOutlineRefresh();
      panels.onDocumentSaved(doc);
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      panels.onDocumentClosed(doc);
      if (doc === outlineProvider.document) {
        const ed = vscode.window.activeTextEditor;
        outlineProvider.setDocument(ed && isLuaDocument(ed.document) ? ed.document : null);
      }
    }),
    vscode.commands.registerCommand('luaScriptView.visualizeAll', () => visualizeAll(panels)),
    vscode.commands.registerCommand('luaScriptView.revealDecl', revealDecl),
    vscode.commands.registerCommand('luaScriptView.visualizeDecl', (item) => visualizeDecl(panels, item))
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
