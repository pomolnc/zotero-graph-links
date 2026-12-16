var ZoteroGraphIdentity = {
  normalizeDOI(value) {
    if (!value) return '';
    const doi = String(value)
      .trim()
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
    return index;
  },

  match(paper, index, opts) {
    if (!paper || !index) return { level: 'missing' };
    // 同一次构图里同一条候选会被问两遍：先给图节点定级，再写引用/施引记录。
    // 结果只取决于 paper + index + opts.libraryID（冲突键的同库优先会影响选谁），
    // 缓存键必须带上 libraryID，否则跨库调用会拿到先算的那一份。
    const libKey = opts && Number.isInteger(opts.libraryID) ? opts.libraryID : '';
    const key = (paper.paperId || '') + '\u0000' + (paper.title || '')
      + '\u0000' + (paper.year || '') + '\u0000' + libKey;
    if (index.matchCache) {
      const hit = index.matchCache.get(key);
      if (hit) return hit;
    }
    const result = this._matchUncached(paper, index, opts);
    if (index.matchCache) index.matchCache.set(key, result);
    return result;
  },

  _matchUncached(paper, index, opts) {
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

    const pTitle = this.normalizeTitle(paper.title);
    if (!pTitle) return { level: 'missing' };
    const pAuthor = this.paperFirstAuthor(paper);
    const pYear = Number(paper.year) || 0;
    const pLen = pTitle.length;

    // 没有预计算表时（手工构造的 index、单测）退回逐条现取，行为与旧实现一致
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

  async importPaper(paper, window) {
    const win = window || Zotero.getMainWindow();
    const title = (paper && paper.title) || '(untitled)';
    this.lastImport = null;

    let libraryID = Zotero.Libraries.userLibraryID;
    try {
      const ids = win && win.ZoteroPane && win.ZoteroPane.getSelectedLibraryIDs
        ? win.ZoteroPane.getSelectedLibraryIDs() || []
        : [];
      if (ids.length && Number.isInteger(ids[0])) libraryID = ids[0];
    }
    catch (e) {}

    // 导入前先在目标库查重：同一篇文献不该因为重复点「导入」而在库里多出多份
    let existing = null;
    try {
      existing = await this.findExisting(paper, libraryID);
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links: import dedup check failed: ' + e);
    }

    if (existing && existing.level === 'matched' && existing.item) {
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
    if (!Services.prompt.confirm(win, '导入文献',
      '将向当前 Zotero 库写入：\n' + title + warning + '\n\n导入后请核对元数据。继续？')) {
      return null;
    }

    const item = new Zotero.Item('journalArticle', libraryID);
    item.setField('title', title);
    const doi = this.normalizeDOI(paper.externalIds && paper.externalIds.DOI);
    if (doi) item.setField('DOI', doi);
    if (paper.year) item.setField('date', String(paper.year));
    if (paper.venue) item.setField('publicationTitle', paper.venue);
    if (paper.abstract) item.setField('abstractNote', paper.abstract);
    const url = paper.url || (paper.paperId
      ? 'https://www.semanticscholar.org/paper/' + encodeURIComponent(paper.paperId)
      : '');
    if (url) item.setField('url', url);

    const creators = (paper.authors || []).map(author => {
      const name = String(author.name || '').trim();
      const parts = name.split(/\s+/);
      const lastName = parts.pop() || '';
      return { creatorType: 'author', firstName: parts.join(' '), lastName };
    }).filter(c => c.lastName);
    if (creators.length) item.setCreators(creators);

    item.addTag('zotero-graph-import');
    await item.saveTx();
    this.lastImport = { item, reused: false, reason: '' };
    return item;
  }
};
