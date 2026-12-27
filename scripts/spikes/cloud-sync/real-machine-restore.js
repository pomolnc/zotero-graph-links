(async () => {
  const R = { at: new Date().toISOString() };
  try {
    const libID = Zotero.Libraries.userLibraryID;
    R.final = {
      unsynced: await Zotero.Sync.Data.Local.getUnsynced('item', libID),
      queue: await Zotero.Sync.Data.Local.hasObjectsInSyncQueue(libID),
      syncInProgress: Zotero.Sync.Runner.syncInProgress,
      zglCollections: Zotero.Collections.getByLibrary(libID, true, true).filter(c => /ZGL/i.test(c.name || '')).map(c => ({ id: c.id, name: c.name, deleted: !!c.deleted })),
      zglNotes: (await Zotero.Items.getAll(libID, true, false)).filter(it => it.isNote && it.isNote() && /^ZGL 同步数据/.test(it.getNoteTitle())).map(it => ({ id: it.id, title: it.getNoteTitle(), deleted: !!it.deleted }))
    };
    Zotero.Prefs.clear('sync.storage.enabled');
    R.storageEnabledAfterClear = Zotero.Prefs.get('sync.storage.enabled');
    R.ok = true;
  } catch (e) { R.error = String(e && e.stack ? e.stack : e); }
  const f = Services.dirsvc.get('ProfD', Ci.nsIFile); f.append('zg-sync-restore.json');
  await Zotero.File.putContentsAsync(f, JSON.stringify(R, null, 2));
})();
