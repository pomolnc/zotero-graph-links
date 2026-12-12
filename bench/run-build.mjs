/**
 * buildGraph 的构图耗时：节点上限放开到 300 后，这一步会不会先卡住。
 * 候选池按真实邻域规模造（每篇 34 条参考文献 / 20 条施引，来自 size 相近的公共引用池，
 * 重叠度用幂律分布，保证 shared>=2 的配对真的存在）。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const similarityFile = fileURLToPath(new URL('../modules/similarity.js', import.meta.url));
const context = { Zotero: { debug() {} }, console };
vm.createContext(context);
vm.runInContext(fs.readFileSync(similarityFile, 'utf8'), context, { filename: similarityFile });
const Similarity = context.ZoteroGraphSimilarity;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRaw(candidates, poolSize) {
  const rnd = rng(candidates * 31 + 7);
  const pool = Array.from({ length: poolSize }, (_, i) => 'R' + i);
  const pick = count => {
    const set = new Set();
    while (set.size < count) {
      // 幂律：靠前的 id 更容易被选中，制造真实的"热门参考文献"重叠
      const idx = Math.floor(Math.pow(rnd(), 2.2) * pool.length);
      set.add(pool[idx]);
    }
    return set;
  };
  const list = [];
  for (let i = 0; i < candidates; i++) {
    list.push({
      paperId: 'C' + i,
      title: 'candidate ' + i,
      year: 2000 + (i % 25),
      citationCount: i,
      relation: i % 2 ? 'reference' : 'citation',
      _refs: pick(34),
      _citedBy: pick(20),
      _seedIds: ['S1']
    });
  }
  return {
    seedIds: ['S1'],
    seedPapers: [{ paperId: 'S1', title: 'seed', year: 2020, citationCount: 10 }],
    seedRefs: pick(40),
    seedRefsById: { S1: pick(40) },
    candidates: list
  };
}

const out = [];
for (const candidates of [60, 150, 300, 600, 900]) {
  const raw = makeRaw(candidates, 4000);
  const runs = [];
  let graph = null;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    graph = Similarity.buildGraph(raw, ['S1'], { maxNodes: 300, minShared: 2, maxEdgesPerNode: 6 });
    runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  out.push({
    candidates,
    medianMs: Math.round(runs[1]),
    runs: runs.map(v => Math.round(v)),
    nodes: graph.nodes.length,
    edges: graph.edges.length
  });
  console.log('候选 ' + candidates + ' → 构图 ' + runs[1].toFixed(0) + 'ms · 节点 '
    + graph.nodes.length + ' 边 ' + graph.edges.length);
}

fs.writeFileSync(fileURLToPath(new URL('./results/build.json', import.meta.url)),
  JSON.stringify(out, null, 2), 'utf8');
