/**
 * 引用 / 施引 关系持久化
 *
 * 与 cache.js 的区别：
 *   cache.js  —— 短期 TTL 缓存（API 响应），过期即失效，纯性能用途；
 *   relations —— 长期持久化（用户级数据），不随 TTL 删除，条目面板直接读取展示。
 *
 * 存储位置：<profile>/zotero-graph-relations.json
 * 键：<libraryID>-<itemKey>，保证同一条目在不同库中不串数据。
 * 磁盘 v2：{ version: 2, papers: { <paperId>: <元数据> }, items: { key: <条目> }, removed: {} }
 *   同一篇被引文献出现在多个条目的记录里时，元数据只在 papers 表存一份；
 *   items[key].records 只存局部字段（类型/方向/paperId/本地匹配结果）。
 *   内存中始终展开成旧形状（records 带完整 title/authors/year...），消费方无感。
 *
 * records[] 每条都显式标注方向：
 *   type='reference'  relation='cites'    direction='out'  label='本文引用'
 *   type='citation'   relation='citedBy'  direction='in'   label='引用本文'
 *
 * 多副本问题（2026-12 修）：
 *   本文件会被加载两次——bootstrap.js 加载进插件作用域（条目面板用），
 *   content/graph.xhtml 又用 loadSubScript(..., window) 给每个图谱弹窗加载一份。
 *   两份各有自己的 data 和写队列，早期 save() 直接整文件覆盖写，于是：
 *     面板读了 {A} → 弹窗保存 {A,B,C} → 面板再存 D，写回 {A,D}，B/C 消失。
 *   现场表现就是「几篇文献的数据在刷新/重读/重启后全没了」。
 *   现在：写盘前先读盘合并（同 key 取 updatedAt 更新者，删除用 removed 时间戳判定），
 *   同进程内所有副本共用挂在 Zotero 单例上的一个写队列，写完广播变更让其它副本失效重读。
 */
var ZoteroGraphRelations = {
  VERSION: 2,
  MAX_RECORDS_PER_TYPE: 300,
  PAPER_FIELDS: ['title', 'year', 'authors', 'venue', 'doi', 'citationCount', 'url'],
  RECORD_FIELDS: ['type', 'relation', 'direction', 'label', 'paperId', 'mutual',
    'localLevel', 'localItemID', 'localLibraryID', 'localConflicts', 'localReason'],
  FILE_NAME: 'zotero-graph-relations.json',
  AUDIT_FILE: 'zotero-graph-relations.log',
  AUDIT_MAX_BYTES: 32768,
  NOTIFY_TOPIC: 'zotero-graph:relations-changed',

  path: null,
  data: { version: 1, items: {}, removed: {} },
  loaded: false,
  /** 最近一次读/写时的文件指纹（mtime:size）与进程内写代数，用于 reload 短路 */
  _diskStamp: null,
  _seenGeneration: 0,
  /** 最近一次写盘失败的原因；成功后置回 null，便于界面如实提示 */
  lastError: null,
  _queue: Promise.resolve(),
  _initPromise: null,
  _observer: null,
  _id: 'rel-' + Math.random().toString(36).slice(2),

  /**
   * 同进程内跨副本共享的写队列。
   *
   * 挂在 `Zotero` 单例上：插件作用域和各弹窗 window 虽然是不同全局，但 `Zotero`
   * 是同一个对象，所以能拿到同一个队列。队列把「读盘 → 合并 → 写盘」串起来，
   * 避免两个副本同时读改写。
   */
  _sync() {
    const root = (typeof Zotero !== 'undefined' && Zotero) ? Zotero : globalThis;
    if (!root.__zoteroGraphRelationsSync) {
      root.__zoteroGraphRelationsSync = { queue: Promise.resolve(), generation: 0 };
    }
    return root.__zoteroGraphRelationsSync;
  },

  _empty() {
    return { version: this.VERSION, items: {}, removed: {} };
  },

  /** 单侧记录上限：默认 300，可由 extensions.zotero-graph.maxRecordsPerType 覆盖 */
  maxPerType() {
    try {
      const value = (typeof Zotero !== 'undefined' && Zotero.Prefs && Zotero.Prefs.get)
        ? Zotero.Prefs.get('extensions.zotero-graph.maxRecordsPerType', true)
        : null;
      const n = Number(value);
      if (Number.isFinite(n) && n >= 1) return Math.min(5000, Math.floor(n));
    }
    catch (e) { /* 旧宿主没有 Prefs 时走默认 */ }
    return this.MAX_RECORDS_PER_TYPE;
  },

  async init() {
    if (this.loaded) return this.data;
    // 并发 init 合流：栏目挂载与重读常常同时进来，两次读盘各自赋值会把
    // 先完成的那个结果冲掉（包括刚写进去的条目）。
    if (this._initPromise) return this._initPromise;

    this._registerObserver();
    this._initPromise = (async () => {
      try {
        const disk = await this._readFile();
        // 合并而非替换：init 之前内存里可能已有尚未落盘的条目
        this.data = this._merge(disk, this.data);
      }
      catch (e) {
        Zotero.debug('Zotero Graph Relations: init read skipped (' + e + ')');
        if (!this.data || typeof this.data !== 'object' || !this.data.items) {
          this.data = this._empty();
        }
      }
      this.loaded = true;
      this._audit('init items=' + Object.keys(this.data.items || {}).length);
      return this.data;
    })();

    try {
      return await this._initPromise;
    }
    finally {
      this._initPromise = null;
    }
  },

  /**
   * 强制重新读盘。
   *
   * 用途：栏目已经挂载、内存里的 data 却是旧的（另一个窗口/弹窗刚写过文件）。
   * init() 在 loaded=true 时直接短路，所以这里先清掉 loaded。先等排队中的写入落盘，
   * 避免读到写了一半的状态；读到的内容与内存合并，磁盘损坏时也不丢内存里能用的条目。
   */
  async reload() {
    try {
      await this._sync().queue;
    }
    catch (e) {
      // 队列里的失败已经在 save() 里记到 lastError，这里只等它结束
    }
    // 读盘短路：文件没变（mtime:size 一致且同进程没有别的副本写过）时，
    // 跳过 16MB 的 getContentsAsync + JSON.parse + _expand 展开。
    // 任一判据拿不到（旧宿主/单测桩无 pathToFile）就退回无条件重读，不赌。
    if (this.loaded && this.path) {
      const stamp = this._fileStamp(this.path);
      const gen = this._sync().generation || 0;
      if (stamp && stamp === this._diskStamp && gen === this._seenGeneration) {
        return this.data;
      }
    }
    this.loaded = false;
    return this.init();
  },

  /** 文件指纹：mtime(ms):size。拿不到返回 null，调用方据此退回完整重读 */
  _fileStamp(path) {
    try {
      if (!path || typeof Zotero === 'undefined' || !Zotero.File
        || typeof Zotero.File.pathToFile !== 'function') {
        return null;
      }
      const file = Zotero.File.pathToFile(path);
      if (!file) return null;
      const mtime = Number(file.lastModifiedTime);
      const size = Number(file.fileSize);
      if (!Number.isFinite(mtime) || !Number.isFinite(size)) return null;
      return mtime + ':' + size;
    }
    catch (e) {
      return null;
    }
  },

  _markSynced(path) {
    this._diskStamp = this._fileStamp(path);
    this._seenGeneration = this._sync().generation || 0;
  },

  async _readFile() {
    const file = Services.dirsvc.get('ProfD', Ci.nsIFile);
    file.append(this.FILE_NAME);
    this.path = file.path;
    const text = await Zotero.File.getContentsAsync(this.path);
    this._markSynced(this.path);
    if (!text) return this._empty();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !parsed.items
      || typeof parsed.items !== 'object') {
      throw new Error('unexpected file shape');
    }
    if (!parsed.removed || typeof parsed.removed !== 'object') parsed.removed = {};
    if (Number(parsed.version) >= 2 || parsed.papers) {
      return this._expand(parsed);
    }
    // v1：records 自带完整元数据。记下原始文本，首次写盘前备份 .v1.bak
    const legacy = { version: this.VERSION, items: parsed.items, removed: parsed.removed };
    try {
      Object.defineProperty(legacy, '__v1Raw', {
        value: text, enumerable: false, configurable: true
      });
    }
    catch (e) { /* 冻结对象等极端情况：至少不阻断读 */ }
    return legacy;
  },

  /** 磁盘 v2 → 内存旧形状：records 补回 papers 表里的元数据 */
  _expand(parsed) {
    const papers = parsed && parsed.papers && typeof parsed.papers === 'object'
      ? parsed.papers
      : {};
    const srcItems = (parsed && parsed.items) || {};
    const items = {};
    for (const key of Object.keys(srcItems)) {
      const entry = srcItems[key];
      if (!entry || typeof entry !== 'object') continue;
      const copy = Object.assign({}, entry);
      copy.records = Array.isArray(entry.records)
        ? entry.records.map(record => this._expandRecord(record, papers))
        : [];
      items[key] = copy;
    }
    return {
      version: this.VERSION,
      items,
      removed: (parsed && parsed.removed) || {}
    };
  },

  _expandRecord(record, papers) {
    const r = record || {};
    const paperId = String(r.paperId || '');
    const meta = (paperId && papers[paperId]) || {};
    const pick = (field, fallback) => {
      if (r[field] !== undefined) return r[field];
      if (meta[field] !== undefined) return meta[field];
      return fallback;
    };
    const authors = pick('authors', []);
    const out = {
      type: r.type,
      relation: r.relation,
      direction: r.direction,
      label: r.label,
      paperId,
      title: String(pick('title', '(untitled)') || '(untitled)'),
      year: pick('year', null),
      authors: Array.isArray(authors) ? authors : [],
      venue: String(pick('venue', '') || ''),
      doi: String(pick('doi', '') || ''),
      citationCount: Number(pick('citationCount', 0) || 0),
      url: String(pick('url', '') || '')
    };
    for (const field of ['localLevel', 'localItemID', 'localLibraryID', 'localConflicts', 'localReason']) {
      if (r[field] !== undefined) out[field] = r[field];
    }
    if (r.mutual !== undefined) out.mutual = r.mutual;
    return out;
  },

  /** 内存旧形状 → 磁盘 v2：元数据按 paperId 去重进 papers 表，取 updatedAt 最新的一份 */
  _compact(data) {
    const srcItems = (data && data.items) || {};
    const items = {};
    const papers = {};
    const paperTs = {};
    for (const key of Object.keys(srcItems)) {
      const entry = srcItems[key];
      if (!entry || typeof entry !== 'object') continue;
      const ts = Number(entry.updatedAt) || 0;
      const records = (Array.isArray(entry.records) ? entry.records : []).map(r => {
        const rec = r || {};
        const paperId = String(rec.paperId || '');
        const compact = {};
        for (const field of this.RECORD_FIELDS) {
          if (rec[field] !== undefined) compact[field] = rec[field];
        }
        compact.paperId = paperId;
        if (!paperId) {
          // 没有 paperId 无法进 papers 表，只能整条保留，避免丢标题等元数据
          for (const field of this.PAPER_FIELDS) {
            if (rec[field] !== undefined) compact[field] = rec[field];
          }
          return compact;
        }
        if (papers[paperId] === undefined || ts >= (paperTs[paperId] || 0)) {
          const meta = {};
          for (const field of this.PAPER_FIELDS) meta[field] = rec[field];
          papers[paperId] = meta;
          paperTs[paperId] = ts;
        }
        return compact;
      });
      const outEntry = {
        updatedAt: entry.updatedAt,
        provider: entry.provider,
        seed: entry.seed,
        counts: entry.counts
      };
      if (entry.totals !== undefined) outEntry.totals = entry.totals;
      if (entry.truncated !== undefined) outEntry.truncated = entry.truncated;
      outEntry.records = records;
      items[key] = outEntry;
    }
    return {
      version: this.VERSION,
      papers,
      items,
      removed: (data && data.removed) || {}
    };
  },

  /**
   * 合并两份视图。
   *
   * - 同 key 取 `updatedAt` 更新的一条（相等时取 incoming，即本次调用方）；
   * - `removed` 记录删除时间戳，凡是 updatedAt 不晚于删除时间的条目一律剔除，
   *   这样旧副本再写也不会把删掉的条目搬回来。
   */
  _merge(base, incoming) {
    const baseItems = (base && base.items) || {};
    const nextItems = (incoming && incoming.items) || {};
    const out = {};
    for (const key of Object.keys(baseItems)) out[key] = baseItems[key];
    for (const key of Object.keys(nextItems)) {
      const cur = out[key];
      const next = nextItems[key];
      if (!cur || ((next && next.updatedAt) || 0) >= ((cur && cur.updatedAt) || 0)) {
        out[key] = next;
      }
    }

    const removed = {};
    for (const src of [(base && base.removed) || {}, (incoming && incoming.removed) || {}]) {
      for (const key of Object.keys(src)) {
        const ts = src[key];
        if (!removed[key] || ts > removed[key]) removed[key] = ts;
      }
    }
    for (const key of Object.keys(removed)) {
      if (!out[key]) continue;
      if ((removed[key] || 0) >= ((out[key].updatedAt) || 0)) delete out[key];
    }
    return { version: this.VERSION, items: out, removed };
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
        record.localLibraryID = (local.item && Number.isInteger(local.item.libraryID))
          ? local.item.libraryID
          : null;
        record.localConflicts = (Array.isArray(local.conflicts) && local.conflicts.length > 1)
          ? local.conflicts.length
          : 0;
        record.localReason = local.reason || '';
      }
      catch (e) {
        record.localLevel = 'missing';
      }
    }
    return record;
  },

  /**
   * 保存一条文献的引用/施引记录。
   *
   * 返回值上的 `persisted`（不可枚举，不会写进 JSON）表示是否真的落盘成功——
   * 界面据此决定说"已保存到本地"还是报错，避免写失败还显示已保存。
   */
  async saveForItem(item, payload) {
    const key = this.itemKey(item);
    if (!key) {
      // 以前这里静默返回 null，界面照样显示"已保存"，实际什么都没写
      this.lastError = '无法确定条目标识（libraryID/key），未写入本地存储';
      Zotero.debug('Zotero Graph Relations: ' + this.lastError);
      throw new Error(this.lastError);
    }
    await this.init();

    const allReferences = payload.references || [];
    const allCitations = payload.citations || [];
    const limit = this.maxPerType();
    const references = allReferences.slice(0, limit);
    const citations = allCitations.slice(0, limit);
    const records = [...references, ...citations];

    // 同 paperId 同时出现在引用与施引两侧时，保留两条并加互引标记
    const refIds = new Set(references.map(r => r.paperId).filter(Boolean));
    for (const r of citations) {
      if (refIds.has(r.paperId)) r.mutual = true;
    }

    const droppedReferences = Math.max(0, allReferences.length - references.length);
    const droppedCitations = Math.max(0, allCitations.length - citations.length);
    const entry = {
      updatedAt: Date.now(),
      provider: payload.provider || 'openalex',
      seed: payload.seed || null,
      counts: { references: references.length, citations: citations.length },
      // totals 保留数据源实际返回数，truncated 明示截掉了多少——不再静默截断
      totals: { references: allReferences.length, citations: allCitations.length },
      truncated: {
        references: droppedReferences,
        citations: droppedCitations,
        total: droppedReferences + droppedCitations,
        limit
      },
      records
    };
    // updatedAt 必须严格大于此前该 key 的时间戳，否则合并时会被旧数据顶掉
    const prev = this.data.items[key];
    if (prev && prev.updatedAt >= entry.updatedAt) entry.updatedAt = prev.updatedAt + 1;
    this.data.items[key] = entry;
    if (this.data.removed && this.data.removed[key]) delete this.data.removed[key];

    const written = await this.save();
    if (written) this._notifySync(key, false);
    // 合并后本实例内存里可能是别处写的同 key 更新版本，以那份为准（数据一致）
    const stored = written ? (this.data.items[key] || entry) : entry;
    const persisted = written ? await this._verify(key) : false;
    Object.defineProperty(stored, 'persisted', {
      value: persisted, enumerable: false, configurable: true, writable: true
    });
    if (!persisted && !this.lastError) this.lastError = '写入本地存储失败';
    return stored;
  },

  /**
   * 把某条记录标记为库内已收录（条目面板行内「创建条目」成功后调用）。
   * 同 paperId 的引用/施引两条记录一起更新；写盘仍走 save() 的读盘合并队列，
   * 其他副本通过变更通知重读。
   */
  async markMatched(seedItem, paperId, localItem, patch) {
    const key = this.itemKey(seedItem);
    const pid = String(paperId || '');
    if (!key || !pid || !localItem) return false;
    await this.init();
    const entry = this.data.items[key];
    if (!entry) return false;
    const info = patch || {};
    let changed = 0;
    for (const rec of entry.records || []) {
      if (!rec || String(rec.paperId || '') !== pid) continue;
      rec.localLevel = 'matched';
      rec.localItemID = Number.isInteger(localItem.id) ? localItem.id : null;
      rec.localLibraryID = Number.isInteger(localItem.libraryID) ? localItem.libraryID : null;
      rec.localConflicts = 0;
      rec.localReason = info.localReason || 'created';
      changed++;
    }
    if (!changed) return false;
    // updatedAt 必须严格递增，否则合并时会被磁盘上同 key 的旧记录压回去
    entry.updatedAt = Math.max(Date.now(), (entry.updatedAt || 0) + 1);
    const written = await this.save();
    if (!written) return false;
    this._notifySync(key, false);
    return this._verify(key);
  },

  async removeForItem(item) {
    const key = this.itemKey(item);
    if (!key) return false;
    await this.init();
    const existed = !!this.data.items[key];
    // 删除时间戳要晚于条目自身的更新时间，合并时才能压住旧副本
    const prev = (this.data.items[key] || {}).updatedAt || 0;
    delete this.data.items[key];
    if (!this.data.removed) this.data.removed = {};
    this.data.removed[key] = Math.max(Date.now(), prev + 1);
    const written = await this.save();
    if (written) this._notifySync(key, true);
    return existed;
  },

  /**
   * 串行写盘。写入前重新读盘合并，因此并发/多副本都不会互相覆盖。
   * 返回的 Promise 解析为 true（成功）/ false（失败，原因见 lastError）。
   */
  save() {
    const local = this._snapshot();
    const sync = this._sync();
    const run = () => this._write(local);
    const task = sync.queue.then(run, run);
    sync.queue = task.then(() => {}, () => {});
    this._queue = sync.queue;
    return task.catch(e => {
      this.lastError = String((e && e.message) || e);
      Zotero.debug('Zotero Graph Relations: save failed: ' + e);
      this._audit('save FAILED ' + this.lastError);
      return false;
    });
  },

  _snapshot() {
    try {
      return JSON.parse(JSON.stringify(this.data));
    }
    catch (e) {
      return this._empty();
    }
  },

  async _write(local) {
    if (!this.path) {
      // init 一定先跑过，走到这里说明 profile 路径没解析出来
      await this._readFile();
    }
    let disk = null;
    try {
      disk = await this._readFile();
    }
    catch (e) {
      const missing = e && (e.name === 'NS_ERROR_FILE_NOT_FOUND'
        || /FILE_NOT_FOUND|does not exist|could not be found/i.test(String(e)));
      if (!missing) {
        // 文件损坏时不能直接丢掉：把坏文件留个备份，再按本地视图重建
        Zotero.debug('Zotero Graph Relations: disk read failed (' + e + '), rebuilding');
        try { await this._backupCorrupt(); }
        catch (e2) { /* 备份失败不阻断写入 */ }
      }
      disk = null;
    }

    // v1 → v2 首次覆盖前先留原始文件，迁移失败还能从 .v1.bak 人工恢复
    if (disk && disk.__v1Raw) {
      try {
        await Zotero.File.putContentsAsync(this.path + '.v1.bak', disk.__v1Raw);
      }
      catch (e) {
        Zotero.debug('Zotero Graph Relations: v1 backup failed: ' + e);
        throw new Error('迁移前备份 .v1.bak 失败，已中止写入：' + ((e && e.message) || e));
      }
    }

    const merged = this._merge(disk, local);
    const payload = this._compact(merged);
    await Zotero.File.putContentsAsync(this.path, JSON.stringify(payload));
    const sync = this._sync();
    sync.generation = (sync.generation || 0) + 1;
    this._markSynced(this.path);
    this.data = merged;
    this.loaded = true;
    this.lastError = null;
    this._audit('save ok items=' + Object.keys(merged.items || {}).length
      + ' papers=' + Object.keys(payload.papers || {}).length);
    this._notify();
    return true;
  },

  /**
   * 极简审计日志（<profile>/zotero-graph-relations.log）。
   *
   * 为什么不是 Zotero.debug：Windows 上 `-ZoteroDebugText` 的输出不落文件，
   * 这个项目的头号故障（数据保存了却读不到）恰好只能从"读了几条、写成功没有"看出来，
   * 所以把关键节点各留一行，出问题直接看文件，不用开控制台。超过 32KB 时截掉前半段。
   */
  _audit(line) {
    try {
      const file = Services.dirsvc.get('ProfD', Ci.nsIFile);
      file.append(this.AUDIT_FILE);
      const path = file.path;
      const row = new Date().toISOString() + ' ' + line + '\n';
      const prev = this._auditQueue || Promise.resolve();
      this._auditQueue = prev.then(async () => {
        let text = '';
        try { text = await Zotero.File.getContentsAsync(path); }
        catch (e) { text = ''; }
        if (text.length > this.AUDIT_MAX_BYTES) {
          text = text.slice(-Math.floor(this.AUDIT_MAX_BYTES / 2));
        }
        await Zotero.File.putContentsAsync(path, text + row);
      }).catch(() => {});
    }
    catch (e) {
      // 审计失败绝不影响主流程
    }
  },

  async _backupCorrupt() {
    if (!this.path) return;
    try {
      const text = await Zotero.File.getContentsAsync(this.path);
      if (!text) return;
      await Zotero.File.putContentsAsync(this.path + '.corrupt', text);
    }
    catch (e) { /* 读不出来就算了 */ }
  },

  /** 写完回读校验：确认该 key 真的在文件里，失败即视为没保存 */
  async _verify(key) {
    try {
      const disk = await this._readFile();
      const ok = !!(disk.items && disk.items[key]);
      if (!ok) {
        this.lastError = '写入后回读未找到该条目';
        Zotero.debug('Zotero Graph Relations: verify failed for ' + key);
      }
      return ok;
    }
    catch (e) {
      this.lastError = String((e && e.message) || e);
      return false;
    }
  },

  /** 写入成功后通知同步层（未启用/未加载时静默）：只报本地键，具体投影/去重由同步层做 */
  _notifySync(key, deleted) {
    try {
      if (typeof ZoteroGraphSync !== 'undefined' && ZoteroGraphSync
        && typeof ZoteroGraphSync.onLocalChange === 'function') {
        ZoteroGraphSync.onLocalChange(key, !!deleted);
      }
    }
    catch (e) { /* 同步通知失败不影响已完成的本地写入 */ }
  },

  _notify() {
    try {
      if (typeof Services !== 'undefined' && Services.obs) {
        Services.obs.notifyObservers(null, this.NOTIFY_TOPIC, this._id);
      }
    }
    catch (e) { /* 通知失败不影响已完成的写入 */ }
  },

  /** 别的副本写了文件 → 本副本标记失效并在后台重读，避免长期拿着旧视图 */
  _registerObserver() {
    if (this._observer) return;
    try {
      this._observer = {
        observe: (subject, topic, data) => {
          if (topic !== this.NOTIFY_TOPIC || data === this._id) return;
          this.loaded = false;
          this.init().catch(e => {
            Zotero.debug('Zotero Graph Relations: remote refresh failed: ' + e);
          });
        }
      };
      Services.obs.addObserver(this._observer, this.NOTIFY_TOPIC);
    }
    catch (e) {
      this._observer = null;
    }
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
