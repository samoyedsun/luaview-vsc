(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LuaLint = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LIMITS = { funcLines: 60, params: 4 };
  const RULES = [
    { id: 'func-too-long', name: 'Function length', category: 'style' },
    { id: 'too-many-params', name: 'Parameter count', category: 'style' },
    { id: 'loop-concat', name: 'String concatenation in loops', category: 'performance' },
    { id: 'loop-global-lookup', name: 'Global library lookup in loops', category: 'performance' },
    { id: 'global-assign', name: 'Implicit global assignment', category: 'style' },
    { id: 'unused-symbol', name: 'Unused parameters / locals', category: 'style' },
  ];
  const GLOBAL_LIBS = [
    'math', 'table', 'string', 'utf8', 'os', 'io', 'coroutine', 'debug', 'package',
  ];
  const STMT_PREV_KEYWORDS = [
    'do', 'then', 'else', 'repeat', 'end',
  ];
  const EXPR_END_KEYWORDS = ['true', 'false', 'nil', 'end', 'break'];

  const cache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function isSym(t, word) {
    return !!t && t.type === 'symbol' && t.value === word;
  }

  function isKw(t, word) {
    return !!t && t.type === 'keyword' && t.value === word;
  }

  function exprCanEnd(t) {
    if (!t) return false;
    if (t.type === 'name' || t.type === 'number' || t.type === 'string') return true;
    if (t.type === 'keyword' && EXPR_END_KEYWORDS.indexOf(t.value) >= 0) return true;
    if (t.type === 'symbol' && (t.value === ')' || t.value === ']' || t.value === '}')) return true;
    return false;
  }

  function lineAt(text, offset) {
    let line = 1;
    const end = Math.min(offset, text.length);
    for (let i = 0; i < end; i++) {
      if (text.charCodeAt(i) === 10) line++;
    }
    return line;
  }

  function tokenIndexAt(code, offset) {
    let lo = 0;
    let hi = code.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (code[mid].start <= offset) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function findFunctionEnd(ctx, funcIdx) {
    const baseDepth = ctx.depthAt[funcIdx];
    for (let k = funcIdx + 1; k < ctx.code.length; k++) {
      if (isKw(ctx.code[k], 'end') && ctx.depthAt[k] === baseDepth + 1 && ctx.parenAt[k] === 0) return k;
    }
    return -1;
  }

  function collectLoops(ctx, from, to) {
    const code = ctx.code;
    const loops = [];
    for (let i = from; i < to; i++) {
      if (isKw(code[i], 'for') || isKw(code[i], 'while')) {
        const depth = ctx.depthAt[i];
        let doIdx = -1;
        for (let k = i + 1; k < to; k++) {
          if (isKw(code[k], 'do') && ctx.depthAt[k] === depth + 1 && ctx.parenAt[k] === 0) {
            doIdx = k;
            break;
          }
        }
        if (doIdx < 0) continue;
        let endIdx = -1;
        for (let k = doIdx + 1; k <= to; k++) {
          if (isKw(code[k], 'end') && ctx.depthAt[k] === depth + 1 && ctx.parenAt[k] === 0) {
            endIdx = k;
            break;
          }
        }
        if (endIdx < 0) continue;
        loops.push({ start: doIdx, end: endIdx });
      } else if (isKw(code[i], 'repeat')) {
        const depth = ctx.depthAt[i];
        let endIdx = -1;
        for (let k = i + 1; k <= to; k++) {
          if (isKw(code[k], 'until') && ctx.depthAt[k] === depth + 1 && ctx.parenAt[k] === 0) {
            endIdx = k;
            break;
          }
        }
        if (endIdx < 0) continue;
        loops.push({ start: i, end: endIdx });
      }
    }
    return loops;
  }

  function analyze(ctx, decl) {
    const code = ctx.code;
    const text = ctx.text || '';
    const findings = [];
    const add = (id, category, severity, start, end, message) => {
      findings.push({
        id,
        category,
        severity,
        start,
        end: Math.max(start, end),
        line: lineAt(text, start),
        message,
      });
    };

    const anchor = tokenIndexAt(code, decl.declStart);
    if (anchor < 0) return findings;
    let funcIdx = -1;
    for (let i = anchor; i < code.length && code[i].start <= decl.nameStart; i++) {
      if (isKw(code[i], 'function')) {
        funcIdx = i;
        break;
      }
    }
    if (funcIdx < 0) return findings;
    let open = -1;
    for (let i = funcIdx + 1; i < code.length; i++) {
      if (isSym(code[i], '(')) {
        open = i;
        break;
      }
    }
    if (open < 0) return findings;
    const close = ctx.match.get(open);
    if (close === undefined) return findings;
    const bodyStart = close + 1;
    const endIdx = findFunctionEnd(ctx, funcIdx);
    if (endIdx < 0) return findings;

    const lines = text.slice(decl.declStart, decl.declEnd).split('\n').length;
    if (lines > LIMITS.funcLines) {
      add('func-too-long', 'style', 'info', decl.nameStart, decl.nameEnd,
        'Function is ' + lines + ' lines long, exceeding the recommended limit of ' +
        LIMITS.funcLines + ' lines; consider splitting it');
    }
    const paramCount = decl.params ? decl.params.length : 0;
    if (paramCount > LIMITS.params) {
      add('too-many-params', 'style', 'info', decl.nameStart, decl.nameEnd,
        'Function has ' + paramCount + ' parameters, exceeding the recommended limit of ' +
        LIMITS.params + '; consider passing a config table instead');
    }

    // 大括号层级：用于区分表构造器里的键与普通语句
    const braceAt = new Array(code.length).fill(0);
    let brace = 0;
    for (let i = bodyStart; i <= endIdx; i++) {
      if (isSym(code[i], '{')) brace++;
      braceAt[i] = brace;
      if (isSym(code[i], '}')) brace = Math.max(0, brace - 1);
    }

    const loops = collectLoops(ctx, bodyStart, endIdx);
    const loopAt = new Array(code.length).fill(-1);
    loops.forEach((loop, id) => {
      for (let i = loop.start; i <= loop.end; i++) loopAt[i] = id;
    });

    // 局部符号：参数、local 声明、for 循环变量
    const locals = new Map();
    const declToks = new Set();
    const declare = (name, start, end, tokIdx, kind) => {
      if (!name) return;
      if (!locals.has(name)) locals.set(name, []);
      locals.get(name).push({ name, start, end, kind });
      if (tokIdx >= 0) declToks.add(tokIdx);
    };
    (decl.params || []).forEach((p) => {
      if (p && p.name) declare(p.name, p.start, p.start + p.name.length, -1, 'param');
    });
    for (let i = bodyStart; i <= endIdx; i++) {
      if (isKw(code[i], 'local')) {
        let j = i + 1;
        if (isKw(code[j], 'function')) {
          j++;
          if (code[j] && code[j].type === 'name') declare(code[j].value, code[j].start, code[j].end, j, 'local');
          continue;
        }
        while (j <= endIdx && code[j] && code[j].type === 'name') {
          declare(code[j].value, code[j].start, code[j].end, j, 'local');
          j++;
          if (isSym(code[j], ',')) {
            j++;
            continue;
          }
          break;
        }
      } else if (isKw(code[i], 'for')) {
        let j = i + 1;
        while (j <= endIdx && code[j] && (code[j].type === 'name' || isSym(code[j], ','))) {
          if (code[j].type === 'name') declare(code[j].value, code[j].start, code[j].end, j, 'local');
          j++;
        }
      }
    }

    // 引用计数：排除字段名（a.x / a:x）、表键（{ x = 1 }）与声明本身
    const counts = new Map();
    for (let i = bodyStart; i <= endIdx; i++) {
      const t = code[i];
      if (t.type !== 'name' || declToks.has(i)) continue;
      const prev = code[i - 1];
      if (prev && prev.type === 'symbol' && (prev.value === '.' || prev.value === ':')) continue;
      if (braceAt[i] > 0 && isSym(code[i + 1], '=')) continue;
      counts.set(t.value, (counts.get(t.value) || 0) + 1);
    }
    locals.forEach((entries) => {
      entries.forEach((entry) => {
        if (entry.name.charAt(0) === '_') return;
        if ((counts.get(entry.name) || 0) > 0) return;
        const label = entry.kind === 'param' ? 'Parameter' : 'Local variable';
        add('unused-symbol', 'style', 'info', entry.start, entry.end,
          label + ' "' + entry.name + '" is never used');
      });
    });

    // 循环内：字符串拼接与全局库查找，各循环只报一次
    const concatLoops = new Set();
    const lookupLoops = new Set();
    const globalLibs = new Set(GLOBAL_LIBS);
    for (let i = bodyStart; i <= endIdx; i++) {
      const loopId = loopAt[i];
      if (loopId < 0) continue;
      const t = code[i];
      if (isSym(t, '..') && !concatLoops.has(loopId)) {
        concatLoops.add(loopId);
        add('loop-concat', 'performance', 'info', t.start, t.end,
          'String concatenation (..) inside a loop may create temporary strings on each iteration');
      }
      if (t.type === 'name' && globalLibs.has(t.value) && isSym(code[i + 1], '.') &&
          code[i + 2] && code[i + 2].type === 'name' && !lookupLoops.has(loopId) &&
          !locals.has(t.value)) {
        lookupLoops.add(loopId);
        add('loop-global-lookup', 'performance', 'info', t.start, code[i + 2].end,
          'Global library ' + t.value + '.' + code[i + 2].value +
          ' is looked up on every loop iteration; consider caching it in a local outside the loop');
      }
    }

    // 隐式全局赋值：语句位置、简单名字目标、未声明为 local
    const ownName = decl.name.indexOf('.') < 0 && decl.name.indexOf(':') < 0 ? decl.name : '';
    const isStmtStart = (i) => {
      if (i === bodyStart) return true;
      const prev = code[i - 1];
      if (!prev) return false;
      if (isSym(prev, ';')) return true;
      if (prev.type === 'keyword' && STMT_PREV_KEYWORDS.indexOf(prev.value) >= 0) return true;
      if (prev.end <= code[i].start && text.slice(prev.end, code[i].start).indexOf('\n') >= 0 && exprCanEnd(prev)) return true;
      return false;
    };
    for (let i = bodyStart; i < endIdx; i++) {
      const t = code[i];
      if (t.type !== 'name' || braceAt[i] > 0 || !isStmtStart(i)) continue;
      const targets = [];
      let j = i;
      let ok = true;
      while (true) {
        const target = code[j];
        if (!target || target.type !== 'name') {
          ok = false;
          break;
        }
        targets.push(target);
        const next = code[j + 1];
        if (isSym(next, '=')) break;
        if (isSym(next, ',')) {
          j += 2;
          continue;
        }
        ok = false;
        break;
      }
      if (!ok) continue;
      let hit = null;
      for (const target of targets) {
        if (locals.has(target.value)) continue;
        if (ownName && target.value === ownName) continue;
        hit = target;
        break;
      }
      if (!hit) continue;
      add('global-assign', 'style', 'warn', hit.start, hit.end,
        'Assigning to "' + hit.value + '" inside the function without declaring it local ' +
        'writes to the global environment (missing local)');
    }

    findings.sort((a, b) => a.start - b.start || a.end - b.end);
    return findings;
  }

  function analyzeFunction(ctx, decl) {
    if (!ctx || !ctx.code || !ctx.depthAt || !ctx.match) return [];
    if (!decl || decl.kind !== 'func') return [];
    if (cache) {
      let map = cache.get(ctx);
      if (!map) {
        map = new Map();
        cache.set(ctx, map);
      }
      if (map.has(decl)) return map.get(decl);
      const result = analyze(ctx, decl);
      map.set(decl, result);
      return result;
    }
    return analyze(ctx, decl);
  }

  return { analyzeFunction, LIMITS, RULES };
});
