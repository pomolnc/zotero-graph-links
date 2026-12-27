var ZoteroGraphIdentity = {
  // 跨会话匹配缓存：键是「索引指纹 + 论文输入身份」，索引不变时直接复用上次结论，
  // 不再对每条库外记录重跑标题模糊匹配。匹配逻辑或缓存格式变化时递增版本号。
  MATCH_CACHE_VERSION: 1,
  MATCH_CACHE_FILE: 'zotero-graph-match-cache.json',
  MATCH_CACHE_MAX_ENTRIES: 120000,

  normalizeDOI(value) {
    if (!value) return '';
    const raw = String(value).trim();
    // 绝大多数记录里的 DOI 已经是干净的 10.xxxx/yyy 小写形态：直接放行，
    // 跳过三次正则替换（匹配热路径上每次构图被调 3.5 万次）
    if (raw.length > 3 && raw.charCodeAt(0) === 49 && raw.charCodeAt(1) === 48
      && raw.charCodeAt(2) === 46 && raw === raw.toLowerCase() && !/\s/.test(raw)) {
      return raw;
    }
    const doi = raw
      .toLowerCase()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
      .replace(/^doi:\s*/i, '')
      .replace(/\s+/g, '');
    // 同步/导入偶尔把字段写成占位串（真实主库实测有 4 条 DOI='undefined'）。
    // 不过滤会把它们全聚成同一个键，匹配时张冠李戴。
    if (!doi || /^(undefined|null|none|n\/?a|nan)$/i.test(doi)) return '';
    return doi;
  },

  parseExtra(extra) {
    const out = { s2: [], openAlex: [], pmid: [], arxiv: [] };
    if (!extra) return out;
    const text = String(extra);
    const patterns = [
      ['s2', /semantic\s*scholar\s*id\s*:\s*(?:https?:\/\/www\.semanticscholar\.org\/paper\/)?([a-z0-9]+)/gi],
      ['openAlex', /openalex\s*:\s*(w\d+)/gi],
      ['pmid', /pmid\s*:\s*(\d+)/gi],
      ['arxiv', /arxiv\s*:\s*([a-z0-9./-]+)/gi]
    ];
    for (const [key, re] of patterns) {
      let match;
      while ((match = re.exec(text)) !== null) out[key].push(match[1]);
    }
    return out;
  },

  normalizeTitle(title) {
    if (!title) return '';
    return String(title)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  },

  bigrams(text) {
    const s = String(text || '');
    const out = [];
    for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
    return out;
  },

  dice(a, b) {
    a = this.normalizeTitle(a);
    b = this.normalizeTitle(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ba = new Map();
    for (const g of this.bigrams(a)) ba.set(g, (ba.get(g) || 0) + 1);
    let shared = 0;
    for (const g of this.bigrams(b)) {
      const n = ba.get(g) || 0;
      if (n > 0) {
        shared++;
        ba.set(g, n - 1);
      }
    }
    return (2 * shared) / (Math.max(1, this.bigrams(a).length + this.bigrams(b).length));
  },

  paperFirstAuthor(paper) {
    const name = (paper && paper.authors && paper.authors[0] && paper.authors[0].name) || '';
    return String(name).trim().split(/\s+/).pop().toLowerCase();
  },

  itemFirstAuthor(item) {
    try {
      const creator = item.getCreators()[0];
      return String((creator && creator.lastName) || '').toLowerCase();
    }
    catch (e) {
      return '';
    }
  },

  itemYear(item) {
    try {
      const date = String(item.getField('date') || '');
      const match = date.match(/\d{4}/);
      return match ? Number(match[0]) : 0;
    }
    catch (e) {
      return 0;
    }
  },

  async getScopeLibraryIDs() {
    const scope = Zotero.Prefs.get('extensions.zotero-graph.scope', true) || 'currentLibrary';
    if (scope === 'allLibraries') return null;

    const win = Zotero.getMainWindow();
    if (!win || !win.ZoteroPane) return [Zotero.Libraries.userLibraryID];

    let ids = [];
    try {
      ids = win.ZoteroPane.getSelectedLibraryIDs
        ? win.ZoteroPane.getSelectedLibraryIDs() || []
        : [];
    }
    catch (e) {}
    if (!ids.length) {
      try {
        const id = win.ZoteroPane.getSelectedLibraryID
          ? win.ZoteroPane.getSelectedLibraryID()
          : null;
        if (Number.isInteger(id)) ids = [id];
      }
      catch (e) {}
    }
    return ids.length ? ids : [Zotero.Libraries.userLibraryID];
  },

  _itemTitle(item) {
    try { return String(item.getField('title') || ''); }
    catch (e) { return ''; }
  },

  /**
   * 向索引 Map 写入一个键值，同时记录多值冲突。
   *
   * 同一 DOI / 外部 ID 可能在一份主库里对应多条条目（真实库存在重复录入）。
   * 旧实现直接 Map.set 让后遍历到的覆盖先到的，索引结果随库返回顺序漂移；
   * 这里保底取 itemID 较小者为主选，所有候选进 index.conflicts，
   * match() 再按调用方 libraryID 做同库优先。
   */
  _put(index, mapName, key, item) {
    if (!key || !item) return;
    const map = index[mapName];
    if (!map) return;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, item);
      return;
    }
    if (existing === item) return;
    const conflictKey = mapName + '\u0000' + key;
    if (!index.conflicts) index.conflicts = new Map();
    let list = index.conflicts.get(conflictKey);
    if (!list) {
      list = [existing];
      index.conflicts.set(conflictKey, list);
    }
    if (!list.includes(item)) list.push(item);
    const existingID = Number.isInteger(existing.id) ? existing.id : Infinity;
    const itemID = Number.isInteger(item.id) ? item.id : Infinity;
    if (itemID < existingID) map.set(key, item);
    list.sort((a, b) => {
      const ai = a && Number.isInteger(a.id) ? a.id : Infinity;
      const bi = b && Number.isInteger(b.id) ? b.id : Infinity;
      return ai - bi;
    });
  },

  /** 冲突键按调用方所在库优先，其余回落到主选（itemID 最小者） */
  _pick(index, mapName, key, opts) {
    const map = index[mapName];
    if (!map || !map.has(key)) return null;
    const list = index.conflicts && index.conflicts.get(mapName + '\u0000' + key);
    if (!list || list.length <= 1) return map.get(key);
    if (opts && Number.isInteger(opts.libraryID)) {
      for (const item of list) {
        if (item && item.libraryID === opts.libraryID) return item;
      }
    }
    return map.get(key);
  },

  _conflictList(index, mapName, key) {
    const list = index.conflicts && index.conflicts.get(mapName + '\u0000' + key);
    if (!list || list.length <= 1) return null;
    return list.map(item => ({
      id: item && Number.isInteger(item.id) ? item.id : null,
      libraryID: item && Number.isInteger(item.libraryID) ? item.libraryID : null,
      key: (item && item.key) || '',
      title: this._itemTitle(item)
    }));
  },

  _exactResult(item, reason, index, mapName, key) {
    const result = { level: 'matched', item, reason, score: 1 };
    const conflicts = this._conflictList(index, mapName, key);
    if (conflicts) result.conflicts = conflicts;
    return result;
  },

  /** 云端同步专用分类里的条目不算库内匹配目标（防误拖入的普通条目被索引当匹配候选） */
  isSyncExcluded(item) {
    try {
      if (!item || typeof item.getCollections !== 'function') return false;
      const cols = item.getCollections() || [];
      if (!cols.length) return false;
      let sync = null;
      if (typeof ZoteroGraphSync !== 'undefined' && ZoteroGraphSync) sync = ZoteroGraphSync;
      else if (typeof Zotero !== 'undefined' && Zotero && Zotero.__zoteroGraph && Zotero.__zoteroGraph.modules) {
        sync = Zotero.__zoteroGraph.modules.sync || null;
      }
      const colID = sync && typeof sync.getSyncCollectionID === 'function'
        ? sync.getSyncCollectionID()
        : null;
      return !!(colID && cols.indexOf(colID) !== -1);
    }
    catch (e) {
      return false;
    }
  },

  async buildIndex(libraryIDs) {
    const index = {
      byDOI: new Map(),
      byS2: new Map(),
      byOpenAlex: new Map(),
      byPMID: new Map(),
      byArxiv: new Map(),
      conflicts: new Map(),
      items: [],
      titleEntries: [],
      matchCache: new Map()
    };

    // Zotero 10 的 Zotero.Items.getAll(libraryID, onlyTopLevel, includeDeleted)
    // 必须显式传 libraryID，否则内部 Search 会生成 libraryID=? 却无参数绑定而报错。
    let targets = libraryIDs;
    if (!targets || !targets.length) {
      targets = [];
      try {
        for (const lib of Zotero.Libraries.getAll()) targets.push(lib.libraryID);
      }
      catch (e) {
        targets = [Zotero.Libraries.userLibraryID];
      }
    }
    const ids = [];
    const directItems = [];
    for (const libID of targets) {
      if (!Number.isInteger(libID)) continue;
      try {
        // 第 4 个参数 asIDs=true 才会返回 itemID 数组；不传时 Zotero 返回 Item 对象。
        // 之前只按整数筛，遇到对象会全部丢弃，导致本地索引恒为空、全部标成「未收录」。
        const part = await Zotero.Items.getAll(libID, true, false, true);
        if (Array.isArray(part)) {
          for (const entry of part) {
            if (Number.isInteger(entry)) {
              ids.push(entry);
            }
            else if (entry && typeof entry === 'object' && Number.isInteger(entry.id)) {
              // 兼容不支持 asIDs 的实现
              directItems.push(entry);
            }
          }
        }
      }
      catch (e) {
        Zotero.debug('Zotero Graph Links: getAll failed for library ' + libID + ': ' + e);
      }
    }
    Zotero.debug('Zotero Graph Links: index itemIDs=' + ids.length
      + ' directItems=' + directItems.length + ' libraries=' + targets.join(','));
    let items = directItems.slice();
    if (ids.length) {
      const fetched = await Zotero.Items.getAsync(ids);
      if (Array.isArray(fetched)) items = items.concat(fetched);
      else if (fetched) items.push(fetched);
    }

    for (const item of items) {
      if (!item || typeof item.isRegularItem !== 'function' || !item.isRegularItem()) continue;
      if (libraryIDs && !libraryIDs.includes(item.libraryID)) continue;
      if (this.isSyncExcluded(item)) continue;

      const doi = this.normalizeDOI(item.getField('DOI'));
      if (doi) this._put(index, 'byDOI', doi, item);

      const extra = this.parseExtra(item.getField('extra'));
      for (const id of extra.s2) this._put(index, 'byS2', id, item);
      for (const id of extra.openAlex) this._put(index, 'byOpenAlex', id.toLowerCase(), item);
      for (const id of extra.pmid) this._put(index, 'byPMID', id, item);
      for (const id of extra.arxiv) this._put(index, 'byArxiv', id.toLowerCase(), item);

      index.items.push(item);

      // 模糊匹配用的预计算。放在这里的原因：以前 match() 每个候选都要现取
      // item.getField('title')/getField('date')/getCreators()，几百条记录 × 几千条目
      // 就是上百万次同步读库，实测把主线程堵了 17.8 秒（见 CHANGELOG 0.3.1）。
      // 归一化后的标题、长度、年份、首作者在这里各算一次，之后只做字符串比较。
      const titleNorm = this.normalizeTitle(item.getField('title'));
      if (titleNorm) {
        index.titleEntries.push({
          item,
          norm: titleNorm,
          len: titleNorm.length,
          year: this.itemYear(item),
          author: this.itemFirstAuthor(item)
        });
      }
    }

    // 标题模糊匹配的加速索引。剪枝条件只放过「同年 ±1 或同首作者」的条目，
    // 所以按年份与首作者各建一张倒排表：匹配时只扫这两个桶的并集，不必对全库
    // 几千条逐条做长度剪枝。真正算 Dice 时用预先编码的排序 bigram 码表（见
    // `_bigramCodes/_sortedDice`），避免每条候选都重新做两次 Unicode 归一化。
    // 实测 3.5 万条库外记录 × 4 千条目：旧全表扫描 + 正则归一化在主线程卡 58 秒，
    // 倒排 + 数值化 Dice 后回到秒级。`order` 记下原始顺序，保证命中与平分取舍
    // 与旧扫描逐条一致。
    const titleByYear = new Map();
    const titleByAuthor = new Map();
    for (let i = 0; i < index.titleEntries.length; i++) {
      const entry = index.titleEntries[i];
      entry.order = i;
      entry.codes = this._bigramCodes(entry.norm);
      if (Number.isFinite(entry.year)) {
        let list = titleByYear.get(entry.year);
        if (!list) titleByYear.set(entry.year, list = []);
        list.push(entry);
      }
      if (entry.author) {
        let list = titleByAuthor.get(entry.author);
        if (!list) titleByAuthor.set(entry.author, list = []);
        list.push(entry);
      }
    }
    index.titleByYear = titleByYear;
    index.titleByAuthor = titleByAuthor;
    index.fingerprint = this._indexFingerprint(index);
    return index;
  },

  /**
   * 索引指纹：决定「同一份索引」的边界，是跨会话匹配缓存的唯一复用依据。
   *
   * 覆盖所有影响 match() 结果的内容：titleEntries 的顺序（平分取舍按 order）、
   * 每条的条目 id / 归一化标题 / 年份 / 首作者，以及五张精确 ID 表的键与主选。
   * 库内新增、删除、改标题/年份/作者/DOI/extra 都会让指纹变化，缓存整表失效。
   */
  _indexFingerprint(index) {
    let h1 = 5381;
    let h2 = 52711;
    // 不用 Math.imul：它在跨 realm 调用时会让整个哈希循环慢 20 倍（vm 实测 141ms vs 7ms）
    const mix = (str) => {
      for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        h1 = ((h1 << 5) + h1 + c) | 0;
        h2 = (((h2 << 5) + h2) ^ c) | 0;
      }
      h1 = ((h1 << 5) + h1 + 0x1f) | 0;
      h2 = (((h2 << 5) + h2) ^ 0x1f) | 0;
    };
    const entries = index.titleEntries || [];
    mix('entries:' + entries.length);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const it = e.item || {};
      mix(String(it.id) + '\u0001' + String(it.libraryID) + '\u0001'
        + String(e.norm) + '\u0001' + String(e.year) + '\u0001' + String(e.author || ''));
    }
    for (const name of ['byDOI', 'byS2', 'byOpenAlex', 'byPMID', 'byArxiv']) {
      const map = index[name];
      if (!map) continue;
      const parts = [];
      for (const [key, it] of map) {
        parts.push(key + '\u0002' + (it && it.id) + '\u0002' + (it && it.libraryID));
      }
      // 精确 ID 表的遍历顺序随宿主返回顺序，按字典序排序保证同一集合指纹稳定
      parts.sort();
      mix(name + ':' + parts.join('\u0003'));
    }
    return 'v1:' + entries.length + ':' + (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16);
  },

  /** 匹配缓存键：论文输入身份 + 库偏好。DOI 进键，避免同 paperId/title/year 但 DOI 不同的记录串结果 */
  _matchKey(paper, opts) {
    const libKey = opts && Number.isInteger(opts.libraryID) ? opts.libraryID : '';
    const doi = this.normalizeDOI(paper.externalIds && paper.externalIds.DOI);
    return (paper.paperId || '') + '\u0000' + (paper.title || '')
      + '\u0000' + (paper.year || '') + '\u0000' + doi + '\u0000' + libKey;
  },

  _itemByID(index, id) {
    if (!index.itemByID) {
      const map = new Map();
      for (const item of index.items || []) {
        if (item && Number.isInteger(item.id)) map.set(item.id, item);
      }
      index.itemByID = map;
    }
    return index.itemByID.get(id) || null;
  },

  /** match() 结果 → 可序列化缓存项（item 对象只存 itemID，读回时用当前索引还原） */
  _storableResult(result) {
    if (!result || typeof result !== 'object') return null;
    const out = { level: result.level || 'missing' };
    if (result.reason) out.reason = result.reason;
    if (result.score !== undefined) out.score = result.score;
    if (result.item) {
      if (!Number.isInteger(result.item.id)) return null;
      out.itemID = result.item.id;
    }
    if (Array.isArray(result.conflicts)) out.conflicts = result.conflicts;
    return out;
  },

  /** 缓存项 → match() 结果；条目已不在索引里（理论上指纹一致必在）则返回 null 触发重算 */
  _hydrateResult(entry, index) {
    if (!entry || typeof entry !== 'object') return null;
    const level = entry.level || 'missing';
    const out = { level };
    if (entry.reason) out.reason = entry.reason;
    if (entry.score !== undefined) out.score = entry.score;
    if (entry.itemID !== undefined && entry.itemID !== null) {
      const item = this._itemByID(index, entry.itemID);
      if (!item) return null;
      out.item = item;
    }
    else if (level === 'matched' || level === 'ambiguous') {
      return null;
    }
    if (Array.isArray(entry.conflicts)) out.conflicts = entry.conflicts;
    return out;
  },

  _matchCachePath() {
    try {
      if (typeof Services === 'undefined' || !Services.dirsvc) return null;
      const file = Services.dirsvc.get('ProfD', Ci.nsIFile);
      file.append(this.MATCH_CACHE_FILE);
      return file.path;
    }
    catch (e) {
      return null;
    }
  },

  /**
   * 读入跨会话匹配缓存。仅当缓存版本与索引指纹都一致才启用；
   * 文件缺失 / 损坏 / 指纹变化都视为 miss（清空并等本次重算后覆盖写）。
   * 绝不抛错——缓存只是加速，失败必须退回逐条重算。
   */
  async loadMatchCache(index) {
    if (!index || !index.fingerprint) return false;
    index.diskCache = {};
    index.diskCacheCount = 0;
    index.diskDirty = false;
    index.diskHits = 0;
    const path = this._matchCachePath();
    if (!path || typeof Zotero === 'undefined' || !Zotero.File
      || typeof Zotero.File.getContentsAsync !== 'function') {
      return false;
    }
    try {
      const text = await Zotero.File.getContentsAsync(path);
      if (!text) return false;
      const parsed = JSON.parse(text);
      if (!parsed || parsed.version !== this.MATCH_CACHE_VERSION
        || parsed.fingerprint !== index.fingerprint
        || !parsed.entries || typeof parsed.entries !== 'object') {
        return false;
      }
      index.diskCache = parsed.entries;
      index.diskCacheCount = Object.keys(parsed.entries).length;
      index.diskDirty = false;
      return true;
    }
    catch (e) {
      return false;
    }
  },

  /** 本次构图若有新算出的匹配结论（或指纹已变），覆盖写入缓存；失败静默降级 */
  async saveMatchCache(index) {
    if (!index || !index.fingerprint || !index.diskCache || !index.diskDirty) return false;
    const path = this._matchCachePath();
    if (!path || typeof Zotero === 'undefined' || !Zotero.File
      || typeof Zotero.File.putContentsAsync !== 'function') {
      return false;
    }
    try {
      const payload = {
        version: this.MATCH_CACHE_VERSION,
        fingerprint: index.fingerprint,
        entries: index.diskCache
      };
      await Zotero.File.putContentsAsync(path, JSON.stringify(payload));
      index.diskDirty = false;
      return true;
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links: match cache save failed: ' + e);
      return false;
    }
  },

  /**
   * 归一化标题 → 升序 bigram 码表（UTF-16 两字符编码成一个 uint32）。
   * 与 `bigrams(normalizeTitle(x))` 的多重集完全同构：重复 bigram 保留重复项，
   * 所以两个有序数组做双指针多重集交集得到的 shared 与原 Map 计数法一致。
   */
  _bigramCodes(norm) {
    const s = String(norm || '');
    const n = Math.max(0, s.length - 1);
    const codes = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      codes[i] = ((s.charCodeAt(i) << 16) | s.charCodeAt(i + 1)) >>> 0;
    }
    codes.sort();
    return codes;
  },

  /** 两个已归一化、已编码标题的 Dice（分母与 `dice()` 同一口径，逐位一致） */
  _sortedDice(a, b) {
    let i = 0, j = 0, shared = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { shared++; i++; j++; }
      else if (a[i] < b[j]) i++;
      else j++;
    }
    return (2 * shared) / Math.max(1, a.length + b.length);
  },

  match(paper, index, opts) {
    if (!paper || !index) return { level: 'missing' };
    // 同一次构图里同一条候选会被问两遍：先给图节点定级，再写引用/施引记录。
    // 结果只取决于 paper + index + opts.libraryID（冲突键的同库优先会影响选谁），
    // 缓存键必须带上 libraryID，否则跨库调用会拿到先算的那一份。
    const key = this._matchKey(paper, opts);
    if (index.matchCache) {
      const hit = index.matchCache.get(key);
      if (hit) return hit;
    }
    // 跨会话缓存：索引指纹一致时，上次算过的结论与重算逐字段一致，直接还原
    if (index.diskCache && Object.prototype.hasOwnProperty.call(index.diskCache, key)) {
      const hydrated = this._hydrateResult(index.diskCache[key], index);
      if (hydrated) {
        index.diskHits = (index.diskHits || 0) + 1;
        if (index.matchCache) index.matchCache.set(key, hydrated);
        return hydrated;
      }
    }
    const result = this._matchUncached(paper, index, opts);
    if (index.matchCache) index.matchCache.set(key, result);
    if (index.diskCache) {
      const storable = this._storableResult(result);
      if (storable && !Object.prototype.hasOwnProperty.call(index.diskCache, key)
        && (index.diskCacheCount || 0) < this.MATCH_CACHE_MAX_ENTRIES) {
        index.diskCache[key] = storable;
        index.diskCacheCount = (index.diskCacheCount || 0) + 1;
        index.diskDirty = true;
      }
    }
    return result;
  },

  _matchUncached(paper, index, opts) {
    const exactHit = this._matchByExternalId(paper, index, opts);
    if (exactHit) return exactHit;

    const pTitle = this.normalizeTitle(paper.title);
    if (!pTitle) return { level: 'missing' };
    return this._matchByTitle(paper, pTitle, index);
  },

  /** 精确 ID 匹配：DOI → S2 paperId → OpenAlex → PMID → arXiv，命中即返回，否则 null */
  _matchByExternalId(paper, index, opts) {
    const doi = this.normalizeDOI(paper.externalIds && paper.externalIds.DOI);
    if (doi) {
      const hit = this._pick(index, 'byDOI', doi, opts);
      if (hit) return this._exactResult(hit, 'DOI', index, 'byDOI', doi);
    }

    if (paper.paperId) {
      const hit = this._pick(index, 'byS2', paper.paperId, opts);
      if (hit) return this._exactResult(hit, 'Semantic Scholar ID', index, 'byS2', paper.paperId);
    }

    const ext = paper.externalIds || {};
    if (ext.OpenAlexID) {
      const key = String(ext.OpenAlexID).toLowerCase();
      const hit = this._pick(index, 'byOpenAlex', key, opts);
      if (hit) return this._exactResult(hit, 'OpenAlex ID', index, 'byOpenAlex', key);
    }
    if (ext.PMID) {
      const key = String(ext.PMID);
      const hit = this._pick(index, 'byPMID', key, opts);
      if (hit) return this._exactResult(hit, 'PMID', index, 'byPMID', key);
    }
    if (ext.ArXiv) {
      const key = String(ext.ArXiv).toLowerCase();
      const hit = this._pick(index, 'byArxiv', key, opts);
      if (hit) return this._exactResult(hit, 'arXiv ID', index, 'byArxiv', key);
    }

    return null;
  },

  /** 标题模糊匹配：有预计算倒排表走快速路径，否则退回逐条现取 */
  _matchByTitle(paper, pTitle, index) {
    const pAuthor = this.paperFirstAuthor(paper);
    const pYear = Number(paper.year) || 0;
    if (index.titleByYear && index.titleByAuthor) {
      return this._matchByTitleIndexed(pTitle, pAuthor, pYear, index);
    }
    return this._matchByTitleScan(pTitle, pAuthor, pYear, index);
  },

  /**
   * 快速路径：buildIndex 预算好的年份/首作者倒排表 + bigram 码表（见 buildIndex）。
   * 候选集合 = {年份在 pYear±1 的条目} ∪ {首作者相同的条目}，恰好等于旧循环里
   * `sameYear || sameAuthor` 能放行的全集；长度剪枝、0.88/0.97 阈值与 score 口径
   * 全部不变。命中 0.97 的取原始顺序最靠前者，0.88–0.97 的取最高分（平分取
   * 原始顺序靠前），与旧实现「按 titleEntries 顺序扫描、首个 ≥0.97 立即返回」
   * 结果一致。
   */
  _matchByTitleIndexed(pTitle, pAuthor, pYear, index) {
    const pLen = pTitle.length;
    const buckets = [];
    if (pYear > 0) {
      for (const year of [pYear - 1, pYear, pYear + 1]) {
        const list = index.titleByYear.get(year);
        if (list) buckets.push(list);
      }
    }
    if (pAuthor) {
      const list = index.titleByAuthor.get(pAuthor);
      if (list) buckets.push(list);
    }
    if (!buckets.length) return { level: 'missing' };

    let pCodes = null;
    let exact = null;   // sim ≥ 0.97 的候选，取 order 最小者
    let best = null;    // 0.88 ≤ sim < 0.97 的最高分，平分取 order 最小者
    for (const list of buckets) {
      for (const entry of list) {
        if ((Math.min(pLen, entry.len) * 100) / (pLen + entry.len) < 44) continue;
        let sim;
        if (pTitle === entry.norm) {
          sim = 1;
        }
        else {
          if (!pCodes) pCodes = this._bigramCodes(pTitle);
          const codes = entry.codes || (entry.codes = this._bigramCodes(entry.norm));
          // 内联 _sortedDice：候选枚举是 3.5M 量级，函数调用与属性读取的开销
          // 跟双指针本身同量级，摊平后主线程耗时还能再少一截。
          let i = 0, j = 0, shared = 0;
          const al = pCodes.length, bl = codes.length;
          while (i < al && j < bl) {
            const x = pCodes[i], y = codes[j];
            if (x === y) { shared++; i++; j++; }
            else if (x < y) i++;
            else j++;
          }
          const denom = al + bl;
          sim = (2 * shared) / (denom > 1 ? denom : 1);
        }
        if (sim < 0.88) continue;
        if (sim >= 0.97) {
          if (!exact || entry.order < exact.order) exact = { entry, score: sim, order: entry.order };
        }
        else if (!best || sim > best.score || (sim === best.score && entry.order < best.order)) {
          best = { entry, score: sim, order: entry.order };
        }
      }
    }
    if (exact) {
      return {
        level: 'matched',
        item: exact.entry.item,
        reason: 'title+author/year',
        score: exact.score
      };
    }
    if (best) {
      return {
        level: 'ambiguous',
        item: best.entry.item,
        reason: 'fuzzy title',
        score: best.score
      };
    }
    return { level: 'missing' };
  },

  /** 没有预计算表时（手工构造的 index、单测）退回逐条现取，行为与旧实现一致 */
  _matchByTitleScan(pTitle, pAuthor, pYear, index) {
    const pLen = pTitle.length;
    const entries = index.titleEntries || (index.items || []).map(item => {
      const norm = this.normalizeTitle(item.getField('title'));
      return {
        item,
        norm,
        len: norm.length,
        year: this.itemYear(item),
        author: this.itemFirstAuthor(item)
      };
    });

    let best = null;
    for (const entry of entries) {
      // 精确剪枝一：dice ≤ 2·min(la,lb)/(la+lb)，长度差太大不可能到 0.88
      if ((Math.min(pLen, entry.len) * 100) / (pLen + entry.len) < 44) continue;
      // 精确剪枝二：年份与首作者都不沾的候选，dice 再高也会被下面两条判掉
      const sameYear = pYear > 0 && Math.abs(entry.year - pYear) <= 1;
      const sameAuthor = !!pAuthor && pAuthor === entry.author;
      if (!sameYear && !sameAuthor) continue;

      const sim = this.dice(pTitle, entry.norm);
      if (sim < 0.88) continue;
      if (sim >= 0.97) {
        return { level: 'matched', item: entry.item, reason: 'title+author/year', score: sim };
      }
      if (!best || sim > best.score) best = { item: entry.item, score: sim };
    }

    if (best) {
      return { level: 'ambiguous', item: best.item, reason: 'fuzzy title', score: best.score };
    }
    return { level: 'missing' };
  },

  /**
   * 在目标库里查重：给 importPaper 用，也可单独调用做“导入前预览”。
   * 返回 match() 的结果（level: matched | ambiguous | missing），带 item / reason / conflicts。
   */
  async findExisting(paper, libraryID) {
    if (!paper) return { level: 'missing' };
    let lib = Number.isInteger(libraryID) ? libraryID : null;
    if (lib === null) {
      try {
        const ids = await this.getScopeLibraryIDs();
        if (Array.isArray(ids) && ids.length === 1 && Number.isInteger(ids[0])) lib = ids[0];
      }
      catch (e) { /* 回落全库索引 */ }
    }
    const index = await this.buildIndex(lib !== null ? [lib] : undefined);
    const opts = lib !== null ? { libraryID: lib } : undefined;
    const hit = this.match(paper, index, opts) || { level: 'missing' };
    const out = {
      level: hit.level || 'missing',
      item: hit.item || null,
      reason: hit.reason || '',
      score: hit.score
    };
    if (hit.conflicts) out.conflicts = hit.conflicts;
    return out;
  },

  lastImport: null,

  /** 持久化记录（扁平字段）→ importPaper 需要的 paper 形状 */
  paperFromRecord(record) {
    const rec = record || {};
    const authors = Array.isArray(rec.authors) ? rec.authors : [];
    return {
      paperId: String(rec.paperId || ''),
      title: String(rec.title || ''),
      year: Number(rec.year) || null,
      authors: authors.map(name => {
        const text = String(name && typeof name === 'object' ? (name.name || '') : (name || '')).trim();
        return text ? { name: text } : null;
      }).filter(Boolean),
      venue: String(rec.venue || ''),
      externalIds: { DOI: String(rec.doi || '') },
      url: String(rec.url || '')
    };
  },

  /**
   * @param {object} [options] {silent, libraryID}
   *   silent: 条目面板行内「创建条目」用——不弹确认框；库内精确命中时直接复用已有条目，
   *           不新建重复条目；疑似命中仍按用户点击意图新建（记录本身已标为未收录）。
   *   libraryID: 目标库；不传时沿用主窗口当前选中的库。
   */
  async importPaper(paper, window, options) {
    const opts = options || {};
    const silent = !!opts.silent;
    const win = window || Zotero.getMainWindow();
    const title = (paper && paper.title) || '(untitled)';
    this.lastImport = null;

    let libraryID = Number.isInteger(opts.libraryID)
      ? opts.libraryID
      : Zotero.Libraries.userLibraryID;
    if (!Number.isInteger(opts.libraryID)) {
      try {
        const ids = win && win.ZoteroPane && win.ZoteroPane.getSelectedLibraryIDs
          ? win.ZoteroPane.getSelectedLibraryIDs() || []
          : [];
        if (ids.length && Number.isInteger(ids[0])) libraryID = ids[0];
      }
      catch (e) {}
    }

    // 导入前先在目标库查重：同一篇文献不该因为重复点「导入」而在库里多出多份
    let existing = null;
    try {
      existing = await this.findExisting(paper, libraryID);
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links: import dedup check failed: ' + e);
    }

    if (existing && existing.level === 'matched' && existing.item) {
      if (silent) {
        this.lastImport = { item: existing.item, reused: true, reason: existing.reason || '' };
        return existing.item;
      }
      const existingTitle = this._itemTitle(existing.item) || title;
      const open = Services.prompt.confirm(win, '库内已收录',
        '库中已有这篇文献：\n' + existingTitle
        + '\n\n是否直接打开已有条目？（选「取消」将放弃导入，不新建重复条目）');
      if (!open) return null;
      try {
        if (win && win.ZoteroPane && typeof win.ZoteroPane.selectItem === 'function') {
          await win.ZoteroPane.selectItem(existing.item.id);
        }
      }
      catch (e) {
        Zotero.debug('Zotero Graph Links: select existing item failed: ' + e);
      }
      this.lastImport = { item: existing.item, reused: true, reason: existing.reason || '' };
      return existing.item;
    }

    let warning = '';
    if (existing && existing.level === 'ambiguous' && existing.item) {
      warning = '\n\n注意：库中可能有相同文献《' + this._itemTitle(existing.item)
        + '》（疑似匹配：' + (existing.reason || 'fuzzy title') + '）。';
    }
    if (!silent && !Services.prompt.confirm(win, '导入文献',
      '将向当前 Zotero 库写入：\n' + title + warning + '\n\n导入后请核对元数据。继续？')) {
      return null;
    }

    const item = await this.createItem(paper, libraryID, title);
    this.lastImport = { item, reused: false, reason: '' };
    return item;
  },

  /** 新建条目并写入元数据（标题/DOI/年份/期刊/摘要/URL/作者/导入标签） */
  async createItem(paper, libraryID, title) {
    // Zotero.Item 构造器只接收 itemType 一个参数；目标库必须在创建后赋给 libraryID
    const item = new Zotero.Item('journalArticle');
    item.libraryID = libraryID;
    item.setField('title', title);
    const doi = this.normalizeDOI(paper.externalIds && paper.externalIds.DOI);
    if (doi) item.setField('DOI', doi);
    if (paper.year) item.setField('date', String(paper.year));
    if (paper.venue) item.setField('publicationTitle', paper.venue);
    if (paper.abstract) item.setField('abstractNote', paper.abstract);
    const url = this.paperUrl(paper);
    if (url) item.setField('url', url);
    const creators = this.creatorsFromAuthors(paper.authors);
    if (creators.length) item.setCreators(creators);
    item.addTag('zotero-graph-import');
    await item.saveTx();
    return item;
  },

  /** 论文网页地址：数据源给了 url 就用，否则按 paperId 拼 Semantic Scholar 页 */
  paperUrl(paper) {
    return paper.url || (paper.paperId
      ? 'https://www.semanticscholar.org/paper/' + encodeURIComponent(paper.paperId)
      : '');
  },

  /** 作者数组 → Zotero creators：按空白拆分姓名，末段作姓，空名丢弃 */
  creatorsFromAuthors(authors) {
    return (authors || []).map(author => {
      const name = String(author.name || '').trim();
      const parts = name.split(/\s+/);
      const lastName = parts.pop() || '';
      return { creatorType: 'author', firstName: parts.join(' '), lastName };
    }).filter(c => c.lastName);
  }
};
