// 云端同步可行性验证 · 100k 字符单笔记的服务端回执校验（直接 GET Web API）
(async () => {
  const T0 = Date.now();
  const R = { at: new Date().toISOString(), ok: false, error: null, steps: {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const profFile = (name) => { const f = Services.dirsvc.get('ProfD', Ci.nsIFile); f.append(name); return f; };
  const saveR = async () => { try { await Zotero.File.putContentsAsync(profFile('zg-sync-bignote.json'), JSON.stringify(R, null, 2)); } catch (e) {} };
  const libID = Zotero.Libraries.userLibraryID;
  const COL_NAME = 'ZGL-SPIKE-同步可行性验证（临时）';
  const CHUNK = 100000;
  const state = { noteIDs: [], colID: null };
  let col = null;

  const waitSyncIdle = async (maxMs) => { const t = Date.now(); while (Zotero.Sync.Runner.syncInProgress && Date.now() - t < maxMs) await sleep(400); return Date.now() - t; };
  const doSync = async (label) => {
    await waitSyncIdle(60000);
    Zotero.Sync.Runner.clearSyncTimeout();
    const errs = []; const t = Date.now(); let ret;
    try { ret = await Zotero.Sync.Runner.sync({ background: false, libraries: [libID], onError: e => errs.push(String(e && (e.message || e))) }); }
    catch (e) { errs.push('thrown: ' + String(e && (e.message || e))); }
    R.steps[label] = { ms: Date.now() - t, errs, ret: typeof ret === 'boolean' || ret === null ? ret : Object.prototype.toString.call(ret) };
    await saveR();
  };

  try {
    // 本次只跑数据同步：临时关掉文件同步（WebDAV 不可达时会把整个 Runner 卡住，见文档）
    Zotero.Prefs.set('sync.storage.enabled', false);
    await waitSyncIdle(60000);
    R.steps.startIdle = !Zotero.Sync.Runner.syncInProgress;

    col = new Zotero.Collection();
    col.libraryID = libID;
    col.name = COL_NAME;
    await col.saveTx();
    state.colID = col.id;

    // 构造正好 100,000 字符的 base64 载荷（HTML 总长约 100,3xx）
    const head = 'QkFTRTY0U1RBUlQ';
    const tail = 'QkFTRTY0RU5E';
    const midLen = CHUNK - head.length - tail.length;
    const pattern = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODkrLw';
    let mid = '';
    while (mid.length < midLen) mid += pattern;
    mid = mid.slice(0, midLen);
    const payload = head + mid + tail;
    const key = 'u:3561009:BIGNOTE1';
    const sha = '0'.repeat(64); // 本探针只验证传输保真，不做 sha 校验
    const title = 'ZGL 同步数据 · ' + key + ' · 1/1';
    const html = '<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="' + key + '"'
      + ' data-zgl-rev="1766844000000" data-zgl-device="probe-big" data-zgl-sha="' + sha + '" data-zgl-part="1/1">'
      + title + '</div>\n<pre data-zgl-part="1">' + payload + '</pre>';

    const note = new Zotero.Item('note');
    note.libraryID = libID;
    note.setNote(html);
    note.setCollections([col.id]);
    await note.saveTx();
    Zotero.Sync.Runner.clearSyncTimeout();
    state.noteIDs.push(note.id);
    R.steps.created = { id: note.id, key: note.key, htmlLen: html.length, noteLen: note.getNote().length, exactLocal: note.getNote() === html };
    await saveR();

    await doSync('upload');
    R.steps.afterUpload = { version: note.version, synced: !!note.synced, unsynced: await Zotero.Sync.Data.Local.getUnsynced('item', libID) };

    // 直接向 Web API 取回该条目（服务端权威回执）
    const apiKey = await Zotero.Sync.Data.Local.getAPIKey();
    const baseURL = Zotero.Sync.Runner.baseURL;
    const userID = Zotero.Users.getCurrentUserID();
    const url = baseURL.replace(/\/$/, '') + '/users/' + userID + '/items/' + note.key;
    const resp = await Zotero.HTTP.request('GET', url, {
      headers: { 'Zotero-API-Key': apiKey, 'Zotero-API-Version': '3' },
      successCodes: false, timeout: 30000
    });
    let echo = null;
    if (resp.status === 200) {
      try {
        const json = JSON.parse(resp.responseText);
        const got = String(json.data && json.data.note || '');
        let firstDiff = -1;
        if (got !== html) { const n = Math.min(got.length, html.length); firstDiff = n; for (let i = 0; i < n; i++) if (got[i] !== html[i]) { firstDiff = i; break; } }
        echo = { status: resp.status, serverVersion: json.version, serverLen: got.length, sentLen: html.length, exact: got === html, firstDiff,
          startsWithHead: got.startsWith(html.slice(0, 60)), endsWithTail: got.endsWith('</pre>'),
          headIntact: got.includes(head), tailIntact: got.includes(tail) };
      }
      catch (e) { echo = { status: resp.status, parseError: String(e), bodyHead: String(resp.responseText || '').slice(0, 200) }; }
    }
    else echo = { status: resp.status, bodyHead: String(resp.responseText || '').slice(0, 300) };
    R.steps.serverGet = echo;
    await saveR();
    R.ok = !!(echo && echo.exact === true);
  }
  catch (e) {
    R.error = String(e && e.stack ? e.stack : e);
  }
  finally {
    // 清理：回收站 + 同步；清空回收站 + 同步；恢复文件同步开关
    try {
      const C = {};
      await waitSyncIdle(30000);
      const live = state.noteIDs.map(id => Zotero.Items.get(id)).filter(it => it && !it.deleted);
      if (live.length) { await Zotero.Items.trashTx(live.map(it => it.id)); Zotero.Sync.Runner.clearSyncTimeout(); }
      const c = Zotero.Collections.get(state.colID);
      if (c && !c.deleted) { c.deleted = true; await c.saveTx(); Zotero.Sync.Runner.clearSyncTimeout(); }
      await doSync('cleanupTrash');
      for (const id of state.noteIDs) { if (Zotero.Items.get(id)) { try { await Zotero.Items.erase([id]); } catch (e) { C.eraseNoteErr = String(e); } } }
      const c2 = Zotero.Collections.get(state.colID);
      if (c2) { try { await c2.eraseTx(); } catch (e) { C.eraseColErr = String(e); } }
      Zotero.Sync.Runner.clearSyncTimeout();
      await doSync('cleanupErase');
      C.final = {
        remainingNotes: state.noteIDs.map(id => !!Zotero.Items.get(id)),
        colExists: !!Zotero.Collections.get(state.colID),
        unsynced: await Zotero.Sync.Data.Local.getUnsynced('item', libID),
        queue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID)
      };
      R.cleanup = C;
    }
    catch (e) { R.cleanup = { error: String(e && e.stack ? e.stack : e) }; }
    try {
      Zotero.Prefs.clear('sync.storage.enabled');
      R.storageEnabledRestored = Zotero.Prefs.get('sync.storage.enabled');
    }
    catch (e) { R.restoreError = String(e); }
    R.elapsedMs = Date.now() - T0;
    await saveR();
  }
})();
