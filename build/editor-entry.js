'use strict';

// Monaco 打包入口：面板代码模式需要「可编辑 + Lua 着色 + 查找/替换 + 撤销历史」。
// 由 build/build-editor.js 用 esbuild 打包成 media/vendor/monaco.js，
// 运行时通过 window.LuaMonaco.create() 创建编辑器，扩展运行时不依赖 node_modules。
import * as monaco from 'monaco-editor';
import '../node_modules/monaco-editor/min/vs/editor/editor.main.css';

const currentScript = document.currentScript;
const vendorUrl = currentScript && currentScript.src
  ? new URL('./', currentScript.src)
  : new URL('./', document.baseURI);

// Lua 没有重型语言服务，使用基础 editor worker 即可；worker 与 monaco.js 一起发布。
self.MonacoEnvironment = {
  getWorkerUrl() {
    return new URL('monaco-worker.js', vendorUrl).href;
  },
};

monaco.editor.defineTheme('luaview-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6B7789', fontStyle: '' },
    { token: 'keyword', foreground: 'FF9E64' },
    { token: 'string', foreground: '9ECE6A' },
    { token: 'number', foreground: 'FFCC66' },
    { token: 'regexp', foreground: '9ECE6A' },
    { token: 'identifier', foreground: 'D7DEE8' },
    { token: 'type', foreground: '7FD6FF' },
    { token: 'delimiter', foreground: '8B98AB' },
  ],
  colors: {
    'editor.background': '#11151d',
    'editor.foreground': '#d7dee8',
    'editorLineNumber.foreground': '#4d5869',
    'editorLineNumber.activeForeground': '#8b98ab',
    'editor.lineHighlightBackground': '#161c28',
    'editor.lineHighlightBorder': '#00000000',
    'editorGutter.background': '#11151d',
    'editorCursor.foreground': '#5aa7ff',
    'editor.selectionBackground': '#26436b',
    'editor.inactiveSelectionBackground': '#203452',
    'editor.findMatchBackground': 'rgba(255, 204, 102, 0.22)',
    'editor.findMatchBorder': 'rgba(255, 204, 102, 0.50)',
    'editor.findMatchHighlightBackground': 'rgba(255, 204, 102, 0.14)',
    'editorWhitespace.foreground': '#2a3344',
    'editorWidget.background': '#151b26',
    'editorWidget.border': '#2a3344',
    'input.background': '#0b1018',
    'input.border': '#2a3344',
    'input.foreground': '#e4ebf5',
    'focusBorder': '#5aa7ff',
    'scrollbarSlider.background': '#2a334466',
    'scrollbarSlider.hoverBackground': '#3a465e99',
    'scrollbarSlider.activeBackground': '#5aa7ffaa',
  },
});

// 创建内嵌编辑器：onChange 在文档内容变化时收到最新全文，
// 供面板按最小差异写回源码（写回不会再回灌编辑器，避免光标跳动）。
function create(parent, doc, onChange) {
  const model = monaco.editor.createModel(doc, 'lua');
  const editor = monaco.editor.create(parent, {
    model: model,
    theme: 'luaview-dark',
    automaticLayout: true,
    fontSize: 12,
    fontFamily: "'Cascadia Mono', Consolas, 'Courier New', monospace",
    lineHeight: 20,
    tabSize: 4,
    insertSpaces: true,
    detectIndentation: false,
    minimap: { enabled: false },
    folding: true,
    foldingHighlight: false,
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: false, indentation: false },
    scrollBeyondLastLine: false,
    smoothScrolling: false,
    fixedOverflowWidgets: true,
    renderLineHighlight: 'line',
    scrollbar: {
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10,
      useShadows: false,
    },
  });

  const subscription = model.onDidChangeContent(() => onChange(model.getValue()));
  return {
    editor: editor,
    destroy() {
      subscription.dispose();
      editor.dispose();
      model.dispose();
    },
  };
}

window.LuaMonaco = { monaco: monaco, create: create };
