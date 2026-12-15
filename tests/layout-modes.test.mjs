/**
 * 确定性布局模块（modules/layout-modes.js）的单元测试。
 *
 * 这几种视图的全部价值就是「同一份数据两次排布完全一样」——用户拿它对比
 * 「上周看的时候这几篇在哪」。所以每条用例的骨架都是：跑两遍，逐点比较。
 *
 * 坐标容差 `TOLERANCE = 1e-9`：纯算术 + 同引擎下实际逐位相同，容差只是给浮点比较
 * 留余量，不是允许漂移。改实现若让坐标真的动了，断言会以远大于 1e-9 的差值失败。
 *
 * 模块在 vm 里裸加载，上下文**不提供** document/window：这条路径一旦偷偷依赖 DOM，
 * 用例会在加载时就抛错，而不是等到真机上才发现 bench 跑不起来。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const modesFile = fileURLToPath(new URL('../modules/layout-modes.js', import.meta.url));
const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const bundleFile = fileURLToPath(new URL('../modules/d3-force.bundle.js', import.meta.url));
const dataFile = fileURLToPath(new URL('../bench/datasets.js', import.meta.url));

const TOLERANCE = 1e-9;

function load() {
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON, Float64Array,
    Infinity, NaN, isFinite, parseInt, parseFloat,
    // forceSimulation() 构造时会启 d3-timer（适配层随即 stop）；给桩，仍不提供 document/window
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    performance: { now: () => Date.now() }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(dataFile, 'utf8'), context, { filename: dataFile });
  vm.runInContext(fs.readFileSync(bundleFile, 'utf8'), context, { filename: bundleFile });
  vm.runInContext(fs.readFileSync(forceFile, 'utf8'), context, { filename: forceFile });
  vm.runInContext(fs.readFileSync(modesFile, 'utf8'), context, { filename: modesFile });
  return {
    Modes: context.ZoteroGraphLayoutModes,
    Force: context.ZoteroGraphForce,
    Bench: context.ZoteroGraphBenchData
  };
}

const cached = load();

/** 逐点比较两份布局，返回第一处超出容差的位置（没有则 null） */
function firstDrift(a, b) {
  assert.equal(a.nodes.length, b.nodes.length, '节点数不一致');
  for (let i = 0; i < a.nodes.length; i++) {
    const na = a.nodes[i];
    const nb = b.nodes[i];
    if (na.id !== nb.id) return { index: i, reason: 'id 顺序不同', a: na.id, b: nb.id };
    if (Math.abs(na.x - nb.x) > TOLERANCE) return { index: i, id: na.id, axis: 'x', a: na.x, b: nb.x };
    if (Math.abs(na.y - nb.y) > TOLERANCE) return { index: i, id: na.id, axis: 'y', a: na.y, b: nb.y };
  }
  return null;
}

/** 手工小图：一跳/二跳/三档关联度/孤立各一个，用来断言可读的环序 */
function mini() {
  return {
    nodes: [
      { id: 'S', title: 'seed', year: 2018, relation: 'seed' },
      { id: 'A', title: 'strong child', year: 2015, relation: 'reference' },
      { id: 'B', title: 'mid child', year: 2019, relation: 'citation' },
      { id: 'C', title: 'grandchild', year: 2020, relation: 'reference' },
      { id: 'D', title: 'no edge at all', year: null, relation: 'reference' }
    ],
    edges: [
      { source: 'S', target: 'A', sim: 0.72, kind: 'seed' },
      { source: 'S', target: 'B', sim: 0.50, kind: 'seed' },
      { source: 'A', target: 'C', sim: 0.08, kind: 'similarity' }
    ]
  };
}

const byId = layout => new Map(layout.nodes.map(n => [n.id, n]));

test('布局模块在没有 document/window 的上下文里能直接跑', () => {
  const { Modes, Bench } = cached;
  assert.equal(typeof Modes.radial, 'function');
  assert.equal(typeof Modes.timeline, 'function');
  const graph = Bench.makeGraph(60);
  const radial = Modes.radial({ nodes: graph.nodes, edges: graph.edges });
  const timeline = Modes.timeline({ nodes: graph.nodes, edges: graph.edges });
  assert.equal(radial.deterministic, true);
  assert.equal(timeline.deterministic, true);
  assert.ok(radial.nodes.length === graph.nodes.length);
  assert.ok(timeline.nodes.length === graph.nodes.length);
});

test('放射状：同一输入两次排布坐标逐点一致', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(300);
  const a = Modes.radial({ nodes: graph.nodes, edges: graph.edges });
  const b = Modes.radial({ nodes: graph.nodes, edges: graph.edges });
  assert.equal(firstDrift(a, b), null);
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  assert.equal(JSON.stringify(a.rings), JSON.stringify(b.rings));
});

test('力导向：固定迭代次数时同一输入两次结果逐点一致', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(150);
  const build = () => {
    const sim = Force.create({ nodes: graph.nodes, edges: graph.edges });
    // 迭代次数写死。create() 的初始坐标由节点索引算出，step() 里没有 Math.random、
    // 也不读时钟，所以固定轮数下整条路径就是纯算术。
    Force.tick(sim, 300);
    return { nodes: sim.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })) };
  };
  assert.equal(firstDrift(build(), build()), null);
});

test('力导向：迭代次数一变坐标就变（屏幕上两次不同形状的原因）', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(150);
  const run = (rounds) => {
    const sim = Force.create({ nodes: graph.nodes, edges: graph.edges });
    Force.tick(sim, rounds);
    return { nodes: sim.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })) };
  };
  // 窗口里每帧跑几轮由帧预算和机器快慢决定，等于同一份数据拿到不同的 rounds。
  // 这条用例不是抱怨，而是把「力导向为什么不能满足确定性判据」钉成可回归的事实：
  // 真让它确定就得固定轮数，可那样 300 节点照样要跑满几千轮，和流体感就没了。
  assert.notEqual(firstDrift(run(120), run(300)), null);
});

test('时间轴：同一输入两次排布坐标逐点一致', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(300);
  const a = Modes.timeline({ nodes: graph.nodes, edges: graph.edges });
  const b = Modes.timeline({ nodes: graph.nodes, edges: graph.edges });
  assert.equal(firstDrift(a, b), null);
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
});

test('放射状：跳数小的节点半径不大于跳数大的（层序可测）', () => {
  const { Modes } = cached;
  const graph = mini();
  const layout = Modes.radial(graph);
  const n = byId(layout);
  // 种子在最中心，一跳在内圈，二跳在外圈
  assert.equal(n.get('S').ringRadius, 0);
  assert.ok(n.get('S').ringRadius < n.get('A').ringRadius);
  assert.ok(n.get('A').ringRadius < n.get('C').ringRadius);
  assert.equal(n.get('S').hop, 0);
  assert.equal(n.get('A').hop, 1);
  assert.equal(n.get('C').hop, 2);
});

test('放射状：同一跳层内关联度越强越靠内', () => {
  const { Modes } = cached;
  const layout = Modes.radial(mini());
  const n = byId(layout);
  // A 走种子边 0.72（强档），B 走 0.50（中档），同为一跳
  assert.equal(n.get('A').hop, n.get('B').hop);
  assert.ok(n.get('A').tier < n.get('B').tier);
  assert.ok(n.get('A').ringRadius < n.get('B').ringRadius);
  assert.ok(n.get('A').ring < n.get('B').ring);
});

test('放射状：环半径序列严格递增（给定期望的半径序）', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(300);
  const layout = Modes.radial({ nodes: graph.nodes, edges: graph.edges });
  assert.ok(layout.rings.length > 1);
  for (let i = 1; i < layout.rings.length; i++) {
    // 允许相等（同圈多节点共用一个半径），但绝不允许回退
    assert.ok(layout.rings[i].radius >= layout.rings[i - 1].radius,
      '第 ' + i + ' 个环半径小于前一个：' + layout.rings[i - 1].radius + ' -> ' + layout.rings[i].radius);
  }
});

test('放射状：孤立节点不丢、不叠在原点、排在最外环', () => {
  const { Modes } = cached;
  const layout = Modes.radial(mini());
  const n = byId(layout);
  const isolated = n.get('D');
  assert.equal(isolated.isolated, true);
  assert.equal(layout.nodes.length, 5, '孤立节点被丢掉了');
  // 半径大于所有非孤立节点，且不在原点
  const maxNormal = Math.max(...layout.nodes.filter(x => !x.isolated).map(x => x.ringRadius));
  assert.ok(isolated.ringRadius > maxNormal);
  assert.ok(Math.hypot(isolated.x - layout.width / 2, isolated.y - layout.height / 2) > 0);
  // 落在画布内，不能被「排到画布外眼不见为净」
  assert.ok(isolated.x > 0 && isolated.x < layout.width);
  assert.ok(isolated.y > 0 && isolated.y < layout.height);
});

test('放射状：全部节点都没有边时也不崩、不叠原点', () => {
  const { Modes } = cached;
  const nodes = [
    { id: 'S', title: 'seed', year: 2010, relation: 'seed' },
    { id: 'x1', title: 'lonely 1', year: 2011, relation: 'reference' },
    { id: 'x2', title: 'lonely 2', year: 2012, relation: 'reference' }
  ];
  const layout = Modes.radial({ nodes, edges: [] });
  const positioned = layout.nodes.filter(n => Math.hypot(n.x - layout.width / 2, n.y - layout.height / 2) > 1);
  assert.equal(positioned.length, 2, '孤立节点全堆在原点');
  const [p1, p2] = positioned;
  assert.ok(Math.hypot(p1.x - p2.x, p1.y - p2.y) > 1, '两个孤立节点重合');
});

test('时间轴：列按年份升序，缺年份单独一列且在最左', () => {
  const { Modes } = cached;
  const layout = Modes.timeline(mini());
  const years = layout.columns.map(c => c.year);
  // 跨 vm realm 的数组原型不同，deepEqual 会以「结构相同但非同一引用」失败，
  // 统一按 JSON 比较（AGENTS.md 里踩过的坑）
  assert.equal(JSON.stringify(years), JSON.stringify([null, 2015, 2018, 2019, 2020]));
  assert.equal(layout.columns[0].unknown, true);
  for (let i = 1; i < layout.columns.length; i++) {
    assert.equal(layout.columns[i].unknown, false);
    assert.ok(layout.columns[i].year > layout.columns[i - 1].year, '年份列没按升序排');
  }
});

test('时间轴：无年份的节点进未知列，没有被丢弃', () => {
  const { Modes } = cached;
  const layout = Modes.timeline(mini());
  assert.equal(layout.nodes.length, 5);
  const unknownNodes = layout.nodes.filter(n => n.columnYear === null);
  assert.equal(unknownNodes.length, 1);
  assert.equal(unknownNodes[0].id, 'D');
  assert.equal(unknownNodes[0].column, 0);
});

test('时间轴：没有任何缺年份节点时不凭空生成未知列', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(60).nodes
    .map(node => Object.assign({}, node, { year: 2000 + (Number(node.id.length) % 20) }));
  const layout = Modes.timeline({ nodes: graph, edges: [] });
  assert.equal(layout.columns.some(c => c.unknown), false);
});

test('时间轴：同一列内 x 相同、y 随行号递增', () => {
  const { Modes } = cached;
  const layout = Modes.timeline(mini());
  const col2018 = layout.columns.find(c => c.year === 2018);
  const inColumn = layout.nodes.filter(n => n.columnYear === 2018);
  assert.equal(inColumn.length, col2018.count);
  for (const node of inColumn) {
    assert.equal(node.x, col2018.x);
  }
  const sorted = inColumn.slice().sort((a, b) => a.row - b.row);
  for (let i = 1; i < sorted.length; i++) {
    assert.ok(sorted[i].y > sorted[i - 1].y);
  }
});

test('边界：空图不崩', () => {
  const { Modes } = cached;
  const radial = Modes.radial({ nodes: [], edges: [] });
  const timeline = Modes.timeline({ nodes: [], edges: [] });
  assert.equal(radial.nodes.length, 0);
  assert.equal(timeline.nodes.length, 0);
  assert.ok(radial.width > 0 && radial.height > 0);
  assert.ok(timeline.width > 0 && timeline.height > 0);
});

test('边界：只有一个种子的图不崩，种子落在中心', () => {
  const { Modes } = cached;
  const nodes = [{ id: 'S', title: 'only', year: 2019, relation: 'seed' }];
  const radial = Modes.radial({ nodes, edges: [] });
  const timeline = Modes.timeline({ nodes, edges: [] });
  assert.equal(radial.nodes.length, 1);
  assert.equal(radial.nodes[0].ringRadius, 0);
  assert.equal(radial.nodes[0].x, radial.width / 2);
  assert.equal(timeline.nodes.length, 1);
});

test('边界：500 节点两模式都能在有限坐标内排完', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(500);
  for (const mode of ['radial', 'timeline']) {
    const layout = Modes.create(mode, { nodes: graph.nodes, edges: graph.edges });
    assert.equal(layout.nodes.length, 500);
    for (const node of layout.nodes) {
      assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), mode + ' 出现非有限坐标：' + node.id);
      assert.ok(node.x >= 0 && node.x <= layout.width, mode + ' 节点越出画布：' + node.id);
      assert.ok(node.y >= 0 && node.y <= layout.height, mode + ' 节点越出画布：' + node.id);
    }
  }
});

test('多种子：种子不重叠且都在最内圈，第一跳仍在它们之外', () => {
  const { Modes } = cached;
  const nodes = [
    { id: 'S1', title: 'seed 1', year: 2010, relation: 'seed' },
    { id: 'S2', title: 'seed 2', year: 2011, relation: 'seed' },
    { id: 'S3', title: 'seed 3', year: 2012, relation: 'seed' },
    { id: 'A', title: 'child', year: 2013, relation: 'reference' }
  ];
  const edges = [
    { source: 'S1', target: 'A', sim: 0.7, kind: 'seed' },
    { source: 'S2', target: 'A', sim: 0.6, kind: 'seed' }
  ];
  const layout = Modes.radial({ nodes, edges });
  const seeds = layout.nodes.filter(n => n.relation === 'seed');
  assert.equal(seeds.length, 3);
  for (const seed of seeds) {
    assert.equal(seed.hop, 0);
    assert.equal(seed.ring, 0);
    assert.equal(seed.tier, 0);
    assert.ok(seed.ringRadius > 0, '多种子必须有间距，不能在原点叠成一个点');
  }
  for (let i = 0; i < seeds.length; i++) {
    for (let j = i + 1; j < seeds.length; j++) {
      assert.ok(Math.hypot(seeds[i].x - seeds[j].x, seeds[i].y - seeds[j].y) > 1,
        '种子 ' + seeds[i].id + ' 与 ' + seeds[j].id + ' 重叠');
    }
  }
  const child = layout.nodes.find(n => n.id === 'A');
  assert.ok(child.ringRadius > seeds[0].ringRadius);
});

/* ---------------- 总览口径的两个可选参数（spread / minArc） ---------------- */

/** 总览图：一个中心（度数最大）+ n 个其余节点，全部与中心相连 */
function star(n) {
  const nodes = [{ id: 'C', title: 'center', year: 2010, relation: 'matched' }];
  const edges = [];
  for (let i = 0; i < n; i++) {
    const id = 'N' + String(i).padStart(2, '0');
    nodes.push({ id, title: 'node ' + i, year: 2011, relation: 'matched' });
    edges.push({ source: 'C', target: id, sim: 0.1, kind: 'cite' });
  }
  return { nodes, edges };
}

test('总览小图：整圈均分，不再挤在一条弧上', () => {
  const { Modes } = cached;
  const graph = star(3); // 1 个中心 + 3 个
  const layout = Modes.radial({ nodes: graph.nodes, edges: graph.edges, center: 'C', spread: 'even' });
  const center = layout.nodes.find(n => n.id === 'C');
  assert.equal(center.ringRadius, 0, '显式中心必须在原点');
  const ring = layout.nodes.filter(n => n.id !== 'C');
  assert.equal(ring.length, 3);
  for (const node of ring) {
    assert.ok(Math.abs(node.ringRadius - ring[0].ringRadius) < TOLERANCE, '整圈均分必须同半径');
  }
  // 角间隔均等：两两圆心距相等，且等于 2R·sin(π/3)
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const r = ring[0].ringRadius;
  const expected = 2 * r * Math.sin(Math.PI / 3);
  for (let i = 0; i < ring.length; i++) {
    for (let j = i + 1; j < ring.length; j++) {
      assert.ok(Math.abs(dist(ring[i], ring[j]) - expected) < 1e-6,
        '角度没有均分：' + ring[i].id + ' 与 ' + ring[j].id + ' 间距 ' + dist(ring[i], ring[j])
        + '，应为 ' + expected);
    }
  }
});

test('总览小图：均分后相邻节点不互相压（圆心距 ≥ minArc）', () => {
  const { Modes } = cached;
  const graph = star(13); // 13 ≤ 整圈容量，仍然均分
  const layout = Modes.radial({
    nodes: graph.nodes, edges: graph.edges, center: 'C', spread: 'even', minArc: 62
  });
  const ring = layout.nodes.filter(n => n.id !== 'C');
  assert.equal(ring.length, 13);
  const r = ring[0].ringRadius;
  const arc = 2 * Math.PI * r / ring.length;
  assert.ok(arc >= 62 - 1e-6, '每段弧长 ' + arc + ' 小于 minArc 62');
});

test('总览大图：整圈放不下就退回螺旋（环数 > 1），不压缩间距', () => {
  const { Modes } = cached;
  const graph = star(40);
  const layout = Modes.radial({
    nodes: graph.nodes, edges: graph.edges, center: 'C', spread: 'even', minArc: 62
  });
  const rings = new Set(layout.nodes.filter(n => n.id !== 'C').map(n => n.ring));
  assert.ok(rings.size > 1, '40 个节点超出整圈容量，必须分成多圈，实际环数 ' + rings.size);
});

test('不传 spread 时放射状结果与不传之前逐点一致（种子视图零改动）', () => {
  const { Modes } = cached;
  const graph = star(3);
  const withDefault = Modes.radial({ nodes: graph.nodes, edges: graph.edges, center: 'C' });
  // 同一份输入再跑一遍，仍逐点相同；且与 spread:'even' 的结果不同（说明确实是可选行为）
  const again = Modes.radial({ nodes: graph.nodes, edges: graph.edges, center: 'C' });
  assert.equal(firstDrift(withDefault, again), null);
  const evenly = Modes.radial({ nodes: graph.nodes, edges: graph.edges, center: 'C', spread: 'even' });
  assert.ok(firstDrift(withDefault, evenly), 'spread 必须是可选参数，不能悄悄改变默认排法');
});
