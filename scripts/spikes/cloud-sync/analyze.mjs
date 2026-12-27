/**
 * 云端同步 · 阶段 2 真实数据体检（只读 relations.json）
 *
 * 用法：node scripts/spikes/cloud-sync/analyze.mjs [--relations=<path>] [--out=<path>] [--user=<userID>]
 * 默认读本机 Zotero profile 的 zotero-graph-relations.json（不写、不改任何 profile 文件），
 * 结果 JSON 写到 build/sync-phase2-report.json。
 *
 * 与可行性验证阶段的区别：这里加载的是**生产模块** modules/sync-format.js 与 modules/sync-merge.js
 * （同样在 node:vm 裸上下文里跑，证明生产代码零宿主依赖），除了投影/分片/往返，还对每条真实条目模拟
 * 「远端更新一条修订」与「墓碑删除」，检查本地匹配字段保留、元数据刷新、新记录置 missing、
 * 重投影逐字符一致、旧墓碑忽略。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..', '..');
const moduleFiles = ['modules/sync-format.js', 'modules/sync-merge.js'].map(p => path.join(root, p));

function arg(name, fallback) {
  const hit = process.argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function defaultRelationsPath() {
  const base = process.env.APPDATA || path.join(os.homedir(), 'Library', 'Application Support');
  return path.join(base, 'Zotero', 'Zotero', 'Profiles', 'b2k3w59x.default', 'zotero-graph-relations.json');
}

function loadModules() {
  // 裸上下文：只给 ES 内建对象，**不给** btoa / TextEncoder / crypto / Zotero，证明生产模块零宿主依赖
  const context = {
    Math, Number, String, Object, Array, JSON, Error, RegExp, Uint8Array, Uint32Array, Map, Set,
    Infinity, NaN, isFinite, parseInt, parseFloat
  };
  vm.createContext(context);
  for (const file of moduleFiles) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  return { S: context.ZoteroGraphSyncFormat, M: context.ZoteroGraphSyncMerge };
}

const { S, M } = loadModules();
const relationsPath = arg('relations', process.env.ZGL_RELATIONS || defaultRelationsPath());
const outPath = arg('out', path.join(root, 'build', 'sync-phase2-report.json'));
const userID = Number(arg('user', '3561009'));
const DEVICE = 'analyze-device';

const raw = fs.readFileSync(relationsPath, 'utf8');
const data = JSON.parse(raw);
const items = data.items || {};
const papersTable = data.papers || {};

const report = {
  at: new Date().toISOString(),
  modules: moduleFiles.map(f => path.relative(root, f).replace(/\\/g, '/')),
  source: {
    file: path.basename(relationsPath), bytes: fs.statSync(relationsPath).size,
    entries: Object.keys(items).length, papers: Object.keys(papersTable).length, userID
  },
  format: { format: S.FORMAT, chunk: S.CHUNK, noteLimit: S.NOTE_LIMIT },
  projection: {
    entries: 0, totalJsonChars: 0, totalB64Chars: 0, totalNoteHtmlChars: 0, totalNotes: 0,
    singleChunk: 0, multiChunk: 0, maxChunks: 0, maxNoteHtmlLen: 0, maxNoteHtmlTitle: null,
    totalRecords: 0, totalBundledPapers: 0, localFieldsStripped: 0, localFieldsLeaked: 0
  },
  roundTrip: { ok: 0, failed: 0, failures: [], nodeCryptoAgree: 0, nodeCryptoDisagree: [] },
  timings: {},
  merge: {
    scenarios: [],
    realData: {
      checked: 0, echoIgnored: 0, echoMissed: [], remoteWrites: 0,
      localFieldsPreserved: 0, metadataRefreshed: 0, newRecordMissing: 0, droppedRecordGone: 0,
      metadataFallbackOk: 0, totalsPreserved: 0, reprojectExact: 0, failures: []
    },
    tombstones: { newerDeletes: 0, olderChecked: 0, olderIgnored: 0, failures: [] }
  },
  verdict: {}
};

const LOCAL_FIELDS = ['localLevel', 'localItemID', 'localLibraryID', 'localConflicts', 'localReason'];
const PAPER_FIELDS = ['title', 'year', 'authors', 'venue', 'doi', 'citationCount', 'url'];
const recKey = (r, seen) => {
  const base = String((r && r.type) || '') + '\u0000' + String((r && r.paperId) || '');
  const n = (seen.get(base) || 0) + 1;
  seen.set(base, n);
  return n === 1 ? base : base + '\u0000#' + n;
};
const clone = (v) => JSON.parse(JSON.stringify(v));
const mergeFail = (key, reason) => {
  if (report.merge.realData.failures.length < 10) report.merge.realData.failures.push({ key, reason });
};

const tEncode = performance.now();
const allNoteHtml = [];
const RD = report.merge.realData;

for (const [srcKey, entry] of Object.entries(items)) {
  const itemKey = srcKey.includes('-') ? srcKey.slice(srcKey.indexOf('-') + 1) : srcKey;
  const key = S.makeKey('u', userID, itemKey);
  const payload = S.projectEntry(entry, papersTable);
  // 统计被剥掉/漏进载荷的本地字段数
  for (const r of (entry.records || [])) {
    for (const k of Object.keys(r || {})) {
      if (k.startsWith(S.LOCAL_FIELD_PREFIX)) report.projection.localFieldsStripped++;
    }
  }
  for (const r of payload.records) {
    for (const k of Object.keys(r || {})) {
      if (k.startsWith(S.LOCAL_FIELD_PREFIX)) report.projection.localFieldsLeaked++;
    }
  }
  const enc = S.encodeEntry({ key, deviceId: DEVICE, payload });
  allNoteHtml.push(...enc.notes);

  // 独立校验：纯 JS 实现 vs Node 原生实现
  const json = JSON.stringify(payload);
  const nodeSha = crypto.createHash('sha256').update(json, 'utf8').digest('hex');
  const nodeB64 = Buffer.from(json, 'utf8').toString('base64');
  const nodeAgree = nodeSha === enc.sha && nodeB64.length === enc.b64Len;
  if (nodeAgree) report.roundTrip.nodeCryptoAgree++;
  else report.roundTrip.nodeCryptoDisagree.push({ key, nodeSha, moduleSha: enc.sha, nodeB64: nodeB64.length, moduleB64: enc.b64Len });

  // 解析 + 拼装 + 校验
  const dec = S.decodeEntry(enc.notes);
  let same = false;
  if (dec.ok) {
    try { same = JSON.stringify(dec.payload) === json; } catch (e) { same = false; }
  }
  if (dec.ok && same) report.roundTrip.ok++;
  else {
    report.roundTrip.failed++;
    if (report.roundTrip.failures.length < 10) {
      report.roundTrip.failures.push({ key, ok: dec.ok, errors: dec.errors, same });
    }
  }

  const P = report.projection;
  P.entries++;
  P.totalJsonChars += enc.jsonLen;
  P.totalB64Chars += enc.b64Len;
  P.totalNotes += enc.total;
  if (enc.total === 1) P.singleChunk++;
  else P.multiChunk++;
  P.maxChunks = Math.max(P.maxChunks, enc.total);
  P.totalRecords += payload.records.length;
  P.totalBundledPapers += Object.keys(payload.papers).length;
  for (const html of enc.notes) {
    P.totalNoteHtmlChars += html.length;
    if (html.length > P.maxNoteHtmlLen) {
      P.maxNoteHtmlLen = html.length;
      P.maxNoteHtmlTitle = dec.key + ' part ' + enc.total;
    }
  }

  // ---------- 合并体检：自回声 + 模拟远端更新一条修订 ----------
  const tMerge = performance.now();
  RD.checked++;
  if (dec.ok) {
    // 1) 自己刚上传的同一份修订：判 local、零改写（回声抑制）
    const echo = M.mergeRemoteEntry(entry, dec, papersTable, { localDeviceId: DEVICE, localSha: dec.sha });
    if (!echo.changed && echo.winner === 'local' && echo.action === 'ignore') RD.echoIgnored++;
    else RD.echoMissed.push({ key, action: echo.action, winner: echo.winner, changed: echo.changed });

    // 2) 模拟远端更新：updatedAt+1000，改第一篇标题、末尾删一条（若有）、追加一条新施引
    const sim = clone(payload);
    sim.updatedAt = (Number(payload.updatedAt) || 0) + 1000;
    const recs = sim.records;
    let droppedKey = null;
    if (recs.length >= 2) {
      const dropped = recs[recs.length - 1];
      droppedKey = dropped.type + '\u0000' + dropped.paperId;
      recs.pop();
      if (dropped.paperId && !recs.some(r => r.paperId === dropped.paperId)) delete sim.papers[dropped.paperId];
    }
    let bumpedId = null;
    for (const r of recs) {
      if (r.paperId && sim.papers[r.paperId]) {
        sim.papers[r.paperId].title = '远端改过的标题';
        bumpedId = r.paperId;
        break;
      }
    }
    const newPaperId = 'WNEW' + itemKey;
    recs.push({ type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文', paperId: newPaperId });
    sim.papers[newPaperId] = {
      title: '模拟远端新增的施引文献', year: 2024, authors: ['Sim Author'], venue: 'Sim Venue',
      doi: '', citationCount: 0, url: ''
    };

    let simDec = null;
    try {
      const simEnc = S.encodeEntry({ key, deviceId: 'remote-device', payload: sim });
      simDec = S.decodeEntry(simEnc.notes);
    }
    catch (e) {
      mergeFail(key, 'simulate encode failed: ' + (e && e.message));
    }
    if (!simDec || !simDec.ok) {
      mergeFail(key, 'simulated remote revision did not decode: ' + JSON.stringify(simDec && simDec.errors));
    }
    else {
      let mr = null;
      try {
        mr = M.mergeRemoteEntry(entry, simDec, papersTable, { localDeviceId: DEVICE, localSha: dec.sha });
      }
      catch (e) {
        mergeFail(key, 'merge threw: ' + (e && e.message));
      }
      if (mr) {
        const problems = [];
        if (!mr.changed || mr.action !== 'write' || mr.winner !== 'remote') problems.push('expected write');
        if (mr.entry && mr.entry.updatedAt !== sim.updatedAt) problems.push('updatedAt not from remote');
        // 本地匹配字段按 (type, paperId) 对齐保留
        const localSeen = new Map();
        const localMap = new Map();
        for (const r of (entry.records || [])) localMap.set(recKey(r, localSeen), r);
        const mergedSeen = new Map();
        let preserved = 0;
        let kept = 0;
        let addedMissing = 0;
        let sawDropped = false;
        for (const r of (mr.entry ? mr.entry.records : [])) {
          const rk = recKey(r, mergedSeen);
          if (rk === droppedKey) { sawDropped = true; problems.push('dropped record still present'); }
          if (r.paperId === newPaperId) {
            if (r.localLevel === 'missing' && r.localItemID === null && r.localLibraryID === null
              && r.localConflicts === 0 && r.localReason === '') addedMissing++;
            else problems.push('new record not marked missing');
          }
          const local = localMap.get(rk);
          if (local) {
            kept++;
            let ok = true;
            for (const f of LOCAL_FIELDS) {
              if (local[f] !== undefined && r[f] !== local[f]) ok = false;
            }
            if (ok) preserved++;
            else problems.push('local field lost for ' + rk);
          }
          if (r.paperId && sim.papers[r.paperId]) {
            for (const f of PAPER_FIELDS) {
              if (JSON.stringify(r[f]) !== JSON.stringify(sim.papers[r.paperId][f])) {
                problems.push('metadata mismatch ' + r.paperId + '.' + f);
                break;
              }
            }
          }
        }
        const droppedGone = (droppedKey && !sawDropped) ? 1 : 0;
        if (bumpedId) {
          const bumped = mr.entry.records.find(r => r.paperId === bumpedId);
          if (bumped && bumped.title === '远端改过的标题') RD.metadataRefreshed++;
          else problems.push('bumped metadata not applied');
        }
        if (mr.entry && mr.papers && mr.papers[newPaperId]) {
          if (mr.papers[newPaperId].title === '模拟远端新增的施引文献') RD.metadataFallbackOk++;
          else problems.push('new paper metadata missing');
        }
        const hadTotals = entry.totals !== undefined;
        const hadTrunc = entry.truncated !== undefined;
        if (mr.entry && ('totals' in mr.entry) === hadTotals && ('truncated' in mr.entry) === hadTrunc
          && JSON.stringify(mr.entry.totals) === JSON.stringify(entry.totals)
          && JSON.stringify(mr.entry.truncated) === JSON.stringify(entry.truncated)) {
          if (hadTotals || hadTrunc) RD.totalsPreserved++;
        }
        else problems.push('totals/truncated not preserved');
        // 合并结果重新投影应逐字符还原远端载荷（sha 稳定、两端一致）
        try {
          const reproj = JSON.stringify(S.projectEntry(mr.entry, mr.papers));
          if (reproj === JSON.stringify(simDec.payload)) RD.reprojectExact++;
          else problems.push('reprojection differs from remote payload');
        }
        catch (e) { problems.push('reproject threw: ' + (e && e.message)); }
        if (problems.length) mergeFail(key, problems.join('; '));
        else {
          RD.remoteWrites++;
          RD.localFieldsPreserved += preserved;
          RD.newRecordMissing += addedMissing;
          RD.droppedRecordGone += droppedGone;
        }
      }
    }

    // 3) 墓碑：更新的墓碑删；更早的墓碑忽略
    const u = Number(entry.updatedAt) || 0;
    const tNew = M.applyTombstone(entry, u + 1000);
    if (tNew.changed && tNew.action === 'delete' && tNew.removedAt === u + 1000 && tNew.removedAt >= u) {
      report.merge.tombstones.newerDeletes++;
    }
    else report.merge.tombstones.failures.push({ key, case: 'newer', tNew });
    if (u > 0) {
      report.merge.tombstones.olderChecked++;
      const tOld = M.applyTombstone(entry, u - 1);
      if (!tOld.changed && tOld.action === 'ignore') report.merge.tombstones.olderIgnored++;
      else report.merge.tombstones.failures.push({ key, case: 'older', tOld });
    }
  }
  else {
    mergeFail(key, 'decode failed, merge checks skipped');
  }
  report.timings.mergeMs = (report.timings.mergeMs || 0) + (performance.now() - tMerge);
}
const mergeAllMs = report.timings.mergeMs || 0;
delete report.timings.mergeMs;
report.timings.mergeAllMs = Math.round(mergeAllMs * 10) / 10;
report.timings.encodeAllMs = Math.round((performance.now() - tEncode - mergeAllMs) * 10) / 10;

const tDecode = performance.now();
let parsedOk = 0;
for (const html of allNoteHtml) {
  const p = S.parseNote(html);
  if (p && p.kind === 'entry') parsedOk++;
}
report.timings.decodeAllMs = Math.round((performance.now() - tDecode) * 10) / 10;
report.roundTrip.parsedNotes = parsedOk;

// ---------- 合并判定规则：确定性 / 对称性（与可行性验证同一组场景） ----------
function scenario(name, a, b, expectA) {
  const d1 = S.mergeDecision(a, b);
  const d2 = S.mergeDecision(b, a);
  const identical = a.updatedAt === b.updatedAt && a.deviceId === b.deviceId && a.sha === b.sha && !!a.tombstone === !!b.tombstone;
  const symmetric = (d1 === 'local' && d2 === 'remote') || (d1 === 'remote' && d2 === 'local')
    || (identical && d1 === 'local' && d2 === 'local');
  const pass = symmetric && (expectA === null || d1 === expectA);
  report.merge.scenarios.push({ name, ab: d1, ba: d2, expect: { ab: expectA }, symmetric, pass });
}
const base = { updatedAt: 1000, deviceId: 'dev-a', sha: 'a'.repeat(64), tombstone: false };
scenario('updatedAt 新者胜（local 新）', { ...base, updatedAt: 1001 }, base, 'local');
scenario('updatedAt 新者胜（remote 新）', base, { ...base, updatedAt: 1001 }, 'remote');
scenario('同刻不同设备：deviceId 大者胜（local 大）', { ...base, deviceId: 'dev-b' }, { ...base, deviceId: 'dev-a' }, 'local');
scenario('同刻不同设备：deviceId 大者胜（remote 大）', { ...base, deviceId: 'dev-a' }, { ...base, deviceId: 'dev-b' }, 'remote');
scenario('同刻同设备不同 sha：sha 大者胜', { ...base, sha: 'b'.repeat(64) }, base, 'local');
scenario('同刻：墓碑胜活条目（local 墓碑）', { ...base, tombstone: true }, base, 'local');
scenario('同刻：墓碑胜活条目（remote 墓碑）', base, { ...base, tombstone: true }, 'remote');
scenario('旧墓碑 vs 新条目：新条目胜', { ...base, tombstone: true }, { ...base, updatedAt: 1001 }, 'remote');
scenario('完全相同的副本：判 local（幂等）', base, { ...base }, 'local');
report.merge.pass = report.merge.scenarios.every(s => s.pass);

const A = { updatedAt: 1000, deviceId: 'dev-a', sha: 'a'.repeat(64), tombstone: false };
const B = { updatedAt: 1000, deviceId: 'dev-b', sha: 'b'.repeat(64), tombstone: false };
const winnerOnA = S.mergeDecision(A, B) === 'local' ? A : B;
const winnerOnB = S.mergeDecision(B, A) === 'local' ? B : A;
report.merge.crossDeviceConverge = winnerOnA === winnerOnB;

const RD2 = report.merge.realData;

report.verdict = {
  zeroHostDependency: true,
  roundTripAllOk: report.roundTrip.failed === 0 && report.roundTrip.ok === report.projection.entries,
  nodeCryptoAllAgree: report.roundTrip.nodeCryptoDisagree.length === 0,
  noLocalFieldsInPayload: report.projection.localFieldsLeaked === 0,
  mergeRulesPass: report.merge.pass && report.merge.crossDeviceConverge,
  maxChunkWithinLimit: report.projection.maxChunks <= 2 && report.projection.maxNoteHtmlLen < S.NOTE_LIMIT,
  echoAllIgnored: RD2.echoIgnored === RD2.checked,
  mergeRealDataOk: RD2.remoteWrites === RD2.checked && RD2.failures.length === 0,
  tombstonesOk: report.merge.tombstones.failures.length === 0
    && report.merge.tombstones.newerDeletes === RD2.checked
    && report.merge.tombstones.olderIgnored === report.merge.tombstones.olderChecked
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

console.log(JSON.stringify({
  modules: report.modules,
  source: report.source,
  projection: report.projection,
  roundTrip: {
    ok: report.roundTrip.ok, failed: report.roundTrip.failed,
    nodeCryptoAgree: report.roundTrip.nodeCryptoAgree, nodeCryptoDisagree: report.roundTrip.nodeCryptoDisagree.length
  },
  timings: report.timings,
  merge: {
    pass: report.merge.pass, crossDeviceConverge: report.merge.crossDeviceConverge,
    realData: {
      checked: RD2.checked, echoIgnored: RD2.echoIgnored, echoMissed: RD2.echoMissed.length,
      remoteWrites: RD2.remoteWrites, localFieldsPreserved: RD2.localFieldsPreserved,
      metadataRefreshed: RD2.metadataRefreshed, newRecordMissing: RD2.newRecordMissing,
      droppedRecordGone: RD2.droppedRecordGone, totalsPreserved: RD2.totalsPreserved,
      reprojectExact: RD2.reprojectExact, failures: RD2.failures.slice(0, 3)
    },
    tombstones: {
      newerDeletes: report.merge.tombstones.newerDeletes, olderIgnored: report.merge.tombstones.olderIgnored,
      failures: report.merge.tombstones.failures.slice(0, 3)
    }
  },
  verdict: report.verdict,
  out: outPath
}, null, 2));
if (!Object.values(report.verdict).every(Boolean)) process.exitCode = 1;
