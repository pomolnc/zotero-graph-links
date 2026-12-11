import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// 纯函数模块必须能脱离 Zotero 运行：这里只给 console，任何对 Zotero/Services/document
// 的依赖都会直接 ReferenceError。
function loadModule(relativePath) {
  const file = fileURLToPath(new URL(relativePath, import.meta.url));
  const context = { console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}

const { ZoteroGraphLayout: L } = loadModule('../modules/graph-layout.js');

const isWide = ch => /[\u1100-\u11ff\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u2190-\u21ff\u2026]/.test(ch);
const measure = (text, wide = 11, narrow = 5.6) =>
  [...text].reduce((sum, ch) => sum + (isWide(ch) ? wide : narrow), 0);
// 模块跑在独立的 vm realm 里，对象原型不同，deepStrictEqual 会误报；比较 JSON 更可靠
const json = value => JSON.stringify(value);
const eqShape = (actual, expected) => assert.equal(json(actual), json(expected));

// ── fitText ────────────────────────────────────────────────────────

test('fitText returns the text untouched when it already fits', () => {
  assert.equal(L.fitText('short title', 200), 'short title');
  assert.equal(L.fitText('短标题', 100), '短标题');
});

test('fitText does not add an ellipsis when width equals the budget exactly', () => {
  // 用整数宽表避开 5.6 的浮点误差：5.6×10 在 IEEE754 下是 56.00000000000001
  assert.equal(L.fitText('abcdefghij', 50, { wide: 10, narrow: 5 }), 'abcdefghij');
  assert.ok(L.fitText('abcdefghij', 49.5, { wide: 10, narrow: 5 }).endsWith('…'));
});

test('fitText truncates Latin titles within the width budget', () => {
  const out = L.fitText('abcdefghij', 30);
  assert.equal(out, 'abc…');
  assert.ok(measure(out) <= 30);
});

test('fitText keeps a Chinese label inside the label column budget', () => {
  const title = '基于视觉的焊接熔池特征提取与缺陷识别方法研究';
  const out = L.fitText('→ ' + title, 253);
  assert.ok(out.endsWith('…'), out);
  assert.ok(measure(out) <= 253, `budget exceeded: ${measure(out)}px — ${out}`);
});

test('fitText treats the arrow and ellipsis as full-width glyphs', () => {
  assert.equal(L.isWideChar('→'), true);
  assert.equal(L.isWideChar('…'), true);
  assert.equal(L.isWideChar('a'), false);
  // 箭头按 11px 计，两个箭头加一个字母共 27.6px
  assert.equal(L.fitText('→→a', 28), '→→a');
  // 省略号本身也占 11px，20px 预算只放得下它自己
  assert.equal(L.fitText('→→a', 20), '…');
});

test('fitText tolerates empty and missing titles', () => {
  assert.equal(L.fitText('', 100), '');
  assert.equal(L.fitText(null, 100), '');
  assert.equal(L.fitText(undefined, 100), '');
  assert.equal(L.fitText(12345, 100), '12345');
});

test('fitText honours custom width tables for bold text', () => {
  // 种子标题 11.5px 加粗、拉丁 6.2px；同样用整数值避开浮点边界
  assert.equal(L.fitText('abcdefghij', 60, { wide: 12, narrow: 6 }), 'abcdefghij');
  assert.ok(L.fitText('abcdefghij', 59, { wide: 12, narrow: 6 }).endsWith('…'));
});

// ── quotaFor ───────────────────────────────────────────────────────

test('quotaFor caps an over-budget list and keeps both sides at the minimum', () => {
  eqShape(L.quotaFor(20, 8, 12, 3), { refCount: 9, citCount: 3 });
});

test('quotaFor gives every row to references when the citation side is empty', () => {
  eqShape(L.quotaFor(20, 0, 12, 3), { refCount: 12, citCount: 0 });
});

test('quotaFor leaves small lists untouched', () => {
  eqShape(L.quotaFor(3, 3, 12, 3), { refCount: 3, citCount: 3 });
  eqShape(L.quotaFor(1, 8, 12, 3), { refCount: 1, citCount: 8 });
});

test('quotaFor hands an unused minimum slot back to the other side', () => {
  eqShape(L.quotaFor(1, 40, 12, 3), { refCount: 1, citCount: 11 });
});

test('quotaFor fills all rows with citations when there are no references', () => {
  eqShape(L.quotaFor(0, 40, 12, 3), { refCount: 0, citCount: 12 });
});

test('quotaFor never exceeds the row budget or the available records', () => {
  for (const [refs, cits] of [[0, 0], [1, 1], [7, 7], [100, 3], [3, 100], [100, 100], [0, 5]]) {
    const { refCount, citCount } = L.quotaFor(refs, cits, 12, 3);
    assert.ok(refCount <= refs && citCount <= cits, `${refs}/${cits} → ${refCount}/${citCount}`);
    assert.ok(refCount + citCount <= 12, `${refs}/${cits} → ${refCount + citCount}`);
    assert.ok(refCount >= 0 && citCount >= 0);
  }
});

// ── listGeometry ───────────────────────────────────────────────────

test('listGeometry reproduces the frozen canvas size for 12 rows', () => {
  const g = L.listGeometry(300, 12);
  assert.equal(g.width, 300);
  assert.equal(g.height, 339);
  assert.equal(g.rowHeight, 26);
  assert.equal(g.rowY(0), 38.5);
  assert.equal(g.rowY(11), 324.5);
});

test('listGeometry keeps the canvas width equal to the measured panel width', () => {
  assert.equal(L.listGeometry(500, 12).width, 500);
  assert.equal(L.listGeometry(500, 12).height, 339);
  assert.equal(L.listGeometry(undefined, 12).width, 300);
  assert.equal(L.listGeometry(0, 12).width, 300);
  assert.equal(L.listGeometry(200, 12).width, 240);
});

test('listGeometry gives a single row the 96px minimum height', () => {
  assert.equal(L.listGeometry(300, 1).height, 96);
});

test('listGeometry keeps trunk, dot and label columns in order', () => {
  const g = L.listGeometry(300, 12);
  assert.ok(g.trunkX < g.dotX, `${g.trunkX} < ${g.dotX}`);
  assert.ok(g.dotX + g.dotR < g.labelX, `${g.dotX}+${g.dotR} < ${g.labelX}`);
  assert.equal(g.labelX, 41);
  assert.equal(g.labelPx, 300 - 41 - 6);
  assert.equal(g.seedPx, 300 - 25.5 - 6);
  assert.equal(g.seedX, 25.5);
});

test('listGeometry derives label budgets from the actual width', () => {
  assert.equal(L.listGeometry(500, 12).labelPx - L.listGeometry(300, 12).labelPx, 200);
  assert.equal(L.listGeometry(500, 12).seedPx - L.listGeometry(300, 12).seedPx, 200);
});

// ── miniBox ────────────────────────────────────────────────────────

test('miniBox reserves the top strip for the open-full-graph button', () => {
  eqShape(L.miniBox(300, 250), { left: 17, right: 283, top: 22, bottom: 238 });
  assert.equal(L.miniBox(300, 250).top, 22);
});

// ── miniEdgeStyle ──────────────────────────────────────────────────

test('miniEdgeStyle paints seed edges by the neighbour direction', () => {
  const ref = L.miniEdgeStyle({ kind: 'seed' }, { relation: 'reference' });
  const cit = L.miniEdgeStyle({ kind: 'seed' }, { relation: 'citation' });
  assert.equal(ref.stroke, 'var(--accent-blue, #4072e5)');
  assert.equal(cit.stroke, 'var(--tag-purple, #9a5fd0)');
  for (const style of [ref, cit]) {
    assert.equal(style.width, '1.2');
    assert.equal(style.opacity, '0.5');
  }
});

test('miniEdgeStyle encodes similarity strength into width and opacity', () => {
  eqShape(L.miniEdgeStyle({ kind: 'similarity', sim: 0 }), {
    stroke: 'var(--fill-tertiary, #9a9a9a)', width: '0.60', opacity: '0.16'
  });
  eqShape(L.miniEdgeStyle({ kind: 'similarity', sim: 0.4 }), {
    stroke: 'var(--fill-tertiary, #9a9a9a)', width: '1.16', opacity: '0.34'
  });
});

test('miniEdgeStyle treats a missing similarity as zero', () => {
  eqShape(L.miniEdgeStyle({ kind: 'similarity' }), L.miniEdgeStyle({ kind: 'similarity', sim: 0 }));
  eqShape(L.miniEdgeStyle({ kind: 'similarity', sim: null }), L.miniEdgeStyle({ kind: 'similarity', sim: 0 }));
});

// ── miniNodeStyle ──────────────────────────────────────────────────

test('miniNodeStyle makes the seed the largest and outlines it', () => {
  const style = L.miniNodeStyle({ relation: 'seed' }, { isSeed: true, degree: 15, level: 'matched' });
  assert.equal(style.r, 8);
  assert.equal(style.fill, 'var(--accent-green, #2a9a4b)');
  assert.equal(style.fillOpacity, '1');
  assert.equal(style.stroke, 'var(--color-background, #fff)');
  assert.equal(style.strokeWidth, '2');
});

test('miniNodeStyle grows the radius with degree and caps it at 5.2', () => {
  assert.equal(L.miniNodeStyle({ relation: 'reference' }, { degree: 0, level: 'missing' }).r, 3.2);
  assert.equal(L.miniNodeStyle({ relation: 'reference' }, { degree: 1, level: 'missing' }).r, 3.6);
  assert.equal(L.miniNodeStyle({ relation: 'reference' }, { degree: 5, level: 'missing' }).r, 5.2);
  assert.equal(L.miniNodeStyle({ relation: 'reference' }, { degree: 30, level: 'missing' }).r, 5.2);
});

test('miniNodeStyle maps local availability to the three-state palette', () => {
  assert.equal(L.miniNodeStyle({}, { level: 'matched' }).fill, 'var(--accent-green, #2a9a4b)');
  assert.equal(L.miniNodeStyle({}, { level: 'ambiguous' }).fill, 'var(--accent-gold, #9a6b00)');
  assert.equal(L.miniNodeStyle({}, { level: 'missing' }).fill, 'var(--fill-tertiary, #9a9a9a)');
  assert.equal(L.miniNodeStyle({}, { level: 'matched' }).fillOpacity, '0.95');
  assert.equal(L.miniNodeStyle({}, { level: 'matched' }).stroke, null);
});

// ── miniGraphStats ─────────────────────────────────────────────────

test('miniGraphStats counts nodes and both kinds of edges', () => {
  const graph = {
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [
      { kind: 'seed' }, { kind: 'seed' },
      { kind: 'similarity' }, { kind: 'similarity' }, { kind: 'similarity' }
    ]
  };
  eqShape(L.miniGraphStats(graph), { nodes: 3, simEdges: 3, liEdges: 2 });
});

test('miniGraphStats reports zeros for an empty or missing graph', () => {
  eqShape(L.miniGraphStats({ nodes: [], edges: [] }), { nodes: 0, simEdges: 0, liEdges: 0 });
  eqShape(L.miniGraphStats(null), { nodes: 0, simEdges: 0, liEdges: 0 });
});

// ── layoutMiniGraph ────────────────────────────────────────────────

const fixture = () => {
  const nodes = [{ id: 'S', relation: 'seed', title: 'S' }];
  for (let i = 0; i < 15; i++) {
    nodes.push({ id: 'n' + i, relation: i % 3 === 0 ? 'citation' : 'reference' });
  }
  const edges = Array.from({ length: 15 }, (_, i) => ({ source: 'S', target: 'n' + i, kind: 'seed' }));
  for (let i = 1; i < 8; i++) edges.push({ source: 'n0', target: 'n' + i, kind: 'similarity', sim: 0.3 });
  for (let i = 8; i < 15; i++) edges.push({ source: 'n7', target: 'n' + i, kind: 'similarity', sim: 0.3 });
  return { nodes, edges };
};
const BOX = { left: 17, right: 283, top: 22, bottom: 238 };

test('layoutMiniGraph returns one position per node in input order', () => {
  const { nodes, edges } = fixture();
  const positions = L.layoutMiniGraph(nodes, edges, BOX);
  assert.equal(positions.length, nodes.length);
  positions.forEach((p, i) => {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `node ${i} → ${p.x}/${p.y}`);
  });
});

test('layoutMiniGraph does not mutate the nodes it is given', () => {
  const { nodes, edges } = fixture();
  L.layoutMiniGraph(nodes, edges, BOX);
  for (const node of nodes) {
    assert.equal(node.x, undefined);
    assert.equal(node.y, undefined);
  }
});

test('layoutMiniGraph is deterministic for identical input', () => {
  const first = L.layoutMiniGraph(fixture().nodes, fixture().edges, BOX);
  const second = L.layoutMiniGraph(fixture().nodes, fixture().edges, BOX);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test('layoutMiniGraph keeps every node inside the box', () => {
  const { nodes, edges } = fixture();
  for (const p of L.layoutMiniGraph(nodes, edges, BOX)) {
    assert.ok(p.x >= BOX.left - 1e-6 && p.x <= BOX.right + 1e-6, `x=${p.x}`);
    assert.ok(p.y >= BOX.top - 1e-6 && p.y <= BOX.bottom + 1e-6, `y=${p.y}`);
  }
});

test('layoutMiniGraph separates nodes by at least 15px', () => {
  const { nodes, edges } = fixture();
  const positions = L.layoutMiniGraph(nodes, edges, BOX);
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const d = Math.hypot(positions[i].x - positions[j].x, positions[i].y - positions[j].y);
      assert.ok(d >= 14.9, `${i}/${j} only ${d.toFixed(2)}px apart`);
    }
  }
});

test('layoutMiniGraph keeps the seed near the box center', () => {
  const { nodes, edges } = fixture();
  const seed = L.layoutMiniGraph(nodes, edges, BOX)[0];
  const offset = Math.hypot(seed.x - (BOX.left + BOX.right) / 2, seed.y - (BOX.top + BOX.bottom) / 2);
  assert.ok(offset <= 25, `seed drifted ${offset.toFixed(1)}px`);
});

test('layoutMiniGraph survives empty graphs, dangling edges and coincident points', () => {
  assert.equal(L.layoutMiniGraph([], [], BOX).length, 0);

  const nodes = [
    { id: 'a', relation: 'seed' },
    { id: 'b', relation: 'reference' },
    { id: 'c', relation: 'reference' }
  ];
  const edges = [{ source: 'a', target: 'ghost', kind: 'seed' }, { source: 'b', target: 'c', kind: 'similarity' }];
  const positions = L.layoutMiniGraph(nodes, edges, BOX);
  assert.equal(positions.length, 3);
  for (const p of positions) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});
