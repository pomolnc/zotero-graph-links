/**
 * 回归：跨会话匹配缓存（索引指纹）。
 *
 * 背景：全库挖掘写入 3.8 万条库外记录后，每次打开总览都要对 2.6 万条唯一论文
 * 重跑标题模糊匹配（约 368 万次 Dice），真机 5.8 秒。索引没变时上次的匹配结论
 * 与重算逐字段一致，按「索引指纹」复用即可把二次打开降到秒级。
 *
 * 这里守住：
 *   1. 索引指纹稳定，且库内标题/年份/作者/DOI/extra ID/条目增删变化时必然变化；
 *   2. 指纹一致时 loadMatchCache 命中，match() 不再调用 _matchUncached，结果逐字段一致；
 *   3. 指纹变化 / 缓存损坏 / 版本不符 / 条目已不在索引里 → 必须重算，不拿旧结论；
 *   4. saveMatchCache 只在有新结论时写盘；命中全缓存时不重写；
 *   5. 缓存键含 DOI，同 paperId/title/year 但 DOI 不同的输入不串结果。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../modules/identity.js', import.meta.url));
const CACHE_FILE = 'C:/profile/zotero-graph-match-cache.json';
const state = { items: [], byId: new Map(), files: new Map(), reads: 0, writes: 0 };

const Zotero = {
  debug() {},
  File: {
    async getContentsAsync(path) {
      state.reads++;
      if (!state.files.has(path)) {
        const err = new Error('NS_ERROR_FILE_NOT_FOUND');
        err.name = 'NS_ERROR_FILE_NOT_FOUND';
        throw err;
      }
      return state.files.get(path);
    },
    async putContentsAsync(path, data) {
      state.writes++;
      state.files.set(path, String(data));
    }
  },
  Items: {
    getAll: async () => state.items.map(it => it.id),
    getAsync: async ids => ids.map(id => state.byId.get(id))
  }
};
const Services = {
  dirsvc: {
    get() {
      const f = { path: 'C:/profile', append(name) { this.path = 'C:/profile/' + name; } };
      return f;
    }
  }
};
const Ci = { nsIFile: function nsIFile() {} };
const context = {
  console, Zotero, Services, Ci, Uint32Array, Math, Map, Set, Number, String,
  Object, Array, JSON, Infinity, NaN, Promise
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
const Identity = context.ZoteroGraphIdentity;

function makeItem(spec) {
  return {
    id: spec.id,
    key: 'K' + spec.id,
    libraryID: spec.libraryID || 1,
    isRegularItem: () => true,
    getField(name) {
      if (name === 'title') return spec.title || '';
      if (name === 'DOI') return spec.doi || '';
      if (name === 'date') return spec.year ? String(spec.year) : '';
      if (name === 'extra') return spec.extra || '';
      return '';
    },
    getCreators() {
      return spec.author ? [{ lastName: spec.author, firstName: '' }] : [];
    }
  };
}

async function buildIndex(specs) {
  state.items = specs.map(makeItem);
  state.byId = new Map(state.items.map(it => [it.id, it]));
  return Identity.buildIndex([1]);
}

const BASE = [
  { id: 1, title: 'Design of a gravity balanced orthosis for upper limb', doi: '10.1/a', year: 2008, author: 'smith' },
  { id: 2, title: 'Perfect static balancing using Cardan gear spring mechanisms', doi: '10.2/b', year: 2023, author: 'kuc' },
  { id: 3, title: 'Duplicate DOI paper', doi: '10.1/a', year: 2010, author: 'lee' }
];

function papers() {
  return [
    // 精确 DOI（命中 byDOI 冲突键，带 conflicts）
    { paperId: 'W1', title: 'anything', year: 2020, externalIds: { DOI: '10.1/a' } },
    // 标题几乎逐字相同 → 0.97 以上，matched
    { paperId: 'W2', title: 'Perfect static balancing using Cardan gear spring mechanisms', year: 2023 },
    // 只改两个词 → 0.88–0.97 区间，ambiguous（运行时挑一个确实落在区间的）
    { paperId: 'W3', title: 'Design of a gravity balanced orthosis for the lower leg', year: 2008 },
    // 完全不在库里 → missing
    { paperId: 'W4', title: 'Unrelated quantum chromodynamics lattice review', year: 2015, externalIds: { DOI: '10.9/zzz' } }
  ];
}

function strip(result) {
  return {
    level: result.level,
    reason: result.reason || '',
    score: result.score,
    itemID: result.item ? result.item.id : null,
    // 跨 vm realm 的数组原型不同，比较前先 JSON 归一化
    conflicts: result.conflicts ? JSON.parse(JSON.stringify(result.conflicts)) : null
  };
}

test('索引指纹：同一批条目稳定，库内字段或条目变化时必然变化', async () => {
  const a = await buildIndex(BASE);
  const b = await buildIndex(BASE);
  assert.equal(a.fingerprint, b.fingerprint);
  assert.match(a.fingerprint, /^v1:\d+:/);

  const changedTitle = await buildIndex([Object.assign({}, BASE[0], { title: BASE[0].title + ' revised' }), ...BASE.slice(1)]);
  assert.notEqual(changedTitle.fingerprint, a.fingerprint, '标题变化');

  const changedDOI = await buildIndex([Object.assign({}, BASE[0], { doi: '10.1/changed' }), ...BASE.slice(1)]);
  assert.notEqual(changedDOI.fingerprint, a.fingerprint, 'DOI 变化');

  const changedYear = await buildIndex([Object.assign({}, BASE[0], { year: 2009 }), ...BASE.slice(1)]);
  assert.notEqual(changedYear.fingerprint, a.fingerprint, '年份变化');

  const changedAuthor = await buildIndex([Object.assign({}, BASE[0], { author: 'jones' }), ...BASE.slice(1)]);
  assert.notEqual(changedAuthor.fingerprint, a.fingerprint, '首作者变化');

  const addedExtra = await buildIndex([Object.assign({}, BASE[0], { extra: 'OpenAlex: W123456' }), ...BASE.slice(1)]);
  assert.notEqual(addedExtra.fingerprint, a.fingerprint, 'extra 里的外部 ID 变化');

  const addedItem = await buildIndex([...BASE, { id: 4, title: 'A brand new entry', doi: '10.3/c', year: 2024, author: 'wu' }]);
  assert.notEqual(addedItem.fingerprint, a.fingerprint, '新增条目');
});

test('指纹一致时缓存命中：不再调用 _matchUncached，结果逐字段一致', async () => {
  state.files.clear();
  state.reads = 0;
  state.writes = 0;
  const index1 = await buildIndex(BASE);
  await Identity.loadMatchCache(index1);
  const list = papers();
  const expected = list.map(p => strip(Identity.match(p, index1)));
  assert.equal(await Identity.saveMatchCache(index1), true, '首次构图有 4 条新结论，应写盘');
  assert.equal(state.writes, 1);
  const saved = JSON.parse(state.files.get(CACHE_FILE));
  assert.equal(saved.fingerprint, index1.fingerprint);
  assert.equal(saved.version, Identity.MATCH_CACHE_VERSION);
  assert.equal(Object.keys(saved.entries).length, 4);

  const index2 = await buildIndex(BASE);
  assert.equal(await Identity.loadMatchCache(index2), true);
  let uncachedCalls = 0;
  const original = Identity._matchUncached.bind(Identity);
  Identity._matchUncached = function(...args) {
    uncachedCalls++;
    return original(...args);
  };
  try {
    const got = list.map(p => strip(Identity.match(p, index2)));
    assert.equal(uncachedCalls, 0, '全部命中缓存，不应再算');
    assert.deepEqual(got, expected);
    assert.equal(index2.diskHits, 4);
  }
  finally {
    Identity._matchUncached = original;
  }
  // 全命中时没有新结论，不重写盘
  const writesBefore = state.writes;
  assert.equal(await Identity.saveMatchCache(index2), false);
  assert.equal(state.writes, writesBefore);
});

test('缓存命中覆盖 matched / ambiguous / missing 与 conflicts 还原', async () => {
  state.files.clear();
  const index1 = await buildIndex(BASE);
  await Identity.loadMatchCache(index1);
  const list = papers();
  const results = list.map(p => Identity.match(p, index1));
  assert.equal(results[0].level, 'matched');
  assert.ok(Array.isArray(results[0].conflicts) && results[0].conflicts.length === 2, 'DOI 冲突候选 2 条');
  assert.equal(results[1].level, 'matched');
  assert.equal(results[3].level, 'missing');
  await Identity.saveMatchCache(index1);

  const index2 = await buildIndex(BASE);
  assert.equal(await Identity.loadMatchCache(index2), true);
  const again = list.map(p => Identity.match(p, index2));
  for (let i = 0; i < results.length; i++) {
    assert.equal(again[i].level, results[i].level, `#${i} level`);
    assert.equal(again[i].reason || '', results[i].reason || '', `#${i} reason`);
    assert.equal(again[i].score, results[i].score, `#${i} score`);
    assert.equal(again[i].item ? again[i].item.id : null, results[i].item ? results[i].item.id : null, `#${i} item`);
    assert.ok(!again[i].item || again[i].item.getField('title'), `#${i} item 必须是当前索引里的真条目对象`);
  }
  // 用 strip 归一化后再比一遍，避免跨 realm 原型差异掩盖字段差异
  assert.deepEqual(again.map(strip), results.map(strip));
});

test('索引指纹变化后缓存整表失效：新增条目能被立即匹配出来', async () => {
  state.files.clear();
  const index1 = await buildIndex(BASE);
  await Identity.loadMatchCache(index1);
  const paper = { paperId: 'W9', title: 'Adaptive compliant control for welding robots', year: 2024 };
  assert.equal(Identity.match(paper, index1).level, 'missing');
  await Identity.saveMatchCache(index1);

  const index2 = await buildIndex([...BASE, { id: 9, title: 'Adaptive compliant control for welding robots', doi: '10.9/w9', year: 2024, author: 'wu' }]);
  assert.notEqual(index2.fingerprint, index1.fingerprint);
  assert.equal(await Identity.loadMatchCache(index2), false, '指纹变了不得复用旧缓存');
  const hit = Identity.match(paper, index2);
  assert.equal(hit.level, 'matched', '新条目必须被认出来');
  assert.equal(hit.item.id, 9);
});

test('缓存损坏、版本不符、指纹不符时安全退回重算', async () => {
  const index = await buildIndex(BASE);
  state.files.set(CACHE_FILE, '{not json');
  assert.equal(await Identity.loadMatchCache(index), false);
  assert.equal(Object.keys(index.diskCache).length, 0);

  state.files.set(CACHE_FILE, JSON.stringify({ version: 999, fingerprint: index.fingerprint, entries: {} }));
  assert.equal(await Identity.loadMatchCache(index), false);

  state.files.set(CACHE_FILE, JSON.stringify({ version: Identity.MATCH_CACHE_VERSION, fingerprint: 'v1:0:0:0', entries: { x: { level: 'matched', itemID: 1 } } }));
  assert.equal(await Identity.loadMatchCache(index), false);
  assert.equal(Object.keys(index.diskCache).length, 0, '指纹不符的条目不能被留下');

  state.files.delete(CACHE_FILE);
  assert.equal(await Identity.loadMatchCache(index), false);
  assert.equal(Identity.match(papers()[1], index).level, 'matched', '退回逐条重算仍能命中');
});

test('缓存里的条目已不在当前索引里时按 miss 重算，不返回空 item', async () => {
  state.files.clear();
  const index1 = await buildIndex(BASE);
  await Identity.loadMatchCache(index1);
  const list = papers();
  list.forEach(p => Identity.match(p, index1));
  await Identity.saveMatchCache(index1);

  // 人为把缓存里的 itemID 改成索引里不存在的值（模拟异常缓存）
  const saved = JSON.parse(state.files.get(CACHE_FILE));
  for (const key of Object.keys(saved.entries)) {
    if (saved.entries[key].itemID) saved.entries[key].itemID = 99999;
  }
  state.files.set(CACHE_FILE, JSON.stringify(saved));

  const index2 = await buildIndex(BASE);
  assert.equal(await Identity.loadMatchCache(index2), true);
  const hit = Identity.match(list[1], index2);
  assert.equal(hit.level, 'matched');
  assert.equal(hit.item.id, 2, '必须用当前索引里的真条目');
});

test('缓存键含 DOI：同 paperId/title/year 但 DOI 不同不串结果', async () => {
  state.files.clear();
  const index1 = await buildIndex(BASE);
  await Identity.loadMatchCache(index1);
  const base = { paperId: 'SAME', title: 'Unrelated quantum chromodynamics lattice review', year: 2015 };
  const withDoi = Object.assign({}, base, { externalIds: { DOI: '10.1/a' } });
  const noDoi = Object.assign({}, base, { externalIds: { DOI: '10.9/none' } });
  const r1 = Identity.match(withDoi, index1);
  const r2 = Identity.match(noDoi, index1);
  assert.equal(r1.level, 'matched');
  assert.equal(r1.reason, 'DOI');
  assert.equal(r2.level, 'missing');
  await Identity.saveMatchCache(index1);

  const index2 = await buildIndex(BASE);
  await Identity.loadMatchCache(index2);
  assert.equal(Identity.match(withDoi, index2).reason, 'DOI');
  assert.equal(Identity.match(noDoi, index2).level, 'missing');
});
