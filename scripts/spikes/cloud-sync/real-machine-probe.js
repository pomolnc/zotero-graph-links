// 云端同步可行性验证 · 主探针（会临时写入 1 个测试分类 + 3 条笔记，结束时清理）
// 结果写到 <ProfD>/zg-sync-spike.json；过程状态写到 <ProfD>/zg-sync-spike-state.json
(async () => {
  const T0 = Date.now();
  const R = { at: new Date().toISOString(), ok: false, error: null, env: {}, steps: {}, events: [], cleanup: null };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const profFile = (name) => {
    const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
    f.append(name);
    return f;
  };
  const saveR = async () => {
    try { await Zotero.File.putContentsAsync(profFile('zg-sync-spike.json'), JSON.stringify(R, null, 2)); }
    catch (e) {}
  };
  const libID = Zotero.Libraries.userLibraryID;
  const COL_NAME = 'ZGL-SPIKE-同步可行性验证（临时）';
  const DEVICE = 'spike-device';
  const CHUNK = 100000;
  const state = { colID: null, noteIDs: [], keys: [], startedAt: new Date().toISOString() };
  const saveState = async () => {
    try { await Zotero.File.putContentsAsync(profFile('zg-sync-spike-state.json'), JSON.stringify(state, null, 2)); }
    catch (e) {}
  };

  let col = null;
  let obsID = null;
  const evLog = [];
  const mark = (name, data) => { R.steps[name] = Object.assign(R.steps[name] || {}, data); };

  // ---- helpers ----
  const waitSyncIdle = async (maxMs) => {
    const t = Date.now();
    while (Zotero.Sync.Runner.syncInProgress && Date.now() - t < maxMs) await sleep(400);
    return Date.now() - t;
  };
  const doSync = async (label) => {
    const waited = await waitSyncIdle(90000);
    Zotero.Sync.Runner.clearSyncTimeout();
    const errs = [];
    const t = Date.now();
    let ret;
    try {
      ret = await Zotero.Sync.Runner.sync({
        background: false,
        libraries: [libID],
        onError: e => errs.push(String(e && (e.message || e)))
      });
    }
    catch (e) { errs.push('thrown: ' + String(e && (e.message || e))); }
    const info = {
      waitedMs: waited,
      ms: Date.now() - t,
      errs,
      ret: Array.isArray(ret) ? { array: ret.slice(0, 5) } : (ret && typeof ret === 'object' ? Object.prototype.toString.call(ret) : ret),
      status: String(Zotero.Sync.Runner.lastSyncStatus || '')
    };
    mark(label, { sync: info });
    await saveR();
    return info;
  };
  const sha256Hex = async (str) => {
    const buf = new TextEncoder().encode(str);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  };
  const b64Utf8 = (str) => {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  };
  const utf8FromB64 = (b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  };
  const buildParts = (key, rev, sha, b64) => {
    const n = Math.max(1, Math.ceil(b64.length / CHUNK));
    const parts = [];
    for (let i = 0; i < n; i++) {
      const chunk = b64.slice(i * CHUNK, (i + 1) * CHUNK);
      const title = 'ZGL 同步数据 · ' + key + ' · ' + (i + 1) + '/' + n;
      const html = '<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="' + key + '"'
        + ' data-zgl-rev="' + rev + '" data-zgl-device="' + DEVICE + '"'
        + ' data-zgl-sha="' + sha + '" data-zgl-part="' + (i + 1) + '/' + n + '">' + title + '</div>\n'
        + '<pre data-zgl-part="' + (i + 1) + '">' + chunk + '</pre>';
      parts.push({ part: i + 1, total: n, chunkLen: chunk.length, html });
    }
    return parts;
  };
  const parseNote = (html) => {
    const m = /^<div ([^>]*)>([^<]*)<\/div>\n<pre data-zgl-part="(\d+)">([^<]*)<\/pre>$/.exec(html);
    if (!m) return { parsed: false };
    const attrs = {};
    for (const a of m[1].matchAll(/([a-z-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    const out = { parsed: true, attrs, title: m[2], prePart: Number(m[3]), payload: m[4] };
    // 还原 UTF-8 JSON 并校验 sha（调用方提供 sha 对比）
    try {
      out.json = utf8FromB64(out.payload);
      out.jsonLen = out.json.length;
    }
    catch (e) { out.decodeError = String(e); }
    return out;
  };

  const inspectNote = async (note, sentHtml) => {
    const cur = Zotero.Items.get(note.id) || note;
    let reloadErr = null;
    try { await cur.reload(['note'], true); } catch (e) { reloadErr = String(e); }
    const got = cur.getNote();
    let firstDiff = -1;
    if (got !== sentHtml) {
      const n = Math.min(got.length, sentHtml.length);
      firstDiff = n;
      for (let i = 0; i < n; i++) if (got[i] !== sentHtml[i]) { firstDiff = i; break; }
    }
    const parsed = parseNote(got);
    let cols = null;
    try { cols = cur.getCollections(); } catch (e) { cols = 'err: ' + e; }
    return {
      id: note.id, key: note.key, sentLen: sentHtml.length, gotLen: got.length,
      exactRoundTrip: got === sentHtml, firstDiff, reloadErr,
      version: cur.version, synced: !!cur.synced, deleted: !!cur.deleted,
      title: cur.getNoteTitle(), collections: cols,
      parsed: parsed.parsed,
      attrs: parsed.attrs || null,
      payloadLen: parsed.payload ? parsed.payload.length : null,
      prePart: parsed.prePart || null,
      jsonLen: parsed.jsonLen || null
    };
  };
  const noteRef = (note) => ({ id: note.id, key: note.key, version: note.version, synced: !!note.synced, deleted: !!note.deleted });
  const unsyncedIds = async () => {
    try { return await Zotero.Sync.Data.Local.getUnsynced('item', libID); }
    catch (e) { return ['err: ' + e]; }
  };

  const cleanup = async () => {
    const C = { notes: [], col: null, syncs: {}, final: null };
    try {
      await waitSyncIdle(30000);
      // 1) 回收站 + 同步
      const live = state.noteIDs.map(id => Zotero.Items.get(id)).filter(it => it && !it.deleted);
      if (live.length) {
        await Zotero.Items.trashTx(live.map(it => it.id));
        Zotero.Sync.Runner.clearSyncTimeout();
      }
      if (!col) {
        const c = Zotero.Collections.get(state.colID);
        if (c && !c.deleted) col = c;
      }
      if (col && !col.deleted) {
        col.deleted = true;
        await col.saveTx();
        Zotero.Sync.Runner.clearSyncTimeout();
      }
      C.trashed = { noteIDs: live.map(it => it.id), colID: col ? col.id : state.colID };
      C.trashSync = await doSync('cleanupTrash');
      C.afterTrash = {
        notes: state.noteIDs.map(id => {
          const it = Zotero.Items.get(id);
          return it ? { id, key: it.key, deleted: !!it.deleted, synced: !!it.synced, version: it.version } : { id, gone: true };
        }),
        col: (() => {
          const c = Zotero.Collections.get(state.colID);
          return c ? { id: c.id, deleted: !!c.deleted, version: c.version, synced: !!c.synced } : { gone: true };
        })(),
        unsynced: await unsyncedIds(),
        queue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID)
      };
      // 2) 彻底删除（清空回收站中的测试对象）
      for (const id of state.noteIDs) {
        const it = Zotero.Items.get(id);
        if (it) {
          try { await Zotero.Items.erase([id]); } catch (e) { C.eraseNoteErr = (C.eraseNoteErr || []).concat(id + ': ' + e); }
        }
      }
      const c2 = Zotero.Collections.get(state.colID);
      if (c2) {
        try { await c2.eraseTx(); } catch (e) { C.eraseColErr = String(e); }
      }
      Zotero.Sync.Runner.clearSyncTimeout();
      C.eraseSync = await doSync('cleanupErase');
      C.final = {
        remainingNotes: state.noteIDs.map(id => !!Zotero.Items.get(id)),
        colStillExists: !!Zotero.Collections.get(state.colID),
        colNamedStillExists: Zotero.Collections.getByLibrary(libID, true).some(c => c.name === COL_NAME && !c.deleted),
        unsynced: await unsyncedIds(),
        queue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID)
      };
    }
    catch (e) { C.error = String(e && e.stack ? e.stack : e); }
    return C;
  };

  try {
    R.env = {
      zotero: Zotero.version, userID: Zotero.Users.getCurrentUserID(), username: Zotero.Users.getCurrentUsername(),
      libID, autoSync: Zotero.Prefs.get('sync.autoSync'), hasCredentials: Zotero.Sync.Data.Local.hasCredentials(),
      syncInProgressAtStart: Zotero.Sync.Runner.syncInProgress, subtle: !!(crypto && crypto.subtle)
    };

    // 0) 等启动时的自动同步结束
    const waited0 = await waitSyncIdle(90000);
    mark('start', { waitedForIdleMs: waited0, syncInProgress: Zotero.Sync.Runner.syncInProgress });

    // 1) 专用测试分类
    const existing = Zotero.Collections.getByLibrary(libID, true).find(c => c.name === COL_NAME && !c.deleted);
    if (existing) col = existing;
    else {
      col = new Zotero.Collection();
      col.libraryID = libID;
      col.name = COL_NAME;
      await col.saveTx();
      Zotero.Sync.Runner.clearSyncTimeout();
    }
    state.colID = col.id;
    await saveState();
    mark('collection', { id: col.id, key: col.key, created: !existing, version: col.version, synced: !!col.synced });
    await doSync('collectionCreated');

    // 2) 从真实 relations.json 构造同步投影（只读该文件）
    const tRead = Date.now();
    const relRaw = await Zotero.File.getContentsAsync(profFile('zotero-graph-relations.json'));
    const rel = JSON.parse(relRaw);
    const LOCAL = new Set(['localLevel', 'localItemID', 'localLibraryID', 'localConflicts', 'localReason']);
    const entries = [];
    for (const [srcKey, e] of Object.entries(rel.items || {})) {
      const itemKey = srcKey.includes('-') ? srcKey.slice(srcKey.indexOf('-') + 1) : srcKey;
      const recs = (e.records || []).map(r => {
        const o = {};
        for (const k of Object.keys(r)) if (!LOCAL.has(k)) o[k] = r[k];
        return o;
      });
      const papers = {};
      for (const r of (e.records || [])) {
        if (r.paperId && rel.papers && rel.papers[r.paperId]) papers[r.paperId] = rel.papers[r.paperId];
      }
      const payloadObj = {
        v: 1, provider: e.provider || null, seed: e.seed || null, counts: e.counts || null,
        updatedAt: e.updatedAt || null, records: recs, papers
      };
      const json = JSON.stringify(payloadObj);
      entries.push({
        srcKey, key: 'u:' + R.env.userID + ':' + itemKey,
        id: String(R.env.userID) + '-' + itemKey,
        payloadObj, json, b64: b64Utf8(json), records: recs.length, papers: Object.keys(papers).length
      });
    }
    const sample = entries.filter(e => e.b64.length >= 8000 && e.b64.length <= 16000)
      .sort((a, b) => a.b64.length - b.b64.length)[0] || entries[0];
    const largest = entries.reduce((a, b) => a.b64.length >= b.b64.length ? a : b);
    mark('projection', {
      readMs: Date.now() - tRead, entries: entries.length,
      sample: { key: sample.key, jsonLen: sample.json.length, b64Len: sample.b64.length, records: sample.records, papers: sample.papers },
      largest: { key: largest.key, jsonLen: largest.json.length, b64Len: largest.b64.length, records: largest.records, papers: largest.papers }
    });

    // 3) 构造 3 条同步笔记：sample 1 片、largest 2 片
    const tEnc = Date.now();
    const sha1 = await sha256Hex(sample.json);
    const rev1 = new Date().toISOString();
    const sampleParts = buildParts(sample.key, rev1, sha1, sample.b64);
    const shaBig = await sha256Hex(largest.json);
    const bigParts = buildParts(largest.key, rev1, shaBig, largest.b64);
    mark('encode', {
      ms: Date.now() - tEnc,
      sample: { sha: sha1, parts: sampleParts.map(p => ({ part: p.part, total: p.total, chunkLen: p.chunkLen, htmlLen: p.html.length })) },
      largest: { sha: shaBig, parts: bigParts.map(p => ({ part: p.part, total: p.total, chunkLen: p.chunkLen, htmlLen: p.html.length })) }
    });

    // 4) 注册 Notifier 观察者，开始记录条目事件
    const obs = {
      notify: async (event, type, ids, extraData) => {
        if (type !== 'item') return;
        for (const id of ids) {
          const ex = extraData && extraData[id];
          evLog.push({
            event, id, t: Date.now() - T0,
            key: ex && ex.key ? ex.key : null,
            skipAutoSync: !!(extraData && extraData.skipAutoSync) || !!(ex && ex.skipAutoSync)
          });
        }
      }
    };
    obsID = Zotero.Notifier.registerObserver(obs, ['item'], 'zglspike');
    const evMark = () => evLog.length;
    const evSince = (n) => evLog.slice(n);

    // 5) 创建 3 条笔记
    const tCreate = Date.now();
    const createNote = async (html) => {
      const note = new Zotero.Item('note');
      note.libraryID = libID;
      note.setNote(html);
      note.setCollections([col.id]);
      await note.saveTx();
      Zotero.Sync.Runner.clearSyncTimeout();
      state.noteIDs.push(note.id);
      state.keys.push({ id: note.id, key: note.key });
      await saveState();
      return note;
    };
    const sampleNote = await createNote(sampleParts[0].html);
    const bigNotes = [];
    for (const p of bigParts) bigNotes.push(await createNote(p.html));
    mark('create', {
      ms: Date.now() - tCreate,
      unsynced: await unsyncedIds(),
      notes: [sampleNote, ...bigNotes].map(n => ({ id: n.id, key: n.key, version: n.version, synced: !!n.synced }))
    });
    await sleep(1200);
    Zotero.Sync.Runner.clearSyncTimeout();

    // 6) 同步前本地校验（含入库重读）
    mark('preSyncInspect', {
      sample: await inspectNote(sampleNote, sampleParts[0].html),
      big: await Promise.all(bigNotes.map((n, i) => inspectNote(n, bigParts[i].html))),
      eventsAfterCreate: evSince(0),
      unsynced: await unsyncedIds()
    });
    await saveR();

    // 7) 第一次同步（上传）
    await doSync('upload1');
    mark('postSync1', {
      notes: [sampleNote, ...bigNotes].map(noteRef),
      unsynced: await unsyncedIds(),
      queue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID),
      eventsAfterSync: evSince(0),
      col: (() => { const c = Zotero.Collections.get(state.colID); return c ? { key: c.key, version: c.version, synced: !!c.synced } : null; })()
    });

    // 8) 服务端回执：读本地同步缓存里服务端返回的 JSON，核对 note 字段与发送一致
    const cacheCheck = async (note, sentHtml) => {
      const cur = Zotero.Items.get(note.id) || note;
      let cached = false;
      try { cached = await Zotero.Sync.Data.Local.getCacheObject('item', libID, cur.key, cur.version); } catch (e) {}
      if (!cached || !cached.data) return { found: false, version: cur.version };
      const got = String(cached.data.note || '');
      let firstDiff = -1;
      if (got !== sentHtml) {
        const n = Math.min(got.length, sentHtml.length);
        firstDiff = n;
        for (let i = 0; i < n; i++) if (got[i] !== sentHtml[i]) { firstDiff = i; break; }
      }
      return {
        found: true, version: cur.version, serverVersion: cached.version,
        serverLen: got.length, sentLen: sentHtml.length, exact: got === sentHtml, firstDiff,
        serverHasAttrs: /data-zgl-sync="1"/.test(got), serverTitle: cached.data.title || null
      };
    };
    mark('serverEcho', {
      sample: await cacheCheck(sampleNote, sampleParts[0].html),
      big: [await cacheCheck(bigNotes[0], bigParts[0].html), await cacheCheck(bigNotes[1], bigParts[1].html)]
    });
    await saveR();

    // 9) 原地修改 small 笔记（rev2），验证更新走同一条对象
    const payload2 = JSON.parse(sample.json);
    payload2.updatedAt = rev1;
    payload2.spikeRev = 2;
    const json2 = JSON.stringify(payload2);
    const b64b = b64Utf8(json2);
    const sha2 = await sha256Hex(json2);
    const rev2 = new Date().toISOString();
    const parts2 = buildParts(sample.key, rev2, sha2, b64b);
    if (parts2.length !== 1) throw new Error('sample entry unexpectedly needs ' + parts2.length + ' chunks after edit');
    const vBefore = sampleNote.version;
    const evBeforeMod = evMark();
    mark('modify', { vBefore, b64Len: b64b.length, sha: sha2, htmlLen: parts2[0].html.length });
    sampleNote.setNote(parts2[0].html);
    await sampleNote.saveTx();
    Zotero.Sync.Runner.clearSyncTimeout();
    await sleep(300);
    mark('modify', {
      afterSave: noteRef(sampleNote),
      unsynced: await unsyncedIds(),
      events: evSince(evBeforeMod),
      inspect: await inspectNote(sampleNote, parts2[0].html)
    });
    await doSync('upload2');
    mark('modify', {
      afterSync: noteRef(sampleNote),
      unsynced: await unsyncedIds(),
      queue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID),
      echo: await cacheCheck(sampleNote, parts2[0].html)
    });
    await saveR();

    // 10) 模拟「远端拉取写库」：skipAutoSync 保存，确认观察者能收到带 skipAutoSync 的 modify 事件
    const payload3 = JSON.parse(sample.json);
    payload3.updatedAt = rev1;
    payload3.spikeRev = 3;
    const json3 = JSON.stringify(payload3);
    const sha3 = await sha256Hex(json3);
    const parts3 = buildParts(sample.key, rev2, sha3, b64Utf8(json3));
    const evBeforeRemote = evMark();
    sampleNote.setNote(parts3[0].html);
    await sampleNote.saveTx({ skipAutoSync: true });
    await sleep(300);
    mark('remoteLike', {
      v: sampleNote.version,
      synced: !!sampleNote.synced,
      events: evSince(evBeforeRemote),
      unsynced: await unsyncedIds()
    });
    await saveR();

    // 11) 排除性校验：同步笔记不属于「常规条目」，不会被身份索引/总览当成种子
    const all = await Zotero.Items.getAll(libID, true, false);
    const allNotes = all.filter(it => typeof it.isNote === 'function' && it.isNote());
    try { await col.reload(['childItems'], true); } catch (e) {}
    const childItems = col.getChildItems(false, true);
    mark('exclusion', {
      topLevelTotal: all.length,
      topLevelNotes: allNotes.length,
      ourNotesAreNotes: [sampleNote, ...bigNotes].every(n => { const it = Zotero.Items.get(n.id); return it && it.isNote() && !it.isRegularItem(); }),
      ourNotesInRegularSet: [sampleNote, ...bigNotes].filter(n => { const it = Zotero.Items.get(n.id); return it && it.isRegularItem(); }).length,
      collectionChildCount: childItems.length,
      collectionChildrenAreNotes: childItems.length > 0 && childItems.every(it => it.isNote()),
      collectionChildKeys: childItems.map(it => it.key)
    });

    R.ok = true;
  }
  catch (e) {
    R.error = String(e && e.stack ? e.stack : e);
    R.errorAt = Date.now() - T0;
  }
  finally {
    try { if (obsID) Zotero.Notifier.unregisterObserver(obsID); } catch (e) {}
    R.events = evLog;
    await saveR();
    try { R.cleanup = await cleanup(); } catch (e) { R.cleanup = { error: String(e && e.stack ? e.stack : e) }; }
    await saveR();
  }
})();
