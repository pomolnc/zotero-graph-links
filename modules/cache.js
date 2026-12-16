var ZoteroGraphCache = {
  memory: new Map(),
  disk: {},
  path: null,
  ttlMs: 14 * 24 * 60 * 60 * 1000,
  _initPromise: null,
  _pending: new Map(),

  /**
   * 同进程内跨副本共享的写队列（与 relations.js 同一手法）。
   *
   * 条目面板和图谱窗口各自持有模块引用，set() 后 fire-and-forget 落盘；
   * 旧实现每个副本直接 putContentsAsync(this.disk) 整文件覆盖，
   * 两个副本交错写就会用各自的旧快照互相抹掉 key。挂在 Zotero 单例上，
   * 让所有副本的「读盘 → 合并 → 写盘」串成一条队列。
   */
  _sync() {
    const root = (typeof Zotero !== 'undefined' && Zotero) ? Zotero : globalThis;
    if (!root.__zoteroGraphCacheSync) {
      root.__zoteroGraphCacheSync = { queue: Promise.resolve() };
    }
    return root.__zoteroGraphCacheSync;
  },

  /**
   * 读一次盘即可。
   *
   * 单例之后，条目面板与图谱窗口会各调一次 init()。旧实现在每次调用时重新读盘并覆盖
   * `this.disk`：如果此时另一侧刚 set() 完、save() 还在飞，读到的旧快照会把刚写的 key
   * 从内存视图里抹掉，下一次 save() 再整文件覆盖，那条缓存就真丢了。
   * 因此读盘只做一次，并发调用合流；prefs 每次都刷新，改缓存天数仍即时生效。
   */
  async init() {
    try {
      const days = Zotero.Prefs.get('extensions.zotero-graph.cacheDays', true);
      if (Number.isFinite(days) && days >= 0) {
        this.ttlMs = days * 24 * 60 * 60 * 1000;
      }
    }
    catch (e) {}

    if (this._initPromise) return this._initPromise;
    if (this.path) return;
    this._initPromise = (async () => {
      try {
        const file = Services.dirsvc.get('ProfD', Ci.nsIFile);
        file.append('zotero-graph-cache.json');
        this.path = file.path;
        const text = await Zotero.File.getContentsAsync(this.path);
        this.disk = JSON.parse(text || '{}');
      }
      catch (e) {
        this.disk = {};
      }
    })();
    try {
      await this._initPromise;
    }
    finally {
      this._initPromise = null;
    }
  },

  get(key) {
    const mem = this.memory.get(key);
    const onDisk = this.disk ? this.disk[key] : null;
    // 写前合并可能把另一副本更新的条目并入 this.disk，内存里仍是旧 ts；
    // 取较新的一份判断，避免把磁盘上更新的条目当过期删掉
    let entry = mem;
    if (onDisk && (!entry || onDisk.ts > entry.ts)) entry = onDisk;
    if (!entry || typeof entry.ts !== 'number') return null;
    if (Date.now() - entry.ts > this.ttlMs) {
      this.memory.delete(key);
      if (this.disk) delete this.disk[key];
      return null;
    }
    return entry.value;
  },

  set(key, value) {
    const entry = { ts: Date.now(), value };
    this.memory.set(key, entry);
    this.disk[key] = entry;
    this.save();
    return value;
  },

  /** 按 ts 合并两份缓存视图，较新者胜 */
  _merge(disk, local) {
    const out = {};
    for (const src of [disk, local]) {
      if (!src || typeof src !== 'object') continue;
      for (const key of Object.keys(src)) {
        const entry = src[key];
        if (!entry || typeof entry.ts !== 'number') continue;
        const cur = out[key];
        if (!cur || entry.ts >= cur.ts) out[key] = entry;
      }
    }
    return out;
  },

  save() {
    if (!this.path) return Promise.resolve();
    const sync = this._sync();
    const run = () => this._write();
    const task = sync.queue.then(run, run);
    sync.queue = task.then(() => {}, () => {});
    this._queue = sync.queue;
    return task.catch(e => {
      Zotero.debug('Zotero Graph Links: cache save failed: ' + e);
    });
  },

  async _write() {
    if (!this.path) return;
    let disk = {};
    try {
      const text = await Zotero.File.getContentsAsync(this.path);
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) disk = parsed;
      }
    }
    catch (e) {
      const missing = e && (e.name === 'NS_ERROR_FILE_NOT_FOUND'
        || /FILE_NOT_FOUND|does not exist|could not be found/i.test(String(e)));
      if (!missing) throw e;
      disk = {};
    }

    const merged = this._merge(disk, this.disk);
    const now = Date.now();
    for (const key of Object.keys(merged)) {
      const entry = merged[key];
      if (!entry || typeof entry.ts !== 'number' || now - entry.ts > this.ttlMs) {
        delete merged[key];
      }
    }
    await Zotero.File.putContentsAsync(this.path, JSON.stringify(merged));
    this.disk = merged;
  },

  async wrap(key, fn) {
    const hit = this.get(key);
    if (hit) return hit;
    if (!this._pending) this._pending = new Map();
    // 同一 key 的并发请求共享一次在途执行，避免同时打两遍外部 API
    if (this._pending.has(key)) return this._pending.get(key);
    const task = (async () => {
      try {
        const value = await fn();
        this.set(key, value);
        return value;
      }
      finally {
        this._pending.delete(key);
      }
    })();
    this._pending.set(key, task);
    return task;
  }
};
