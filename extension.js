'use strict';

const vscode = require('vscode');
const path = require('path');
const LuaParser = require('./media/parser.js');

const VIEW_ID = 'luaview.floats';

function isLuaDocument(doc) {
  if (!doc) return false;
  return doc.languageId === 'lua' || /\.lua$/i.test(doc.uri.fsPath || doc.uri.path);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

class LuaViewProvider {
  constructor(context) {
    this.context = context;
    this.mediaRoot = vscode.Uri.file(path.join(context.extensionPath, 'media'));
    this.document = null; // 当前跟踪的 lua 文档
    this.webview = null;
    this.ready = false;
    this.pending = []; // 视图未就绪时排队的消息（openWindow / visualizeAll）
    this.editQueue = Promise.resolve();
    this.viewDisposables = [];
  }

  setDocument(doc) {
    if (doc === this.document) return;
    this.document = doc;
    this.postInit();
  }

  postInit() {
    const doc = this.document;
    this.post({
      type: 'init',
      text: doc ? doc.getText() : '',
      fileName: doc ? path.basename(doc.uri.fsPath || doc.uri.path) : '',
      isDirty: doc ? doc.isDirty : false,
    });
  }

  post(msg) {
    if (!msg) return;
    if (!this.webview) {
      if (msg.type === 'openWindow' || msg.type === 'visualizeAll') this.pending.push(msg);
      return;
    }
    if (!this.ready) {
      // ready 时会重新下发 init 并冲刷队列，init/update/saved 无需排队
      if (msg.type !== 'init' && msg.type !== 'update' && msg.type !== 'saved') this.pending.push(msg);
      return;
    }
    this.webview.postMessage(msg);
  }

  resolveWebviewView(webviewView) {
    const webview = webviewView.webview;
    this.disposeViewListeners();
    this.webview = webview;
    this.ready = false;

    webview.options = {
      enableScripts: true,
      localResourceRoots: [this.mediaRoot],
    };

    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'parser.js'));
    const floatsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'floats.js'));
    const uiUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.css'));

    webview.html = `<!DOCTYPE html>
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
    <button id="btnVisualizeAll" class="tb-btn" title="为所有顶层变量创建可视化窗口">可视化全部</button>
    <span class="help" title="在编辑器中右键：定义名→可视化变量/字段；引用名→跳转到定义；空白处→可视化全部">(?)</span>
  </div>
  <div id="content">
    <div id="emptyHint">打开 .lua 文件后，在编辑器中右键选择「可视化 / 跳转到定义」，或把光标放在变量 / 字段名上执行该命令。</div>
    <div id="floatLayer"></div>
    <div id="statusOverlay"></div>
  </div>
</div>
<script nonce="${nonce}" src="${scriptUri}"></script>
<script nonce="${nonce}" src="${floatsUri}"></script>
<script nonce="${nonce}" src="${uiUri}"></script>
</body>
</html>`;

    this.viewDisposables.push(
      webview.onDidReceiveMessage((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          this.ready = true;
          this.postInit();
          const queued = this.pending;
          this.pending = [];
          for (const m of queued) webview.postMessage(m);
          return;
        }
        if (msg.type === 'edit') {
          this.applyEdit(msg);
        }
      })
    );

    this.viewDisposables.push(
      webviewView.onDidDispose(() => {
        if (this.webview === webview) {
          this.webview = null;
          this.ready = false;
        }
        this.disposeViewListeners();
      })
    );
  }

  disposeViewListeners() {
    const list = this.viewDisposables;
    this.viewDisposables = [];
    for (const d of list) d.dispose();
  }

  applyEdit(msg) {
    const doc = this.document;
    if (!doc) return;
    const webview = this.webview;
    // 串行应用编辑，保证顺序与 webview 端计算 diff 的顺序一致
    this.editQueue = this.editQueue.then(async () => {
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
        if (webview) {
          webview.postMessage({ type: 'editFailed', message: String(e && e.message ? e.message : e) });
        }
      }
    });
  }
}

async function focusView() {
  try {
    await vscode.commands.executeCommand(VIEW_ID + '.focus');
  } catch (e) {
    // 聚焦失败时仍会排队消息，视图打开后再发送
  }
}

async function actionAtCursor(provider) {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isLuaDocument(editor.document)) {
    vscode.window.showInformationMessage('请在 .lua 编辑器中把光标放在变量 / 字段名上再执行该命令。');
    return;
  }
  const doc = editor.document;
  provider.setDocument(doc);

  const ctx = LuaParser.parseLua(doc.getText());
  const offset = doc.offsetAt(editor.selection.active);
  const r = LuaParser.analyzeIdentifier(ctx, offset);

  if (r.kind === 'FieldDef' || r.kind === 'TopLevelDef') {
    const targetPath = r.kind === 'FieldDef' ? r.fieldPath : [r.name];
    await focusView();
    provider.post({ type: 'openWindow', path: targetPath });
    return;
  }

  if (r.kind === 'LocalDef') {
    vscode.window.showInformationMessage('局部变量暂不支持可视化：' + r.name);
    return;
  }

  if (r.kind === 'Reference') {
    if (r.hasDefinition && r.defPos >= 0) {
      const pos = doc.positionAt(r.defPos);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      vscode.window.setStatusBarMessage('已跳转到定义：' + r.defLabel, 3000);
    } else {
      vscode.window.showInformationMessage('未找到定义：' + r.name);
    }
    return;
  }

  // 空白处 / 非标识符：可视化全部
  await visualizeAll(provider);
}

async function visualizeAll(provider) {
  const editor = vscode.window.activeTextEditor;
  if (editor && isLuaDocument(editor.document)) provider.setDocument(editor.document);
  if (!provider.document) {
    vscode.window.showInformationMessage('请先打开一个 .lua 文件。');
    return;
  }
  await focusView();
  provider.post({ type: 'visualizeAll' });
}

function activate(context) {
  const provider = new LuaViewProvider(context);

  const active = vscode.window.activeTextEditor;
  if (active && isLuaDocument(active.document)) provider.document = active.document;

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && isLuaDocument(editor.document)) provider.setDocument(editor.document);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document !== provider.document) return;
      provider.post({ type: 'update', text: e.document.getText(), isDirty: e.document.isDirty });
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc !== provider.document) return;
      provider.post({ type: 'saved', isDirty: doc.isDirty });
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc !== provider.document) return;
      const ed = vscode.window.activeTextEditor;
      provider.setDocument(ed && isLuaDocument(ed.document) ? ed.document : null);
    }),
    vscode.commands.registerCommand('luaScriptView.actionAtCursor', () => actionAtCursor(provider)),
    vscode.commands.registerCommand('luaScriptView.visualizeAll', () => visualizeAll(provider))
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
