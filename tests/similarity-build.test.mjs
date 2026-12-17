/**
 * 构图的表征测试：buildGraph 改成倒排索引后，输出必须与改造前逐字段一致。
 *
 * 黄金样本 tests/fixtures/graph-build.json 是**改造前**的旧实现（候选两两全比）
 * 跑出来的，覆盖单种子/多种子、minShared=1/2、空引用候选、长倒排链五种情形。
 * 断言顺序也要一致：边数组的顺序决定导出 CSV/SVG 的图层顺序。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const moduleFile = fileURLToPath(new URL('../modules/similarity.js', import.meta.url));
const fixtureFile = fileURLToPath(new URL('./fixtures/graph-build.json', import.meta.url));

function loadSimilarity() {
  const context = { Zotero: { debug() {} }, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(moduleFile, 'utf8'), context, { filename: moduleFile });
  return context.ZoteroGraphSimilarity;
}

/** 键序无关的规范序列化：数组顺序保留（顺序本身是被测行为），对象键排序 */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}
const canon = value => JSON.stringify(sortKeys(value));

const cases = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));

for (const item of cases) {
  test('inverted index buildGraph reproduces the pre-refactor graph: ' + item.name, () => {
    const Similarity = loadSimilarity();
    const graph = Similarity.buildGraph(JSON.parse(JSON.stringify(item.raw)),
      item.seedIds, item.options);
    assert.equal(canon(graph), canon(item.graph));
  });
}

test('sharedPairs qualifies exactly the pairs that brute force would', () => {
  const Similarity = loadSimilarity();
  // 长倒排链 + 重复 id：索引实现最容易在这里多算或漏算
  const candidates = [];
  for (let i = 0; i < 120; i++) {
    const refs = new Set();
    for (let k = 0; k < 12; k++) refs.add('R' + ((i * 7 + k * 3) % 40));
    for (let h = 0; h < 3; h++) refs.add('HOT' + h);
    const cites = new Set();
    for (let k = 0; k < 5; k++) cites.add('C' + ((i * 5 + k) % 25));
    candidates.push({ paperId: 'P' + i, _refs: refs, _citedBy: cites });
  }

  const brute = [];
  const n = candidates.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const shared = (a, b) => {
        let count = 0;
        for (const id of a) if (b.has(id)) count++;
        return count;
      };
      const sharedRef = shared(candidates[i]._refs, candidates[j]._refs);
      const sharedCite = shared(candidates[i]._citedBy, candidates[j]._citedBy);
      if (sharedRef >= 2 || sharedCite >= 2) brute.push(i * n + j);
    }
  }

  const actual = Similarity.sharedPairs(candidates, 2).map(([i, j]) => i * n + j);
  // 跨 vm realm 的数组原型不同，deepStrictEqual 会报"结构相同但引用不等"，只能比串
  assert.equal(JSON.stringify(actual), JSON.stringify(brute));
  assert.ok(actual.length > 0, '这个用例必须真的产生配对，否则等于没测');
});

test('buildGraph skips the quadratic pairwise work on large candidate pools', () => {
  const Similarity = loadSimilarity();
  const candidates = [];
  for (let i = 0; i < 300; i++) {
    const refs = new Set();
    // 稀疏重叠：多数配对共享 0–1 篇，只有真邻居能过 minShared=2
    for (let k = 0; k < 12; k++) refs.add('R' + ((i + k * 3) % 5000));
    candidates.push({ paperId: 'P' + i, _refs: refs, _citedBy: new Set(['C' + i]) });
  }

  let calls = 0;
  const original = Similarity.pairSimilarity;
  Similarity.pairSimilarity = function (...args) {
    calls++;
    return original.apply(this, args);
  };
  try {
    const graph = Similarity.buildGraph({ candidates, seedRefs: new Set(), seedPapers: [] },
      ['S1'], { maxNodes: 300, minShared: 2, maxEdgesPerNode: 6 });
    // 全量比较是 300*299/2 = 44850 次；稀疏数据下应该只剩个位数百分比
    assert.ok(calls < 44850 * 0.1, 'pairSimilarity 调用 ' + calls + ' 次，没有真的剪枝');
    assert.ok(graph.nodes.length > 0);
  }
  finally {
    Similarity.pairSimilarity = original;
  }
});

test('weightView + weightedJaccardView matches weightedJaccard bit-for-bit', () => {
  const Similarity = loadSimilarity();
  let seed = 20261217;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const df = new Map();
  const sets = [];
  for (let i = 0; i < 40; i++) {
    const s = new Set();
    const n = 5 + Math.floor(rnd() * 25);
    for (let k = 0; k < n; k++) {
      const id = 'R' + Math.floor(rnd() * 60);
      s.add(id);
      df.set(id, (df.get(id) || 0) + 1);
    }
    sets.push(s);
  }
  const weights = Similarity.idfMap(df, 40);
  for (let i = 0; i < sets.length; i++) {
    for (let j = 0; j < sets.length; j++) {
      const plain = Similarity.weightedJaccard(sets[i], sets[j], df, 40, weights);
      const fast = Similarity.weightedJaccardView(
        sets[i], Similarity.weightView(sets[i], weights),
        sets[j], Similarity.weightView(sets[j], weights));
      assert.equal(fast.score, plain.score, `pair ${i},${j} score`);
      assert.equal(fast.shared, plain.shared, `pair ${i},${j} shared`);
    }
  }
});
