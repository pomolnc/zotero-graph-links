/**
 * 把当前力导向引擎（d3-force 适配层）的逐轮结果固化成黄金样本。
 *
 * 用途：证明 60 节点档的轨迹是**逐位可复现**的（不是"看起来差不多"）。
 * 采样 0/1/10/50/120/277 轮，277 轮沿用旧样本的采样点，便于前后对照。
 *
 * 样本数据 = bench/datasets.js makeGraph(60)；调用方式与单测 create60 完全一致
 * （不传 radii，碰撞半径取默认 10）。
 *
 * 2026-12 迁移到 d3-force@3.0.1 后按新引擎重录：旧样本记录的是旧 1/r² 精确斥力
 * 的轨迹，引擎更换后逐步速度不再相同，旧样本已无约束力；重录理由与前后基线对比
 * 见 docs/adr/0010-d3-force-engine.md 与 bench/COMPARISON.md。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const bundleFile = fileURLToPath(new URL('../modules/d3-force.bundle.js', import.meta.url));
const dataFile = fileURLToPath(new URL('./datasets.js', import.meta.url));

const context = {
  console, Math, Date, Map, Set, Number, String, Object, Array, JSON, Float64Array,
  Infinity, NaN, isFinite, parseInt, parseFloat,
  // forceSimulation() 构造时会启一个 d3-timer（随即被适配层 stop）；vm 里给桩
  setTimeout() { return 0; },
  clearTimeout() {},
  setInterval() { return 0; },
  clearInterval() {},
  performance: { now: () => Date.now() }
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(bundleFile, 'utf8'), context, { filename: bundleFile });
vm.runInContext(fs.readFileSync(forceFile, 'utf8'), context, { filename: forceFile });
vm.runInContext(fs.readFileSync(dataFile, 'utf8'), context, { filename: dataFile });

const Force = context.ZoteroGraphForce;
const graph = context.ZoteroGraphBenchData.makeGraph(60);
const layout = Force.create({
  nodes: graph.nodes,
  edges: graph.edges,
  width: 800,
  height: 600,
  params: { repulsion: 2600, attraction: 0.025, linkDistance: 200 }
});

const marks = [0, 1, 10, 50, 120, 277];
const samples = [];
for (let tick = 0; tick <= 277; tick++) {
  if (marks.includes(tick)) {
    samples.push({
      tick,
      alpha: Number(layout.alpha.toFixed(6)),
      nodes: layout.nodes.map(n => [
        n.id, Number(n.x.toFixed(4)), Number(n.y.toFixed(4)),
        Number(n.vx.toFixed(4)), Number(n.vy.toFixed(4))
      ])
    });
  }
  Force.tick(layout, 1);
}

const payload = {
  note: 'd3-force@3.0.1 适配层（modules/force-layout.js）的确定性轨迹；2026-12 引擎迁移后按新引擎重录；2026-12-20 边界夹取改为计入半径/描边/标签占位后按新语义重录。样本数据 = bench/datasets.js makeGraph(60)',
  engine: Force.ENGINE,
  force: { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
  width: layout.width,
  height: layout.height,
  marks,
  samples
};
const out = fileURLToPath(new URL('../tests/fixtures/force-60-t277.json', import.meta.url));
fs.writeFileSync(out, JSON.stringify(payload), 'utf8');
console.log('写入 ' + out + ' · 节点 ' + layout.nodes.length + ' · 采样 ' + samples.length + ' 轮 · ' + Force.ENGINE);
