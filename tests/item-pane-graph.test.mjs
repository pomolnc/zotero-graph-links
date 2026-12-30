import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  loadItemPane, createDocument, toJSON, findAll, rowGroups, seedGroup, childOf, renderMini, miniView
} from './helpers/pane-harness.mjs';
import { listCases, miniFixture, refs20, cits8, makeRecord, SEED_TITLE } from './helpers/pane-fixtures.mjs';

const Pane = loadItemPane();
const doc = () => createDocument();
const golden = JSON.parse(
  fs.readFileSync(fileURLToPath(new URL('./fixtures/item-pane-svg.json', import.meta.url)), 'utf8'));

const build = (width, refs, cits, seed = SEED_TITLE) =>
  Pane.buildNetworkSvg(doc(), seed, refs, cits, width);

const rowsOf = svg => rowGroups(svg);
const dirOf = svg => rowsOf(svg).map(g => (/zgp-ref/.test(g.attrs.class) ? 'out' : 'in'));

// ── 列表布局：画布与高度 ─────────────────────────────────────────────

test('list viewBox equals the measured panel width and carries no height attribute', () => {
  for (const width of [300, 500]) {
    const svg = build(width, refs20(), cits8());
    assert.equal(svg.attrs.viewBox, '0 0 ' + width + ' 339');
    assert.equal(svg.attrs.width, '100%');
    // 写了 height 就等于把缩放比钉死，字号会跟着面板宽度失真
    assert.equal(svg.getAttribute('height'), null);
  }
});

test('list width falls back to 300 and never goes below 240', () => {
  assert.equal(build(undefined, refs20(), cits8()).attrs.viewBox.split(' ')[2], '300');
  assert.equal(build(0, refs20(), cits8()).attrs.viewBox.split(' ')[2], '300');
  assert.equal(build(200, refs20(), cits8()).attrs.viewBox.split(' ')[2], '240');
});

test('a single row still gets a minimum canvas height of 96', () => {
  const svg = build(300, refs20().slice(0, 1), []);
  assert.equal(svg.attrs.viewBox, '0 0 300 96');
});

// ── 列表布局：行数配额 ───────────────────────────────────────────────

test('over-budget lists are capped at 12 rows while both sides keep at least 3', () => {
  const svg = build(300, refs20(), cits8());
  assert.equal(svg.attrs['data-shown'], '12');
  assert.equal(svg.attrs['data-total'], '28');
  const dirs = dirOf(svg);
  assert.equal(dirs.filter(d => d === 'out').length, 9);
  assert.equal(dirs.filter(d => d === 'in').length, 3);
});

test('an empty citation side is not reserved for, so references take all 12 rows', () => {
  const svg = build(300, refs20(), []);
  assert.equal(svg.attrs['data-shown'], '12');
  assert.equal(svg.attrs['data-total'], '20');
  assert.deepEqual([...new Set(dirOf(svg))], ['out']);
});

test('a single reference keeps its row and the leftover budget goes to citations', () => {
  const svg = build(300, refs20().slice(0, 1), cits8());
  const dirs = dirOf(svg);
  assert.equal(dirs.length, 9); // 1 引用 + 8 施引，未超预算
  assert.equal(dirs.filter(d => d === 'out').length, 1);
});

test('citation-only lists fill all 12 rows', () => {
  const svg = build(300, [], cits8());
  assert.equal(rowGroups(svg).length, 8);
  assert.deepEqual([...new Set(dirOf(svg))], ['in']);
});

test('lists under budget are drawn in full and not truncated', () => {
  const svg = build(300, refs20().slice(0, 3), cits8().slice(0, 3));
  assert.equal(svg.attrs['data-shown'], '6');
  assert.equal(svg.attrs['data-total'], '6');
  assert.equal(dirOf(svg).join(','), 'out,out,out,in,in,in');
});

// ── 列表布局：几何 ─────────────────────────────────────────────────

test('every connector stays left of the label column', () => {
  const svg = build(300, refs20(), cits8());
  const labelX = Math.min(...rowsOf(svg).map(g => Number(childOf(g, 'text').attrs.x)));
  assert.equal(labelX, 41);
  for (const line of findAll(svg, 'line')) {
    assert.ok(Number(line.attrs.x2) <= 24, 'stub ends at 24, label starts at 41');
    assert.ok(Number(line.attrs.x1) <= Number(line.attrs.x2));
  }
});

test('the trunk runs vertically from the seed down to the last row', () => {
  const svg = build(300, refs20(), cits8());
  const trunk = findAll(svg, 'line').find(l => l.attrs.class.includes('zgp-trunk'));
  assert.ok(trunk, 'expected a trunk line');
  assert.equal(trunk.attrs.x1, trunk.attrs.x2);
  assert.equal(trunk.attrs.x1, '12');
  const lastRow = rowsOf(svg).at(-1);
  assert.equal(trunk.attrs.y2, childOf(lastRow, 'circle').attrs.cy);
});

test('rows are evenly spaced by 26px starting below the seed', () => {
  const svg = build(300, refs20(), cits8());
  const ys = rowsOf(svg).map(g => Number(childOf(g, 'circle').attrs.cy));
  for (let i = 1; i < ys.length; i++) assert.equal(ys[i] - ys[i - 1], 26);
  assert.equal(ys[0], 38.5);
});

test('the seed sits top-left and is painted last so it covers the trunk', () => {
  const svg = build(300, refs20(), cits8());
  const seed = seedGroup(svg);
  assert.ok(seed, 'expected a seed group');
  assert.equal(svg.children.at(-1), seed);
  const circle = childOf(seed, 'circle');
  assert.deepEqual([circle.attrs.cx, circle.attrs.cy, circle.attrs.r], ['12', '14', '6.5']);
  assert.equal(childOf(seed, 'text').attrs.x, '25.5');
});

test('row labels carry a direction glyph matching the record type', () => {
  const svg = build(300, refs20().slice(0, 2), cits8().slice(0, 1));
  const texts = rowGroups(svg).map(g => childOf(g, 'text').textContent);
  assert.ok(texts[0].startsWith('→ '), texts[0]);
  assert.ok(texts[1].startsWith('→ '), texts[1]);
  assert.ok(texts[2].startsWith('← '), texts[2]);
});

test('long labels are ellipsized and Chinese labels stay within the canvas', () => {
  const svg = build(300, refs20(), cits8());
  for (const g of rowGroups(svg)) {
    const text = childOf(g, 'text');
    const long = text.textContent.length > 24;
    if (long) assert.ok(text.textContent.endsWith('…'), text.textContent);
    // 全角 11px、半角 5.6px 是代码里的估算口径，右边界 300-6
    const width = [...text.textContent].reduce(
      (sum, ch) => sum + (/[\u1100-\u11ff\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u2190-\u21ff\u2026]/.test(ch) ? 11 : 5.6), 0);
    assert.ok(width <= 253, `label overflows: ${width}px — ${text.textContent}`);
  }
});

test('a Chinese seed title is truncated rather than clipped by the root svg', () => {
  // seedPx = 300 - 25.5 - 6 = 268.5，11.5px/字 → 23 字以内放得下
  const fits = childOf(seedGroup(build(300, refs20(), cits8())), 'text').textContent;
  assert.equal(fits, SEED_TITLE, '21 字的中文种子标题不该被截断');

  const long = SEED_TITLE + '：方法与实验验证';
  const text = childOf(seedGroup(build(300, refs20(), cits8(), long)), 'text').textContent;
  assert.ok(text.endsWith('…'), text);
  const width = [...text].reduce(
    (sum, ch) => sum + (/[\u1100-\u11ff\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u2190-\u21ff\u2026]/.test(ch) ? 11 : 6.2), 0);
  assert.ok(width <= 268.5, `seed label overflows: ${width}px — ${text}`);
});

// ── 列表布局：语义与交互 ─────────────────────────────────────────────

test('missing works are flagged with the hollow style class', () => {
  const svg = build(300, refs20(), cits8());
  const groups = rowGroups(svg);
  const missing = groups.filter(g => g.attrs.class.includes('zgp-miss'));
  assert.ok(missing.length > 0);
  for (const g of missing) assert.match(g.attrs.class, /zgp-(ref|cit) zgp-miss/);
});

test('row tooltips repeat title, year, direction and local availability', () => {
  const svg = build(300, [makeRecord('reference', 'A work', 5)], []);
  const tip = childOf(rowGroups(svg)[0], 'title').textContent;
  assert.match(tip, /A work/);
  assert.match(tip, /\(2005\)/);
  assert.match(tip, /· 引用/);
  assert.match(tip, /库内/);
});

test('clicking a row opens that record', () => {
  const record = makeRecord('citation', 'Clickable', 7);
  const svg = build(300, [], [record]);
  const opened = [];
  Pane.openRecord = rec => opened.push(rec);
  try {
    const g = rowGroups(svg)[0];
    g.listeners.click.forEach(fn => fn());
    assert.equal(opened.length, 1);
    assert.equal(opened[0].paperId, record.paperId);
  }
  finally { delete Pane.openRecord; }
});

// ── 缩略图：布局 ────────────────────────────────────────────────────

const layout = (fixture, box) => {
  const nodes = fixture.nodes.map(n => ({ ...n, x: 0, y: 0 }));
  Pane.layoutMiniGraph(nodes, fixture.edges, box);
  return nodes;
};
const boxOf = fixture => ({ left: 17, right: fixture.width - 17, top: 22, bottom: fixture.height - 12 });

test('mini layout is deterministic for identical input', () => {
  const fixture = miniFixture();
  const first = layout(fixture, boxOf(fixture));
  const second = layout(fixture, boxOf(fixture));
  assert.equal(
    JSON.stringify(first.map(n => [n.id, n.x.toFixed(6), n.y.toFixed(6)])),
    JSON.stringify(second.map(n => [n.id, n.x.toFixed(6), n.y.toFixed(6)]))
  );
});

test('every mini node stays inside the layout box', () => {
  const fixture = miniFixture();
  const box = boxOf(fixture);
  for (const node of layout(fixture, box)) {
    assert.ok(node.x >= box.left - 1e-6 && node.x <= box.right + 1e-6, `${node.id} x=${node.x}`);
    assert.ok(node.y >= box.top - 1e-6 && node.y <= box.bottom + 1e-6, `${node.id} y=${node.y}`);
  }
});

test('mini nodes keep at least 15px of separation', () => {
  const fixture = miniFixture();
  const nodes = layout(fixture, boxOf(fixture));
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const distance = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y);
      // 小于 0.01 的重合点会走伪随机推开分支，阈值放宽到 14.9
      assert.ok(distance >= 14.9, `${nodes[i].id}/${nodes[j].id} only ${distance.toFixed(2)}px apart`);
    }
  }
});

test('the seed remains the visual hub near the canvas center', () => {
  const fixture = miniFixture();
  const box = boxOf(fixture);
  const seed = layout(fixture, box).find(n => n.id === 'S');
  const offset = Math.hypot(seed.x - (box.left + box.right) / 2, seed.y - (box.top + box.bottom) / 2);
  assert.ok(offset <= 25, `seed drifted ${offset.toFixed(1)}px from center`);
});

test('mini layout survives empty graphs, dangling edges and coincident points', () => {
  assert.doesNotThrow(() => Pane.layoutMiniGraph([], [], { left: 0, right: 100, top: 0, bottom: 100 }));

  const nodes = [
    { id: 'a', relation: 'seed', x: 0, y: 0 },
    { id: 'b', relation: 'reference', x: 0, y: 0 },
    { id: 'c', relation: 'reference', x: 0, y: 0 }
  ];
  const edges = [{ source: 'a', target: 'ghost', kind: 'seed' }, { source: 'b', target: 'c', kind: 'similarity' }];
  Pane.layoutMiniGraph(nodes, edges, { left: 0, right: 200, top: 0, bottom: 200 });
  for (const node of nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y), `${node.id} produced ${node.x}/${node.y}`);
  }
});

// ── 缩略图：渲染 ───────────────────────────────────────────────────

const miniSvg = (fixture = miniFixture()) => renderMini(Pane, doc(), fixture);

test('mini svg scales by width and keeps a 250px viewBox without a height attribute', () => {
  const svg = miniSvg();
  assert.equal(svg.attrs.viewBox, '0 0 300 250');
  assert.equal(svg.attrs.width, '100%');
  assert.equal(svg.getAttribute('height'), null);
});

test('seed edges are coloured by the neighbour direction', () => {
  // 用 3 节点夹具，边的顺序与节点一一对应，避免靠坐标反查
  const fixture = {
    nodes: [
      { id: 'S', title: 'S', relation: 'seed', x: 100, y: 100 },
      { id: 'ref', title: 'ref', relation: 'reference', x: 40, y: 40 },
      { id: 'cit', title: 'cit', relation: 'citation', x: 160, y: 40 }
    ],
    edges: [
      { source: 'S', target: 'ref', kind: 'seed' },
      { source: 'S', target: 'cit', kind: 'seed' }
    ],
    levels: new Map(),
    width: 300,
    height: 250
  };
  const lines = findAll(renderMini(Pane, doc(), fixture), 'line');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].attrs.stroke, 'var(--accent-blue, #4072e5)');
  assert.equal(lines[1].attrs.stroke, 'var(--tag-purple, #9a5fd0)');
  for (const line of lines) {
    assert.equal(line.attrs['stroke-width'], '1.2');
    assert.equal(line.attrs['stroke-opacity'], '0.5');
    assert.equal(line.attrs.class, 'zgp-edge');
  }
});

test('similarity edges encode strength into width and opacity', () => {
  const fixture = {
    nodes: [
      { id: 'S', title: 'S', relation: 'seed', x: 100, y: 100 },
      { id: 'a', title: 'A', relation: 'reference', x: 40, y: 40 },
      { id: 'b', title: 'B', relation: 'reference', x: 160, y: 160 }
    ],
    edges: [
      { source: 'S', target: 'a', kind: 'seed' },
      { source: 'a', target: 'b', kind: 'similarity', sim: 0 },
      { source: 'a', target: 'b', kind: 'similarity', sim: 0.4 }
    ],
    levels: new Map(),
    width: 300,
    height: 250
  };
  const lines = findAll(renderMini(Pane, doc(), fixture), 'line');
  const weak = lines[1].attrs;
  const strong = lines[2].attrs;
  assert.equal(weak.stroke, 'var(--fill-tertiary, #9a9a9a)');
  assert.equal(weak['stroke-width'], '0.60');
  assert.equal(weak['stroke-opacity'], '0.16');
  assert.equal(strong['stroke-width'], '1.16');
  assert.equal(strong['stroke-opacity'], '0.34');
});

test('node radius grows with degree and the seed is always the largest', () => {
  const fixture = {
    nodes: [
      { id: 'S', title: 'S', relation: 'seed', x: 100, y: 100 },
      { id: 'hub', title: 'hub', relation: 'reference', x: 60, y: 60 },
      { id: 'lonely', title: 'lonely', relation: 'reference', x: 180, y: 60 },
      { id: 'x', title: 'x', relation: 'reference', x: 60, y: 150 },
      { id: 'y', title: 'y', relation: 'reference', x: 180, y: 150 }
    ],
    // hub 度 = 1(种子) + 2 = 3 → 3.2 + 1.2 = 4.4；封顶值另用 5 度验证
    edges: [{ source: 'S', target: 'hub', kind: 'seed' }]
      .concat(['x', 'y'].map(id => ({ source: 'hub', target: id, kind: 'similarity', sim: 0.3 }))),
    levels: new Map(),
    width: 300,
    height: 250
  };
  const circles = findAll(renderMini(Pane, doc(), fixture), 'circle');
  const radius = new Map(fixture.nodes.map((n, i) => [n.id, Number(circles[i].attrs.r)]));
  assert.equal(radius.get('S'), 8);
  assert.equal(radius.get('lonely'), 3.2);
  assert.equal(radius.get('hub'), 4.4);
  assert.ok(radius.get('hub') < radius.get('S'));

  // 度 5 及以上封顶在 3.2 + 2 = 5.2，不会无限长
  const busy = {
    nodes: [
      { id: 'S', relation: 'seed', title: 'S', x: 100, y: 100 },
      { id: 'hub', relation: 'reference', title: 'hub', x: 60, y: 60 }
    ].concat(Array.from({ length: 5 }, (_, i) => ({ id: 'n' + i, relation: 'reference', title: 'n' + i, x: 30 + i * 40, y: 180 }))),
    edges: [{ source: 'S', target: 'hub', kind: 'seed' }]
      .concat(Array.from({ length: 5 }, (_, i) => ({ source: 'hub', target: 'n' + i, kind: 'similarity', sim: 0.2 }))),
    levels: new Map(),
    width: 300,
    height: 250
  };
  const busyCircles = findAll(renderMini(Pane, doc(), busy), 'circle');
  assert.equal(Number(busyCircles[1].attrs.r), 5.2); // hub：度 5 → 3.2+2.0
  assert.equal(Number(busyCircles[2].attrs.r), 3.6); // 叶子：度 1 → 3.2+0.4
});

test('node fill reflects local availability and the seed is outlined', () => {
  const fixture = miniFixture();
  const circles = findAll(renderMini(Pane, doc(), fixture), 'circle');
  const seed = circles[0];
  assert.equal(seed.attrs.fill, 'var(--accent-green, #2a9a4b)');
  assert.equal(seed.attrs['fill-opacity'], '1');
  assert.equal(seed.attrs.stroke, 'var(--color-background, #fff)');
  assert.equal(seed.attrs['stroke-width'], '2');

  const matched = circles.find(c => c.attrs.fill === 'var(--accent-green, #2a9a4b)' && c !== seed);
  assert.ok(matched, 'expected a matched non-seed node');
  assert.equal(matched.attrs['fill-opacity'], '0.95');
  assert.ok(circles.some(c => c.attrs.fill === 'var(--accent-gold, #9a6b00)'), 'expected an ambiguous node');
  assert.ok(circles.some(c => c.attrs.fill === 'var(--fill-tertiary, #9a9a9a)'), 'expected a missing node');
});

const miniNodeGroups = svg =>
  findAll(svg, 'g').filter(g => (g.attrs.class || '').split(/\s+/).includes('zgp-node'));

test('clicking a mini node selects it for the detail panel instead of opening immediately', () => {
  const fixture = miniFixture();
  const events = [];
  const view = miniView(Pane, doc(), fixture, {
    onSelect: (node, rec) => events.push({ type: 'select', id: node.id, rec }),
    onClear: () => events.push({ type: 'clear' }),
    onOpen: (node) => events.push({ type: 'open', id: node.id })
  });
  const groups = miniNodeGroups(view.svg);
  groups[0].listeners.click.forEach(fn => fn());
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'select');
  assert.equal(events[0].id, 'S');
  assert.equal(view.getSelected(), 'S');
  // 双击才打开
  groups[1].listeners.dblclick.forEach(fn => fn({ preventDefault() {} }));
  assert.equal(events.at(-1).type, 'open');
  assert.equal(events.at(-1).id, 'n0');

  // 选中态：选中节点高亮、其他节点变淡；相连的边加粗、其余变淡
  assert.match(groups[0].attrs.class, /is-selected/);
  assert.match(groups[1].attrs.class, /is-dimmed/);
  const lines = findAll(view.svg, 'line');
  assert.ok(lines.some(l => /is-focus/.test(l.attrs.class)));
  assert.ok(lines.every(l => /is-focus|is-dim/.test(l.attrs.class)));

  // 点空白处取消选中
  view.svg.listeners.pointerdown.forEach(fn => fn({ button: 0, clientX: 5, clientY: 5, target: view.svg }));
  view.svg.listeners.pointerup.forEach(fn => fn({ pointerId: 1 }));
  assert.equal(events.at(-1).type, 'clear');
  assert.equal(view.getSelected(), null);
  assert.ok(!/is-selected/.test(groups[0].attrs.class));
});

test('a plain click never captures the pointer, so the node click still reaches selection', () => {
  const fixture = miniFixture();
  const events = [];
  const view = miniView(Pane, doc(), fixture, {
    onSelect: node => events.push(node.id),
    onOpen: node => events.push('open:' + node.id)
  });
  const captured = [];
  view.svg.setPointerCapture = id => captured.push('set:' + id);
  view.svg.releasePointerCapture = id => captured.push('release:' + id);
  const groups = miniNodeGroups(view.svg);
  const group = groups.find(g => g.attrs['data-node-id'] === 'n0');
  const hit = group.children.find(c => c.tag === 'rect');
  const down = view.svg.listeners.pointerdown[0];
  const move = view.svg.listeners.pointermove[0];
  const up = view.svg.listeners.pointerup[0];

  // 在节点上按下 → 1px 抖动（不到拖拽阈值）→ 抬起：全程不抓指针，
  // 否则浏览器会把随后的 click 改派到 svg，节点上的 click 收不到（真机上点选失效的根因）
  down({ button: 0, clientX: 100, clientY: 100, target: hit, pointerId: 1 });
  move({ clientX: 101, clientY: 100, pointerId: 1 });
  up({ pointerId: 1 });
  assert.deepEqual(captured, []);
  group.listeners.click.forEach(fn => fn());
  assert.deepEqual(events, ['n0']);
  assert.equal(view.getSelected(), 'n0');

  // 真的拖起来才接管指针：拖出画布/窗口仍跟手，尾随 click 被抑制不误选
  events.length = 0;
  down({ button: 0, clientX: 100, clientY: 100, target: hit, pointerId: 2 });
  move({ clientX: 130, clientY: 120, pointerId: 2 });
  assert.deepEqual(captured, ['set:2']);
  up({ pointerId: 2 });
  assert.deepEqual(captured, ['set:2', 'release:2']);
  group.listeners.click.forEach(fn => fn());
  assert.deepEqual(events, []);
});

test('a selected mini node can be opened from the detail callback and records its local match', () => {
  const fixture = miniFixture();
  const view = miniView(Pane, doc(), fixture);
  const rec = fixture.levels.get('n2');
  const node = view.nodes.find(n => n.id === 'n2');
  assert.equal(rec.localLevel, 'matched');
  // 详情归一化把节点元数据与本地记录合并
  const info = Pane.networkNodeInfo({ ...node, authors: [{ name: 'Ada' }] }, rec);
  assert.equal(info.title, node.title);
  assert.equal(info.level, 'matched');
  assert.equal(info.authors.join(','), 'Ada');
  // 命中区矩形在节点组内、位于可见圆之后（方便小圆点点击）
  const group = miniNodeGroups(view.svg).find(g => g.attrs['data-node-id'] === 'n2');
  assert.ok(group.children.some(c => c.tag === 'rect' && c.attrs.class === 'zgp-hit'));
  assert.equal(group.children.find(c => c.tag === 'circle').attrs.cx, '0');
  assert.ok(String(group.attrs.transform).startsWith('translate('));
});

test('wheel zooms around the pointer, the zoom range is clamped, and reset returns to 1:1', () => {
  const view = miniView(Pane, doc(), miniFixture());
  const wheel = view.svg.listeners.wheel[0];
  wheel({ deltaY: -100, clientX: 150, clientY: 125, preventDefault() {} });
  let v = view.getView();
  assert.ok(v.k > 1.1 && v.k < 1.13, 'k=' + v.k);
  // 指针下的模型点 (150,125) 缩放前后映射到屏幕同一点
  assert.ok(Math.abs(150 * v.k + v.x - 150) < 1e-6);
  assert.ok(Math.abs(125 * v.k + v.y - 125) < 1e-6);
  assert.match(view.viewport.attrs.transform, /scale\(1\.1/);

  for (let i = 0; i < 80; i++) {
    wheel({ deltaY: -100, clientX: 150, clientY: 125, preventDefault() {} });
  }
  assert.equal(view.getView().k, 4);
  for (let i = 0; i < 120; i++) {
    wheel({ deltaY: 100, clientX: 150, clientY: 125, preventDefault() {} });
  }
  assert.equal(view.getView().k, 0.5);
  view.resetView();
  const reset = view.getView();
  assert.equal(reset.x, 0);
  assert.equal(reset.y, 0);
  assert.equal(reset.k, 1);
  assert.equal(view.viewport.attrs.transform, 'translate(0.00,0.00) scale(1.0000)');
});

test('dragging empty canvas pans the viewport and a plain click clears the selection', () => {
  const events = [];
  const view = miniView(Pane, doc(), miniFixture(), {
    onSelect: () => events.push('select'),
    onClear: () => events.push('clear')
  });
  const down = view.svg.listeners.pointerdown[0];
  const move = view.svg.listeners.pointermove[0];
  const up = view.svg.listeners.pointerup[0];
  down({ button: 0, clientX: 100, clientY: 100, target: view.svg });
  move({ clientX: 120, clientY: 115, preventDefault() {} });
  up({ pointerId: 1 });
  const panned = view.getView();
  assert.equal(panned.x, 20);
  assert.equal(panned.y, 15);
  assert.equal(panned.k, 1);
  assert.equal(view.viewport.attrs.transform, 'translate(20.00,15.00) scale(1.0000)');
  assert.equal(view.svg.attrs.class, 'zgp-svg');

  // 选中一个节点后，轻点空白（没有移动）清空选中
  view.select('S');
  events.length = 0;
  down({ button: 0, clientX: 60, clientY: 60, target: view.svg });
  up({ pointerId: 1 });
  assert.deepEqual(events, ['clear']);
  assert.equal(view.getSelected(), null);
});

test('dragging a mini node moves it, rewrites its edges, and suppresses the trailing click', () => {
  const events = [];
  const view = miniView(Pane, doc(), miniFixture(), {
    onSelect: () => events.push('select')
  });
  const seedGroupEl = miniNodeGroups(view.svg).find(g => g.attrs['data-node-id'] === 'S');
  const before = seedGroupEl.attrs.transform;
  const down = view.svg.listeners.pointerdown[0];
  const move = view.svg.listeners.pointermove[0];
  const up = view.svg.listeners.pointerup[0];
  down({ button: 0, clientX: 10, clientY: 10, target: seedGroupEl, pointerId: 1 });
  move({ clientX: 40, clientY: 60, preventDefault() {} });
  up({ pointerId: 1 });
  assert.notEqual(seedGroupEl.attrs.transform, before);
  assert.equal(seedGroupEl.attrs.transform, 'translate(40.00,60.00)');
  const lines = findAll(view.svg, 'line');
  assert.ok(lines.some(l => l.attrs.x1 === '40.0' && l.attrs.y1 === '60.0'),
    'edges incident to the dragged node should follow it');
  // 拖完立即到来的 click 不能当成点选
  seedGroupEl.listeners.click.forEach(fn => fn());
  assert.deepEqual(events, []);
  assert.equal(view.getSelected(), null);
});

test('with the force engine loaded the mini graph pre-settles and drags re-heat the simulation', () => {
  const PaneForce = loadItemPane({ force: true });
  const view = miniView(PaneForce, createDocument(), miniFixture());
  const sim = view.getSimulation();
  assert.ok(sim, 'expected a force simulation when d3-force is loaded');
  assert.ok(sim.alpha <= sim.config.alphaMin + 1e-9, 'initial layout should be pre-settled');
  // 预收敛后节点仍在画布内
  for (const node of view.nodes) {
    assert.ok(node.x >= 0 && node.x <= 300 && node.y >= 0 && node.y <= 250,
      `${node.id} out of bounds: ${node.x},${node.y}`);
  }
  const seed = view.nodes.find(n => n.id === 'S');
  const seedEl = miniNodeGroups(view.svg).find(g => g.attrs['data-node-id'] === 'S');
  const down = view.svg.listeners.pointerdown[0];
  const move = view.svg.listeners.pointermove[0];
  const up = view.svg.listeners.pointerup[0];
  down({ button: 0, clientX: 100, clientY: 100, target: seedEl, pointerId: 1 });
  move({ clientX: 130, clientY: 110, preventDefault() {} });
  assert.equal(seed.pinned, true, 'node should be pinned while dragging');
  assert.match(seedEl.attrs.transform, /translate\(/);
  up({ pointerId: 1 });
  assert.equal(seed.pinned, false, 'node should be released after drop');
  assert.equal(seed.fx, null);
  assert.equal(sim.dragging, false);
});

test('the node detail card stays compact: badges, title, one meta line, inline open and close', () => {
  const docStub = createDocument();
  const detail = Pane.el(docStub, 'div', { class: 'zgp-detail' });
  detail.setAttribute('hidden', 'hidden');
  const node = {
    id: 'n0', title: 'A study of welding', year: 2021, relation: 'reference',
    authors: [{ name: 'Ada Lovelace' }, { name: 'Alan Turing' }],
    venue: 'Journal of Things', citationCount: 42,
    externalIds: { DOI: '10.1234/abc' }, url: 'https://example.org/x'
  };
  const graph = {
    nodes: [node, { id: 'S', title: 'Seed', relation: 'seed' }],
    edges: [
      { source: 'S', target: 'n0', kind: 'seed' },
      { source: 'S', target: 'other', kind: 'seed' },
      { source: 'n0', target: 'other', kind: 'similarity', sim: 0.3 }
    ]
  };
  const rec = { localLevel: 'matched', localItemID: 123 };
  let cleared = 0;
  let opened = null;
  const view = { clearSelection() { cleared++; } };
  Pane.openRecord = r => { opened = r; };
  try {
    Pane.paintNodeDetail(detail, node, rec, graph, view, { item: { id: 9 } });
    assert.equal(detail.getAttribute('hidden'), null);
    const badges = findAll(detail, 'span').map(s => ({ text: s.textContent, cls: s.attrs.class }));
    assert.ok(badges.some(b => b.text === '本文引用' && /zgp-badge-out/.test(b.cls)));
    assert.ok(badges.some(b => b.text === '库内' && /zgp-badge-ok/.test(b.cls)));

    // 固定三块：头部（徽标 + 行内动作）、标题、单行元信息
    assert.equal(detail.children.length, 3);
    const [head, titleEl, metaEl] = detail.children;
    assert.equal(head.attrs.class, 'zgp-detail-head');
    assert.equal(titleEl.attrs.class, 'zgp-detail-title');
    assert.equal(titleEl.textContent, 'A study of welding');
    assert.equal(titleEl.attrs.title, 'A study of welding');
    assert.equal(metaEl.attrs.class, 'zgp-detail-meta');
    assert.equal(metaEl.textContent, 'Ada Lovelace 等 2 人 · 2021 · 被引 42 · Journal of Things');

    // 作者全名单、DOI、连接概况不再各占一行，折叠进元信息的悬停提示
    assert.ok(metaEl.attrs.title.includes('Ada Lovelace, Alan Turing'));
    assert.ok(metaEl.attrs.title.includes('DOI 10.1234/abc'));
    assert.ok(metaEl.attrs.title.includes('与种子直连 · 邻居关联 1 条'));
    const visible = findAll(detail, 'div').map(d => d.textContent).join('\n');
    assert.ok(!visible.includes('DOI 10.1234/abc'), 'DOI should not take a visible line');
    assert.ok(!visible.includes('与种子直连'), 'connection summary should stay folded');

    const openBtn = findAll(detail, 'button').find(b => /zgp-detail-open/.test(b.attrs.class || ''));
    assert.ok(openBtn, 'expected an inline open action');
    assert.equal(openBtn.textContent, '打开条目 ↗');
    openBtn.listeners.click.forEach(fn => fn({ stopPropagation() {} }));
    assert.equal(opened, rec);

    const closeBtn = findAll(detail, 'button').find(b => /zgp-detail-close/.test(b.attrs.class));
    closeBtn.listeners.click.forEach(fn => fn({ stopPropagation() {} }));
    assert.equal(cleared, 1);

    Pane.hideNodeDetail(detail);
    assert.equal(detail.getAttribute('hidden'), 'hidden');
    assert.equal(detail.children.length, 0);
  }
  finally { delete Pane.openRecord; }
});

test('compact detail drops the co-author count for a single author and hides open when nothing to open', () => {
  const docStub = createDocument();
  const detail = Pane.el(docStub, 'div', { class: 'zgp-detail' });
  Pane.paintNodeDetail(detail, {
    id: 'single', title: 'Solo paper', relation: 'citation',
    authors: [{ name: 'Ada Lovelace' }], citationCount: 0
  }, { localLevel: 'missing' }, { nodes: [], edges: [] }, { clearSelection() {} }, { item: { id: 9 } });
  const metaEl = detail.children.find(c => /zgp-detail-meta/.test(c.attrs.class || ''));
  assert.equal(metaEl.textContent, 'Ada Lovelace');
  assert.ok(!findAll(detail, 'button').some(b => /zgp-detail-open/.test(b.attrs.class || '')),
    'no open action without local item / url / doi');
  assert.ok(findAll(detail, 'button').some(b => /zgp-detail-close/.test(b.attrs.class || '')));
});

test('pane stylesheet cannot inflate the item pane width (blank-pane regression)', () => {
  // 真实 Zotero 里两栏挂在 item-details（grid 子项，min-width:auto）里：选中节点后详情卡展开，
  // .zgp-detail-meta 若用 white-space:nowrap，其最小内容宽度 = 整行元信息文字宽度，会把
  // item-details 从面板宽（≈360px）撑到 1000px+，上方引用栏随之重排塌高、图谱栏被顶出视口，
  // scrollTop 却停在旧值 → 整块条目面板变空白。这两条 CSS 是不再复发的前提条件。
  const appended = [];
  const docStub = {
    getElementById: () => null,
    createElementNS: (ns, tag) => ({ tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } }),
    head: { appendChild(el) { appended.push(el); } }
  };
  Pane.ensureStyle(docStub);
  assert.equal(appended.length, 1);
  const css = appended[0].textContent;
  const rule = sel => {
    const i = css.indexOf(sel + ' {');
    assert.ok(i >= 0, 'missing rule ' + sel);
    return css.slice(i, css.indexOf('}', i));
  };
  const root = rule('.zgp-root');
  assert.match(root, /contain:\s*inline-size/, 'pane root must not contribute intrinsic width to item-details');
  assert.match(root, /min-width:\s*0/);
  const meta = rule('.zgp-detail-meta');
  assert.ok(!/white-space:\s*nowrap/.test(meta), 'nowrap meta line inflates item-details min-content width');
  assert.match(meta, /-webkit-line-clamp:\s*1/, 'single-line ellipsis must go through line-clamp');
  assert.match(meta, /overflow:\s*hidden/);
});

test('fallback graph keeps the seed first, caps nodes at MINI_NODES, and stays a star', () => {
  const records = Array.from({ length: 30 }, (_, i) => ({
    paperId: 'p' + i,
    type: i % 2 ? 'citation' : 'reference',
    title: 'Paper ' + i,
    year: 2000 + i,
    authors: ['Author ' + i],
    doi: '10.1/' + i
  }));
  const graph = Pane.buildFallbackGraph({ seed: { paperId: 'seed', title: 'Seed', year: 2020 }, records }, 'Seed');
  assert.equal(graph.nodes.length, Pane.MINI_NODES);
  assert.equal(graph.nodes[0].relation, 'seed');
  assert.equal(graph.edges.length, Pane.MINI_NODES - 1);
  assert.ok(graph.edges.every(e => e.kind === 'seed' && e.source === 'seed'));
  assert.equal(graph.nodes[1].relation, 'reference');
  assert.equal(graph.nodes[2].relation, 'citation');
  assert.equal(graph.nodes[1].externalIds.DOI, '10.1/0');
});

// ── 行为冻结 ───────────────────────────────────────────────────────

test('list rendering matches the frozen baseline attribute by attribute', () => {
  for (const item of listCases()) {
    const svg = build(item.width, item.refs, item.cits, item.seed);
    assert.equal(toJSON(svg), JSON.stringify(golden.lists[item.name]),
      'list layout drifted for ' + item.name);
  }
});

test('mini rendering matches the frozen baseline attribute by attribute', () => {
  assert.equal(toJSON(miniSvg()), JSON.stringify(golden.mini));
});

test('network pane paints the interactive canvas and hides the detail area instead of the old bottom text', async () => {
  // applySummary 要读关系统计；桩环境不带真模块，单独装一份带 Relations 桩的面板。
  const PaneWithStub = loadItemPane({
    globals: { ZoteroGraphRelations: { stats: () => ({ references: 1, citations: 1 }) } }
  });
  const docStub = createDocument();
  const body = PaneWithStub.el(docStub, 'div', { class: 'zgp-root' });
  const item = { id: 7, libraryID: 1, isRegularItem: () => true, getField: () => 'Seed paper' };
  const entry = {
    seed: { paperId: 'S', title: 'Seed paper' },
    records: [
      { paperId: 'a', type: 'reference', title: 'Ref A', year: 2020, localLevel: 'missing' },
      { paperId: 'b', type: 'citation', title: 'Cit B', year: 2021, localLevel: 'matched' }
    ]
  };
  const ctx = { body, item, token: PaneWithStub._tokenNet };
  PaneWithStub.paintNetwork(ctx, entry);
  // paintMiniGraph 是异步的；等一轮宏任务让它落到桩 DOM 上（此时无缓存/邻域模块 → 走兜底星形图）
  await new Promise(resolve => setTimeout(resolve, 0));

  const classes = body.children.map(c => c.attrs.class || '');
  assert.ok(classes.some(c => /zgp-mini\b/.test(c)), 'expected the interactive graph container');
  assert.ok(!classes.some(c => /zgp-mini-cap/.test(c)), 'count/legend caption should be gone');
  assert.ok(!classes.some(c => /zgp-foot/.test(c)), 'update time / sync footer should be gone');
  const detail = body.children.find(c => /zgp-detail/.test(c.attrs.class || ''));
  assert.ok(detail, 'expected the hidden detail container');
  assert.equal(detail.getAttribute('hidden'), 'hidden');

  const canvas = body.children.find(c => /zgp-mini\b/.test(c.attrs.class || ''));
  assert.ok(findAll(canvas, 'svg').length === 1, 'expected one svg canvas');
  assert.ok(canvas.children.some(c => /zgp-mini-note/.test(c.attrs.class || '')),
    'fallback graph should flag that it is drawn from the record list');
  const zoomButtons = findAll(canvas, 'button').filter(b => /zgp-btn/.test(b.attrs.class || '') && b.attrs.title);
  assert.ok(zoomButtons.length >= 3, 'expected zoom/reset controls');
  PaneWithStub.destroyNetworkView(ctx);
});
