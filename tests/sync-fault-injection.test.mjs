// 故障注入：专用分类被用户移入回收站后重建并全量补写、未知格式与未知载荷版本笔记
// 不解析不删除不阻断同步、Notifier 高频事件在防抖窗口内合批只触发一轮拉取。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncHarness, makePayload, sleep } from './helpers/sync-harness.mjs';

const NO_DEBOUNCE = { 'extensions.zotero-graph.syncDebounceMs': 60000 };

async function seedEntry(h, key) {
  const item = h.item(key);
  await h.relations.init();
  await h.relations.saveForItem(item, makePayload());
  return item;
}

async function enabledHarness() {
  const h = createSyncHarness({ prefs: NO_DEBOUNCE });
  const item = await seedEntry(h, 'ABCD2345');
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  return { h, item };
}

test('专用分类被移入回收站：重建新分类、全量补写修订、旧笔记进回收站且不重复', async () => {
  const { h } = await enabledHarness();
  const pkey = 'u:3561009:ABCD2345';
  const colBefore = h.sync.getStatus().collectionID;
  const oldNoteID = h.store.state.entries[pkey].noteIDs[0];
  const oldCol = h.collections.get(colBefore);
  oldCol.deleted = true; // 用户把专用分类移入回收站（笔记本身还不算已删除）

  const res = await h.sync.syncNow();
  assert.equal(res.ok, true);
  assert.equal(res.uploaded, 1, '分类重建后应按本地 relations 全量补写');
  const st = h.sync.getStatus();
  assert.notEqual(st.collectionID, colBefore);
  assert.equal(st.state, 'idle');
  assert.equal(st.pendingUpload, 0);
  assert.equal(st.syncedEntries, 1);
  assert.equal(h.store.state.collectionID, st.collectionID);

  const newCol = h.collections.get(st.collectionID);
  assert.equal(newCol.name, h.store.COLLECTION_NAME);
  assert.equal(newCol.deleted, false);
  const newNoteID = h.store.state.entries[pkey].noteIDs[0];
  assert.notEqual(newNoteID, oldNoteID);
  assert.equal(h.Zotero.Items.get(oldNoteID).deleted, true, '旧分类里的旧笔记应退回收站，避免散落重复');
  assert.equal(h.Zotero.Items.get(newNoteID).deleted, false);
  const scan = await h.store.scanCollection(st.collectionID);
  assert.equal(scan.entries[pkey].revisions.filter(r => r.decoded && r.decoded.ok).length, 1);
  assert.equal(scan.totalNotes, 1);

  // 再同步幂等：不新建第二条
  const again = await h.sync.syncNow();
  assert.equal(again.uploaded, 0);
  assert.equal(again.tombstones, 0);
  assert.equal(h.sync.getStatus().syncedEntries, 1);
  h.sync.disable();
});

test('未知 kind 与未知载荷版本的笔记：不覆盖本地、不删除，只在状态里提示且不阻断正常同步', async () => {
  const h = createSyncHarness({ prefs: NO_DEBOUNCE });
  const F = h.format;
  const pkey = 'u:3561009:ABCD2345';
  // 先建分类并放入三类不该被当成有效修订的笔记
  const { collection } = await h.store.ensureCollection();
  // 1) 用户放进同步分类的普通笔记
  const plain = await h.store.createNote('<p>ordinary note</p>', collection.id);
  // 2) data-zgl-sync=1 但 kind 不认识（未来版本/别的用途）
  const unknownHtml = '<div data-zgl-sync="1" data-zgl-kind="future-kind" data-zgl-key="' + pkey
    + '" data-zgl-rev="999" data-zgl-device="dev-x" data-zgl-sha="' + 'a'.repeat(64)
    + '" data-zgl-part="1/1">future</div>';
  const unknownKind = await h.store.createNote(unknownHtml, collection.id);
  // 3) 已知 kind=entry、sha 自洽但载荷版本 v=99（未来载荷）
  const futureJson = '{"v":99,"updatedAt":1999999999999}';
  const futureSha = F.sha256Hex(futureJson);
  const futureB64 = F.b64Encode(F.utf8ToBytes(futureJson));
  const badVersionHtml = F.buildEntryHtml(pkey, 1999999999999, futureSha, 'dev-future', 1, 1, futureB64);
  const badVersion = await h.store.createNote(badVersionHtml, collection.id);

  // 本地正常条目
  const item = h.item('ABCD2345');
  await h.relations.init();
  await h.relations.saveForItem(item, makePayload());
  const localRev = h.relations.get(item).updatedAt;

  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  const res = await h.sync.syncNow();
  assert.equal(res.ok, true);
  const st = h.sync.getStatus();
  assert.equal(st.state, 'idle');
  assert.equal(st.syncedEntries, 1, '坏笔记不应阻断本地条目的正常上传');
  assert.equal(st.pendingUpload, 0);
  assert.equal(st.corruptCount >= 1, true);
  assert.equal(st.unknownNotes, 2, '普通笔记 + 未知 kind 都只计入 unknown');
  assert.match(st.warning || '', /校验失败/);
  const scan = await h.store.scanCollection(st.collectionID);
  assert.equal(scan.entries[pkey].revisions.filter(r => r.decoded && r.decoded.ok).length, 1);
  assert.equal(scan.corrupt.length, 1);
  // 本地未被未来版本载荷覆盖
  assert.equal(h.relations.get(item).updatedAt, localRev);
  assert.ok(h.relations.get(item).updatedAt < 1999999999999);
  // 三类笔记原样保留
  for (const n of [plain, unknownKind, badVersion]) {
    assert.equal(h.Zotero.Items.get(n.id).deleted, false);
  }
  assert.equal(h.Zotero.Items.get(unknownKind.id).getNote(), unknownHtml);
  assert.match(h.Zotero.Items.get(badVersion.id).getNote(), /data-zgl-rev="1999999999999"/);

  // 再同步：仍能收敛，不重复上传、不清理坏笔记
  const again = await h.sync.syncNow();
  assert.equal(again.ok, true);
  assert.equal(again.uploaded, 0);
  assert.equal(h.sync.getStatus().corruptCount >= 1, true);
  for (const n of [plain, unknownKind, badVersion]) {
    assert.equal(h.Zotero.Items.get(n.id).deleted, false);
  }
  h.sync.disable();
});

test('Notifier 高频事件在防抖窗口内合批，只触发一轮拉取', async () => {
  const { h } = await enabledHarness();
  const pkey = 'u:3561009:ABCD2345';
  const noteID = h.store.state.entries[pkey].noteIDs[0];
  h.sync.PULL_DEBOUNCE_MS = 50;
  let calls = 0;
  const orig = h.sync.syncNow.bind(h.sync);
  h.sync.syncNow = opts => { calls++; return orig(opts); };

  // 一批密集事件（远多于防抖窗口内能处理的轮数）
  for (let i = 0; i < 120; i++) {
    await h.notifierFire(i % 3 === 0 ? 'modify' : 'add', [noteID]);
  }
  await sleep(15);
  assert.equal(calls, 0, '防抖窗口内不应提前触发');
  await sleep(90);
  assert.equal(calls, 1, '窗口内 120 个事件只应合并成一轮拉取');
  // 再等一个窗口也不会补跑旧事件
  await sleep(60);
  assert.equal(calls, 1);
  h.sync.syncNow = orig;
  h.sync.disable();
});
