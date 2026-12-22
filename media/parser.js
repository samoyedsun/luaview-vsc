/*
 * Lua 脚本视图 - 轻量 Lua 解析模块（浏览器/Node 共用）
 *
 * 仅覆盖可视化所需的子集：顶层声明（local/赋值/函数）、表构造器、
 * 标量/表达式节点、字段路径解析、右键标识符分类、表格行/列收集。
 * 所有区间均为 JavaScript 字符串下标（UTF-16），与 VS Code 文档偏移一致。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LuaParser = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEYWORDS = new Set([
    'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function',
    'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then',
    'true', 'until', 'while',
  ]);

  // 表达式在顶层遇到这些关键字应停止
  const EXPR_STOP_KEYWORDS = new Set([
    'end', 'else', 'elseif', 'until', 'then', 'do', 'local', 'if', 'for', 'while',
    'repeat', 'return', 'break', 'goto',
  ]);

  const STMT_START_KEYWORDS = new Set([
    'local', 'function', 'if', 'for', 'while', 'repeat', 'do', 'return', 'break', 'goto',
  ]);

  function isIdentStart(ch) {
    return /[A-Za-z_]/.test(ch);
  }
  function isIdentPart(ch) {
    return /[A-Za-z0-9_]/.test(ch);
  }
  function isDigit(ch) {
    return ch >= '0' && ch <= '9';
  }
  function isSpace(ch) {
    return /\s/.test(ch);
  }

  // ---------------------------------------------------------------------------
  // 词法分析
  // ---------------------------------------------------------------------------
  function longBracketLevel(text, pos) {
    if (text[pos] !== '[') return -1;
    let j = pos + 1;
    while (j < text.length && text[j] === '=') j++;
    if (j < text.length && text[j] === '[') return j - pos - 1;
    return -1;
  }

  function longBracketEnd(text, pos, level) {
    const close = ']' + '='.repeat(level) + ']';
    const e = text.indexOf(close, pos);
    return e < 0 ? text.length : e + close.length;
  }

  function tokenize(text) {
    const tokens = [];
    const n = text.length;
    let i = 0;

    while (i < n) {
      const c = text[i];

      if (isSpace(c)) {
        i++;
        continue;
      }

      // 注释
      if (c === '-' && text[i + 1] === '-') {
        const start = i;
        const level = longBracketLevel(text, i + 2);
        if (level >= 0) {
          const e = longBracketEnd(text, i + 2 + level + 2, level);
          tokens.push({ type: 'comment', value: text.slice(start, e), start, end: e });
          i = e;
        } else {
          let e = text.indexOf('\n', i);
          if (e < 0) e = n;
          tokens.push({ type: 'comment', value: text.slice(start, e), start, end: e });
          i = e;
        }
        continue;
      }

      // 长字符串 [[...]]
      if (c === '[') {
        const level = longBracketLevel(text, i);
        if (level >= 0) {
          const start = i;
          const e = longBracketEnd(text, i + level + 2, level);
          tokens.push({ type: 'string', value: text.slice(start, e), start, end: e, long: true });
          i = e;
          continue;
        }
      }

      // 短字符串
      if (c === '"' || c === "'") {
        const start = i;
        const quote = c;
        i++;
        while (i < n) {
          if (text[i] === '\\') {
            i += 2;
            continue;
          }
          if (text[i] === quote) {
            i++;
            break;
          }
          if (text[i] === '\n') break;
          i++;
        }
        if (i > n) i = n;
        tokens.push({ type: 'string', value: text.slice(start, i), start, end: i, quote });
        continue;
      }

      // 数字
      if (isDigit(c) || (c === '.' && isDigit(text[i + 1]))) {
        const start = i;
        if (c === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
          i += 2;
          while (i < n && /[0-9a-fA-F.]/.test(text[i])) i++;
          if (text[i] === 'p' || text[i] === 'P') {
            i++;
            if (text[i] === '+' || text[i] === '-') i++;
            while (i < n && isDigit(text[i])) i++;
          }
        } else {
          while (i < n && /[0-9.]/.test(text[i])) i++;
          if (text[i] === 'e' || text[i] === 'E') {
            i++;
            if (text[i] === '+' || text[i] === '-') i++;
            while (i < n && isDigit(text[i])) i++;
          }
        }
        tokens.push({ type: 'number', value: text.slice(start, i), start, end: i });
        continue;
      }

      // 标识符 / 关键字
      if (isIdentStart(c)) {
        const start = i;
        i++;
        while (i < n && isIdentPart(text[i])) i++;
        const value = text.slice(start, i);
        tokens.push({ type: KEYWORDS.has(value) ? 'keyword' : 'name', value, start, end: i });
        continue;
      }

      // 符号
      if (text.substr(i, 3) === '...') {
        tokens.push({ type: 'symbol', value: '...', start: i, end: i + 3 });
        i += 3;
        continue;
      }
      const two = text.substr(i, 2);
      if (two === '==' || two === '~=' || two === '<=' || two === '>=' || two === '//' ||
          two === '..' || two === '::' || two === '<<' || two === '>>') {
        tokens.push({ type: 'symbol', value: two, start: i, end: i + 2 });
        i += 2;
        continue;
      }
      tokens.push({ type: 'symbol', value: c, start: i, end: i + 1 });
      i++;
    }

    return tokens;
  }

  // ---------------------------------------------------------------------------
  // 结构辅助：块深度、括号深度、括号配对
  // ---------------------------------------------------------------------------
  function computeStructure(ctx) {
    const { code } = ctx;
    const n = code.length;
    const depthAt = new Array(n);
    const parenAt = new Array(n);
    let block = 0;
    let pendingLoopDo = 0;
    let paren = 0;

    for (let i = 0; i < n; i++) {
      const t = code[i];
      depthAt[i] = block;
      parenAt[i] = paren;

      if (t.type === 'symbol') {
        if (t.value === '(' || t.value === '[' || t.value === '{') paren++;
        else if (t.value === ')' || t.value === ']' || t.value === '}') paren = Math.max(0, paren - 1);
      } else if (t.type === 'keyword') {
        switch (t.value) {
          case 'for':
          case 'while':
            block++;
            pendingLoopDo++;
            break;
          case 'do':
            if (pendingLoopDo > 0) pendingLoopDo--;
            else block++;
            break;
          case 'function':
          case 'if':
          case 'repeat':
            block++;
            break;
          case 'end':
          case 'until':
            block = Math.max(0, block - 1);
            break;
          default:
            break;
        }
      }
    }

    ctx.depthAt = depthAt;
    ctx.parenAt = parenAt;

    // 括号配对
    const match = new Map();
    const stack = [];
    const closers = { ')': '(', ']': '[', '}': '{' };
    for (let i = 0; i < n; i++) {
      const t = code[i];
      if (t.type !== 'symbol') continue;
      if (t.value === '(' || t.value === '[' || t.value === '{') {
        stack.push(i);
      } else if (closers[t.value]) {
        const open = stack.pop();
        if (open !== undefined && code[open].value === closers[t.value]) {
          match.set(open, i);
          match.set(i, open);
        }
      }
    }
    ctx.match = match;
  }

  function isKw(t, word) {
    return !!t && t.type === 'keyword' && t.value === word;
  }
  function isSym(t, word) {
    return !!t && t.type === 'symbol' && t.value === word;
  }
  function newlineBetween(text, a, b) {
    return text.slice(a, b).indexOf('\n') >= 0;
  }
  function exprCanEnd(t) {
    if (!t) return false;
    if (t.type === 'name' || t.type === 'number' || t.type === 'string') return true;
    if (t.type === 'keyword' && (t.value === 'true' || t.value === 'false' || t.value === 'nil' || t.value === 'end')) return true;
    if (t.type === 'symbol' && (t.value === ')' || t.value === ']' || t.value === '}')) return true;
    return false;
  }
  function stmtCanStart(t) {
    if (!t) return false;
    if (t.type === 'name') return true;
    if (t.type === 'keyword' && STMT_START_KEYWORDS.has(t.value)) return true;
    return false;
  }

  function consumeExpression(ctx, startIdx) {
    const { code, text } = ctx;
    const n = code.length;
    if (startIdx >= n) return startIdx;
    const baseParen = ctx.parenAt[startIdx];
    const baseBlock = ctx.depthAt[startIdx];
    let k = startIdx + 1;
    while (k < n) {
      const t = code[k];
      if (ctx.parenAt[k] === baseParen && ctx.depthAt[k] === baseBlock) {
        if (t.type === 'symbol' && (t.value === ',' || t.value === ';')) break;
        if (t.type === 'keyword' && EXPR_STOP_KEYWORDS.has(t.value)) break;
        const prev = code[k - 1];
        if (newlineBetween(text, prev.end, t.start) && exprCanEnd(prev) && stmtCanStart(t)) break;
      }
      k++;
    }
    return k;
  }

  // ---------------------------------------------------------------------------
  // 字符串字面量
  // ---------------------------------------------------------------------------
  function decodeLuaString(raw) {
    if (!raw) return '';
    if (raw[0] === '[') {
      const level = longBracketLevel(raw, 0);
      if (level >= 0) {
        const inner = raw.slice(level + 2, raw.length - (level + 2));
        return inner[0] === '\n' ? inner.slice(1) : inner;
      }
    }
    const quote = raw[0];
    if (quote !== '"' && quote !== "'") return raw;
    const closed = raw.length > 1 && raw[raw.length - 1] === quote;
    const s = closed ? raw.slice(1, -1) : raw.slice(1);
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c !== '\\') {
        out += c;
        continue;
      }
      const nx = s[++i];
      switch (nx) {
        case 'n': out += '\n'; break;
        case 't': out += '\t'; break;
        case 'r': out += '\r'; break;
        case 'a': out += '\x07'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'v': out += '\v'; break;
        case '\\': out += '\\'; break;
        case '"': out += '"'; break;
        case "'": out += "'"; break;
        case '\n': out += '\n'; break;
        case 'x': {
          const hex = s.substr(i + 1, 2);
          const code = parseInt(hex, 16);
          if (!isNaN(code)) out += String.fromCharCode(code);
          i += 2;
          break;
        }
        case 'u': {
          if (s[i + 1] === '{') {
            const close = s.indexOf('}', i + 2);
            if (close > 0) {
              const cp = parseInt(s.slice(i + 2, close), 16);
              if (!isNaN(cp)) out += String.fromCodePoint(cp);
              i = close;
              break;
            }
          }
          out += 'u';
          break;
        }
        case 'z': {
          while (i + 1 < s.length && isSpace(s[i + 1])) i++;
          break;
        }
        default: {
          if (isDigit(nx)) {
            let num = nx;
            let k = i + 1;
            while (k < s.length && k < i + 3 && isDigit(s[k])) {
              num += s[k];
              k++;
            }
            out += String.fromCharCode(parseInt(num, 10));
            i = k - 1;
          } else {
            out += nx === undefined ? '' : nx;
          }
        }
      }
    }
    return out;
  }

  function encodeLuaString(value) {
    return JSON.stringify(String(value));
  }

  function isLuaIdentifier(s) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !KEYWORDS.has(s);
  }
  function isLuaNumber(s) {
    return /^[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/.test(s);
  }
  // 依据键类型生成源码中的键文本：字符串键用标识符或带引号，数字键用 [n]
  function renderKeyText(key, keyIsString) {
    if (keyIsString) return isLuaIdentifier(key) ? key : encodeLuaString(key);
    return isLuaNumber(key) ? '[' + key + ']' : '[' + encodeLuaString(key) + ']';
  }

  // 生成完整的表项键源码：非标识符字符串键与数字键都必须带方括号，保证语法合法
  function renderEntryKey(key, keyIsString) {
    if (keyIsString) {
      const k = String(key);
      return isLuaIdentifier(k) ? k : '[' + encodeLuaString(k) + ']';
    }
    return isLuaNumber(key) ? '[' + key + ']' : '[' + encodeLuaString(String(key)) + ']';
  }

  // 把节点树序列化为规范 Lua 源码（仅用于新增/粘贴节点文本，不再重写整表）
  function serializeNode(node, indent) {
    if (!node) return 'nil';
    if (node.type === 'table') {
      if (!node.children || node.children.length === 0) return '{}';
      const pad = indent || '';
      const childPad = pad + '    ';
      const parts = [];
      for (const c of node.children) {
        let line = childPad;
        if (c.keyStart !== undefined) line += renderEntryKey(c.key, c.keyIsString) + ' = ';
        line += serializeNode(c, childPad);
        parts.push(line);
      }
      return '{\n' + parts.join(',\n') + '\n' + pad + '}';
    }
    if (node.type === 'string') return encodeLuaString(node.value);
    if (node.type === 'number') return node.raw != null && node.raw !== '' ? node.raw : String(node.value);
    if (node.type === 'boolean') return node.value ? 'true' : 'false';
    if (node.type === 'nil') return 'nil';
    if (node.type === 'reference') return node.raw != null && node.raw !== '' ? node.raw : String(node.value);
    return 'nil';
  }

  // 序列化单个表项（仅用于新增节点）：带显式键则输出「键 = 值」，否则输出裸值
  function serializeEntry(child, indent) {
    if (child.keyStart !== undefined) {
      return renderEntryKey(child.key, child.keyIsString) + ' = ' + serializeNode(child, indent);
    }
    return serializeNode(child, indent);
  }

  function cloneNode(node) {
    return node == null ? null : JSON.parse(JSON.stringify(node));
  }

  // 计算新增子节点的键：父表已有数字键则取 maxNum+1，否则取 newKey/newKey1/...
  function addChildKey(parent) {
    let hasNumeric = false;
    let maxNum = 0;
    for (const c of (parent && parent.children) || []) {
      if (!c.keyIsString) {
        const n = Number(c.key);
        if (!isNaN(n)) {
          hasNumeric = true;
          if (n > maxNum) maxNum = n;
        }
      }
    }
    if (hasNumeric) return { key: String(maxNum + 1), keyIsString: false };
    let idx = 1;
    let key = 'newKey';
    const exists = (s) => (parent && parent.children || []).some((c) => c.keyIsString && c.key === s);
    while (exists(key)) key = 'newKey' + idx++;
    return { key, keyIsString: true };
  }

  // 依据父表已有的键，为粘贴的节点生成不冲突的键
  function uniqueKey(parent, baseKey, keyIsString) {
    const children = (parent && parent.children) || [];
    const exists = (k, s) => children.some((c) => !!c.keyIsString === !!s && c.key === k);
    if (keyIsString) {
      if (!exists(baseKey, true)) return { key: baseKey, keyIsString: true };
      let i = 2;
      let key = baseKey + i;
      while (exists(key, true)) key = baseKey + (i++);
      return { key, keyIsString: true };
    }
    let maxNum = 0;
    for (const c of children) {
      if (!c.keyIsString) {
        const n = Number(c.key);
        if (!isNaN(n) && n > maxNum) maxNum = n;
      }
    }
    return { key: String(maxNum + 1), keyIsString: false };
  }

  // 收集表中所有带显式键的标量节点（用于列头全文档重命名）
  function collectScalarKeyNodes(root) {
    const out = [];
    (function walk(node) {
      if (!node) return;
      if (node.type === 'table') {
        for (const c of node.children) {
          if (c.type === 'table') walk(c);
          else if (c.keyStart !== undefined) out.push(c);
        }
      }
    })(root);
    return out;
  }

  // ---------------------------------------------------------------------------
  // 表达式分类 / 表构造器解析
  // ---------------------------------------------------------------------------
  function classifyExpression(ctx, sIdx, eIdx) {
    const { code, text } = ctx;
    if (sIdx >= eIdx) return null;
    const first = code[sIdx];
    const last = code[eIdx - 1];

    if (isSym(first, '{') && ctx.match.get(sIdx) === eIdx - 1) {
      return buildTable(ctx, sIdx, eIdx - 1);
    }

    const count = eIdx - sIdx;
    if (count === 1) {
      if (first.type === 'string') {
        return {
          type: 'string',
          raw: first.value,
          value: decodeLuaString(first.value),
          valueStart: first.start,
          valueEnd: first.end,
        };
      }
      if (first.type === 'number') {
        return {
          type: 'number',
          raw: first.value,
          value: first.value,
          valueStart: first.start,
          valueEnd: first.end,
        };
      }
      if (isKw(first, 'true') || isKw(first, 'false')) {
        return {
          type: 'boolean',
          raw: first.value,
          value: first.value === 'true',
          valueStart: first.start,
          valueEnd: first.end,
        };
      }
      if (isKw(first, 'nil')) {
        return {
          type: 'nil',
          raw: 'nil',
          value: null,
          valueStart: first.start,
          valueEnd: first.end,
        };
      }
    }

    if (count === 2 && isSym(first, '-') && last.type === 'number') {
      const raw = text.slice(first.start, last.end);
      return {
        type: 'number',
        raw,
        value: raw,
        valueStart: first.start,
        valueEnd: last.end,
      };
    }

    const raw = text.slice(first.start, last.end).trim();
    return {
      type: 'reference',
      raw,
      value: raw,
      valueStart: first.start,
      valueEnd: last.end,
    };
  }

  function buildTable(ctx, openIdx, closeIdx) {
    const { code, text } = ctx;
    const baseParen = ctx.parenAt[openIdx] + 1;
    const baseBlock = ctx.depthAt[openIdx];
    const node = {
      type: 'table',
      key: null,
      keyIsString: false,
      raw: text.slice(code[openIdx].start, code[closeIdx].end),
      rangeStart: code[openIdx].start,
      rangeEnd: code[closeIdx].end,
      children: [],
    };

    let idx = openIdx + 1;
    let positional = 0;

    while (idx < closeIdx) {
      if (isSym(code[idx], ',') || isSym(code[idx], ';')) {
        idx++;
        continue;
      }

      let key = null;
      let keyIsString = false;
      let keyStart;
      let keyEnd;
      let entryStartPos;
      let valueIdx = idx;

      if (isSym(code[idx], '[')) {
        const rb = ctx.match.get(idx);
        if (rb === undefined || rb >= closeIdx) break;
        const keyS = idx + 1;
        const keyE = rb;
        entryStartPos = code[idx].start;
        if (keyE > keyS) {
          const keyNode = classifyExpression(ctx, keyS, keyE);
          if (keyNode && keyNode.type === 'string') {
            key = keyNode.value;
            keyIsString = true;
          } else if (keyNode && keyNode.type === 'number') {
            key = keyNode.value;
            keyIsString = false;
          } else {
            key = text.slice(code[keyS].start, code[keyE - 1].end).trim();
            keyIsString = false;
          }
          keyStart = code[keyS].start;
          keyEnd = code[keyE - 1].end;
        } else {
          key = '';
          keyIsString = false;
        }
        valueIdx = rb + 1;
        if (isSym(code[valueIdx], '=')) valueIdx++;
        else {
          // 不是合法的键定义，跳过当前项
          idx = rb + 1;
          continue;
        }
      } else if (code[idx].type === 'name' && isSym(code[idx + 1], '=')) {
        key = code[idx].value;
        keyIsString = true;
        keyStart = code[idx].start;
        keyEnd = code[idx].end;
        entryStartPos = code[idx].start;
        valueIdx = idx + 2;
      } else {
        positional++;
        key = String(positional);
        keyIsString = false;
      }

      if (valueIdx >= closeIdx) break;

      // 跳过未捕获的匿名 function 体等造成的深度差异：只在本层分隔符处停下
      let k = valueIdx;
      while (k < closeIdx) {
        const tk = code[k];
        if (ctx.parenAt[k] === baseParen && ctx.depthAt[k] === baseBlock) {
          if (tk.type === 'symbol' && (tk.value === ',' || tk.value === ';')) break;
        }
        k++;
      }

      if (k > valueIdx) {
        const child = classifyExpression(ctx, valueIdx, k);
        if (child) {
          child.key = key;
          child.keyIsString = keyIsString;
          if (keyStart !== undefined) {
            child.keyStart = keyStart;
            child.keyEnd = keyEnd;
          }
          // 轻量 CST：记录整项跨度（含键的方括号 ~ 值终点）与分隔符位置，
          // 供结构编辑做最小文本插入/删除，不触碰其余原文
          const valStart = child.type === 'table' ? child.rangeStart : child.valueStart;
          const valEnd = child.type === 'table' ? child.rangeEnd : child.valueEnd;
          child.entryStart = entryStartPos !== undefined ? entryStartPos : valStart;
          child.entryEnd = valEnd;
          node.children.push(child);
          // 记录紧随其后的分隔符（逗号/分号）位置：k 停在值结束后的分隔符处
          if (k < closeIdx && (isSym(code[k], ',') || isSym(code[k], ';'))) {
            child.sepStart = code[k].start;
            child.sepEnd = code[k].end;
          }
        }
      }
      idx = k;
      if (idx < closeIdx && (isSym(code[idx], ',') || isSym(code[idx], ';'))) idx++;
    }

    // 记录表的排版风格：是否多行、以及子项的缩进
    node.multiline = /\r?\n/.test(node.raw);
    node.indent = '    ';
    if (node.children.length > 0) {
      const first = node.children[0];
      const seg = text.slice(node.rangeStart + 1, first.entryStart);
      const m = /(?:^|\n)([ \t]*)$/.exec(seg);
      if (m) node.indent = m[1];
    }

    return node;
  }

  // ---------------------------------------------------------------------------
  // 顶层声明解析
  // ---------------------------------------------------------------------------
  function parseFunctionDecl(ctx, funcIdx, stmtStartIdx) {
    const { code } = ctx;
    const n = code.length;
    if (funcIdx + 1 >= n || code[funcIdx + 1].type !== 'name') return null;

    let j = funcIdx + 1;
    const nameStart = code[j].start;
    let nameEnd = code[j].end;
    let name = code[j].value;
    j++;
    while (j + 1 < n && code[j].type === 'symbol' && (code[j].value === '.' || code[j].value === ':') && code[j + 1].type === 'name') {
      name += code[j].value + code[j + 1].value;
      nameEnd = code[j + 1].end;
      j += 2;
    }

    // 解析形参列表（用于参数定义/引用追踪）
    const params = [];
    if (isSym(code[j], '(')) {
      const close = ctx.match.get(j);
      if (close !== undefined) {
        for (let k = j + 1; k < close; k++) {
          if (code[k].type === 'name') {
            params.push({ name: code[k].value, start: code[k].start });
          }
        }
      }
    }

    const baseDepth = ctx.depthAt[funcIdx];
    let endIdx = -1;
    for (let k = j; k < n; k++) {
      if (isKw(code[k], 'end') && ctx.depthAt[k] === baseDepth + 1 && ctx.parenAt[k] === 0) {
        endIdx = k;
        break;
      }
    }
    const declEnd = endIdx >= 0 ? code[endIdx].end : code[n - 1].end;
    const declStart = code[stmtStartIdx].start;
    const next = endIdx >= 0 ? endIdx + 1 : n;

    return {
      next,
      decl: {
        id: 0,
        name,
        kind: 'func',
        nameStart,
        nameEnd,
        declStart,
        declEnd,
        exprStart: -1,
        exprEnd: -1,
        node: null,
        params,
      },
    };
  }

  function isStatementStart(ctx, i) {
    const { code, text } = ctx;
    if (i === 0) return true;
    const prev = code[i - 1];
    const cur = code[i];
    if (isSym(prev, ';')) return true;
    if (isKw(prev, 'end') || isKw(prev, 'until')) return true;
    if (newlineBetween(text, prev.end, cur.start) && exprCanEnd(prev)) return true;
    return false;
  }

  function parseAssignment(ctx, startIdx, isLocal) {
    const { code, text } = ctx;
    const n = code.length;
    let i = startIdx + (isLocal ? 1 : 0);
    if (i >= n || code[i].type !== 'name') return null;

    const targets = [];
    while (i < n) {
      if (code[i].type !== 'name') return null;
      const first = code[i];
      let last = first;
      let j = i + 1;
      const parts = [first.value];
      while (j + 1 < n && isSym(code[j], '.') && code[j + 1].type === 'name') {
        parts.push(code[j + 1].value);
        last = code[j + 1];
        j += 2;
      }
      targets.push({
        name: parts.join('.'),
        isSimple: parts.length === 1,
        nameStart: first.start,
        nameEnd: last.end,
      });
      if (isSym(code[j], ',') && j + 1 < n && code[j + 1].type === 'name') {
        i = j + 1;
        continue;
      }
      i = j;
      break;
    }

    if (!isSym(code[i], '=')) return null;
    i++; // 跳过 '='

    const exprRanges = [];
    let k = i;
    while (k < n) {
      const s = k;
      const e = consumeExpression(ctx, s);
      if (e <= s) break;
      exprRanges.push([s, e]);
      k = e;
      if (isSym(code[k], ',')) {
        k++;
        continue;
      }
      break;
    }

    const declStart = code[startIdx].start;
    let lastTokIdx = exprRanges.length > 0 ? exprRanges[exprRanges.length - 1][1] - 1 : i - 1;
    const declEnd = code[lastTokIdx].end;
    const next = Math.max(lastTokIdx + 1, startIdx + 1);

    const decls = [];
    for (let t = 0; t < targets.length; t++) {
      const target = targets[t];
      const range = exprRanges[t] || null;
      let node = null;
      if (target.isSimple && range) {
        node = classifyExpression(ctx, range[0], range[1]);
      }
      decls.push({
        id: 0,
        name: target.name,
        kind: 'var',
        nameStart: target.nameStart,
        nameEnd: target.nameEnd,
        declStart,
        declEnd,
        exprStart: range ? code[range[0]].start : -1,
        exprEnd: range ? code[range[1] - 1].end : -1,
        node,
      });
    }

    return { decls, next };
  }

  function parseDeclarations(ctx) {
    const { code } = ctx;
    const n = code.length;
    const decls = [];
    let i = 0;
    while (i < n) {
      const t = code[i];
      const top = ctx.depthAt[i] === 0 && ctx.parenAt[i] === 0;
      if (!top) {
        i++;
        continue;
      }

      if (isKw(t, 'local') && isKw(code[i + 1], 'function')) {
        const r = parseFunctionDecl(ctx, i + 1, i);
        if (r) {
          decls.push(r.decl);
          i = r.next;
          continue;
        }
      } else if (isKw(t, 'local')) {
        const r = parseAssignment(ctx, i, true);
        if (r) {
          decls.push.apply(decls, r.decls);
          i = r.next;
          continue;
        }
      } else if (isKw(t, 'function')) {
        const r = parseFunctionDecl(ctx, i, i);
        if (r) {
          decls.push(r.decl);
          i = r.next;
          continue;
        }
      } else if (t.type === 'name' && isStatementStart(ctx, i)) {
        const r = parseAssignment(ctx, i, false);
        if (r) {
          decls.push.apply(decls, r.decls);
          i = r.next;
          continue;
        }
      }
      i++;
    }
    decls.forEach((d, idx) => {
      d.id = idx + 1;
    });
    return decls;
  }

  function parseLua(text) {
    const tokens = tokenize(text);
    const code = tokens.filter((t) => t.type !== 'comment');
    const ctx = { text: String(text || ''), tokens, code };
    computeStructure(ctx);
    ctx.decls = parseDeclarations(ctx);
    ctx.codeIndexOf = new Map();
    ctx.code.forEach((t, idx) => ctx.codeIndexOf.set(t.start, idx));
    return ctx;
  }

  // ---------------------------------------------------------------------------
  // 查询：声明、字段路径
  // ---------------------------------------------------------------------------
  function findDecl(ctx, name) {
    for (const d of ctx.decls) {
      if (d.name === name && d.kind === 'var' && d.node) return d;
    }
    for (const d of ctx.decls) {
      if (d.name === name) return d;
    }
    return null;
  }

  function findNodeByKeys(root, keys) {
    let cur = root;
    for (const f of keys) {
      if (!cur || cur.type !== 'table') return null;
      const child = cur.children.find((c) => c.key === f.key && !!c.keyIsString === !!f.isString);
      if (!child) return null;
      cur = child;
    }
    return cur;
  }

  // path = [变量名, 字段1, 字段2, ...]
  function resolveFieldPath(ctx, path) {
    if (!path || path.length === 0) return null;
    const decl = findDecl(ctx, path[0]);
    if (!decl) return null;
    if (path.length === 1) {
      // 函数等无表达式节点的声明也返回（仅支持代码模式）
      return { decl, node: decl.node || null, parent: null, keyNode: decl.node || null };
    }
    if (!decl.node) return null;
    let cur = decl.node;
    let parent = null;
    for (let i = 1; i < path.length; i++) {
      if (cur.type !== 'table') return null;
      const child = cur.children.find((c) => c.key === path[i]);
      if (!child) return null;
      parent = cur;
      cur = child;
    }
    return { decl, node: cur, parent, keyNode: cur };
  }

  // ---------------------------------------------------------------------------
  // 右键标识符分析
  // ---------------------------------------------------------------------------
  function findFieldKeyHit(node, offset, path, token) {
    if (!node || node.type !== 'table') return null;
    for (const child of node.children) {
      if (child.keyStart !== undefined && offset >= child.keyStart && offset < child.keyEnd) {
        if (token && (token.type === 'name' || token.type === 'string')) {
          return path.concat([child.key]);
        }
        return null;
      }
      if (child.type === 'table') {
        const hit = findFieldKeyHit(child, offset, path.concat([child.key]), token);
        if (hit) return hit;
      }
    }
    return null;
  }

  function isLocalDeclToken(ctx, idx) {
    const { code } = ctx;
    let j = idx - 1;
    while (j >= 0) {
      const p = code[j];
      if (isKw(p, 'local')) return true;
      if (isSym(p, ',')) {
        j--;
        if (j >= 0 && code[j].type === 'name') {
          j--;
          continue;
        }
      }
      return false;
    }
    return false;
  }

  // 提取 [ ... ] 索引表达式的键（与 buildTable 的键解析保持一致，便于匹配 child.key）
  function bracketKey(ctx, open, rb) {
    const { code, text } = ctx;
    if (rb - open <= 1) return null;
    const keyNode = classifyExpression(ctx, open + 1, rb);
    if (keyNode && keyNode.type === 'string') return { key: keyNode.value, isString: true };
    if (keyNode && keyNode.type === 'number') return { key: keyNode.value, isString: false };
    return { key: text.slice(code[open + 1].start, code[rb - 1].end).trim(), isString: false };
  }

  // 从被点击的 name token 向左回退，重建 a.b.c / a[1]["k"].x 访问链
  function accessChain(ctx, idx) {
    const { code } = ctx;
    const fields = []; // [{ key, isString }]
    let cur = idx;
    while (cur >= 0) {
      const t = code[cur];
      if (isSym(t, ']')) {
        const open = ctx.match.get(cur);
        if (open !== undefined && isSym(code[open], '[') && open >= 1) {
          const info = bracketKey(ctx, open, cur);
          if (info) fields.unshift(info);
          cur = open - 1;
          continue;
        }
        break;
      }
      if (cur >= 2 && isSym(code[cur - 1], '.')) {
        if (t.type === 'name') {
          fields.unshift({ key: t.value, isString: true });
          cur -= 2;
          continue;
        }
        break;
      }
      break;
    }
    return { rootIdx: cur, fields };
  }

  function findLocalDefinition(ctx, tokenName, beforeIdx) {
    const { code } = ctx;
    const depth = ctx.depthAt[beforeIdx];
    for (let j = beforeIdx - 1; j >= 0; j--) {
      if (isKw(code[j], 'local') && ctx.depthAt[j] <= depth) {
        if (code[j + 1] && code[j + 1].type === 'name' && code[j + 1].value === tokenName) {
          return code[j + 1].start;
        }
        // local a, b, c
        let k = j + 1;
        if (k < code.length && code[k].type === 'name') {
          k++;
          while (isSym(code[k], ',') && code[k + 1] && code[k + 1].type === 'name') {
            if (code[k + 1].value === tokenName) return code[k + 1].start;
            k += 2;
          }
        }
      }
    }
    return -1;
  }

  // 在 offset 所属的最内层函数形参中查找同名参数定义位置（无则返回 -1）
  function findFunctionParamDefinition(ctx, tokenName, offset) {
    let best = null;
    for (const d of ctx.decls) {
      if (d.kind !== 'func' || !d.params || d.params.length === 0) continue;
      if (offset < d.declStart || offset > d.declEnd) continue;
      for (const p of d.params) {
        if (p.name === tokenName) {
          if (!best || (d.declEnd - d.declStart) < (best.declEnd - best.declStart)) {
            best = { pos: p.start, declEnd: d.declEnd, declStart: d.declStart };
          }
          break;
        }
      }
    }
    return best ? best.pos : -1;
  }

  // token 是否恰为函数形参的定义位置
  function isFunctionParamDefToken(ctx, tokenStart) {
    for (const d of ctx.decls) {
      if (d.kind !== 'func' || !d.params) continue;
      for (const p of d.params) {
        if (p.start === tokenStart) return true;
      }
    }
    return false;
  }

  function analyzeIdentifier(ctx, offset) {
    const { code, text } = ctx;
    const none = { kind: 'None', token: null, name: '', fieldPath: null, hasDefinition: false, defPos: -1, defLabel: '' };

    // 定位包含 offset 的标识符 token（仅 name；不落在字符串/注释内）
    let token = null;
    let tokIdx = -1;
    for (let i = 0; i < code.length; i++) {
      const t = code[i];
      if (t.start > offset) break;
      if (offset >= t.start && offset < t.end) {
        token = t;
        tokIdx = i;
        break;
      }
    }
    if (!token) return none;

    // 1) 顶层声明名
    for (const d of ctx.decls) {
      if (token.type === 'name' && offset >= d.nameStart && offset < d.nameEnd) {
        if (d.name.indexOf('.') >= 0) {
          // 形如 A.B：仅当点击的是第一个名字时视作顶层定义
          if (code[tokIdx].start === d.nameStart) {
            return { kind: 'TopLevelDef', token, name: d.name, fieldPath: null, hasDefinition: true, defPos: d.nameStart, defLabel: d.name };
          }
        } else {
          return { kind: 'TopLevelDef', token, name: d.name, fieldPath: null, hasDefinition: true, defPos: d.nameStart, defLabel: d.name };
        }
      }
      if (d.node) {
        const hit = findFieldKeyHit(d.node, offset, [d.name], token);
        if (hit) {
          return {
            kind: 'FieldDef',
            token,
            name: hit[hit.length - 1],
            fieldPath: hit,
            hasDefinition: true,
            defPos: offset,
            defLabel: hit.join('.'),
          };
        }
      }
    }

    if (token.type !== 'name') return none;

    // 2) 局部变量定义本身（局部变量暂不支持可视化）
    if (isLocalDeclToken(ctx, tokIdx)) {
      return { kind: 'LocalDef', token, name: token.value, fieldPath: null, hasDefinition: true, defPos: token.start, defLabel: token.value };
    }
    // 2.5) 函数形参定义本身
    if (isFunctionParamDefToken(ctx, token.start)) {
      return { kind: 'LocalDef', token, name: token.value, fieldPath: null, hasDefinition: true, defPos: token.start, defLabel: token.value };
    }

    // 3) 引用：先处理 a.b.c 链
    const chain = accessChain(ctx, tokIdx);
    if (chain.fields.length > 0) {
      const rootName = code[chain.rootIdx].value;
      const decl = findDecl(ctx, rootName);
      const label = rootName + chain.fields.map((f) => {
        const k = String(f.key);
        if (f.isString && isLuaIdentifier(k)) return '.' + k;
        return '[' + (f.isString ? encodeLuaString(k) : k) + ']';
      }).join('');
      if (decl && decl.node) {
        const target = findNodeByKeys(decl.node, chain.fields);
        if (target && target.keyStart !== undefined) {
          return { kind: 'Reference', token, name: token.value, fieldPath: chain.fields, hasDefinition: true, defPos: target.keyStart, defLabel: label };
        }
      }
      const localPos = findLocalDefinition(ctx, rootName, tokIdx);
      const paramPos = localPos < 0 ? findFunctionParamDefinition(ctx, rootName, token.end) : -1;
      return { kind: 'Reference', token, name: token.value, fieldPath: chain.fields, hasDefinition: false, defPos: localPos >= 0 ? localPos : paramPos, defLabel: label };
    }

    // 4) 普通引用
    const decl = findDecl(ctx, token.value);
    if (decl) {
      return { kind: 'Reference', token, name: token.value, fieldPath: null, hasDefinition: true, defPos: decl.nameStart, defLabel: decl.name };
    }
    const localPos = findLocalDefinition(ctx, token.value, tokIdx);
    if (localPos >= 0) {
      return { kind: 'Reference', token, name: token.value, fieldPath: null, hasDefinition: true, defPos: localPos, defLabel: token.value };
    }
    const paramPos = findFunctionParamDefinition(ctx, token.value, token.end);
    if (paramPos >= 0) {
      return { kind: 'Reference', token, name: token.value, fieldPath: null, hasDefinition: true, defPos: paramPos, defLabel: token.value };
    }
    return { kind: 'Reference', token, name: token.value, fieldPath: null, hasDefinition: false, defPos: -1, defLabel: '' };
  }

  // ---------------------------------------------------------------------------
  // 网格列 / 行 / 折叠路径
  // ---------------------------------------------------------------------------
  function collectGridColumns(root) {
    const map = new Map();
    (function walk(node) {
      if (!node || node.type !== 'table') return;
      for (const c of node.children) {
        if (c.type === 'table') {
          walk(c);
        } else {
          const k = (c.keyIsString ? 's:' : 'n:') + c.key;
          if (!map.has(k)) map.set(k, { key: c.key, isString: c.keyIsString });
        }
      }
    })(root);
    const cols = Array.from(map.values());
    cols.sort((a, b) => {
      if (a.isString !== b.isString) return a.isString ? -1 : 1;
      if (!a.isString) {
        const na = Number(a.key);
        const nb = Number(b.key);
        if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
      }
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    return cols;
  }

  function pathKey(path) {
    return JSON.stringify(path || []);
  }

  function countDescendantTables(node) {
    let c = 0;
    for (const ch of node.children) {
      if (ch.type === 'table') c += 1 + countDescendantTables(ch);
    }
    return c;
  }

  // 行号固定按全部展开计算，折叠只影响可见性
  function collectGridRows(root, collapsedPaths) {
    const rows = [];
    let nextNumber = 1;
    (function visit(node, parent, depth, path) {
      const number = nextNumber++;
      const pk = pathKey(path);
      rows.push({ node, parent, depth, number, path, pathKey: pk });
      const collapsed = collapsedPaths && collapsedPaths.has(pk);
      if (collapsed) {
        nextNumber += countDescendantTables(node);
        return;
      }
      for (const ch of node.children) {
        if (ch.type === 'table') visit(ch, node, depth + 1, path.concat([ch.key]));
      }
    })(root, null, 0, []);
    return rows;
  }

  // level: 根表为 1，嵌套一层 +1
  function collectTableInfos(root) {
    const infos = [];
    (function visit(node, level, path) {
      if (!node || node.type !== 'table') return;
      const hasTableChild = node.children.some((c) => c.type === 'table');
      infos.push({ pathKey: pathKey(path), path, level, hasTableChild });
      for (const ch of node.children) {
        if (ch.type === 'table') visit(ch, level + 1, path.concat([ch.key]));
      }
    })(root, 1, []);
    return infos;
  }

  return {
    tokenize,
    parseLua,
    analyzeIdentifier,
    findDecl,
    findNodeByKeys,
    resolveFieldPath,
    collectGridColumns,
    collectGridRows,
    collectTableInfos,
    pathKey,
    decodeLuaString,
    encodeLuaString,
    renderKeyText,
    serializeNode,
    serializeEntry,
    cloneNode,
    addChildKey,
    uniqueKey,
    collectScalarKeyNodes,
    isLuaIdentifier,
    isLuaNumber,
  };
});
