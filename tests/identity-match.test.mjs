/**
 * 本地库标题匹配（ZoteroGraphIdentity.match）的回归用例。
 *
 * 背景：0.3.0 真机上点「全图」卡死 17.8 秒，原因是 match() 在 ID 全不命中时
 * 对**整个库**逐条 `item.getField('title')` 现取标题算相似度，几百条记录 ×
 * 几千条目 = 上百万次同步读库，全压在主线程上。改为 buildIndex 时预计算
 * 归一化标题/长度/年份/首作者 + 两条精确剪枝后，测得的耗时回到毫秒级。
 *
 * 这里守两件事：
 *   1. 语义不变——预计算索引与逐条现取的旧路径，对同一批 paper 必须给出
 *      完全相同的 level / item / reason / score；
 *   2. 不再随库规模重复读——`getField('title')` 的调用次数必须与「记录数 ×
 *      条目数」无关，只跟条目数同阶。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../modules/identity.js', import.meta.url));
const context = { console, Zotero: { debug() {} } };
vm.createContext(context);
vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
const Identity = context.ZoteroGraphIdentity;

/** 假的库条目：只实现 match 用到的几个方法，并统计读字段次数 */
function makeItem(id, fields, creators, counter) {
  return {
    id,
    libraryID: 1,
    isRegularItem: () => true,
    getField(name) {
      if (name === 'title') counter.titleReads++;
      return fields[name] || '';
    },
    getCreators: () => creators || []
  };
}

/** 按 buildIndex 的规则造索引：一份带 titleEntries，一份只有 items（旧路径） */
function buildIndexes(items) {
  const withEntries = {
    byDOI: new Map(), byS2: new Map(), byOpenAlex: new Map(),
    byPMID: new Map(), byArxiv: new Map(),
    items: [], titleEntries: [], matchCache: new Map()
  };
  const legacy = {
    byDOI: new Map(), byS2: new Map(), byOpenAlex: new Map(),
    byPMID: new Map(), byArxiv: new Map(),
    items: [], matchCache: new Map()
  };
  for (const item of items) {
    const doi = Identity.normalizeDOI(item.getField('DOI'));
    if (doi) {
      withEntries.byDOI.set(doi, item);
      legacy.byDOI.set(doi, item);
    }
    withEntries.items.push(item);
    legacy.items.push(item);
    const norm = Identity.normalizeTitle(item.getField('title'));
    if (norm) {
      withEntries.titleEntries.push({
        item,
        norm,
        len: norm.length,
        year: Identity.itemYear(item),
        author: Identity.itemFirstAuthor(item)
      });
    }
  }
  return { withEntries, legacy };
}

const LIB = [
  { fields: { title: 'Haptic Virtual Fixtures for Robot-Assisted Manipulation', date: '2007' }, creators: [{ lastName: 'Marayong' }] },
  { fields: { title: 'A review of recent methods and applications of virtual fixtures', date: '2025' }, creators: [{ lastName: 'Li' }] },
  { fields: { title: 'Pseudo-admittance bilateral telemanipulation with guidance virtual fixtures', date: '2006' }, creators: [{ lastName: 'Park' }] },
  { fields: { title: 'A constrained optimization approach to virtual fixtures', date: '2005' }, creators: [{ lastName: 'Li' }] },
  { fields: { title: 'Deep learning for welding: a review', date: '2021' }, creators: [{ lastName: 'Wang' }] },
  { fields: { title: 'Some paper we hold a DOI for', date: '2000', DOI: '10.1109/TRO.2007.1234' }, creators: [{ lastName: 'Doe' }] }
];

const PAPERS = [
  // 1) 标点差异的同一篇（应当 matched）
  { paperId: 'p1', title: 'Haptic Virtual Fixtures for Robot Assisted Manipulation', year: 2007, authors: [{ name: 'Peter Marayong' }] },
  // 2) 只差一个词、年份接近（应当 matched 或 ambiguous，两种实现必须一致）
  { paperId: 'p2', title: 'A constrained optimization approach for virtual fixtures', year: 2005, authors: [{ name: 'Li' }] },
  // 3) 作者不同、年份差很多（应当 missing）
  { paperId: 'p3', title: 'Haptic Virtual Fixtures for Robot-Assisted Manipulation', year: 2019, authors: [{ name: 'Someone Else' }] },
  // 4) 完全无关（应当 missing）
  { paperId: 'p4', title: 'Quantum entanglement in superconducting circuits', year: 2015, authors: [{ name: 'Zhang' }] },
  // 5) 无年份无作者（只有标题能救，应当 missing）
  { paperId: 'p5', title: 'A review of recent methods and applications of virtual fixtures', year: null, authors: [] },
  // 6) 带 DOI 直接命中
  { paperId: 'p6', title: 'whatever', year: 2000, externalIds: { DOI: '10.1109/TRO.2007.1234' } }
];

test('预计算索引与逐条现取给出完全相同的匹配结果', () => {
  const counter = { titleReads: 0 };
  const items = LIB.map((spec, i) => makeItem(i + 1, spec.fields, spec.creators, counter));
  const { withEntries, legacy } = buildIndexes(items);

  for (const paper of PAPERS) {
    const fast = Identity.match(paper, withEntries);
    const slow = Identity.match(paper, legacy);
    assert.equal(fast.level, slow.level, 'paper ' + paper.paperId + ' 级别不一致');
    assert.equal(fast.reason || '', slow.reason || '', 'paper ' + paper.paperId + ' 理由不一致');
    assert.equal(fast.item ? fast.item.id : null, slow.item ? slow.item.id : null,
      'paper ' + paper.paperId + ' 命中的条目不一致');
    if (fast.score !== undefined || slow.score !== undefined) {
      assert.equal(fast.score, slow.score, 'paper ' + paper.paperId + ' 分数不一致');
    }
  }
});

test('getField("title") 的读取次数不随「记录数 × 条目数」增长', () => {
  const counter = { titleReads: 0 };
  const items = [];
  for (let i = 0; i < 2000; i++) {
    items.push(makeItem(i + 1, {
      title: 'Paper number ' + i + ' on some topic in robotics and control',
      date: String(1990 + (i % 30))
    }, [{ lastName: 'Author' + i }], counter));
  }
  const { withEntries } = buildIndexes(items);
  const afterBuild = counter.titleReads;
  assert.equal(afterBuild, 2000, '建索引时每条只该读一次标题');

  // 200 条都带 DOI 不命中的候选（真机上最常见的情况）
  for (let k = 0; k < 200; k++) {
    Identity.match({
      paperId: 'rec' + k,
      title: 'Unrelated reference number ' + k + ' about welding metallurgy',
      year: 2001,
      authors: [{ name: 'Nobody' }]
    }, withEntries);
  }
  // 旧实现这里是 200 × 2000 = 40 万次；新实现一条都不该再多读
  assert.equal(counter.titleReads, afterBuild,
    '匹配阶段不该再读条目字段，实际多读了 ' + (counter.titleReads - afterBuild) + ' 次');
});

test('同一条候选问两遍只算一次（图节点定级 + 写引用记录）', () => {
  const counter = { titleReads: 0 };
  const items = LIB.map((spec, i) => makeItem(i + 1, spec.fields, spec.creators, counter));
  const { withEntries } = buildIndexes(items);
  const paper = PAPERS[0];
  const first = Identity.match(paper, withEntries);
  const readsAfterFirst = counter.titleReads;
  const second = Identity.match(paper, withEntries);
  assert.equal(counter.titleReads, readsAfterFirst, '第二次匹配不该再读字段');
  assert.equal(second.level, first.level);
  assert.equal(second.item, first.item);
});

test('模糊命中仍然命中（预计算没有把相似标题漏掉）', () => {
  const counter = { titleReads: 0 };
  const items = LIB.map((spec, i) => makeItem(i + 1, spec.fields, spec.creators, counter));
  const { withEntries } = buildIndexes(items);
  const hit = Identity.match({
    paperId: 'fuzzy',
    title: 'Haptic Virtual Fixtures for Robot-Assisted Manipulation',
    year: 2007,
    authors: [{ name: 'P. Marayong' }]
  }, withEntries);
  assert.equal(hit.level, 'matched');
  assert.equal(hit.item.id, 1);
});
