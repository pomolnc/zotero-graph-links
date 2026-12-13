var ZoteroGraphIdentity = {
  normalizeDOI(value) {
    if (!value) return '';
    return String(value)
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
      .replace(/^doi:\s*/i, '')
      .replace(/\s+/g, '');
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

  async buildIndex(libraryIDs) {
    const index = {
      byDOI: new Map(),
      byS2: new Map(),
      byOpenAlex: new Map(),
      byPMID: new Map(),
      byArxiv: new Map(),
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
      if (doi) index.byDOI.set(doi, item);

      const extra = this.parseExtra(item.getField('extra'));
      for (const id of extra.s2) index.byS2.set(id, item);
      for (const id of extra.openAlex) index.byOpenAlex.set(id.toLowerCase(), item);
      for (const id of extra.pmid) index.byPMID.set(id, item);
      for (const id of extra.arxiv) index.byArxiv.set(id.toLowerCase(), item);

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

  match(paper, index) {
    if (!paper || !index) return { level: 'missing' };
    // 同一次构图里同一条候选会被问两遍：先给图节点定级，再写引用/施引记录。
    // 结果只取决于 paper + index，缓存住即可，省掉一半扫描。
    const key = (paper.paperId || '') + '\u0000' + (paper.title || '')
      + '\u0000' + (paper.year || '');
    if (index.matchCache) {
      const hit = index.matchCache.get(key);
      if (hit) return hit;
    }
    const result = this._matchUncached(paper, index);
    if (index.matchCache) index.matchCache.set(key, result);
    return result;
  },

  _matchUncached(paper, index) {
    const doi = this.normalizeDOI(paper.externalIds && paper.externalIds.DOI);
    if (doi && index.byDOI.has(doi)) {
      return { level: 'matched', item: index.byDOI.get(doi), reason: 'DOI', score: 1 };
    }

    if (paper.paperId && index.byS2.has(paper.paperId)) {
      return { level: 'matched', item: index.byS2.get(paper.paperId), reason: 'Semantic Scholar ID', score: 1 };
    }

    const ext = paper.externalIds || {};
    if (ext.OpenAlexID && index.byOpenAlex.has(String(ext.OpenAlexID).toLowerCase())) {
      return { level: 'matched', item: index.byOpenAlex.get(String(ext.OpenAlexID).toLowerCase()), reason: 'OpenAlex ID', score: 1 };
    }
    if (ext.PMID && index.byPMID.has(String(ext.PMID))) {
      return { level: 'matched', item: index.byPMID.get(String(ext.PMID)), reason: 'PMID', score: 1 };
    }
    if (ext.ArXiv && index.byArxiv.has(String(ext.ArXiv).toLowerCase())) {
      return { level: 'matched', item: index.byArxiv.get(String(ext.ArXiv).toLowerCase()), reason: 'arXiv ID', score: 1 };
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

  async importPaper(paper, window) {
    const win = window || Zotero.getMainWindow();
    const title = (paper && paper.title) || '(untitled)';
    if (!Services.prompt.confirm(win, '导入文献', '将向当前 Zotero 库写入：\n' + title + '\n\n导入后请核对元数据。继续？')) {
      return null;
    }

    let libraryID = Zotero.Libraries.userLibraryID;
    try {
      const ids = win.ZoteroPane.getSelectedLibraryIDs ? win.ZoteroPane.getSelectedLibraryIDs() : [];
      if (ids.length) libraryID = ids[0];
    }
    catch (e) {}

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
    return item;
  }
};
