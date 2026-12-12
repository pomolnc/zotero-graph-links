/**
 * 把改造前 buildGraph 的输出固化成黄金样本（改造构图算法前跑一次）。
 * 覆盖：单种子/多种子、minShared=1/2、空引用候选、maxNodes 小于候选数。
 * 产物进 tests/fixtures/graph-build.json，之后由 tests/similarity-build.test.mjs 逐字段比对。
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

function makeRaw(candidates, poolSize, seed = 1, opts = {}) {
  const rnd = rng(candidates * 31 + seed);
  const pool = Array.from({ length: poolSize }, (_, i) => 'R' + i);
  const pick = count => {
    const set = new Set();
    let guard = 0;
    while (set.size < count && guard++ < count * 40) {
      const idx = Math.floor(Math.pow(rnd(), 2.2) * pool.length);
      set.add(pool[idx]);
    }
    return [...set];
  };
  const list = [];
  for (let i = 0; i < candidates; i++) {
    const empty = opts.withEmpty && i % 37 === 0;
    list.push({
      paperId: 'C' + i,
      title: 'candidate ' + i,
      year: 2000 + (i % 25),
      citationCount: i,
      relation: i % 2 ? 'reference' : 'citation',
      _refs: empty ? [] : pick(34),
      _citedBy: empty ? [] : pick(20),
      _seedIds: opts.multiSeed ? ['S1', 'S2'].slice(0, 1 + (i % 2)) : ['S1']
    });
  }
  const seedIds = opts.multiSeed ? ['S1', 'S2'] : ['S1'];
  return {
    seedIds,
    seedPapers: seedIds.map((sid, k) => ({
      paperId: sid, title: 'seed ' + sid, year: 2010 + k, citationCount: 100 + k
    })),
    seedRefs: pick(40),
    seedRefsById: Object.fromEntries(seedIds.map((sid, k) => [sid, pick(30 + k * 5)])),
    candidates: list
  };
}

/** 让一半候选共享同一批"人人必引"的文献：倒排链变长，最能暴露索引实现的漏边/重复 */
function withHotRefs(raw, hotCount) {
  raw.candidates.forEach((c, i) => {
    if (i % 2) return;
    for (let h = 0; h < hotCount; h++) c._refs.push('HOT' + h);
  });
  return raw;
}

const cases = [
  {
    name: '70 候选 / 单种子 / minShared=2 / maxNodes=60',
    raw: makeRaw(70, 2000, 1),
    seedIds: ['S1'],
    options: { maxNodes: 60, minShared: 2, maxEdgesPerNode: 6 }
  },
  {
    name: '60 候选 / 单种子 / minShared=1 / maxNodes=300',
    raw: makeRaw(60, 1500, 2),
    seedIds: ['S1'],
    options: { maxNodes: 300, minShared: 1, maxEdgesPerNode: 6 }
  },
  {
    name: '45 候选 / 多种子 / minShared=2',
    raw: makeRaw(45, 900, 3, { multiSeed: true }),
    seedIds: ['S1', 'S2'],
    options: { maxNodes: 120, minShared: 2, maxEdgesPerNode: 4 }
  },
  {
    name: '50 候选（含空引用条目）/ minShared=2',
    raw: makeRaw(50, 1200, 4, { withEmpty: true }),
    seedIds: ['S1'],
    options: { maxNodes: 200, minShared: 2, maxEdgesPerNode: 6 }
  },
  {
    // 倒排索引最容易出错的场景：几篇"人人都引"的文献让 posting list 变长
    name: '60 候选 / 高被引文献扎堆（长 posting list）/ minShared=2',
    raw: withHotRefs(makeRaw(60, 500, 5), 5, 30),
    seedIds: ['S1'],
    options: { maxNodes: 200, minShared: 2, maxEdgesPerNode: 6 }
  }
];

const payload = cases.map(c => ({
  name: c.name,
  raw: c.raw,
  seedIds: c.seedIds,
  options: c.options,
  graph: Similarity.buildGraph(c.raw, c.seedIds, c.options)
}));

const out = fileURLToPath(new URL('../tests/fixtures/graph-build.json', import.meta.url));
fs.writeFileSync(out, JSON.stringify(payload), 'utf8');
for (const p of payload) {
  console.log(p.name + ' → 节点 ' + p.graph.nodes.length + ' 边 ' + p.graph.edges.length);
}
console.log('写入 ' + out);
