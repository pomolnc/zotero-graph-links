/**
 * 时间轴（年表散点图）SVG 构建模块（modules/graph-timeline-paint.js）：从 content/graph.js 的
 * paintTimelineChart 抽出。几何全部来自 layout.timeline，模块只负责建 DOM 与文案兜底。
 *
 * 覆盖：背景层（网格/刻度/年份文字/轴线/纵轴说明/未知年份面板）插到所有点之前，
 * 标注层（引线在下、标签在上）追加到末尾并回传 id → 标注组映射，缺文案时的中文兜底，
 * 以及 ZoteroGraphUI.paintTimelineChart 的薄委托。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const paintFile = fileURLToPath(new URL('../modules/graph-timeline-paint.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function makeDom() {
  function el(tag, ns) {
    return {
      tag, ns, attrs: {}, children: [], textContent: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      appendChild(child) { this.children.push(child); return child; },
      insertBefore(child, ref) {
        const i = ref ? this.children.indexOf(ref) : -1;
        if (i < 0) this.children.push(child);
        else this.children.splice(i, 0, child);
        return child;
      },
      get firstChild() { return this.children[0] || null; }
    };
  }
  return { createElementNS: (ns, tag) => el(tag, ns), el };
}

function loadPaint() {
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(paintFile, 'utf8'), context, { filename: paintFile });
  return context.ZoteroGraphTimelinePaint;
}

const Paint = loadPaint();

function fixture() {
  const tl = {
    plot: { left: 20, right: 380, top: 10 },
    axisY: 200,
    ticks: [
      { year: 2010, x: 50, labeled: true },
      { year: 2012, x: 90, labeled: false }
    ],
    caption: { x: 200, y: 220 },
    unknown: { x: 10, y: 20, width: 100, height: 80, titleX: 60, titleY: 40, count: 3 },
    callouts: [
      { id: 'n1', x: 100, y: 50, width: 60, label: 'Key Paper',
        leader: { x1: 100, y1: 60, x2: 100, y2: 50 } }
    ]
  };
  return tl;
}

test('paint：背景层插在点之前、标注层追加在末尾，几何与文案逐项对齐', () => {
  const dom = makeDom();
  const viewport = dom.el('g');
  const points = { tag: 'points' };
  viewport.appendChild(points);

  const result = Paint.paint(dom, viewport, fixture(), {
    text: key => ({ 'zg-timeline-axis-note': '轴说明', 'zg-timeline-unknown': '未知' }[key] || ''),
    textf: (key, args) => (key === 'zg-timeline-unknown-count' ? '年份未知 ' + args.count : '')
  });
  assert.ok(result);
  assert.equal(viewport.children.length, 3);
  assert.equal(viewport.children[0], result.chart, '背景层必须在点层之前');
  assert.equal(viewport.children[1], points);
  assert.equal(viewport.children[2].attrs.class, 'zg-tl-callouts');
  assert.equal(result.chart.attrs.class, 'zg-tl-chart');
  assert.equal(result.chart.ns, 'http://www.w3.org/2000/svg');

  const chart = result.chart.children;
  assert.deepEqual(Array.from(chart).map(c => c.tag),
    ['line', 'line', 'text', 'line', 'line', 'text', 'rect', 'text']);
  assert.deepEqual({ ...chart[0].attrs }, {
    class: 'zg-tl-grid', x1: '50.00', y1: '10.00', x2: '50.00', y2: '200.00'
  });
  assert.deepEqual({ ...chart[1].attrs }, {
    class: 'zg-tl-tick major', x1: '50.00', y1: '200.00', x2: '50.00', y2: '205.00'
  });
  assert.equal(chart[2].textContent, '2010');
  assert.deepEqual({ ...chart[2].attrs }, {
    class: 'zg-tl-tick-label', x: '50.00', y: '217.00', 'text-anchor': 'middle'
  });
  assert.deepEqual({ ...chart[3].attrs }, {
    class: 'zg-tl-tick', x1: '90.00', y1: '200.00', x2: '90.00', y2: '203.00'
  });
  assert.deepEqual({ ...chart[4].attrs }, {
    class: 'zg-tl-axis', x1: '20.00', y1: '200.00', x2: '380.00', y2: '200.00'
  });
  assert.equal(chart[5].textContent, '轴说明');
  assert.deepEqual({ ...chart[5].attrs }, { class: 'zg-tl-axis-note', x: '200.00', y: '220.00' });
  assert.deepEqual({ ...chart[6].attrs }, {
    class: 'zg-tl-unknown-panel', x: '10.00', y: '20.00',
    width: '100.00', height: '80.00', rx: '8'
  });
  assert.equal(chart[7].textContent, '年份未知 3');
  assert.deepEqual({ ...chart[7].attrs }, { class: 'zg-tl-unknown-title', x: '60.00', y: '40.00' });

  const callouts = viewport.children[2];
  assert.equal(callouts.children.length, 2);
  const leaderLayer = callouts.children[0];
  const labelLayer = callouts.children[1];
  assert.equal(leaderLayer.attrs.class, 'zg-tl-leaders');
  assert.equal(labelLayer.attrs.class, 'zg-tl-labels');
  assert.deepEqual({ ...leaderLayer.children[0].attrs }, {
    class: 'zg-tl-leader', x1: '100.00', y1: '60.00', x2: '100.00', y2: '50.00'
  });
  const group = labelLayer.children[0];
  assert.equal(group.attrs.class, 'zg-tl-callout');
  assert.deepEqual({ ...group.children[0].attrs }, {
    class: 'zg-tl-label-bg', x: '72.00', y: '37.00', width: '56.00', height: '17', rx: '3'
  });
  assert.equal(group.children[1].textContent, 'Key Paper');
  assert.deepEqual({ ...group.children[1].attrs }, {
    class: 'zg-tl-label', x: '100.00', y: '50.00', 'text-anchor': 'middle'
  });
  assert.equal(result.callouts.get('n1'), group);
});

test('paint：缺文案时轴说明与未知年份标题用中文兜底', () => {
  const dom = makeDom();
  const viewport = dom.el('g');
  const result = Paint.paint(dom, viewport, fixture(), {
    text: () => '',
    textf: () => ''
  });
  const chart = result.chart.children;
  assert.equal(chart[5].textContent, '纵轴：同一年从下往上堆，每点 1 篇，堆得越高该年文献越多');
  assert.equal(chart[7].textContent, '年份未知 · 3');
});

test('paint：无刻度/无说明/无未知区/无标注时只建轴线与空层；缺 tl 或 viewport 返回 null', () => {
  const dom = makeDom();
  const viewport = dom.el('g');
  const result = Paint.paint(dom, viewport, {
    plot: { left: 0, right: 10, top: 0 }, axisY: 5, ticks: [], callouts: []
  }, { text: () => '', textf: () => '' });
  assert.equal(result.chart.children.length, 1);
  assert.equal(result.chart.children[0].attrs.class, 'zg-tl-axis');
  assert.equal(viewport.children.length, 2);
  assert.equal(result.callouts.size, 0);

  assert.equal(Paint.paint(dom, viewport, null, {}), null);
  assert.equal(Paint.paint(dom, null, fixture(), {}), null);
});

test('ZoteroGraphUI.paintTimelineChart 委托给模块并写回 timelineCallouts', () => {
  const dom = makeDom();
  const viewport = dom.el('g');
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON,
    document: dom
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(paintFile, 'utf8'), context, { filename: paintFile });
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  const ui = Object.assign(Object.create(context.ZoteroGraphUI), {
    state: { viewport, timelineCallouts: null, l10n: null }
  });
  ui.paintTimelineChart({ timeline: fixture(), mode: 'timeline' });
  assert.equal(viewport.children[0].attrs.class, 'zg-tl-chart');
  assert.equal(viewport.children[1].attrs.class, 'zg-tl-callouts');
  assert.equal(ui.state.timelineCallouts.get('n1').children[1].textContent, 'Key Paper');
  // 无 timeline 时不动 state
  ui.state.timelineCallouts = null;
  ui.paintTimelineChart({ mode: 'force' });
  assert.equal(ui.state.timelineCallouts, null);
});
