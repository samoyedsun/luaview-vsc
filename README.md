# Lua View

Visual Lua configuration editor for VS Code with table, value, Monaco code, and function-lint panels.

![Lua View preview](preview.png)

- Repository: <https://github.com/samoyedsun/luaview-vsc>

## Features

- Outline of top-level declarations and nested table fields, with source reveal and context-menu visualization.
- Four panel modes:
  - **Table**: collapsible grid, filters, key/type switching, and field add/delete/copy/paste.
  - **Value**: scalar value editing.
  - **Code**: Monaco fragment editing with minimal-diff write-back.
  - **Lint**: heuristic checks for long functions, parameter count, loop string concatenation/global lookups, implicit globals, and unused symbols.
- Overview page for all top-level declarations; preview tabs are reusable and pinnable.
- Edits preserve unrelated comments, whitespace, and formatting as much as possible.

## Install and develop

Requires VS Code `^1.80.0`; Node.js is needed for development and packaging.

```bash
npm install
npm test
npm run package
code --install-extension luaview-0.0.1.vsix
```

Press `F5` to launch an Extension Development Host.

For browser preview, run `node test/serve.js` and open <http://127.0.0.1:8123/test/preview.html>. Optional parameters: `?auto=table`, `?auto=overview`, or `?auto=selftest`.

## Limitations

- The parser supports only the Lua subset needed for visualization, not complete Lua syntax.
- Local variables are not visualized; only top-level declarations and table fields are supported.
