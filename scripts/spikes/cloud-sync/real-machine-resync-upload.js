// 真机探针：在旧电脑开启插件云端同步（本地 667 条全量上传），触发 Zotero 数据同步上传到服务器，并做服务端回执核对
// 证据写 <ProfD>/zg-resync-upload.json；结束后保留专用分类、同步笔记、状态文件与 syncEnabled=true（供新电脑拉取验证）
(async () => {
  const T0 = Date.now();
  const R = { at: new Date().toISOString(), ok: false, error: null, steps: {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const profFile = name => { const f = Services.dirsvc.get('ProfD', Ci.nsIFile); f.append(name); return f; };
  const save = async () => {
    try { await Zotero.File.putContentsAsync(profFile('zg-resync-upload.json'), JSON.stringify(R, null, 2)); } catch (e) {}
  };
  const libID = Zotero.Libraries.userLibraryID;
  const COL_NAME = 'Zotero Graph Links · 同步数据（请勿删除）';
  const waitSyncIdle = async (maxMs) => {
    const t = Date.now();
    while (Zotero.Sync.Runner.syncInProgress && Date.now() - t < maxMs) await sleep(400);
    return Date.now() - t;
  };
  const doSync = async (label) => {
    await waitSyncIdle(120000);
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
    R.steps[label] = { ms: Date.now() - t, errs, ret: typeof ret === 'boolean' || ret === null ? ret : Object.prototype.toString.call(ret) };
    await save();
  };
  let prefChanged = false;
  try {
    const G = Zotero.__zoteroGraph;
    const sync = G.modules.sync;
    R.userID = Zotero.Users.getCurrentUserID();
    R.storageEnabledBefore = String(Zotero.Prefs.get('sync.storage.enabled'));
    R.syncAutoSync = String(Zotero.Prefs.get('sync.autoSync'));
    if (!R.userID) throw new Error('未登录 Zotero 账号：Zotero.Users.getCurrentUserID() 为空');

    // 只跑数据同步：本机 WebDAV 文件同步不可达会卡住 Runner，临时关闭文件同步（结束恢复）
    Zotero.Prefs.set('sync.storage.enabled', false);
    prefChanged = true;
    await waitSyncIdle(30000);

    // 初始化并开启插件云端同步（空状态文件 → 首次全量上传本地 relations 条目）
    const st0 = await sync.init({ autoStart: false });
    R.beforeEnable = st0;
    const st1 = await sync.enable();
    R.steps.afterEnable = {
      enabled: st1 && st1.enabled, state: st1 && st1.state, userID: st1 && st1.userID,
      localEntries: st1 && st1.localEntries, error: st1 && st1.error
    };
    await save();

    // 等首轮同步结束（上传中 / 队列排空）
    const tUpload = Date.now();
    let last = null;
    while (Date.now() - tUpload < 300000) {
      last = sync.getStatus();
      if (last.state === 'error') break;
      if (last.state === 'idle' && last.pendingUpload === 0 && last.pendingDelete === 0 && last.syncedEntries > 0) {
        try { await sync._queue; } catch (e) {}
        last = sync.getStatus();
        if (last.state === 'idle' && last.pendingUpload === 0) break;
      }
      await sleep(1000);
    }
    R.uploadWaitMs = Date.now() - tUpload;
    R.afterUpload = last;
    await save();
    if (!last || last.state === 'error') throw new Error('插件同步出错：' + (last && last.error));

    // 本地分类与同步笔记计数
    const cols = Zotero.Collections.getByLibrary(libID, true, true) || [];
    R.collections = cols.filter(c => (c.name || '').indexOf('Zotero Graph Links') === 0)
      .map(c => ({ id: c.id, key: c.key, name: c.name, deleted: !!c.deleted }));
    const liveCol = cols.find(c => c.name === COL_NAME && !c.deleted);
    R.liveCollectionKey = liveCol ? liveCol.key : null;
    let liveEntries = 0, liveTombs = 0, trashed = 0;
    const all = await Zotero.Items.getAll(libID, false, true);
    for (const it of all) {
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
    await save();

    // 触发 Zotero 数据同步上传到服务器
    await doSync('dataSyncUpload');
    try { R.unsyncedAfter = await Zotero.Sync.Data.Local.getUnsynced('item', libID); }
    catch (e) { R.unsyncedError = String(e); }

    // 服务端回执（Web API 直接读回）
    try {
      const apiKey = await Zotero.Sync.Data.Local.getAPIKey();
      const baseURL = String(Zotero.Sync.Runner.baseURL || '').replace(/\/$/, '');
      const hdr = { 'Zotero-API-Key': apiKey, 'Zotero-API-Version': '3' };
      const colKey = R.liveCollectionKey;
      if (colKey) {
        const r1 = await Zotero.HTTP.request('GET', baseURL + '/users/' + R.userID + '/collections/' + colKey, { headers: hdr, successCodes: false, timeout: 30000 });
        let cj = null;
        if (r1.status === 200) { try { cj = JSON.parse(r1.responseText); } catch (e) {} }
        R.server = {
          collectionStatus: r1.status,
          collectionName: cj && cj.data ? cj.data.name : null,
          collectionKey: colKey,
          collectionVersion: cj && cj.version
        };
        const r2 = await Zotero.HTTP.request('GET', baseURL + '/users/' + R.userID + '/collections/' + colKey + '/items?limit=1', { headers: hdr, successCodes: false, timeout: 30000 });
        let total = null;
        try { total = r2.getResponseHeader('Total-Results'); } catch (e) {}
        R.server.itemsStatus = r2.status;
        R.server.itemsTotalHeader = total;
        R.server.itemsTotal = total === null ? null : Number(total);
      }
      else R.server = { error: 'no live collection key' };
    } catch (e) { R.serverError = String(e && e.stack ? e.stack : e); }

    R.ok = !!(last && last.state === 'idle' && last.pendingUpload === 0
      && R.collections && R.localNotes && R.localNotes.liveEntries > 0
      && R.server && R.server.collectionStatus === 200 && R.server.collectionName === COL_NAME
      && R.server.itemsStatus === 200 && R.server.itemsTotal > 0);
  }
  catch (e) {
    R.error = String(e && e.stack ? e.stack : e);
  }
  finally {
    try {
      if (prefChanged) Zotero.Prefs.clear('sync.storage.enabled');
      R.storageEnabledAfter = String(Zotero.Prefs.get('sync.storage.enabled'));
    } catch (e) { R.restoreError = String(e); }
    try { R.finalStatus = Zotero.__zoteroGraph.modules.sync.getStatus(); } catch (e) {}
    R.elapsedMs = Date.now() - T0;
    await save();
  }
})();
