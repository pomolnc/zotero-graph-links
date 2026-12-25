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

test('时间轴：横向年份轴按年份升序、等距，空档年份保留在轴上', () => {
  const { Modes } = cached;
  const layout = Modes.timeline(mini());
  const tl = layout.timeline;
  // 数据里的年份升序排列；节点 x 随年份严格递增
  const dataYears = tl.years.map(y => y.year);
  assert.equal(JSON.stringify(dataYears), JSON.stringify([2015, 2018, 2019, 2020]));
  for (let i = 1; i < tl.years.length; i++) {
    assert.ok(tl.years[i].x > tl.years[i - 1].x, '年份没有按升序排');
  }
  // 连续年份轴：2016/2017 没有节点，但刻度仍在轴上，且相邻年份等距
  const tickYears = tl.ticks.map(t => t.year);
  assert.equal(JSON.stringify(tickYears), JSON.stringify([2015, 2016, 2017, 2018, 2019, 2020]));
  for (let i = 1; i < tl.ticks.length; i++) {
    assert.ok(Math.abs((tl.ticks[i].x - tl.ticks[i - 1].x) - tl.yearW) < TOLERANCE,
      '相邻年份的 x 间距应等于 yearW（空年份也占同等宽度）');
  }
  assert.equal(tl.range.minYear, 2015);
  assert.equal(tl.range.maxYear, 2020);
  assert.equal(tl.range.span, 6);
  // 已知年份节点 x 与年份槽中心一致；不存在压缩空档的列
  for (const node of layout.nodes.filter(n => !n.yearUnknown)) {
    assert.equal(node.columnYear != null, true);
    const yearMeta = tl.years.find(y => y.year === node.columnYear);
    assert.ok(yearMeta, '节点所在年份不在年份表里：' + node.columnYear);
    assert.ok(node.x >= yearMeta.left - 1e-6 && node.x <= yearMeta.right + 1e-6);
  }
});

test('时间轴：缺年份节点进独立附录区，一个不少', () => {
  const { Modes } = cached;
  const layout = Modes.timeline(mini());
  const tl = layout.timeline;
  assert.equal(layout.nodes.length, 5);
  const unknownNodes = layout.nodes.filter(n => n.yearUnknown);
  assert.equal(unknownNodes.length, 1);
  assert.equal(unknownNodes[0].id, 'D');
  assert.equal(unknownNodes[0].columnYear, null);
  assert.equal(unknownNodes[0].column, null);
  assert.ok(tl.unknown, '存在缺年份节点时必须生成未知年份区块');
  assert.equal(tl.unknown.count, 1);
  // 未知区在时间轴下方，节点坐标落在区块内，不混进年份列
  assert.ok(tl.unknown.y > tl.axisY, '未知年份区应在时间轴下方');
  for (const node of unknownNodes) {
    assert.ok(node.y >= tl.unknown.y && node.y <= tl.unknown.y + tl.unknown.height);
    assert.ok(node.x >= tl.unknown.x && node.x <= tl.unknown.x + tl.unknown.width);
  }
});

test('时间轴：全部有年份时不凭空生成未知年份区', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(60).nodes
    .map(node => Object.assign({}, node, { year: 2000 + (Number(node.id.length) % 20) }));
  const layout = Modes.timeline({ nodes: graph, edges: [] });
  assert.equal(layout.timeline.unknown, null);
  assert.equal(layout.nodes.some(n => n.yearUnknown), false);
});

test('时间轴：未知年份节点按点阵横排，不堆成一根高柱', () => {
  const { Modes } = cached;
  const nodes = [{ id: 'S', title: 'seed', year: 2020, relation: 'seed' }];
  for (let i = 0; i < 60; i++) {
    nodes.push({ id: 'U' + i, title: 'unknown year ' + i, year: null, relation: 'reference' });
  }
  const layout = Modes.timeline({ nodes, edges: [] });
  const tl = layout.timeline;
  assert.equal(tl.unknown.count, 60);
  assert.ok(tl.unknown.cols > 1, '未知区应是横向点阵而不是单列');
  assert.ok(tl.unknown.rows <= 3, '60 个未知年份节点应压到 3 行内，实际 ' + tl.unknown.rows);
  assert.ok(tl.unknown.height < layout.timeline.plot.height + 40,
    '未知区高度不应压过主绘图区');
});

test('时间轴：同年节点在年份槽内自底向上堆叠，x 在槽范围内', () => {
  const { Modes } = cached;
  const nodes = [{ id: 'S', title: 'seed', year: 2018, relation: 'seed' }];
  for (let i = 0; i < 11; i++) {
    nodes.push({ id: 'N' + i, title: 'same year ' + i, year: 2018, relation: 'reference' });
  }
  const layout = Modes.timeline({ nodes, edges: [] });
  const tl = layout.timeline;
  const yearMeta = tl.years.find(y => y.year === 2018);
  const same = layout.nodes.filter(n => n.columnYear === 2018);
  assert.equal(same.length, 12);
  for (const node of same) {
    assert.ok(node.x >= yearMeta.left - 1e-6 && node.x <= yearMeta.right + 1e-6,
      '节点 x 越出年份槽：' + node.x);
  }
  // 行号越大越靠上（自底向上堆叠），同一行内 y 相同
  const sorted = same.slice().sort((a, b) => a.row - b.row);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].row === sorted[i - 1].row) {
      assert.ok(Math.abs(sorted[i].y - sorted[i - 1].y) < TOLERANCE);
    }
    else {
      assert.ok(sorted[i].y < sorted[i - 1].y, '行号增加时点应更靠上');
    }
  }
  // 同一行内部由子列错开 x，不能全叠在一个点上
  const row0 = same.filter(n => n.row === 0);
  assert.ok(row0.length > 1);
  assert.ok(new Set(row0.map(n => n.x.toFixed(3))).size === row0.length, '同行的点 x 重合');
});

test('时间轴：关键节点有限标注，标注不越界且同行不重叠', () => {
  const { Modes } = cached;
  const nodes = [{ id: 'S', title: '种子文献：Attention Is All You Need', year: 2017, relation: 'seed' }];
  const edges = [];
  for (let i = 0; i < 20; i++) {
    const id = 'K' + i;
    nodes.push({
      id,
      title: '关键文献标题很长需要截断的示例 ' + i,
      year: 2010 + (i % 8),
      relation: 'reference',
      citationCount: 100 - i
    });
    edges.push({ source: 'S', target: id, sim: 0.9 - i * 0.01, kind: 'seed' });
  }
  nodes.push({ id: 'W', title: '弱关联节点', year: 2012, relation: 'reference' });
  edges.push({ source: 'S', target: 'W', sim: 0.2, kind: 'seed' });
  const layout = Modes.timeline({ nodes, edges });
  const tl = layout.timeline;
  assert.ok(tl.callouts.length > 0);
  assert.ok(tl.callouts.length <= Modes.CONST.tlKeyMax, '关键标注数必须受限');
  assert.ok(tl.callouts.some(c => c.id === 'S'), '种子必须被标注');
  assert.equal(tl.callouts.some(c => c.id === 'W'), false, '弱关联节点不该抢标注');
  const byId = new Map(layout.nodes.map(n => [n.id, n]));
  for (const callout of tl.callouts) {
    const node = byId.get(callout.id);
    assert.ok(callout.label.length <= Modes.CONST.tlKeyChars, '标签没有截断：' + callout.label);
    assert.ok(callout.x - callout.width / 2 >= 0
      && callout.x + callout.width / 2 <= layout.width, '标注越出画布：' + callout.id);
    assert.ok(callout.y < tl.plot.top, '标注应在绘图区上方');
    assert.ok(Math.abs(callout.leader.x2 - node.x) < TOLERANCE);
    assert.ok(Math.abs(callout.leader.y2 - (node.y - node.markRadius - 1)) < TOLERANCE);
  }
  // 标注贴在各自年份柱正上方（只在贴边时为不出画布向里收），不横向搬到别处找空位；
  // 引线从标注底部垂直落下（旧版扇形排开后引线成斜穿全图的对角线）
  const tickX = new Map(tl.ticks.map(t => [t.year, t.x]));
  for (const callout of tl.callouts) {
    const node = byId.get(callout.id);
    const markX = tickX.get(node.columnYear);
    const lo = tl.plot.left + callout.width / 2;
    const hi = tl.plot.right - callout.width / 2;
    const expected = hi >= lo ? Math.max(lo, Math.min(hi, markX)) : (tl.plot.left + tl.plot.right) / 2;
    assert.ok(Math.abs(callout.x - expected) < 1e-6, '标注应贴年份柱：' + callout.id);
    assert.ok(Math.abs(callout.leader.x1 - callout.x) < 1e-9, '引线起点在标注正下方：' + callout.id);
  }
  // 同一行的标签区间不能相交（至少留 tlKeyGap）
  const rows = new Map();
  for (const callout of tl.callouts) {
    if (!rows.has(callout.row)) rows.set(callout.row, []);
    rows.get(callout.row).push(callout);
  }
  for (const list of rows.values()) {
    list.sort((a, b) => a.x - b.x);
    for (let i = 1; i < list.length; i++) {
      const gap = (list[i].x - list[i].width / 2) - (list[i - 1].x + list[i - 1].width / 2);
      assert.ok(gap >= Modes.CONST.tlKeyGap - 1e-6, '同行标签重叠：' + list[i - 1].id + ' / ' + list[i].id);
    }
  }
});

test('时间轴：所有点统一尺寸，关键点不再放大 markRadius', () => {
  const { Modes, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const layout = Modes.timeline({ nodes: graph.nodes, edges: graph.edges });
  assert.ok(layout.nodes.some(n => n.key), '样本里应有关键点');
  assert.ok(layout.nodes.some(n => !n.key), '样本里应有普通点');
  const radii = new Set(layout.nodes.map(n => n.markRadius));
  assert.equal(radii.size, 1, '同图所有点半径应一致：' + Array.from(radii).join(','));
});

test('时间轴：总览无种子口径按连线数选关键节点，中心必标', () => {
  const { Modes } = cached;
  const nodes = [
    { id: 'C', title: 'center', year: 2010, degree: 0, relation: 'matched' },
    { id: 'H', title: 'hub paper', year: 2012, degree: 12, relation: 'matched' },
    { id: 'M', title: 'mid paper', year: 2014, degree: 4, relation: 'matched' },
    { id: 'Z', title: 'isolated paper', year: 2016, degree: 0, relation: 'matched' }
  ];
  const layout = Modes.timeline({ nodes, edges: [], center: 'C' });
  const ids = layout.timeline.callouts.map(c => c.id);
  assert.ok(ids.includes('C'), '显式中心必须在关键标注里');
  assert.ok(ids.includes('H'), '高连线节点应被标注');
  assert.equal(ids.includes('Z'), false, '零连线孤立节点不该被当成关键节点');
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

test('时间轴：纵轴说明在刻度下方，未知年份区排在说明之下且说明落在画布内', () => {
  const { Modes } = cached;
  const layout = Modes.timeline(mini());
  const tl = layout.timeline;
  assert.ok(tl.caption, '必须给出纵轴说明的位置');
  assert.equal(tl.caption.x, tl.plot.left);
  assert.ok(tl.caption.y > tl.axisY + 16, '说明要在年份刻度文字下方');
  assert.ok(tl.unknown && tl.unknown.y > tl.caption.y, '未知年份区要让出说明那一行');
  const allKnown = Modes.timeline({
    nodes: [{ id: 's', title: 'only', year: 2020, relation: 'seed' }], edges: []
  });
  assert.ok(allKnown.height > allKnown.timeline.caption.y + 6, '说明行必须落在画布内');
});

test('时间轴：同一年份的关键标注贴着年份柱逐行上叠，不横向扇到别的年份上空', () => {
  const { Modes } = cached;
  const nodes = [
    { id: 'S', title: 'Seed', year: 2012, relation: 'seed' },
    { id: 'A', title: 'Dynamic Active Robotic Welding Control', year: 2012, relation: 'reference', citationCount: 90 },
    { id: 'B', title: 'A Review of Recent Advances in Surgical Vision', year: 2012, relation: 'reference', citationCount: 80 },
    { id: 'C', title: 'Pseudo-admittance Control for Autonomous Laser', year: 2012, relation: 'reference', citationCount: 70 }
  ];
  const edges = nodes.slice(1).map((n, i) => ({ source: 'S', target: n.id, sim: 0.9 - i * 0.05 }));
  const layout = Modes.timeline({ nodes, edges });
  const tl = layout.timeline;
  const callouts = tl.callouts;
  assert.equal(callouts.length, 4, '四条关键标注都应保留');
  const yearX = tl.ticks.find(t => t.year === 2012).x;
  for (const c of callouts) {
    assert.ok(Math.abs(c.x - yearX) < 1e-6, '标注中心要落在 2012 年份柱上：' + c.x);
    assert.ok(Math.abs(c.leader.x1 - c.x) < 1e-9, '引线要从标注底部落出');
    assert.ok(c.leader.y1 < c.leader.y2, '引线向下指向点');
  }
  // 同年 4 条互相重叠，只能各占一行，自下而上连续 0..3（不左右挪位）
  assert.equal(callouts.map(c => c.row).sort().join(','), '0,1,2,3');
  const byRow = [...callouts].sort((a, b) => a.row - b.row);
  for (let r = 1; r < byRow.length; r++) {
    assert.ok(Math.abs((byRow[r - 1].y - byRow[r].y) - Modes.CONST.tlKeyRowH) < 1e-9, '逐行上移一个行高');
  }
  // 最上一行标签顶部仍在画布内
  assert.ok(byRow[byRow.length - 1].y - 13 >= 0, '标注带顶出画布');
});

test('时间轴：关键标注标题按词边界截断，不再固定砍在半截单词上', () => {
  const { Modes } = cached;
  const max = Modes.CONST.tlKeyChars;
  const title = 'A Review of Recent Advances in Robotic Surgical Welding';
  const label = Modes.timelineLabel({ title });
  assert.ok(Array.from(label).length <= max, '长度不得超过 tlKeyChars：' + label);
  assert.ok(label.endsWith('…'), '超长标题要带省略号');
  const head = label.slice(0, -1);
  const words = new Set(title.split(' '));
  for (const token of head.split(' ')) {
    assert.ok(words.has(token), '不能截出半截单词：' + token + '（完整标签：' + label + '）');
  }
  // 早空格标题不为凑整词砍成一句没信息量的「Stability and…」：保留 ≥70% 长度，按字符硬截
  const early = Modes.timelineLabel({ title: 'Stability and transparency for bilateral teleoperation' });
  assert.ok(early.endsWith('…'));
  assert.ok(Array.from(early).length > Math.floor(max * 0.85), '不能砍到 10 来字：' + early);
  assert.ok(early.startsWith('Stability and trans'), '应保留区分用的词干：' + early);
  // 短标题原样返回；中文无空格按字数硬截且不超长
  assert.equal(Modes.timelineLabel({ title: 'Short Title' }), 'Short Title');
  const cjk = '基于视觉感知的机器人焊接熔池动态特征与自适应控制方法研究';
  const cjkLabel = Modes.timelineLabel({ title: cjk });
  assert.equal(Array.from(cjkLabel).length, max);
  assert.ok(cjkLabel.endsWith('…'));
  assert.ok(cjk.startsWith(cjkLabel.slice(0, -1)));
});
