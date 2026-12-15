/**
 * 全库总览的构图 + 布局耗时（判据：300 篇从触发到出图 < 3s）。
 *
 * 为什么单独一份脚本：run-browser.mjs 量的是「已经拿到 graph 之后」的收敛与帧率，
 * 口径写死在 specs/graph-performance.md 里，不能动。总览多出来的是**构图**这一段
 * （读记录 → 校验身份 → 算耦合/共被引 → 截断）以及确定性布局，正好在 node 里就能量，
 * 不需要浏览器；力导向那一段仍然给出等效的「create + 跑到收敛」耗时。
 *
 * 数据集是合成的，但比例照真库来：每个条目 40 条引用 + 15 条施引，其中约三成引用
 * 指向库内其它条目（才会出现库内引用边），其余指向库外。
 *
 * 用法：
 *   node bench/run-overview.mjs                # 300 与 500 两档，各 3 次
 *   node bench/run-overview.mjs --sizes=300 --runs=5
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const argv = process.argv.slice(2);
const opt = name => {
  const hit = argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : null;
};
const sizes = (opt('sizes') || '300,500').split(',').map(Number);
const runs = Number(opt('runs') || 3);
// 与 prefs.js 的 overviewForceBudgetMs 默认值保持一致
const budgetMs = Number(opt('budget') || 3000);

function loadModule(rel, sandbox) {
  const code = fs.readFileSync(path.join(root, rel), 'utf8');
  vm.runInContext(code, sandbox, { filename: rel });
}

function makeSandbox() {
  const sandbox = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON,
    Float64Array, Infinity, NaN, isFinite, parseInt, parseFloat,
    Zotero: { debug() {} },
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    // d3-force 的 forceSimulation 构造时会启一个 d3-timer（随即被本适配层 stop()），
    // 它引用这些全局定时器与时钟；vm 里补齐桩，避免加载即 ReferenceError。
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    performance: { now: () => Number(process.hrtime.bigint()) / 1e6 }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  loadModule('modules/similarity.js', sandbox);
  loadModule('modules/overview.js', sandbox);
  loadModule('modules/d3-force.bundle.js', sandbox);
  loadModule('modules/force-layout.js', sandbox);
  loadModule('modules/layout-modes.js', sandbox);
  return sandbox;
}

/** 固定种子：同一 n 每次生成的库完全一致（含记录顺序），改造前后才可比 */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLibrary(count, options) {
  const opts = Object.assign({ refs: 40, cites: 15, localShare: 0.3, cluster: 15 }, options || {});
  const random = rng(20261214 + count);
  const items = [];
  const store = {};

  for (let i = 0; i < count; i++) {
    const key = 'B' + String(i).padStart(7, '0');
    items.push({
      id: 5000 + i,
      key,
      libraryID: 1,
      isRegularItem: () => true,
      getField(name) {
        if (name === 'title') return 'Paper ' + i + ' on ' + (i % 2 ? 'welding vision' : 'arc dynamics');
        if (name === 'DOI') return i % 4 === 0 ? '10.9999/p.' + i : '';
        if (name === 'date') return String(2000 + (i % 25));
        if (name === 'publicationTitle') return 'Journal ' + (i % 7);
        return '';
      },
      getCreators() { return [{ lastName: 'Author' + (i % 40), firstName: '' }]; }
    });
  }

  const clusterOf = i => Math.floor(i / opts.cluster);
  for (let i = 0; i < count; i++) {
    const key = '1-B' + String(i).padStart(7, '0');
    const records = [];
    // 参考文献：一部分指向库内（形成 cite 边），同簇的 paperId 重复出现（形成耦合边）
    for (let r = 0; r < opts.refs; r++) {
      const toLocal = random() < opts.localShare;
      const sameCluster = random() < 0.5;
      let paperId;
      if (toLocal) {
        const base = sameCluster ? clusterOf(i) * opts.cluster : 0;
        const span = sameCluster ? opts.cluster : count;
        const j = (base + Math.floor(random() * span)) % count;
        paperId = 'L' + j;
      }
      else {
        paperId = 'X' + (sameCluster ? clusterOf(i) : Math.floor(random() * 50)) + '-' + r;
      }
      records.push({
        type: 'reference',
        relation: 'cites',
        direction: 'out',
        label: '本文引用',
        paperId,
        title: 'Reference ' + paperId,
        year: 1990 + (r % 30),
        authors: ['Doe'],
        venue: 'V',
        doi: '',
        citationCount: 3,
        url: '',
        // 旧快照一律写成未匹配：这既是最坏情况（全部要重算），也正好压测剪枝
        localLevel: 'missing',
        localItemID: null,
        localReason: ''
      });
    }
    for (let c = 0; c < opts.cites; c++) {
      records.push({
        type: 'citation',
        relation: 'citedBy',
        direction: 'in',
        label: '引用本文',
        paperId: 'C' + i + '-' + c,
        title: 'Citing ' + c,
        year: 2010 + (c % 15),
        authors: ['Roe'],
        venue: 'V',
        doi: '',
        citationCount: 1,
        url: '',
        localLevel: 'missing',
        localItemID: null,
        localReason: ''
      });
    }
    store[key] = { updatedAt: 1765000000000 + i, provider: 'openalex', records };
  }

  // 库内引用目标的 paperId 形如 L<j>：match 桩按它直接命中第 j 条条目
  const byLocalIndex = new Map();
  items.forEach((item, index) => byLocalIndex.set('L' + index, item));
  const match = paper => {
    const hit = byLocalIndex.get(String(paper.paperId || ''));
    if (hit) return { level: 'matched', item: hit, reason: 'bench', score: 1 };
    return { level: 'missing' };
  };
  const itemByID = new Map(items.map(item => [item.id, item]));
  return { items, store, match, itemByID };
}

function timeOnce(sandbox, library, maxNodes, budgetMs) {
  const overview = sandbox.ZoteroGraphOverview;
  const t0 = process.hrtime.bigint();
  const result = overview.build({
    items: library.items,
    relations: { items: library.store },
    itemByID: library.itemByID,
    match: library.match,
    similarity: sandbox.ZoteroGraphSimilarity,
    options: { maxNodes, minShared: 2, maxEdgesPerNode: 6 }
  });
  const t1 = process.hrtime.bigint();

  const modes = {};
  for (const mode of ['radial', 'timeline']) {
    const t = process.hrtime.bigint();
    sandbox.ZoteroGraphLayoutModes.create(mode, {
      nodes: result.nodes,
      edges: result.edges,
      center: result.centerId
    });
    modes[mode] = Number(process.hrtime.bigint() - t) / 1e6;
  }

  // iterationsPerFrame 与 content/graph.js 的那张表保持一致，否则「墙钟」对不上
  const perFrame = result.nodes.length <= 90 ? 2
    : (result.nodes.length <= 220 ? 3 : (result.nodes.length <= 380 ? 4 : 5));

  // 力导向路径一：不设预算跑到收敛（种子视图的老口径，也是总览强制力导向时的上限）
  const t2 = process.hrtime.bigint();
  const layout = sandbox.ZoteroGraphForce.create({
    nodes: result.nodes,
    edges: result.edges,
    algorithm: 'auto'
  });
  let ticks = 0;
  while (!sandbox.ZoteroGraphForce.shouldStop(layout) && ticks < 4000) {
    sandbox.ZoteroGraphForce.tick(layout, perFrame);
    ticks++;
  }
  modes.force = Number(process.hrtime.bigint() - t2) / 1e6;
  const forceIterations = layout.iterations;
  const forceConverged = sandbox.ZoteroGraphForce.shouldStop(layout);

  // 力导向路径二：总览的墙钟预算截停（content/graph.js 里同一套判定）
  const t3 = process.hrtime.bigint();
  const capped = sandbox.ZoteroGraphForce.create({
    nodes: result.nodes,
    edges: result.edges,
    algorithm: 'auto'
  });
  const deadline = Date.now() + budgetMs;
  while (!sandbox.ZoteroGraphForce.shouldStop(capped) && Date.now() < deadline) {
    sandbox.ZoteroGraphForce.tick(capped, perFrame);
  }
  modes.forceBudget = Number(process.hrtime.bigint() - t3) / 1e6;

  return {
    buildMs: Number(t1 - t0) / 1e6,
    modes,
    nodes: result.nodes.length,
    edges: result.edges.length,
    coverage: result.coverage,
    ticks,
    perFrame,
    forceIterations,
    forceConverged,
    budgetIterations: capped.iterations,
    budgetConverged: sandbox.ZoteroGraphForce.shouldStop(capped)
  };
}

const median = list => {
  const sorted = list.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = value => Math.round(value * 10) / 10;

const rows = [];
for (const size of sizes) {
  const library = makeLibrary(size);
  const maxNodes = Math.max(size, 600);
  const sandbox = makeSandbox();
  const samples = [];
  for (let i = 0; i < runs; i++) samples.push(timeOnce(sandbox, library, maxNodes, budgetMs));

  const first = samples[0];
  const row = {
    size,
    kept: first.nodes,
    edges: first.edges,
    coverage: {
      fetched: first.coverage.fetched,
      unfetched: first.coverage.unfetched,
      truncated: first.coverage.truncated.dropped,
      cite: first.coverage.edges.cite,
      coupling: first.coverage.edges.coupling,
      cocitation: first.coverage.edges.cocitation,
      recovered: first.coverage.recovered
    },
    build: { median: round(median(samples.map(s => s.buildMs))), max: round(Math.max(...samples.map(s => s.buildMs))) },
    radial: { median: round(median(samples.map(s => s.modes.radial))), max: round(Math.max(...samples.map(s => s.modes.radial))) },
    timeline: { median: round(median(samples.map(s => s.modes.timeline))), max: round(Math.max(...samples.map(s => s.modes.timeline))) },
    force: { median: round(median(samples.map(s => s.modes.force))), max: round(Math.max(...samples.map(s => s.modes.force))) },
    forceBudget: {
      median: round(median(samples.map(s => s.modes.forceBudget))),
      max: round(Math.max(...samples.map(s => s.modes.forceBudget)))
    },
    perFrame: first.perFrame,
    forceIterations: first.forceIterations,
    forceConverged: first.forceConverged,
    budgetIterations: first.budgetIterations,
    budgetConverged: first.budgetConverged,
    ticks: first.ticks
  };
  // 「从触发到出图」= 构图 + 默认布局（总览默认放射状，闭式解，没有收敛过程）。
  // 力导向是用户主动选的路径，目标值另算一列，不混进这一列充数。
  row.total = {
    median: round(row.build.median + row.radial.median),
    max: round(row.build.max + row.radial.max)
  };
  // 强制力导向时的墙钟：截停预算 + 一批 tick 的代价，取预算与实际收敛的较小者
  row.forceWall = {
    median: round(row.build.median + Math.min(row.force.median, row.forceBudget.median)),
    max: round(row.build.max + Math.min(row.force.max, row.forceBudget.max))
  };
  rows.push(row);
}

const outDir = path.join(here, 'results');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'overview.json');
fs.writeFileSync(outFile, JSON.stringify({
  generatedAt: new Date().toISOString(),
  runs,
  budgetMs,
  rows
}, null, 2));

console.log('规模 节点 边     构图(中位/最大)   出图=构图+放射状   放射状  时间轴  力导向收敛(轮数)     力导向预算内(轮数)   截断');
for (const row of rows) {
  console.log([
    String(row.size).padEnd(4),
    String(row.kept).padEnd(4),
    String(row.edges).padEnd(5),
    (row.build.median + '/' + row.build.max + 'ms').padEnd(17),
    (row.total.median + '/' + row.total.max + 'ms').padEnd(19),
    (row.radial.median + 'ms').padEnd(7),
    (row.timeline.median + 'ms').padEnd(7),
    (row.force.median + 'ms/' + row.forceIterations + '轮').padEnd(20),
    (row.forceBudget.median + 'ms/' + row.budgetIterations + '轮'
      + (row.budgetConverged ? ' 收敛' : ' 截停')).padEnd(20),
    String(row.coverage.truncated)
  ].join(' '));
}
console.log('\n说明：出图 = 构图 + 默认布局（放射状，闭式解），不含 DOM 绘制；');
console.log('      力导向是可选路径，预算 ' + budgetMs + 'ms 截停（prefs: overviewForceBudgetMs）。');
console.log('写入 ' + outFile);
