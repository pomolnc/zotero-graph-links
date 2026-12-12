/**
 * 力导向布局模块（modules/force-layout.js）的单元测试。
 *
 * 三层保证：
 * 1. 60 节点档与改造前**逐位一致** —— 黄金样本由改造前的 content/graph.js#makeLayout 生成
 *    （bench/dump-golden.mjs，数据集 bench/datasets.js makeGraph(60)）。
 * 2. 确定性 —— 同输入两次结果完全相同（放射状/时间轴视图要复用这个接口，必须可复现）。
 * 3. 四叉树近似 —— 与逐对精确解比，速度场误差在可接受范围内，且自己所在单元不被算进质心。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const dataFile = fileURLToPath(new URL('../bench/datasets.js', import.meta.url));
const goldenFile = fileURLToPath(new URL('./fixtures/force-60-t277.json', import.meta.url));

function load() {
  const context = { console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(dataFile, 'utf8'), context, { filename: dataFile });
  vm.runInContext(fs.readFileSync(forceFile, 'utf8'), context, { filename: forceFile });
  return { Force: context.ZoteroGraphForce, Bench: context.ZoteroGraphBenchData };
}

const cached = load();
const golden = JSON.parse(fs.readFileSync(goldenFile, 'utf8'));

const create60 = (Force, Bench) => Force.create({
  nodes: Bench.makeGraph(60).nodes,
  edges: Bench.makeGraph(60).edges,
  width: 800,
  height: 600,
  params: Object.assign({}, golden.force)
});

const round = value => Number(value.toFixed(4));

test('60 节点档与改造前 makeLayout 逐位一致', () => {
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

test('超过阈值自动改用四叉树，阈值以下仍是逐对精确解', () => {
  const { Force, Bench } = cached;
  const small = Bench.makeGraph(300);
  const big = Bench.makeGraph(500);
  assert.equal(Force.create({ nodes: small.nodes, edges: small.edges }).algorithm, 'exact');
  assert.equal(Force.create({ nodes: big.nodes, edges: big.edges }).algorithm, 'barnes-hut');
  assert.throws(() => Force.create({ nodes: [], edges: [], algorithm: 'nope' }), /未知布局算法/);
});

test('四叉树近似与逐对精确解的力场误差在 10% 以内', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(200);
  const make = algorithm => Force.create({
    nodes: graph.nodes, edges: graph.edges,
    width: 1460, height: 1100, algorithm
  });
  const exact = make('exact');
  const approx = make('barnes-hut');
  // 只跑斥力：同一起点各走一轮，比较速度场
  Force.repulsionExact(exact, 1, 2600);
  Force.repulsionBarnesHut(approx, 1, 2600);

  let worst = 0;
  let sum = 0;
  for (let i = 0; i < exact.nodes.length; i++) {
    const a = exact.nodes[i];
    const b = approx.nodes[i];
    const ref = Math.hypot(a.vx, a.vy);
    if (ref < 1e-6) continue;
    const err = Math.hypot(a.vx - b.vx, a.vy - b.vy) / ref;
    sum += err;
    if (err > worst) worst = err;
  }
  const mean = sum / exact.nodes.length;
  assert.ok(mean < 0.1, '平均误差 ' + (mean * 100).toFixed(1) + '% 过大');
  assert.ok(worst < 0.6, '最大误差 ' + (worst * 100).toFixed(1) + '% 过大');
});

test('四叉树不会把节点自己算进所在单元的质心', () => {
  const { Force } = cached;
  // 两个点相距极远：若把自身算进质心，远处那个点会受到一个反向的自斥力
  const nodes = [
    { id: 'a', x: 0, y: 0 },
    { id: 'b', x: 1, y: 0 },
    { id: 'c', x: 5000, y: 0 }
  ];
  const sim = Force.create({ nodes, edges: [], width: 800, height: 600, algorithm: 'barnes-hut' });
  Force.repulsionBarnesHut(sim, 1, 2600);
  const c = sim.nodes.find(n => n.id === 'c');
  assert.ok(c.vx > 0, '远端节点的合力应当指向其它节点（被推开），实际 vx=' + c.vx);
  assert.ok(Math.abs(c.vy) < 1e-9);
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

test('力参数按引用持有：改参数立即影响下一轮', () => {
  const { Force, Bench } = cached;
  const graph = Bench.makeGraph(60);
  const params = { repulsion: 2600, attraction: 0.025, linkDistance: 200 };
  const a = Force.create({ nodes: graph.nodes, edges: graph.edges, params });
  const b = Force.create({
    nodes: graph.nodes, edges: graph.edges,
    params: { repulsion: 2600, attraction: 0.025, linkDistance: 200 }
  });
  Force.tick(a, 2);
  Force.tick(b, 2);
  b.params.repulsion = 8000;
  Force.tick(a, 2);
  Force.tick(b, 2);
  const spread = sim => {
    const xs = sim.nodes.map(n => n.x);
    return Math.max(...xs) - Math.min(...xs);
  };
  assert.ok(spread(b) > spread(a), '加大排斥力应当把图推开');
});

test('力参数按规模标定：60 节点档原样，300 节点档按 sqrt(N/60) 放大', () => {
  const { Force } = cached;
  const params = { repulsion: 2600, attraction: 0.025, linkDistance: 200 };

  const small = Force.create({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [], params });
  // 2 个节点时世界不放大（scale=1），参数必须原样透传
  assert.equal(small.scale, 1);
  const same = Force.effectiveParams(small);
  assert.equal(same.repulsion, 2600);
  assert.equal(same.linkDistance, 200);
  assert.equal(same.attraction, 0.025);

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
  // 向心引力反向缩放，否则大图会被拉回中心压成球
  assert.ok(Math.abs(scaled.gravity - Force.DEFAULTS.gravity / scale) < 1e-12);
});
