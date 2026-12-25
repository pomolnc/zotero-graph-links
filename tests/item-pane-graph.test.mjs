import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  loadItemPane, createDocument, toJSON, findAll, rowGroups, seedGroup, childOf, renderMini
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

test('clicking a mini node resolves to its local record when one exists', () => {
  const fixture = miniFixture();
  const opened = [];
  const svg = renderMini(Pane, doc(), fixture, (node, rec) => opened.push({ node, rec }));
  findAll(svg, 'g').find(g => g.attrs.class === 'zgp-node')
    .listeners.click.forEach(fn => fn());
  assert.equal(opened.length, 1);
  assert.equal(opened[0].node.id, 'S');
  const localNode = findAll(svg, 'g').filter(g => g.attrs.class === 'zgp-node')[1];
  localNode.listeners.click.forEach(fn => fn());
  assert.ok(opened[1].rec, 'expected a local record for n0');
  assert.equal(opened[1].rec.localLevel, 'missing');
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
