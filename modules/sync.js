/**
 * 云端同步 · 编排层（生命周期、脏标记、防抖、Notifier 拉取、合并落盘与状态）
 *
 * 数据流（详见 docs/specs/cloud-sync.md §3）：
 *   relations.saveForItem / markMatched / removeForItem 成功后调 onLocalChange(localKey, deleted)
 *     → 记脏 + 防抖 → syncNow()
 *   syncNow = 扫描同步分类 → pull（远端修订/墓碑经 sync-merge 合入 relations.json）
 *           → 计算上传计划（与状态文件里的 sha/rev/笔记是否存活比对）→ 分批写新修订 + 退旧
 *   Zotero.Notifier 的 item 事件（add/modify/trash/delete，仅限同步分类里的笔记）→ 防抖 pull
 *
 * 硬规矩：
 *   1. **不调用 Zotero.Sync.Runner.sync()**：本机验证发现文件同步（WebDAV）故障会卡住 Runner
 *      串行队列，而数据同步其实已完成；写路径只保存对象，交给 Zotero 自己的自动同步。
 *   2. 只增不改：每次更新新建修订笔记再退旧（store.createNotes + trashNotes），不原地改旧笔记。
 *   3. 合并远端改动时用 _applyingRemote 隔离，避免被当成新的本地修改再推回去（回声抑制）；
 *      即便没有标记，状态里记录的 (rev, sha, deviceId, noteKeys) 也让自回声在 pull 里判 noop。
 *   4. 未知格式 / 校验失败的同步笔记一律不动，只在状态里记 warning 给界面提示。
 *   5. 群组库 v1 不同步：只处理个人文库（u:<userID>:<itemKey>）。
 *   6. 写盘/合并失败自动重试：指数退避（RETRY_BASE_MS 起翻倍、封顶 RETRY_MAX_MS、最多
 *      RETRY_MAX_ATTEMPTS 次）；账号/模块类不可重试错误不排期；成功或停用即重置。
 */
var ZoteroGraphSync = {
  PREF_ENABLED: 'extensions.zotero-graph.syncEnabled',
  PREF_DEBOUNCE: 'extensions.zotero-graph.syncDebounceMs',
  DEBOUNCE_MS: 1500,
  PULL_DEBOUNCE_MS: 800,
  BATCH_SIZE: 30,
  RETRY_BASE_MS: 5000,
  RETRY_MAX_MS: 60000,
  RETRY_MAX_ATTEMPTS: 5,
  NOTIFY_TOPIC: 'zotero-graph:sync-status',
  STORE_ID: 'zoterograph-sync',

  enabled: false,
  _initialized: false,
  _initPromise: null,
  _store: null,
  _queue: Promise.resolve(),
  _timer: null,
  _timerKind: null,
  _retryTimer: null,
  _retryAttempt: 0,
  _retryAt: 0,
  _observer: null,
  _observerID: null,
  _listeners: [],
  _dirtyKeys: new Set(),
  _knownNoteIDs: new Set(),
  _applyingRemote: false,
  _lastScan: null,
  _pending: { entries: 0, tombstones: 0 },
  _status: {
    state: 'disabled',
    error: null,
    warning: null,
    progress: { done: 0, total: 0 },
    corruptCount: 0,
    unknownNotes: 0
  },

  /* ---------------- 依赖/偏好小工具 ---------------- */

  _debug(msg) {
    try { Zotero.debug('Zotero Graph Links Sync: ' + msg); }
    catch (e) { /* 宿主日志不可用时静默 */ }
  },

  _storeObj() {
    if (this._store) return this._store;
    if (typeof ZoteroGraphSyncStore !== 'undefined' && ZoteroGraphSyncStore) {
      this._store = ZoteroGraphSyncStore;
      return this._store;
    }
    return null;
  },

  _storeObjSafe() {
    try { return this._storeObj(); }
    catch (e) { return null; }
  },

  _formatObj() {
    if (typeof ZoteroGraphSyncFormat === 'undefined' || !ZoteroGraphSyncFormat) {
      throw new Error('ZoteroGraphSyncFormat 未加载，云端同步不可用');
    }
    return ZoteroGraphSyncFormat;
  },

  _mergeObj() {
    if (typeof ZoteroGraphSyncMerge === 'undefined' || !ZoteroGraphSyncMerge) {
      throw new Error('ZoteroGraphSyncMerge 未加载，云端同步不可用');
    }
    return ZoteroGraphSyncMerge;
  },

  _relationsObj() {
    if (typeof ZoteroGraphRelations === 'undefined' || !ZoteroGraphRelations) {
      throw new Error('ZoteroGraphRelations 未加载，云端同步不可用');
    }
    return ZoteroGraphRelations;
  },

  _getPref(name, fallback) {
    try {
      const v = Zotero.Prefs.get(name, true);
      return v === undefined ? fallback : v;
    }
    catch (e) { return fallback; }
  },

  _setPref(name, value) {
    try { Zotero.Prefs.set(name, value, true); }
    catch (e) { this._debug('Prefs.set failed ' + name + ': ' + e); }
  },

  debounceMs() {
    const n = Number(this._getPref(this.PREF_DEBOUNCE, this.DEBOUNCE_MS));
    if (Number.isFinite(n) && n >= 0) return Math.min(60000, Math.floor(n));
    return this.DEBOUNCE_MS;
  },

  /** 本地键 `<libraryID>-<itemKey>` 拆解；非法返回 null。 */
  _splitLocalKey(localKey) {
    if (typeof localKey !== 'string') return null;
    const idx = localKey.indexOf('-');
    if (idx <= 0 || idx === localKey.length - 1) return null;
    const lib = Number(localKey.slice(0, idx));
    const itemKey = localKey.slice(idx + 1);
    if (!Number.isInteger(lib) || lib <= 0 || !itemKey) return null;
    return { libraryID: lib, itemKey };
  },

  _rememberNoteIDs() {
    const store = this._storeObjSafe();
    const state = store && store.state;
    const set = new Set();
    if (state) {
      for (const rec of Object.values(state.entries || {})) {
        for (const id of (rec && rec.noteIDs) || []) {
          if (Number.isInteger(id)) set.add(id);
        }
      }
      for (const rec of Object.values(state.tombstones || {})) {
        for (const id of (rec && rec.noteIDs) || []) {
          if (Number.isInteger(id)) set.add(id);
        }
      }
    }
    this._knownNoteIDs = set;
  },

  /* ---------------- 生命周期 ---------------- */

  /**
   * 启动入口（main.js init 里以 { autoStart: true } 调用；设置页/启用时也会按需调用）。
   * 只读偏好 syncEnabled 与状态文件：已开启则注册 Notifier 并在后台跑一轮同步；
   * 任何失败都写进状态，不抛出。
   */
  init(opts) {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._init(opts || {}).catch(e => {
      this._setError(e);
      return this.getStatus();
    }).then(status => {
      this._initialized = true;
      return status;
    });
    return this._initPromise;
  },

  async _init(opts) {
    const store = this._storeObj();
    if (!store) throw new Error('同步存储模块未加载');
    await store.loadState();
    await this._relationsObj().init();
    this._rememberNoteIDs();
    const wantEnabled = !!this._getPref(this.PREF_ENABLED, false);
    if (!wantEnabled) {
      this.enabled = false;
      this._resetRetry();
      this._status.state = 'disabled';
      this._notify();
      return this.getStatus();
    }
    try {
      await this._startEnabled({ autoStart: !!(opts && opts.autoStart) });
    }
    catch (e) {
      this.enabled = false;
      this._unregisterObserver();
      this._setPref(this.PREF_ENABLED, false);
      throw e;
    }
    return this.getStatus();
  },

  _validateAccount() {
    const store = this._storeObj();
    const userID = store.getUserID();
    const fail = msg => {
      const err = new Error(msg);
      err.nonRetryable = true;
      return err;
    };
    if (!userID) {
      throw fail('未登录 Zotero 账号：请先在 Zotero 设置里登录并开启数据同步，再启用云端同步');
    }
    const libID = store.getLibraryID();
    if (!libID) throw fail('无法定位 Zotero 个人文库，云端同步未启动');
    const state = store.state;
    if (state.userID && Number(state.userID) !== Number(userID)) {
      throw fail('Zotero 账号已更换（原 ' + state.userID + '，当前 ' + userID
        + '），为避免两台账号的数据混写已停止同步；请确认后清理同步状态再重新开启');
    }
    return { userID, libID, state };
  },

  async _startEnabled(opts) {
    const store = this._storeObj();
    const { userID, libID, state } = this._validateAccount();
    state.userID = userID;
    state.libraryID = libID;
    this.enabled = true;
    this._registerObserver();
    await store.ensureCollection();
    await store.saveState();
    this._resetRetry();
    this._setState('idle');
    this._status.error = null;
    this._notify();
    this._kickSync();
  },

  /** 后台跑一轮同步（不阻塞调用方）；失败只记状态。 */
  _kickSync() {
    if (!this.enabled) return;
    const p = this.syncNow({ trigger: 'startup' });
    if (p && typeof p.catch === 'function') {
      p.catch(e => this._setError(e));
    }
  },

  /**
   * 打开开关。校验账号、确保专用分类已建出来，然后在后台启动首轮全量/增量同步。
   * 校验或建分类失败时回滚开关并抛出可读错误（设置页直接展示 message）。
   */
  async enable() {
    if (!this._storeObj()) throw new Error('同步存储模块未加载');
    if (!this._initPromise) await this.init({ autoStart: false });
    if (this.enabled) return this.getStatus();
    try {
      this._setPref(this.PREF_ENABLED, true);
      await this._startEnabled({ autoStart: true });
      return this.getStatus();
    }
    catch (e) {
      this.enabled = false;
      this._clearTimer();
      this._unregisterObserver();
      this._dirtyKeys.clear();
      this._setPref(this.PREF_ENABLED, false);
      this._status.error = String((e && e.message) || e);
      this._status.state = 'disabled';
      this._notify();
      throw e;
    }
  },

  /** 关闭开关：停写、停观察；专用分类与同步笔记原样保留（回退不删数据）。 */
  disable() {
    this.enabled = false;
    this._clearTimer();
    this._resetRetry();
    this._unregisterObserver();
    this._dirtyKeys.clear();
    this._pending = { entries: 0, tombstones: 0 };
    this._setPref(this.PREF_ENABLED, false);
    this._status.state = 'disabled';
    this._status.error = null;
    this._status.progress = { done: 0, total: 0 };
    this._notify();
    return this.getStatus();
  },

  /** 插件卸载/关闭时收尾（不改偏好，保留下一次启动的启用状态）。 */
  shutdown() {
    this._clearTimer();
    this._resetRetry();
    this._unregisterObserver();
    this.enabled = false;
  },

  /* ---------------- Notifier 观察 ---------------- */

  _registerObserver() {
    if (this._observerID) return;
    try {
      if (typeof Zotero.Notifier === 'undefined' || !Zotero.Notifier.registerObserver) return;
      this._observer = {
        notify: (event, type, ids, extraData) => {
          try { this._onNotify(event, type, ids, extraData); }
          catch (e) { this._debug('observer failed: ' + e); }
        }
      };
      this._observerID = Zotero.Notifier.registerObserver(this._observer, ['item'], this.STORE_ID);
    }
    catch (e) {
      this._debug('registerObserver failed: ' + e);
      this._observer = null;
      this._observerID = null;
    }
  },

  _unregisterObserver() {
    if (!this._observerID) { this._observer = null; return; }
    try { Zotero.Notifier.unregisterObserver(this._observerID); }
    catch (e) { this._debug('unregisterObserver failed: ' + e); }
    this._observerID = null;
    this._observer = null;
  },

  /**
   * 只对「同步分类里的笔记」事件做响应；自己的写入事件随后也会排一次 pull，
   * 那时状态里的 (rev, sha, deviceId, noteKeys) 与扫描结果一致 → 判 noop，不会回写。
   */
  _onNotify(event, type, ids, extraData) {
    if (!this.enabled || type !== 'item') return;
    if (this._applyingRemote) return;
    if (event !== 'add' && event !== 'modify' && event !== 'trash' && event !== 'delete') return;
    const store = this._storeObjSafe();
    const colID = store && store.state ? store.state.collectionID : null;
    if (!colID) return;
    let hit = false;
    for (const id of (ids || [])) {
      if (event === 'trash' || event === 'delete') {
        if (this._knownNoteIDs.has(id)) { hit = true; break; }
      }
      let it = null;
      try { it = Zotero.Items.get(id); }
      catch (e) { it = null; }
      if (!it) continue;
      try {
        const isNote = typeof it.isNote === 'function' ? it.isNote() : it.itemType === 'note';
        if (!isNote) continue;
        const cols = typeof it.getCollections === 'function' ? (it.getCollections() || []) : [];
        if (cols.indexOf(colID) !== -1) { hit = true; break; }
      }
      catch (e) { /* 忽略单个条目读取失败 */ }
    }
    if (!hit) return;
    this._schedule(this.PULL_DEBOUNCE_MS, 'pull');
  },

  /* ---------------- 防抖与调度 ---------------- */

  _clearTimer() {
    if (this._timer) {
      try { clearTimeout(this._timer); }
      catch (e) { /* 忽略 */ }
    }
    this._timer = null;
    this._timerKind = null;
  },

  _schedule(ms, kind) {
    if (!this.enabled) return;
    this._clearTimer();
    this._timerKind = kind || 'upload';
    try {
      this._timer = setTimeout(() => {
        this._timer = null;
        this._timerKind = null;
        if (!this.enabled) return;
        const p = this.syncNow({ trigger: kind || 'timer' });
        if (p && typeof p.catch === 'function') p.catch(e => this._setError(e));
      }, Math.max(0, Number(ms) || 0));
    }
    catch (e) {
      this._timer = null;
    }
  },

  /* ---------------- 失败重试与退避 ---------------- */

  /** 第 attempt 次重试前的等待（1 起）：base、2×base、4×base…封顶 max。 */
  _retryDelayFor(attempt) {
    const n = Math.max(1, Math.floor(Number(attempt) || 1));
    const base = Number(this.RETRY_BASE_MS) > 0 ? Number(this.RETRY_BASE_MS) : 5000;
    const max = Number(this.RETRY_MAX_MS) > 0 ? Number(this.RETRY_MAX_MS) : 60000;
    return Math.min(max, Math.round(base * Math.pow(2, n - 1)));
  },

  _clearRetryTimer() {
    if (this._retryTimer) {
      try { clearTimeout(this._retryTimer); }
      catch (e) { /* 忽略 */ }
    }
    this._retryTimer = null;
  },

  _resetRetry() {
    this._clearRetryTimer();
    this._retryAttempt = 0;
    this._retryAt = 0;
  },

  /**
   * 账号/模块/状态类错误重试也不会好（换账号、未登录、模块没加载、功能停用），
   * 只在错误对象上标 nonRetryable 或消息命中这些关键字时直接放弃重试；
   * 其余（写笔记/合并/写盘失败）都当作可恢复的临时错误。
   */
  _isRetryable(error) {
    if (!error) return true;
    if (error.nonRetryable) return false;
    const msg = String((error && error.message) || error || '');
    if (!msg) return true;
    if (/账号已更换|未登录 Zotero 账号|无法定位 Zotero 个人文库|未加载|未启用/.test(msg)) return false;
    return true;
  },

  /** 失败后排下一次重试；返回是否已排期。成功/停用时由 _resetRetry 清空。 */
  _scheduleRetry(error) {
    if (!this.enabled) return false;
    if (!this._isRetryable(error)) {
      this._resetRetry();
      return false;
    }
    const maxAttempts = Math.max(1, Math.floor(Number(this.RETRY_MAX_ATTEMPTS) || 5));
    if (this._retryAttempt >= maxAttempts) {
      this._retryAt = 0;
      this._debug('retry exhausted after ' + this._retryAttempt + ' attempts');
      return false;
    }
    this._retryAttempt++;
    const delay = this._retryDelayFor(this._retryAttempt);
    this._clearRetryTimer();
    this._retryAt = Date.now() + delay;
    this._debug('retry #' + this._retryAttempt + ' in ' + delay + 'ms: ' + String((error && error.message) || error));
    try {
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        this._retryAt = 0;
        if (!this.enabled) return;
        const p = this.syncNow({ trigger: 'retry', retryAttempt: this._retryAttempt });
        if (p && typeof p.catch === 'function') p.catch(e => this._setError(e));
      }, delay);
    }
    catch (e) {
      this._retryTimer = null;
      this._retryAt = 0;
      return false;
    }
    return true;
  },

  /**
   * relations.js 在 saveForItem / markMatched / removeForItem 成功后调用。
   * 未启用、或正在把远端改动落盘时直接忽略（回声抑制）。
   */
  onLocalChange(localKey, deleted) {
    if (!this.enabled || this._applyingRemote) return;
    const store = this._storeObjSafe();
    if (!store) return;
    const info = this._splitLocalKey(localKey);
    if (!info) return;
    const libID = store.getLibraryID();
    if (!libID || info.libraryID !== libID) return; // 群组库 v1 不同步
    const state = store.state || {};
    const userID = state.userID || store.getUserID();
    if (!userID) return;
    const F = this._formatObj();
    let pkey;
    try { pkey = F.makeKey('u', userID, info.itemKey); }
    catch (e) { return; }
    this._dirtyKeys.add(pkey);
    this._pending.entries = Math.max(this._pending.entries, this._dirtyKeys.size);
    this._notify();
    this._schedule(this.debounceMs(), 'upload');
  },

  /* ---------------- 状态与通知 ---------------- */

  _setState(state) {
    this._status.state = state;
  },

  _setError(error) {
    const msg = String((error && error.message) || error || '未知错误');
    this._status.error = msg;
    this._status.state = 'error';
    const store = this._storeObjSafe();
    if (store && store.state) {
      store.state.lastError = msg;
      try { store.saveState(); }
      catch (e) { /* 状态落盘失败不覆盖主错误 */ }
    }
    this._debug('error: ' + msg);
    this._notify();
  },

  _notify() {
    for (const fn of this._listeners.slice()) {
      try { fn(this.getStatus()); }
      catch (e) { this._debug('listener failed: ' + e); }
    }
    try {
      if (typeof Services !== 'undefined' && Services.obs && Services.obs.notifyObservers) {
        Services.obs.notifyObservers(null, this.NOTIFY_TOPIC, '');
      }
    }
    catch (e) { /* 通知失败不影响主流程 */ }
  },

  /** 订阅状态变化（返回取消订阅函数）；设置页、图谱窗口徽标用它刷新。 */
  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    this._listeners.push(fn);
    return () => this.unsubscribe(fn);
  },

  unsubscribe(fn) {
    this._listeners = this._listeners.filter(f => f !== fn);
  },

  /** 同步分类 id（总览/身份索引做防御性排除用）。 */
  getSyncCollectionID() {
    const store = this._storeObjSafe();
    if (store) {
      const st = store.state;
      if (st && st.collectionID) return st.collectionID;
      try {
        const libID = store.getLibraryID();
        if (libID && typeof Zotero !== 'undefined' && Zotero.Collections && Zotero.Collections.getByLibrary) {
          const list = Zotero.Collections.getByLibrary(libID, true, false) || [];
          for (const col of list) {
            if (col && !col.deleted && col.name === store.COLLECTION_NAME) return col.id;
          }
        }
      }
      catch (e) { /* 查询失败当作没有 */ }
    }
    return null;
  },

  /** 给界面用的状态快照（便宜：只读缓存与状态文件，不重新投影全量）。 */
  getStatus() {
    const store = this._storeObjSafe();
    const state = store && store.state ? store.state : null;
    let localEntries = 0;
    let libID = 0;
    try { libID = store ? store.getLibraryID() : 0; } catch (e) { libID = 0; }
    try {
      const rel = this._relationsObj();
      const items = (rel && rel.data && rel.data.items) || {};
      for (const key of Object.keys(items)) {
        const info = this._splitLocalKey(key);
        if (info && libID && info.libraryID === libID) localEntries++;
      }
    }
    catch (e) { /* relations 未加载时保持 0 */ }
    const entries = state ? state.entries || {} : {};
    const tombstones = state ? state.tombstones || {} : {};
    let userID = null;
    try { userID = state && state.userID ? state.userID : (store ? store.getUserID() : null); }
    catch (e) { userID = null; }
    return {
      enabled: !!this.enabled,
      state: this._status.state,
      error: this._status.error || null,
      warning: this._status.warning || null,
      userID: userID || null,
      deviceId: state ? state.deviceId : '',
      collectionName: store ? store.COLLECTION_NAME : '',
      collectionID: state ? state.collectionID : null,
      collectionKey: state ? state.collectionKey : null,
      localEntries,
      syncedEntries: Object.keys(entries).length,
      tombstoneEntries: Object.keys(tombstones).length,
      pendingUpload: this._pending.entries,
      pendingDelete: this._pending.tombstones,
      progress: { done: this._status.progress.done || 0, total: this._status.progress.total || 0 },
      corruptCount: this._status.corruptCount || 0,
      unknownNotes: this._status.unknownNotes || 0,
      lastSyncAt: state ? Number(state.lastSyncAt) || 0 : 0,
      lastScanAt: state ? Number(state.lastScanAt) || 0 : 0,
      retryAttempt: this._retryAttempt || 0,
      nextRetryAt: this._retryAt || 0
    };
  },

  /**
   * 单个条目的同步状态（只读提示用）：disabled / unsupported（非个人文库）/
   * none（本地无记录）/ pending（未上传或本地已更新）/ synced（已上传且无新改动）。
   */
  getEntryStatus(localKey) {
    if (!this.enabled) return { enabled: false, state: 'disabled', label: '' };
    const store = this._storeObjSafe();
    const info = this._splitLocalKey(localKey);
    if (!store || !info) return { enabled: true, state: 'none', label: '' };
    const libID = store.getLibraryID();
    if (info.libraryID !== libID) return { enabled: true, state: 'unsupported', label: '' };
    let entry = null;
    try {
      const rel = this._relationsObj();
      entry = rel && rel.data && rel.data.items ? rel.data.items[localKey] || null : null;
    }
    catch (e) { entry = null; }
    if (!entry) return { enabled: true, state: 'none', label: '' };
    const state = store.state || {};
    const userID = state.userID || store.getUserID();
    let pkey = '';
    try { pkey = this._formatObj().makeKey('u', userID, info.itemKey); }
    catch (e) { return { enabled: true, state: 'pending', label: '' }; }
    const rec = (state.entries || {})[pkey];
    if (rec && Number(rec.rev) === Number(entry.updatedAt) && rec.sha) {
      return { enabled: true, state: 'synced', rev: rec.rev, label: '' };
    }
    return { enabled: true, state: 'pending', rev: entry.updatedAt, label: '' };
  },

  /* ---------------- 主流程 ---------------- */

  /**
   * 跑一轮同步：扫描 → 拉取合并 → 上传计划（增量/全量）→ 收尾。
   * 串行排队：并发调用（防抖定时器 + 手动按钮 + 启动 + 重试）不会交错写同一批笔记。
   * 返回 { ok, uploaded, tombstones, merged, status }；失败不抛，写进 status.error 并按退避排重试。
   */
  syncNow(opts) {
    const o = opts || {};
    if (!this.enabled) {
      return Promise.resolve({ ok: false, reason: 'disabled', status: this.getStatus() });
    }
    // 新的一轮开始（手动/防抖/重试）：先撤掉尚未触发的重试定时器；失败会在 catch 里重排
    this._clearRetryTimer();
    this._retryAt = 0;
    const run = () => this._syncNowRun(o);
    const task = this._queue.then(run, run);
    this._queue = task.then(() => {}, () => {});
    return task.then(res => {
      if (res && res.ok) this._resetRetry();
      return res;
    }, e => {
      this._setError(e);
      if (this.enabled) this._scheduleRetry(e);
      this._notify();
      return { ok: false, error: this._status.error, status: this.getStatus() };
    });
  },

  async _syncNowRun(opts) {
    this._clearTimer();
    const store = this._storeObj();
    const rel = this._relationsObj();
    const { userID } = this._validateAccount();
    await rel.init();
    const ens = await store.ensureCollection();
    const col = ens.collection;
    let scan = await store.scanCollection(col.id);
    this._lastScan = scan;
    this._rememberNoteIDs();
    const merged = await this._pullScan(scan, { userID, colID: col.id });
    // 上传计划必须基于拉取后的本地视图与状态：pull 可能采纳了远端修订或删除了本地条目
    const plan = this._buildPlan(scan, { userID, colID: col.id });
    this._pending = { entries: plan.entries.length, tombstones: plan.tombstones.length };
    if (!plan.entries.length && !plan.tombstones.length) {
      store.state.lastSyncAt = Date.now();
      store.state.lastScanAt = Date.now();
      store.state.lastError = null;
      await store.saveState();
      this._status.progress = { done: 0, total: 0 };
      this._status.error = null;
      this._setState('idle');
      this._notify();
      return { ok: true, uploaded: 0, tombstones: 0, merged: merged.count, status: this.getStatus() };
    }
    const total = plan.entries.length + plan.tombstones.length;
    this._status.progress = { done: 0, total };
    this._setState('uploading');
    this._notify();
    let uploaded = 0;
    let tombstoned = 0;
    let done = 0;
    let failed = false;
    const flushState = async () => {
      store.state.libraryID = store.getLibraryID();
      store.state.userID = userID;
      store.state.lastError = null;
      this._rememberNoteIDs();
      await store.saveState();
    };
    try {
      for (const item of plan.entries) {
        if (!this.enabled) break;
        await this._uploadEntry(item, scan, col.id);
        uploaded++;
        done++;
        this._status.progress = { done, total };
        if (done % this.BATCH_SIZE === 0) {
          await flushState();
          this._notify();
          await this._yield();
        }
      }
      for (const item of plan.tombstones) {
        if (!this.enabled) break;
        await this._uploadTombstone(item, scan, col.id);
        tombstoned++;
        done++;
        this._status.progress = { done, total };
        if (done % this.BATCH_SIZE === 0) {
          await flushState();
          this._notify();
          await this._yield();
        }
      }
    }
    catch (e) {
      failed = true;
      throw e;
    }
    finally {
      store.state.libraryID = store.getLibraryID();
      store.state.lastSyncAt = Date.now();
      store.state.lastScanAt = Date.now();
      store.state.lastError = null;
      this._rememberNoteIDs();
      await store.saveState();
      if (this.enabled) {
        // 部分失败时保留剩余条数（next 次重试接着传），全部完成才清零
        this._pending = {
          entries: Math.max(0, plan.entries.length - uploaded),
          tombstones: Math.max(0, plan.tombstones.length - tombstoned)
        };
      }
      this._status.progress = { done: 0, total: 0 };
      if (this.enabled && !failed) {
        this._status.error = null;
        this._setState('idle');
      }
      this._notify();
    }
    return { ok: true, uploaded, tombstones: tombstoned, merged: merged.count, status: this.getStatus() };
  },

  _yield() {
    return new Promise(resolve => {
      try { setTimeout(resolve, 0); }
      catch (e) { resolve(); }
    });
  },

  /** 本次扫描里校验失败的同步笔记 id 集合（清理旧修订时必须避开） */
  _corruptNoteIDs(scan) {
    const set = new Set();
    for (const c of ((scan && scan.corrupt) || [])) {
      for (const id of (c.noteIDs || [])) if (Number.isInteger(id)) set.add(id);
    }
    return set;
  },

  /** 条目 → 同步载荷投影 + 规范 JSON 的 sha256（上传计划与同刻决胜共用同一口径）。 */
  _projectEntryForSync(entry) {
    const F = this._formatObj();
    const table = {};
    for (const r of (entry.records || [])) {
      const id = r && r.paperId ? String(r.paperId) : '';
      if (!id || table[id]) continue;
      const meta = {};
      for (const field of F.PAPER_FIELDS) {
        if (r[field] !== undefined) meta[field] = r[field];
      }
      table[id] = meta;
    }
    const payload = F.projectEntry(entry, table);
    return { payload, sha: F.sha256Hex(JSON.stringify(payload)) };
  },

  /**
   * 计算上传计划（不写盘）。逐条与同步状态比对：
   *   - 条目：投影 JSON 的 (updatedAt, sha) 与状态一致、且状态记的笔记都还存活 → 视为已同步；
   *     否则要写新修订（新建 / 内容变化 / 笔记被用户删掉或分类被清空后的补写）。
   *   - 墓碑：本地 removed 时间戳比同步状态里的墓碑新、或墓碑笔记已不在 → 补写墓碑。
   * 也用于设置页/测试查询 pending 数量。
   */
  _buildPlan(scan, ctx) {
    const F = this._formatObj();
    const store = this._storeObj();
    const rel = this._relationsObj();
    const userID = ctx && ctx.userID ? ctx.userID : (store.state.userID || store.getUserID());
    const libID = store.getLibraryID();
    const liveNoteKeys = new Set();
    for (const g of Object.values((scan && scan.entries) || {})) {
      for (const rev of (g.revisions || [])) {
        for (const key of (rev.noteKeys || [])) liveNoteKeys.add(key);
      }
    }
    for (const list of Object.values((scan && scan.tombstones) || {})) {
      for (const t of (list || [])) {
        if (t && t.noteKey) liveNoteKeys.add(t.noteKey);
      }
    }
    const liveValid = rec => !!(rec && Array.isArray(rec.noteKeys) && rec.noteKeys.length
      && rec.noteKeys.every(k => liveNoteKeys.has(k)));
    const project = entry => this._projectEntryForSync(entry);
    const entries = [];
    for (const [localKey, entry] of Object.entries((rel.data && rel.data.items) || {})) {
      if (!entry) continue;
      const info = this._splitLocalKey(localKey);
      if (!info || info.libraryID !== libID) continue; // 群组库 v1 不同步
      let pkey;
      try { pkey = F.makeKey('u', userID, info.itemKey); }
      catch (e) { continue; }
      let projected;
      try { projected = project(entry); }
      catch (e) { this._debug('project failed ' + localKey + ': ' + e); continue; }
      const st = (store.state.entries || {})[pkey];
      const same = !!(st
        && Number(st.rev) === Number(projected.payload.updatedAt)
        && st.sha === projected.sha
        && liveValid(st));
      if (!same) {
        entries.push({
          key: pkey,
          localKey,
          payload: projected.payload,
          sha: projected.sha,
          reason: !st ? 'new' : (!liveValid(st) ? 'missing-notes' : 'changed')
        });
      }
    }
    const tombstones = [];
    for (const [localKey, tsRaw] of Object.entries((rel.data && rel.data.removed) || {})) {
      const ts = Number(tsRaw) || 0;
      if (!ts) continue;
      const info = this._splitLocalKey(localKey);
      if (!info || info.libraryID !== libID) continue;
      const localEntry = (rel.data.items || {})[localKey];
      if (localEntry && (Number(localEntry.updatedAt) || 0) >= ts) continue;
      let pkey;
      try { pkey = F.makeKey('u', userID, info.itemKey); }
      catch (e) { continue; }
      const st = (store.state.tombstones || {})[pkey];
      const covered = !!(st && Number(st.rev) >= ts && liveValid(st));
      if (!covered) tombstones.push({ key: pkey, localKey, removedAt: ts });
    }
    return { entries, tombstones };
  },

  /**
   * 拉取扫描结果：对每个可移植键选出远端胜者（条目修订或墓碑），与本地 relations 合并。
   * 合并规则见 sync-merge.js；本函数负责：本地删除墓碑保护、采纳远端修订后的状态与旧笔记清理、
   * 全部处理完后一次 relations.save() 落盘 + 广播 zotero-graph:relations-changed。
   */
  async _pullScan(scan, ctx) {
    const F = this._formatObj();
    const M = this._mergeObj();
    const store = this._storeObj();
    const rel = this._relationsObj();
    const libID = store.getLibraryID();
    const userID = ctx.userID;
    const state = store.state;
    const keys = new Set([
      ...Object.keys((scan && scan.entries) || {}),
      ...Object.keys((scan && scan.tombstones) || {})
    ]);
    let changed = false;
    let count = 0;
    const toTrash = new Set();
    // 校验失败的同步笔记（可能被用户手工改过）一律不删不改；所有清理都要避开它们
    const corruptIDs = new Set();
    for (const c of ((scan && scan.corrupt) || [])) {
      for (const id of (c.noteIDs || [])) if (Number.isInteger(id)) corruptIDs.add(id);
    }
    const trashStaleFor = (pkey, keepIDs) => {
      const keep = new Set(keepIDs || []);
      const g = scan && scan.entries && scan.entries[pkey];
      if (g) {
        for (const rev of (g.revisions || [])) {
          for (const id of (rev.noteIDs || [])) {
            if (!keep.has(id) && !corruptIDs.has(id)) toTrash.add(id);
          }
        }
      }
      const tombs = (scan && scan.tombstones && scan.tombstones[pkey]) || [];
      for (const t of tombs) {
        if (!keep.has(t.noteID) && !corruptIDs.has(t.noteID)) toTrash.add(t.noteID);
      }
    };
    const revObjOf = rev => ({
      updatedAt: Number(rev.updatedAt) || 0,
      deviceId: String(rev.deviceId || ''),
      sha: String(rev.sha || ''),
      tombstone: false
    });
    const tombRevObjOf = t => ({
      updatedAt: Number(t.updatedAt) || 0,
      deviceId: String(t.deviceId || ''),
      sha: '',
      tombstone: true
    });

    for (const pkey of keys) {
      const pk = F.parseKey(pkey);
      if (!pk || pk.kind !== 'u' || Number(pk.ownerID) !== Number(userID)) continue; // 群组库 v1 不同步
      const localKey = libID + '-' + pk.itemKey;
      const localEntry = (rel.data.items || {})[localKey] || null;
      const removedAt = Number((rel.data.removed || {})[localKey]) || 0;
      const stateEntry = (state.entries || {})[pkey] || null;
      const stateTomb = (state.tombstones || {})[pkey] || null;

      // 远端候选：选最新/决胜的条目修订与墓碑，再在两者间按同一规则决胜
      let bestEntry = null;
      for (const rev of (((scan.entries || {})[pkey] || {}).revisions || [])) {
        if (!rev || !rev.decoded || rev.decoded.ok !== true) continue;
        if (!bestEntry || F.mergeDecision(revObjOf(bestEntry), revObjOf(rev)) === 'remote') bestEntry = rev;
      }
      let bestTomb = null;
      for (const t of ((scan.tombstones || {})[pkey] || [])) {
        if (!bestTomb || F.mergeDecision(tombRevObjOf(bestTomb), tombRevObjOf(t)) === 'remote') bestTomb = t;
      }
      let remoteKind = null;
      let remoteRev = null;
      if (bestEntry && bestTomb) {
        if (F.mergeDecision(revObjOf(bestEntry), tombRevObjOf(bestTomb)) === 'remote') {
          remoteKind = 'tomb'; remoteRev = tombRevObjOf(bestTomb);
        }
        else {
          remoteKind = 'entry'; remoteRev = revObjOf(bestEntry);
        }
      }
      else if (bestEntry) {
        remoteKind = 'entry'; remoteRev = revObjOf(bestEntry);
      }
      else if (bestTomb) {
        remoteKind = 'tomb'; remoteRev = tombRevObjOf(bestTomb);
      }
      if (!remoteKind) continue; // 只有损坏/不完整修订：忽略并等界面提示

      // 本地删除墓碑保护：本地没有条目但有 removed 时间戳，且删除比远端更新 → 不接受远端旧数据
      const localTombRev = (!localEntry && removedAt)
        ? { updatedAt: removedAt, deviceId: (stateTomb && stateTomb.deviceId) || '', sha: '', tombstone: true }
        : null;
      if (localTombRev && F.mergeDecision(localTombRev, remoteRev) === 'local') {
        continue;
      }

      if (remoteKind === 'tomb') {
        const res = M.applyTombstone(localEntry, bestTomb.updatedAt);
        if (res.changed && res.action === 'delete') {
          delete rel.data.items[localKey];
          if (!rel.data.removed) rel.data.removed = {};
          rel.data.removed[localKey] = Math.max(
            Number(rel.data.removed[localKey]) || 0,
            res.removedAt,
            Number(localEntry.updatedAt) || 0);
          state.tombstones[pkey] = {
            rev: bestTomb.updatedAt,
            deviceId: bestTomb.deviceId,
            noteIDs: [bestTomb.noteID],
            noteKeys: [bestTomb.noteKey],
            updatedAt: bestTomb.updatedAt,
            writtenAt: Date.now()
          };
          delete state.entries[pkey];
          trashStaleFor(pkey, [bestTomb.noteID]);
          changed = true;
          count++;
        }
        else if (!localEntry) {
          // 本地本来就没有：采纳远端墓碑状态（幂等），清掉同键多余的旧修订/旧墓碑
          const same = stateTomb && Number(stateTomb.rev) === Number(bestTomb.updatedAt)
            && Array.isArray(stateTomb.noteKeys) && stateTomb.noteKeys.length === 1
            && stateTomb.noteKeys[0] === bestTomb.noteKey;
          state.tombstones[pkey] = {
            rev: bestTomb.updatedAt,
            deviceId: bestTomb.deviceId,
            noteIDs: [bestTomb.noteID],
            noteKeys: [bestTomb.noteKey],
            updatedAt: bestTomb.updatedAt,
            writtenAt: same && stateTomb.writtenAt ? stateTomb.writtenAt : Date.now()
          };
          delete state.entries[pkey];
          trashStaleFor(pkey, [bestTomb.noteID]);
        }
        // 否则本地条目比远端墓碑更新：忽略，上传计划会写新修订并退旧
        continue;
      }

      // 远端条目修订
      // 本地副本的修订信息用于同刻决胜：若本地条目还没上传过（updatedAt 与状态记录不一致），
      // 它就是本机刚改出来的新修订——deviceId 取本机、sha 取本地当前投影，而不是沿用上次上传者。
      let localOpts = {};
      if (localEntry) {
        const syncedLocal = !!(stateEntry
          && Number(stateEntry.rev) === Number(localEntry.updatedAt) && stateEntry.sha);
        if (syncedLocal) {
          localOpts = { localDeviceId: stateEntry.deviceId || '', localSha: stateEntry.sha || '' };
        }
        else {
          let localSha = '';
          try { localSha = this._projectEntryForSync(localEntry).sha; }
          catch (e) { localSha = ''; }
          localOpts = { localDeviceId: state.deviceId || '', localSha };
        }
      }
      let res;
      try {
        res = M.mergeRemoteEntry(localEntry, bestEntry.decoded, null, localOpts);
      }
      catch (e) {
        this._debug('merge failed for ' + pkey + ': ' + e);
        continue;
      }
      if (res.action === 'write') {
        rel.data.items[localKey] = res.entry;
        if (rel.data.removed && rel.data.removed[localKey] !== undefined) delete rel.data.removed[localKey];
        state.entries[pkey] = {
          rev: bestEntry.updatedAt,
          sha: bestEntry.sha,
          deviceId: bestEntry.deviceId,
          total: bestEntry.total,
          noteIDs: bestEntry.noteIDs.slice(),
          noteKeys: bestEntry.noteKeys.slice(),
          updatedAt: bestEntry.updatedAt,
          writtenAt: Date.now()
        };
        delete state.tombstones[pkey];
        trashStaleFor(pkey, bestEntry.noteIDs);
        changed = true;
        count++;
      }
      else if (res.action === 'noop') {
        // 内容与远端一致：采纳远端修订记录，避免下次误判为待上传；清掉同键旧笔记但保留这版
        const same = stateEntry && stateEntry.sha === bestEntry.sha
          && Number(stateEntry.rev) === Number(bestEntry.updatedAt)
          && stateEntry.deviceId === bestEntry.deviceId
          && Array.isArray(stateEntry.noteKeys)
          && stateEntry.noteKeys.join(',') === bestEntry.noteKeys.join(',');
        state.entries[pkey] = {
          rev: bestEntry.updatedAt,
          sha: bestEntry.sha,
          deviceId: bestEntry.deviceId,
          total: bestEntry.total,
          noteIDs: bestEntry.noteIDs.slice(),
          noteKeys: bestEntry.noteKeys.slice(),
          updatedAt: bestEntry.updatedAt,
          writtenAt: same && stateEntry.writtenAt ? stateEntry.writtenAt : Date.now()
        };
        delete state.tombstones[pkey];
        trashStaleFor(pkey, bestEntry.noteIDs);
      }
      else {
        // action === 'ignore'：本地胜。若状态里的记录正好对应本地条目（已上传过），
        // 可以安全把远端旧修订/旧墓碑清掉，保留自己那一版；否则留给上传计划统一处理。
        if (localEntry && stateEntry
          && Number(stateEntry.rev) === Number(localEntry.updatedAt) && stateEntry.sha) {
          trashStaleFor(pkey, stateEntry.noteIDs || []);
        }
      }
    }

    // 损坏笔记提示（不动用户文本）
    const corrupt = (scan && scan.corrupt) || [];
    this._status.corruptCount = corrupt.length;
    this._status.unknownNotes = (scan && scan.unknown) || 0;
    this._status.warning = corrupt.length
      ? ('有 ' + corrupt.length + ' 条同步笔记校验失败，已忽略（可能是同步笔记被手工编辑过）')
      : null;

    if (changed) {
      this._applyingRemote = true;
      try {
        const ok = await rel.save();
        if (!ok) throw new Error('合并远端改动后写入本地失败：' + (rel.lastError || '未知原因'));
      }
      finally {
        this._applyingRemote = false;
      }
    }
    if (toTrash.size) {
      try { await store.trashNotes([...toTrash]); }
      catch (e) {
        this._debug('trash stale notes failed: ' + e);
        throw e;
      }
    }
    state.lastScanAt = Date.now();
    await store.saveState();
    if (changed) this._notify();
    return { changed, count };
  },

  _setEntriesState(pkey, rec) {
    const store = this._storeObj();
    store.state.entries[pkey] = rec;
    delete store.state.tombstones[pkey];
    this._rememberNoteIDs();
  },

  /**
   * 上传一条条目：编码 → 新建修订笔记 → 记录状态 → 退掉同键所有旧笔记。
   * 先建后删：任何时刻远端至少有一条可用修订，不会出现「旧的删了新的没写」的空窗。
   */
  async _uploadEntry(item, scan, colID) {
    const F = this._formatObj();
    const store = this._storeObj();
    const state = store.state;
    const pkey = item.key;
    const enc = F.encodeEntry({
      key: pkey,
      deviceId: state.deviceId,
      payload: item.payload
    }, { chunk: F.CHUNK });
    const stale = new Set();
    const corruptIDs = this._corruptNoteIDs(scan);
    const addIDs = ids => {
      for (const id of (ids || [])) if (Number.isInteger(id) && !corruptIDs.has(id)) stale.add(id);
    };
    const oldEntry = state.entries[pkey];
    const oldTomb = state.tombstones[pkey];
    if (oldEntry) addIDs(oldEntry.noteIDs);
    if (oldTomb) addIDs(oldTomb.noteIDs);
    const g = scan && scan.entries && scan.entries[pkey];
    if (g) for (const rev of (g.revisions || [])) addIDs(rev.noteIDs);
    const tombs = (scan && scan.tombstones && scan.tombstones[pkey]) || [];
    for (const t of tombs) addIDs([t.noteID]);
    const newNotes = await store.createNotes(enc.notes, colID);
    for (const n of newNotes) stale.delete(n.id);
    const rec = {
      rev: enc.updatedAt,
      sha: enc.sha,
      deviceId: state.deviceId,
      total: enc.total,
      noteIDs: newNotes.map(n => n.id),
      noteKeys: newNotes.map(n => n.key),
      updatedAt: enc.updatedAt,
      writtenAt: Date.now()
    };
    this._setEntriesState(pkey, rec);
    if (stale.size) {
      try { await store.trashNotes([...stale]); }
      catch (e) {
        // 旧修订没退掉不影响新修订可用；下次扫描会再清一次
        this._debug('trash stale after upload ' + pkey + ': ' + e);
      }
    }
    this._dirtyKeys.delete(pkey);
    return rec;
  },

  /** 上传一条墓碑：新建墓碑笔记 → 记录状态 → 退掉同键旧条目笔记与旧墓碑。 */
  async _uploadTombstone(item, scan, colID) {
    const F = this._formatObj();
    const store = this._storeObj();
    const state = store.state;
    const pkey = item.key;
    const rev = Math.floor(Number(item.removedAt) || 0);
    const html = F.encodeTombstone(pkey, rev, state.deviceId);
    const stale = new Set();
    const corruptIDs = this._corruptNoteIDs(scan);
    const addIDs = ids => {
      for (const id of (ids || [])) if (Number.isInteger(id) && !corruptIDs.has(id)) stale.add(id);
    };
    const oldEntry = state.entries[pkey];
    const oldTomb = state.tombstones[pkey];
    if (oldEntry) addIDs(oldEntry.noteIDs);
    if (oldTomb) addIDs(oldTomb.noteIDs);
    const g = scan && scan.entries && scan.entries[pkey];
    if (g) for (const r of (g.revisions || [])) addIDs(r.noteIDs);
    for (const t of ((scan && scan.tombstones && scan.tombstones[pkey]) || [])) addIDs([t.noteID]);
    const note = await store.createNote(html, colID);
    stale.delete(note.id);
    const rec = {
      rev,
      deviceId: state.deviceId,
      noteIDs: [note.id],
      noteKeys: [note.key],
      updatedAt: rev,
      writtenAt: Date.now()
    };
    state.tombstones[pkey] = rec;
    delete state.entries[pkey];
    this._rememberNoteIDs();
    if (stale.size) {
      try { await store.trashNotes([...stale]); }
      catch (e) { this._debug('trash stale after tombstone ' + pkey + ': ' + e); }
    }
    this._dirtyKeys.delete(pkey);
    return rec;
  }
};
