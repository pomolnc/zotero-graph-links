/**
 * graph.js 纯辅助方法回归：种子关联度映射与节点悬停提示。
 * 这两个方法只读图数据、不碰 DOM，可直接在 vm 里加载后调用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function load() {
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  return { UI: context.ZoteroGraphUI, ctx: context };
}

const cached = load();
const uiWith = (UI, state) => Object.assign(Object.create(UI), { state });

test('seedSimilarityMap：多种子取任一最大关联度，非种子边不进映射', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  const graph = {
    nodes: [
      { id: 's1', relation: 'seed' },
      { id: 's2', relation: 'seed' },
      { id: 'a', relation: 'reference' },
      { id: 'b', relation: 'reference' }
    ],
    edges: [
      { source: 's1', target: 'a', sim: 0.5 },
      { source: 's2', target: 'a', sim: 0.8 },
      { source: 's1', target: 'b', sim: 0.2 },
      { source: 'a', target: 'b', sim: 0.9 }
    ]
  };
  const map = ui.seedSimilarityMap(graph);
  assert.equal(map.seedID, 's1');
  assert.deepEqual([...map.seedIDSet].sort(), ['s1', 's2']);
  assert.equal(map.simToSeed.get('a'), 0.8);
  assert.equal(map.simToSeed.get('b'), 0.2);
  assert.equal(map.simToSeed.has('s1'), false);
  assert.equal(map.simToSeed.has('s2'), false);
});

test('nodeTooltip：总览报连线数、文献图谱报关联度、时间轴追加年份与关键节点', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  const base = { id: 'n', title: 'A Paper', degree: 7, fetched: true };
  assert.equal(
    ui.nodeTooltip(base, 0.5, { isOverview: true, chartMode: false }),
    'A Paper · 连线数 7'
  );
  assert.equal(
    ui.nodeTooltip({ ...base, fetched: false }, 0.5, { isOverview: true, chartMode: false }),
    'A Paper · 连线数 7 · 无记录'
  );
  assert.equal(
    ui.nodeTooltip(base, 0.42, { isOverview: false, chartMode: false }),
    'A Paper · 关联度 42.0%'
  );
  assert.equal(
    ui.nodeTooltip({ ...base, year: 2024, key: true }, 0.42, { isOverview: false, chartMode: true }),
    'A Paper · 关联度 42.0% · 2024 · 关键节点'
  );
  assert.equal(
    ui.nodeTooltip({ ...base, yearUnknown: true }, 0.42, { isOverview: false, chartMode: true }),
    'A Paper · 关联度 42.0% · 年份未知'
  );
  assert.equal(
    ui.nodeTooltip({ ...base, year: 2024 }, 0.42, { isOverview: true, chartMode: true }),
    'A Paper · 连线数 7 · 2024'
  );
});

test('filterGraph：种子无条件保留，年份未知不参与年份筛选，阈值只作用于边', () => {
  const { UI, ctx } = cached;
  const ui = uiWith(UI, {});
  const source = {
    nodes: [
      { id: 'seed', relation: 'seed', local: { level: 'matched' }, title: 'Seed' },
      { id: 'a', relation: 'reference', title: 'Alpha', local: { level: 'matched' }, year: 2020, fetched: true, isolated: false },
      { id: 'b', relation: 'reference', title: 'Beta', local: { level: 'missing' }, year: 0, fetched: false, isolated: true },
      { id: 'c', relation: 'reference', title: 'Gamma', local: { level: 'ambiguous' }, year: 2024, fetched: true, isolated: true }
    ],
    edges: [
      { source: 'seed', target: 'a', sim: 0.8 },
      { source: 'seed', target: 'b', sim: 0.2 },
      { source: 'a', target: 'c', sim: 0.6 }
    ]
  };
  const base = {
    status: 'all', text: '', minSim: 0, from: 0,
    to: ctx.ZoteroGraphYearMax, overview: false, coverage: 'all'
  };
  const run = patch => ui.filterGraph(source, { ...base, ...patch });
  const ids = out => out.nodes.map(n => n.id);

  assert.deepEqual(ids(run({})), ['seed', 'a', 'b', 'c']);
  assert.equal(run({}).edges.length, 3);

  assert.deepEqual(ids(run({ status: 'matched' })), ['seed', 'a']);
  assert.deepEqual(run({ status: 'matched' }).edges.map(e => e.target), ['a']);

  assert.deepEqual(ids(run({ text: 'alp' })), ['seed', 'a']);

  assert.deepEqual(ids(run({ from: 2021 })), ['seed', 'c']);

  const lowSim = run({ minSim: 0.5 });
  assert.ok(lowSim.edges.every(e => e.sim >= 0.5));
  assert.equal(lowSim.nodes.length, 4, '最小关联度不隐藏节点');

  assert.deepEqual(ids(run({ overview: true, coverage: 'fetched' })), ['seed', 'a', 'c']);
  assert.deepEqual(ids(run({ overview: true, coverage: 'isolated' })), ['b', 'c']);
  assert.deepEqual(ids(run({ overview: true, text: 'beta' })), ['b']);
});

test('overviewEmptyKind：有节点不提示，全范围无记录与筛选筛空分开，筛选不误报成全无记录', () => {
  const { UI } = cached;
  const raw = { nodes: [{ id: 'a' }], edges: [] };
  const emptyRaw = { nodes: [], edges: [] };
  const covUnfetched = { fetched: 0, kept: 0, hiddenUnfetched: 5, truncated: { total: 5 } };
  const covFetched = { fetched: 5, kept: 5, hiddenUnfetched: 0, truncated: { total: 5 } };

  assert.equal(uiWith(UI, {}).overviewEmptyKind(raw), null);
  assert.equal(uiWith(UI, { overview: covUnfetched, rawGraph: raw }).overviewEmptyKind(raw), null,
    '有节点可画时不提示');
  assert.equal(uiWith(UI, { overview: covUnfetched, rawGraph: emptyRaw }).overviewEmptyKind(emptyRaw),
    'unfetched');
  assert.equal(uiWith(UI, { overview: covUnfetched, rawGraph: raw }).overviewEmptyKind(emptyRaw),
    'filtered', '原始图有节点、当前是筛选后的空图时要说筛选，不能说全范围无记录');
  assert.equal(uiWith(UI, { overview: covFetched, rawGraph: emptyRaw }).overviewEmptyKind(emptyRaw),
    'filtered');
  assert.equal(uiWith(UI, {}).overviewEmptyKind(emptyRaw), 'filtered');
});
