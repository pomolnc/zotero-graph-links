/**
 * P0 回归：导入去重 + 索引冲突可见/同库优先。
 *
 * 真实库允许同一 DOI 对应多条条目（重复录入），也允许同一篇文献在个人库与群组库
 * 各有一条。旧实现 buildIndex 直接 Map.set，后遍历到的覆盖先到的；importPaper
 * 完全不查重，重复点「导入」就多一条。这里守住：
 *   1. 精确 ID 多值冲突被记录，主选固定为 itemID 最小者（不随遍历顺序漂移）；
 *   2. match() 传 opts.libraryID 时优先同库条目，且缓存按 libraryID 隔离；
 *   3. findExisting() 能给出 matched / ambiguous；
 *   4. importPaper 命中已有条目时默认打开已有条目而不新建；疑似时给出警告。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('../modules/identity.js', import.meta.url));

function makeItem(id, libraryID, fields) {
  return {
    id,
    libraryID,
    key: fields.key || ('KEY' + id),
    isRegularItem: () => true,
    getField(name) { return fields[name] || ''; },
    getCreators() { return fields.creators || []; }
  };
}

function makeEnv(items, opts = {}) {
  const created = [];
  const selected = [];
  const confirms = [];
  const Zotero = {
    debug() {},
    Libraries: { userLibraryID: 1 },
    Items: {
      async getAll(libraryID) {
        return items.filter(item => item.libraryID === libraryID).map(item => item.id);
      },
      async getAsync(ids) {
        return ids.map(id => items.find(item => item.id === id)).filter(Boolean);
      }
    },
    // 与真实 Zotero.Item 一致：构造器只收 itemType 一个参数，传第二个参数要报错
    Item: function ZoteroItem(type) {
      if (arguments.length > 1) {
        throw new Error('Zotero.Item constructor only takes one parameter');
      }
      const fields = {};
      const tags = [];
      const item = {
        id: 9000 + created.length,
        libraryID: 1,
        key: 'NEW' + String(created.length).padStart(5, '0'),
        type,
        fields,
        tags,
        setField(name, value) { fields[name] = value; },
        getField(name) { return fields[name] || ''; },
        setCreators(creators) { fields.creators = creators; },
        addTag(tag) { tags.push(tag); },
        async saveTx() { item.saved = true; created.push(item); return true; }
      };
      return item;
    },
    getMainWindow() {
      return {
        ZoteroPane: {
          getSelectedLibraryIDs: () => [opts.selectedLibraryID || 1],
          selectItem: async id => { selected.push(id); }
        }
      };
    }
  };
  const Services = {
    prompt: {
      confirm(win, title, text) {
        confirms.push({ title, text });
        if (typeof opts.confirm === 'function') return opts.confirm(title, text, confirms.length);
        return true;
      }
    }
  };
  const context = {
    console, Zotero, Services, Promise, Object, String, Number, Array, Set, Map, JSON
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(FILE, 'utf8'), context, { filename: FILE });
  return { Identity: context.ZoteroGraphIdentity, created, selected, confirms, Zotero };
}

test('duplicate DOI across entries is recorded and primary pick is the smaller item id', async () => {
  const low = makeItem(5, 2, { title: 'Duplicate in group', DOI: '10.1/DUP', key: 'DUP2' });
  const high = makeItem(10, 1, { title: 'Duplicate in user library', DOI: '10.1/dup', key: 'DUP1' });
  const { Identity } = makeEnv([high, low]);

  const index = await Identity.buildIndex([1, 2]);
  const conflictKey = 'byDOI\u0000' + '10.1/dup';
  const list = index.conflicts.get(conflictKey);
  assert.ok(list, '冲突必须进 index.conflicts');
  assert.equal(list.length, 2);
  assert.equal(Array.from(list, item => item.id).join(','), '5,10', '候选按 itemID 升序稳定排列');
  assert.equal(index.byDOI.get('10.1/dup').id, 5, '默认主选 itemID 最小者，不随先来后到漂移');

  const paper = { paperId: 'P1', title: 'whatever', externalIds: { DOI: '10.1/dup' } };
  const noOpts = Identity.match(paper, index);
  assert.equal(noOpts.item.id, 5);
  assert.equal(noOpts.reason, 'DOI');
  assert.equal(noOpts.conflicts.length, 2);
  assert.equal(noOpts.conflicts[0].libraryID, 2);

  const userLib = Identity.match(paper, index, { libraryID: 1 });
  assert.equal(userLib.item.id, 10, '同库优先：即使用户库条目 itemID 更大');
  assert.equal(userLib.item.libraryID, 1);

  const groupLib = Identity.match(paper, index, { libraryID: 2 });
  assert.equal(groupLib.item.id, 5, '同库优先：群组库命中群组库条目');
  assert.equal(groupLib.item.libraryID, 2);
});

test('match cache separates the same candidate by preferred library', async () => {
  const low = makeItem(5, 2, { title: 'B', DOI: '10.1/cache', key: 'C2' });
  const high = makeItem(10, 1, { title: 'A', DOI: '10.1/cache', key: 'C1' });
  const { Identity } = makeEnv([low, high]);
  const index = await Identity.buildIndex([1, 2]);
  const paper = { paperId: 'P-cache', title: 'P', externalIds: { DOI: '10.1/cache' } };

  const first = Identity.match(paper, index, { libraryID: 1 });
  const second = Identity.match(paper, index, { libraryID: 2 });
  assert.equal(first.item.id, 10);
  assert.equal(second.item.id, 5, '后一次不能命中前一次 libraryID 的缓存结果');
  assert.equal(index.matchCache.size, 2);
});

test('non-DOI external identifiers also record conflicts', async () => {
  const a = makeItem(1, 1, { title: 'OA one', extra: 'OpenAlex: W12345', key: 'OA1' });
  const b = makeItem(2, 2, { title: 'OA two', extra: 'OpenAlex: W12345', key: 'OA2' });
  const { Identity } = makeEnv([a, b]);
  const index = await Identity.buildIndex([1, 2]);
  assert.equal(index.conflicts.get('byOpenAlex\u0000w12345').length, 2);
  const hit = Identity.match({
    paperId: 'p', title: 'x', externalIds: { OpenAlexID: 'W12345' }
  }, index, { libraryID: 2 });
  assert.equal(hit.item.id, 2);
  assert.equal(hit.reason, 'OpenAlex ID');
  assert.equal(hit.conflicts.length, 2);
});

test('findExisting reports matched in the requested library', async () => {
  const user = makeItem(1, 1, { title: 'User copy', DOI: '10.1/x', key: 'U1' });
  const group = makeItem(2, 2, { title: 'Group copy', DOI: '10.1/x', key: 'G1' });
  const { Identity } = makeEnv([user, group]);
  const hit = await Identity.findExisting({
    paperId: 'p', title: 'x', externalIds: { DOI: '10.1/x' }
  }, 2);
  assert.equal(hit.level, 'matched');
  assert.equal(hit.item.id, 2, '只查目标库，不会把另一个库的同 DOI 条目当结果');
  assert.equal(hit.reason, 'DOI');
});

test('findExisting reports ambiguous for a fuzzy title hit', async () => {
  const item = makeItem(1, 1, {
    title: 'A constrained optimization approach to virtual fixtures',
    date: '2005',
    creators: [{ lastName: 'Li', firstName: 'X' }],
    key: 'FUZZ1'
  });
  const { Identity } = makeEnv([item]);
  const hit = await Identity.findExisting({
    paperId: 'p-fuzzy',
    title: 'A constrained optimization approach for virtual fixtures',
    year: 2005,
    authors: [{ name: 'X Li' }]
  }, 1);
  assert.equal(hit.level, 'ambiguous');
  assert.equal(hit.item.id, 1);
});

test('importPaper opens the existing item instead of creating a duplicate', async () => {
  const existing = makeItem(1, 1, { title: 'Existing paper', DOI: '10.1/exist', key: 'EXIST1' });
  const { Identity, created, selected, confirms } = makeEnv([existing]);
  const result = await Identity.importPaper({
    paperId: 'p', title: 'Imported title', externalIds: { DOI: '10.1/exist' }
  });
  assert.equal(result, existing, '返回已有条目');
  assert.equal(created.length, 0, '命中已有条目时绝不能新建');
  assert.equal(confirms.length, 1);
  assert.equal(confirms[0].title, '库内已收录');
  assert.deepEqual(selected, [1], '必须选中已有条目，方便用户直接查看');
  assert.equal(Identity.lastImport.reused, true);
  assert.equal(Identity.lastImport.item, existing);
});

test('importPaper aborts when the user declines opening the existing item', async () => {
  const existing = makeItem(1, 1, { title: 'Existing paper', DOI: '10.1/no', key: 'NO1' });
  const { Identity, created, selected } = makeEnv([existing], { confirm: () => false });
  const result = await Identity.importPaper({
    paperId: 'p', title: 'Duplicate', externalIds: { DOI: '10.1/no' }
  });
  assert.equal(result, null);
  assert.equal(created.length, 0);
  assert.deepEqual(selected, []);
});

test('importPaper creates a new item when nothing matches', async () => {
  const other = makeItem(1, 1, { title: 'Unrelated', DOI: '10.1/other', key: 'OTH1' });
  const { Identity, created, confirms } = makeEnv([other]);
  const result = await Identity.importPaper({
    paperId: 'p', title: 'Brand new paper', year: 2024,
    authors: [{ name: 'Ada Lovelace' }],
    externalIds: { DOI: 'https://doi.org/10.1/new' }
  });
  assert.equal(created.length, 1);
  assert.equal(result, created[0]);
  assert.equal(result.getField('DOI'), '10.1/new', 'DOI 必须归一化后写入');
  assert.equal(result.getField('title'), 'Brand new paper');
  assert.equal(confirms.length, 1);
  assert.equal(Identity.lastImport.reused, false);
  assert.deepEqual(result.tags, ['zotero-graph-import']);
});

test('importPaper warns on an ambiguous existing item and honors cancel', async () => {
  const existing = makeItem(1, 1, {
    title: 'A constrained optimization approach to virtual fixtures',
    date: '2005',
    creators: [{ lastName: 'Li', firstName: 'X' }],
    key: 'FUZZ2'
  });
  const paper = {
    paperId: 'p-fuzzy',
    title: 'A constrained optimization approach for virtual fixtures',
    year: 2005,
    authors: [{ name: 'X Li' }]
  };

  const cancelled = makeEnv([existing], { confirm: () => false });
  const noCreate = await cancelled.Identity.importPaper(paper);
  assert.equal(noCreate, null);
  assert.equal(cancelled.created.length, 0);
  assert.match(cancelled.confirms[0].text, /疑似/);

  const accepted = makeEnv([existing], { confirm: () => true });
  const created = await accepted.Identity.importPaper(paper);
  assert.equal(accepted.created.length, 1);
  assert.equal(created, accepted.created[0]);
  assert.match(accepted.confirms[0].text, /疑似/);
  assert.equal(accepted.Identity.lastImport.reused, false);
});

test('paperFromRecord converts persisted record fields for importPaper', () => {
  const { Identity } = makeEnv([]);
  const paper = Identity.paperFromRecord({
    paperId: 'W1', title: 'T', year: 2012,
    authors: ['A B', { name: 'C D' }, ''], venue: 'V',
    doi: 'https://doi.org/10.1/X', url: 'https://u'
  });
  assert.equal(paper.paperId, 'W1');
  assert.equal(paper.title, 'T');
  assert.equal(paper.year, 2012);
  assert.equal(paper.venue, 'V');
  assert.equal(paper.externalIds.DOI, 'https://doi.org/10.1/X');
  assert.equal(paper.url, 'https://u');
  assert.deepEqual(JSON.parse(JSON.stringify(paper.authors)),
    [{ name: 'A B' }, { name: 'C D' }]);
  const empty = Identity.paperFromRecord(null);
  assert.equal(empty.title, '');
  assert.equal(empty.authors.length, 0);
});

test('importPaper silent mode creates without confirm and respects libraryID', async () => {
  const { Identity, created, confirms } = makeEnv([], { selectedLibraryID: 1 });
  const paper = Identity.paperFromRecord({
    paperId: 'W9', title: 'Sidebar created', year: 2008,
    authors: ['Bill Ross'], venue: 'Springer', doi: '10.1/side', url: ''
  });
  const item = await Identity.importPaper(paper, null, { silent: true, libraryID: 2 });
  assert.equal(created.length, 1);
  assert.equal(item.libraryID, 2, '显式 libraryID 优先于主窗选中库');
  assert.equal(confirms.length, 0, '静默创建不弹确认框');
  assert.equal(item.getField('title'), 'Sidebar created');
  assert.equal(item.getField('DOI'), '10.1/side');
  assert.equal(item.getField('publicationTitle'), 'Springer');
  assert.equal(item.getField('date'), '2008');
  assert.deepEqual(JSON.parse(JSON.stringify(item.tags)), ['zotero-graph-import']);
  assert.equal(Identity.lastImport.reused, false);
});

test('importPaper silent mode reuses an existing matched item without prompt', async () => {
  const existing = makeItem(1, 1, { title: 'Existing paper', DOI: '10.1/exist', key: 'EXIST1' });
  const { Identity, created, confirms, selected } = makeEnv([existing]);
  const result = await Identity.importPaper({
    paperId: 'p', title: 'Imported title', externalIds: { DOI: '10.1/exist' }
  }, null, { silent: true });
  assert.equal(result, existing);
  assert.equal(created.length, 0, '命中已有条目时不新建');
  assert.equal(confirms.length, 0, '静默模式不弹确认框');
  assert.deepEqual(selected, [], '静默模式不替用户切换选中条目');
  assert.equal(Identity.lastImport.reused, true);
});

test('placeholder DOI values are filtered out instead of colliding', async () => {
  const a = makeItem(1, 1, { title: 'Paper A', DOI: 'undefined', key: 'UNDEF1' });
  const b = makeItem(2, 1, { title: 'Paper B', DOI: 'N/A', key: 'NA00001' });
  const real = makeItem(3, 1, { title: 'Paper C', DOI: 'https://doi.org/10.1/Real', key: 'REAL001' });
  const { Identity } = makeEnv([a, b, real]);

  assert.equal(Identity.normalizeDOI('undefined'), '');
  assert.equal(Identity.normalizeDOI('DOI: NULL'), '');
  assert.equal(Identity.normalizeDOI(' n/a '), '');
  assert.equal(Identity.normalizeDOI('https://doi.org/10.1/Real'), '10.1/real');

  const index = await Identity.buildIndex([1]);
  assert.equal(index.byDOI.has('undefined'), false, '占位串不能进 byDOI');
  assert.equal(index.byDOI.has('n/a'), false);
  assert.equal(index.byDOI.get('10.1/real').id, 3, '真实 DOI 照常归一化入库');

  const hit = Identity.match({
    paperId: 'p', title: 'No such title', externalIds: { DOI: 'undefined' }
  }, index);
  assert.equal(hit.level, 'missing', '占位 DOI 不能被当成库内命中');
});
