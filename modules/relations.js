/**
 * 引用 / 施引 关系持久化
 *
 * 与 cache.js 的区别：
 *   cache.js  —— 短期 TTL 缓存（API 响应），过期即失效，纯性能用途；
 *   relations —— 长期持久化（用户级数据），不随 TTL 删除，条目面板直接读取展示。
 *
 * 存储位置：<profile>/zotero-graph-relations.json
 * 键：<libraryID>-<itemKey>，保证同一条目在不同库中不串数据。
 * 值：{ updatedAt, provider, seed, counts, records[] }
 *
 * records[] 每条都显式标注方向：
 *   type='reference'  relation='cites'    direction='out'  label='本文引用'
 *   type='citation'   relation='citedBy'  direction='in'   label='引用本文'
 */
var ZoteroGraphRelations = {
  VERSION: 1,
  MAX_RECORDS_PER_TYPE: 300,
  path: null,
  data: { version: 1, items: {} },
  loaded: false,
  _queue: Promise.resolve(),

  async init() {
    if (this.loaded) return this.data;
    try {
      const file = Services.dirsvc.get('ProfD', Ci.nsIFile);
      file.append('zotero-graph-relations.json');
      this.path = file.path;
      const text = await Zotero.File.getContentsAsync(this.path);
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && parsed.items
          && typeof parsed.items === 'object') {
          this.data = parsed;
        }
      }
    }
    catch (e) {
      // 首次运行没有文件，或文件损坏：从空结构开始
      Zotero.debug('Zotero Graph Relations: init read skipped (' + e + ')');
      this.data = { version: this.VERSION, items: {} };
    }
    if (!this.data.items) this.data.items = {};
    this.loaded = true;
    return this.data;
  },

  /**
   * 强制重新读盘。
   *
   * 用途：栏目已经挂载、内存里的 data 却是旧的（另一个窗口刚写过文件、或首次挂载时
   * 文件还没读出来）。init() 在 loaded=true 时直接短路，所以这里先清掉 loaded。
   * 先等排队中的写入落盘，避免读到写了一半的状态。
   */
  async reload() {
    try {
      await this._queue;
    }
    catch (e) {
      // 队列里的失败已经在 save() 里吞掉了，这里只是防御
    }
    this.loaded = false;
    this.path = null;
    this.data = { version: this.VERSION, items: {} };
    return this.init();
  },

  itemKey(item) {
    if (!item) return '';
    const lib = item.libraryID;
    const key = item.key;
    if (!Number.isInteger(lib) || !key) return '';
    return lib + '-' + key;
  },

  get(item) {
    return this.data.items[this.itemKey(item)] || null;
  },

  has(item) {
    return !!this.get(item);
  },

  stats(entry) {
    const records = (entry && entry.records) || [];
    let references = 0;
    let citations = 0;
    for (const r of records) {
      if (r.type === 'citation') citations++;
      else references++;
    }
    return { references, citations, total: records.length };
  },

  ageDays(entry) {
    if (!entry || !entry.updatedAt) return Infinity;
    return (Date.now() - entry.updatedAt) / (24 * 60 * 60 * 1000);
  },

  // 把数据源返回的精简记录转成带类型/方向标注的持久记录
  toRecord(paper, type, matchFn) {
    const isRef = type === 'reference';
    const ext = (paper && paper.externalIds) || {};
    const record = {
      type: isRef ? 'reference' : 'citation',
      relation: isRef ? 'cites' : 'citedBy',
      direction: isRef ? 'out' : 'in',
      label: isRef ? '本文引用' : '引用本文',
      paperId: String((paper && paper.paperId) || ''),
      title: String((paper && paper.title) || '(untitled)'),
      year: Number((paper && paper.year) || 0) || null,
      authors: ((paper && paper.authors) || []).slice(0, 8)
        .map(a => String((a && a.name) || '')).filter(Boolean),
      venue: String((paper && paper.venue) || ''),
      doi: String(ext.DOI || ''),
      citationCount: Number((paper && paper.citationCount) || 0),
      url: String((paper && paper.url) || '')
    };
    if (typeof matchFn === 'function') {
      try {
        const local = matchFn(paper) || {};
        record.localLevel = local.level || 'missing';
        record.localItemID = local.item ? local.item.id : null;
        record.localReason = local.reason || '';
      }
      catch (e) {
        record.localLevel = 'missing';
      }
    }
    return record;
  },

  async saveForItem(item, payload) {
    const key = this.itemKey(item);
    if (!key) return null;
    await this.init();

    const references = (payload.references || [])
      .slice(0, this.MAX_RECORDS_PER_TYPE);
    const citations = (payload.citations || [])
      .slice(0, this.MAX_RECORDS_PER_TYPE);
    const records = [...references, ...citations];

    // 同 paperId 同时出现在引用与施引两侧时，保留两条并加互引标记
    const refIds = new Set(references.map(r => r.paperId).filter(Boolean));
    for (const r of citations) {
      if (refIds.has(r.paperId)) r.mutual = true;
    }

    const entry = {
      updatedAt: Date.now(),
      provider: payload.provider || 'openalex',
      seed: payload.seed || null,
      counts: { references: references.length, citations: citations.length },
      records
    };
    this.data.items[key] = entry;
    await this.save();
    return entry;
  },

  async removeForItem(item) {
    const key = this.itemKey(item);
    if (!key || !this.data.items[key]) return false;
    delete this.data.items[key];
    await this.save();
    return true;
  },

  // 串行写盘：并发保存会互相覆盖，用队列把写入排队
  save() {
    const snapshot = JSON.stringify(this.data);
    this._queue = this._queue.then(async () => {
      if (!this.path) return;
      try {
        await Zotero.File.putContentsAsync(this.path, snapshot);
      }
      catch (e) {
        Zotero.debug('Zotero Graph Relations: save failed: ' + e);
      }
    }).catch(() => {});
    return this._queue;
  },

  // 会话内查找：按 paperId 找所有标记过该文献的条目（用于“哪些条目研究过这篇”）
  findByPaperId(paperId) {
    const hits = [];
    if (!paperId) return hits;
    for (const [key, entry] of Object.entries(this.data.items)) {
      for (const r of entry.records || []) {
        if (r.paperId === paperId) {
          hits.push({ key, type: r.type, updatedAt: entry.updatedAt });
          break;
        }
      }
    }
    return hits;
  }
};
