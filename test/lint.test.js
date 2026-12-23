'use strict';

const assert = require('assert');
const P = require('../media/parser.js');
const L = require('../media/lint.js');

function declOf(text, name) {
  const ctx = P.parseLua(text);
  const decl = ctx.decls.find((d) => d.name === name);
  assert.ok(decl, '找不到声明 ' + name);
  assert.strictEqual(decl.kind, 'func');
  return { ctx, decl };
}

function ids(findings) {
  return findings.map((f) => f.id);
}

// 1. 干净函数：无任何建议
{
  const text = [
    'function Clean(p)',
    '    local tmp = p + 1',
    '    return tmp',
    'end',
  ].join('\n');
  const { ctx, decl } = declOf(text, 'Clean');
  assert.deepStrictEqual(L.analyzeFunction(ctx, decl), []);
  console.log('PASS 干净函数无建议');
}

// 2. 六条规则中的五条：参数过多、循环内拼接 / 全局查找、隐式全局赋值、未使用符号
{
  const text = [
    'function Bad(a, b, c, d, e)',
    '    local unused = 1',
    '    for i = 1, 10 do',
    '        total = total .. "x"',
    '        local n = math.floor(i)',
    '    end',
    'end',
  ].join('\n');
  const { ctx, decl } = declOf(text, 'Bad');
  const found = L.analyzeFunction(ctx, decl);
  const foundIds = ids(found);
  assert.ok(foundIds.indexOf('too-many-params') >= 0, '应检测参数过多');
  assert.ok(foundIds.indexOf('loop-concat') >= 0, '应检测循环内字符串拼接');
  assert.ok(foundIds.indexOf('loop-global-lookup') >= 0, '应检测循环内全局库查找');
  assert.ok(foundIds.indexOf('global-assign') >= 0, '应检测隐式全局赋值');
  assert.ok(foundIds.indexOf('unused-symbol') >= 0, '应检测未使用参数 / 局部变量');

  const globalAssign = found.find((f) => f.id === 'global-assign');
  assert.ok(text.slice(globalAssign.start, globalAssign.end) === 'total', '隐式全局赋值定位到变量名');
  assert.ok(globalAssign.line === 4, '隐式全局赋值行号正确');
  assert.ok(globalAssign.severity === 'warn', '隐式全局赋值级别为警告');

  const unusedParams = found.filter((f) => f.id === 'unused-symbol' &&
    text.slice(f.start, f.end) === 'a');
  assert.strictEqual(unusedParams.length, 1, '未使用参数 a 只报一次');

  const lookup = found.find((f) => f.id === 'loop-global-lookup');
  assert.ok(lookup.category === 'performance', '全局查找归类为性能提示');
  assert.strictEqual(text.slice(lookup.start, lookup.end), 'math.floor', '全局查找定位到 math.floor');

  const concat = found.find((f) => f.id === 'loop-concat');
  assert.ok(concat.category === 'performance', '字符串拼接归类为性能提示');

  for (const f of found) {
    assert.ok(f.start >= 0 && f.end > f.start, '区间有效: ' + f.id);
    assert.ok(f.line >= 1, '行号有效: ' + f.id);
    assert.ok(typeof f.message === 'string' && f.message.length > 0, '消息非空: ' + f.id);
  }
  console.log('PASS 五项规则命中与定位');
}

// 3. 函数过长
{
  const lines = ['function Long()', '    local v = 1'];
  for (let i = 0; i < 62; i++) lines.push('    -- pad ' + i);
  lines.push('    return v', 'end');
  const text = lines.join('\n');
  const { ctx, decl } = declOf(text, 'Long');
  const found = L.analyzeFunction(ctx, decl);
  const long = found.find((f) => f.id === 'func-too-long');
  assert.ok(long, '应检测函数过长');
  assert.ok(long.message.indexOf(String(L.LIMITS.funcLines)) >= 0, '提示包含上限值');
  console.log('PASS 函数过长命中');
}

// 4. 表构造器里的键不算全局赋值；字段访问不算局部引用
{
  const text = [
    'function TableCase()',
    '    local t = { alpha = 1 }',
    '    t.beta = 2',
    '    return t',
    'end',
  ].join('\n');
  const { ctx, decl } = declOf(text, 'TableCase');
  assert.deepStrictEqual(L.analyzeFunction(ctx, decl), []);
  console.log('PASS 表键与字段访问不误报');
}

// 5. 非函数声明、无效上下文
{
  const text = 'local Config = { a = 1 }';
  const ctx = P.parseLua(text);
  const decl = ctx.decls[0];
  assert.deepStrictEqual(L.analyzeFunction(ctx, decl), []);
  assert.deepStrictEqual(L.analyzeFunction(null, null), []);
  console.log('PASS 非函数声明返回空结果');
}

console.log('全部 lint 测试通过');
