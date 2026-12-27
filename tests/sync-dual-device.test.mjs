// 双设备端到端收敛测试：两台设备各自有独立的 profile（relations.json / 同步状态文件 / Notifier / 偏好），
// 共用同一份「云端」笔记与分类仓库（tests/helpers/sync-harness.mjs 的 shared world），
// 用真实的 sync-format / sync-merge / sync-store / sync / relations 模块跑完整流程。
// 本地修改用直接写 relations.data + save() 模拟（不触发 _notifySync 防抖），同步时机由测试显式驱动。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSyncHarness, projectForTest, makePayload
} from './helpers/sync-harness.mjs';

const USER = 3561009;
const T = 1900000000000;
const pkeyOf = key => `u:${USER}:${key}`;

/** 造一台设备：独立 profile 路径、独立状态文件与固定 deviceId。 */
async function makeDevice(deviceId, shared) {
  const h = createSyncHarness({ shared, profilePath: 'C:/profile-' + deviceId });
  await h.store.loadState();
  h.store.state.deviceId = deviceId;
  await h.store.saveState();
  return h;
}

/** 开启同步并等首轮（含 enable() 后台 kick 的那一轮）跑完。 */
async function startSync(h) {
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  return h.sync.syncNow();
}

function makePayloadWith(paperId) {
  const p = makePayload();
  p.references.push({
    type: 'reference', relation: 'cites', direction: 'out', label: '本文引用',
    paperId, title: 'Ref ' + paperId, year: 2016, authors: ['Cid'], venue: 'V2',
    doi: '10.1/' + paperId, citationCount: 3, url: 'https://openalex.org/' + paperId
  });
  return p;
}

const LOCAL_FIELDS = ['localLevel', 'localItemID', 'localLibraryID', 'localConflicts', 'localReason'];

function recordKey(r) {
  return (r.type || '') + '|' + (r.paperId || '');
}

/** 把 payload 写成与 relations.saveForItem 落盘一致的条目形状（不经过 _notifySync，同步时机由测试控制）。 */
function buildEntry(h, payload, updatedAt, local, prevEntry) {
  const references = payload.references || [];
  const citations = payload.citations || [];
  // 保留先前已匹配记录的本地状态（真实流程里重新抓取也会带着本地匹配结果）
  const prevLocal = new Map();
  for (const r of ((prevEntry && prevEntry.records) || [])) {
    const fields = {};
    for (const f of LOCAL_FIELDS) if (r[f] !== undefined) fields[f] = r[f];
    if (Object.keys(fields).length) prevLocal.set(recordKey(r), fields);
  }
  const records = [...references, ...citations].map(r => {
    const copy = Object.assign({}, r);
    const kept = prevLocal.get(recordKey(r));
    if (kept) Object.assign(copy, kept);
    return copy;
  });
  if (local && records[0]) Object.assign(records[0], local);
  return {
    updatedAt,
    provider: payload.provider || 'openalex',
    seed: payload.seed || null,
    counts: { references: references.length, citations: citations.length },
    totals: { references: references.length, citations: citations.length },
    truncated: { references: 0, citations: 0, total: 0, limit: h.relations.maxPerType() },
    records
  };
}

async function writeLocal(h, itemKey, payload, updatedAt, local) {
  await h.relations.init();
  const item = h.item(itemKey);
  const key = h.relations.itemKey(item);
  const prevEntry = h.relations.data.items[key] || null;
  h.relations.data.items[key] = buildEntry(h, payload, updatedAt, local, prevEntry);
  if (h.relations.data.removed && h.relations.data.removed[key] !== undefined) {
    delete h.relations.data.removed[key];
  }
  assert.equal(await h.relations.save(), true);
  return h.relations.get(item);
}

async function deleteLocal(h, itemKey, removedAt) {
  await h.relations.init();
  const item = h.item(itemKey);
  const key = h.relations.itemKey(item);
  delete h.relations.data.items[key];
  h.relations.data.removed[key] = removedAt;
  assert.equal(await h.relations.save(), true);
}

/** 扫描分类，按可移植键取出存活修订 / 墓碑。 */
async function liveFor(h, colID, pkey) {
  const scan = await h.store.scanCollection(colID);
  const entries = ((scan.entries || {})[pkey] || {}).revisions || [];
  const tombs = (scan.tombstones || {})[pkey] || [];
  return { entries, tombs, scan };
}

function projected(h, itemKey) {
  const entry = h.relations.get(h.item(itemKey));
  return JSON.stringify(projectForTest(h.format, entry));
}

function assertPayloadClean(decoded) {
  for (const r of decoded.payload.records) {
    assert.equal(Object.keys(r).some(k => k.startsWith('local')), false);
  }
}

test('双设备：A 首次全量上传，B 首次启用只拉取不重写、不重复上传', async () => {
  const K = 'AAAA0001';
  const pkey = pkeyOf(K);
  const hA = await makeDevice('zg-device-a');
  await writeLocal(hA, K, makePayload(), T, {
    localLevel: 'matched', localItemID: 42, localLibraryID: 1, localConflicts: 0, localReason: 'created'
  });
  await startSync(hA);
  const stA = hA.sync.getStatus();
  assert.equal(stA.syncedEntries, 1);
  const colID = stA.collectionID;
  const a1 = await liveFor(hA, colID, pkey);
  assert.equal(a1.entries.length, 1);

  const hB = await makeDevice('zg-device-b', hA.world);
  await startSync(hB);
  const stB = hB.sync.getStatus();
  assert.equal(stB.enabled, true);
  assert.equal(stB.state, 'idle');
  assert.equal(stB.collectionID, colID, '两台设备共用同一个同步分类');
  assert.equal(stB.localEntries, 1);
  assert.equal(stB.syncedEntries, 1);
  assert.equal(stB.pendingUpload, 0);
  // 只有 A 写的那一版笔记，B 没有复制或另写一版
  const b1 = await liveFor(hB, colID, pkey);
  assert.equal(b1.entries.length, 1);
  assert.equal(b1.entries[0].noteKeys.join(','), a1.entries[0].noteKeys.join(','));
  assert.equal(b1.entries[0].decoded.ok, true);
  assertPayloadClean(b1.entries[0].decoded);
  // B 物化条目：新记录本地匹配默认 missing；A 的本地匹配字段原样保留
  const entryB = hB.relations.get(hB.item(K));
  assert.equal(entryB.updatedAt, T);
  assert.equal(entryB.records.every(r => r.localLevel === 'missing'), true);
  const entryA = hA.relations.get(hA.item(K));
  assert.equal(entryA.records[0].localLevel, 'matched');
  assert.equal(entryA.records[0].localItemID, 42);
  // 两端再各跑一轮：无上传、无合并
  const againA = await hA.sync.syncNow();
  const againB = await hB.sync.syncNow();
  assert.equal(againA.uploaded + againA.merged, 0);
  assert.equal(againB.uploaded + againB.merged, 0);
  hA.sync.disable();
  hB.sync.disable();
});

test('双设备：A 更新后 B 拉取合并——保留本地匹配状态、新增记录置 missing、旧修订退回收站', async () => {
  const K = 'AAAA0002';
  const pkey = pkeyOf(K);
  const hA = await makeDevice('zg-device-a');
  await writeLocal(hA, K, makePayload(), T, {
    localLevel: 'matched', localItemID: 11, localLibraryID: 1, localConflicts: 0, localReason: 'created'
  });
  await startSync(hA);
  const colID = hA.sync.getStatus().collectionID;

  // B 在开启同步前本地已抓过同一份数据，并匹配过 W1
  const hB = await makeDevice('zg-device-b', hA.world);
  await writeLocal(hB, K, makePayload(), T, {
    localLevel: 'matched', localItemID: 77, localLibraryID: 1, localConflicts: 0, localReason: 'manual'
  });
  await startSync(hB);
  assert.equal(hB.sync.getStatus().syncedEntries, 1);
  let live = await liveFor(hB, colID, pkey);
  assert.equal(live.entries.length, 1, '同内容判 noop，不新建修订');
  assert.equal(hB.relations.get(hB.item(K)).records[0].localItemID, 77);

  // A 新增一条引用记录 W2 并上传新修订
  await writeLocal(hA, K, makePayloadWith('W2'), T + 2000);
  const resA = await hA.sync.syncNow();
  assert.equal(resA.uploaded, 1);
  live = await liveFor(hB, colID, pkey);
  assert.equal(live.entries.length, 1);
  assert.equal(live.entries[0].updatedAt, T + 2000);
  assertPayloadClean(live.entries[0].decoded);

  const resB = await hB.sync.syncNow();
  assert.equal(resB.merged, 1);
  assert.equal(resB.uploaded, 0);
  const entryB = hB.relations.get(hB.item(K));
  assert.equal(entryB.updatedAt, T + 2000);
  const w1 = entryB.records.find(r => r.paperId === 'W1');
  assert.equal(w1.localLevel, 'matched');
  assert.equal(w1.localItemID, 77);
  assert.equal(w1.localReason, 'manual');
  const w2 = entryB.records.find(r => r.paperId === 'W2');
  assert.equal(w2.localLevel, 'missing');
  assert.equal(w2.title, 'Ref W2');
  // 双端投影逐字符一致，且只有一版活笔记（旧修订已退）
  assert.equal(projected(hB, K), projected(hA, K));
  assert.equal((await liveFor(hB, colID, pkey)).entries.length, 1);
  hA.sync.disable();
  hB.sync.disable();
});

test('双设备：同时修改同一条目，updatedAt 新者胜、败者内容被丢弃、双端收敛', async () => {
  const K = 'AAAA0003';
  const pkey = pkeyOf(K);
  const hA = await makeDevice('zg-device-a');
  await writeLocal(hA, K, makePayload(), T, {
    localLevel: 'matched', localItemID: 42, localLibraryID: 1, localConflicts: 0, localReason: 'created'
  });
  await startSync(hA);
  const colID = hA.sync.getStatus().collectionID;
  const hB = await makeDevice('zg-device-b', hA.world);
  await startSync(hB);

  // 两端各自离线修改：A 加 W2（T+1000），B 加 W4（T+2000，更晚）
  await writeLocal(hA, K, makePayloadWith('W2'), T + 1000);
  await writeLocal(hB, K, makePayloadWith('W4'), T + 2000);
  const resA1 = await hA.sync.syncNow();
  assert.equal(resA1.uploaded, 1);
  // B 拉取时本地更新，判本地胜（ignore），随后上传自己的修订并把 A 的旧修订退掉
  const resB1 = await hB.sync.syncNow();
  assert.equal(resB1.merged, 0);
  assert.equal(resB1.uploaded, 1);
  let live = await liveFor(hB, colID, pkey);
  assert.equal(live.entries.length, 1);
  assert.equal(live.entries[0].updatedAt, T + 2000);
  assert.equal(live.entries[0].deviceId, 'zg-device-b');

  // A 拉取 B 的更新：W2 被丢弃、W4 新增为 missing、W1 本地匹配保留
  const resA2 = await hA.sync.syncNow();
  assert.equal(resA2.merged, 1);
  assert.equal(resA2.uploaded, 0);
  const entryA = hA.relations.get(hA.item(K));
  assert.equal(entryA.updatedAt, T + 2000);
  assert.equal(entryA.records.some(r => r.paperId === 'W2'), false);
  assert.equal(entryA.records.some(r => r.paperId === 'W4'), true);
  assert.equal(entryA.records.find(r => r.paperId === 'W4').localLevel, 'missing');
  assert.equal(entryA.records[0].localItemID, 42);

  // 收敛：再各跑一轮无上传无合并，活笔记唯一，双端投影一致
  const idleA = await hA.sync.syncNow();
  const idleB = await hB.sync.syncNow();
  assert.equal(idleA.uploaded + idleA.merged + idleB.uploaded + idleB.merged, 0);
  live = await liveFor(hA, colID, pkey);
  assert.equal(live.entries.length, 1);
  assert.equal(live.entries[0].deviceId, 'zg-device-b');
  assert.equal(projected(hA, K), projected(hB, K));
  hA.sync.disable();
  hB.sync.disable();
});

test('双设备：同毫秒修改同一条目按 deviceId 字典序决胜（zg-device-b 胜），双端收敛', async () => {
  const K = 'AAAA0004';
  const pkey = pkeyOf(K);
  const hA = await makeDevice('zg-device-a');
  await writeLocal(hA, K, makePayload(), T);
  await startSync(hA);
  const colID = hA.sync.getStatus().collectionID;
  const hB = await makeDevice('zg-device-b', hA.world);
  await startSync(hB);

  // 两台设备在同一毫秒各自改出不同内容
  const SAME = T + 3000;
  await writeLocal(hA, K, makePayloadWith('W2'), SAME);
  await writeLocal(hB, K, makePayloadWith('W4'), SAME);
  const resA1 = await hA.sync.syncNow();
  assert.equal(resA1.uploaded, 1);

  // B 的 deviceId（zg-device-b）字典序更大 → B 胜：忽略 A 的同刻修订，上传自己的
  const resB1 = await hB.sync.syncNow();
  assert.equal(resB1.merged, 0);
  assert.equal(resB1.uploaded, 1);
  let live = await liveFor(hB, colID, pkey);
  assert.equal(live.entries.length, 1);
  assert.equal(live.entries[0].updatedAt, SAME);
  assert.equal(live.entries[0].deviceId, 'zg-device-b');

  // A 拉取 B 的同刻修订：deviceId 决胜为远端，采纳 B 的内容
  const resA2 = await hA.sync.syncNow();
  assert.equal(resA2.merged, 1);
  assert.equal(resA2.uploaded, 0);
  const entryA = hA.relations.get(hA.item(K));
  assert.equal(entryA.updatedAt, SAME);
  assert.equal(entryA.records.some(r => r.paperId === 'W4'), true);
  assert.equal(entryA.records.some(r => r.paperId === 'W2'), false);

  const idleA = await hA.sync.syncNow();
  const idleB = await hB.sync.syncNow();
  assert.equal(idleA.uploaded + idleA.merged + idleB.uploaded + idleB.merged, 0);
  live = await liveFor(hA, colID, pkey);
  assert.equal(live.entries.length, 1);
  assert.equal(live.entries[0].deviceId, 'zg-device-b');
  assert.equal(projected(hA, K), projected(hB, K));
  hA.sync.disable();
  hB.sync.disable();
});

test('双设备：删除墓碑双向同步——A 删 B 删本地，B 删 A 删本地，旧条目笔记退回收站', async () => {
  const K1 = 'AAAA0005';
  const K2 = 'AAAA0006';
  const hA = await makeDevice('zg-device-a');
  await writeLocal(hA, K1, makePayload(), T);
  await writeLocal(hA, K2, makePayload(), T + 100);
  await startSync(hA);
  const colID = hA.sync.getStatus().collectionID;
  assert.equal(hA.sync.getStatus().syncedEntries, 2);
  const hB = await makeDevice('zg-device-b', hA.world);
  await startSync(hB);
  assert.equal(hB.sync.getStatus().localEntries, 2);
  assert.equal(hB.sync.getStatus().syncedEntries, 2);

  // A 删除 K1（T+2000）→ 写墓碑 → B 拉取后删本地条目并记 removed
  await deleteLocal(hA, K1, T + 2000);
  const resA = await hA.sync.syncNow();
  assert.equal(resA.tombstones, 1);
  const resB = await hB.sync.syncNow();
  assert.equal(resB.uploaded, 0);
  assert.equal(hB.relations.get(hB.item(K1)), null);
  assert.equal(hB.relations.data.removed['1-' + K1], T + 2000);
  assert.equal(hB.sync.getStatus().tombstoneEntries, 1);

  // B 删除 K2（T+3000）→ 写墓碑 → A 拉取后删本地条目
  await deleteLocal(hB, K2, T + 3000);
  const resB2 = await hB.sync.syncNow();
  assert.equal(resB2.tombstones, 1);
  const resA2 = await hA.sync.syncNow();
  assert.equal(resA2.uploaded, 0);
  assert.equal(hA.relations.get(hA.item(K2)), null);
  assert.equal(hA.relations.data.removed['1-' + K2], T + 3000);

  // 活笔记只剩两条墓碑；旧条目笔记均已退回收站
  for (const K of [K1, K2]) {
    const live = await liveFor(hA, colID, pkeyOf(K));
    assert.equal(live.entries.length, 0);
    assert.equal(live.tombs.length, 1);
  }
  const idleA = await hA.sync.syncNow();
  const idleB = await hB.sync.syncNow();
  assert.equal(idleA.uploaded + idleA.tombstones + idleA.merged, 0);
  assert.equal(idleB.uploaded + idleB.tombstones + idleB.merged, 0);
  hA.sync.disable();
  hB.sync.disable();
});

test('双设备：一端离线期间双方各自改动，恢复后拉取与补传收敛', async () => {
  const K1 = 'AAAA0007';
  const K2 = 'AAAA0008';
  const K3 = 'AAAA0009';
  const hA = await makeDevice('zg-device-a');
  await writeLocal(hA, K1, makePayload(), T, {
    localLevel: 'matched', localItemID: 42, localLibraryID: 1, localConflicts: 0, localReason: 'created'
  });
  await writeLocal(hA, K2, makePayload(), T);
  await startSync(hA);
  const colID = hA.sync.getStatus().collectionID;
  const hB = await makeDevice('zg-device-b', hA.world);
  await startSync(hB);

  // B 下线（关闭同步，保留本地数据）
  hB.sync.disable();
  assert.equal(hB.sync.getStatus().enabled, false);
  // B 离线期间：改 K1（加 W5，T+5000）并新建本地条目 K3（T+6000）
  await writeLocal(hB, K1, makePayloadWith('W5'), T + 5000, {
    localLevel: 'matched', localItemID: 88, localLibraryID: 1, localConflicts: 0, localReason: 'created'
  });
  await writeLocal(hB, K3, makePayload(), T + 6000);
  // A 在线：改 K2（加 W2，T+4000）并上传
  await writeLocal(hA, K2, makePayloadWith('W2'), T + 4000);
  const resA = await hA.sync.syncNow();
  assert.equal(resA.uploaded, 1);

  // B 恢复：拉取 A 的 K2 更新，同时补传离线的 K1 与 K3
  await startSync(hB);
  const stB = hB.sync.getStatus();
  assert.equal(stB.state, 'idle');
  assert.equal(stB.pendingUpload, 0);
  assert.equal(hB.relations.get(hB.item(K2)).updatedAt, T + 4000);
  assert.equal(hB.relations.get(hB.item(K2)).records.some(r => r.paperId === 'W2'), true);
  assert.equal(hB.relations.get(hB.item(K1)).updatedAt, T + 5000);
  assert.equal(hB.relations.get(hB.item(K3)).updatedAt, T + 6000);

  // A 拉取 B 的 K1 更新与 K3；K1 的本地匹配字段保留
  await hA.sync.syncNow();
  const eA1 = hA.relations.get(hA.item(K1));
  assert.equal(eA1.updatedAt, T + 5000);
  assert.equal(eA1.records.some(r => r.paperId === 'W5'), true);
  assert.equal(eA1.records.find(r => r.paperId === 'W1').localLevel, 'matched');
  assert.equal(eA1.records.find(r => r.paperId === 'W1').localItemID, 42);
  assert.equal(hA.relations.get(hA.item(K3)).updatedAt, T + 6000);

  // 收敛：三键各一版活笔记，无墓碑，再同步无上传无合并，双端投影一致
  for (const K of [K1, K2, K3]) {
    const live = await liveFor(hA, colID, pkeyOf(K));
    assert.equal(live.entries.length, 1);
    assert.equal(live.tombs.length, 0);
  }
  const idleA = await hA.sync.syncNow();
  const idleB = await hB.sync.syncNow();
  assert.equal(idleA.uploaded + idleA.tombstones + idleA.merged, 0);
  assert.equal(idleB.uploaded + idleB.tombstones + idleB.merged, 0);
  for (const K of [K1, K2, K3]) {
    assert.equal(hA.relations.get(hA.item(K)).updatedAt, hB.relations.get(hB.item(K)).updatedAt);
    assert.equal(projected(hA, K), projected(hB, K));
  }
  hA.sync.disable();
  hB.sync.disable();
});
