/**
 * 交互式缩略图谱视图模块（modules/mini-graph.js）：从 item-pane.js 抽出的独立组件。
 *
 * 契约：
 *   - 只依赖 ZoteroGraphLayout（以及可选的 ZoteroGraphForce），不依赖 Zotero 单例与 item-pane；
 *   - item-pane.js 的 buildMiniGraphView 退化为薄委托，不再自带指针交互实现；
 *   - 选中 / 取消 / 打开 / 缩放 / 复位 / 销毁的行为与抽取前一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createDocument, findAll } from './helpers/pane-harness.mjs';
import { miniFixture } from './helpers/pane-fixtures.mjs';

const FILES = {
  layout: fileURLToPath(new URL('../modules/graph-layout.js', import.meta.url)),
  mini: fileURLToPath(new URL('../modules/mini-graph.js', import.meta.url)),
  pane: fileURLToPath(new URL('../modules/item-pane.js', import.meta.url))
};

function loadContext(files, globals) {
  const context = { console, setTimeout, clearTimeout, Zotero: { debug() {} } };
  vm.createContext(context);
  if (globals) Object.assign(context, globals);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  return context;
}

const loadMiniGraph = () => loadContext([FILES.layout, FILES.mini]).ZoteroGraphMiniGraph;

const nodeGroups = svg => findAll(svg, 'g').filter(g => (g.attrs.class || '').split(/\s+/).includes('zgp-node'));

test('mini-graph 模块独立可用：只依赖 graph-layout 就能建出交互视图', () => {
  const MiniGraph = loadMiniGraph();
  assert.equal(typeof MiniGraph.createView, 'function');
  const fixture = miniFixture();
  const view = MiniGraph.createView(createDocument(), fixture, fixture.levels, 300, 250, {});

  assert.equal(view.width, 300);
  assert.equal(view.height, 250);
  assert.equal(view.svg.attrs.class, 'zgp-svg');
  assert.equal(view.svg.attrs.viewBox, '0 0 300 250');
  assert.equal(view.nodes.length, fixture.nodes.length);
  assert.equal(view.edges.length, fixture.edges.length);
  assert.equal(nodeGroups(view.svg).length, fixture.nodes.length);
  assert.equal(findAll(view.svg, 'line').length, fixture.edges.length);
  for (const method of ['select', 'clearSelection', 'getSelected', 'openNode', 'zoomAt', 'resetView',
    'moveNodeTo', 'destroy', 'getView', 'getSimulation']) {
    assert.equal(typeof view[method], 'function', '控制器缺少方法 ' + method);
  }
});

test('mini-graph：单击只选中并回调 onSelect，双击打开，点空白取消选中', () => {
  const MiniGraph = loadMiniGraph();
  const events = [];
  const fixture = miniFixture();
  const view = MiniGraph.createView(createDocument(), fixture, fixture.levels, 300, 250, {
    onSelect: (node, rec) => events.push(['select', node.id, rec && rec.localLevel]),
    onClear: () => events.push(['clear']),
    onOpen: node => events.push(['open', node.id])
  });
  const target = nodeGroups(view.svg).find(g => g.attrs['data-node-id'] === 'n0');
  assert.ok(target, '缺少 n0 节点组');

  target.listeners.click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [['select', 'n0', 'missing']]);
  assert.equal(view.getSelected(), 'n0');

  target.listeners.dblclick[0]({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(events[1])), ['open', 'n0']);

  // 空白处按下再抬起（未移动）：视为点空白 → 取消选中
  view.svg.listeners.pointerdown[0]({ button: 0, clientX: 10, clientY: 10, target: view.svg });
  view.svg.listeners.pointerup[0]({ pointerId: 1 });
  assert.equal(view.getSelected(), null);
  assert.deepEqual(JSON.parse(JSON.stringify(events[2])), ['clear']);
});

test('mini-graph：缩放夹在 MIN_K–MAX_K 之间，resetView 复位视角', () => {
  const MiniGraph = loadMiniGraph();
  const fixture = miniFixture();
  const view = MiniGraph.createView(createDocument(), fixture, fixture.levels, 300, 250, {});
  assert.equal(MiniGraph.MIN_K, 0.5);
  assert.equal(MiniGraph.MAX_K, 4);

  view.zoomAt(100, 150, 125);
  assert.equal(view.getView().k, MiniGraph.MAX_K);
  view.zoomAt(0.0001, 0, 0);
  assert.equal(view.getView().k, MiniGraph.MIN_K);

  view.resetView();
  const after = view.getView();
  assert.equal(after.x, 0);
  assert.equal(after.y, 0);
  assert.equal(after.k, 1);
});

test('mini-graph：缺少 graph-layout 时报可读错误而不是静默画出错位的图', () => {
  const context = loadContext([FILES.mini]);
  assert.throws(
    () => context.ZoteroGraphMiniGraph.createView(createDocument(), miniFixture(), null, 300, 250, {}),
    /图形布局没能加载/
  );
});

test('item-pane.buildMiniGraphView 委托给 ZoteroGraphMiniGraph.createView，自身不再带指针交互实现', () => {
  const calls = [];
  const stub = { svg: { stub: true } };
  const context = loadContext([FILES.layout, FILES.pane], {
    ZoteroGraphMiniGraph: {
      createView(...args) { calls.push(args); return stub; }
    }
  });
  const Pane = context.ZoteroGraphItemPane;
  const doc = createDocument();
  const opts = { onOpen() {} };
  const returned = Pane.buildMiniGraphView(doc, { nodes: [], edges: [] }, new Map(), 320, 240, opts);
  assert.equal(returned, stub, '必须原样返回 createView 的控制器');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 6);
  assert.equal(calls[0][0], doc);
  assert.equal(calls[0][3], 320);
  assert.equal(calls[0][4], 240);
  assert.equal(calls[0][5], opts);

  const src = fs.readFileSync(FILES.pane, 'utf8');
  assert.ok(!/function onPointerMove\b/.test(src), '指针拖动实现应归 mini-graph 模块');
  assert.ok(!/function clientToSvg\b/.test(src), '坐标换算应归 mini-graph 模块');
  assert.ok(!/function scheduleTick\b/.test(src), 'rAF 调度应归 mini-graph 模块');
});

test('mini-graph 模块未加载时 buildMiniGraphView 抛可读错误', () => {
  const context = loadContext([FILES.layout, FILES.pane]);
  const Pane = context.ZoteroGraphItemPane;
  assert.throws(
    () => Pane.buildMiniGraphView(createDocument(), { nodes: [], edges: [] }, new Map(), 300, 250, {}),
    /图形视图没能加载/
  );
});
