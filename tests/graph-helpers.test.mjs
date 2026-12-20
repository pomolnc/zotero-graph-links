/**
 * graph.js 纯辅助方法回归：种子关联度映射与节点悬停提示。
 * 这两个方法只读图数据、不碰 DOM，可直接在 vm 里加载后调用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function load() {
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON };
  vm.createContext(context);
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
