/**
 * 总览力导向预算与覆盖面板行回归（content/graph.js）。
 *
 * 1) 预算按「本轮续算」计时：初次布局截停后，拖动/调参重新拉起循环必须重置
 *    起点并继续推进，不能被旧起点一帧秒杀。
 * 2) 截停提示用固定 key 就地更新：反复续算截停只能留一行，不能把面板刷满。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const bundleFile = fileURLToPath(new URL('../modules/d3-force.bundle.js', import.meta.url));
const forceFile = fileURLToPath(new URL('../modules/force-layout.js', import.meta.url));
const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));
const RealDate = Date;

function makeLines() {
  return {
    children: [],
    querySelector(selector) {
      const m = /^\[data-overview-line="(.+)"\]$/.exec(selector);
      if (!m) return null;
      return this.children.find(c => c.attrs['data-overview-line'] === m[1]) || null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    }
  };
}

function makeHarness(initialNow) {
  let now = initialNow;
  const lines = makeLines();
  const rafQueue = new Map();
  let rafId = 1;
  class FakeDate extends RealDate {
    static now() { return now; }
  }
  const document = {
    getElementById(id) { return id === 'overviewLines' ? lines : null; },
    createElement() {
      return {
        className: '',
        textContent: '',
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = v; }
      };
    }
  };
  const context = {
    console, Math, Date: FakeDate, Map, Set, Number, String, Object, Array, JSON, Float64Array,
    Infinity, NaN, isFinite, parseInt, parseFloat,
    performance: { now: () => now },
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {},
    requestAnimationFrame(cb) {
      const id = rafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    document,
    Zotero: { debug() {}, Prefs: { get() { return undefined; } } }
  };
  vm.createContext(context);
  for (const file of [bundleFile, forceFile, styleFile, uiFile]) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  // 力引擎桩：永不收敛，只累计迭代数，由测试控制时间与预算
  let tickCount = 0;
  context.ZoteroGraphForce.tick = (layout) => {
    tickCount++;
    layout.iterations = (layout.iterations || 0) + 1;
    return { moved: 1 };
  };
  context.ZoteroGraphForce.shouldStop = () => false;
  context.ZoteroGraphForce.wakeDrag = () => {};

  const layout = {
    nodes: [{ id: 'a', x: 0, y: 0 }],
    edges: [],
    config: { alphaMin: 0.02, quietRounds: 3 },
    deterministic: false,
    alpha: 1,
    iterations: 0
  };
  const state = {
    scope: 'overview',
    timer: null,
    layoutBudgetStart: 0,
    layoutTick: null,
    pendingFit: false,
    drag: null,
    edgeLod: false,
    layout
  };
  const ui = Object.assign(Object.create(context.ZoteroGraphUI), { state });
  ui.paintLayout = () => {};
  ui.textf = (key, args) => key + ':' + JSON.stringify(args);

  const flushOne = () => {
    const first = rafQueue.entries().next().value;
    if (!first) return false;
    rafQueue.delete(first[0]);
    first[1]();
    return true;
  };
  return {
    ui, state, layout, lines, rafQueue, flushOne,
    setNow(value) { now = value; },
    now() { return now; },
    tickCount() { return tickCount; }
  };
}

test('预算截停后拖动/调参续算重置计时并继续推进，不被旧起点一帧秒杀', () => {
  const h = makeHarness(1000);
  h.ui.startForceLoop(h.layout);
  assert.equal(h.tickCount(), 1, 'startForceLoop 同步跑第一帧');
  assert.equal(h.rafQueue.size, 1);
  assert.equal(h.lines.children.length, 0);

  // 初始布局超过预算 -> 截停 + 一行提示
  h.setNow(1000 + 3001);
  h.flushOne();
  assert.equal(h.lines.children.length, 1);
  assert.match(h.lines.children[0].textContent, /^zg-overview-force-budget:/);
  assert.equal(h.rafQueue.size, 0, '截停后不再排帧');
  assert.equal(h.state.timer, null);

  // 调参续算：重置本轮起点，1000ms 后仍在预算内，继续推进
  h.setNow(1000 + 5000);
  h.ui.reheat(0.9);
  assert.equal(h.state.layoutBudgetStart, 6000, '重新拉起循环要重置墙钟起点');
  assert.equal(h.rafQueue.size, 1);
  h.setNow(6000 + 1000);
  h.flushOne();
  assert.equal(h.rafQueue.size, 1, '续算 1s 时不应被上一轮的预算截停');
  assert.equal(h.lines.children.length, 1);
  assert.equal(h.state.timer !== null, true);

  // 续算也超预算：再次截停，但同一 key 只更新那一行
  h.setNow(6000 + 3001);
  h.flushOne();
  assert.equal(h.rafQueue.size, 0);
  assert.equal(h.lines.children.length, 1, '同一 key 的提示必须就地更新，不能堆叠');
  assert.match(h.lines.children[0].textContent, /3001/);
});

test('拖拽期间不截停，松手后获得新一轮完整预算', () => {
  const h = makeHarness(10000);
  h.ui.startForceLoop(h.layout);
  assert.equal(h.state.layoutBudgetStart, 10000);
  // 模拟循环已经 quiet 停住（没有挂起帧），拖动时由 wakeNodeDrag 重新拉起
  h.rafQueue.clear();
  h.state.timer = null;

  // 拖动开始：wakeNodeDrag 拉起循环并重置起点
  h.setNow(20000);
  h.state.drag = { type: 'node', node: h.layout.nodes[0] };
  h.ui.wakeNodeDrag();
  assert.equal(h.state.layoutBudgetStart, 20000);

  // 拖动持续超过预算：dragging=true 时不截停
  h.setNow(20000 + 5000);
  h.flushOne();
  assert.equal(h.state.timer !== null, true, '拖拽中力循环应持续调度');
  assert.equal(h.lines.children.length, 0, '拖拽中不应报预算截停');
  assert.equal(h.layout.dragging, true);

  // 松手：从松手时刻重新计时，冷却阶段不被拖动时长拖累
  h.state.drag = null;
  h.setNow(26000);
  h.ui.finishNodeDrag();
  assert.equal(h.state.layoutBudgetStart, 26000);
  h.setNow(26000 + 1000);
  h.flushOne();
  assert.equal(h.state.timer !== null, true, '松手 1s 时仍在预算内，继续冷却');
  assert.equal(h.lines.children.length, 0);

  h.setNow(26000 + 3001);
  h.flushOne();
  assert.equal(h.state.timer, null);
  assert.equal(h.lines.children.length, 1);
});

test('appendOverviewLine：带 key 就地更新，不带 key 保持追加', () => {
  const h = makeHarness(1000);
  h.ui.appendOverviewLine('first', 'zg-overview-warn');
  h.ui.appendOverviewLine('second', 'zg-overview-warn');
  assert.equal(h.lines.children.length, 2);

  h.ui.appendOverviewLine('budget 1', 'zg-overview-warn', 'force-budget');
  assert.equal(h.lines.children.length, 3);
  assert.equal(h.lines.children[2].attrs['data-overview-line'], 'force-budget');

  h.ui.appendOverviewLine('budget 2', 'zg-overview-warn', 'force-budget');
  assert.equal(h.lines.children.length, 3, '同 key 不新增行');
  assert.equal(h.lines.children[2].textContent, 'budget 2');
  assert.equal(h.lines.children[2].className, 'zg-overview-line zg-overview-warn');
});
