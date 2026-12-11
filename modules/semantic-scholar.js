var ZoteroGraphS2 = {
  BASE: 'https://api.semanticscholar.org/graph/v1/',
  FIELDS_BASIC: 'paperId,externalIds,title,abstract,year,venue,authors,citationCount,referenceCount,url',
  FIELDS_MIN: 'paperId,externalIds,title,year,authors,citationCount',

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  apiKey() {
    try {
      return Zotero.Prefs.get('extensions.zotero-graph.apiKey', true) || '';
    }
    catch (e) {
      return '';
    }
  },

  async request(path, options) {
    // 用 Zotero 特权网络栈：fetch 在 chrome 文档里会被 CSP/CORS 拦截，
    // 且无 API Key 时 Semantic Scholar 匿名请求几乎必然 429。
    const opts = options || {};
    const headers = { Accept: 'application/json' };
    const key = this.apiKey();
    if (key) headers['x-api-key'] = key;
    if (opts.body) headers['Content-Type'] = 'application/json';

    const zoteroOpts = {
      headers,
      responseType: 'json',
      timeout: 30000,
      successCodes: false
    };
    if (opts.body) zoteroOpts.body = JSON.stringify(opts.body);

    for (let attempt = 0; attempt < 4; attempt++) {
      let xhr;
      try {
        xhr = await Zotero.HTTP.request('GET', this.BASE + path, zoteroOpts);
      }
      catch (e) {
        Zotero.debug('Zotero Graph S2 request error: ' + e);
        if (attempt === 3) throw e;
        await this.sleep(500 * (attempt + 1));
        continue;
      }
      if (xhr.status === 429 || xhr.status >= 500) {
        if (attempt === 3) {
          throw new Error(xhr.status === 429
            ? 'Semantic Scholar 接口限流（429）：请改用 OpenAlex 数据源，或在设置填写 API Key'
            : 'Semantic Scholar HTTP ' + xhr.status);
        }
        await this.sleep(700 * (attempt + 1));
        continue;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        throw new Error('Semantic Scholar HTTP ' + xhr.status);
      }
      let data = xhr.response;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); }
        catch (e) { throw new Error('Semantic Scholar 返回非 JSON 数据'); }
      }
      return data;
    }
  },

  async resolveSeed(query) {
    const raw = String(query || '').trim();
    if (!raw) throw new Error('请输入 DOI 或论文标题');
    const looksDOI = /^10\./i.test(raw) || /doi\.org\//i.test(raw);

    if (looksDOI) {
      const doi = ZoteroGraphIdentity.normalizeDOI(raw);
      const key = 'seed:doi:' + doi;
      return ZoteroGraphCache.wrap(key, async () => {
        const path = 'paper/DOI:' + encodeURIComponent(doi)
          + '?fields=' + encodeURIComponent(this.FIELDS_BASIC);
        return this.request(path);
      });
    }

    const path = 'paper/search?query=' + encodeURIComponent(raw)
      + '&limit=5&fields=' + encodeURIComponent(this.FIELDS_BASIC);
    const data = await this.request(path);
    const hits = data.data || [];
    if (!hits.length) throw new Error('未找到匹配的种子文献');
    const seed = hits[0];
    seed.needsConfirm = hits.length !== 1;
    seed.alternatives = hits.slice(1, 5);
    return seed;
  },

  async fetchPaged(path, fields, max) {
    const limitTotal = max || 1000;
    let offset = 0;
    const out = [];
    while (out.length < limitTotal) {
      const limit = Math.min(1000, limitTotal - out.length);
      const sep = path.includes('?') ? '&' : '?';
      const url = path + sep
        + 'fields=' + encodeURIComponent(fields)
        + '&limit=' + limit
        + '&offset=' + offset;
      const data = await this.request(url);
      const rows = data.data || [];
      out.push(...rows);
      if (rows.length < limit) break;
      offset += rows.length;
    }
    return out;
  },

  async mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await fn(items[index]);
      }
    };
    const count = Math.min(Math.max(1, limit), items.length);
    await Promise.all(Array.from({ length: count }, worker));
    return results;
  },

  serializeNeighborhood(raw) {
    return {
      seedId: raw.seedId,
      seedRefs: [...(raw.seedRefs || [])],
      candidates: (raw.candidates || []).map(paper => Object.assign({}, paper, {
        _refs: [...(paper._refs || [])],
        _citedBy: [...(paper._citedBy || [])]
      }))
    };
  },

  deserializeNeighborhood(raw) {
    return {
      seedId: raw.seedId,
      seedRefs: new Set(raw.seedRefs || []),
      candidates: (raw.candidates || []).map(paper => Object.assign({}, paper, {
        _refs: new Set(paper._refs || []),
        _citedBy: new Set(paper._citedBy || [])
      }))
    };
  },

  async loadNeighborhood(seedId) {
    const cacheKey = 'neighborhood:' + seedId;
    const cached = ZoteroGraphCache.get(cacheKey);
    if (cached) return this.deserializeNeighborhood(cached);

    const maxCandidates = Zotero.Prefs.get('extensions.zotero-graph.maxCandidates', true) || 60;
    const maxCitingPapers = Zotero.Prefs.get('extensions.zotero-graph.maxCitingPapers', true) || 20;

    const refRows = await this.fetchPaged(
      'paper/' + encodeURIComponent(seedId) + '/references',
      this.FIELDS_MIN,
      300
    );
    const citeRows = await this.fetchPaged(
      'paper/' + encodeURIComponent(seedId) + '/citations',
      this.FIELDS_MIN,
      300
    );

    const seedRefs = new Set();
    const candidates = [];
    const seen = new Set();
    const pick = row => row && (row.citedPaper || row.citingPaper || row.paper || row);

    for (const row of refRows) {
      const paper = pick(row);
      if (!paper || !paper.paperId) continue;
      seedRefs.add(paper.paperId);
      if (!seen.has(paper.paperId)) {
        seen.add(paper.paperId);
        candidates.push(Object.assign({}, paper, { relation: 'reference' }));
      }
    }
    for (const row of citeRows) {
      const paper = pick(row);
      if (!paper || !paper.paperId) continue;
      if (!seen.has(paper.paperId)) {
        seen.add(paper.paperId);
        candidates.push(Object.assign({}, paper, { relation: 'citation' }));
      }
    }

    candidates.sort((a, b) => (b.citationCount || 0) - (a.citationCount || 0));
    const top = candidates.slice(0, maxCandidates);
    const citingPapers = citeRows.slice(0, maxCitingPapers).map(pick).filter(p => p && p.paperId);

    await this.mapLimit(top, 5, async paper => {
      const rows = await this.fetchPaged(
        'paper/' + encodeURIComponent(paper.paperId) + '/references',
        'paperId',
        500
      );
      paper._refs = new Set(rows.map(pick).filter(p => p && p.paperId).map(p => p.paperId));
      return paper;
    });

    const citingRefSets = await this.mapLimit(citingPapers, 5, async paper => {
      const rows = await this.fetchPaged(
        'paper/' + encodeURIComponent(paper.paperId) + '/references',
        'paperId',
        500
      );
      return new Set(rows.map(pick).filter(p => p && p.paperId).map(p => p.paperId));
    });

    for (const paper of top) {
      paper._citedBy = new Set();
      citingRefSets.forEach((set, index) => {
        if (set.has(paper.paperId)) paper._citedBy.add(citingPapers[index].paperId);
      });
    }

    const result = { seedId, seedRefs, candidates: top };
    ZoteroGraphCache.set(cacheKey, this.serializeNeighborhood(result));
    return result;
  }
};
