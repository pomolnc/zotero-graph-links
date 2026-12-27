/**
 * 云端同步 · 阶段 5 性能基准（生产模块 + 内存 Zotero 桩，不写任何 profile / 文库）
 *
 * 用法：node scripts/spikes/cloud-sync/perf.mjs [--relations=<path>] [--out=<path>] [--user=<userID>]
 * 默认读本机 profile 的 zotero-graph-relations.json（只读），结果写 build/sync-phase5-perf.json。
 *
 * 测的是「本机编排 + 投影/编码/笔记创建/扫描/状态落盘」在 Node 里的耗时（Zotero API 用
 * tests/helpers/sync-harness.mjs 的内存桩），不含 Zotero SQLite 事务真实 I/O 与服务器上传；
 * 后者属于 Zotero 同步引擎，阶段 1 真机已测小规模上传耗时（见 docs/specs/cloud-sync.md §4.2）。
 *
 * 场景：
 *   A. 真实数据（默认 667 条 / 39,015 记录）首次全量上传：投影 + 编码 + 695 条笔记创建 + 状态落盘；
 *      以及无改动时的空轮扫描耗时。
 *   B. 大库（2,000 条本地记录 / 2,000 条同步笔记）：首次全量、空轮扫描、单条本地改动经防抖写入耗时。
 *   C. Notifier 高频事件（1,000 个事件，同一防抖窗口）：排期开销与合并后的拉取轮数。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyncHarness, sleep } from '../../../tests/helpers/sync-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');

function arg(name, fallback) {
  const hit = process.argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function defaultRelationsPath() {
  const base = process.env.APPDATA || path.join(os.homedir(), 'Library', 'Application Support');
  return path.join(base, 'Zotero', 'Zotero', 'Profiles', 'b2k3w59x.default', 'zotero-graph-relations.json');
}

const relationsPath = arg('relations', process.env.ZGL_RELATIONS || defaultRelationsPath());
const outPath = arg('out', path.join(root, 'build', 'sync-phase5-perf.json'));
const userID = Number(arg('user', '3561009'));
const USER = userID;

const now = () => Number(process.hrtime.bigint()) / 1e6;
const round = n => Math.round(n * 10) / 10;
const mb = bytes => Math.round(bytes / 1048576 * 10) / 10;

function mem() {
  const m = process.memoryUsage();
  return { rssMb: mb(m.rss), heapUsedMb: mb(m.heapUsed) };
}

const report = {
  at: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  source: {
    relationsFile: path.basename(relationsPath),
    bytes: fs.statSync(relationsPath).size
  },
  note: 'timings are local orchestration + pure-JS projection/encoding + in-memory Zotero API stubs; exclude real SQLite I/O and server upload',
  scenarioA: {},
  scenarioB: {},
  scenarioC: {}
};

async function scenarioA() {
  const raw = fs.readFileSync(relationsPath, 'utf8');
  const parsed = JSON.parse(raw);
  const h = createSyncHarness({ prefs: { 'extensions.zotero-graph.syncDebounceMs': 60000 } });
  h.files.set('C:/profile/zotero-graph-relations.json', raw);
  await h.relations.init();
  const localEntries = Object.keys(h.relations.data.items).length;
  if (!localEntries) throw new Error('relations.json 里没有条目，无法跑真实数据基准');
  await h.sync.init({ autoStart: false });
  const memBefore = mem();

  const t0 = now();
  await h.sync.enable();
  await h.sync.syncNow();
  const firstFullMs = now() - t0;
  const status = h.sync.getStatus();
  const scan = await h.store.scanCollection(status.collectionID);
  if (status.syncedEntries !== localEntries) {
    throw new Error('场景 A 未全部上传：synced=' + status.syncedEntries + ' local=' + localEntries);
  }
  if (status.pendingUpload !== 0) throw new Error('场景 A 结束后仍有待上传：' + status.pendingUpload);
  const totalNotes = scan.totalNotes;
  let totalNoteChars = 0;
  let maxNoteChars = 0;
  for (const it of h.items.values()) {
    if (!it || it.deleted) continue;
    const len = String(it.note || '').length;
    totalNoteChars += len;
    if (len > maxNoteChars) maxNoteChars = len;
  }
  const memAfter = mem();

  const t1 = now();
  const idleRes = await h.sync.syncNow();
  const idleScanMs = now() - t1;
  if (idleRes.uploaded !== 0 || idleRes.tombstones !== 0) {
    throw new Error('场景 A 空轮仍有写入：' + JSON.stringify(idleRes));
  }

  report.scenarioA = {
    localEntries,
    sourcePapers: Object.keys(parsed.papers || {}).length,
    totalNotes,
    totalNoteChars,
    maxNoteChars,
    avgNoteChars: Math.round(totalNoteChars / Math.max(1, totalNotes)),
    firstFullMs: round(firstFullMs),
    perEntryMs: round(firstFullMs / localEntries),
    idleScanMs: round(idleScanMs),
    memBefore,
    memAfter,
    status: {
      state: status.state, syncedEntries: status.syncedEntries,
      pendingUpload: status.pendingUpload, error: status.error
    }
  };
  h.sync.disable();
}

async function scenarioB() {
  // 用真实 667 条浅克隆 3 倍得到 2,001 条「真实体量」条目（记录数组共享只读）：
  // 2,000+ 条、每条与真实数据同样重的基座，测大库首次全量、空轮扫描与单条防抖写入。
  const raw = fs.readFileSync(relationsPath, 'utf8');
  const h = createSyncHarness({ prefs: { 'extensions.zotero-graph.syncDebounceMs': 60000 } });
  h.files.set('C:/profile/zotero-graph-relations.json', raw);
  await h.relations.init();
  const realKeys = Object.keys(h.relations.data.items);
  if (!realKeys.length) throw new Error('relations.json 里没有条目，无法构造大库场景');
  const realEntries = realKeys.map(k => h.relations.data.items[k]);
  h.relations.data.items = {}; // 只保留克隆出来的 2,001 条，避免把原 667 条也一起上传
  const N = 2001;
  const baseTs = 1800000000000;
  for (let i = 0; i < N; i++) {
    const src = realEntries[i % realEntries.length];
    h.relations.data.items['1-S' + String(i).padStart(7, '0')] = Object.assign({}, src, {
      updatedAt: baseTs + i * 1000
    });
  }
  await h.sync.init({ autoStart: false });
  const memBefore = mem();

  const t0 = now();
  await h.sync.enable();
  await h.sync.syncNow();
  const firstFullMs = now() - t0;
  let status = h.sync.getStatus();
  if (status.syncedEntries !== N) {
    throw new Error('场景 B 未全部上传：synced=' + status.syncedEntries + ' expected=' + N);
  }
  const scan = await h.store.scanCollection(status.collectionID);
  const totalNotes = scan.totalNotes;

  const t1 = now();
  const idleRes = await h.sync.syncNow();
  const idleScanMs = now() - t1;
  if (idleRes.uploaded !== 0) throw new Error('场景 B 空轮仍有上传');

  // 单条本地改动 → 防抖（10ms）→ 自动写入新修订并退旧（新记录数 +1，记录数组不共享）
  const debounceMs = 10;
  h.prefs.set('extensions.zotero-graph.syncDebounceMs', debounceMs);
  const key = '1-S0000000';
  const entry = h.relations.data.items[key];
  entry.updatedAt = baseTs + 99999999;
  entry.records = entry.records.slice();
  entry.records[0] = Object.assign({}, entry.records[0], { title: 'Changed Title' });
  entry.records.push({
    type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文',
    paperId: 'NEW1', title: 'Brand New', year: 2025, authors: ['New'], venue: 'NV',
    doi: '10.9000/new', citationCount: 0, url: 'https://openalex.org/NEW1'
  });
  const pkey = 'u:' + USER + ':S0000000';
  const targetRev = entry.updatedAt;
  const t2 = now();
  h.sync.onLocalChange(key, false);
  let settled = false;
  const deadline = now() + 30000;
  while (now() < deadline) {
    if (h.store.state.entries[pkey] && h.store.state.entries[pkey].rev === targetRev) { settled = true; break; }
    await sleep(2);
  }
  const debouncedWriteMs = now() - t2;
  if (!settled) throw new Error('场景 B 防抖写入超时未收敛');
  status = h.sync.getStatus();
  if (status.pendingUpload !== 0) throw new Error('场景 B 防抖写入后仍待上传：' + status.pendingUpload);

  const memAfter = mem();
  report.scenarioB = {
    entries: N,
    source: 'real 667 entries cloned 3x (real-size payloads)',
    totalNotes,
    firstFullMs: round(firstFullMs),
    perEntryMs: round(firstFullMs / N),
    idleScanMs: round(idleScanMs),
    debounceMs,
    debouncedWriteMs: round(debouncedWriteMs),
    debouncedWriteOverheadMs: round(Math.max(0, debouncedWriteMs - debounceMs)),
    memBefore,
    memAfter,
    status: { state: status.state, syncedEntries: status.syncedEntries, pendingUpload: status.pendingUpload }
  };
  return { h, status };
}

async function scenarioC(ctx) {
  const { h, status } = ctx;
  const entries = Object.values(h.store.state.entries);
  const noteIDs = entries.slice(0, 50).map(rec => rec.noteIDs[0]).filter(Boolean);
  if (!noteIDs.length) throw new Error('场景 C 缺少同步笔记 id');
  const windowMs = 50;
  h.sync.PULL_DEBOUNCE_MS = windowMs;
  let pulls = 0;
  const orig = h.sync.syncNow.bind(h.sync);
  h.sync.syncNow = opts => { pulls++; return orig(opts); };

  const EVENTS = 1000;
  const t0 = now();
  for (let i = 0; i < EVENTS; i++) {
    await h.notifierFire(i % 2 ? 'modify' : 'add', [noteIDs[i % noteIDs.length]]);
  }
  const scheduleMs = now() - t0;
  await sleep(windowMs + 80);
  const pullsAfterWindow = pulls;
  await sleep(windowMs + 60);
  const pullsLater = pulls;
  // 等防抖触发的那一轮扫描跑完再停用，避免脚本退出时还有后台 Promise
  try { await h.sync._queue; } catch (e) { /* 忽略 */ }
  h.sync.syncNow = orig;
  h.sync.disable();

  if (pullsAfterWindow !== 1) {
    throw new Error('场景 C 期望防抖窗口内只跑 1 轮拉取，实际 ' + pullsAfterWindow);
  }
  if (pullsLater !== 1) throw new Error('场景 C 窗口结束后不应补跑旧事件');
  report.scenarioC = {
    events: EVENTS,
    pullDebounceMs: windowMs,
    scheduleMs: round(scheduleMs),
    perEventUs: round(scheduleMs * 1000 / EVENTS),
    pullsInWindow: pullsAfterWindow,
    pullsAfterWindow,
    stateAtEnd: status.state
  };
}

(async () => {
  const tAll = now();
  await scenarioA();
  const b = await scenarioB();
  await scenarioC(b);
  report.totalMs = round(now() - tAll);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
})().catch(e => {
  console.error('PERF FAILED: ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
