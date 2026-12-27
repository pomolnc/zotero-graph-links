// 阶段 5 真机探针：停用同步，清理同步笔记、专用分类、临时普通笔记与同步状态文件
(async () => {
  const R = { at: new Date().toISOString(), ok: false, error: null };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const save = async () => {
    const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
    f.append('zg-phase5-cleanup.json');
    await Zotero.File.putContentsAsync(f, JSON.stringify(R, null, 2));
  };
  try {
    const G = Zotero.__zoteroGraph;
    const sync = G.modules.sync;
    const libID = Zotero.Libraries.userLibraryID;
    R.prefBefore = Zotero.Prefs.get('extensions.zotero-graph.syncEnabled', true);
    try { sync.disable(); } catch (e) { R.disableError = String((e && e.message) || e); }
    await sleep(300);

    // 收集全部同步笔记（含回收站里的旧修订）与阶段 5 的临时普通笔记
    const all = await Zotero.Items.getAll(libID, false, true);
    const mine = [];
    const temps = [];
    for (const it of all) {
      if (!it || !it.isNote || !it.isNote()) continue;
      let note = '';
      try { note = it.getNote(); } catch (e) {}
      if (note.indexOf('data-zgl-sync="1"') !== -1) {
        mine.push({ id: it.id, key: it.key, deleted: !!it.deleted });
      } else if (note.indexOf('stage5 ordinary note') !== -1) {
        temps.push({ id: it.id, key: it.key, deleted: !!it.deleted });
      }
    }
    R.foundNotes = mine;
    R.foundTemps = temps;

    const liveIDs = mine.filter(n => !n.deleted).map(n => n.id);
    if (liveIDs.length) {
      try { await Zotero.Items.trashTx(liveIDs); }
      catch (e) { R.trashError = String(e); }
    }
    await sleep(300);
    const eraseFail = [];
    for (const n of mine.concat(temps)) {
      try { await Zotero.Items.erase([n.id]); }
      catch (e) { eraseFail.push(n.id + ': ' + (e && e.message ? e.message : e)); }
    }
    R.eraseFail = eraseFail;

    const cols = Zotero.Collections.getByLibrary(libID, true, true) || [];
    R.collectionsBefore = cols
      .filter(c => c.name && c.name.indexOf('Zotero Graph Links') === 0)
      .map(c => ({ id: c.id, key: c.key, name: c.name, deleted: !!c.deleted }));
    for (const c of cols) {
      if (!c.name || c.name.indexOf('Zotero Graph Links') !== 0) continue;
      try { await c.eraseTx(); }
      catch (e) { R.colError = String(e); }
    }

    // 删除同步状态文件
    try {
      const f = Services.dirsvc.get('ProfD', Ci.nsIFile);
      f.append('zotero-graph-sync-state.json');
      if (f.exists()) f.remove(false);
      R.stateFileExistsAfter = f.exists();
    }
    catch (e) { R.stateFileError = String(e); }
    R.statusAfter = sync.getStatus();
    R.prefAfter = Zotero.Prefs.get('extensions.zotero-graph.syncEnabled', true);

    // 最终核对：不应再有任何同步笔记/分类残留
    const all2 = await Zotero.Items.getAll(libID, false, true);
    R.remainingSyncNotes = [];
    R.remainingTemps = [];
    for (const it of all2) {
      if (!it || !it.isNote || !it.isNote()) continue;
      let note = '';
      try { note = it.getNote(); } catch (e) {}
      if (note.indexOf('data-zgl-sync="1"') !== -1) {
        R.remainingSyncNotes.push({ id: it.id, key: it.key, deleted: !!it.deleted });
      } else if (note.indexOf('stage5 ordinary note') !== -1) {
        R.remainingTemps.push({ id: it.id, key: it.key, deleted: !!it.deleted });
      }
    }
    const cols2 = Zotero.Collections.getByLibrary(libID, true, true) || [];
    R.remainingCollections = cols2
      .filter(c => c.name && c.name.indexOf('Zotero Graph Links') === 0)
      .map(c => ({ id: c.id, key: c.key, name: c.name, deleted: !!c.deleted }));
    R.ok = true;
  }
  catch (e) {
    R.error = String((e && e.stack) || e);
  }
  await save();
})();
