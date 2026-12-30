/**
 * 边数阈值显隐回归（content/graph.js）。
 *
 * 规则：图里边数 <= edgeCountThreshold（默认 240）默认显示全部连线；
 * > 阈值默认隐藏全部连线，只能由工具栏「显示连线」手动强制显示。
 * 隐藏/显示切换只原地重写边层 path 的 d，不触发 render、不重排、不动选中。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadGraphUiModules } from './helpers/graph-modules.mjs';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));
const PREFIX = 'extensions.zotero-graph.';

function makeToggle() {
  return {
    checked: true,
    disabled: false,
    title: '',
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; }
  };
}

function load() {
  const prefs = {};
  const toggle = makeToggle();
  const document = {
    getElementById(id) { return id === 'showEdgesToggle' ? toggle : null; }
  };
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON,
    Zotero: {
      Prefs: { get(key) { return prefs[key]; } },
      debug() {}
    },
    document
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  loadGraphUiModules(context);
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  return { UI: context.ZoteroGraphUI, ctx: context, prefs, toggle };
}

const cached = load();
const uiWith = (UI, state) => Object.assign(Object.create(UI), { state });

function fakeLayer() {
  return {
    d: null,
    setAttribute(name, value) { if (name === 'd') this.d = value; }
  };
}

function fakePainter() {
  const layers = {
    sim: fakeLayer(),
    seed: fakeLayer(),
    highlight: fakeLayer(),
    cite: fakeLayer(),
    co: fakeLayer(),
    preview: fakeLayer()
  };
  return { layers, simEdges: [], seedEdges: [], citeEdges: [], coEdges: [], pathEdges: [], focus: {} };
}

const edge = (ax, ay, bx, by) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by } });
const dOf = list => list.map(e => 'M' + e.a.x.toFixed(2) + ' ' + e.a.y.toFixed(2)
  + 'L' + e.b.x.toFixed(2) + ' ' + e.b.y.toFixed(2)).join('');

test('edgeVisibilityFor：≤ 阈值默认显示，> 阈值默认隐藏，手动选择优先，阈值非法回落默认', () => {
  const ui = uiWith(cached.UI, {});
  assert.equal(cached.ctx.ZoteroGraphDefaultEdgeThreshold, 240);

  const atLimit = ui.edgeVisibilityFor(240, 240, null);
  assert.equal(atLimit.visible, true);
  assert.equal(atLimit.auto, true);
  assert.equal(atLimit.edgeCount, 240);
  assert.equal(atLimit.threshold, 240);

  const over = ui.edgeVisibilityFor(241, 240, null);
  assert.equal(over.visible, false);
  assert.equal(over.auto, false);

  const zero = ui.edgeVisibilityFor(0, 240, null);
  assert.equal(zero.visible, true);

  const forcedOn = ui.edgeVisibilityFor(5000, 240, true);
  assert.equal(forcedOn.visible, true);
  assert.equal(forcedOn.auto, false);

  const forcedOff = ui.edgeVisibilityFor(10, 240, false);
  assert.equal(forcedOff.visible, false);
  assert.equal(forcedOff.auto, true);

  const invalid = ui.edgeVisibilityFor(100, NaN, null);
  assert.equal(invalid.threshold, 240);
  assert.equal(invalid.visible, true);
  assert.equal(ui.edgeVisibilityFor(2, -5, null).threshold, 0);
  assert.equal(ui.edgeVisibilityFor(1, 0, null).visible, false);
});

test('applyEdgeVisibility：读取配置的 edgeCountThreshold 定默认，手动选择与时间轴优先', () => {
  const { UI, prefs, toggle } = cached;
  const ui = uiWith(UI, {
    scope: 'seed', layout: { mode: 'radial' }, edgesManual: null
  });
  const layout = { edges: new Array(241).fill(null) };

  prefs[PREFIX + 'edgeCountThreshold'] = 100;
  let info = ui.applyEdgeVisibility(layout, false);
  assert.equal(info.visible, false);
  assert.equal(ui.state.edgesVisible, false);
  assert.equal(ui.state.edgeCount, 241);
  assert.equal(ui.state.edgeThreshold, 100);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);

  // 调大阈值：不需要手动覆盖，默认恢复显示
  prefs[PREFIX + 'edgeCountThreshold'] = 300;
  info = ui.applyEdgeVisibility(layout, false);
  assert.equal(info.visible, true);
  assert.equal(toggle.checked, true);

  // 手动强制显示优先于阈值；时间轴不画连线，始终隐藏且禁用勾选框
  ui.state.edgesManual = true;
  prefs[PREFIX + 'edgeCountThreshold'] = 100;
  assert.equal(ui.applyEdgeVisibility(layout, false).visible, true);
  ui.state.layout = { edges: layout.edges, mode: 'timeline' };
  info = ui.applyEdgeVisibility(ui.state.layout, true);
  assert.equal(info.visible, true, '纯规则仍给出阈值结论（时间轴由 chartMode 覆盖）');
  assert.equal(ui.state.edgesVisible, false);
  assert.equal(toggle.disabled, true);

  // 无边图：勾选框禁用
  ui.state.edgesManual = null;
  ui.state.layout = { edges: [], mode: 'radial' };
  ui.applyEdgeVisibility(ui.state.layout, false);
  assert.equal(toggle.disabled, true);
  delete prefs[PREFIX + 'edgeCountThreshold'];
});

test('paintEdges：种子图隐藏全部基础边；显示时按类批量写 d；选中高亮保留', () => {
  const { UI } = cached;
  const sim = [edge(1, 2, 3, 4)];
  const seed = [edge(5, 6, 7, 8)];
  const path = [edge(9, 10, 11, 12)];
  const painter = fakePainter();
  painter.simEdges = sim;
  painter.seedEdges = seed;
  painter.pathEdges = path;
  const ui = uiWith(UI, { scope: 'seed', edgesVisible: false, painter });

  ui.paintEdges();
  assert.equal(painter.layers.sim.d, '');
  assert.equal(painter.layers.seed.d, '');
  assert.equal(painter.layers.highlight.d, dOf(path), '隐藏基础边时选中路径高亮仍保留');

  ui.state.edgesVisible = true;
  ui.paintEdges();
  assert.equal(painter.layers.sim.d, dOf(sim));
  assert.equal(painter.layers.seed.d, dOf(seed));
  assert.equal(painter.layers.highlight.d, dOf(path));
});

test('paintEdges：总览隐藏时只画焦点邻边，显示时画全部三类边', () => {
  const { UI } = cached;
  const coupling = [edge(1, 1, 2, 2)];
  const cite = [edge(3, 3, 4, 4)];
  const co = [edge(5, 5, 6, 6)];
  const focusCoupling = [edge(7, 7, 8, 8)];
  const focusCite = [edge(9, 9, 10, 10)];
  const painter = fakePainter();
  painter.simEdges = coupling;
  painter.citeEdges = cite;
  painter.coEdges = co;
  painter.focus = { coupling: focusCoupling, cite: focusCite, cocitation: [] };
  const ui = uiWith(UI, { scope: 'overview', edgesVisible: false, painter });

  ui.paintEdges();
  assert.equal(painter.layers.sim.d, dOf(focusCoupling));
  assert.equal(painter.layers.cite.d, dOf(focusCite));
  assert.equal(painter.layers.co.d, '');
  assert.equal(painter.layers.seed.d, '');

  ui.state.edgesVisible = true;
  ui.paintEdges();
  assert.equal(painter.layers.sim.d, dOf(coupling));
  assert.equal(painter.layers.cite.d, dOf(cite));
  assert.equal(painter.layers.co.d, dOf(co));
});

test('paintPreviewEdges：隐藏全部连线时手势预览边也清空，显示时按当前坐标重算', () => {
  const { UI } = cached;
  const preview = [edge(10, 20, 30, 40)];
  const painter = fakePainter();
  painter.previewEdges = preview;
  const ui = uiWith(UI, { scope: 'seed', edgesVisible: false, painter });

  ui.paintPreviewEdges();
  assert.equal(painter.layers.preview.d, '');
  ui.state.edgesVisible = true;
  ui.paintPreviewEdges();
  assert.equal(painter.layers.preview.d, dOf(preview));
});

test('setEdgesVisible：原地切换边层，不重新 render、不动布局与选中，状态栏回显条数', () => {
  const { UI } = cached;
  const sim = [edge(1, 1, 2, 2)];
  const painter = fakePainter();
  painter.simEdges = sim;
  const layout = { mode: 'radial', alpha: 0.42, nodes: [], edges: sim };
  const state = {
    scope: 'seed', layout, edgesVisible: false, edgesManual: null,
    edgeCount: 1, edgeThreshold: 240, selectedId: 'n1', painter
  };
  const ui = uiWith(UI, state);
  const statuses = [];
  ui.setStatus = msg => statuses.push(msg);
  ui.render = () => { throw new Error('切换边显隐不能触发 render()'); };

  ui.setEdgesVisible(true);
  assert.equal(state.edgesVisible, true);
  assert.equal(state.edgesManual, true);
  assert.equal(painter.layers.sim.d, dOf(sim));
  assert.equal(state.layout, layout);
  assert.equal(state.layout.alpha, 0.42);
  assert.equal(state.selectedId, 'n1');
  assert.match(statuses[0], /已显示全部连线（1 条）/);

  ui.setEdgesVisible(false);
  assert.equal(state.edgesVisible, false);
  assert.equal(state.edgesManual, false);
  assert.equal(painter.layers.sim.d, '');
  assert.equal(state.layout.alpha, 0.42);
  assert.equal(state.selectedId, 'n1');
  assert.match(statuses[1], /已隐藏全部连线（1 条）/);
});

test('edgeNoticeFor：超阈值被隐藏才提示，手动显示/无边/时间轴都不提示', () => {
  const { UI } = cached;
  const ui = uiWith(UI, {});
  assert.equal(ui.edgeNoticeFor({ edgeCount: 399, visible: false }, false).show, true);
  assert.equal(ui.edgeNoticeFor({ edgeCount: 399, visible: true }, false).show, false);
  assert.equal(ui.edgeNoticeFor({ edgeCount: 0, visible: false }, false).show, false);
  assert.equal(ui.edgeNoticeFor({ edgeCount: 399, visible: false }, true).show, false);
});
