'use strict';

const vscode = require('vscode');
const path = require('path');
const LuaParser = require('./media/parser.js');
const LuaLint = require('./media/lint.js');

const OUTLINE_VIEW_ID = 'luaview.outline';
const PANEL_VIEW_TYPE = 'luaview.panel';
const OVERVIEW_KEY = '__overview__';

function isLuaDocument(doc) {
  if (!doc) return false;
  return doc.languageId === 'lua' || /\.lua$/i.test(doc.uri.fsPath || doc.uri.path);
}

function baseName(doc) {
  return path.basename(doc.uri.fsPath || doc.uri.path);
}

// 可视化面板管理器：每个声明一个编辑器页签（默认作为可复用的预览页签），
// 「可视化全部」使用单独的概览页签；同一文档的编辑串行写回并广播到所有面板。
class VisualizationPanelManager {
  constructor(context) {
    this.mediaRoot = vscode.Uri.file(path.join(context.extensionPath, 'media'));
    this.iconPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'icon.svg'));
    this.panels = new Map(); // key -> entry
    this.previewEntry = null; // 当前可复用的预览页签
    this.editQueues = new Map(); // docUri -> Promise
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
    const panel = this.createPanel('All Declarations · ' + baseName(doc));
    const entry = {
      key,
      panel,
      docUri,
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
      if (msg.type === 'reveal') {
        const doc = findOpenDocument(entry.docUri);
        if (!doc) return;
        const textLength = doc.getText().length;
        const start = Math.max(0, Math.min(Number(msg.start) || 0, textLength));
        const end = Math.max(start, Math.min(Number(msg.end) || start, textLength));
        const range = new vscode.Range(doc.positionAt(start), doc.positionAt(end));
        vscode.window.showTextDocument(doc, {
          preview: false,
          preserveFocus: false,
          selection: range,
        }).then((editor) => {
          editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        }, () => {});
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
    const lintUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'lint.js'));
    const panelUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'panel.js'));
    const uiUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.css'));
    const monacoStyleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'vendor', 'monaco.css'));
    const editorUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'vendor', 'monaco.js'));

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}'; worker-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${monacoStyleUri}">
<link rel="stylesheet" href="${styleUri}">
<title>Lua View</title>
</head>
<body>
<div id="app">
  <div id="toolbar">
    <span class="brand">Lua View</span>
    <span id="fileName" class="file-name"></span>
    <span id="dirtyBadge" class="dirty-badge" hidden>● Unsaved</span>
    <span class="spacer"></span>
    <span id="panelPath" class="panel-path"></span>
    <select id="modeSelect" class="panel-mode" title="View Mode" hidden></select>
    <button id="btnPin" class="tb-btn" hidden title="Pin the current tab; when pinned, opening another declaration creates a new tab">Pin</button>
  </div>
  <div id="content">
    <div id="emptyHint">Right-click in the editor or in the "Top-level Declarations" sidebar view and choose a visualization command to view the declaration in an editor tab.</div>
    <div id="panelRoot" class="panel-single"></div>
    <div id="statusOverlay"></div>
  </div>
</div>
<script nonce="${nonce}" src="${editorUri}"></script>
<script nonce="${nonce}" src="${scriptUri}"></script>
<script nonce="${nonce}" src="${lintUri}"></script>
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
  }
}

// ---------------------------------------------------------------------------
// 顶层声明列表
// ---------------------------------------------------------------------------
function nodeSummary(node) {
  if (!node) return 'Expression';
  if (node.type === 'table') return 'table · ' + node.children.length + ' items';
  return node.type;
}

function declSummary(decl, ctx) {
  if (decl.kind === 'func') {
    const base = 'function · ' + decl.params.length + ' params';
    if (!ctx) return base;
    const count = LuaLint.analyzeFunction(ctx, decl).length;
    return count ? base + ' · ' + count + ' suggestions' : base;
  }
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
  constructor(document, decl, ctx) {
    super(decl.name, collapsibleState(decl.node));
    const line = document.positionAt(decl.nameStart).line + 1;
    this.docUri = document.uri.toString();
    this.declPath = [decl.name];
    this.node = decl.node || null;
    // 稳定 id 让刷新后仍保留展开状态
    this.id = this.docUri + '::decl/' + decl.id;
    const summary = declSummary(decl, ctx);
    this.description = summary;
    this.tooltip = decl.name + '\n' + summary + '\n' +
      baseName(document) + ':' + line;
    this.iconPath = new vscode.ThemeIcon(declIcon(decl));
    this.contextValue = 'luaview.decl';
    this.command = {
      command: 'luaScriptView.revealDecl',
      title: 'Go to Declaration',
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
      title: 'Go to Declaration',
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
        this.items = ctx.decls.map((decl) => new DeclTreeItem(this.document, decl, ctx));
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
      this.treeView.message = 'Open a .lua file to see top-level declarations.';
    } else if (this.items.length === 0) {
      this.treeView.message = 'The current file has no top-level declarations to display.';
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
    vscode.window.showInformationMessage('Please open a .lua file first.');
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
