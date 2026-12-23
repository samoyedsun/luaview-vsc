'use strict';

// 把 Monaco 打包到 media/vendor/，Webview 直接 <script> 引入即可使用：
// 扩展运行时依然零 node_modules 依赖，产物随扩展一起提交，安装后无需构建。
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(ROOT, 'media', 'vendor');
const OUT_FILE = path.join(VENDOR_DIR, 'monaco.js');
const WORKER_FILE = path.join(VENDOR_DIR, 'monaco-worker.js');
const WORKER_ENTRY = path.join(ROOT, 'node_modules', 'monaco-editor', 'esm', 'vs', 'editor', 'editor.worker.js');

async function build(entryPoints, outfile, options = {}) {
  await esbuild.build(Object.assign({
    entryPoints: entryPoints,
    outfile: outfile,
    bundle: true,
    format: 'iife',
    minify: true,
    target: ['chrome96'],
    legalComments: 'none',
  }, options));
  console.log(path.basename(outfile) + ' ' + (fs.statSync(outfile).size / 1024 / 1024).toFixed(2) + ' MB');
}

async function main() {
  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  await build([path.join(__dirname, 'editor-entry.js')], OUT_FILE, {
    loader: {
      '.ttf': 'dataurl',
      '.woff': 'dataurl',
      '.woff2': 'dataurl',
    },
  });
  await build([WORKER_ENTRY], WORKER_FILE);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
