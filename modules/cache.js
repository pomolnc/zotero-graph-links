var ZoteroGraphCache = {
  memory: new Map(),
  disk: {},
  path: null,
  ttlMs: 14 * 24 * 60 * 60 * 1000,
  _initPromise: null,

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
    const entry = this.memory.get(key) || this.disk[key];
    if (!entry || typeof entry.ts !== 'number') return null;
    if (Date.now() - entry.ts > this.ttlMs) {
      this.memory.delete(key);
      delete this.disk[key];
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

  async save() {
    if (!this.path) return;
    try {
      await Zotero.File.putContentsAsync(this.path, JSON.stringify(this.disk));
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links: cache save failed: ' + e);
    }
  },

  async wrap(key, fn) {
    const hit = this.get(key);
    if (hit) return hit;
    const value = await fn();
    this.set(key, value);
    return value;
  }
};
