/**
 * 把改造前 makeLayout() 的逐轮结果固化成黄金样本。
 *
 * 用途：布局抽成独立模块后，必须证明 60 节点档的轨迹**逐位一致**（不是"看起来差不多"）。
 * 采样 0/1/10/50/120/277 轮，277 轮是 alpha 从 1 衰减到 0.02 的帧数（0.986^277≈0.02）。
 *
 * 只在改造前跑一次，产物进 tests/fixtures/；以后不要重跑，否则黄金样本失去"改造前"的含义。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const graphFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));
const dataFile = fileURLToPath(new URL('./datasets.js', import.meta.url));

const context = {
  Zotero: { debug() {}, Prefs: { get: () => null } },
  Services: { prefs: { addObserver() {}, removeObserver() {} } },
  window: {},
  console
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(dataFile, 'utf8'), context, { filename: dataFile });
vm.runInContext(fs.readFileSync(graphFile, 'utf8'), context, { filename: graphFile });

const UI = context.ZoteroGraphUI;
const graph = context.ZoteroGraphBenchData.makeGraph(60);
UI.state.force = { repulsion: 2600, attraction: 0.025, linkDistance: 200 };
UI.state.drag = null;
const layout = UI.makeLayout(graph);

const marks = [0, 1, 10, 50, 120, 277];
const samples = [];
let tick = 0;
for (let i = 0; i <= 277; i++) {
  if (marks.includes(i)) {
    samples.push({
      tick,
      alpha: Number(layout.alpha.toFixed(6)),
      nodes: layout.nodes.map(n => [
        n.id, Number(n.x.toFixed(4)), Number(n.y.toFixed(4)),
        Number(n.vx.toFixed(4)), Number(n.vy.toFixed(4))
      ])
    });
  }
  layout.tick();
  tick++;
}

const payload = {
  note: '改造前 content/graph.js#makeLayout 的确定性轨迹；样本数据 = bench/datasets.js makeGraph(60)',
  force: { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
  width: layout.width,
  height: layout.height,
  marks,
  samples
};
const out = fileURLToPath(new URL('../tests/fixtures/force-60-t277.json', import.meta.url));
fs.writeFileSync(out, JSON.stringify(payload), 'utf8');
console.log('写入 ' + out + ' · 节点 ' + layout.nodes.length + ' · 采样 ' + samples.length + ' 轮');
