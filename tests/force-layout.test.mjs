/**
 * 力导向布局模块（modules/force-layout.js）的单元测试。
 *
 * 引擎是随包分发的 d3-force v3（modules/d3-force.bundle.js），模块本身是适配层。
 * 四层保证：
 * 1. 60 节点档 277 轮与黄金样本**逐位一致** —— 样本由 bench/dump-golden.mjs 重录
 *    （2026-12 引擎迁移到 d3-force；2026-12-20 边界夹取计入半径/描边/标签占位后按新语义再录）。
 * 2. 确定性 —— 同输入两次结果完全相同，初始坐标只由索引与输入决定，d3 随机源固定为 LCG。
 * 3. 力模型要素 —— 钉死、边界、碰撞间隙、缺失端点、参数按引用生效、规模标定。
 * 4. 拖拽 —— 拖拽期间 alpha 稳态在低档，松手后归零并很快停止。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const bundleFile = fileURLToPath(new URL('../modules/d3-force.bundle.js', import.meta.url));
const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const dataFile = fileURLToPath(new URL('../bench/datasets.js', import.meta.url));
const goldenFile = fileURLToPath(new URL('./fixtures/force-60-t277.json', import.meta.url));

function load(withEngine = true) {
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON, Float64Array,
    Infinity, NaN, isFinite, parseInt, parseFloat,
    // forceSimulation() 构造时会启 d3-timer，适配层随即 stop()；给桩避免 vm 里缺全局
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    performance: { now: () => Date.now() }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(dataFile, 'utf8'), context, { filename: dataFile });
  if (withEngine) {
    vm.runInContext(fs.readFileSync(bundleFile, 'utf8'), context, { filename: bundleFile });
  }
  vm.runInContext(fs.readFileSync(forceFile, 'utf8'), context, { filename: forceFile });
  return { Force: context.ZoteroGraphForce, Bench: context.ZoteroGraphBenchData, context };
}

const cached = load();
const golden = JSON.parse(fs.readFileSync(goldenFile, 'utf8'));
const round = value => {
  const rounded = Number(value.toFixed(4));
  return rounded === 0 ? 0 : rounded; // 归一化 -0：JSON 存成 0，严格相等也要一致
};

test('60 节点档 277 轮与重录后的黄金轨迹逐位一致（d3-force 引擎）', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const sim = Force.create({
    nodes: graph.nodes,
    edges: graph.edges,
    width: 800,
    height: 600,
    params: Object.assign({}, golden.force)
  });
  assert.equal(sim.width, golden.width);
  assert.equal(sim.height, golden.height);
  assert.equal(sim.algorithm, 'd3-force');
  assert.equal(Force.ENGINE, golden.engine);

  let mark = 0;
  for (let i = 0; i <= 277; i++) {
    if (golden.marks[mark] === i) {
      const sample = golden.samples[mark];
      assert.equal(Number(sim.alpha.toFixed(6)), sample.alpha, '第 ' + i + ' 轮 alpha 不一致');
      assert.equal(sim.nodes.length, sample.nodes.length);
      for (let k = 0; k < sim.nodes.length; k++) {
        const node = sim.nodes[k];
        const [id, x, y, vx, vy] = sample.nodes[k];
        assert.equal(node.id, id);
        assert.equal(round(node.x), x, '第 ' + i + ' 轮 ' + id + ' 的 x 漂移');
        assert.equal(round(node.y), y, '第 ' + i + ' 轮 ' + id + ' 的 y 漂移');
        assert.equal(round(node.vx), vx, '第 ' + i + ' 轮 ' + id + ' 的 vx 漂移');
        assert.equal(round(node.vy), vy, '第 ' + i + ' 轮 ' + id + ' 的 vy 漂移');
      }
      mark++;
    }
    Force.tick(sim, 1);
  }
  assert.equal(mark, golden.marks.length);
});

test('同一输入两次排出完全相同的坐标', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(150);
  const build = () => {
    const sim = Force.create({ nodes: graph.nodes, edges: graph.edges, width: 1180, height: 880 });
    Force.tick(sim, 80);
    return sim.nodes.map(n => [n.id, n.x, n.y]);
  };
  assert.equal(JSON.stringify(build()), JSON.stringify(build()));
});

test('接受的初始坐标被原样采用，钉死的节点全程不动', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const positions = {
    [graph.nodes[3].id]: { x: 123.5, y: 456.25, pinned: true },
    [graph.nodes[7].id]: { x: 210, y: 90 }
  };
  const sim = Force.create({
    nodes: graph.nodes, edges: graph.edges, width: 800, height: 600, positions
  });
  const pinned = sim.nodes.find(n => n.id === graph.nodes[3].id);
  const seeded = sim.nodes.find(n => n.id === graph.nodes[7].id);
  assert.equal(pinned.x, 123.5);
  assert.equal(pinned.y, 456.25);
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.fx, 123.5);
  assert.equal(seeded.x, 210);
  assert.equal(seeded.y, 90);
  assert.equal(seeded.pinned, false);

  Force.tick(sim, 50);
  assert.equal(pinned.x, 123.5, '钉死的节点被力推走了');
  assert.equal(pinned.y, 456.25);
  assert.notEqual(seeded.x, 210, '没钉死的初始坐标应当参与后续布局');
});

test('模型空间随节点数放大，60 节点档保持 800×600', () => {
  const { Force } = cached;
  assert.deepEqual(
    JSON.parse(JSON.stringify(Force.worldSize(60))),
    { scale: 1, width: 800, height: 600 }
  );
  const medium = Force.worldSize(300);
  assert.ok(medium.width > 800 && medium.height > 600, '300 节点必须比 60 节点有更大的活动空间');
  assert.ok(medium.width / medium.height > 1.3 && medium.width / medium.height < 1.35);
});

test('算法别名统一落到 d3-force，未知算法明确报错', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(30);
  for (const algorithm of ['auto', 'd3', 'd3-force', undefined]) {
    const sim = Force.create({ nodes: graph.nodes, edges: graph.edges, algorithm });
    assert.equal(sim.algorithm, 'd3-force', '算法别名 ' + algorithm + ' 应落到 d3-force');
  }
  assert.throws(() => Force.create({ nodes: [], edges: [], algorithm: 'nope' }), /未知布局算法/);
});

test('缺少随包引擎时明确抛错，不静默降级', () => {
  const bare = load(false);
  assert.equal(bare.Force.available(), false);
  assert.throws(
    () => bare.Force.create({ nodes: [{ id: 'a' }], edges: [] }),
    /力导向引擎未加载.*d3-force\.bundle\.js/
  );
});

test('布局节点保留源节点引用与半径表，不写回原始节点和边', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const before = JSON.stringify({ nodes: graph.nodes, edges: graph.edges });
  const radii = new Map(graph.nodes.map((node, i) => [node.id, 7 + (i % 9)]));
  const sim = Force.create({ nodes: graph.nodes, edges: graph.edges, radii });
  Force.tick(sim, 30);

  assert.equal(JSON.stringify({ nodes: graph.nodes, edges: graph.edges }), before,
    '布局不得把 x/y/r/pinned 等运行字段写回原始 graph 数据');
  assert.equal(sim.nodes.length, graph.nodes.length);
  assert.equal(sim.edges.length, graph.edges.length);
  for (let i = 0; i < sim.nodes.length; i++) {
    const node = sim.nodes[i];
    assert.equal(node.source, graph.nodes[i]);
    assert.equal(node.id, graph.nodes[i].id);
    assert.equal(node.r, radii.get(node.id));
    assert.equal(typeof node.x, 'number');
    assert.equal(typeof node.pinned, 'boolean');
  }
  // d3 forceLink 会把 link.source/target 改写成节点对象；边副本必须仍是字符串 ID
  for (const edge of sim.edges) {
    assert.equal(typeof edge.source, 'string');
    assert.equal(typeof edge.target, 'string');
    assert.equal(edge.source, edge.original.source);
    assert.equal(edge.target, edge.original.target);
    assert.equal(edge.a.id, edge.source);
    assert.equal(edge.b.id, edge.target);
  }
});

test('边端点缺失时忽略该边、不崩，方向与端点保持一致', () => {
  const { Force } = cached;
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const edges = [
    { source: 'a', target: 'b', sim: 0.5, kind: 'seed' },
    { source: 'a', target: 'ghost', sim: 0.2 },
    { source: 'missing', target: 'b', sim: 0.2 },
    { source: 'b', target: 'c', sim: 0.1 }
  ];
  const sim = Force.create({ nodes, edges });
  assert.equal(sim.edges.length, 2);
  assert.equal(sim.edges[0].source, 'a');
  assert.equal(sim.edges[0].target, 'b');
  assert.equal(sim.edges[1].source, 'b');
  assert.equal(sim.edges[1].target, 'c');

  Force.tick(sim, 40);
  for (const node of sim.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), '缺失端点导致 ' + node.id + ' 坐标非法');
  }
});

test('碰撞按节点半径加固定间隙把节点推开，收敛后不重叠', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const radii = new Map(graph.nodes.map((node, i) => [node.id, node.relation === 'seed' ? 25 : 8 + (i % 5)]));
  const sim = Force.create({ nodes: graph.nodes, edges: graph.edges, radii });
  Force.tick(sim, 200);

  let tightestGap = Infinity;
  for (let i = 0; i < sim.nodes.length; i++) {
    for (let j = i + 1; j < sim.nodes.length; j++) {
      const a = sim.nodes[i];
      const b = sim.nodes[j];
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - (a.r + b.r);
      if (gap < tightestGap) tightestGap = gap;
    }
  }
  const collideGap = Force.DEFAULTS.collideGap;
  assert.ok(tightestGap >= collideGap - 1,
    '存在重叠或间隙不足：最小间隙 ' + tightestGap.toFixed(2) + 'px（目标 ' + collideGap + 'px）');
});

test('自由节点不越出模型边界，钉死节点即使越界也保持不动', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(120);
  const pinnedId = graph.nodes[5].id;
  const sim = Force.create({
    nodes: graph.nodes,
    edges: graph.edges,
    positions: { [pinnedId]: { x: -50, y: -20, pinned: true } }
  });
  for (let i = 0; i < 120; i++) {
    Force.tick(sim, 1);
    for (const node of sim.nodes) {
      if (node.pinned) continue;
      assert.ok(node.x >= Force.DEFAULTS.marginX - 1e-6 && node.x <= sim.width - Force.DEFAULTS.marginX + 1e-6,
        node.id + ' 的 x=' + node.x + ' 越出模型边界');
      assert.ok(node.y >= Force.DEFAULTS.marginY - 1e-6 && node.y <= sim.height - Force.DEFAULTS.marginY + 1e-6,
        node.id + ' 的 y=' + node.y + ' 越出模型边界');
    }
  }
  const pinned = sim.nodes.find(n => n.id === pinnedId);
  assert.equal(pinned.x, -50);
  assert.equal(pinned.y, -20);
});

test('边界夹取计入半径、描边与标签占位：圆和文字都不越出模型框', () => {
  const { Force } = cached;
  const wide = {
    id: 'wide',
    title: '很长的中文标题用来把节点标签撑得很宽超过半径很多很多',
    relation: 'reference'
  };
  const ascii = {
    id: 'ascii',
    title: 'Short English Paper Title',
    relation: 'seed'
  };
  const sim = Force.create({
    nodes: [wide, ascii],
    edges: [],
    width: 800,
    height: 600,
    positions: {
      wide: { x: -500, y: -500 },
      ascii: { x: 5000, y: 5000 }
    }
  });
  Force.tick(sim, 1);
  const [a, b] = sim.nodes;
  const ea = Force.nodeExtents(a, sim.config);
  const eb = Force.nodeExtents(b, sim.config);
  assert.ok(ea.half > 10, '长标题的半宽必须大于圆的半径/描边');
  assert.ok(eb.half > 12, '种子标签带 [种子] 后缀也应计入半宽');
  assert.ok(Math.abs(a.x - (Force.DEFAULTS.marginX + ea.half)) < 1e-9,
    '左上越界节点圆心应停在 marginX + 标签半宽');
  assert.ok(Math.abs(a.y - (Force.DEFAULTS.marginY + ea.top)) < 1e-9,
    '上越界节点圆心应停在 marginY + 顶部占位（半径+描边）');
  assert.ok(Math.abs(b.x - (800 - Force.DEFAULTS.marginX - eb.half)) < 1e-9,
    '右越界节点圆心应停在 width - marginX - 标签半宽');
  assert.ok(Math.abs(b.y - (600 - Force.DEFAULTS.marginY - eb.bottom)) < 1e-9,
    '下越界节点圆心应停在 height - marginY - 底部占位（半径+标签下伸）');
  // 占位换算回内容外沿，正好贴在模型框的内边距线上
  assert.ok(Math.abs((a.x - ea.half) - Force.DEFAULTS.marginX) < 1e-9);
  assert.ok(Math.abs((b.x + eb.half) - (800 - Force.DEFAULTS.marginX)) < 1e-9);
  assert.ok(Math.abs((b.y + eb.bottom) - (600 - Force.DEFAULTS.marginY)) < 1e-9);
});

test('夹取后自由节点的圆和标签完整落在模型框内，且挤到边界的节点确实被按占位夹住', () => {
  const { Force, Bench } = cached;
  // 150 节点挤在 800×600 里，边界一定被顶到，能验证夹取真的按占位内缩而不是只看圆心
  const graph = Bench.makeGraph(150);
  const radii = new Map(graph.nodes.map((node, i) => [node.id, i === 0 ? 25 : 12]));
  const sim = Force.create({ nodes: graph.nodes, edges: graph.edges, radii, width: 800, height: 600 });
  Force.tick(sim, 300);
  let outer = 0;
  for (const node of sim.nodes) {
    const e = Force.nodeExtents(node, sim.config);
    if (Math.abs(node.x - Force.DEFAULTS.marginX - e.half) < 0.01
      || Math.abs((800 - Force.DEFAULTS.marginX) - (node.x + e.half)) < 0.01
      || Math.abs(node.y - Force.DEFAULTS.marginY - e.top) < 0.01
      || Math.abs((600 - Force.DEFAULTS.marginY) - (node.y + e.bottom)) < 0.01) outer++;
    assert.ok(node.x - e.half >= Force.DEFAULTS.marginX - 1e-6,
      node.id + ' 的左缘越界');
    assert.ok(node.x + e.half <= 800 - Force.DEFAULTS.marginX + 1e-6,
      node.id + ' 的右缘（含标签）越界');
    assert.ok(node.y - e.top >= Force.DEFAULTS.marginY - 1e-6,
      node.id + ' 的上缘越界');
    assert.ok(node.y + e.bottom <= 600 - Force.DEFAULTS.marginY + 1e-6,
      node.id + ' 的下缘（含标签下伸）越界');
  }
  assert.ok(outer >= 1, '应有节点被按占位夹在边界上（夹取确实生效）');
});

test('总览受力档 + 方形模型框：自由节点（含孤立节点）不贴边，收成有机团而不是矩形边框', () => {
  const { Force } = cached;
  // 120 节点：24 个孤立 + 96 个连通（链 + 星边 + 短边），确定性构造
  const makeGraph = () => {
    const nodes = [];
    const edges = [];
    for (let i = 0; i < 120; i++) {
      nodes.push({ id: 'N' + i, title: 'Paper ' + i + ' with a fairly long reference title', r: i % 12 === 0 ? 22 : 9 });
    }
    for (let i = 25; i < 120; i++) {
      edges.push({ source: 'N24', target: 'N' + i, sim: 0.1 });
      if (i > 30) edges.push({ source: 'N' + (24 + (i % (i - 24))), target: 'N' + i, sim: 0.05 });
    }
    for (let i = 24; i + 3 < 120; i += 3) {
      edges.push({ source: 'N' + i, target: 'N' + (i + 2), sim: 0.05 });
    }
    return { nodes, edges };
  };
  const settle = (config, square) => {
    const graph = makeGraph();
    const world = Force.worldSize(graph.nodes.length, config);
    const spec = {
      nodes: graph.nodes, edges: graph.edges, config,
      params: { repulsion: 2600, attraction: 0.025, linkDistance: 200 }
    };
    if (square) {
      spec.width = world.width;
      spec.height = world.width;
    }
    const sim = Force.create(spec);
    let ticks = 0;
    while (!Force.shouldStop(sim) && ticks < 500) {
      Force.tick(sim, 1);
      ticks++;
    }
    let hits = 0;
    const xs = [];
    const ys = [];
    for (let i = 0; i < sim.nodes.length; i++) {
      const node = sim.nodes[i];
      const b = sim._extents[i];
      const loX = config.marginX + b.half;
      const hiX = sim.width - config.marginX - b.half;
      const loY = config.marginY + b.top;
      const hiY = sim.height - config.marginY - b.bottom;
      if (node.x <= loX + 0.5 || node.x >= hiX - 0.5 || node.y <= loY + 0.5 || node.y >= hiY - 0.5) hits++;
      xs.push(node.x);
      ys.push(node.y);
    }
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const quadrants = [0, 0, 0, 0];
    for (const node of sim.nodes) quadrants[(node.x >= cx ? 1 : 0) + (node.y >= cy ? 2 : 0)]++;
    const dists = sim.nodes.map(node => Math.hypot(node.x - cx, node.y - cy)).sort((a, b) => a - b);
    return {
      ticks, hits, width: sim.width, height: sim.height, side: sim.width,
      blobW: maxX - minX, blobH: maxY - minY, cx, cy, quadrants,
      minDist: dists[0], maxDist: dists[dists.length - 1]
    };
  };

  // 对照：默认档（种子视图手感）+ 4:3 模型框会顶到边界被夹住——这就是总览贴成矩形的原因
  const baseline = settle(Object.assign({}, Force.DEFAULTS), false);
  assert.ok(baseline.hits > 0, '对照组应复现默认档贴边，否则这条回归测试失去判据');

  const config = Object.assign({}, Force.DEFAULTS, Force.OVERVIEW_DEFAULTS);
  const overview = settle(config, true);
  assert.equal(overview.width, overview.height, '总览模型框必须做成正方形，避免 4:3 竖边先撞墙');
  assert.equal(overview.hits, 0, '总览节点（含未钉死的孤立节点）一个都不该贴边，实际 ' + overview.hits + ' 个');
  // 团要撑开也不能缩成一点：占模型框边长 35%–90%
  assert.ok(overview.blobW > overview.side * 0.35 && overview.blobW < overview.side * 0.9,
    '横向团幅异常：' + overview.blobW.toFixed(0) + ' / ' + overview.side.toFixed(0));
  assert.ok(overview.blobH > overview.side * 0.35 && overview.blobH < overview.side * 0.9,
    '纵向团幅异常：' + overview.blobH.toFixed(0) + ' / ' + overview.side.toFixed(0));
  // 重心落在模型框中心附近，四个象限都有节点（不是堆在某一侧或一条线上）
  assert.ok(Math.abs(overview.cx - overview.side / 2) < overview.side * 0.1);
  assert.ok(Math.abs(overview.cy - overview.side / 2) < overview.side * 0.1);
  assert.ok(overview.quadrants.every(count => count > 0), '四个象限都要有节点：' + overview.quadrants.join(','));
  // 有机团而不是正圆/空环：中心有节点，外圈也有节点
  assert.ok(overview.minDist < overview.maxDist * 0.2, '中心应有节点，不是中空环');
  assert.ok(overview.maxDist > overview.side * 0.15, '外圈要撑开，不能缩成一团');
});

test('连续几轮几乎不动就收敛，不必等 alpha 衰减到 0.02', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const sim = Force.create({
    nodes: graph.nodes.map(n => Object.assign({}, n, { x: 400, y: 300 })),
    edges: [],
    width: 800, height: 600,
    positions: Object.fromEntries(graph.nodes.map(n => [n.id, { x: 400, y: 300, pinned: true }]))
  });
  assert.equal(Force.shouldStop(sim), false);
  // 全部钉死 → 每轮位移为 0，三轮后应当判收敛
  Force.tick(sim, 5);
  assert.equal(Force.shouldStop(sim), true);
  assert.ok(sim.alpha > 0.02, '这次是靠"不动"收敛的，不是靠 alpha');
});

test('力参数按引用持有：改参数立即影响下一轮，不重建布局', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const params = { repulsion: 2600, attraction: 0.025, linkDistance: 200 };
  const a = Force.create({ nodes: graph.nodes, edges: graph.edges, params });
  const b = Force.create({
    nodes: graph.nodes, edges: graph.edges,
    params: { repulsion: 2600, attraction: 0.025, linkDistance: 200 }
  });
  assert.equal(a.params, params);
  Force.tick(a, 2);
  Force.tick(b, 2);
  const beforeCharge = Force.effectiveParams(b).charge;
  b.params.repulsion = 8000;
  Force.tick(a, 2);
  Force.tick(b, 2);
  assert.equal(Force.effectiveParams(b).charge, beforeCharge * (8000 / 2600));
  assert.ok(b.alpha > 0, '改参数不应重建或重置 simulation');
  const spread = sim => {
    const xs = sim.nodes.map(n => n.x);
    return Math.max(...xs) - Math.min(...xs);
  };
  assert.ok(spread(b) > spread(a), '加大排斥力应当把图推开');
});

test('力参数按规模标定：斥力 ∝ scale²、连线距离 ∝ scale、电荷 ∝ scale、引力 ∝ 1/scale', () => {
  const { Force } = cached;
  const params = { repulsion: 2600, attraction: 0.025, linkDistance: 200 };

  const small = Force.create({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [], params });
  // 2 个节点时世界不放大（scale=1），参数必须原样透传
  assert.equal(small.scale, 1);
  const same = Force.effectiveParams(small);
  assert.equal(same.repulsion, 2600);
  assert.equal(same.linkDistance, 200);
  assert.equal(same.attraction, 0.025);
  assert.ok(Math.abs(same.charge - (-2600 * Force.DEFAULTS.chargeFactor)) < 1e-9);

  const big = Force.create({
    nodes: Array.from({ length: 300 }, (_, i) => ({ id: 'n' + i })),
    edges: [],
    params
  });
  const scale = big.scale;
  assert.ok(scale > 2, '300 节点应当放大世界，实际 scale=' + scale);
  const scaled = Force.effectiveParams(big);
  assert.equal(scaled.linkDistance, 200 * scale);
  assert.equal(scaled.repulsion, 2600 * scale * scale);
  // d3 电荷是 1/r 力，只随 scale 线性增长（旧 1/r² 力才随 scale²）
  assert.ok(Math.abs(scaled.charge - (-2600 * scale * Force.DEFAULTS.chargeFactor)) < 1e-9);
  assert.equal(scaled.distanceMax, scaled.linkDistance * Force.DEFAULTS.distanceMaxFactor);
  // 向心引力反向缩放，否则大图会被拉回中心压成球
  assert.ok(Math.abs(scaled.gravity - Force.DEFAULTS.gravity / scale) < 1e-12);
});

test('拖拽期间 alpha 稳定在低档，按住不动很快安静，松手后归零并很快停止', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const sim = Force.create({ nodes: graph.nodes, edges: graph.edges });
  Force.tick(sim, 10);
  const floor = Force.DEFAULTS.dragAlphaFloor;
  assert.ok(floor < 0.1, '拖拽档 alpha 必须明显低于初始值，不能接近满值');

  // 指针每帧都在动：每帧 wakeDrag 打脉冲，按 3 轮/帧推进 20 帧
  sim.dragging = true;
  let maxAlpha = 0;
  let minAlpha = 1;
  for (let frame = 0; frame < 20; frame++) {
    Force.wakeDrag(sim);
    Force.tick(sim, 3);
    maxAlpha = Math.max(maxAlpha, sim.alpha);
    minAlpha = Math.min(minAlpha, sim.alpha);
    assert.ok(sim.alpha <= floor + 1e-9, '拖拽中 alpha 超过低档：' + sim.alpha);
  }
  assert.ok(minAlpha >= floor * 0.95, '拖拽中 alpha 不应掉档：' + minAlpha);
  assert.ok(maxAlpha <= floor + 1e-9, '每次移动不能把 alpha 拉回接近满值');
  assert.equal(sim.alphaTarget, 0);

  // 按住不动：不再有脉冲，加速冷却到 alphaMin 并停止调度
  let idleTicks = 0;
  while (!Force.shouldStop(sim) && idleTicks < 60) {
    Force.tick(sim, 1);
    idleTicks++;
  }
  assert.equal(Force.shouldStop(sim), true, '按住不动后没有静下来');
  assert.ok(idleTicks <= 10, '按住不动到静默用了 ' + idleTicks + ' 轮，不够快');
  assert.ok(sim.alpha <= Force.DEFAULTS.alphaMin);

  // 再动一下：wakeDrag 立即重新唤醒到低档
  Force.wakeDrag(sim);
  assert.ok(sim.alpha >= floor - 1e-9);
  assert.equal(sim.quiet, 0);
  Force.tick(sim, 2);
  assert.ok(sim.alpha <= floor + 1e-9 && sim.alpha > Force.DEFAULTS.alphaMin);

  // 松手（从低档开始）：目标 alpha 已归零，自然衰减到 alphaMin 后停
  sim.dragging = false;
  sim.alphaTarget = 0;
  let ticks = 0;
  while (!Force.shouldStop(sim) && ticks < 200) {
    Force.tick(sim, 1);
    ticks++;
  }
  assert.equal(Force.shouldStop(sim), true, '松手后没有停下来');
  assert.ok(ticks <= 60, '松手到静默用了 ' + ticks + ' 轮，过慢');
  assert.ok(sim.alpha <= Force.DEFAULTS.alphaMin);
});

test('拖拽按住不动时靠 quiet 判据停住，不空转', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const positions = Object.fromEntries(graph.nodes.map(n => [n.id, { x: 400, y: 300, pinned: true }]));
  const sim = Force.create({ nodes: graph.nodes, edges: [], positions });
  sim.dragging = true;
  Force.tick(sim, 4);
  assert.equal(Force.shouldStop(sim), true);
  assert.ok(sim.alpha > Force.DEFAULTS.alphaMin, '应按 quiet 判据停住，而不是等 alpha 衰到底');
});

test('大种子图受力档：200+ 节点不再贴边，团留在框内且居中', () => {
  const { Force, Bench } = cached;
  const settle = config => {
    const graph = Bench.makeGraph(221);
    const spec = {
      nodes: graph.nodes, edges: graph.edges, config,
      params: { repulsion: 2600, attraction: 0.025, linkDistance: 200 }
    };
    const sim = Force.create(spec);
    let ticks = 0;
    while (!Force.shouldStop(sim) && ticks < 500) { Force.tick(sim, 1); ticks++; }
    let hits = 0;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < sim.nodes.length; i++) {
      const node = sim.nodes[i];
      const ext = sim._extents[i];
      minX = Math.min(minX, node.x); maxX = Math.max(maxX, node.x);
      minY = Math.min(minY, node.y); maxY = Math.max(maxY, node.y);
      const loX = Force.DEFAULTS.marginX + ext.half;
      const hiX = sim.width - Force.DEFAULTS.marginX - ext.half;
      const loY = Force.DEFAULTS.marginY + ext.top;
      const hiY = sim.height - Force.DEFAULTS.marginY - ext.bottom;
      if (node.x <= loX + 0.5 || node.x >= hiX - 0.5 || node.y <= loY + 0.5 || node.y >= hiY - 0.5) hits++;
    }
    return { hits, width: sim.width, height: sim.height, minX, maxX, minY, maxY };
  };
  const baseline = settle(Object.assign({}, Force.DEFAULTS));
  assert.ok(baseline.hits > 0, '对照：默认 60 节点档在 221 节点应贴边（否则失去判据），实际 ' + baseline.hits);
  assert.ok(Force.LARGE_MIN_NODES <= 221, '221 节点应落在大图档阈值内');
  const large = settle(Object.assign({}, Force.DEFAULTS, Force.LARGE_DEFAULTS));
  assert.equal(large.hits, 0, '大种子图不应有节点贴边，实际 ' + large.hits);
  const bw = large.maxX - large.minX;
  const bh = large.maxY - large.minY;
  assert.ok(bw > large.width * 0.35 && bw < large.width * 0.85, '横向团幅异常：' + bw.toFixed(0));
  assert.ok(bh > large.height * 0.35 && bh < large.height * 0.85, '纵向团幅异常：' + bh.toFixed(0));
  const cx = (large.minX + large.maxX) / 2;
  const cy = (large.minY + large.maxY) / 2;
  assert.ok(Math.abs(cx - large.width / 2) < large.width * 0.12, '团横向没居中：' + cx.toFixed(0));
  assert.ok(Math.abs(cy - large.height / 2) < large.height * 0.12, '团纵向没居中：' + cy.toFixed(0));
});

test('centerPositions 把外部坐标整体平移到模型框中心，保持相对位置与 pinned', () => {
  const { Force } = cached;
  const raw = [
    { id: 'a', x: 0, y: 0 },
    { id: 'b', x: 100, y: 50, pinned: true },
    { id: 'c', x: 40, y: 200 }
  ];
  const out = Force.centerPositions(raw, 1000, 800);
  const byId = Object.fromEntries(out.map(p => [p.id, p]));
  const xs = out.map(p => p.x);
  const ys = out.map(p => p.y);
  assert.equal((Math.min(...xs) + Math.max(...xs)) / 2, 500);
  assert.equal((Math.min(...ys) + Math.max(...ys)) / 2, 400);
  // 相对差不变
  assert.equal(byId.b.x - byId.a.x, 100);
  assert.equal(byId.b.y - byId.a.y, 50);
  assert.equal(byId.c.x - byId.a.x, 40);
  assert.equal(byId.c.y - byId.a.y, 200);
  assert.equal(byId.b.pinned, true);
  assert.equal(Force.centerPositions([], 1000, 800).length, 0);
  assert.equal(Force.centerPositions(null, 1000, 800).length, 0);
});
