import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncHarness } from './helpers/sync-harness.mjs';

const PLAIN = v => JSON.parse(JSON.stringify(v));

test('状态文件：首次生成 deviceId 并落盘，再次加载复用同一 deviceId', async () => {
  const h = createSyncHarness();
  const state = await h.store.loadState();
  assert.ok(h.format.isValidDeviceId(state.deviceId));
  assert.equal(state.version, 1);
  assert.ok(h.files.has('C:/profile/zotero-graph-sync-state.json'));
  const saved = JSON.parse(h.files.get('C:/profile/zotero-graph-sync-state.json'));
  assert.equal(saved.deviceId, state.deviceId);

  // 新的一次加载（模拟重启）必须沿用文件里的 deviceId，而不是重新生成
  h.store.state = null;
  const again = await h.store.loadState();
  assert.equal(again.deviceId, state.deviceId);
});

test('状态文件损坏时回退默认状态，不抛错', async () => {
  const h = createSyncHarness();
  h.files.set('C:/profile/zotero-graph-sync-state.json', '{not json');
  const state = await h.store.loadState();
  assert.ok(h.format.isValidDeviceId(state.deviceId));
  assert.deepEqual(PLAIN(state.entries), {});
  assert.deepEqual(PLAIN(state.tombstones), {});
});

test('ensureCollection：创建专用分类、复用已有分类、被删后重建', async () => {
  const h = createSyncHarness();
  const first = await h.store.ensureCollection();
  assert.equal(first.created, true);
  assert.equal(first.recreated, false);
  assert.equal(first.collection.name, h.store.COLLECTION_NAME);
  assert.equal(first.collection.libraryID, 1);
  assert.equal(h.store.state.collectionID, first.collection.id);
  assert.equal(h.store.state.collectionKey, first.collection.key);

  const second = await h.store.ensureCollection();
  assert.equal(second.created, false);
  assert.equal(second.recreated, false);
  assert.equal(second.collection.id, first.collection.id);
  assert.equal(h.collections.size, 1);

  // 用户把分类移入回收站（deleted=true）→ 必须新建并把状态指向新分类
  first.collection.deleted = true;
  const third = await h.store.ensureCollection();
  assert.equal(third.created, true);
  assert.equal(third.recreated, true);
  assert.notEqual(third.collection.id, first.collection.id);
  assert.equal(h.store.state.collectionKey, third.collection.key);
});

test('ensureCollection：状态没记录但按名字已存在同名分类时直接复用', async () => {
  const h = createSyncHarness();
  const col = new h.Zotero.Collection();
  col.libraryID = 1;
  col.name = h.store.COLLECTION_NAME;
  await col.saveTx();
  const res = await h.store.ensureCollection();
  assert.equal(res.created, false);
  assert.equal(res.recreated, false);
  assert.equal(res.collection.id, col.id);
});

test('scanCollection：按修订分组、分片还原、忽略普通笔记、识别损坏修订', async () => {
  const h = createSyncHarness();
  const F = h.format;
  const { collection } = await h.store.ensureCollection();
  const key = 'u:3561009:ABCD2345';
  const payload = { v: 1, updatedAt: 1000, provider: 'openalex', seed: null, counts: null, records: [], papers: {} };
  // 小分片强制拆成 2 片
  const enc = F.encodeEntry({ key, deviceId: 'dev-a', payload }, { chunk: 60 });
  assert.ok(enc.total >= 2);
  const notes = await h.store.createNotes(enc.notes, collection.id);

  // 用户手工加进分类的普通笔记：不参与解析，计入 unknown
  await h.store.createNote('<p>hello</p>', collection.id);
  // 另一条被改写过的修订（不同 updatedAt / sha，单分片）：校验和失败，计入 corrupt
  const enc2 = F.encodeEntry({ key, deviceId: 'dev-a', payload: { ...payload, updatedAt: 2000 } }, { chunk: 100000 });
  assert.equal(enc2.total, 1);
  const badHtml = enc2.notes[0].replace(/<pre data-zgl-part="1">([^<]{4})/, '<pre data-zgl-part="1">AAAA');
  assert.notEqual(badHtml, enc2.notes[0]);
  const bad = await h.store.createNote(badHtml, collection.id);

  const scan = await h.store.scanCollection(collection.id);
  assert.equal(scan.totalNotes, notes.length + 2);
  assert.equal(scan.unknown, 1);
  assert.equal(scan.corrupt.length, 1);
  assert.equal(scan.corrupt[0].key, key);
  assert.equal(scan.entries[key].revisions.length, 2); // 正常修订 + 被篡改的修订各成一组
  const good = scan.entries[key].revisions.find(r => r.decoded && r.decoded.ok);
  assert.ok(good, '至少有一组修订应通过校验');
  assert.equal(good.decoded.payload.updatedAt, 1000);
  assert.equal(good.total, enc.total);
  assert.equal(good.noteKeys.length, enc.total);
  assert.deepEqual(PLAIN(good.decoded.payload), payload);
  assert.ok(bad.id > 0);

  // 移入回收站后不再出现在扫描结果里
  await h.store.trashNotes(notes.map(n => n.id));
  const after = await h.store.scanCollection(collection.id);
  assert.equal(after.totalNotes, 2);
  assert.equal(after.entries[key].revisions.every(r => !r.decoded || !r.decoded.ok), true);
});

test('scanCollection：墓碑单独归组，带 updatedAt/deviceId', async () => {
  const h = createSyncHarness();
  const F = h.format;
  const { collection } = await h.store.ensureCollection();
  const key = 'u:3561009:ZZZZ9999';
  const html = F.encodeTombstone(key, 1700000000000, 'dev-b');
  const note = await h.store.createNote(html, collection.id);
  const scan = await h.store.scanCollection(collection.id);
  assert.equal(scan.tombstones[key].length, 1);
  assert.equal(scan.tombstones[key][0].updatedAt, 1700000000000);
  assert.equal(scan.tombstones[key][0].deviceId, 'dev-b');
  assert.equal(scan.tombstones[key][0].noteID, note.id);
  assert.equal(scan.entries[key], undefined);
});

test('saveState 串行落盘并保留 entries / tombstones', async () => {
  const h = createSyncHarness();
  await h.store.loadState();
  h.store.state.entries['u:3561009:AAAA1111'] = {
    rev: 123, sha: 'a'.repeat(64), deviceId: h.store.state.deviceId,
    total: 1, noteIDs: [1], noteKeys: ['I0000001'], updatedAt: 123, writtenAt: 456
  };
  h.store.state.tombstones['u:3561009:BBBB2222'] = {
    rev: 789, deviceId: h.store.state.deviceId,
    noteIDs: [2], noteKeys: ['I0000002'], updatedAt: 789, writtenAt: 790
  };
  assert.equal(await h.store.saveState(), true);
  const disk = JSON.parse(h.files.get('C:/profile/zotero-graph-sync-state.json'));
  assert.equal(disk.entries['u:3561009:AAAA1111'].sha, 'a'.repeat(64));
  assert.equal(disk.tombstones['u:3561009:BBBB2222'].rev, 789);
  assert.equal(disk.version, 1);
});
