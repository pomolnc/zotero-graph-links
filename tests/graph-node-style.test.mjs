/**
 * 图谱窗口节点样式与拖拽固定回归（content/graph.js）。
 *
 * graph.js 顶层只定义 UI 控制器对象、不碰 DOM，所以可以直接在 vm 里加载，
 * 用最小的 state 桩调用它的纯方法（nodeRadius / nodeOpacity / moveNode / releaseNodePin）。
 * 几何/物理引擎仍用真实 modules/force-layout.js + d3-force，不复制实现。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadGraphUiModules } from './helpers/graph-modules.mjs';

const bundleFile = fileURLToPath(new URL('../modules/d3-force.bundle.js', import.meta.url));
const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function load() {
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON, Float64Array,
    Infinity, NaN, isFinite, parseInt, parseFloat,
    performance: { now: () => Date.now() },
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(bundleFile, 'utf8'), context, { filename: bundleFile });
  vm.runInContext(fs.readFileSync(forceFile, 'utf8'), context, { filename: forceFile });
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  loadGraphUiModules(context);
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  return {
    UI: context.ZoteroGraphUI,
    Force: context.ZoteroGraphForce,
    ctx: context
  };
}

const cached = load();

const uiWith = (UI, state) => Object.assign(Object.create(UI), { state });

test('节点统一同一半径：库总览与文献图谱都不再按连线数/关联度区分大小', () => {
  const { UI, ctx } = cached;
  const radius = ctx.ZoteroGraphNodeRadius;
  assert.ok(Number.isFinite(radius) && radius > 0 && radius < 15, '节点应是较小圆点：' + radius);

  const overview = uiWith(UI, {
    scope: 'overview',
    simToSeed: new Map([['a', 0.9]])
  });
  assert.equal(overview.nodeRadius({ id: 'a', degree: 100, relation: 'reference' }), radius);
  assert.equal(overview.nodeRadius({ id: 'z', degree: 0, relation: 'reference' }), radius);

  const seed = uiWith(UI, {
    scope: 'seed',
    simToSeed: new Map([['a', 0.9]])
  });
  assert.equal(seed.nodeRadius({ id: 's', relation: 'seed' }), radius);
  assert.equal(seed.nodeRadius({ id: 'a', relation: 'reference' }), radius);
  assert.equal(seed.nodeRadius({ id: 'b', relation: 'reference' }), radius);
});

test('文献图谱节点透明度随与种子关联度升高而降低（越相关越不透明）', () => {
  const { UI, ctx } = cached;
  const opacityAt = sim => {
    const ui = uiWith(UI, { scope: 'seed', simToSeed: new Map([['n', sim]]) });
    return ui.nodeOpacity({ id: 'n', relation: 'reference' });
  };
  const floor = ctx.ZoteroGraphOpacityFloor;
  assert.equal(opacityAt(0), floor, '没有种子边时取最透明档');
  assert.equal(opacityAt(0.35), floor, '0.35 以下同为最透明档');
  assert.ok(Math.abs(opacityAt(0.85) - 1) < 1e-9, '0.85 达到完全不透明');
  assert.ok(Math.abs(opacityAt(1) - 1) < 1e-9, '更高关联度封顶不透明');
  for (const [low, high] of [[0.4, 0.5], [0.5, 0.6], [0.6, 0.75], [0.75, 0.85]]) {
    assert.ok(opacityAt(high) > opacityAt(low),
      `关联度 ${high} 应比 ${low} 更不透明`);
  }
  // 种子本身恒为 1；总览没有关联度口径，也恒为 1
  const seed = uiWith(UI, { scope: 'seed', simToSeed: new Map() });
  assert.equal(seed.nodeOpacity({ id: 's', relation: 'seed' }), 1);
  const overview = uiWith(UI, {
    scope: 'overview',
    simToSeed: new Map([['n', 0.4]])
  });
  assert.equal(overview.nodeOpacity({ id: 'n', relation: 'reference' }), 1);
});

test('放射状布局里拖节点仍保持有限坐标（布局 config 缺力导向几何参数也不出 NaN）', () => {
  const { UI } = cached;
  // 确定性布局的 config 只有 alphaMin/quietRounds，没有 marginX/marginY
  const layout = {
    mode: 'radial', deterministic: true, width: 1680, height: 1680,
    config: { alphaMin: 0.02, quietRounds: 3 },
    nodes: [{ id: 'a', title: 'Alpha', relation: 'reference', x: 400, y: 500, r: 10 }],
    _extents: []
  };
  const ui = uiWith(UI, { layout, layoutTick: null, drag: null, painter: null });
  const node = layout.nodes[0];
  ui.moveNode(node, 412.5, 377.25);
  assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y),
    `拖拽落点必须有限，实际 (${node.x}, ${node.y})`);
  assert.equal(node.x, 412.5);
  assert.equal(node.y, 377.25);
  assert.equal(node.fx, node.x);
  assert.equal(node.pinned, true);

  // 拖出模型框仍按 DEFAULTS 的 margin 与占位夹回框内
  ui.moveNode(node, 1e6, -1e6);
  assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  assert.ok(node.x < layout.width && node.x > 0 && node.y > 0 && node.y < layout.height,
    `夹取后应落在模型框内，实际 (${node.x}, ${node.y})`);
});

test('拖拽松手即解除固定，之后拖别的节点时前一个节点会重新受力活动', () => {
  const { UI, Force } = cached;
  const graph = {
    nodes: [
      { id: 'a', title: 'Alpha', relation: 'reference' },
      { id: 'b', title: 'Beta', relation: 'reference' },
      { id: 'c', title: 'Gamma', relation: 'reference' },
      { id: 'd', title: 'Delta', relation: 'reference' }
    ],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'a', target: 'c' },
      { source: 'b', target: 'd' }
    ]
  };
  const radii = new Map(graph.nodes.map(n => [n.id, 10]));
  const layout = Force.create({
    nodes: graph.nodes, edges: graph.edges, radii, width: 800, height: 600
  });
  const ui = uiWith(UI, {
    layout, layoutTick: null, drag: null, painter: null
  });
  const find = id => layout.nodes.find(n => n.id === id);
  const a = find('a');

  // 拖 a：拖拽期间临时固定跟随指针，松手后解除
  ui.moveNode(a, 300, 200);
  assert.equal(a.pinned, true, '拖拽过程中节点应临时钉在指针上');
  assert.equal(a.fx, a.x);
  ui.releaseNodePin(a);
  assert.equal(a.pinned, false, '松手后不能继续永久固定');
  assert.equal(a.fx, null);
  assert.equal(a.fy, null);

  // 再拖 b：b 临时固定；a 若还被钉死则这一步不会动
  const b = find('b');
  ui.moveNode(b, 430, 260);
  assert.equal(b.pinned, true);
  const beforeA = { x: a.x, y: a.y };
  const beforeB = { x: b.x, y: b.y };
  layout.dragging = true;
  Force.wakeDrag(layout);
  Force.tick(layout, 8);
  const movedA = Math.hypot(a.x - beforeA.x, a.y - beforeA.y);
  const movedB = Math.hypot(b.x - beforeB.x, b.y - beforeB.y);
  assert.ok(movedB < 1e-9, '正在拖的节点应保持钉在指针位置');
  assert.ok(movedA > 1e-4, '前一个已松手的节点应重新活动，实际位移 ' + movedA);

  // 拖 b 松手后它同样解除固定
  ui.releaseNodePin(b);
  assert.equal(b.pinned, false);
  assert.equal(b.fx, null);
});
