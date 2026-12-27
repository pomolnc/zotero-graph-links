// 阶段 4 真机双设备实测探针
// 设备 A = 真实插件（Zotero 本体，完整 sync 编排 + Notifier 自动拉取）；
// 设备 B = 探针内模拟的另一台设备：独立 deviceId、独立关系快照与状态（落盘 zg-stage4-device-b.json），
//          共用同一个真实同步分类 / 笔记仓库作为传输通道，笔记读写与合并直接使用生产模块
//          sync-format / sync-merge / sync-store（不改写数据格式、不绕过校验）。
// 场景：首次全量上传 → B 首次拉取 → A 改 B 合（保留本地匹配）→ B 改 A 自动拉取 → 并发改同一目标条目
//       → 双向删除墓碑 → 一端离线期间双方改动后恢复收敛。
(async () => {
  const R = { at: new Date().toISOString(), ok: false, error: null, rounds: {}, checks: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const save = async () => {
    const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
    f.append('zg-phase4-dual.json');
    await Zotero.File.putContentsAsync(f, JSON.stringify(R, null, 2));
  };
  const expect = (cond, msg, detail) => {
    if (!cond) {
      throw new Error('CHECK FAILED: ' + msg + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
    }
    R.checks.push(msg);
  };
  try {
    const G = Zotero.__zoteroGraph;
    const rel = G.modules.relations;
    const sync = G.modules.sync;
    const store = G.modules.syncStore;
    const F = G.modules.syncFormat;
    const M = G.modules.syncMerge;
    const libID = Zotero.Libraries.userLibraryID;
    const USER = Number(Zotero.Users.getCurrentUserID());
    R.context = { libID: libID, userID: USER, zotero: Zotero.version, startedAt: new Date().toISOString() };

    if (sync.getStatus().enabled) sync.disable();
    await rel.init();

    const K1 = 'S5YYDC3L';
    const K2 = '4XZZSJ3T';
    const K3 = 'DL3YNRYV';
    const FIX = [K1, K2, K3];
    const P1 = 'W4100000001';
    const P2 = 'W4100000002';
    const P3 = 'W4100000003';
    const localKeyOf = K => libID + '-' + K;
    const pkeyOf = K => 'u:' + USER + ':' + K;

    const item = K => ({ libraryID: libID, key: K });
    const synthRef = (paperId, title) => ({
      type: 'reference', relation: 'cites', direction: 'out', label: '本文引用',
      paperId: paperId, title: title, year: 2024, authors: ['Stage4 Bot'], venue: 'Stage4 Verify',
      doi: '10.4/' + paperId, citationCount: 1, url: 'https://openalex.org/' + paperId
    });
    const synthCit = (paperId, title) => ({
      type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文',
      paperId: paperId, title: title, year: 2024, authors: ['Stage4 Bot'], venue: 'Stage4 Verify',
      doi: '10.4/' + paperId, citationCount: 1, url: 'https://openalex.org/' + paperId
    });
    const projectEntry = entry => {
      const table = {};
      for (const r of (entry.records || [])) {
        const id = r.paperId ? String(r.paperId) : '';
        if (!id || table[id]) continue;
        const meta = {};
        for (const f of F.PAPER_FIELDS) if (r[f] !== undefined) meta[f] = r[f];
        table[id] = meta;
      }
      return F.projectEntry(entry, table);
    };
    const payloadFromEntry = entry => {
      const references = [];
      const citations = [];
      for (const r of (entry.records || [])) {
        const copy = JSON.parse(JSON.stringify(r));
        if (r.type === 'reference') references.push(copy);
        else citations.push(copy);
      }
      return { provider: entry.provider || 'openalex', seed: entry.seed || null, references: references, citations: citations };
    };
    const countsOf = records => {
      const references = records.filter(r => r.type === 'reference').length;
      const citations = records.filter(r => r.type === 'citation').length;
      return { references: references, citations: citations };
    };

    let clock = Date.now();
    const nextTick = () => {
      clock = Math.max(Date.now() + 1000, clock + 2000);
      return clock;
    };
    const waitFor = async (fn, label, timeoutMs) => {
      const t0 = Date.now();
      for (;;) {
        let val = false;
        try { val = fn(); } catch (e) { val = false; }
        if (val) return val;
        if (Date.now() - t0 > (timeoutMs || 15000)) throw new Error('timeout: ' + label);
        await sleep(120);
      }
    };

    /* ---------- 准备 fixture：3 条真实条目 key，改写为结构一致的可比对载荷 ---------- */
    for (let i = 0; i < FIX.length; i++) {
      const K = FIX[i];
      await rel.saveForItem(item(K), {
        provider: 'openalex',
        seed: { paperId: 'Wseed' + K, title: 'Stage 4 fixture ' + K, year: 2024, doi: '10.4/seed-' + K },
        references: [synthRef(P1, 'Stage4 Ref One'), synthRef(P2, 'Stage4 Ref Two')],
        citations: [synthCit(P3, 'Stage4 Cit One')]
      });
      const e = rel.get(item(K));
      Object.assign(e.records[0], {
        localLevel: 'matched', localItemID: 5000 + i + 1, localLibraryID: libID,
        localConflicts: 0, localReason: 'stage4-A'
      });
      expect(await rel.save(), 'fixture saved ' + K);
    }
    R.fixture = FIX.map(K => {
      const e = rel.get(item(K));
      return { key: K, updatedAt: e.updatedAt, records: e.records.length, local0: e.records[0].localItemID };
    });
    R.deviceA = store.state.deviceId;

    /* ---------- 设备 B 模拟器（独立 deviceId / 关系快照 / 状态文件，共用真实分类与笔记） ---------- */
    const B = {
      deviceId: 'zg-stage4-device-b',
      userID: USER,
      items: {},
      removed: {},
      entries: {},
      tombstones: {}
    };
    const persistB = async () => {
      const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
      f.append('zg-stage4-device-b.json');
      await Zotero.File.putContentsAsync(f, JSON.stringify(B, null, 2));
    };
    let colID = null;

    const scanLive = async () => store.scanCollection(colID);
    const liveFor = async pk => {
      const scan = await scanLive();
      return {
        entries: ((scan.entries || {})[pk] || {}).revisions || [],
        tombs: (scan.tombstones || {})[pk] || [],
        totalNotes: scan.totalNotes,
        unknown: scan.unknown,
        corrupt: (scan.corrupt || []).length
      };
    };
    const noLocalInPayload = payload => {
      for (const r of payload.records || []) {
        if (Object.keys(r).some(k => k.startsWith('local'))) return false;
      }
      return true;
    };
    const revEntry = rev => ({ updatedAt: Number(rev.updatedAt) || 0, deviceId: String(rev.deviceId || ''), sha: String(rev.sha || ''), tombstone: false });
    const revTomb = t => ({ updatedAt: Number(t.updatedAt) || 0, deviceId: String(t.deviceId || ''), sha: '', tombstone: true });

    async function bPull() {
      const scan = await scanLive();
      const keys = new Set([...Object.keys(scan.entries || {}), ...Object.keys(scan.tombstones || {})]);
      const summary = { writes: [], tombs: [], noops: [], ignores: [] };
      for (const pk of keys) {
        const parsed = F.parseKey(pk);
        if (!parsed || parsed.kind !== 'u' || parsed.ownerID !== USER) continue;
        const lk = localKeyOf(parsed.itemKey);
        const localEntry = B.items[lk] || null;
        let bestEntry = null;
        for (const rev of (((scan.entries || {})[pk] || {}).revisions || [])) {
          if (!rev || !rev.decoded || rev.decoded.ok !== true) continue;
          if (!bestEntry || F.mergeDecision(revEntry(bestEntry), revEntry(rev)) === 'remote') bestEntry = rev;
        }
        let bestTomb = null;
        for (const t of ((scan.tombstones || {})[pk] || [])) {
          if (!bestTomb || F.mergeDecision(revTomb(bestTomb), revTomb(t)) === 'remote') bestTomb = t;
        }
        let kind = null;
        if (bestEntry && bestTomb) {
          kind = F.mergeDecision(revEntry(bestEntry), revTomb(bestTomb)) === 'remote' ? 'tomb' : 'entry';
        } else if (bestEntry) kind = 'entry';
        else if (bestTomb) kind = 'tomb';
        if (!kind) continue;
        if (kind === 'tomb') {
          const res = M.applyTombstone(localEntry, bestTomb.updatedAt);
          if (res.changed && res.action === 'delete') {
            delete B.items[lk];
            B.removed[lk] = Math.max(B.removed[lk] || 0, res.removedAt, Number(localEntry.updatedAt) || 0);
            delete B.entries[pk];
            B.tombstones[pk] = {
              rev: bestTomb.updatedAt, deviceId: bestTomb.deviceId,
              noteIDs: [bestTomb.noteID], noteKeys: [bestTomb.noteKey]
            };
            summary.tombs.push({ key: pk, localKey: lk, removedAt: res.removedAt });
          } else if (!localEntry) {
            B.removed[lk] = Math.max(B.removed[lk] || 0, Number(bestTomb.updatedAt) || 0);
            delete B.entries[pk];
            B.tombstones[pk] = {
              rev: bestTomb.updatedAt, deviceId: bestTomb.deviceId,
              noteIDs: [bestTomb.noteID], noteKeys: [bestTomb.noteKey]
            };
            summary.tombs.push({ key: pk, localKey: lk, adopted: true });
          }
          continue;
        }
        const st = B.entries[pk];
        const synced = !!(st && localEntry && Number(st.rev) === Number(localEntry.updatedAt) && st.sha);
        const opts = synced
          ? { localDeviceId: st.deviceId || '', localSha: st.sha || '' }
          : (localEntry ? { localDeviceId: B.deviceId, localSha: '' } : {});
        const res = M.mergeRemoteEntry(localEntry, bestEntry.decoded, null, opts);
        if (res.action === 'write') {
          B.items[lk] = res.entry;
          B.entries[pk] = {
            rev: bestEntry.updatedAt, sha: bestEntry.sha, deviceId: bestEntry.deviceId, total: bestEntry.total,
            noteIDs: bestEntry.noteIDs.slice(), noteKeys: bestEntry.noteKeys.slice()
          };
          delete B.tombstones[pk];
          summary.writes.push({ key: pk, localKey: lk, stats: res.stats });
        } else if (res.action === 'noop') {
          B.entries[pk] = {
            rev: bestEntry.updatedAt, sha: bestEntry.sha, deviceId: bestEntry.deviceId, total: bestEntry.total,
            noteIDs: bestEntry.noteIDs.slice(), noteKeys: bestEntry.noteKeys.slice()
          };
          delete B.tombstones[pk];
          summary.noops.push(pk);
        } else {
          summary.ignores.push(pk);
        }
      }
      await persistB();
      return summary;
    }

    /** B 本地修改：加一条引用记录并设置新的 updatedAt（B.entries 状态暂不更新，等待上传）。 */
    function bModify(K, paperId, title, ts) {
      const lk = localKeyOf(K);
      const src = B.items[lk];
      if (!src) throw new Error('B has no local entry: ' + lk);
      const entry = JSON.parse(JSON.stringify(src));
      entry.records.push(synthRef(paperId, title));
      entry.updatedAt = ts;
      const c = countsOf(entry.records);
      entry.counts = c;
      entry.totals = { references: c.references, citations: c.citations };
      entry.truncated = { references: 0, citations: 0, total: 0, limit: 300 };
      B.items[lk] = entry;
      delete B.removed[lk];
    }

    async function bUpload(K) {
      const pk = pkeyOf(K);
      const lk = localKeyOf(K);
      const entry = B.items[lk];
      if (!entry) throw new Error('B cannot upload missing entry ' + lk);
      const payload = projectEntry(entry);
      const enc = F.encodeEntry({ key: pk, deviceId: B.deviceId, payload: payload }, { chunk: F.CHUNK });
      const scan = await scanLive();
      const stale = new Set();
      const oldSt = B.entries[pk];
      if (oldSt) for (const id of oldSt.noteIDs) stale.add(id);
      const g = (scan.entries || {})[pk];
      if (g) for (const rev of (g.revisions || [])) for (const id of rev.noteIDs) stale.add(id);
      for (const t of ((scan.tombstones || {})[pk] || [])) stale.add(t.noteID);
      const notes = await store.createNotes(enc.notes, colID);
      for (const n of notes) stale.delete(n.id);
      const trashed = [...stale];
      if (trashed.length) await store.trashNotes(trashed);
      B.entries[pk] = {
        rev: enc.updatedAt, sha: enc.sha, deviceId: B.deviceId, total: enc.total,
        noteIDs: notes.map(n => n.id), noteKeys: notes.map(n => n.key)
      };
      delete B.tombstones[pk];
      await persistB();
      return { key: pk, rev: enc.updatedAt, sha: enc.sha, noteKeys: notes.map(n => n.key), trashed: trashed, parts: enc.total };
    }

    async function bDelete(K, ts) {
      const pk = pkeyOf(K);
      const lk = localKeyOf(K);
      const scan = await scanLive();
      const stale = new Set();
      const oldSt = B.entries[pk];
      if (oldSt) for (const id of oldSt.noteIDs) stale.add(id);
      const g = (scan.entries || {})[pk];
      if (g) for (const rev of (g.revisions || [])) for (const id of rev.noteIDs) stale.add(id);
      for (const t of ((scan.tombstones || {})[pk] || [])) stale.add(t.noteID);
      const html = F.encodeTombstone(pk, ts, B.deviceId);
      const note = await store.createNote(html, colID);
      stale.delete(note.id);
      delete B.items[lk];
      B.removed[lk] = ts;
      delete B.entries[pk];
      B.tombstones[pk] = { rev: ts, deviceId: B.deviceId, noteIDs: [note.id], noteKeys: [note.key] };
      const trashed = [...stale];
      if (trashed.length) await store.trashNotes(trashed);
      await persistB();
      return { key: pk, rev: ts, noteKey: note.key, trashed: trashed };
    }

    /* ---------- Round 1：A 首次启用并全量上传 3 条 ---------- */
    await sync.enable();
    await sync.syncNow();
    let stA = sync.getStatus();
    colID = stA.collectionID;
    expect(stA.enabled === true, 'A enabled');
    expect(!!colID, 'sync collection exists', { collectionID: colID, collectionKey: stA.collectionKey });
    expect(stA.syncedEntries === 3 && stA.localEntries === 3, 'A first full upload 3 entries', stA);
    expect(stA.pendingUpload === 0 && stA.state === 'idle', 'A idle after first upload', stA);
    for (const K of FIX) {
      const live = await liveFor(pkeyOf(K));
      expect(live.entries.length === 1 && live.entries[0].decoded.ok === true, 'A uploaded one valid revision for ' + K);
      expect(noLocalInPayload(live.entries[0].decoded.payload), 'A payload clean (no local*) for ' + K);
    }
    R.rounds.r1_firstUpload = {
      status: stA,
      notes: (await liveFor(pkeyOf(K1))).totalNotes
    };
    await save();

    /* ---------- Round 2：B 首次拉取（新设备） ---------- */
    const initPull = await bPull();
    expect(initPull.writes.length === 3, 'B pulled 3 entries on join', initPull);
    for (const K of FIX) {
      expect(!!B.items[localKeyOf(K)] && !!B.entries[pkeyOf(K)], 'B materialized ' + K);
    }
    expect(initPull.writes.every(w => w.stats && w.stats.recordsTotal === 3 && w.stats.recordsAdded === 3), 'B new records all added', initPull.writes);
    // B 本地给 K2、K3 的 P1 记录打上本地匹配状态
    Object.assign(B.items[localKeyOf(K2)].records.find(r => r.paperId === P1), {
      localLevel: 'matched', localItemID: 9101, localLibraryID: libID, localConflicts: 0, localReason: 'stage4-B'
    });
    Object.assign(B.items[localKeyOf(K3)].records.find(r => r.paperId === P1), {
      localLevel: 'matched', localItemID: 9102, localLibraryID: libID, localConflicts: 0, localReason: 'stage4-B'
    });
    await persistB();
    R.rounds.r2_BJoin = { pull: initPull, notesTotal: (await liveFor(pkeyOf(K1))).totalNotes };
    await save();

    /* ---------- Round 3：A 修改 K2 → 自动上传 → B 拉取合并 ---------- */
    const eK2 = rel.get(item(K2));
    const pK2 = payloadFromEntry(eK2);
    pK2.references.push(synthRef('W4100000011', 'Stage4 A add'));
    const savedK2 = await rel.saveForItem(item(K2), pK2);
    const TA3 = savedK2.updatedAt;
    await waitFor(() => {
      const e = store.state.entries[pkeyOf(K2)];
      const st = sync.getStatus();
      return e && Number(e.rev) === Number(TA3) && st.state === 'idle' && !st.pendingUpload;
    }, 'A auto upload K2', 20000);
    const liveK2AfterA = await liveFor(pkeyOf(K2));
    expect(liveK2AfterA.entries.length === 1 && liveK2AfterA.entries[0].updatedAt === TA3, 'A K2 new revision live, old revision trashed', liveK2AfterA.entries.map(r => ({ rev: r.updatedAt, deviceId: r.deviceId })));
    const pullK2 = await bPull();
    const bK2After = B.items[localKeyOf(K2)];
    expect(bK2After && bK2After.updatedAt === TA3, 'B merged A update K2', { bRev: bK2After && bK2After.updatedAt, TA3 });
    const bK2P1 = bK2After.records.find(r => r.paperId === P1);
    expect(bK2P1.localLevel === 'matched' && bK2P1.localItemID === 9101 && bK2P1.localReason === 'stage4-B', 'B preserved its local match fields on K2', bK2P1);
    const bK2New = bK2After.records.find(r => r.paperId === 'W4100000011');
    expect(!!bK2New && bK2New.localLevel === 'missing' && bK2New.title === 'Stage4 A add', 'B new record from A is missing', bK2New);
    const liveK2Payload = liveK2AfterA.entries[0].decoded.payload;
    expect(noLocalInPayload(liveK2Payload) && liveK2Payload.records.some(r => r.paperId === 'W4100000011'), 'A K2 uploaded payload clean and contains new record');
    R.rounds.r3_AModifyB_Joyn = {
      A_updatedAt: TA3, bPull: pullK2,
      liveNotes: liveK2AfterA.entries.map(r => ({ updatedAt: r.updatedAt, deviceId: r.deviceId, noteKeys: r.noteKeys })),
      bKeptLocal: { paperId: P1, level: bK2P1.localLevel, itemID: bK2P1.localItemID, reason: bK2P1.localReason }
    };
    await save();

    /* ---------- Round 4：B 修改 K3 并上传 → A 通过 Notifier 自动拉取合并 ---------- */
    const TB4 = nextTick();
    bModify(K3, 'W4100000021', 'Stage4 B add', TB4);
    const upB4 = await bUpload(K3);
    expect(upB4.rev === TB4, 'B uploaded K3 revision', upB4);
    const tPull0 = Date.now();
    await waitFor(() => {
      const e = rel.data.items[localKeyOf(K3)];
      const st = sync.getStatus();
      return e && Number(e.updatedAt) === TB4 && st.state === 'idle' && !st.pendingUpload;
    }, 'A auto pull K3 via Notifier', 12000);
    const pullMs4 = Date.now() - tPull0;
    const aK3 = rel.get(item(K3));
    expect(aK3.records.some(r => r.paperId === 'W4100000021' && r.localLevel === 'missing'), 'A merged B new record on K3 (missing)', aK3.records);
    const aK3P1 = aK3.records.find(r => r.paperId === P1);
    expect(aK3P1.localLevel === 'matched' && aK3P1.localItemID === 5003, 'A preserved its local match on K3', aK3P1);
    const stEntryK3 = store.state.entries[pkeyOf(K3)];
    expect(stEntryK3.deviceId === B.deviceId && Number(stEntryK3.rev) === TB4, 'A adopted B revision state K3', stEntryK3);
    const liveK3After = await liveFor(pkeyOf(K3));
    expect(liveK3After.entries.length === 1 && liveK3After.entries[0].deviceId === B.deviceId, 'K3 only B revision live after auto pull', liveK3After.entries.map(r => ({ rev: r.updatedAt, deviceId: r.deviceId })));
    expect(liveK3After.entries[0].decoded.payload.records.every(r => r.localLevel === undefined || r.paperId !== P1 || r.localLevel !== 'matched'), 'B upload payload has no A local*');
    R.rounds.r4_BModifyA_AutoPull = {
      TB: TB4, upload: upB4, autoPullMs: pullMs4, status: sync.getStatus(),
      liveNotes: liveK3After.entries.map(r => ({ updatedAt: r.updatedAt, deviceId: r.deviceId, noteKeys: r.noteKeys }))
    };
    await save();

    /* ---------- Round 5：两端并发修改 K1，updatedAt 新者（B）胜并收敛 ---------- */
    const TA5 = nextTick();
    // A 直接写 relations（不触发防抖），稍后显式 syncNow
    {
      const lk = localKeyOf(K1);
      const e = JSON.parse(JSON.stringify(rel.data.items[lk]));
      e.records.push(synthRef('W4100000031', 'Stage4 A concurrent'));
      e.updatedAt = TA5;
      const c = countsOf(e.records);
      e.counts = c;
      e.totals = { references: c.references, citations: c.citations };
      e.truncated = { references: 0, citations: 0, total: 0, limit: 300 };
      rel.data.items[lk] = e;
      expect(await rel.save(), 'A local concurrent edit saved');
    }
    const TB5 = TA5 + 5000;
    clock = TB5;
    bModify(K1, 'W4100000032', 'Stage4 B concurrent', TB5);
    // A 先上传自己的 TA5 修订
    const resA5 = await sync.syncNow();
    const stK1A = store.state.entries[pkeyOf(K1)];
    expect(Number(stK1A.rev) === TA5 && stK1A.deviceId === store.state.deviceId, 'A uploaded its concurrent revision', { stK1A, resA5 });
    // B 拉取：本地较新（TB5 > TA5）→ 忽略 A，再上传自己的 TB5 修订并退掉 A 的修订
    const pullA5 = await bPull();
    expect(pullA5.ignores.indexOf(pkeyOf(K1)) !== -1, 'B ignored older A revision', pullA5);
    const upB5 = await bUpload(K1);
    expect(upB5.rev === TB5, 'B uploaded newer K1 revision', upB5);
    // A 通过 Notifier 自动拉取 B 的更新并合并
    await waitFor(() => {
      const e = rel.data.items[localKeyOf(K1)];
      const st = sync.getStatus();
      return e && Number(e.updatedAt) === TB5 && st.state === 'idle' && !st.pendingUpload;
    }, 'A auto pull newer K1', 12000);
    const aK1 = rel.get(item(K1));
    expect(aK1.records.some(r => r.paperId === 'W4100000032') && !aK1.records.some(r => r.paperId === 'W4100000031'), 'A kept winner B content and dropped its own losing record', aK1.records.map(r => r.paperId));
    const aK1P1 = aK1.records.find(r => r.paperId === P1);
    expect(aK1P1.localLevel === 'matched' && aK1P1.localItemID === 5001, 'A local match preserved on K1 after merge', aK1P1);
    const liveK1After = await liveFor(pkeyOf(K1));
    expect(liveK1After.entries.length === 1 && liveK1After.entries[0].updatedAt === TB5 && liveK1After.entries[0].deviceId === B.deviceId, 'K1 converged to single B revision', liveK1After.entries.map(r => ({ rev: r.updatedAt, deviceId: r.deviceId })));
    const pullB5 = await bPull();
    const projAK1 = JSON.stringify(projectEntry(aK1));
    const projBK1 = JSON.stringify(projectEntry(B.items[localKeyOf(K1)]));
    expect(projAK1 === projBK1, 'A/B projected payload equal for K1');
    R.rounds.r5_concurrentK1 = {
      TA: TA5, TB: TB5, A_upload: resA5, B_pull: pullA5, B_upload: upB5, B_pull_after: pullB5,
      liveNotes: liveK1After.entries.map(r => ({ updatedAt: r.updatedAt, deviceId: r.deviceId, noteKeys: r.noteKeys })),
      projectedEqual: projAK1 === projBK1
    };
    await save();

    /* ---------- Round 6：双向删除墓碑 ---------- */
    // A 删除 K2（真实 removeForItem → 防抖写墓碑）
    const removedK2 = await rel.removeForItem(item(K2));
    expect(removedK2 === true, 'A removeForItem K2 returned true');
    const remTsK2 = Number(rel.data.removed[localKeyOf(K2)]);
    expect(remTsK2 > 0, 'A wrote removed timestamp for K2', { remTsK2 });
    await waitFor(() => {
      const t = store.state.tombstones[pkeyOf(K2)];
      const st = sync.getStatus();
      return t && Number(t.rev) === remTsK2 && st.state === 'idle' && !st.pendingDelete;
    }, 'A tombstone K2 uploaded', 20000);
    const pullTombK2 = await bPull();
    expect(!B.items[localKeyOf(K2)], 'B deleted K2 after tombstone pull');
    expect(B.removed[localKeyOf(K2)] === remTsK2, 'B recorded removed timestamp for K2', { bRemoved: B.removed[localKeyOf(K2)], remTsK2 });
    const liveK2Tomb = await liveFor(pkeyOf(K2));
    expect(liveK2Tomb.entries.length === 0 && liveK2Tomb.tombs.length === 1 && liveK2Tomb.tombs[0].updatedAt === remTsK2, 'K2 only tombstone live', liveK2Tomb.tombs);
    // B 删除 K3 → 写墓碑 → A 自动拉取并删本地
    const delTsK3 = nextTick();
    const delB6 = await bDelete(K3, delTsK3);
    expect(delB6.rev === delTsK3, 'B wrote tombstone for K3', delB6);
    await waitFor(() => {
      const e = rel.data.items[localKeyOf(K3)];
      const rem = Number((rel.data.removed || {})[localKeyOf(K3)]) || 0;
      const st = sync.getStatus();
      return !e && rem >= delTsK3 && st.state === 'idle' && !st.pendingUpload;
    }, 'A auto pull tombstone K3', 12000);
    expect(rel.get(item(K3)) === null, 'A deleted K3 locally after B tombstone');
    expect(Number(rel.data.removed[localKeyOf(K3)]) === delTsK3, 'A removed K3 timestamp matches B tombstone', rel.data.removed);
    const liveK3Tomb = await liveFor(pkeyOf(K3));
    expect(liveK3Tomb.entries.length === 0 && liveK3Tomb.tombs.length === 1 && liveK3Tomb.tombs[0].deviceId === B.deviceId, 'K3 only B tombstone live', liveK3Tomb.tombs);
    const pullB6 = await bPull();
    R.rounds.r6_tombstones = {
      A_removed_K2: remTsK2, B_pull_K2: pullTombK2, B_removed_K2: B.removed[localKeyOf(K2)],
      B_deleted_K3: delB6, B_pull_after: pullB6,
      A_removed_K3: rel.data.removed[localKeyOf(K3)],
      liveK2: { entries: liveK2Tomb.entries.length, tombs: liveK2Tomb.tombs.length },
      liveK3: { entries: liveK3Tomb.entries.length, tombs: liveK3Tomb.tombs.length }
    };
    await save();

    /* ---------- Round 7：A 离线期间双方各自改动，恢复后收敛 ---------- */
    sync.disable();
    expect(sync.getStatus().enabled === false, 'A sync disabled (offline)');
    const TA7 = nextTick();
    {
      const lk = localKeyOf(K1);
      const e = JSON.parse(JSON.stringify(rel.data.items[lk]));
      e.records.push(synthRef('W4100000041', 'Stage4 A offline'));
      e.updatedAt = TA7;
      const c = countsOf(e.records);
      e.counts = c;
      e.totals = { references: c.references, citations: c.citations };
      e.truncated = { references: 0, citations: 0, total: 0, limit: 300 };
      rel.data.items[lk] = e;
      expect(await rel.save(), 'A offline local edit saved');
    }
    const TB7 = TA7 + 5000;
    clock = TB7;
    bModify(K1, 'W4100000042', 'Stage4 B offline', TB7);
    const upB7 = await bUpload(K1);
    expect(upB7.rev === TB7, 'B uploaded offline revision K1', upB7);
    await sleep(2200);
    const aOffline = rel.data.items[localKeyOf(K1)];
    expect(aOffline && Number(aOffline.updatedAt) === TA7
      && aOffline.records.some(r => r.paperId === 'W4100000041')
      && !aOffline.records.some(r => r.paperId === 'W4100000042'),
    'A stayed offline (did not merge B while disabled)', { updatedAt: aOffline && aOffline.updatedAt, TA7 });
    // 恢复在线
    await sync.enable();
    await sync.syncNow();
    const aK1Back = rel.get(item(K1));
    expect(aK1Back && Number(aK1Back.updatedAt) === TB7, 'A merged B offline update after re-enable', { updatedAt: aK1Back && aK1Back.updatedAt, TB7 });
    expect(aK1Back.records.some(r => r.paperId === 'W4100000042') && !aK1Back.records.some(r => r.paperId === 'W4100000041'), 'A converged to B offline content', aK1Back.records.map(r => r.paperId));
    const aK1BackP1 = aK1Back.records.find(r => r.paperId === P1);
    expect(aK1BackP1.localLevel === 'matched' && aK1BackP1.localItemID === 5001, 'A local match preserved after offline merge', aK1BackP1);
    const pullB7 = await bPull();
    const liveK1Final = await liveFor(pkeyOf(K1));
    expect(liveK1Final.entries.length === 1 && liveK1Final.entries[0].updatedAt === TB7 && liveK1Final.entries[0].deviceId === B.deviceId, 'K1 final live revision is B offline revision', liveK1Final.entries.map(r => ({ rev: r.updatedAt, deviceId: r.deviceId })));
    const stFinal = sync.getStatus();
    expect(stFinal.enabled && stFinal.state === 'idle' && !stFinal.pendingUpload && !stFinal.pendingDelete, 'A enabled and idle with no pending after recovery', stFinal);
    expect(JSON.stringify(projectEntry(aK1Back)) === JSON.stringify(projectEntry(B.items[localKeyOf(K1)])), 'A/B projected payload equal after offline recovery');
    expect(stFinal.localEntries === 1 && stFinal.syncedEntries === 1 && stFinal.tombstoneEntries === 2, 'A final counts: 1 entry + 2 tombstones', stFinal);
    R.rounds.r7_offlineRecovery = {
      TA: TA7, TB: TB7, B_upload: upB7, B_pull_after: pullB7,
      liveNotes: liveK1Final.entries.map(r => ({ updatedAt: r.updatedAt, deviceId: r.deviceId, noteKeys: r.noteKeys })),
      finalStatus: stFinal,
      A_entryUpdatedAt: aK1Back.updatedAt,
      B_entryUpdatedAt: B.items[localKeyOf(K1)].updatedAt
    };

    // 最终落盘状态摘要
    const allNotes = await scanLive();
    R.final = {
      collectionID: colID,
      collectionKey: store.state.collectionKey,
      totalLiveSyncNotes: allNotes.totalNotes,
      unknownNotes: allNotes.unknown,
      corruptNotes: allNotes.corrupt.length,
      A_entries: Object.keys(store.state.entries || {}),
      A_tombstones: Object.keys(store.state.tombstones || {}),
      B_entries: Object.keys(B.entries),
      B_tombstones: Object.keys(B.tombstones),
      status: stFinal
    };
    R.ok = true;
  }
  catch (e) {
    R.error = String((e && e.message) || e) + '\n' + String((e && e.stack) || '');
  }
  await save();
})();
