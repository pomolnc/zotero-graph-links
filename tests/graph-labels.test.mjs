/**
 * 节点标签纯规则模块（modules/graph-labels.js）：从 content/graph.js 抽出的无状态展示规则。
 *
 * 覆盖：标题截断（词边界/中文硬截/尾部标点）、节点标签（种子后缀）、
 * 缩放档位标签预算、按 labelRank 取预算内节点（选中/悬停始终在内、孤立点不占名额），
 * 以及 ZoteroGraphUI 同名方法的薄委托。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const labelsFile = fileURLToPath(new URL('../modules/graph-labels.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function load() {
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(labelsFile, 'utf8'), context, { filename: labelsFile });
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  return { Labels: context.ZoteroGraphLabels, UI: context.ZoteroGraphUI };
}

const cached = load();

test('shortLabel：词边界截断、中文硬截、尾部标点清理与空标题兜底', () => {
  const { Labels } = cached;
  assert.equal(Labels.shortLabel('Short title', 28), 'Short title');
  // 只有空值才退回 untitled；纯空白按原逻辑 trim 成空串
  assert.equal(Labels.shortLabel('', 28), 'untitled');
  assert.equal(Labels.shortLabel(null, 28), 'untitled');
  assert.equal(Labels.shortLabel('   ', 28), '');

  // 英文按词边界截：第 27 个字符落在 "cita" 中间，回退到 "of" 后的空格
  assert.equal(
    Labels.shortLabel('Graph visualization of citation networks and more', 28),
    'Graph visualization of…'
  );
  // 中文没有空格：硬截到 max - 1 个字符再加省略号
  const cn = '这是一篇关于文献共引网络与文献耦合分析方法的非常超长的中文标题研究';
  const cut = Labels.shortLabel(cn, 28);
  assert.equal(cut, cn.slice(0, 27) + '…');
  assert.equal(Array.from(cut).length, 28);

  // 尾部标点先清掉再接省略号
  assert.equal(Labels.shortLabel('a'.repeat(26) + ', bbbb', 28), 'a'.repeat(26) + '…');
  // 自定义 max 生效
  assert.equal(Labels.shortLabel('abcdefghij', 5), 'abcd…');
});

test('nodeLabel：种子加 [种子] 后缀，其余只截断标题', () => {
  const { Labels } = cached;
  assert.equal(Labels.nodeLabel({ title: 'A Paper', relation: 'seed' }), 'A Paper [种子]');
  assert.equal(Labels.nodeLabel({ title: 'A Paper', relation: 'reference' }), 'A Paper');
  assert.equal(Labels.nodeLabel({ title: 'A Paper' }), 'A Paper');
});

test('labelBudget：总览与种子视图各自的三档阈值，未知缩放按 1 处理', () => {
  const { Labels } = cached;
  // 种子视图：>=0.9→30，>=0.6→14，>=0.35→8，否则 4
  assert.equal(Labels.labelBudget(1, false), 30);
  assert.equal(Labels.labelBudget(0.9, false), 30);
  assert.equal(Labels.labelBudget(0.89, false), 14);
  assert.equal(Labels.labelBudget(0.6, false), 14);
  assert.equal(Labels.labelBudget(0.59, false), 8);
  assert.equal(Labels.labelBudget(0.35, false), 8);
  assert.equal(Labels.labelBudget(0.34, false), 4);
  assert.equal(Labels.labelBudget(0.1, false), 4);
  // 0 按原逻辑是 falsy，当作缩放 1 落最高档
  assert.equal(Labels.labelBudget(0, false), 30);
  // 总览：>=0.9→40，>=0.6→16，>=0.35→8
  assert.equal(Labels.labelBudget(1, true), 40);
  assert.equal(Labels.labelBudget(0.89, true), 16);
  assert.equal(Labels.labelBudget(0.59, true), 8);
  assert.equal(Labels.labelBudget(0.34, true), 4);
  // 非法缩放值当作 1：落到最高档
  assert.equal(Labels.labelBudget(NaN, false), 30);
  assert.equal(Labels.labelBudget(undefined, true), 40);
});

test('pickLabeledNodes：按 labelRank 取预算内节点，alwaysIds 始终保留且不修改入参顺序', () => {
  const { Labels } = cached;
  const nodes = [
    { id: 'a', labelRank: 3 },
    { id: 'b', labelRank: 1 },
    { id: 'c', labelRank: 2 },
    { id: 'iso', labelRank: Infinity },
    { id: 'nolabel' }
  ];
  const before = nodes.map(n => n.id).join(',');
  const keep = Labels.pickLabeledNodes(nodes, { budget: 2 });
  assert.deepEqual(Array.from(keep).sort(), ['b', 'c']);
  assert.equal(nodes.map(n => n.id).join(','), before, '不能就地重排节点数组');

  // alwaysIds 计入预算总额，且即使预算为 0 也保留
  const withAlways = Labels.pickLabeledNodes(nodes, { budget: 2, alwaysIds: ['a'] });
  assert.deepEqual(Array.from(withAlways).sort(), ['a', 'b']);
  const zero = Labels.pickLabeledNodes(nodes, { budget: 0, alwaysIds: ['a'] });
  assert.deepEqual(Array.from(zero), ['a']);

  // 非有限 labelRank（孤立点）不占名额
  const onlyRanks = Labels.pickLabeledNodes(nodes, { budget: 10 });
  assert.equal(onlyRanks.has('iso'), false);
  assert.equal(onlyRanks.has('nolabel'), false);
  assert.equal(onlyRanks.size, 3);
});

test('ZoteroGraphUI 同名方法委托给 ZoteroGraphLabels', () => {
  const { Labels, UI } = cached;
  const ui = Object.assign(Object.create(UI), { state: {} });
  assert.equal(ui.shortLabel('Graph visualization of citation networks and more', 28),
    Labels.shortLabel('Graph visualization of citation networks and more', 28));
  assert.equal(ui.nodeLabel({ title: 'X', relation: 'seed' }),
    Labels.nodeLabel({ title: 'X', relation: 'seed' }));
  assert.equal(ui.labelBudget(0.7, true), Labels.labelBudget(0.7, true));
  const nodes = [{ id: 'a', labelRank: 2 }, { id: 'b', labelRank: 1 }];
  assert.deepEqual(
    Array.from(ui.pickLabeledNodes(nodes, { budget: 1 })).sort(),
    Array.from(Labels.pickLabeledNodes(nodes, { budget: 1 })).sort()
  );
});
