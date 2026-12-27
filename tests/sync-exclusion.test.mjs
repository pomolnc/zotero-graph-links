// 同步数据排除性：同步专用分类里的条目（含被用户误拖入的普通条目）不进入总览节点与身份索引；
// 以及阶段 3 设置页/偏好接线的小型守护（开关由模块驱动、默认关闭、控件齐全）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function load(rel, extra) {
  const file = ROOT + rel;
  const context = {
    console, JSON, Promise, Date, Math, Object, String, Number, Set, Map, Array, Error,
    RegExp, Boolean,
    ...(extra || {})
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}

function makeItem(key, collections, opts) {
  const o = opts || {};
  return {
    id: o.id || 1,
    key,
    libraryID: 1,
    isRegularItem: () => o.regular !== false,
    getCollections: () => collections || [],
    getField: (name) => (name === 'DOI' || name === 'date' || name === 'extra' ? '' : (o.field || '')),
    getCreators: () => [],
    getDisplayTitle: () => o.field || '',
    isNote: () => false
  };
}

test('overview：同步专用分类里的条目被排除出总览节点', () => {
  const ctx = load('modules/overview.js', {
    ZoteroGraphSync: { getSyncCollectionID: () => 77 }
  });
  const O = ctx.ZoteroGraphOverview;
  const normal = makeItem('AAAA1111', [5], { id: 1, field: 'Normal Paper' });
  const syncMoved = makeItem('BBBB2222', [77], { id: 2, field: 'Accidentally Moved' });
  const inBoth = makeItem('CCCC3333', [5, 77], { id: 3, field: 'Both' });
  assert.equal(O.isSyncExcluded(syncMoved), true);
  assert.equal(O.isSyncExcluded(inBoth), true);
  assert.equal(O.isSyncExcluded(normal), false);

  const coverage = { fetched: 0, unfetched: 0, records: 0 };
  const { nodes } = O._collectNodes([normal, syncMoved, inBoth], {}, coverage);
  assert.equal(nodes.map(n => n.itemKey).join(','), 'AAAA1111');
  assert.equal(coverage.fetched + coverage.unfetched, 1);
});

test('overview：拿不到同步模块或没有集合时照常收录（不误伤）', () => {
  const noSync = load('modules/overview.js', {});
  const item = makeItem('AAAA1111', [77], { id: 1, field: 'X' });
  assert.equal(noSync.ZoteroGraphOverview.isSyncExcluded(item), false);
  const noCollections = load('modules/overview.js', {
    ZoteroGraphSync: { getSyncCollectionID: () => 77 }
  });
  const plain = { key: 'DDDD4444', libraryID: 1 };
  assert.equal(noCollections.ZoteroGraphOverview.isSyncExcluded(plain), false);
});

test('identity：同步分类里的普通条目不会被当成库内匹配目标；笔记照旧被过滤', async () => {
  const items = [
    makeItem('AAAA1111', [5], { id: 1, field: 'Normal' }),
    makeItem('BBBB2222', [77], { id: 2, field: 'Moved' }),
    makeItem('CCCC3333', [77], { id: 3, field: 'SyncNote', regular: false })
  ];
  const Zotero = {
    debug: () => {},
    Libraries: { getAll: () => [{ libraryID: 1 }], userLibraryID: 1 },
    Items: {
      async getAll() { return items.map(it => it.id); },
      async getAsync(ids) { return items.filter(it => ids.includes(it.id)); }
    }
  };
  const ctx = load('modules/identity.js', {
    Zotero,
    ZoteroGraphSync: { getSyncCollectionID: () => 77 }
  });
  const I = ctx.ZoteroGraphIdentity;
  assert.equal(I.isSyncExcluded(items[0]), false);
  assert.equal(I.isSyncExcluded(items[1]), true);
  const index = await I.buildIndex([1]);
  assert.equal(index.items.map(it => it.key).join(','), 'AAAA1111');
  assert.equal(index.byDOI.size, 0);
});

test('设置页守护：同步开关默认关闭、控件齐全、开关不直接绑定 preference', () => {
  const prefs = fs.readFileSync(ROOT + 'prefs.js', 'utf8');
  assert.match(prefs, /pref\("extensions\.zotero-graph\.syncEnabled",\s*false\)/);
  assert.match(prefs, /pref\("extensions\.zotero-graph\.syncDebounceMs",\s*\d+\)/);

  const xhtml = fs.readFileSync(ROOT + 'content/preferences.xhtml', 'utf8');
  for (const id of ['zg-sync-enabled', 'zg-sync-now', 'zg-sync-status',
    'zg-sync-progress-wrap', 'zg-sync-progress', 'zg-sync-progress-text', 'zg-sync-hint']) {
    assert.ok(xhtml.includes('id="' + id + '"'), '设置页缺少控件 #' + id);
  }
  // 开关必须先校验账号/建分类再落偏好，所以不能挂 preference 属性（挂上会被 XUL 直接改写偏好）
  const checkboxTag = /<html:input[^>]*id="zg-sync-enabled"[^>]*>/.exec(xhtml);
  assert.ok(checkboxTag, '找不到同步开关');
  assert.equal(/preference=/.test(checkboxTag[0]), false);

  const script = fs.readFileSync(ROOT + 'content/preferences.js', 'utf8');
  assert.match(script, /sync\.enable\(\)/);
  assert.match(script, /sync\.disable\(\)/);
  assert.match(script, /sync\.syncNow\(/);
  assert.match(script, /__zoteroGraph/);
});
