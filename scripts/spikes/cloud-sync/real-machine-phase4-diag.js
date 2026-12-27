(async () => {
  const R = {};
  try {
    const G = Zotero.__zoteroGraph;
    const rel = G.modules.relations;
    const sync = G.modules.sync;
    const store = G.modules.syncStore;
    const libID = Zotero.Libraries.userLibraryID;
    await rel.init();
    R.status = sync.getStatus();
    R.pref = Zotero.Prefs.get('extensions.zotero-graph.syncEnabled', true);
    R.relK1 = JSON.parse(JSON.stringify(rel.data.items[libID + '-S5YYDC3L'] || null));
    R.removed = JSON.parse(JSON.stringify(rel.data.removed || {}));
    R.state = { entries: store.state.entries, tombstones: store.state.tombstones, lastSyncAt: store.state.lastSyncAt, lastScanAt: store.state.lastScanAt };
    const colID = store.state.collectionID;
    if (colID) {
      const scan = await store.scanCollection(colID);
      R.scan = { totalNotes: scan.totalNotes, entriesKeys: Object.keys(scan.entries), revisionCounts: {} };
      for (const k of Object.keys(scan.entries)) R.scan.revisionCounts[k] = scan.entries[k].revisions.map(r => ({ updatedAt: r.updatedAt, deviceId: r.deviceId, ok: r.decoded && r.decoded.ok, noteKeys: r.noteKeys }));
      R.scan.tombs = {};
      for (const k of Object.keys(scan.tombstones)) R.scan.tombs[k] = scan.tombstones[k].map(t => ({ updatedAt: t.updatedAt, deviceId: t.deviceId, noteKey: t.noteKey }));
    }
    const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
    f.append('zg-stage4-device-b.json');
    try {
      const txt = await Zotero.File.getContentsAsync(f);
      const B = JSON.parse(txt);
      R.B = { entries: B.entries, tombstones: B.tombstones, removed: B.removed, k1: B.items[libID + '-S5YYDC3L'] ? { updatedAt: B.items[libID + '-S5YYDC3L'].updatedAt, papers: B.items[libID + '-S5YYDC3L'].records.map(r => r.paperId) } : null };
    } catch (e) { R.B = String(e); }
  }
  catch (e) { R.error = String((e && e.stack) || e); }
  const f2 = Services.dirsvc.get('ProfD', Ci.nsIFile);
  f2.append('zg-phase4-diag.json');
  await Zotero.File.putContentsAsync(f2, JSON.stringify(R, null, 2));
})();
