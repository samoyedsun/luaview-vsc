'use strict';

const assert = require('assert');
const P = require('../media/parser.js');

const SAMPLE = `-- 配置示例（中文注释）
local BASE = "/data"

local Config = {
    name = "测试配置",
    count = 10,
    enabled = true,
    nested = { a = 1, b = "x" },
    items = { "a", "b" },
    deep = { inner = { x = 1, y = false } },
    [ "str key" ] = "v",
    [ 9 ] = 99,
    ref = BASE .. "/path",
}

local Single = 42
local a, b = 1, 2

function Util.Helper(p)
    local tmp = p + 1
    return tmp
end
`;

const ctx = P.parseLua(SAMPLE);
const decls = ctx.decls;
const names = decls.map((d) => d.name);

// 1) 顶层声明收集
assert(names.includes('BASE'), 'BASE decl');
assert(names.includes('Config'), 'Config decl');
assert(names.includes('Single'), 'Single decl');
assert(names.includes('a') && names.includes('b'), 'multi local decls');
assert(names.includes('Util.Helper'), 'function decl');

const cfg = P.findDecl(ctx, 'Config');
assert(cfg && cfg.node && cfg.node.type === 'table', 'Config is table');
const childKeys = cfg.node.children.map((c) => c.key);
assert.deepStrictEqual(childKeys, ['name', 'count', 'enabled', 'nested', 'items', 'deep', 'str key', '9', 'ref']);

const bDecl = P.findDecl(ctx, 'b');
assert(bDecl && bDecl.node.type === 'number' && bDecl.node.raw === '2', 'multi-value assignment');
assert.strictEqual(P.findDecl(ctx, 'Single').node.raw, '42');

const fn = P.findDecl(ctx, 'Util.Helper');
assert(fn && fn.kind === 'func' && fn.node === null, 'function decl kind');

// 2) 字符串与引用分类
const nameNode = cfg.node.children[0];
assert.strictEqual(nameNode.type, 'string');
assert.strictEqual(nameNode.value, '测试配置');
assert.strictEqual(nameNode.raw, '"测试配置"');
const refNode = cfg.node.children.find((c) => c.key === 'ref');
assert.strictEqual(refNode.type, 'reference');
assert.strictEqual(refNode.raw, 'BASE .. "/path"');
const nested = cfg.node.children.find((c) => c.key === 'nested');
assert.strictEqual(P.resolveFieldPath(ctx, ['Config', 'nested', 'b']).node.raw, '"x"');
assert.strictEqual(P.resolveFieldPath(ctx, ['Config', 'deep', 'inner', 'x']).node.raw, '1');
assert.strictEqual(P.resolveFieldPath(ctx, ['Config', 'missing']), null);

// 3) 编辑后重解析
const edited = SAMPLE.replace('count = 10', 'count = 25');
const ctx3 = P.parseLua(edited);
assert.strictEqual(P.findDecl(ctx3, 'Config').node.children.find((c) => c.key === 'count').raw, '25');

// 4) 编码/解码
assert.strictEqual(P.encodeLuaString('a"b\n中文'), '"a\\"b\\n中文"');
assert.strictEqual(P.decodeLuaString('"a\\"b\\n中文"'), 'a"b\n中文');
assert.strictEqual(P.decodeLuaString("'it\\'s'"), "it's");

// 5) 网格列/行/折叠
const cols = P.collectGridColumns(cfg.node).map((c) => (c.isString ? 's:' : 'n:') + c.key);
// 列 = 所有标量字段键（表字段自身作为行展示，不占列）
assert.deepStrictEqual(cols, [
  's:a', 's:b', 's:count', 's:enabled', 's:name', 's:ref', 's:str key',
  's:x', 's:y', 'n:1', 'n:2', 'n:9',
]);

const rows = P.collectGridRows(cfg.node, new Set());
assert.deepStrictEqual(rows.map((x) => x.path.join('.')), ['', 'nested', 'items', 'deep', 'deep.inner']);
assert.deepStrictEqual(rows.map((x) => x.number), [1, 2, 3, 4, 5]);
assert.deepStrictEqual(rows.map((x) => x.depth), [0, 1, 1, 1, 2]);

const collapsed = new Set([P.pathKey(['deep'])]);
const rows2 = P.collectGridRows(cfg.node, collapsed);
assert.deepStrictEqual(rows2.map((x) => x.path.join('.')), ['', 'nested', 'items', 'deep']);

// 6) 网格结构编辑辅助函数
assert.deepStrictEqual(P.addChildKey(cfg.node), { key: '10', keyIsString: false });
const itemsNode = cfg.node.children.find((c) => c.key === 'items');
assert.deepStrictEqual(P.addChildKey(itemsNode), { key: '3', keyIsString: false });
assert.strictEqual(P.renderKeyText('name', true), 'name');
assert.strictEqual(P.renderKeyText('str key', true), '"str key"');
assert.strictEqual(P.renderKeyText('9', false), '[9]');
assert.strictEqual(P.isLuaIdentifier('name'), true);
assert.strictEqual(P.isLuaIdentifier('str key'), false);
assert.strictEqual(P.isLuaNumber('9'), true);
assert.strictEqual(P.isLuaNumber('name'), false);
const cloned = P.cloneNode(itemsNode);
assert.strictEqual(cloned.type, 'table');
assert.strictEqual(cloned.children.length, itemsNode.children.length);
assert.notStrictEqual(cloned, itemsNode);
assert.strictEqual(P.serializeNode({ type: 'table', key: 'x', keyIsString: true, children: [] }), '{}');
const scalarKeyNodes = P.collectScalarKeyNodes(cfg.node);
assert.deepStrictEqual(scalarKeyNodes.map((n) => n.key).sort(),
  ['9', 'a', 'b', 'count', 'enabled', 'name', 'ref', 'str key', 'x', 'y']);

// 7) 轻量 CST：表项跨度 / 分隔符 / 排版风格 / 最小插入删除
assert.strictEqual(cfg.node.multiline, true);
assert.strictEqual(cfg.node.indent, '    ');
assert.strictEqual(nested.multiline, false);
const cfgChildren = cfg.node.children;
for (const c of cfgChildren) {
  assert.strictEqual(typeof c.entryStart, 'number', 'entryStart ' + c.key);
  assert.strictEqual(typeof c.entryEnd, 'number', 'entryEnd ' + c.key);
  assert(c.entryStart < c.entryEnd, 'entry range ' + c.key);
}
// 每项都记录了紧随其后的分隔符位置（示例表采用尾随逗号排版）
assert.deepStrictEqual(
  cfgChildren.map((c) => (c.sepStart !== undefined ? SAMPLE.slice(c.sepStart, c.sepEnd) : null)),
  [',', ',', ',', ',', ',', ',', ',', ',', ',']
);
// 方括号键的整项跨度必须包含方括号
const strKeyNode = cfgChildren.find((c) => c.key === 'str key');
assert.strictEqual(SAMPLE.slice(strKeyNode.entryStart, strKeyNode.entryEnd), '[ "str key" ] = "v"');
// 最小删除模拟：删掉 name 项所在行，其余原文（含注释与排版）保持不变
const cfgNameNode = cfgChildren[0];
const nameLineStart = SAMPLE.lastIndexOf('\n', cfgNameNode.entryStart - 1) + 1;
const deleted = SAMPLE.slice(0, nameLineStart) + SAMPLE.slice(cfgNameNode.sepEnd + 1);
assert(deleted.startsWith('-- 配置示例（中文注释）\nlocal BASE = "/data"\n\nlocal Config = {\n'));
assert(deleted.includes('    count = 10,\n'));
assert(!deleted.includes('name = "测试配置"'));
// 新增/粘贴表项序列化：非标识符字符串键与数字键必须带方括号
assert.strictEqual(P.serializeEntry({ key: 'str key', keyIsString: true, keyStart: 0, type: 'string', value: 'x' }), '["str key"] = "x"');
assert.strictEqual(P.serializeEntry({ key: '9', keyIsString: false, keyStart: 0, type: 'number', raw: '99', value: '99' }), '[9] = 99');
assert.strictEqual(P.serializeEntry({ key: '1', keyIsString: false, type: 'string', value: 'a' }), '"a"');
// 粘贴重名键时自动生成不冲突的键
assert.deepStrictEqual(P.uniqueKey(cfg.node, 'name', true), { key: 'name2', keyIsString: true });
assert.deepStrictEqual(P.uniqueKey(cfg.node, 'fresh', true), { key: 'fresh', keyIsString: true });
assert.deepStrictEqual(P.uniqueKey(cfg.node, '9', false), { key: '10', keyIsString: false });
// 多行嵌套表按父级缩进对齐
assert.strictEqual(
  P.serializeEntry({ key: 'sub', keyIsString: true, keyStart: 0, type: 'table', children: [
    { key: 'a', keyIsString: true, keyStart: 0, type: 'number', raw: '1', value: '1' },
  ] }, '    '),
  'sub = {\n        a = 1\n    }'
);

console.log('parser tests passed: ' + [
  'decls=' + decls.length,
  'cols=' + cols.length,
  'rows=' + rows.length,
].join(', '));
