/**
 * 云端同步可行性验证 · 格式/分片/合并的真实数据体检（只读 relations.json）
 *
 * 用法：node scripts/spikes/cloud-sync/analyze.mjs [--relations=<path>] [--out=<path>]
 * 默认读本机 Zotero profile 的 zotero-graph-relations.json（不写、不改任何 profile 文件）。
 * 结果 JSON 默认写到 build/sync-spike-format-report.json。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const protoFile = path.join(here, 'proto.js');

function arg(name, fallback) {
  const hit = process.argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function defaultRelationsPath() {
  const base = process.env.APPDATA || path.join(os.homedir(), 'Library', 'Application Support');
  return path.join(base, 'Zotero', 'Zotero', 'Profiles', 'b2k3w59x.default', 'zotero-graph-relations.json');
}

function loadProto() {
  // 裸上下文：只给 ES 内建对象，**不给** btoa / TextEncoder / crypto，证明原型零宿主依赖
  const context = {
    Math, Number, String, Object, Array, JSON, Error, RegExp, Uint8Array, Uint32Array, Map, Set,
    Infinity, NaN, isFinite, parseInt, parseFloat
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(protoFile, 'utf8'), context, { filename: protoFile });
  return context.ZoteroGraphSyncSpike;
}

const S = loadProto();
const relationsPath = arg('relations', process.env.ZGL_RELATIONS || defaultRelationsPath());
const outPath = arg('out', path.join(here, '..', '..', '..', 'build', 'sync-spike-format-report.json'));

const raw = fs.readFileSync(relationsPath, 'utf8');
const data = JSON.parse(raw);
const items = data.items || {};
const papersTable = data.papers || {};

const report = {
  at: new Date().toISOString(),
  source: { file: path.basename(relationsPath), bytes: fs.statSync(relationsPath).size, entries: Object.keys(items).length, papers: Object.keys(papersTable).length },
  format: { format: S.FORMAT, chunk: S.CHUNK },
  projection: { entries: 0, totalJsonChars: 0, totalB64Chars: 0, totalNoteHtmlChars: 0, totalNotes: 0,
    singleChunk: 0, multiChunk: 0, maxChunks: 0, maxNoteHtmlLen: 0, maxNoteHtmlTitle: null,
    totalRecords: 0, totalBundledPapers: 0, localFieldsStripped: 0 },
  roundTrip: { ok: 0, failed: 0, failures: [], nodeCryptoAgree: 0, nodeCryptoDisagree: [] },
  timings: {},
  merge: { scenarios: [] }
};

const tEncode = performance.now();
const allNoteHtml = [];
for (const [srcKey, entry] of Object.entries(items)) {
  const itemKey = srcKey.includes('-') ? srcKey.slice(srcKey.indexOf('-') + 1) : srcKey;
  const key = 'u:3561009:' + itemKey; // 真机环境探针得到的 userID
  const payload = S.projectEntry(entry, papersTable);
  // 统计被剥掉的本地字段数
  for (const r of (entry.records || [])) {
    for (const k of Object.keys(r || {})) {
      if (k.startsWith(S.LOCAL_FIELD_PREFIX)) report.projection.localFieldsStripped++;
    }
  }
  const enc = S.encodeEntry({ key, deviceId: 'analyze-device', payload });
  allNoteHtml.push(...enc.notes);

  // 独立校验：纯 JS 实现 vs Node 原生实现
  const json = JSON.stringify(payload);
  const nodeSha = crypto.createHash('sha256').update(json, 'utf8').digest('hex');
  const nodeB64 = Buffer.from(json, 'utf8').toString('base64');
  const nodeAgree = nodeSha === enc.sha && nodeB64.length === enc.b64Len;
  if (nodeAgree) report.roundTrip.nodeCryptoAgree++;
  else report.roundTrip.nodeCryptoDisagree.push({ key, nodeSha, protoSha: enc.sha, nodeB64: nodeB64.length, protoB64: enc.b64Len });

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
}
report.timings.encodeAllMs = Math.round((performance.now() - tEncode) * 10) / 10;

const tDecode = performance.now();
let parsedOk = 0;
for (const html of allNoteHtml) {
  const p = S.parseNote(html);
  if (p && p.kind === 'entry') parsedOk++;
}
report.timings.decodeAllMs = Math.round((performance.now() - tDecode) * 10) / 10;
report.roundTrip.parsedNotes = parsedOk;

// ---------- 合并判定：确定性 / 对称性 ----------
function scenario(name, a, b, expectA) {
  const d1 = S.mergeDecision(a, b);
  const d2 = S.mergeDecision(b, a);
  // 对称性：交换参数后胜者应换成另一端（同一端表示平局，平局只允许完全相同的副本）
  const symmetric = (d1 === 'local' && d2 === 'remote') || (d1 === 'remote' && d2 === 'local')
    || (d1 === 'local' && d2 === 'local' && a.deviceId === b.deviceId && a.sha === b.sha && a.updatedAt === b.updatedAt && !!a.tombstone === !!b.tombstone);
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

// 交叉设备收敛：两台设备分别以 (A,B) 和 (B,A) 顺序比较，必须选出同一个赢家
const A = { updatedAt: 1000, deviceId: 'dev-a', sha: 'a'.repeat(64), tombstone: false };
const B = { updatedAt: 1000, deviceId: 'dev-b', sha: 'b'.repeat(64), tombstone: false };
const devA = { local: A, remote: B };
const devB = { local: B, remote: A };
const winnerOnA = S.mergeDecision(devA.local, devA.remote) === 'local' ? A : B;
const winnerOnB = S.mergeDecision(devB.local, devB.remote) === 'local' ? B : A;
report.merge.crossDeviceConverge = winnerOnA === winnerOnB;

report.verdict = {
  roundTripAllOk: report.roundTrip.failed === 0 && report.roundTrip.ok === report.projection.entries,
  nodeCryptoAllAgree: report.roundTrip.nodeCryptoDisagree.length === 0,
  mergeRulesPass: report.merge.pass && report.merge.crossDeviceConverge,
  maxChunkWithinLimit: report.projection.maxChunks <= 2 && report.projection.maxNoteHtmlLen < 250000
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

console.log(JSON.stringify({
  source: report.source,
  projection: report.projection,
  roundTrip: { ok: report.roundTrip.ok, failed: report.roundTrip.failed, nodeCryptoAgree: report.roundTrip.nodeCryptoAgree, nodeCryptoDisagree: report.roundTrip.nodeCryptoDisagree.length },
  timings: report.timings,
  merge: { pass: report.merge.pass, crossDeviceConverge: report.merge.crossDeviceConverge },
  verdict: report.verdict,
  out: outPath
}, null, 2));
if (!Object.values(report.verdict).every(Boolean)) process.exitCode = 1;
