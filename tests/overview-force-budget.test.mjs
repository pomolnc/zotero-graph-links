/**
 * 总览力导向预算与通知 toast 回归（content/graph.js）。
 *
 * 1) 预算按「本轮续算」计时：初次布局截停后，拖动/调参重新拉起循环必须重置
 *    起点并继续推进，不能被旧起点一帧秒杀。
 * 2) 循环进行中反复调参（滑块 input 事件会一直 reheat）也必须重置起点：
 *    旧实现只在循环停下时重置，连续拖滑块时不重置 alpha/墙钟，3s 后误报未收敛。
 * 3) 通知统一走右下角 toast：带 key 就地更新、6s 自动消失、可点 × 关闭，不往工具栏塞行。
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

function makeElement(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    textContent: '',
    attrs: {},
    children: [],
    parentNode: null,
    listeners: {},
    get firstChild() { return this.children[0] || null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      if (child.parentNode === this) child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    },
    querySelector(selector) {
      const attr = /^\[([\w-]+)="(.+)"\]$/.exec(selector);
      for (const child of this.children) {
        if (attr && child.getAttribute(attr[1]) === attr[2]) return child;
        if (selector.charAt(0) === '.') {
          const cls = selector.slice(1);
          if ((' ' + child.className + ' ').includes(' ' + cls + ' ')) return child;
        }
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }
  };
  return el;
}

function toastText(toast) {
  const span = toast.querySelector('.zg-toast-text');
  return span ? span.textContent : toast.textContent;
}

function makeHarness(initialNow) {
  let now = initialNow;
  const toastHost = makeElement('div');
  const detailLines = makeElement('div');
  const rafQueue = new Map();
  let rafId = 1;
  const timers = new Map();
  let timerSeq = 1;
  class FakeDate extends RealDate {
    static now() { return now; }
  }
  const document = {
    getElementById(id) {
      if (id === 'toastHost') return toastHost;
      if (id === 'overviewDetailLines') return detailLines;
      return null;
    },
    createElement(tag) { return makeElement(tag); }
  };
  const context = {
    console, Math, Date: FakeDate, Map, Set, Number, String, Object, Array, JSON, Float64Array,
    Infinity, NaN, isFinite, parseInt, parseFloat,
    performance: { now: () => now },
    setTimeout(fn, ms) {
      const id = timerSeq++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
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
    layoutBudgetIterStart: 0,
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
    ui, state, layout, toastHost, detailLines, rafQueue, timers, flushOne,
    setNow(value) { now = value; },
    now() { return now; },
    tickCount() { return tickCount; },
    pendingTimers() { return timers.size; },
    timerDelays() { return Array.from(timers.values()).map(item => item.ms); },
    flushTimers() {
      for (const [id, item] of Array.from(timers.entries())) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        item.fn();
      }
    }
  };
}

test('预算截停后拖动/调参续算重置计时并继续推进，不被旧起点一帧秒杀', () => {
  const h = makeHarness(1000);
  h.ui.startForceLoop(h.layout);
  assert.equal(h.tickCount(), 1, 'startForceLoop 同步跑第一帧');
  assert.equal(h.rafQueue.size, 1);
  assert.equal(h.toastHost.children.length, 0);

  // 初始布局超过预算 -> 截停 + 右下角一条 toast
  h.setNow(1000 + 3001);
  h.flushOne();
  assert.equal(h.toastHost.children.length, 1);
  assert.match(toastText(h.toastHost.children[0]), /^zg-overview-force-budget:/);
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
  assert.equal(h.toastHost.children.length, 1);
  assert.equal(h.state.timer !== null, true);

  // 续算也超预算：再次截停，但同一 key 只更新那条 toast
  h.setNow(6000 + 3001);
  h.flushOne();
  assert.equal(h.rafQueue.size, 0);
  assert.equal(h.toastHost.children.length, 1, '同一 key 的通知必须就地更新，不能堆叠');
  assert.match(toastText(h.toastHost.children[0]), /3001/);
  assert.equal(h.pendingTimers(), 1, '同一 toast 重新计时只保留一个定时器');
});

test('循环进行中连续调参（滑块 input 反复 reheat）重置本轮起点，不误报未收敛', () => {
  const h = makeHarness(1000);
  h.ui.startForceLoop(h.layout);
  assert.equal(h.state.layoutBudgetStart, 1000);
  assert.equal(h.rafQueue.size, 1);

  // 第一次调参发生在预算已经超时之后，但循环还在跑（timer 非空）
  h.setNow(4000);
  h.ui.reheat(0.9);
  assert.equal(h.state.layoutBudgetStart, 4000, '循环运行中 reheat 也要把本轮起点挪到现在');
  assert.equal(h.rafQueue.size, 1, '已有 rAF 时不重复排帧');
  h.flushOne();
  assert.equal(h.toastHost.children.length, 0, '调参后不应按旧起点立刻误报未收敛');

  // 继续拖滑块：再次 reheat，再把起点顺延
  h.setNow(6500);
  h.ui.reheat(0.9);
  assert.equal(h.state.layoutBudgetStart, 6500);
  h.flushOne();
  assert.equal(h.toastHost.children.length, 0, '连续调参期间一直不算超预算');

  // 停止调参后从最后一次调参起算：1s 内不截停，超过 3s 才截停
  h.setNow(6500 + 1000);
  h.flushOne();
  assert.equal(h.rafQueue.size, 1);
  assert.equal(h.toastHost.children.length, 0);

  h.setNow(6500 + 3001);
  h.flushOne();
  assert.equal(h.rafQueue.size, 0);
  assert.equal(h.toastHost.children.length, 1);
  assert.match(toastText(h.toastHost.children[0]), /zg-overview-force-budget:/);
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
  assert.equal(h.toastHost.children.length, 0, '拖拽中不应报预算截停');
  assert.equal(h.layout.dragging, true);

  // 松手：从松手时刻重新计时，冷却阶段不被拖动时长拖累
  h.state.drag = null;
  h.setNow(26000);
  h.ui.finishNodeDrag();
  assert.equal(h.state.layoutBudgetStart, 26000);
  h.setNow(26000 + 1000);
  h.flushOne();
  assert.equal(h.state.timer !== null, true, '松手 1s 时仍在预算内，继续冷却');
  assert.equal(h.toastHost.children.length, 0);

  h.setNow(26000 + 3001);
  h.flushOne();
  assert.equal(h.state.timer, null);
  assert.equal(h.toastHost.children.length, 1);
});

test('showToast：带 key 就地更新，不带 key 追加，默认 6s 定时消失', () => {
  const h = makeHarness(1000);
  h.ui.showToast('first', { key: 'a' });
  h.ui.showToast('second', { key: 'b' });
  assert.equal(h.toastHost.children.length, 2);
  assert.equal(h.timerDelays().every(ms => ms === 6000), true, '默认 6s 自动消失');

  h.ui.showToast('budget 1', { key: 'force-budget' });
  assert.equal(h.toastHost.children.length, 3);
  assert.equal(h.toastHost.children[2].getAttribute('data-toast-key'), 'force-budget');
  assert.equal(h.toastHost.children[2].className, 'zg-toast zg-toast-warn');

  h.ui.showToast('budget 2', { key: 'force-budget' });
  assert.equal(h.toastHost.children.length, 3, '同 key 不新增 toast');
  assert.equal(toastText(h.toastHost.children[2]), 'budget 2');
  assert.equal(h.pendingTimers(), 3, '同 key 重新计时，不叠加定时器');

  h.ui.showToast('plain 1');
  h.ui.showToast('plain 2');
  assert.equal(h.toastHost.children.length, 5, '没有 key 的通知保持追加');
  assert.equal(h.toastHost.children[3].getAttribute('data-toast-key'), null);
  assert.equal(toastText(h.toastHost.children[4]), 'plain 2');

  h.flushTimers();
  assert.equal(h.toastHost.children.length, 0, '到点后全部自动消失');
});

test('showToast 的 × 按钮可立即关闭，并清掉对应定时器', () => {
  const h = makeHarness(1000);
  const toast = h.ui.showToast('dismiss me', { key: 'k' });
  assert.equal(h.pendingTimers(), 1);
  const close = toast.querySelector('.zg-toast-close');
  assert.ok(close, 'toast 带关闭按钮');
  close.listeners.click[0]();
  assert.equal(h.toastHost.children.length, 0);
  assert.equal(h.pendingTimers(), 0, '手动关闭后定时器一并清掉');
});

test('updateCoverage：警示改为右下角 toast 并留档在统计详情，按前缀清理不误伤预算提示', () => {
  const h = makeHarness(1000);
  h.ui.showToast('budget', { key: 'force-budget' });
  const coverage = {
    kept: 1,
    truncated: { total: 3, dropped: 1, droppedFetched: 1, droppedUnfetched: 0 },
    fetched: 1,
    unfetched: 2,
    hiddenUnfetched: 0,
    isolated: 0,
    conflictRecords: 2,
    edges: { cite: 0, coupling: 0, cocitation: 0 },
    mutual: 0,
    oneSided: 0,
    recordsOutside: 0,
    recordsAmbiguous: 0,
    broken: 0,
    recordsUnresolved: 0,
    recovered: 0,
    revalidated: 0,
    snapshotReused: 0
  };
  h.ui.updateCoverage({ coverage });
  const keys = h.toastHost.children.map(t => t.getAttribute('data-toast-key'));
  assert.deepEqual(keys, ['force-budget', 'overview-truncated', 'overview-conflicts']);
  assert.match(toastText(h.toastHost.children[1]), /^zg-overview-truncated:/);
  assert.match(toastText(h.toastHost.children[2]), /^zg-overview-conflicts:/);
  const detailText = h.detailLines.children.map(c => c.textContent).join('\n');
  assert.match(detailText, /zg-overview-truncated:/, '统计详情保留截断结论');
  assert.match(detailText, /zg-overview-conflicts:/, '统计详情保留冲突结论');

  // 重算后冲突消失：只清 overview- 前缀，预算提示保留
  h.ui.updateCoverage({ coverage: { ...coverage, conflictRecords: 0 } });
  const keys2 = h.toastHost.children.map(t => t.getAttribute('data-toast-key'));
  assert.deepEqual(keys2, ['force-budget', 'overview-truncated']);
  assert.equal(h.detailLines.children.some(c => /zg-overview-conflicts:/.test(c.textContent)), false);
});
