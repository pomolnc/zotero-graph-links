import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSyncHarness, projectForTest, makePayload, sleep
} from './helpers/sync-harness.mjs';

const PLAIN = v => JSON.parse(JSON.stringify(v));

/** 种一条本地 relations 并补上本地匹配字段（验证远端合并时 local* 不丢、也不外传）。 */
async function seedEntry(h, item, local) {
  await h.relations.init();
  await h.relations.saveForItem(item, makePayload());
  if (local !== false) {
    const entry = h.relations.get(item);
    entry.records[0].localLevel = 'matched';
    entry.records[0].localItemID = 42;
    entry.records[0].localLibraryID = 1;
    entry.records[0].localConflicts = 0;
    entry.records[0].localReason = 'created';
    await h.relations.save();
  }
}

async function liveNotesFor(h, colID, pkey) {
  const scan = await h.store.scanCollection(colID);
  const out = [];
  for (const rev of (((scan.entries || {})[pkey] || {}).revisions || [])) {
    out.push({ kind: 'entry', updatedAt: rev.updatedAt, noteIDs: rev.noteIDs, decoded: rev.decoded });
  }
  for (const t of ((scan.tombstones || {})[pkey] || [])) out.push({ kind: 'tomb', updatedAt: t.updatedAt, noteID: t.noteID });
  return out;
}

test('启用 → 首次全量上传：本地 relations 投影成专用分类里的一条修订笔记并记录状态', async () => {
  const h = createSyncHarness();
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  const enabled = await h.sync.enable();
  assert.equal(enabled.enabled, true);
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  assert.equal(status.state, 'idle');
  assert.equal(status.localEntries, 1);
  assert.equal(status.syncedEntries, 1);
  assert.equal(status.pendingUpload, 0);
  assert.equal(status.collectionName, h.store.COLLECTION_NAME);

  const pkey = 'u:1000001:ABCD2345';
  const notes = await liveNotesFor(h, status.collectionID, pkey);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'entry');
  assert.equal(notes[0].decoded.ok, true);
  const payload = PLAIN(notes[0].decoded.payload);
  assert.equal(payload.records.length, 2);
  assert.equal(payload.records.some(r => r.paperId === 'W1'), true);
  // 同步载荷绝不带 local* 字段
  assert.equal(payload.records.every(r => !Object.keys(r).some(k => k.startsWith('local'))), true);
  // 元数据在 papers 表里
  assert.equal(payload.papers.W1.title, 'Ref One');
  // 状态文件记录了可移植键与笔记 key
  const rec = h.store.state.entries[pkey];
  assert.equal(rec.rev, h.relations.get(item).updatedAt);
  assert.equal(rec.sha, notes[0].decoded.sha);
  assert.equal(rec.noteKeys.length, 1);
  // 专用分类里只有同步笔记，且它仍是 note 而非 regular item
  const all = await h.Zotero.Items.getAll(1, true, false);
  assert.equal(all.every(it => it.isNote() && !it.isRegularItem()), true);
  assert.equal(h.relations.get(item).records[0].localLevel, 'matched');
  h.sync.disable();
});

test('回声抑制：自己的修订被 Notifier 扫回来判 noop，不新建修订、不回写', async () => {
  const h = createSyncHarness();
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  const before = await liveNotesFor(h, status.collectionID, pkey);
  assert.equal(before.length, 1);
  const noteIDs = before[0].noteIDs;

  // 模拟 Zotero 把自己刚保存的笔记事件丢回来
  await h.notifierFire('modify', noteIDs);
  const res = await h.sync.syncNow();
  assert.equal(res.ok, true);
  assert.equal(res.merged, 0);
  assert.equal(res.uploaded, 0);
  const after = await liveNotesFor(h, status.collectionID, pkey);
  assert.equal(after.length, 1);
  assert.deepEqual(after[0].noteIDs, noteIDs);
  assert.equal(h.sync.getStatus().syncedEntries, 1);
  assert.equal(h.sync.getEntryStatus('1-ABCD2345').state, 'synced');
  h.sync.disable();
});

test('远端更新修订：按 updatedAt 新者胜合入，保留本地 local*、新增记录置 missing、退掉旧修订', async () => {
  const h = createSyncHarness();
  const F = h.format;
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  const entry = h.relations.get(item);
  const localRev = entry.updatedAt;

  // 另一台设备发来更新的修订：updatedAt + 2000，删除一条旧引用并新增一条施引
  const remotePayload = projectForTest(F, entry);
  remotePayload.updatedAt = localRev + 2000;
  remotePayload.records = remotePayload.records.filter(r => r.paperId !== 'W3');
  delete remotePayload.papers.W3; // 远端修订不会保留不再引用的元数据
  remotePayload.records.push({
    type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文', paperId: 'W9'
  });
  remotePayload.papers.W9 = {
    title: 'Remote New', year: 2022, authors: ['Eve'], venue: 'V9',
    doi: '10.1/w9', citationCount: 3, url: ''
  };
  const enc = F.encodeEntry({ key: pkey, deviceId: 'dev-remote', payload: remotePayload }, { chunk: F.CHUNK });
  await h.store.createNotes(enc.notes, status.collectionID);

  const res = await h.sync.syncNow();
  assert.equal(res.ok, true);
  assert.ok(res.merged >= 1);
  const merged = h.relations.get(item);
  assert.equal(merged.updatedAt, remotePayload.updatedAt);
  assert.deepEqual(merged.records.map(r => r.paperId).sort(), ['W1', 'W9']);
  const w1 = merged.records.find(r => r.paperId === 'W1');
  assert.equal(w1.localLevel, 'matched');
  assert.equal(w1.localItemID, 42);
  assert.equal(w1.localLibraryID, 1);
  assert.equal(w1.localReason, 'created');
  assert.equal(w1.title, 'Ref One');
  const w9 = merged.records.find(r => r.paperId === 'W9');
  assert.equal(w9.localLevel, 'missing');
  assert.equal(w9.localItemID, null);
  assert.equal(w9.localConflicts, 0);
  assert.equal(w9.title, 'Remote New');

  // 同键只剩远端那一版（旧本地修订已进回收站）
  const notes = (await liveNotesFor(h, status.collectionID, pkey)).filter(n => n.kind === 'entry');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].updatedAt, remotePayload.updatedAt);
  assert.equal(notes[0].decoded.ok, true);
  const st = h.store.state.entries[pkey];
  assert.equal(st.rev, remotePayload.updatedAt);
  assert.equal(st.sha, enc.sha);
  assert.equal(st.deviceId, 'dev-remote');
  // 同步状态里的笔记 key 都还存活
  assert.equal(h.sync.getStatus().pendingUpload, 0);
  // 合并落盘不触发本地脏标记 / 回声
  assert.equal(h.sync._dirtyKeys.size, 0);
  const again = await h.sync.syncNow();
  assert.equal(again.uploaded, 0);
  assert.equal(again.merged, 0);
  h.sync.disable();
});

test('本地修改后上传为新修订并退旧；删除写墓碑并退掉条目笔记', async () => {
  const h = createSyncHarness();
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  const oldRev = h.relations.get(item).updatedAt;
  const firstNotes = (await liveNotesFor(h, status.collectionID, pkey)).filter(n => n.kind === 'entry');
  assert.equal(firstNotes.length, 1);

  // 本地更新：saveForItem 会把 updatedAt 严格递增
  await h.relations.saveForItem(item, {
    provider: 'openalex',
    seed: { paperId: 'Wseed', title: 'Seed Paper' },
    references: [
      { type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2', title: 'Ref Two', year: 2016 },
      { type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W4', title: 'Ref Four', year: 2017 }
    ],
    citations: []
  });
  assert.ok(h.relations.get(item).updatedAt > oldRev);
  const up = await h.sync.syncNow();
  assert.equal(up.ok, true);
  assert.equal(up.uploaded, 1);
  const rev2 = (await liveNotesFor(h, status.collectionID, pkey)).filter(n => n.kind === 'entry');
  assert.equal(rev2.length, 1);
  assert.equal(rev2[0].updatedAt, h.relations.get(item).updatedAt);
  assert.equal(rev2[0].decoded.payload.records.length, 2);
  assert.equal(h.store.state.entries[pkey].rev, h.relations.get(item).updatedAt);
  assert.equal(h.sync.getEntryStatus('1-ABCD2345').state, 'synced');

  // 删除：写墓碑笔记并退掉条目修订
  const existed = await h.relations.removeForItem(item);
  assert.equal(existed, true);
  const removedAt = h.relations.data.removed['1-ABCD2345'];
  const del = await h.sync.syncNow();
  assert.equal(del.ok, true);
  assert.equal(del.tombstones, 1);
  assert.equal(h.relations.get(item), null);
  const live = await liveNotesFor(h, status.collectionID, pkey);
  assert.equal(live.length, 1);
  assert.equal(live[0].kind, 'tomb');
  assert.equal(live[0].updatedAt, removedAt);
  assert.equal(h.store.state.tombstones[pkey].rev, removedAt);
  assert.equal(h.store.state.entries[pkey], undefined);
  assert.equal(h.sync.getStatus().syncedEntries, 0);
  assert.equal(h.sync.getStatus().tombstoneEntries, 1);
  // 墓碑幂等：再同步不重复写
  const again = await h.sync.syncNow();
  assert.equal(again.tombstones, 0);
  assert.equal((await liveNotesFor(h, status.collectionID, pkey)).length, 1);
  h.sync.disable();
});

test('远端墓碑删除本地条目；旧墓碑不删更新的本地条目', async () => {
  const h = createSyncHarness();
  const F = h.format;
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  const localRev = h.relations.get(item).updatedAt;

  // 先放一个更早的墓碑：不能删掉本地更新的条目
  const oldHtml = F.encodeTombstone(pkey, localRev - 1000, 'dev-remote');
  const oldNote = await h.store.createNote(oldHtml, status.collectionID);
  const oldRes = await h.sync.syncNow();
  assert.equal(oldRes.merged, 0);
  assert.ok(h.relations.get(item), '旧墓碑不应删除本地条目');
  assert.equal(oldNote.deleted, true, '同键旧墓碑应被清理，保留本地修订');

  // 更新的墓碑：删掉本地条目并记 removed
  await h.store.createNote(F.encodeTombstone(pkey, localRev + 3000, 'dev-remote'), status.collectionID);
  const res = await h.sync.syncNow();
  assert.equal(res.ok, true);
  assert.ok(res.merged >= 1);
  assert.equal(h.relations.get(item), null);
  assert.ok(h.relations.data.removed['1-ABCD2345'] >= localRev + 3000);
  const live = await liveNotesFor(h, status.collectionID, pkey);
  assert.equal(live.length, 1);
  assert.equal(live[0].kind, 'tomb');
  assert.equal(live[0].updatedAt, localRev + 3000);
  assert.equal(h.store.state.entries[pkey], undefined);
  assert.equal(h.store.state.tombstones[pkey].rev, localRev + 3000);
  h.sync.disable();
});

test('同步笔记被删光 / 分类被清空后，下次同步按本地 relations 补写（liveValid 检查）', async () => {
  const h = createSyncHarness();
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  const before = (await liveNotesFor(h, status.collectionID, pkey)).filter(n => n.kind === 'entry');
  assert.equal(before.length, 1);
  // 用户手工把同步笔记移入回收站
  await h.store.trashNotes(before[0].noteIDs);
  const res = await h.sync.syncNow();
  assert.equal(res.ok, true);
  assert.equal(res.uploaded, 1);
  const after = (await liveNotesFor(h, status.collectionID, pkey)).filter(n => n.kind === 'entry');
  assert.equal(after.length, 1);
  assert.notEqual(after[0].noteIDs[0], before[0].noteIDs[0]);
  assert.equal(h.sync.getStatus().pendingUpload, 0);
  h.sync.disable();
});

test('校验失败的同步笔记不覆盖本地、不删除，只在状态里记 warning', async () => {
  const h = createSyncHarness();
  const F = h.format;
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  const { collection } = await h.store.ensureCollection();
  const pkey = 'u:1000001:ABCD2345';
  // 先放一条被篡改的同步笔记（与本地同 key，但内容损坏）
  const enc = F.encodeEntry({
    key: pkey, deviceId: 'dev-remote',
    payload: { v: 1, updatedAt: 9999999999999, provider: 'openalex', seed: null, counts: null, records: [], papers: {} }
  }, { chunk: 100000 });
  const tampered = enc.notes[0].replace(/<pre data-zgl-part="1">([^<]{4})/, '<pre data-zgl-part="1">AAAA');
  const bad = await h.store.createNote(tampered, collection.id);

  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  assert.equal(status.corruptCount >= 1, true);
  assert.match(status.warning || '', /校验失败/);
  // 本地条目没被坏数据覆盖，坏笔记也没被删
  assert.equal(h.relations.get(item).updatedAt < 9999999999999, true);
  const scanAfter = await h.store.scanCollection(collection.id);
  assert.equal(scanAfter.corrupt.length >= 1, true);
  assert.equal(h.Zotero.Items.get(bad.id).deleted, false);
  h.sync.disable();
});

test('群组库条目 v1 不同步；停用后本地改动不再写同步笔记', async () => {
  const h = createSyncHarness();
  const personal = h.item('AAAA1111', 1);
  const group = h.item('GGGG2222', 2);
  await h.relations.init();
  await h.relations.saveForItem(personal, makePayload());
  await h.relations.saveForItem(group, makePayload());
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  assert.equal(status.syncedEntries, 1);
  assert.deepEqual(Object.keys(h.store.state.entries), ['u:1000001:AAAA1111']);

  h.sync.disable();
  assert.equal(h.prefs.get('extensions.zotero-graph.syncEnabled'), false);
  const notesBefore = h.Zotero.Items.getAll(1, true, false);
  const countBefore = (await notesBefore).length;
  await h.relations.saveForItem(personal, makePayload());
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'disabled');
  const countAfter = (await h.Zotero.Items.getAll(1, true, false)).length;
  assert.equal(countAfter, countBefore, '停用后不应再产生同步笔记');
  assert.equal(h.sync.getEntryStatus('1-AAAA1111').state, 'disabled');
});

test('账号更换时拒绝同步，避免两台账号的数据混写', async () => {
  const h = createSyncHarness();
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  h.store.state.userID = 999;
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  assert.match(res.error || '', /账号已更换/);
  assert.equal(h.sync.getStatus().state, 'error');
  h.sync.disable();
});

test('Notifier 只对同步分类里（或在已知同步笔记里）的 item 事件排期拉取', async () => {
  const h = createSyncHarness();
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  const syncNoteID = h.store.state.entries[pkey].noteIDs[0];
  const unrelated = new h.Zotero.Item('note');
  unrelated.libraryID = 1;
  unrelated.setNote('<p>ordinary</p>');
  await unrelated.saveTx();

  let calls = 0;
  const orig = h.sync.syncNow.bind(h.sync);
  h.sync.syncNow = opts => { calls++; return orig(opts); };
  h.sync.PULL_DEBOUNCE_MS = 10;
  await h.notifierFire('modify', [unrelated.id]);
  await sleep(40);
  assert.equal(calls, 0, '普通笔记事件不应触发拉取');

  await h.notifierFire('modify', [syncNoteID]);
  await sleep(60);
  assert.ok(calls >= 1, '同步笔记事件应排期拉取');
  h.sync.syncNow = orig;
  h.sync.disable();
});

test('本地写入后经防抖自动推送（onLocalChange → 定时器 → 上传）', async () => {
  const h = createSyncHarness({ prefs: { 'extensions.zotero-graph.syncDebounceMs': 15 } });
  const item = h.item('ABCD2345');
  await seedEntry(h, item);
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  const status = h.sync.getStatus();
  const pkey = 'u:1000001:ABCD2345';
  assert.equal(h.store.state.entries[pkey].rev, h.relations.get(item).updatedAt);

  // 再改一次：不停用、也不手动 syncNow，靠防抖自动上传
  await h.relations.saveForItem(item, {
    provider: 'openalex',
    seed: { paperId: 'Wseed', title: 'Seed Paper' },
    references: [{ type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W7', title: 'Ref Seven' }],
    citations: []
  });
  const targetRev = h.relations.get(item).updatedAt;
  assert.ok(h.sync.getStatus().pendingUpload >= 1 || h.sync._dirtyKeys.size >= 1);
  for (let i = 0; i < 40 && h.store.state.entries[pkey].rev !== targetRev; i++) await sleep(15);
  assert.equal(h.store.state.entries[pkey].rev, targetRev);
  const live = (await liveNotesFor(h, status.collectionID, pkey)).filter(n => n.kind === 'entry');
  assert.equal(live.length, 1);
  assert.equal(live[0].updatedAt, targetRev);
  h.sync.disable();
});
