/**
 * graph.js 纯辅助方法回归：种子关联度映射与节点悬停提示。
 * 这两个方法只读图数据、不碰 DOM，可直接在 vm 里加载后调用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadGraphUiModules } from './helpers/graph-modules.mjs';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function load() {
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  loadGraphUiModules(context);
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

test('shortLabel：短标题原样返回，英文按词边界截断，中文无空格硬截', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  assert.equal(ui.shortLabel('Short title', 28), 'Short title');
  assert.equal(ui.shortLabel('A review of recent advances in robotic welding', 28),
    'A review of recent…');
  const zh = '这是一个非常长的中文标题用来测试硬截断行为并且不会在词边界上出错的情况';
  const out = ui.shortLabel(zh, 28);
  assert.equal(out.length, 28);
  assert.equal(out, zh.slice(0, 27) + '…');
  assert.equal(ui.shortLabel('', 28), 'untitled');
});

test('nodeLabel：种子带 [种子] 后缀，标题按 28 字截断', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  assert.equal(ui.nodeLabel({ title: 'Seed paper', relation: 'seed' }), 'Seed paper [种子]');
  const long = ui.nodeLabel({ title: 'A review of recent advances in robotic welding', relation: 'reference' });
  assert.equal(long, 'A review of recent…');
});

test('labelBudget：缩放档位越大预算越多，总览预算小于种子视图', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  assert.equal(ui.labelBudget(1, false), 30);
  assert.equal(ui.labelBudget(0.9, false), 30);
  assert.equal(ui.labelBudget(0.89, false), 14);
  assert.equal(ui.labelBudget(0.6, false), 14);
  assert.equal(ui.labelBudget(0.59, false), 8);
  assert.equal(ui.labelBudget(0.35, false), 8);
  assert.equal(ui.labelBudget(0.2, false), 4);
  assert.equal(ui.labelBudget(0.9, true), 40);
  assert.equal(ui.labelBudget(0.6, true), 16);
  assert.equal(ui.labelBudget(0.35, true), 8);
  assert.equal(ui.labelBudget(0.22, true), 4);
});

test('pickLabeledNodes：按 labelRank 取预算，alwaysIds 优先，孤立点（Infinity）不占名额', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  const nodes = [
    { id: 'a', labelRank: -5 },
    { id: 'b', labelRank: -2 },
    { id: 'c', labelRank: -9 },
    { id: 'iso', labelRank: Infinity }
  ];
  const two = ui.pickLabeledNodes(nodes, { budget: 2, alwaysIds: [] });
  assert.deepEqual([...two].sort(), ['a', 'c']);
  const withAlways = ui.pickLabeledNodes(nodes, { budget: 2, alwaysIds: ['b'] });
  assert.deepEqual([...withAlways].sort(), ['b', 'c']);
  const onlyAlways = ui.pickLabeledNodes(nodes, { budget: 1, alwaysIds: ['a'] });
  assert.deepEqual([...onlyAlways], ['a']);
  const none = ui.pickLabeledNodes(nodes, { budget: 4, alwaysIds: [] });
  assert.equal(none.has('iso'), false);
  assert.deepEqual([...none].sort(), ['a', 'b', 'c']);
});

test('graphSummary：连线被阈值隐藏时状态栏明说，时间轴与无边不追加', () => {
  const { UI } = cached;
  const graph = { nodes: new Array(108).fill(null), edges: [1, 2] };
  const seedHidden = uiWith(UI, { layout: { mode: 'force' }, edgesVisible: false });
  assert.equal(seedHidden.graphSummary(graph), '108 个节点，2 条边（连线已隐藏）');
  const seedShown = uiWith(UI, { layout: { mode: 'force' }, edgesVisible: true });
  assert.equal(seedShown.graphSummary(graph), '108 个节点，2 条边');
  const timeline = uiWith(UI, { layout: { mode: 'timeline' }, edgesVisible: false });
  assert.equal(timeline.graphSummary(graph), '108 个节点，2 条边');
  const noEdges = uiWith(UI, { layout: { mode: 'force' }, edgesVisible: false });
  assert.equal(noEdges.graphSummary({ nodes: [{}], edges: [] }), '1 个节点，0 条边');
});

test('onGraphKeyDown：Tab 归还焦点遍历，N / P 切换节点并居中，控件内不抢键', () => {
  const { UI } = cached;
  const nodes = [
    { id: 'a', x: 0, y: 0 },
    { id: 'b', x: 10, y: 20 },
    { id: 'c', x: -5, y: 5 }
  ];
  const ui = uiWith(UI, { layout: { nodes }, view: { k: 1, x: 0, y: 0 }, selectedId: 'a' });
  const picked = [];
  const views = [];
  ui.selectNode = id => { picked.push(id); ui.state.selectedId = id; };
  ui.setView = (x, y, k) => views.push([x, y, k]);
  const key = (k, targetTag) => {
    const evt = { key: k, target: { tagName: targetTag || 'svg' }, preventDefault() { evt.defaultPrevented = true; } };
    ui.onGraphKeyDown(evt);
    return evt;
  };

  const tab = key('Tab');
  assert.equal(tab.defaultPrevented, undefined, 'Tab 不得被画布拦截');
  assert.deepEqual(picked, []);

  const n = key('n');
  assert.equal(n.defaultPrevented, true);
  assert.deepEqual(picked, ['b']);
  assert.deepEqual(views[0], [390, 280, 1]);

  const p = key('P');
  assert.equal(p.defaultPrevented, true);
  assert.deepEqual(picked, ['b', 'a'], '选中 b 后按 P 应回到上一个节点 a');

  // 焦点在按钮/输入框上时不抢键（空间键、回车、Tab 都归控件自己）
  for (const tag of ['button', 'INPUT', 'select', 'textarea', 'summary', 'a']) {
    const evt = key('n', tag);
    assert.equal(evt.defaultPrevented, undefined, tag + ' 上不应处理快捷键');
  }
  assert.equal(picked.length, 2);
});

test('filterThresholdMeta：种子视图叫关联度并给定义，总览改叫连线强度', () => {
  const { UI } = cached;
  const seed = uiWith(UI, {}).filterThresholdMeta(false);
  assert.equal(seed.key, 'zg-filter-similarity');
  assert.equal(seed.fallback, '关联度');
  assert.ok(seed.tipKey && seed.tipFallback.length > 0);
  const overview = uiWith(UI, {}).filterThresholdMeta(true);
  assert.equal(overview.key, 'zg-filter-edge-strength');
  assert.equal(overview.fallback, '连线强度');
  assert.ok(overview.tipFallback.includes('100%'));
});

test('friendlyErrorText：业务提示原样保留，运行时异常与模块路径换成兜底句', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  assert.equal(ui.friendlyErrorText(new Error('该文献没有可用的参考文献或被引文献，无法构图'), '兜底'),
    '该文献没有可用的参考文献或被引文献，无法构图');
  assert.equal(ui.friendlyErrorText(new Error("Cannot read properties of undefined (reading 'x')"), '兜底'), '兜底');
  assert.equal(ui.friendlyErrorText(new Error('modules/layout-modes.js not loaded'), '兜底'), '兜底');
  assert.equal(ui.friendlyErrorText(new Error('缺少 DOM 节点 #forceHint'), '兜底'), '兜底');
  assert.equal(ui.friendlyErrorText('', '兜底'), '兜底');
  assert.equal(ui.friendlyErrorText(null, '兜底'), '兜底');
});

test('applyForcePanelUi：默认收起，点开才占行，确定性布局隐藏入口', () => {
  const { UI } = cached;
  const makeEl = () => ({
    hidden: true, disabled: false, textContent: '', attrs: {},
    classList: { toggled: {}, toggle(name, on) { this.toggled[name] = !!on; } },
    setAttribute(k, v) { this.attrs[k] = String(v); }
  });
  const els = { forcePanel: makeEl(), forcesToggle: makeEl() };
  const prevDoc = cached.ctx.document;
  cached.ctx.document = { getElementById: id => els[id] || null };
  try {
    const ui = uiWith(UI, { layoutMode: 'force', forcesOpen: false });
    ui.text = key => ({
      'zg-force-toggle': '布局参数', 'zg-force-toggle-collapse': '收起布局参数'
    }[key] || '');
    ui.applyForcePanelUi();
    assert.equal(els.forcePanel.hidden, true, '默认收起');
    assert.equal(els.forcesToggle.hidden, false);
    assert.equal(els.forcesToggle.attrs['aria-expanded'], 'false');
    assert.equal(els.forcesToggle.textContent, '布局参数');

    ui.state.forcesOpen = true;
    ui.applyForcePanelUi();
    assert.equal(els.forcePanel.hidden, false);
    assert.equal(els.forcesToggle.attrs['aria-expanded'], 'true');
    assert.equal(els.forcesToggle.textContent, '收起布局参数');

    ui.state.layoutMode = 'radial';
    ui.applyForcePanelUi();
    assert.equal(els.forcePanel.hidden, true, '确定性布局面板必须隐藏');
    assert.equal(els.forcesToggle.hidden, true, '确定性布局入口也必须隐藏');
    assert.equal(els.forcesToggle.disabled, true);
  }
  finally {
    if (prevDoc === undefined) delete cached.ctx.document;
    else cached.ctx.document = prevDoc;
  }
});
