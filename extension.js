'use strict';

const vscode = require('vscode');
const path = require('path');
const { spawn } = require('child_process');

const VIEW_TYPE = 'luaScriptView.editor';

// 依次尝试可用的 Lua 解释器候选
function luaCandidates() {
  const list = [];
  const cfg = vscode.workspace.getConfiguration('luaScriptView');
  const configured = cfg.get('luaPath');
  if (configured) list.push(configured);
  if (process.env.LUA_PATH) list.push(process.env.LUA_PATH);
  list.push('lua');
  list.push('G:\\soluna\\bin\\msvc\\release\\lua.exe');
  return list;
}

function runWithLua(cmd, text) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, ['-'], { windowsHide: true });
    } catch (e) {
      resolve({ notFound: true, output: '无法启动 Lua 解释器: ' + String(e && e.message ? e.message : e), ok: false, code: -1 });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (ok, output, code) => {
      if (done) return;
      done = true;
      resolve({ ok, output, code });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (e) { /* 忽略 */ }
      finish(false, '执行超时（10 秒）', -1);
    }, 10000);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      clearTimeout(timer);
      finish(false, '无法启动 Lua 解释器: ' + String(err && err.message ? err.message : err), -1);
      child.stdout.removeAllListeners();
      child.stderr.removeAllListeners();
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code === 0, (stdout + stderr).replace(/\r\n/g, '\n'), code);
    });
    child.stdin.on('error', () => { /* 忽略 EPIPE */ });
    child.stdin.end(text);
  });
}

async function runLua(text) {
  const candidates = luaCandidates();
  for (const cmd of candidates) {
    const res = await runWithLua(cmd, text);
    if (res.output.startsWith('无法启动 Lua 解释器:')) continue;
    return res;
  }
  return {
    ok: false,
    code: -1,
    output: '未找到可用的 Lua 解释器。请安装 Lua 并加入 PATH，或在设置 luaScriptView.luaPath 中指定。',
  };
}

class LuaScriptViewProvider {
  constructor(context) {
    this.context = context;
    this.mediaRoot = vscode.Uri.file(path.join(context.extensionPath, 'media'));
  }

  resolveCustomTextEditor(document, webviewPanel) {
    const webview = webviewPanel.webview;
    webview.options = {
      enableScripts: true,
      localResourceRoots: [this.mediaRoot],
    };

    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'parser.js'));
    const floatsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'floats.js'));
    const uiUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, 'webview.css'));
    const fileName = path.basename(document.uri.fsPath || document.uri.path);

    webview.html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri}">
<title>${escapeHtml(fileName)}</title>
</head>
<body>
<div id="app">
  <div id="toolbar">
    <span class="brand">Lua 脚本视图</span>
    <span id="fileName" class="file-name"></span>
    <span id="dirtyBadge" class="dirty-badge" hidden>● 未保存</span>
    <span class="spacer"></span>
    <button id="btnVisualizeAll" class="tb-btn" title="为所有顶层变量创建可视化窗口">可视化全部</button>
    <button id="btnRun" class="tb-btn" title="运行当前 Lua 脚本并查看输出">运行</button>
    <span class="help" title="在代码中右键：定义名→可视化变量/字段；引用名→跳转到定义；空白处→可视化全部">(?)</span>
  </div>
  <div id="content">
    <div id="editorWrap">
      <div id="gutter"><div id="gutterInner"></div></div>
      <div id="codePane">
        <div id="codeInner">
          <pre id="highlight" aria-hidden="true"></pre>
          <textarea id="codeInput" spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off"></textarea>
        </div>
      </div>
    </div>
    <div id="floatLayer"></div>
    <div id="statusOverlay"></div>
    <div id="outputPanel" hidden></div>
  </div>
  <div id="contextMenu" hidden></div>
</div>
<script nonce="${nonce}" src="${scriptUri}"></script>
<script nonce="${nonce}" src="${floatsUri}"></script>
<script nonce="${nonce}" src="${uiUri}"></script>
</body>
</html>`;

    let disposed = false;
    const disposables = [];
    let editQueue = Promise.resolve();

    const post = (msg) => {
      if (!disposed) webview.postMessage(msg);
    };
    const sendInit = () => {
      post({
        type: 'init',
        text: document.getText(),
        fileName,
        isDirty: document.isDirty,
      });
    };

    disposables.push(
      webview.onDidReceiveMessage((msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          sendInit();
          return;
        }
        if (msg.type === 'edit') {
          // 串行应用编辑，保证顺序与 webview 端计算 diff 的顺序一致
          editQueue = editQueue.then(async () => {
            const start = Math.max(0, Math.min(Number(msg.start) || 0, document.getText().length));
            const end = Math.max(start, Math.min(Number(msg.end) || 0, document.getText().length));
            const newText = typeof msg.newText === 'string' ? msg.newText : '';
            const edit = new vscode.WorkspaceEdit();
            edit.replace(
              document.uri,
              new vscode.Range(document.positionAt(start), document.positionAt(end)),
              newText
            );
            try {
              await vscode.workspace.applyEdit(edit);
            } catch (e) {
              post({ type: 'editFailed', message: String(e && e.message ? e.message : e) });
            }
          });
          return;
        }
        if (msg.type === 'setDirty') {
          return;
        }
        if (msg.type === 'run') {
          const text = typeof msg.text === 'string' ? msg.text : document.getText();
          runLua(text).then((res) => {
            post({ type: 'runResult', ok: res.ok, output: res.output, code: res.code });
          });
          return;
        }
      })
    );

    disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document !== document) return;
        post({
          type: 'update',
          text: document.getText(),
          isDirty: document.isDirty,
        });
      })
    );

    disposables.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc !== document) return;
        post({ type: 'saved', isDirty: document.isDirty });
      })
    );

    webviewPanel.onDidDispose(() => {
      disposed = true;
      disposables.forEach((d) => d.dispose());
    });
  }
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

function activate(context) {
  const provider = new LuaScriptViewProvider(context);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('luaScriptView.open', async (uri) => {
      let target = uri;
      if (!target && vscode.window.activeTextEditor) {
        target = vscode.window.activeTextEditor.document.uri;
      }
      if (!target) {
        vscode.window.showInformationMessage('请先打开一个 .lua 文件，或在资源管理器中右键 .lua 文件选择「用 Lua 脚本视图打开」。');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
