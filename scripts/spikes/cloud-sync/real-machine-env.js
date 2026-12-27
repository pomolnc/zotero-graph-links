// 云端同步可行性验证 · 第 0 步：只读环境探测
(async () => {
  const R = { at: new Date().toISOString(), ok: false, error: null };
  try {
    R.zoteroVersion = Zotero.version;
    R.userID = Zotero.Users.getCurrentUserID() || null;
    R.username = Zotero.Users.getCurrentUsername() || null;
    R.userLibraryID = Zotero.Libraries.userLibraryID;
    R.libraries = Zotero.Libraries.getAll().map(l => ({
      id: l.libraryID, type: l.libraryType, name: l.name,
      editable: l.editable, syncable: l.syncable, filesEditable: l.filesEditable
    }));
    const libID = Zotero.Libraries.userLibraryID;
    let unsynced = null;
    try { unsynced = (await Zotero.Sync.Data.Local.getUnsynced('item', libID)).length; }
    catch (e) { unsynced = 'err: ' + e; }
    R.sync = {
      hasCredentials: Zotero.Sync.Data.Local.hasCredentials(),
      runnerEnabled: Zotero.Sync.Runner.enabled,
      autoSync: Zotero.Prefs.get('sync.autoSync'),
      syncInProgress: Zotero.Sync.Runner.syncInProgress,
      lastSyncTime: Zotero.Sync.Data.Local.getLastSyncTime ? String(Zotero.Sync.Data.Local.getLastSyncTime()) : null,
      hasQueue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID),
      unsyncedItems: unsynced,
      storageProtocol: Zotero.Prefs.get('sync.storage.protocol'),
      server: Zotero.Prefs.get('sync.server.url') || null
    };
    const cols = Zotero.Collections.getByLibrary(libID, true);
    R.topLevelCollections = Zotero.Collections.getByLibrary(libID, false).length;
    R.collectionsAll = cols.length;
    R.graphNamedCollections = cols.filter(c => /graph|同步|sync/i.test(c.name || ''))
      .map(c => ({ id: c.id, key: c.key, name: c.name }));
    R.crypto = {
      hasCrypto: typeof crypto !== 'undefined',
      subtle: typeof crypto !== 'undefined' && !!(crypto.subtle || (crypto.webcrypto && crypto.webcrypto.subtle)),
      btoa: typeof btoa, TextEncoder: typeof TextEncoder,
      md5: typeof Zotero.Utilities.Internal.md5,
      randomString: typeof Zotero.randomString
    };
    R.apis = {
      Collection: typeof Zotero.Collection,
      ItemsGetAll: typeof Zotero.Items.getAll,
      Notifier: typeof Zotero.Notifier,
      Notes: typeof Zotero.Notes
    };
    R.plugin = {
      slot: !!Zotero.__zoteroGraph,
      modules: Object.keys((Zotero.__zoteroGraph && Zotero.__zoteroGraph.modules) || {})
    };
    R.ok = true;
  }
  catch (e) { R.error = String(e && e.stack ? e.stack : e); }
  const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
  f.append('zg-sync-env.json');
  await Zotero.File.putContentsAsync(f, JSON.stringify(R, null, 2));
})();
