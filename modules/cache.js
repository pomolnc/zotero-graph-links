var ZoteroGraphCache = {
  memory: new Map(),
  disk: {},
  path: null,
  ttlMs: 14 * 24 * 60 * 60 * 1000,

  async init() {
    try {
      const days = Zotero.Prefs.get('extensions.zotero-graph.cacheDays', true);
      if (Number.isFinite(days) && days >= 0) {
        this.ttlMs = days * 24 * 60 * 60 * 1000;
      }
    }
    catch (e) {}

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
