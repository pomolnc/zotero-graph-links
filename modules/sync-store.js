/**
 * 云端同步 · 存储层（接 Zotero：专用分类、同步笔记、同步状态文件）
 *
 * 分工：
 *   sync-format.js  纯格式/编解码/胜负判定（零宿主依赖）
 *   sync-merge.js   纯远端合入本地（零宿主依赖）
 *   sync-store.js   本文件：把上面的结果落到 Zotero 对象模型与 <ProfD> 状态文件
 *   sync.js         编排：脏标记、防抖、Notifier 拉取、回声抑制、状态与广播
 *
 * 落点（见 docs/specs/cloud-sync.md §3）：
 *   - 个人文库下一个专用分类「Zotero Graph Links · 同步数据（请勿删除）」；
 *   - 每个关系条目 1~N 条独立笔记（zgl-sync/1 分片，单片 ≤ 100,000 字符）；
 *   - 条目删除写墓碑笔记（data-zgl-kind="tomb"，无 <pre>）；
 *   - 修订只增不改：更新时先建新修订笔记，再把旧修订 / 旧墓碑移入回收站
 *     （不原地改旧笔记，避免两台设备同时改同一条笔记触发 Zotero 对象级冲突弹窗）；
 *   - 本机状态文件 <ProfD>/zotero-graph-sync-state.json：
 *     { version, deviceId, userID, libraryID, collectionID, collectionKey,
 *       entries: { <可移植键>: { rev, sha, deviceId, total, noteIDs, noteKeys, updatedAt, writtenAt } },
 *       tombstones: { <可移植键>: { rev, deviceId, noteIDs, noteKeys, updatedAt, writtenAt } },
 *       lastSyncAt, lastScanAt, lastError }
 *
 * 只做 Zotero 读写，不做合并决策、不调用 Zotero.Sync.Runner（写路径不等同步，
 * 交给 Zotero 保存后的自动同步与 Notifier；本机 WebDAV 故障会卡住 Runner，见规格 §4.3）。
 */
var ZoteroGraphSyncStore = {
  STATE_VERSION: 1,
  STATE_FILE: 'zotero-graph-sync-state.json',
  COLLECTION_NAME: 'Zotero Graph Links · 同步数据（请勿删除）',

  /** 内存里的状态对象；loadState() 之前为 null。 */
  state: null,
  _writeQueue: null,

  _format() {
    if (typeof ZoteroGraphSyncFormat === 'undefined' || !ZoteroGraphSyncFormat) {
      throw new Error('ZoteroGraphSyncFormat 未加载，同步存储无法编码笔记');
    }
    return ZoteroGraphSyncFormat;
  },

  _debug(msg) {
    try { Zotero.debug('Zotero Graph Links SyncStore: ' + msg); }
    catch (e) { /* 宿主日志不可用时静默 */ }
  },

  /* ---------------- 基础定位 ---------------- */

  getLibraryID() {
    try {
      const id = Number(Zotero.Libraries.userLibraryID);
      if (Number.isInteger(id) && id > 0) return id;
    }
    catch (e) { /* 落到返回值 */ }
    return 0;
  },

  getUserID() {
    try {
      const id = Number(Zotero.Users.getCurrentUserID());
      if (Number.isInteger(id) && id > 0) return id;
    }
    catch (e) { /* 未登录 / 无 Users API */ }
    return null;
  },

  statePath() {
    const file = Services.dirsvc.get('ProfD', Ci.nsIFile);
    file.append(this.STATE_FILE);
    return file.path;
  },

  /** 设备标识：只含 [A-Za-z0-9._:-]，能原样写进笔记 div 属性（见 sync-format DEVICE_PATTERN）。 */
  makeDeviceId() {
    const rand = Math.random().toString(36).slice(2, 10);
    return 'zg-' + Date.now().toString(36) + '-' + (rand || 'dev');
  },

  defaultState() {
    return {
      version: this.STATE_VERSION,
      deviceId: this.makeDeviceId(),
      userID: null,
      libraryID: null,
      collectionID: null,
      collectionKey: null,
      entries: {},
      tombstones: {},
      lastSyncAt: 0,
      lastScanAt: 0,
      lastError: null
    };
  },

  /* ---------------- 状态文件 ---------------- */

  /**
   * 读同步状态文件。文件不存在 / 损坏时给一份新状态（带新 deviceId），
   * 并且只在确实需要时写回，避免每次只读打开都落盘。
   */
  async loadState() {
    if (this.state) return this.state;
    const F = this._format();
    const path = this.statePath();
    let parsed = null;
    try {
      const text = await Zotero.File.getContentsAsync(path);
      if (text) parsed = JSON.parse(text);
    }
    catch (e) {
      parsed = null;
    }
    const state = this.defaultState();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (F.isValidDeviceId(parsed.deviceId)) state.deviceId = parsed.deviceId;
      const uid = Number(parsed.userID);
      if (Number.isInteger(uid) && uid > 0) state.userID = uid;
      const lib = Number(parsed.libraryID);
      if (Number.isInteger(lib) && lib > 0) state.libraryID = lib;
      const colID = Number(parsed.collectionID);
      if (Number.isInteger(colID) && colID > 0) state.collectionID = colID;
      if (typeof parsed.collectionKey === 'string' && parsed.collectionKey) {
        state.collectionKey = parsed.collectionKey;
      }
      if (parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) {
        state.entries = parsed.entries;
      }
      if (parsed.tombstones && typeof parsed.tombstones === 'object' && !Array.isArray(parsed.tombstones)) {
        state.tombstones = parsed.tombstones;
      }
      state.lastSyncAt = Number(parsed.lastSyncAt) || 0;
      state.lastScanAt = Number(parsed.lastScanAt) || 0;
      state.lastError = parsed.lastError ? String(parsed.lastError) : null;
    }
    if (!F.isValidDeviceId(state.deviceId)) state.deviceId = this.makeDeviceId();
    this.state = state;
    // 首次运行或文件损坏：把新生成的 deviceId 落盘，后续修订才有稳定来源标识
    if (!parsed) {
      try { await this.saveState(); }
      catch (e) { this._debug('initial state write failed: ' + e); }
    }
    return state;
  },

  /** 串行写状态文件；写入失败返回 false（不抛错，调用方按 lastError 提示）。 */
  saveState() {
    if (!this.state) return Promise.resolve(false);
    let text;
    try {
      const copy = Object.assign({}, this.state, { version: this.STATE_VERSION });
      text = JSON.stringify(copy);
    }
    catch (e) {
      this._debug('state serialize failed: ' + e);
      return Promise.resolve(false);
    }
    const run = async () => {
      await Zotero.File.putContentsAsync(this.statePath(), text);
      return true;
    };
    const prev = this._writeQueue || Promise.resolve();
    const task = prev.then(run, run).catch(e => {
      this._debug('state write failed: ' + e);
      return false;
    });
    this._writeQueue = task.then(() => {}, () => {});
    return task;
  },

  /* ---------------- 专用分类 ---------------- */

  _liveCollectionByName(libID) {
    try {
      const list = Zotero.Collections.getByLibrary(libID, true, false) || [];
      for (const col of list) {
        if (col && !col.deleted && col.name === this.COLLECTION_NAME) return col;
      }
    }
    catch (e) {
      this._debug('getByLibrary failed: ' + e);
    }
    return null;
  },

  _collectionByKey(libID, key) {
    if (!key) return null;
    try {
      const col = typeof Zotero.Collections.getByLibraryAndKey === 'function'
        ? Zotero.Collections.getByLibraryAndKey(libID, key)
        : null;
      if (col && !col.deleted) return col;
    }
    catch (e) { /* 找不到就按名字再找 */ }
    return null;
  },

  /**
   * 确保专用分类存在并同步到状态。
   * 优先用状态里记的 key 定位（用户改名也能找回来）；找不到再按名字找存活的；
   * 都没有就新建。状态里原本记着分类、现在却找不到 → 视为被删后重建（recreated=true），
   * 编排层会据此把本地 relations 重新全量写回。
   */
  async ensureCollection() {
    const state = await this.loadState();
    const libID = this.getLibraryID();
    if (!libID) throw new Error('无法定位 Zotero 个人文库，同步未启动');
    const hadKnown = !!(state.collectionKey || state.collectionID);
    let col = this._collectionByKey(libID, state.collectionKey);
    const foundByKey = !!col;
    if (!col) col = this._liveCollectionByName(libID);
    let created = false;
    if (!col) {
      col = new Zotero.Collection();
      col.libraryID = libID;
      col.name = this.COLLECTION_NAME;
      await col.saveTx();
      created = true;
      this._debug('collection created id=' + col.id + ' key=' + col.key);
    }
    const recreated = hadKnown && !foundByKey;
    const changed = state.collectionID !== col.id || state.collectionKey !== col.key || state.libraryID !== libID;
    state.libraryID = libID;
    state.collectionID = col.id;
    state.collectionKey = col.key;
    if (changed) await this.saveState();
    return { collection: col, created, recreated };
  },

  /** 同步分类的合集 id（供总览/身份索引做防御性排除）；未初始化时按名字查一次。 */
  async collectionID() {
    const state = this.state;
    if (state && state.collectionID) return state.collectionID;
    const libID = this.getLibraryID();
    const col = libID ? this._liveCollectionByName(libID) : null;
    return col ? col.id : null;
  },

  /**
   * 列出同步分类里的存活笔记。
   * 走 collectionItems 直查（只取 id），避免 getChildItems 对未加载集合数据的依赖；
   * DB 查询不可用（单测桩等）时退回 Collection.getChildItems。
   */
  async listCollectionNotes(colID) {
    if (!colID) return [];
    let ids = null;
    try {
      if (Zotero.DB && typeof Zotero.DB.columnQueryAsync === 'function') {
        ids = await Zotero.DB.columnQueryAsync(
          'SELECT itemID FROM collectionItems WHERE collectionID=?', [colID]);
      }
    }
    catch (e) {
      ids = null;
    }
    if (!ids) {
      try {
        const col = Zotero.Collections.get(colID);
        if (col) {
          if (typeof col.reload === 'function') {
            try { await col.reload(['childItems']); }
            catch (e) { /* 已加载则忽略 */ }
          }
          if (typeof col.getChildItems === 'function') ids = col.getChildItems(true, false);
        }
      }
      catch (e) {
        ids = null;
      }
    }
    if (!ids || !ids.length) return [];
    let items = null;
    try {
      if (typeof Zotero.Items.getAsync === 'function') items = await Zotero.Items.getAsync(ids);
    }
    catch (e) { items = null; }
    if (!items) {
      items = [];
      for (const id of ids) {
        try {
          const it = Zotero.Items.get(id);
          if (it) items.push(it);
        }
        catch (e) { /* 单个取不到不影响其它 */ }
      }
    }
    if (!Array.isArray(items)) items = items ? [items] : [];
    const out = [];
    for (const it of items) {
      if (!it || it.deleted) continue;
      try {
        if (typeof it.isNote === 'function' ? it.isNote() : it.itemType === 'note') out.push(it);
      }
      catch (e) { /* 非笔记跳过 */ }
    }
    return out;
  },

  /**
   * 扫描分类并分组：
   *   普通笔记 / 未知格式（out.unknown 计数，不动它们）
   *   条目分片 → 按 (key, sha, deviceId, updatedAt, total) 归为一次修订，逐修订 decodeEntry
   *   墓碑 → 按 key 归组
   * 返回 { totalNotes, entries: { key: { key, revisions: [{ updatedAt, deviceId, sha, total,
   *        noteIDs, noteKeys, decoded }] } }, tombstones: { key: [{ noteID, noteKey, updatedAt, deviceId }] },
   *        unknown, corrupt: [{ key, noteKeys, errors }] }。
   * 校验失败的修订仍留在 revisions 里（decoded.ok=false）并计入 corrupt，由编排层忽略并提示。
   */
  async scanCollection(colID) {
    const F = this._format();
    const notes = await this.listCollectionNotes(colID);
    const out = {
      totalNotes: notes.length,
      entries: {},
      tombstones: {},
      unknown: 0,
      corrupt: []
    };
    const groupsByKey = new Map();
    const seenNoteKeys = new Set();
    for (const note of notes) {
      let html = '';
      try { html = String(note.getNote() || ''); }
      catch (e) { continue; }
      if (seenNoteKeys.has(note.key)) continue;
      seenNoteKeys.add(note.key);
      const parsed = F.parseNote(html);
      if (!parsed) {
        out.unknown++;
        continue;
      }
      if (parsed.kind === 'tomb') {
        const list = out.tombstones[parsed.key] || (out.tombstones[parsed.key] = []);
        list.push({
          noteID: note.id,
          noteKey: note.key,
          updatedAt: parsed.updatedAt,
          deviceId: parsed.deviceId
        });
        continue;
      }
      const revID = parsed.sha + '|' + parsed.deviceId + '|' + parsed.updatedAt + '|' + parsed.total;
      let byKey = groupsByKey.get(parsed.key);
      if (!byKey) {
        byKey = new Map();
        groupsByKey.set(parsed.key, byKey);
      }
      let g = byKey.get(revID);
      if (!g) {
        g = {
          key: parsed.key,
          updatedAt: parsed.updatedAt,
          deviceId: parsed.deviceId,
          sha: parsed.sha,
          total: parsed.total,
          notes: [],
          htmls: []
        };
        byKey.set(revID, g);
      }
      g.notes.push({ noteID: note.id, noteKey: note.key, part: parsed.part });
      g.htmls.push(html);
    }
    for (const [key, byKey] of groupsByKey) {
      const revisions = [];
      for (const g of byKey.values()) {
        g.notes.sort((a, b) => a.part - b.part);
        let decoded = null;
        try { decoded = F.decodeEntry(g.htmls); }
        catch (e) { decoded = { ok: false, errors: [String((e && e.message) || e)], payload: null }; }
        const rev = {
          updatedAt: g.updatedAt,
          deviceId: g.deviceId,
          sha: g.sha,
          total: g.total,
          noteIDs: g.notes.map(n => n.noteID),
          noteKeys: g.notes.map(n => n.noteKey),
          decoded
        };
        if (!decoded || !decoded.ok) {
          out.corrupt.push({
            key,
            noteIDs: rev.noteIDs.slice(),
            noteKeys: rev.noteKeys.slice(),
            errors: (decoded && Array.isArray(decoded.errors)) ? decoded.errors.slice() : ['校验失败']
          });
        }
        revisions.push(rev);
      }
      out.entries[key] = { key, revisions };
    }
    for (const key of Object.keys(out.tombstones)) {
      out.tombstones[key].sort((a, b) => {
        if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
        return String(a.deviceId).localeCompare(String(b.deviceId));
      });
    }
    return out;
  },

  /* ---------------- 笔记写入 ---------------- */

  /**
   * 新建一条同步笔记并放进专用分类。只新建、不修改已有笔记（只增不改）。
   * 保存后不调用 Runner.sync()：Zotero 会在保存后自行排期自动同步。
   */
  async createNote(html, colID) {
    const libID = this.getLibraryID();
    if (!libID) throw new Error('无法定位 Zotero 个人文库，不能写同步笔记');
    const note = new Zotero.Item('note');
    note.libraryID = libID;
    note.setNote(html);
    note.setCollections([colID]);
    await note.saveTx();
    return note;
  },

  /** 依次新建多条分片笔记；中途失败把已建出来的移入回收站，避免留下半截修订。 */
  async createNotes(htmls, colID) {
    const created = [];
    try {
      for (const html of htmls) {
        created.push(await this.createNote(html, colID));
      }
      return created;
    }
    catch (e) {
      if (created.length) {
        try { await this.trashNotes(created.map(n => n.id)); }
        catch (e2) { this._debug('rollback partial notes failed: ' + e2); }
      }
      throw e;
    }
  },

  /** 把若干笔记移入回收站（Zotero 同步会把删除状态同步到其它设备）。 */
  async trashNotes(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).filter(id => Number.isInteger(id) && id > 0);
    if (!list.length) return 0;
    const alive = [];
    const seen = new Set();
    for (const id of list) {
      if (seen.has(id)) continue;
      seen.add(id);
      let it = null;
      try { it = Zotero.Items.get(id); }
      catch (e) { it = null; }
      if (it && !it.deleted) alive.push(id);
    }
    if (!alive.length) return 0;
    try {
      if (typeof Zotero.Items.trashTx === 'function') {
        await Zotero.Items.trashTx(alive);
      }
      else {
        for (const id of alive) {
          const it = Zotero.Items.get(id);
          if (!it) continue;
          it.deleted = true;
          await it.saveTx();
        }
      }
    }
    catch (e) {
      this._debug('trashNotes failed: ' + e);
      throw e;
    }
    return alive.length;
  },

  /** 轻量笔记引用（只留 id/key，不把 Zotero.Item 存进状态或返回给界面）。 */
  noteRefs(notes) {
    return (notes || []).map(n => ({ id: n.id, key: n.key }));
  }
};
