// 真机探针（第二段）：Zotero 重启后（文件同步已关）复查插件扫描状态，触发数据同步上传 695 条同步笔记，并做服务端回执核对
// 证据写 <ProfD>/zg-resync-upload2.json；保留专用分类、同步笔记、状态文件与 syncEnabled=true
(async () => {
  const T0 = Date.now();
  const R = { at: new Date().toISOString(), ok: false, error: null, steps: {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const profFile = name => { const f = Services.dirsvc.get('ProfD', Ci.nsIFile); f.append(name); return f; };
  const save = async () => {
    try { await Zotero.File.putContentsAsync(profFile('zg-resync-upload2.json'), JSON.stringify(R, null, 2)); } catch (e) {}
  };
  const libID = Zotero.Libraries.userLibraryID;
  const COL_NAME = 'Zotero Graph Links · 同步数据（请勿删除）';
  const waitSyncIdle = async (maxMs) => {
    const t = Date.now();
    while (Zotero.Sync.Runner.syncInProgress && Date.now() - t < maxMs) await sleep(500);
    return { waitedMs: Date.now() - t, stillInProgress: !!Zotero.Sync.Runner.syncInProgress };
  };
  const doSync = async (label) => {
    const idleBefore = await waitSyncIdle(180000);
    try { Zotero.Sync.Runner.clearSyncTimeout(); } catch (e) {}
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
    R.steps[label] = {
      idleBefore,
      ms: Date.now() - t,
      errs,
      ret: typeof ret === 'boolean' || ret === null ? ret : Object.prototype.toString.call(ret)
    };
    await save();
  };
  try {
    const sync = Zotero.__zoteroGraph.modules.sync;
    R.userID = Zotero.Users.getCurrentUserID();
    R.storageEnabledAtStart = String(Zotero.Prefs.get('sync.storage.enabled'));
    R.syncEnabledPref = String(Zotero.Prefs.get('extensions.zotero-graph.syncEnabled'));
    if (!R.userID) throw new Error('未登录 Zotero 账号');

    const st = await sync.init({ autoStart: false });
    R.afterInit = {
      enabled: st.enabled, state: st.state, error: st.error,
      syncedEntries: st.syncedEntries, pendingUpload: st.pendingUpload, localEntries: st.localEntries
    };

    // 等启动 kick 的一轮扫描结束
    const t0 = Date.now();
    let last = st;
    while (Date.now() - t0 < 180000) {
      last = sync.getStatus();
      if (last.state === 'error') break;
      if (last.state === 'idle' && last.pendingUpload === 0 && last.pendingDelete === 0 && last.syncedEntries > 0) {
        try { await sync._queue; } catch (e) {}
        last = sync.getStatus();
        if (last.state === 'idle' && last.pendingUpload === 0) break;
      }
      await sleep(1000);
    }
    R.scanWaitMs = Date.now() - t0;
    R.afterScan = {
      enabled: last.enabled, state: last.state, error: last.error, warning: last.warning,
      localEntries: last.localEntries, syncedEntries: last.syncedEntries,
      tombstoneEntries: last.tombstoneEntries, pendingUpload: last.pendingUpload,
      corruptCount: last.corruptCount, unknownNotes: last.unknownNotes,
      collectionID: last.collectionID, collectionKey: last.collectionKey,
      lastSyncAt: last.lastSyncAt, lastScanAt: last.lastScanAt
    };
    await save();
    if (last.state === 'error') throw new Error('扫描阶段出错：' + last.error);

    // 本地分类与同步笔记计数
    const cols = Zotero.Collections.getByLibrary(libID, true, true) || [];
    R.collections = cols.filter(c => (c.name || '').indexOf('Zotero Graph Links') === 0)
      .map(c => ({ id: c.id, key: c.key, name: c.name, deleted: !!c.deleted }));
    const liveCol = cols.find(c => c.name === COL_NAME && !c.deleted);
    R.liveCollectionKey = liveCol ? liveCol.key : null;
    let liveEntries = 0, liveTombs = 0, trashed = 0;
    for (const it of await Zotero.Items.getAll(libID, false, true)) {
      if (!it.isNote()) continue;
      let html = '';
      try { html = it.getNote(); } catch (e) {}
      if (html.indexOf('data-zgl-sync="1"') === -1) continue;
      const isTomb = html.indexOf('data-zgl-kind="tomb"') !== -1;
      if (it.deleted) trashed++;
      else if (isTomb) liveTombs++;
      else liveEntries++;
    }
    R.localNotes = { liveEntries, liveTombs, trashed };
    try { R.unsyncedBefore = await Zotero.Sync.Data.Local.getUnsynced('item', libID); }
    catch (e) { R.unsyncedBeforeErr = String(e); }
    await save();

    // 触发 Zotero 数据同步（文件同步已关）上传到服务器
    R.runnerInProgressBefore = !!Zotero.Sync.Runner.syncInProgress;
    await doSync('dataSyncUpload');
    try { R.unsyncedAfter = await Zotero.Sync.Data.Local.getUnsynced('item', libID); } catch (e) {}
    R.runnerInProgressAfter = !!Zotero.Sync.Runner.syncInProgress;

    // 服务端回执（Web API 直接读回）
    try {
      const apiKey = await Zotero.Sync.Data.Local.getAPIKey();
      const baseURL = String(Zotero.Sync.Runner.baseURL || '').replace(/\/$/, '');
      const hdr = { 'Zotero-API-Key': apiKey, 'Zotero-API-Version': '3' };
      if (R.liveCollectionKey) {
        const r1 = await Zotero.HTTP.request('GET', baseURL + '/users/' + R.userID + '/collections/' + R.liveCollectionKey, { headers: hdr, successCodes: false, timeout: 30000 });
        let cj = null;
        if (r1.status === 200) { try { cj = JSON.parse(r1.responseText); } catch (e) {} }
        R.server = {
          collectionStatus: r1.status,
          collectionName: cj && cj.data ? cj.data.name : null,
          collectionVersion: cj && cj.version
        };
        const r2 = await Zotero.HTTP.request('GET', baseURL + '/users/' + R.userID + '/collections/' + R.liveCollectionKey + '/items?limit=1', { headers: hdr, successCodes: false, timeout: 30000 });
        let total = null;
        try { total = r2.getResponseHeader('Total-Results'); } catch (e) {}
        R.server.itemsStatus = r2.status;
        R.server.itemsTotalHeader = total;
        R.server.itemsTotal = total === null ? null : Number(total);
      }
      else R.server = { error: 'no live collection key' };
    } catch (e) { R.serverError = String(e && e.stack ? e.stack : e); }

    R.ok = !!(last && last.state === 'idle' && last.pendingUpload === 0
      && R.localNotes && R.localNotes.liveEntries > 0
      && R.server && R.server.collectionStatus === 200 && R.server.collectionName === COL_NAME
      && R.server.itemsStatus === 200 && R.server.itemsTotal > 0);
  }
  catch (e) {
    R.error = String(e && e.stack ? e.stack : e);
  }
  finally {
    try {
      Zotero.Prefs.clear('sync.storage.enabled');
      R.storageEnabledAfter = String(Zotero.Prefs.get('sync.storage.enabled'));
    } catch (e) { R.restoreError = String(e); }
    try { R.finalStatus = Zotero.__zoteroGraph.modules.sync.getStatus(); } catch (e) {}
    R.elapsedMs = Date.now() - T0;
    await save();
  }
})();
