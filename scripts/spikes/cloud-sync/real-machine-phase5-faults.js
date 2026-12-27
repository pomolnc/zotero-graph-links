// 阶段 5 真机故障注入探针（Zotero 10，3 条 fixture）
// 覆盖：①用户手工篡改同步笔记（校验失败忽略并提示、不覆盖本地、不删笔记）
//      ②未知 kind / 未知载荷版本 / 普通笔记（计数、原样保留、不阻断同步）
//      ③专用分类被移入回收站（重建新分类、全量补写、旧笔记回收）
//      ④写笔记临时失败两次（防抖自动上传 → 5s、10s 退避自动重试 → 恢复空闲、只补剩余）
(async () => {
  const R = { at: new Date().toISOString(), ok: false, error: null, checks: [], rounds: {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const save = async () => {
    const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
    f.append('zg-phase5-faults.json');
    await Zotero.File.putContentsAsync(f, JSON.stringify(R, null, 2));
  };
  const expect = (cond, msg, detail) => {
    if (!cond) {
      throw new Error('CHECK FAILED: ' + msg + (detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''));
    }
    R.checks.push(msg);
  };
  const waitFor = async (fn, label, timeoutMs) => {
    const t0 = Date.now();
    for (;;) {
      let v = false;
      try { v = fn(); } catch (e) { v = false; }
      if (v) return v;
      if (Date.now() - t0 > (timeoutMs || 20000)) throw new Error('timeout: ' + label);
      await sleep(150);
    }
  };
  try {
    const G = Zotero.__zoteroGraph;
    const rel = G.modules.relations;
    const sync = G.modules.sync;
    const store = G.modules.syncStore;
    const F = G.modules.syncFormat;
    const libID = Zotero.Libraries.userLibraryID;
    const USER = Number(Zotero.Users.getCurrentUserID());
    R.context = {
      libID, userID: USER, zotero: Zotero.version, startedAt: new Date().toISOString(),
      syncModule: { retryBaseMs: sync.RETRY_BASE_MS, retryMaxMs: sync.RETRY_MAX_MS, retryMaxAttempts: sync.RETRY_MAX_ATTEMPTS }
    };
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
      paperId: paperId, title: title, year: 2024, authors: ['Stage5 Bot'], venue: 'Stage5 Verify',
      doi: '10.5/' + paperId, citationCount: 1, url: 'https://openalex.org/' + paperId
    });
    const synthCit = (paperId, title) => ({
      type: 'citation', relation: 'citedBy', direction: 'in', label: '引用本文',
      paperId: paperId, title: title, year: 2024, authors: ['Stage5 Bot'], venue: 'Stage5 Verify',
      doi: '10.5/' + paperId, citationCount: 1, url: 'https://openalex.org/' + paperId
    });

    // relations 里必须只剩 3 条 fixture，避免误把真实 667 条全量写进文库
    const dataKeys = Object.keys(rel.data.items || {});
    const fixtureKeys = FIX.map(localKeyOf);
    expect(dataKeys.length === 3 && fixtureKeys.every(k => dataKeys.includes(k)),
      'relations holds only the 3-entry fixture', dataKeys);

    // 固定合成载荷 + 本地匹配字段（后续验证重试/重建后 local* 不丢）
    for (let i = 0; i < FIX.length; i++) {
      const K = FIX[i];
      await rel.saveForItem(item(K), {
        provider: 'openalex',
        seed: { paperId: 'Wseed' + K, title: 'Stage 5 fixture ' + K, year: 2024, doi: '10.5/seed-' + K },
        references: [synthRef(P1, 'Stage5 Ref One'), synthRef(P2, 'Stage5 Ref Two')],
        citations: [synthCit(P3, 'Stage5 Cit One')]
      });
      const e = rel.get(item(K));
      Object.assign(e.records[0], {
        localLevel: 'matched', localItemID: 6000 + i + 1, localLibraryID: libID,
        localConflicts: 0, localReason: 'stage5-A'
      });
      expect(await rel.save(), 'fixture saved ' + K);
    }
    R.fixture = FIX.map(K => {
      const e = rel.get(item(K));
      return { key: K, updatedAt: e.updatedAt, records: e.records.length, local0: e.records[0].localItemID };
    });

    await sync.init({ autoStart: false });
    await sync.enable();
    await sync.syncNow();
    let st = sync.getStatus();
    expect(st.enabled && st.state === 'idle' && st.syncedEntries === 3 && st.localEntries === 3 && st.pendingUpload === 0,
      'initial upload: 3 entries synced and idle', st);
    const colID0 = st.collectionID;
    const scan0 = await store.scanCollection(colID0);
    expect(scan0.totalNotes === 3 && scan0.unknown === 0 && scan0.corrupt.length === 0,
      'initial: 3 valid sync notes in dedicated collection', { total: scan0.totalNotes, unknown: scan0.unknown, corrupt: scan0.corrupt.length });
    R.rounds.r1_initial = { status: st, totalNotes: scan0.totalNotes };
    await save();

    /* ===== 故障 1：用户手工篡改同步笔记正文 ===== */
    const k1NoteID = store.state.entries[pkeyOf(K1)].noteIDs[0];
    const tamperNote = Zotero.Items.get(k1NoteID);
    const origHtml = tamperNote.getNote();
    const preTag = '<pre data-zgl-part="1">';
    const bodyStart = origHtml.indexOf(preTag) + preTag.length;
    const repl = origHtml[bodyStart] === 'A' ? 'B' : 'A';
    const tamperedHtml = origHtml.slice(0, bodyStart) + repl.repeat(8) + origHtml.slice(bodyStart + 8);
    expect(tamperedHtml !== origHtml && bodyStart > preTag.length - 1, 'tampered html differs from original');
    const k1LocalBefore = JSON.parse(JSON.stringify(rel.get(item(K1))));
    tamperNote.setNote(tamperedHtml);
    try { await tamperNote.saveTx({ skipAutoSync: true }); }
    catch (e) { await tamperNote.saveTx(); }
    await sleep(200);
    const res1 = await sync.syncNow();
    st = sync.getStatus();
    expect(res1.ok === true, 'round with corrupt note still completes ok', res1);
    expect(st.corruptCount >= 1, 'corrupt note counted', st.corruptCount);
    expect(/校验失败/.test(st.warning || ''), 'warning mentions verification failure', st.warning);
    expect(st.syncedEntries === 3 && st.pendingUpload === 0 && st.state === 'idle',
      'corrupt note does not block or trigger re-upload', st);
    expect(JSON.stringify(rel.get(item(K1))) === JSON.stringify(k1LocalBefore), 'local entry untouched by corrupt note');
    expect(Zotero.Items.get(k1NoteID).deleted === false, 'corrupt note not deleted');
    expect(Zotero.Items.get(k1NoteID).getNote() === tamperedHtml, 'corrupt note text left as user wrote');
    const scan1 = await store.scanCollection(colID0);
    expect(scan1.corrupt.length >= 1, 'scan reports corrupt revision');
    R.rounds.r2_corruptNote = {
      status: st, corruptCount: st.corruptCount, warning: st.warning,
      corruptKeys: scan1.corrupt.map(c => c.key), tamperedNoteID: k1NoteID, localUpdatedAt: k1LocalBefore.updatedAt
    };
    await save();

    /* ===== 故障 2：未知 kind / 未知载荷版本 / 普通笔记 ===== */
    const mkNote = async html => {
      const n = new Zotero.Item('note');
      n.libraryID = libID;
      n.setNote(html);
      n.setCollections([colID0]);
      try { await n.saveTx({ skipAutoSync: true }); }
      catch (e) { await n.saveTx(); }
      return n;
    };
    const weirdHtml = '<div data-zgl-sync="1" data-zgl-kind="future-kind" data-zgl-key="' + pkeyOf(K2)
      + '" data-zgl-rev="999" data-zgl-device="dev-future" data-zgl-sha="' + 'a'.repeat(64)
      + '" data-zgl-part="1/1">future-kind</div>\n<pre data-zgl-part="1">AAAA</pre>';
    const weirdNote = await mkNote(weirdHtml);
    const futureJson = '{"v":99,"updatedAt":1999999999999}';
    const futureSha = F.sha256Hex(futureJson);
    const futureB64 = F.b64Encode(F.utf8ToBytes(futureJson));
    const futureHtml = F.buildEntryHtml(pkeyOf(K2), 1999999999999, futureSha, 'dev-future', 1, 1, futureB64);
    const futureNote = await mkNote(futureHtml);
    const plainHtml = '<p>stage5 ordinary note (cleanup me)</p>';
    const plainNote = await mkNote(plainHtml);
    await sleep(200);
    const res2 = await sync.syncNow();
    st = sync.getStatus();
    expect(res2.ok === true, 'round with unknown notes completes ok', res2);
    expect(st.unknownNotes === 2, 'unknownNotes counts unknown kind + plain note', st.unknownNotes);
    expect(st.corruptCount >= 2, 'unknown payload version counted as corrupt too', st.corruptCount);
    expect(st.syncedEntries === 3 && st.pendingUpload === 0 && st.state === 'idle',
      'unknown notes do not block or re-upload local entries', st);
    for (const [label, n, html] of [['unknownKind', weirdNote, weirdHtml], ['futureVersion', futureNote, futureHtml], ['plain', plainNote, plainHtml]]) {
      expect(Zotero.Items.get(n.id).deleted === false, label + ' note alive');
      expect(Zotero.Items.get(n.id).getNote() === html, label + ' note text untouched');
    }
    // 普通笔记不是同步格式（清理脚本按 data-zgl-sync 识别不到），验证完立刻退回收站
    await Zotero.Items.trashTx([plainNote.id]);
    R.rounds.r3_unknownNotes = {
      status: st, unknownNotes: st.unknownNotes, corruptCount: st.corruptCount,
      ids: { unknownKind: weirdNote.id, futureVersion: futureNote.id, plain: plainNote.id }
    };
    await save();
    await sleep(1200); // 让自写笔记的 Notifier 拉取窗口先跑完

    /* ===== 故障 3：专用分类被移入回收站 ===== */
    const oldColID = st.collectionID;
    const oldCol = Zotero.Collections.get(oldColID);
    const colGone = () => {
      const c = Zotero.Collections.get(oldColID);
      return !c || c.deleted === true;
    };
    let trashVia = '';
    if (typeof Zotero.Collections.trashTx === 'function') {
      try { await Zotero.Collections.trashTx([oldColID]); trashVia = 'Collections.trashTx'; }
      catch (e) { R.collectionTrashError = String((e && e.message) || e); }
    }
    if (!colGone() && oldCol) {
      try { oldCol.deleted = true; await oldCol.saveTx(); trashVia += '+saveTx'; }
      catch (e) { R.collectionTrashError2 = String((e && e.message) || e); }
    }
    if (!colGone() && oldCol && Zotero.DB && Zotero.DB.executeTransaction) {
      try {
        await Zotero.DB.executeTransaction(async () => {
          oldCol.deleted = true;
          await oldCol.save();
        });
        trashVia += '+txSave';
      }
      catch (e) { R.collectionTrashError3 = String((e && e.message) || e); }
    }
    expect(colGone(), 'old sync collection moved to trash', { trashVia, oldColID });
    const oldNoteIDs = [];
    for (const rec of Object.values(store.state.entries)) {
      for (const id of (rec.noteIDs || [])) oldNoteIDs.push(id);
    }
    const res3 = await sync.syncNow();
    st = sync.getStatus();
    expect(res3.ok === true && res3.uploaded === 3, 'collection rebuild re-uploads all 3 entries', res3);
    expect(st.collectionID !== oldColID && st.collectionID > 0, 'new sync collection created', { old: oldColID, now: st.collectionID });
    expect(st.state === 'idle' && st.syncedEntries === 3 && st.pendingUpload === 0, 'status idle after collection rebuild', st);
    const newCol = Zotero.Collections.get(st.collectionID);
    expect(!!newCol && !newCol.deleted && newCol.name === store.COLLECTION_NAME, 'new collection alive with dedicated name', newCol ? newCol.name : null);
    const newScan = await store.scanCollection(st.collectionID);
    expect(newScan.totalNotes === 3 && Object.keys(newScan.entries || {}).length === 3,
      'new collection holds 3 valid notes', { total: newScan.totalNotes, keys: Object.keys(newScan.entries || {}).length });
    const newNoteIDs = [];
    for (const rec of Object.values(store.state.entries)) {
      for (const id of (rec.noteIDs || [])) newNoteIDs.push(id);
    }
    expect(newNoteIDs.every(id => oldNoteIDs.indexOf(id) === -1), 'new notes have fresh ids');
    expect(oldNoteIDs.every(id => { const it = Zotero.Items.get(id); return !it || it.deleted === true; }),
      'old notes moved to trash after rebuild',
      oldNoteIDs.map(id => { const it = Zotero.Items.get(id); return it ? { id, deleted: !!it.deleted } : { id, gone: true }; }));
    R.rounds.r4_collectionRebuilt = {
      trashVia, oldColID, newColID: st.collectionID, newColKey: newCol ? newCol.key : null,
      uploaded: res3.uploaded, oldNoteIDs, oldNotesTrashed: oldNoteIDs.map(id => { const it = Zotero.Items.get(id); return it ? !!it.deleted : 'gone'; }),
      newNoteIDs, newScanTotal: newScan.totalNotes, status: st
    };
    await save();
    await sleep(2000); // 等重建后新笔记的 Notifier 拉取窗口跑完，避免干扰故障 4 的退避计时

    /* ===== 故障 4：临时写入失败 → 5s / 10s 指数退避自动重试 → 恢复 ===== */
    const createCalls = [];
    const origCreateNotes = store.createNotes;
    let failuresLeft = 2;
    store.createNotes = async function (...args) {
      createCalls.push({ t: Date.now(), fail: failuresLeft > 0 });
      if (failuresLeft > 0) {
        failuresLeft--;
        throw new Error('simulated transient write failure (stage5)');
      }
      return origCreateNotes.apply(store, args);
    };
    const k2Entry = rel.get(item(K2));
    const k2Records = JSON.parse(JSON.stringify(k2Entry.records || []));
    k2Records.push(synthRef('W4100000099', 'Stage5 Retry Ref'));
    const retryPayload = {
      provider: k2Entry.provider || 'openalex',
      seed: k2Entry.seed || null,
      references: k2Records.filter(r => r.type === 'reference'),
      citations: k2Records.filter(r => r.type === 'citation')
    };
    await rel.saveForItem(item(K2), retryPayload);
    const k2TargetRev = rel.get(item(K2)).updatedAt;
    const tTrigger = Date.now();

    const sawError = await waitFor(() => {
      const s = sync.getStatus();
      return s.state === 'error' && s.retryAttempt >= 1 && /simulated transient/.test(s.error || '');
    }, 'transient failure enters error with retry scheduled', 10000);
    const stErr1 = sync.getStatus();
    expect(sawError && stErr1.retryAttempt === 1, 'first failure schedules retry #1', stErr1);
    expect(stErr1.nextRetryAt - Date.now() > 2000, 'retry #1 delay ~5s in future', stErr1.nextRetryAt - Date.now());
    expect(stErr1.pendingUpload === 1, 'pendingUpload keeps remaining entry', stErr1.pendingUpload);

    const sawAttempt2 = await waitFor(() => sync.getStatus().retryAttempt >= 2, 'retry #2 scheduled', 15000);
    const stErr2 = sync.getStatus();
    expect(sawAttempt2 && stErr2.retryAttempt === 2 && stErr2.state === 'error', 'second failure schedules retry #2 with backoff', stErr2);

    const recovered = await waitFor(() => {
      const s = sync.getStatus();
      const rec = store.state.entries[pkeyOf(K2)];
      return s.state === 'idle' && s.error === null && s.retryAttempt === 0 && s.nextRetryAt === 0
        && rec && Number(rec.rev) === Number(k2TargetRev);
    }, 'recovered to idle after retries', 30000);
    const stDone = sync.getStatus();
    store.createNotes = origCreateNotes;
    expect(recovered, 'automatic retry recovered to idle and wrote new revision');
    expect(createCalls.length === 3, 'createNotes called 3 times (2 failures + 1 success)', createCalls.length);
    expect(createCalls[0].fail && createCalls[1].fail && !createCalls[2].fail, 'failure pattern F,F,OK',
      createCalls.map(c => c.fail));
    const gap1 = createCalls[1].t - createCalls[0].t;
    const gap2 = createCalls[2].t - createCalls[1].t;
    expect(gap1 >= 4000 && gap1 <= 8500, 'retry #1 waited ~5s', gap1);
    expect(gap2 >= 8000 && gap2 <= 17000, 'retry #2 waited ~10s (exponential backoff)', gap2);
    expect(stDone.syncedEntries === 3 && stDone.localEntries === 3 && stDone.pendingUpload === 0 && stDone.error === null,
      'status clean after retry recovery', stDone);
    const scan5 = await store.scanCollection(stDone.collectionID);
    const k2Good = ((scan5.entries[pkeyOf(K2)] || {}).revisions || []).filter(r => r.decoded && r.decoded.ok);
    expect(k2Good.length === 1 && Number(k2Good[0].updatedAt) === Number(k2TargetRev),
      'exactly one valid K2 revision at new rev', k2Good.map(r => r.updatedAt));
    const k2After = rel.get(item(K2));
    expect(!!k2After && k2After.records.some(r => r.paperId === 'W4100000099'), 'K2 contains new record');
    expect(k2After.records[0].localLevel === 'matched' && k2After.records[0].localItemID === 6002,
      'local match fields preserved on K2 after retry upload', k2After.records[0]);
    R.rounds.r5_retryBackoff = {
      triggerAt: tTrigger, createCalls, gap1Ms: gap1, gap2Ms: gap2,
      errorStatus1: stErr1, errorStatus2: stErr2, finalStatus: stDone, k2TargetRev
    };
    await save();

    /* ===== 最终核对 ===== */
    const scanFinal = await store.scanCollection(stDone.collectionID);
    expect(stDone.state === 'idle' && stDone.syncedEntries === 3 && stDone.localEntries === 3
      && stDone.pendingUpload === 0 && stDone.error === null, 'final status clean', stDone);
    expect(Object.keys(store.state.entries).length === 3 && scanFinal.totalNotes === 3,
      'final: 3 entries / 3 live notes in new collection', { entries: Object.keys(store.state.entries).length, notes: scanFinal.totalNotes });
    R.final = {
      collectionID: stDone.collectionID,
      collectionKey: newCol ? newCol.key : null,
      totalNotes: scanFinal.totalNotes,
      unknown: scanFinal.unknown,
      corrupt: scanFinal.corrupt.length,
      entries: Object.keys(store.state.entries),
      status: stDone
    };
    R.ok = true;
  }
  catch (e) {
    R.error = String((e && e.message) || e) + '\n' + String((e && e.stack) || '');
  }
  await save();
})();
