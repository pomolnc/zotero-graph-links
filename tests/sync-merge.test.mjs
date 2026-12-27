/**
 * 云端同步合并模块（modules/sync-merge.js）单元测试。
 *
 * 与 sync-format 一起在 node:vm 裸上下文里加载（无 Zotero / 无宿主编码能力）。
 * 覆盖：远端更新覆盖、旧远端忽略、同刻决胜、回声/内容一致 noop、墓碑删除、
 * 本地 local* 字段保留、新增记录置 missing、元数据并集回退、幂等、双端收敛、不改入参。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

function load() {
  const context = {
    Math, Number, String, Object, Array, JSON, Error, RegExp, Uint8Array, Uint32Array, Map, Set,
    Infinity, NaN, isFinite, parseInt, parseFloat
  };
  vm.createContext(context);
  for (const rel of ['../modules/sync-format.js', '../modules/sync-merge.js']) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  return { F: context.ZoteroGraphSyncFormat, M: context.ZoteroGraphSyncMerge };
}
const { F, M } = load();
// vm 沙箱对象与宿主对象原型不同，deepEqual 前统一 JSON 化（同时保证可序列化）
const plain = (v) => JSON.parse(JSON.stringify(v));
const clone = (v) => JSON.parse(JSON.stringify(v));

const KEY = 'u:3561009:ABCD2345';
const DEV_A = 'device-a';
const DEV_B = 'device-b';

/** 文献元数据表（与真实 papers 表字段一致，字段顺序按 PAPER_FIELDS） */
const P = {
  W1: { title: '种子', year: 2020, authors: ['种子作者'], venue: 'Proc A', doi: '10.1/seed', citationCount: 10, url: 'https://openalex.org/W1' },
  W2: { title: '被引', year: 2019, authors: ['作者二'], venue: 'Conf B', doi: '10.1/w2', citationCount: 5, url: 'https://openalex.org/W2' },
  W3: { title: '施引', year: 2021, authors: ['作者三', '作者四'], venue: 'J C', doi: '10.1/w3', citationCount: 1, url: 'https://openalex.org/W3' },
  W4: { title: '仅本地', year: 2018, authors: [], venue: '', doi: '', citationCount: 0, url: '' },
  W5: { title: '远端新增', year: 2022, authors: ['作者五'], venue: 'D', doi: '10.1/w5', citationCount: 2, url: 'https://openalex.org/W5' },
  W7: { title: '两侧都有', year: 2015, authors: ['作者七'], venue: 'E', doi: '10.1/w7', citationCount: 7, url: 'https://openalex.org/W7' }
};

const MISSING = { localLevel: 'missing', localItemID: null, localLibraryID: null, localConflicts: 0, localReason: '' };
const MATCHED = { localLevel: 'matched', localItemID: 11, localLibraryID: 1, localConflicts: 0, localReason: 'DOI' };
const AMBIGUOUS = { localLevel: 'ambiguous', localItemID: 13, localLibraryID: 1, localConflicts: 2, localReason: 'title' };

/** relations 内存形状的记录（元数据从 P 展开，可覆盖 local* 等字段） */
function localRec(type, paperId, local) {
  const m = P[paperId] || {};
  const out = {
    type,
    relation: type === 'reference' ? 'cites' : 'citedBy',
    direction: type === 'reference' ? 'out' : 'in',
    label: type === 'reference' ? '本文引用' : '引用本文',
    paperId,
    title: m.title || '(untitled)',
    year: m.year === undefined ? null : m.year,
    authors: (m.authors || []).slice(),
    venue: m.venue || '',
    doi: m.doi || '',
    citationCount: m.citationCount || 0,
    url: m.url || ''
  };
  if (local) Object.assign(out, local);
  return out;
}

function compactRec(type, paperId, extra) {
  return Object.assign({
    type,
    relation: type === 'reference' ? 'cites' : 'citedBy',
    direction: type === 'reference' ? 'out' : 'in',
    label: type === 'reference' ? '本文引用' : '引用本文',
    paperId
  }, extra || {});
}

/** 远端条目（磁盘/投影形状，记录只有紧凑字段）→ 编码成笔记再解码，模拟「从同步分类读到」 */
function remoteRevision(entry, papers, deviceId) {
  const payload = F.projectEntry(entry, papers || P);
  const enc = F.encodeEntry({ key: KEY, deviceId: deviceId || DEV_B, payload });
  const decoded = F.decodeEntry(enc.notes);
  assert.equal(decoded.ok, true, 'remote revision should decode: ' + JSON.stringify(decoded.errors));
  return decoded;
}

test('a remote entry with no local counterpart is materialized with missing match fields and remote metadata', () => {
  const remote = {
    updatedAt: 2000, provider: 'openalex',
    seed: { paperId: 'W1', title: '种子', doi: '10.1/seed', year: 2020 },
    counts: { references: 1, citations: 1 },
    totals: { references: 2, citations: 1 },
    truncated: { references: 1, citations: 0, total: 1, limit: 1 },
    records: [
      compactRec('reference', 'W2'),
      compactRec('citation', 'W3', { mutual: true })
    ]
  };
  const decoded = remoteRevision(remote);
  const res = M.mergeRemoteEntry(null, decoded, P);
  assert.equal(res.changed, true);
  assert.equal(res.winner, 'remote');
  assert.equal(res.action, 'write');
  assert.deepEqual(plain(res.stats), { recordsTotal: 2, recordsAdded: 2, recordsKeptLocal: 0, recordsDropped: 0 });
  assert.deepEqual(Object.keys(res.entry), ['updatedAt', 'provider', 'seed', 'counts', 'totals', 'truncated', 'records']);
  assert.equal(res.entry.updatedAt, 2000);
  assert.deepEqual(plain(res.entry.seed), remote.seed);
  assert.deepEqual(plain(res.entry.counts), remote.counts);
  assert.deepEqual(plain(res.entry.totals), remote.totals);
  assert.deepEqual(plain(res.entry.truncated), remote.truncated);
  assert.deepEqual(plain(res.entry.records[0]), {
    type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2',
    title: '被引', year: 2019, authors: ['作者二'], venue: 'Conf B', doi: '10.1/w2', citationCount: 5,
    url: 'https://openalex.org/W2',
    ...MISSING
  });
  assert.equal(res.entry.records[1].mutual, true);
  assert.deepEqual(plain(res.entry.records[1]), {
    type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文', paperId: 'W3',
    title: '施引', year: 2021, authors: ['作者三', '作者四'], venue: 'J C', doi: '10.1/w3', citationCount: 1,
    url: 'https://openalex.org/W3',
    ...MISSING, mutual: true
  });
  assert.deepEqual(Object.keys(res.papers), ['W2', 'W3']);
  assert.deepEqual(plain(res.papers.W2), P.W2);
  assert.deepEqual(plain(res.papers.W3), P.W3);
});

test('a newer remote revision replaces metadata and record set while preserving local match fields per (type, paperId)', () => {
  const local = {
    updatedAt: 1000, provider: 'openalex', seed: { paperId: 'W1' }, counts: { references: 2, citations: 1 },
    records: [
      localRec('reference', 'W2', MATCHED),
      localRec('reference', 'W4', { localLevel: 'matched', localItemID: 12, localLibraryID: 1, localConflicts: 0, localReason: 'title' }),
      localRec('citation', 'W3', AMBIGUOUS)
    ]
  };
  const remote = {
    updatedAt: 2000, provider: 'crossref', seed: { paperId: 'W1', v: 2 }, counts: { references: 2, citations: 1 },
    records: [
      compactRec('reference', 'W2'),
      compactRec('reference', 'W5'),
      compactRec('citation', 'W3', { mutual: true })
    ]
  };
  const remotePapers = { ...P, W2: { ...P.W2, title: '被引 v2', citationCount: 99 } };
  const decoded = remoteRevision(remote, remotePapers);
  const res = M.mergeRemoteEntry(local, decoded, P, { localDeviceId: DEV_A, localSha: 'a'.repeat(64) });
  assert.equal(res.changed, true);
  assert.equal(res.action, 'write');
  assert.deepEqual(plain(res.stats), { recordsTotal: 3, recordsAdded: 1, recordsKeptLocal: 2, recordsDropped: 1 });
  assert.equal(res.entry.updatedAt, 2000);
  assert.equal(res.entry.provider, 'crossref');
  assert.deepEqual(plain(res.entry.seed), { paperId: 'W1', v: 2 });
  // 远端载荷没有 totals/truncated，合并结果也不该凭空带出来
  assert.equal('totals' in res.entry, false);
  assert.equal('truncated' in res.entry, false);
  assert.deepEqual(Array.from(res.entry.records, r => r.paperId), ['W2', 'W5', 'W3']);
  // W2：远端新标题 + 本地匹配结果
  assert.equal(res.entry.records[0].title, '被引 v2');
  assert.equal(res.entry.records[0].citationCount, 99);
  assert.deepEqual(plain({
    localLevel: res.entry.records[0].localLevel, localItemID: res.entry.records[0].localItemID,
    localLibraryID: res.entry.records[0].localLibraryID, localConflicts: res.entry.records[0].localConflicts,
    localReason: res.entry.records[0].localReason
  }), MATCHED);
  // W5：远端新增，无本地匹配结果
  assert.deepEqual(plain(res.entry.records[1]), { ...localRec('reference', 'W5'), ...MISSING });
  // W3：本地重复候选状态保留，远端 mutual 生效
  assert.equal(res.entry.records[2].mutual, true);
  assert.deepEqual(plain({
    localLevel: res.entry.records[2].localLevel, localItemID: res.entry.records[2].localItemID,
    localLibraryID: res.entry.records[2].localLibraryID, localConflicts: res.entry.records[2].localConflicts,
    localReason: res.entry.records[2].localReason
  }), AMBIGUOUS);
  // 本地独有的 W4 随远端胜者一起消失；papers 只含合并后记录引用到的条目
  assert.deepEqual(Object.keys(res.papers), ['W2', 'W5', 'W3']);
  assert.equal(res.papers.W2.title, '被引 v2');
  assert.equal(Object.keys(res.papers).includes('W4'), false);
});

test('an older remote revision is ignored and leaves the local entry untouched', () => {
  const local = {
    updatedAt: 2000, provider: 'openalex', seed: null, counts: null,
    records: [localRec('reference', 'W2', MATCHED)]
  };
  const decoded = remoteRevision({ updatedAt: 1000, provider: 'openalex', records: [compactRec('reference', 'W5')] });
  const res = M.mergeRemoteEntry(local, decoded, P, { localDeviceId: DEV_A });
  assert.equal(res.changed, false);
  assert.equal(res.winner, 'local');
  assert.equal(res.action, 'ignore');
  assert.equal(res.entry, local);
  assert.equal(res.stats, null);
  assert.deepEqual(Object.keys(res.papers), []);
});

test('same-timestamp conflicts are decided by deviceId and identical revisions are treated as local', () => {
  const local = {
    updatedAt: 2000, provider: 'openalex', seed: null, counts: null,
    records: [localRec('reference', 'W2', MATCHED)]
  };
  const remoteEntry = { updatedAt: 2000, provider: 'openalex', seed: null, counts: null,
    records: [compactRec('reference', 'W5')] };
  const decoded = remoteRevision(remoteEntry, P, DEV_B);

  // 同刻：device-b > device-a → 远端胜
  let res = M.mergeRemoteEntry(local, decoded, P, { localDeviceId: DEV_A, localSha: 'a'.repeat(64) });
  assert.equal(res.changed, true);
  assert.equal(res.winner, 'remote');
  assert.equal(res.action, 'write');

  // 同刻：本地 device-b > 远端 device-a → 本地胜，忽略
  const localB = { ...local, records: local.records.slice() };
  const decodedA = remoteRevision(remoteEntry, P, DEV_A);
  res = M.mergeRemoteEntry(localB, decodedA, P, { localDeviceId: DEV_B, localSha: 'b'.repeat(64) });
  assert.equal(res.changed, false);
  assert.equal(res.winner, 'local');
  assert.equal(res.action, 'ignore');
  assert.equal(res.entry, localB);

  // 同一设备、同一 sha（就是自己上传的那份修订）→ 判 local，绝不当成远端改动再写一遍
  const selfEnc = F.encodeEntry({ key: KEY, deviceId: DEV_A, payload: F.projectEntry(local, P) });
  const selfDec = F.decodeEntry(selfEnc.notes);
  res = M.mergeRemoteEntry(local, selfDec, P, { localDeviceId: DEV_A, localSha: selfDec.sha });
  assert.equal(res.changed, false);
  assert.equal(res.winner, 'local');
  assert.equal(res.action, 'ignore');
});

test('remote wins on tie-break but identical content results in a noop instead of a rewrite', () => {
  const decoded = remoteRevision({
    updatedAt: 3000, provider: 'openalex', seed: { paperId: 'W1' }, counts: { references: 1, citations: 0 },
    records: [compactRec('reference', 'W2')]
  }, P, DEV_B);
  const materialized = M.mergeRemoteEntry(null, decoded, P).entry;
  // 本地内容与远端完全一致，但本地没记下上次同步的 device/sha（按空值判）→ 判定上远端胜出
  const res = M.mergeRemoteEntry(materialized, decoded, P, { localDeviceId: DEV_A, localSha: 'f'.repeat(64) });
  assert.equal(res.winner, 'remote');
  assert.equal(res.action, 'noop');
  assert.equal(res.changed, false);
  assert.equal(res.entry, materialized);
  assert.equal(res.stats, null);
});

test('records align by (type, paperId), not by paperId alone, and duplicate keys align by occurrence', () => {
  const local = {
    updatedAt: 1000, provider: 'openalex', seed: null, counts: null,
    records: [
      localRec('reference', 'W7', { localLevel: 'matched', localItemID: 21, localLibraryID: 1, localConflicts: 0, localReason: 'DOI' }),
      localRec('citation', 'W7', { localLevel: 'ambiguous', localItemID: 31, localLibraryID: 1, localConflicts: 2, localReason: 'title' }),
      localRec('reference', 'W7', { localLevel: 'missing', localItemID: null, localLibraryID: null, localConflicts: 0, localReason: '' })
    ]
  };
  const remote = {
    updatedAt: 2000, provider: 'openalex', seed: null, counts: null,
    records: [
      compactRec('reference', 'W7'),
      compactRec('citation', 'W7'),
      compactRec('reference', 'W7')
    ]
  };
  const decoded = remoteRevision(remote, P);
  const res = M.mergeRemoteEntry(local, decoded, P, { localDeviceId: DEV_A });
  assert.equal(res.action, 'write');
  assert.deepEqual(plain(res.stats), { recordsTotal: 3, recordsAdded: 0, recordsKeptLocal: 3, recordsDropped: 0 });
  assert.equal(res.entry.records[0].localItemID, 21);
  assert.equal(res.entry.records[1].localLevel, 'ambiguous');
  assert.equal(res.entry.records[1].localItemID, 31);
  assert.equal(res.entry.records[1].localConflicts, 2);
  assert.equal(res.entry.records[2].localLevel, 'missing');

  // 远端调换两侧顺序：仍按 (type, paperId) 各认各的，不串位
  const swapped = remoteRevision({ ...remote, records: [compactRec('citation', 'W7'), compactRec('reference', 'W7')] }, P);
  const res2 = M.mergeRemoteEntry(local, swapped, P, { localDeviceId: DEV_A });
  assert.equal(res2.entry.records[0].type, 'citation');
  assert.equal(res2.entry.records[0].localItemID, 31);
  assert.equal(res2.entry.records[0].localConflicts, 2);
  assert.equal(res2.entry.records[1].localItemID, 21);
  assert.deepEqual(plain(res2.stats), { recordsTotal: 2, recordsAdded: 0, recordsKeptLocal: 2, recordsDropped: 1 });
});

test('legacy local records without local fields get missing defaults, and compact local entries work via localPapers', () => {
  const local = {
    updatedAt: 1000, provider: 'openalex', seed: null, counts: null,
    // 旧数据/磁盘紧凑形状：记录没有 local* 也没有元数据
    records: [compactRec('reference', 'W2'), compactRec('citation', 'W3')]
  };
  const remote = {
    updatedAt: 2000, provider: 'openalex', seed: null, counts: null,
    records: [compactRec('reference', 'W2'), compactRec('citation', 'W3')]
  };
  const decoded = remoteRevision(remote, P);
  const res = M.mergeRemoteEntry(local, decoded, P, { localDeviceId: DEV_A });
  assert.equal(res.action, 'write');
  assert.deepEqual(plain({
    localLevel: res.entry.records[0].localLevel, localItemID: res.entry.records[0].localItemID,
    localLibraryID: res.entry.records[0].localLibraryID, localConflicts: res.entry.records[0].localConflicts,
    localReason: res.entry.records[0].localReason
  }), MISSING);
  assert.equal(res.entry.records[0].title, '被引');
  assert.equal(res.entry.records[1].title, '施引');
});

test('metadata falls back from remote papers to the local record, then local papers table, then defaults', () => {
  const local = {
    updatedAt: 1000, provider: 'openalex', seed: null, counts: null,
    records: [
      localRec('reference', 'W9', { title: '来自本地记录', year: 2017, authors: ['L'], venue: '', doi: '', citationCount: 0, url: '' })
    ]
  };
  // 远端载荷的 papers 表缺 W8/W9（正常不会发生，属于防御）：W8 在本地 papers 表里，WX 哪都没有
  const payload = {
    v: 1, updatedAt: 3000, provider: 'openalex', seed: null, counts: null,
    records: [compactRec('reference', 'W8'), compactRec('reference', 'W9'), compactRec('reference', 'WX')],
    papers: {}
  };
  const enc = F.encodeEntry({ key: KEY, deviceId: DEV_B, payload });
  const decoded = F.decodeEntry(enc.notes);
  const localPapers = { W8: { title: '来自本地表', year: 2016, authors: ['T'], venue: 'V', doi: '10.1/w8', citationCount: 3, url: 'u8' } };
  const res = M.mergeRemoteEntry(local, decoded, localPapers, { localDeviceId: DEV_A });
  assert.equal(res.action, 'write');
  assert.equal(res.entry.records[0].paperId, 'W8');
  assert.equal(res.entry.records[0].title, '来自本地表');
  assert.equal(res.entry.records[0].year, 2016);
  assert.deepEqual(plain(res.entry.records[0].authors), ['T']);
  assert.equal(res.entry.records[1].paperId, 'W9');
  assert.equal(res.entry.records[1].title, '来自本地记录');
  assert.equal(res.entry.records[1].year, 2017);
  assert.deepEqual(plain(res.entry.records[1].authors), ['L']);
  assert.deepEqual(plain({
    title: res.entry.records[2].title, year: res.entry.records[2].year, authors: res.entry.records[2].authors,
    venue: res.entry.records[2].venue, doi: res.entry.records[2].doi,
    citationCount: res.entry.records[2].citationCount, url: res.entry.records[2].url
  }), { title: '(untitled)', year: null, authors: [], venue: '', doi: '', citationCount: 0, url: '' });
});

test('remote records may not smuggle local* fields, while unknown non-local fields pass through', () => {
  const payload = {
    v: 1, updatedAt: 3000, provider: 'openalex', seed: null, counts: null,
    records: [{
      ...compactRec('reference', 'W2'),
      localLevel: 'matched', localItemID: 999, localLibraryID: 1, localConflicts: 0, localReason: 'spoof',
      futureField: 'keep-me'
    }],
    papers: { W2: P.W2 }
  };
  const decoded = F.decodeEntry(F.encodeEntry({ key: KEY, deviceId: DEV_B, payload }).notes);
  const res = M.mergeRemoteEntry(null, decoded, P);
  const rec = res.entry.records[0];
  assert.deepEqual(plain({
    localLevel: rec.localLevel, localItemID: rec.localItemID, localLibraryID: rec.localLibraryID,
    localConflicts: rec.localConflicts, localReason: rec.localReason
  }), MISSING);
  assert.equal(rec.futureField, 'keep-me');
  // 重新投影时本地字段仍被剥掉，不会把默认值写回同步载荷
  const projected = F.projectEntry(res.entry, res.papers);
  assert.equal('localLevel' in projected.records[0], false);
  assert.equal(projected.records[0].futureField, 'keep-me');
});

test('mergeRemoteEntry and applyTombstone do not mutate their inputs', () => {
  const local = {
    updatedAt: 1000, provider: 'openalex', seed: { paperId: 'W1' }, counts: { references: 1, citations: 0 },
    totals: { references: 1, citations: 0 },
    records: [localRec('reference', 'W2', MATCHED)]
  };
  const remote = {
    updatedAt: 2000, provider: 'crossref', seed: { paperId: 'W1', s: 2 }, counts: { references: 2, citations: 0 },
    records: [compactRec('reference', 'W2'), compactRec('reference', 'W5')]
  };
  const decoded = remoteRevision(remote, P);
  const localPapers = clone(P);
  const snapLocal = clone(local);
  const snapDecoded = clone(plain(decoded));
  const snapPapers = clone(localPapers);
  const res = M.mergeRemoteEntry(local, decoded, localPapers, { localDeviceId: DEV_A });
  assert.equal(res.changed, true);
  assert.deepEqual(plain(local), snapLocal);
  assert.deepEqual(plain(decoded), snapDecoded);
  assert.deepEqual(plain(localPapers), snapPapers);
  // 结果里的嵌套对象是独立副本：改结果不会改到解码载荷
  res.entry.seed.s = 99;
  res.entry.records[0].authors.push('注入');
  assert.equal(decoded.payload.seed.s, 2);
  assert.equal(decoded.payload.papers.W2.authors.includes('注入'), false);
  // 墓碑判定同样无副作用
  const snap2 = clone(local);
  M.applyTombstone(local, 5000);
  assert.deepEqual(plain(local), snap2);
});

test('merging the same remote revision again is a no-op and the merged entry re-projects to the exact remote payload', () => {
  const remote = {
    updatedAt: 4000, provider: 'openalex', seed: { paperId: 'W1', title: '种子' }, counts: { references: 2, citations: 1 },
    totals: { references: 3, citations: 1 },
    truncated: { references: 1, citations: 0, total: 1, limit: 1, limits: { references: 1, citations: 1 } },
    records: [
      compactRec('reference', 'W2'),
      compactRec('reference', 'W5', { mutual: true }),
      compactRec('citation', 'W3')
    ]
  };
  const decoded = remoteRevision(remote, P);
  const first = M.mergeRemoteEntry(null, decoded, P);
  assert.equal(first.action, 'write');
  // 合并后的内存形状条目重新投影，必须逐字符还原远端载荷（sha 才能稳定、两端才能一致）
  const reprojected = JSON.stringify(F.projectEntry(first.entry, first.papers));
  assert.equal(reprojected, JSON.stringify(decoded.payload));

  // 第二次合并同一远端：状态已记下该修订 → 判定 local
  const again = M.mergeRemoteEntry(first.entry, decoded, first.papers, { localDeviceId: DEV_B, localSha: decoded.sha });
  assert.equal(again.changed, false);
  assert.equal(again.winner, 'local');
  assert.equal(again.action, 'ignore');
  assert.equal(again.entry, first.entry);

  // 状态还没记下（device/sha 为空）→ 判定上远端胜，但内容一致走 noop，不触发写盘
  const blind = M.mergeRemoteEntry(first.entry, decoded, first.papers);
  assert.equal(blind.changed, false);
  assert.equal(blind.winner, 'remote');
  assert.equal(blind.action, 'noop');
  assert.equal(blind.entry, first.entry);
});

test('two devices merging the same newer remote revision converge on identical non-local content', () => {
  const remote = {
    updatedAt: 5000, provider: 'openalex', seed: { paperId: 'W1' }, counts: { references: 2, citations: 0 },
    records: [compactRec('reference', 'W2'), compactRec('reference', 'W5')]
  };
  const decoded = remoteRevision(remote, P, DEV_B);
  const devA = {
    updatedAt: 1000, provider: 'openalex', seed: null, counts: null,
    records: [localRec('reference', 'W2', MATCHED)]
  };
  const devB = {
    updatedAt: 1000, provider: 'openalex', seed: null, counts: null,
    records: [localRec('reference', 'W2', MISSING)]
  };
  const resA = M.mergeRemoteEntry(devA, decoded, P, { localDeviceId: DEV_A });
  const resB = M.mergeRemoteEntry(devB, decoded, P, { localDeviceId: DEV_B });
  assert.equal(resA.action, 'write');
  assert.equal(resB.action, 'write');
  // 同步载荷逐字符一致（本地匹配状态差异被投影剥离）
  assert.equal(JSON.stringify(F.projectEntry(resA.entry, resA.papers)), JSON.stringify(F.projectEntry(resB.entry, resB.papers)));
  assert.equal(resA.entry.updatedAt, resB.entry.updatedAt);
  // 但各自保留自己的匹配状态
  assert.equal(resA.entry.records[0].localLevel, 'matched');
  assert.equal(resB.entry.records[0].localLevel, 'missing');
});

test('applyTombstone deletes on newer or equal timestamps, ignores older tombstones and absent entries', () => {
  const local = { updatedAt: 2000, provider: 'openalex', records: [localRec('reference', 'W2', MATCHED)] };
  let res = M.applyTombstone(local, 2001);
  assert.equal(res.changed, true);
  assert.equal(res.winner, 'remote');
  assert.equal(res.action, 'delete');
  assert.equal(res.removed, true);
  assert.equal(res.removedAt, 2001);
  // 同刻墓碑胜活条目（与 mergeDecision 一致），且 removedAt ≥ 本地 updatedAt，_merge 才会真删
  res = M.applyTombstone(local, 2000);
  assert.equal(res.action, 'delete');
  assert.equal(res.removedAt, 2000);
  assert.ok(res.removedAt >= local.updatedAt);
  // 旧墓碑删不掉新条目
  res = M.applyTombstone(local, 1999);
  assert.equal(res.changed, false);
  assert.equal(res.action, 'ignore');
  assert.equal(res.removed, false);
  assert.equal(res.removedAt, null);
  // 本地本来就没有：没有可删的
  res = M.applyTombstone(null, 9999);
  assert.equal(res.changed, false);
  assert.equal(res.action, 'ignore');
  assert.equal(res.removed, false);
  assert.throws(() => M.applyTombstone(local, NaN), /时间戳/);
  assert.throws(() => M.applyTombstone(local, -1), /时间戳/);
});

test('mergeRemoteEntry refuses decoded input that is missing or failed validation', () => {
  const bad = [
    null,
    undefined,
    { ok: false, errors: ['校验和不匹配'], payload: null },
    { ok: true, payload: null },
    { ok: true, payload: [] }
  ];
  for (const input of bad) {
    assert.throws(() => M.mergeRemoteEntry(null, input, P), /未通过校验/, JSON.stringify(input));
  }
});

test('missing module dependency surfaces as a clear error instead of a ReferenceError', () => {
  const context = { Math, Number, String, Object, Array, JSON, Error, RegExp, Uint8Array, Uint32Array, Map, Set };
  vm.createContext(context);
  const file = fileURLToPath(new URL('../modules/sync-merge.js', import.meta.url));
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  assert.throws(() => context.ZoteroGraphSyncMerge.applyTombstone({ updatedAt: 1 }, 2), /ZoteroGraphSyncFormat/);
});
