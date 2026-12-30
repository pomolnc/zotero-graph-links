// 失败自动重试与指数退避：写同步笔记/合并临时失败时按退避重试并恢复空闲；
// 账号/模块类不可重试错误不排期；重试耗尽后留错误态等手动重试；停用取消重试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncHarness, makePayload, sleep } from './helpers/sync-harness.mjs';

const NO_DEBOUNCE = { 'extensions.zotero-graph.syncDebounceMs': 60000 };
const PKEY = 'u:1000001:ABCD2345';

function changedPayload() {
  const p = makePayload();
  p.references.push({
    type: 'reference', relation: 'cites', direction: 'out', label: '本文引用',
    paperId: 'W9', title: 'Ref Nine', year: 2019, authors: ['Cid'], venue: 'V9',
    doi: '10.1/ref9', citationCount: 1, url: 'https://openalex.org/W9'
  });
  return p;
}

/** 开启同步并完成一轮初始上传（本地 1 条）。 */
async function enabledWithOne() {
  const h = createSyncHarness({ prefs: NO_DEBOUNCE });
  const item = h.item('ABCD2345');
  await h.relations.init();
  await h.relations.saveForItem(item, makePayload());
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow();
  return { h, item };
}

/** 持续轮询直到条件满足或超时（自动重试由定时器驱动，不在测试里手动再调 syncNow）。 */
async function waitFor(fn, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 1500);
  while (Date.now() < deadline) {
    if (fn()) return true;
    await sleep(10);
  }
  return !!fn();
}

test('退避间隔：默认 5s 起逐次翻倍、封顶 60s；可配常数同样封顶', () => {
  const h = createSyncHarness();
  assert.equal(h.sync.RETRY_BASE_MS, 5000);
  assert.equal(h.sync.RETRY_MAX_MS, 60000);
  assert.equal(h.sync.RETRY_MAX_ATTEMPTS, 5);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => h.sync._retryDelayFor(n)),
    [5000, 10000, 20000, 40000, 60000, 60000]);
  // 非法/缺省参数按第 1 次算
  assert.equal(h.sync._retryDelayFor(0), 5000);
  assert.equal(h.sync._retryDelayFor(undefined), 5000);

  const h2 = createSyncHarness();
  h2.sync.RETRY_BASE_MS = 100;
  h2.sync.RETRY_MAX_MS = 350;
  assert.deepEqual([1, 2, 3, 4].map(n => h2.sync._retryDelayFor(n)), [100, 200, 350, 350]);
});

test('写同步笔记临时失败：按退避自动重试并在成功轮恢复空闲、清空错误与待上传', async () => {
  const { h, item } = await enabledWithOne();
  h.sync.RETRY_BASE_MS = 15;
  h.sync.RETRY_MAX_MS = 60;
  h.sync.RETRY_MAX_ATTEMPTS = 3;
  let failures = 2;
  let calls = 0;
  const orig = h.store.createNotes.bind(h.store);
  h.store.createNotes = async (...args) => {
    calls++;
    if (failures > 0) {
      failures--;
      throw new Error('simulated transient write failure');
    }
    return orig(...args);
  };

  await h.relations.saveForItem(item, changedPayload());
  const targetRev = h.relations.get(item).updatedAt;
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  assert.match(res.error, /simulated transient write failure/);
  const failedStatus = h.sync.getStatus();
  assert.equal(failedStatus.state, 'error');
  assert.equal(failedStatus.retryAttempt, 1);
  assert.ok(failedStatus.nextRetryAt > Date.now() - 1000);
  assert.equal(failedStatus.pendingUpload, 1);

  // 之后的两次自动尝试（第 2 次失败、第 3 次成功）全由定时器驱动
  const ok = await waitFor(() => h.sync.getStatus().state === 'idle', 1500);
  assert.equal(ok, true, '自动重试后应回到空闲');
  const st = h.sync.getStatus();
  assert.equal(st.error, null);
  assert.equal(st.retryAttempt, 0);
  assert.equal(st.nextRetryAt, 0);
  assert.equal(st.pendingUpload, 0);
  assert.equal(calls, 3);
  assert.equal(h.store.state.entries[PKEY].rev, targetRev);
  const scan = await h.store.scanCollection(st.collectionID);
  const good = scan.entries[PKEY].revisions.filter(r => r.decoded && r.decoded.ok);
  assert.equal(good.length, 1);
  assert.equal(good[0].updatedAt, targetRev);
  // 重试用尽前已成功的旧修订不会被残留的脏标记再推一遍
  assert.equal(h.sync._dirtyKeys.size, 0);
  h.sync.disable();
});

test('重试耗尽后停在错误态等手动重试；手动同步成功即重置次数', async () => {
  const { h, item } = await enabledWithOne();
  h.sync.RETRY_BASE_MS = 10;
  h.sync.RETRY_MAX_MS = 15;
  h.sync.RETRY_MAX_ATTEMPTS = 2;
  let calls = 0;
  const orig = h.store.createNotes.bind(h.store);
  h.store.createNotes = async () => {
    calls++;
    throw new Error('disk busy');
  };

  await h.relations.saveForItem(item, changedPayload());
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  await sleep(120); // 1 次初始 + 2 次重试跑完
  const st = h.sync.getStatus();
  assert.equal(st.state, 'error');
  assert.equal(st.retryAttempt, 2);
  assert.equal(st.nextRetryAt, 0);
  assert.equal(calls, 3);
  assert.equal(h.sync._retryTimer, null);

  // 再等也不会继续重试
  await sleep(60);
  assert.equal(calls, 3);

  h.store.createNotes = orig;
  const res2 = await h.sync.syncNow();
  assert.equal(res2.ok, true);
  const st2 = h.sync.getStatus();
  assert.equal(st2.state, 'idle');
  assert.equal(st2.error, null);
  assert.equal(st2.retryAttempt, 0);
  assert.equal(st2.nextRetryAt, 0);
  assert.equal(st2.pendingUpload, 0);
  h.sync.disable();
});

test('账号已更换等不可重试错误不排重试定时器', async () => {
  const { h } = await enabledWithOne();
  h.sync.RETRY_BASE_MS = 10;
  h.sync.RETRY_MAX_MS = 20;
  let calls = 0;
  const orig = h.sync._syncNowRun.bind(h.sync);
  h.sync._syncNowRun = function (...args) {
    calls++;
    return orig(...args);
  };
  h.store.state.userID = 999;
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  assert.match(res.error, /账号已更换/);
  const st = h.sync.getStatus();
  assert.equal(st.state, 'error');
  assert.equal(st.retryAttempt, 0);
  assert.equal(st.nextRetryAt, 0);
  assert.equal(h.sync._retryTimer, null);
  await sleep(80);
  assert.equal(calls, 1, '不可重试错误不应自动再跑一轮');
  h.sync.disable();
});

test('停用时取消尚未触发的重试并清零重试状态', async () => {
  const { h, item } = await enabledWithOne();
  h.sync.RETRY_BASE_MS = 60;
  h.sync.RETRY_MAX_MS = 60;
  let calls = 0;
  const orig = h.store.createNotes.bind(h.store);
  h.store.createNotes = async () => {
    calls++;
    throw new Error('io error');
  };

  await h.relations.saveForItem(item, changedPayload());
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  assert.equal(h.sync.getStatus().retryAttempt, 1);
  assert.ok(h.sync._retryTimer);

  h.sync.disable();
  assert.equal(h.sync._retryTimer, null);
  const st = h.sync.getStatus();
  assert.equal(st.state, 'disabled');
  assert.equal(st.retryAttempt, 0);
  assert.equal(st.nextRetryAt, 0);
  await sleep(150);
  assert.equal(calls, 1, '停用后不应再触发重试');
  assert.deepEqual(h.sync.getStatus().pendingUpload, 0);
  h.sync.disable();
});

test('批量上传中途失败：保留已完成条目，只补剩余部分并在重试后清零待上传', async () => {
  const h = createSyncHarness({ prefs: NO_DEBOUNCE });
  const a = h.item('AAAA1111');
  const b = h.item('BBBB2222');
  await h.relations.init();
  await h.sync.init({ autoStart: false });
  await h.sync.enable();
  await h.sync.syncNow(); // 先把专用分类建出来（此时无条目）
  assert.equal(h.sync.getStatus().localEntries, 0);

  h.sync.RETRY_BASE_MS = 20;
  h.sync.RETRY_MAX_MS = 40;
  h.sync.RETRY_MAX_ATTEMPTS = 3;
  let calls = 0;
  const orig = h.store.createNotes.bind(h.store);
  h.store.createNotes = async (...args) => {
    calls++;
    if (calls === 2) throw new Error('second entry failed');
    return orig(...args);
  };

  await h.relations.saveForItem(a, makePayload());
  await h.relations.saveForItem(b, makePayload());
  const res = await h.sync.syncNow();
  assert.equal(res.ok, false);
  const st1 = h.sync.getStatus();
  assert.equal(st1.state, 'error');
  assert.equal(st1.pendingUpload, 1, '第一条成功后，待上传应只剩 1 条');
  const kA = 'u:1000001:AAAA1111';
  const kB = 'u:1000001:BBBB2222';
  assert.ok(h.store.state.entries[kA]);
  assert.equal(h.store.state.entries[kB], undefined);
  // 状态文件在失败收尾时已落盘，重启后不会重传第一条
  const disk = JSON.parse(h.files.get('C:/profile/zotero-graph-sync-state.json'));
  assert.ok(disk.entries[kA]);
  assert.equal(disk.entries[kB], undefined);

  const ok = await waitFor(() => h.sync.getStatus().state === 'idle', 1500);
  assert.equal(ok, true);
  const st = h.sync.getStatus();
  assert.equal(st.pendingUpload, 0);
  assert.equal(st.retryAttempt, 0);
  assert.equal(st.error, null);
  assert.equal(calls, 3, '第一条 1 次 + 第二条失败 1 次 + 重试第二条 1 次');
  const scan = await h.store.scanCollection(st.collectionID);
  assert.equal(scan.entries[kA].revisions.filter(r => r.decoded && r.decoded.ok).length, 1);
  assert.equal(scan.entries[kB].revisions.filter(r => r.decoded && r.decoded.ok).length, 1);
  assert.equal(scan.totalNotes, 2);
  h.sync.disable();
});
