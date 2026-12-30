/**
 * 边 LOD 预览与 makeLayout 大图配置回归（content/graph.js）。
 *
 * 1) 预览边不能烘焙在 render 的初始坐标上：开启 LOD 时必须按节点当前坐标重算，
 *    布局推进（拖拽）期间也要刷新，否则缩放时会出现一簇与节点脱节的“幽灵边”。
 * 2) 大种子图（节点数 ≥ LARGE_MIN_NODES）改用大图受力档；小图保持默认档。
 * 3) 从确定性布局切回力导向时，续算坐标先平移到力场中心。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadGraphUiModules } from './helpers/graph-modules.mjs';

const bundleFile = fileURLToPath(new URL('../modules/d3-force.bundle.js', import.meta.url));
const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function load() {
  const toggles = [];
  const document = {
    getElementById() {
      return {
        classList: {
          toggle(name, on) {
            toggles.push([name, !!on]);
          }
        }
      };
    }
  };
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON, Float64Array,
    Infinity, NaN, isFinite, parseInt, parseFloat,
    performance: { now: () => Date.now() },
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    document
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(bundleFile, 'utf8'), context, { filename: bundleFile });
  vm.runInContext(fs.readFileSync(forceFile, 'utf8'), context, { filename: forceFile });
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  loadGraphUiModules(context);
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  return { UI: context.ZoteroGraphUI, Force: context.ZoteroGraphForce, toggles };
}

const cached = load();
const uiWith = (UI, state) => Object.assign(Object.create(UI), { state });

test('边 LOD 开启时按节点当前坐标重算预览边，不沿用 render 时的旧坐标', () => {
  const { UI, toggles } = cached;
  const preview = {
    d: null,
    setAttribute(name, value) {
      if (name === 'd') this.d = value;
    }
  };
  const painter = {
    layers: { preview },
    previewEdges: [{ a: { x: 10, y: 20 }, b: { x: 30, y: 40 } }]
  };
  const state = { edgeLod: false, painter };
  const ui = uiWith(UI, state);
  // 模拟 render 之后物理把节点搬走（旧实现里 preview.d 仍是 10,20 / 30,40）
  painter.previewEdges[0].a.x = 300;
  painter.previewEdges[0].a.y = 400;
  painter.previewEdges[0].b.x = 500;
  painter.previewEdges[0].b.y = 600;

  ui.setEdgeLod(true);
  assert.equal(preview.d, 'M300.00 400.00L500.00 600.00');
  assert.equal(state.edgeLod, true);
  assert.deepEqual(toggles[toggles.length - 1], ['zg-edge-lod', true]);

  ui.setEdgeLod(false);
  assert.equal(state.edgeLod, false);
  assert.deepEqual(toggles[toggles.length - 1], ['zg-edge-lod', false]);
});

test('布局推进且 LOD 开启时，预览边随节点坐标刷新', () => {
  const { UI } = cached;
  const preview = {
    d: null,
    setAttribute(name, value) {
      if (name === 'd') this.d = value;
    }
  };
  const noop = { setAttribute() {} };
  const edge = { a: { x: 10, y: 10 }, b: { x: 20, y: 20 } };
  const painter = {
    layers: { sim: noop, seed: noop, highlight: noop, preview },
    simEdges: [], seedEdges: [], pathEdges: [], previewEdges: [edge]
  };
  const state = { scope: 'seed', edgeLod: true, painter, layout: { nodes: [] } };
  const ui = uiWith(UI, state);
  ui.paintLayout(true);
  assert.equal(preview.d, 'M10.00 10.00L20.00 20.00');
  edge.a.x = 150;
  edge.a.y = 160;
  edge.b.x = 250;
  edge.b.y = 260;
  ui.paintLayout(true);
  assert.equal(preview.d, 'M150.00 160.00L250.00 260.00');
  // LOD 关闭时不更新预览层（全量边层已经是最新）
  state.edgeLod = false;
  preview.d = 'stale';
  ui.paintLayout(true);
  assert.equal(preview.d, 'stale');
});

test('makeLayout：大种子图用大图受力档，小图保持默认档', () => {
  const { UI, Force } = cached;
  const make = count => {
    const nodes = [];
    for (let i = 0; i < count; i++) nodes.push({ id: 'N' + i, title: 'Paper ' + i });
    const ui = uiWith(UI, {
      layoutMode: 'force', scope: 'seed', overviewCenterId: null,
      force: { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
      layoutResume: null
    });
    return ui.makeLayout({ nodes, edges: [] }, new Map());
  };
  const small = make(60);
  assert.equal(small.config.gravity, Force.DEFAULTS.gravity);
  assert.equal(small.config.chargeFactor, Force.DEFAULTS.chargeFactor);
  const large = make(Force.LARGE_MIN_NODES);
  assert.equal(large.config.gravity, Force.LARGE_DEFAULTS.gravity);
  assert.equal(large.config.chargeFactor, Force.LARGE_DEFAULTS.chargeFactor);
  assert.ok(large.nodes.length === Force.LARGE_MIN_NODES);
});

test('makeLayout：从确定性布局续算的坐标会先平移到力场中心', () => {
  const { UI, Force } = cached;
  const resume = [];
  for (let i = 0; i < 5; i++) resume.push({ id: 'N' + i, x: i * 10, y: i * 5 });
  const nodes = resume.map(p => ({ id: p.id, title: p.id }));
  const ui = uiWith(UI, {
    layoutMode: 'force', scope: 'seed', overviewCenterId: null,
    force: { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
    layoutResume: resume
  });
  const layout = ui.makeLayout({ nodes, edges: [] }, new Map());
  const world = Force.worldSize(5);
  const xs = layout.nodes.map(n => n.x);
  const ys = layout.nodes.map(n => n.y);
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - world.width / 2) < 1e-6,
    '横向没有对齐力场中心');
  assert.ok(Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - world.height / 2) < 1e-6,
    '纵向没有对齐力场中心');
  // 相对间距不变（只平移不缩放）
  assert.ok(Math.abs((xs[4] - xs[0]) - 40) < 1e-6);
  assert.ok(Math.abs((ys[4] - ys[0]) - 20) < 1e-6);
  assert.equal(ui.state.layoutResume, null, '续算坐标只能用一次');
});
