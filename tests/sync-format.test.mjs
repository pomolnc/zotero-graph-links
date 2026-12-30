/**
 * 云端同步格式模块（modules/sync-format.js）单元测试。
 *
 * 模块在 node:vm 裸上下文里加载：**不提供** btoa / TextEncoder / crypto.subtle / Zotero，
 * 一旦实现偷偷依赖宿主能力，用例会在加载或调用时直接抛错。
 * 另用 node:crypto 与 Buffer 作为独立对照组：纯 JS 的 sha256 / base64 / UTF-8 必须逐字节一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const formatFile = fileURLToPath(new URL('../modules/sync-format.js', import.meta.url));

function load() {
  const context = {
    Math, Number, String, Object, Array, JSON, Error, RegExp, Uint8Array, Uint32Array, Map, Set,
    Infinity, NaN, isFinite, parseInt, parseFloat
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(formatFile, 'utf8'), context, { filename: formatFile });
  return context.ZoteroGraphSyncFormat;
}
const S = load();
const shaNode = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
// vm 沙箱里造出来的对象原型属于另一个 realm，deepStrictEqual 会嫌「不是同一引用」；
// 比较前统一过一遍 JSON，变回宿主的普通对象。
const plain = (v) => JSON.parse(JSON.stringify(v));

test('sha256Hex matches node:crypto on ASCII, Chinese, emoji and 100k-char inputs', () => {
  const samples = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000),
    '中文条目：引用与施引（含全角标点）', 'emoji 😀🎉 and combining e\u0301', JSON.stringify({ a: 1, b: '二' }),
    'x'.repeat(100000)];
  for (const s of samples) {
    assert.equal(S.sha256Hex(s), shaNode(s), 'sha256 mismatch on len=' + s.length);
  }
});

test('utf8/base64 codecs round-trip and agree with Buffer on Unicode payloads', () => {
  const samples = ['', 'hello', '中文字符', '😀𠀀𪚥', 'mixed 中文 😀 <tag> & "quote" \\ \n\t',
    'x'.repeat(257), '长'.repeat(30000)];
  for (const s of samples) {
    const bytes = S.utf8ToBytes(s);
    assert.deepEqual(Array.from(bytes), Array.from(Buffer.from(s, 'utf8')));
    assert.equal(S.b64Encode(bytes), Buffer.from(s, 'utf8').toString('base64'));
    const back = S.bytesToUtf8(S.b64Decode(S.b64Encode(bytes)));
    assert.equal(back, s);
  }
});

test('b64Decode rejects malformed input instead of silently truncating', () => {
  for (const bad of ['abc', 'ab$d', 'a===', '====', 'A=AA', 'AB=C']) {
    assert.throws(() => S.b64Decode(bad), /base64/, 'should reject ' + JSON.stringify(bad));
  }
});

test('portable keys build, parse and map back to relations local keys', () => {
  const personal = S.makeKey('u', 1000001, 'D7MMPRVQ');
  assert.equal(personal, 'u:1000001:D7MMPRVQ');
  assert.deepEqual(plain(S.parseKey(personal)), { kind: 'u', ownerID: 1000001, itemKey: 'D7MMPRVQ' });
  assert.equal(S.makeKey('g', 42, 'ABCD2345'), 'g:42:ABCD2345');
  assert.deepEqual(plain(S.parseKey('g:42:ABCD2345')), { kind: 'g', ownerID: 42, itemKey: 'ABCD2345' });
  assert.equal(S.toLocalKey(personal, 1), '1-D7MMPRVQ');
  assert.equal(S.toLocalKey(personal, 0), '');
  assert.equal(S.toLocalKey('bad-key', 1), '');
  for (const bad of ['u:abc:AAAAAAAA', 'x:1:AAAAAAAA', 'u:1:AA-AA', 'u:1:', ':1:AAAAAAAA', 'u:1:AAAAAAAA\n', 'u:1:AAAAAAAA"']) {
    assert.equal(S.parseKey(bad), null, 'should reject ' + JSON.stringify(bad));
  }
  assert.throws(() => S.makeKey('x', 1, 'AAAAAAAA'), /同步键/);
  assert.throws(() => S.makeKey('u', 0, 'AAAAAAAA'), /ownerID/);
  assert.throws(() => S.makeKey('u', 1, 'bad key'), /同步键/);
});

test('projectEntry strips local* fields and record metadata, bundles only referenced papers, and is deterministic', () => {
  const entry = {
    updatedAt: 1766843000000, provider: 'openalex',
    seed: { paperId: 'W1', title: '种子', year: 2020 },
    counts: { reference: 2, citation: 1 },
    records: [
      { type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2',
        localLevel: 'inLibrary', localItemID: 11, localLibraryID: 1, localConflicts: 0, localReason: 'x' },
      { type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文', paperId: 'W3',
        localLevel: 'missing', localItemID: null, localLibraryID: null, localReason: '' }
    ]
  };
  const papers = { W1: { title: '种子' }, W2: { title: '被引' }, W3: { title: '施引' }, W999: { title: '无关' } };
  const p = S.projectEntry(entry, papers);
  assert.deepEqual(Object.keys(p), ['v', 'updatedAt', 'provider', 'seed', 'counts', 'records', 'papers']);
  assert.equal(p.records.length, 2);
  for (const r of p.records) {
    assert.deepEqual(Object.keys(r).filter(k => k.startsWith('local')), []);
  }
  assert.deepEqual(Object.keys(p.papers), ['W2', 'W3']);
  assert.equal(JSON.stringify(S.projectEntry(entry, papers)), JSON.stringify(p));
});

test('projectEntry emits the same payload for compact disk entries and expanded memory entries', () => {
  const compact = {
    updatedAt: 5000, provider: 'openalex', seed: { paperId: 'W1' }, counts: { references: 1, citations: 1 },
    totals: { references: 3, citations: 1 },
    truncated: { references: 2, citations: 0, total: 2, limit: 1 },
    records: [
      { type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2', mutual: true,
        localLevel: 'matched', localItemID: 11, localLibraryID: 1, localConflicts: 0, localReason: 'DOI' }
    ]
  };
  const papers = { W2: { title: '被引', year: 2019, authors: ['A'], venue: 'V', doi: '10.1/w2', citationCount: 5, url: 'u' } };
  // 内存展开形状：记录上带着元数据（relations._expandRecord 的结果）
  const expanded = {
    updatedAt: 5000, provider: 'openalex', seed: { paperId: 'W1' }, counts: { references: 1, citations: 1 },
    totals: compact.totals, truncated: compact.truncated,
    records: [
      { type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2',
        title: '被引', year: 2019, authors: ['A'], venue: 'V', doi: '10.1/w2', citationCount: 5, url: 'u',
        localLevel: 'matched', localItemID: 11, localLibraryID: 1, localConflicts: 0, localReason: 'DOI', mutual: true }
    ]
  };
  const fromCompact = JSON.stringify(S.projectEntry(compact, papers));
  const fromExpanded = JSON.stringify(S.projectEntry(expanded, papers));
  assert.equal(fromExpanded, fromCompact);
  const parsed = JSON.parse(fromCompact);
  assert.deepEqual(Object.keys(parsed), ['v', 'updatedAt', 'provider', 'seed', 'counts', 'totals', 'truncated', 'records', 'papers']);
  assert.deepEqual(parsed.records[0], {
    type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2', mutual: true
  });
  assert.deepEqual(parsed.papers.W2, papers.W2);
  // 没有 totals/truncated 的条目不会凭空多出这两个键
  const bare = S.projectEntry({ updatedAt: 1, records: [] }, {});
  assert.deepEqual(Object.keys(bare), ['v', 'updatedAt', 'provider', 'seed', 'counts', 'records', 'papers']);
});

test('projectEntry keeps metadata inline only for records without a paperId', () => {
  const entry = {
    updatedAt: 9, provider: 'openalex',
    records: [{ type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: '',
      title: '无 ID 文献', year: 2001, authors: ['Z'], venue: 'V', doi: '', citationCount: 0, url: '' }]
  };
  const p = S.projectEntry(entry, {});
  assert.equal(p.records[0].title, '无 ID 文献');
  assert.equal(Object.keys(p.papers).length, 0);
});

test('encodeEntry emits CHUNK-sized base64 slices with a readable title and verifiable envelope', () => {
  const payload = {
    v: 1, updatedAt: 1766843000123, provider: 'openalex',
    seed: { paperId: 'W1', title: '中文种子' }, counts: { reference: 1, citation: 0 },
    records: [{ type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2' }],
    papers: { W2: { title: 'A <B> & "C"' } }
  };
  const key = 'u:1000001:ABCD2345';
  const enc = S.encodeEntry({ key, deviceId: 'dev-a', payload });
  assert.equal(enc.total, 1);
  const p = S.parseNote(enc.notes[0]);
  assert.equal(p.kind, 'entry');
  assert.equal(p.key, key);
  assert.equal(p.updatedAt, 1766843000123);
  assert.equal(p.sha, shaNode(JSON.stringify(payload)));
  assert.equal(p.title, 'ZGL 同步数据 · u:1000001:ABCD2345 · 1/1');
  assert.match(enc.notes[0], /data-zgl-rev="1766843000123"/);
  const dec = S.decodeEntry(enc.notes);
  assert.equal(dec.ok, true);
  assert.equal(dec.errors.length, 0);
  assert.equal(JSON.stringify(dec.payload), JSON.stringify(payload));
  // 笔记字段留给 Zotero 的硬约束：单条远低于 250,000 字符上限
  assert.ok(enc.notes[0].length < 250000);
});

test('chunk boundaries split exactly at the configured size and reassemble in any note order', () => {
  // 构造 b64 长度正好是 8 的整数倍的载荷；chunk 取整块长度 → 单片，少 4 个字符 → 两片
  const make = (n) => ({ v: 1, updatedAt: 1, provider: 'p'.repeat(n), seed: null, counts: null,
    records: [], papers: {} });
  const b64len = (p) => S.b64Encode(S.utf8ToBytes(JSON.stringify(p))).length;

  let n = 1;
  let p1 = make(n);
  while (b64len(p1) % 8 !== 0) { n++; p1 = make(n); }
  const L = b64len(p1);
  assert.ok(L > 8);
  const one = S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: p1 }, { chunk: L });
  assert.equal(one.total, 1);
  assert.equal(one.notes.length, 1);
  assert.equal(S.parseNote(one.notes[0]).chunk.length, L);

  const over = S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: p1 }, { chunk: L - 4 });
  assert.equal(over.total, 2);
  assert.equal(over.total, Math.ceil(over.b64Len / (L - 4)));
  const chunks = over.notes.map(h => S.parseNote(h).chunk);
  assert.equal(chunks[0].length, L - 4);
  assert.equal(chunks[1].length, 4);
  // 分片乱序传入也能拼回（按 part 排序）
  const dec = S.decodeEntry(over.notes.slice().reverse());
  assert.equal(dec.ok, true);
  assert.equal(JSON.stringify(dec.payload), JSON.stringify(p1));
});

test('decodeEntry rejects tampered, missing, duplicated, mixed-key or truncated notes', () => {
  const payload = { v: 1, updatedAt: 5, provider: 'p', seed: null, counts: null,
    records: [{ type: 'reference', relation: 'cites', direction: 'out', label: '本文引用', paperId: 'W2' }],
    papers: { W2: { title: 't' } } };
  const enc = S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload }, { chunk: 16 });
  assert.ok(enc.total > 1, 'need multi-chunk payload for this case');
  const html = enc.notes;

  // 篡改分片内容里的一个 base64 字符
  const tampered = html.slice();
  const m = /(<pre data-zgl-part="1">)([A-Za-z0-9+/])/.exec(tampered[0]);
  const repl = m[2] === 'A' ? 'B' : 'A';
  tampered[0] = tampered[0].replace(m[0], m[1] + repl);
  let dec = S.decodeEntry(tampered);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /校验和/.test(e)), 'tamper should fail checksum');

  // 缺一片
  dec = S.decodeEntry(html.slice(1));
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /缺少分片/.test(e)));

  // 重复一片
  dec = S.decodeEntry([...html, html[0]]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /重复/.test(e)));

  // 混入别的条目的分片
  const other = S.encodeEntry({ key: 'u:1:BBBBBBBB', deviceId: 'd', payload }, { chunk: 16 });
  dec = S.decodeEntry([html[0], other.notes[1]]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /key 不一致/.test(e)));

  // 分片被 HTML 截断（少了一半载荷，但片头 sha 没变）
  const cut = html[0].replace(/(<pre data-zgl-part="1">)([A-Za-z0-9+/]{4})/, '$1');
  dec = S.decodeEntry([cut, ...html.slice(1)]);
  assert.equal(dec.ok, false);

  // 非同步笔记（普通 Zotero 笔记 HTML）返回 null，不误判
  assert.equal(S.parseNote('<p>普通笔记</p>'), null);
  assert.equal(S.parseNote('ZGL 同步数据 · 随便写的文字'), null);
  const none = S.decodeEntry([]);
  assert.equal(none.ok, false);
  assert.equal(none.payload, null);
  assert.deepEqual(Array.from(none.errors), ['没有可解析的分片']);
});

test('parseNote skips unknown kinds, bad keys or bad devices instead of crashing', () => {
  const html = S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: { v: 1, updatedAt: 1, provider: null, seed: null, counts: null, records: [], papers: {} } }).notes[0];
  assert.equal(S.parseNote(html.replace('data-zgl-kind="entry"', 'data-zgl-kind="future"')), null);
  assert.equal(S.parseNote(html.replace('data-zgl-key="u:1:AAAAAAAA"', 'data-zgl-key="bad key"')), null);
  assert.equal(S.parseNote(html.replace('data-zgl-device="d"', 'data-zgl-device="a\\"b"')), null);
  assert.equal(S.parseNote(html.replace('data-zgl-sha="', 'data-zgl-sha="zz')), null);
  // 标题文字不像本格式的普通 div 笔记也不误判
  assert.equal(S.parseNote('<div data-zgl-sync="1" data-zgl-kind="tomb" data-zgl-key="bad" data-zgl-rev="1" data-zgl-device="d">x</div>'), null);
});

test('decodeEntry rejects unknown payload versions and malformed payload shapes', () => {
  // 未知版本/坏结构不能被 encodeEntry 拦下（那是写入侧校验），这里手工造笔记模拟远端将来版本或损坏
  const craft = (payload) => {
    const json = JSON.stringify(payload);
    const b64 = S.b64Encode(S.utf8ToBytes(json));
    const sha = S.sha256Hex(json);
    return S.buildEntryHtml('u:1:AAAAAAAA', Number(payload.updatedAt) || 0, sha, 'd', 1, 1, b64);
  };
  let dec = S.decodeEntry([craft({ v: 2, updatedAt: 7, records: [], papers: {} })]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /版本/.test(e)));
  dec = S.decodeEntry([craft({ v: 1, updatedAt: 7, records: 'nope', papers: {} })]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /结构/.test(e)));
  dec = S.decodeEntry([craft({ v: 1, updatedAt: 7, records: [], papers: [] })]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /结构/.test(e)));
  dec = S.decodeEntry([craft({ v: 1, updatedAt: 7, records: [] })]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /结构/.test(e)));
});

test('encodeEntry and encodeTombstone reject bad inputs and oversized notes up front', () => {
  const payload = { v: 1, updatedAt: 100, provider: null, seed: null, counts: null, records: [], papers: {} };
  assert.throws(() => S.encodeEntry({ key: 'bad', deviceId: 'd', payload }), /key/);
  assert.throws(() => S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'bad device', payload }), /deviceId/);
  assert.throws(() => S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: null }), /载荷/);
  assert.throws(() => S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: { ...payload, v: 2 } }), /版本/);
  assert.throws(() => S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: { ...payload, updatedAt: NaN } }), /updatedAt/);
  assert.throws(() => S.encodeTombstone('bad', 1, 'd'), /key/);
  assert.throws(() => S.encodeTombstone('u:1:AAAAAAAA', 1, 'bad device'), /deviceId/);
  assert.throws(() => S.encodeTombstone('u:1:AAAAAAAA', NaN, 'd'), /时间戳/);
  // 分片大于 250k 上限的笔记会在写入前被拦下，而不是写到一半被同步打回
  const big = { ...payload, provider: 'x'.repeat(200000) };
  assert.throws(() => S.encodeEntry({ key: 'u:1:AAAAAAAA', deviceId: 'd', payload: big }, { chunk: 249900 }),
    /上限/);
});

test('tombstone note encodes and parses without payload, and beats an entry at the same timestamp', () => {
  const html = S.encodeTombstone('u:1:AAAAAAAA', 2000, 'dev-a');
  assert.ok(!html.includes('<pre'));
  const p = S.parseNote(html);
  assert.equal(p.kind, 'tomb');
  assert.equal(p.key, 'u:1:AAAAAAAA');
  assert.equal(p.updatedAt, 2000);
  assert.equal(p.deviceId, 'dev-a');
  assert.equal(p.title, 'ZGL 同步数据 · 已移除 · u:1:AAAAAAAA');
  // 墓碑笔记不是条目分片，拼装时明确报错而不是当成空条目
  const dec = S.decodeEntry([html]);
  assert.equal(dec.ok, false);
  assert.ok(dec.errors.some(e => /kind=tomb/.test(e)));
  assert.equal(S.mergeDecision({ updatedAt: 2000, deviceId: 'dev-a', tombstone: true },
    { updatedAt: 2000, deviceId: 'dev-b', tombstone: false }), 'local');
  assert.equal(S.mergeDecision({ updatedAt: 2000, deviceId: 'dev-a', tombstone: false },
    { updatedAt: 2001, deviceId: 'dev-b', tombstone: true }), 'remote');
});

test('mergeDecision is deterministic, symmetric, and converges across two devices', () => {
  const a = { updatedAt: 1000, deviceId: 'dev-a', sha: 'a'.repeat(64), tombstone: false };
  const b = { updatedAt: 1000, deviceId: 'dev-b', sha: 'b'.repeat(64), tombstone: false };
  assert.equal(S.mergeDecision(a, b), 'remote');
  assert.equal(S.mergeDecision(b, a), 'local');
  assert.equal(S.mergeDecision({ ...a, updatedAt: 1001 }, b), 'local');
  assert.equal(S.mergeDecision(null, b), 'remote');
  assert.equal(S.mergeDecision(a, null), 'local');

  // 伪随机遍历：任意两副本，交换参数后结论必须相反（完全相同的副本除外）
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  const make = () => ({
    updatedAt: rnd() % 3,
    deviceId: 'dev-' + (rnd() % 3),
    sha: String(rnd() % 2).repeat(64),
    tombstone: rnd() % 4 === 0
  });
  for (let i = 0; i < 200; i++) {
    const x = make();
    const y = make();
    const xy = S.mergeDecision(x, y);
    const yx = S.mergeDecision(y, x);
    const identical = x.updatedAt === y.updatedAt && x.deviceId === y.deviceId
      && x.sha === y.sha && x.tombstone === y.tombstone;
    if (identical) {
      assert.equal(xy, 'local');
      assert.equal(yx, 'local');
    }
    else {
      assert.notEqual(xy, yx, 'must not pick both sides: ' + JSON.stringify({ x, y, xy, yx }));
    }
    const winnerX = xy === 'local' ? x : y;
    const winnerY = yx === 'local' ? y : x;
    assert.deepEqual(winnerX, winnerY, 'both devices must converge on the same winner');
  }
});
