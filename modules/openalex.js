var ZoteroGraphOpenAlex = {
  BASE: 'https://api.openalex.org/',
  // 不要传 select=...：Zotero 的 HTTP 层会把逗号二次编码成 %252C，
  // OpenAlex 收到未知字段名后返回 HTTP 400。默认响应已包含构图所需全部字段。
  SELECT: '',

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  shortId(value) {
    return String(value || '').split('/').filter(Boolean).pop() || '';
  },

  // 用 Zotero 特权网络栈，避免 fetch 在 chrome 文档被 CSP/CORS 拦截
  async request(path, options) {
    const opts = options || {};
    const method = opts.method || 'GET';
    const headers = { Accept: 'application/json' };
    const url = this.BASE + path;
    const zoteroOpts = {
      headers,
      responseType: 'json',
      timeout: 30000,
      successCodes: false,
      method
    };
    if (opts.body) zoteroOpts.body = JSON.stringify(opts.body);
    Zotero.debug('Zotero Graph OpenAlex GET ' + url);

    for (let attempt = 0; attempt < 4; attempt++) {
      let xhr;
      try {
        xhr = await Zotero.HTTP.request(method, url, zoteroOpts);
      }
      catch (e) {
        Zotero.debug('Zotero Graph OpenAlex request error: ' + e);
        if (attempt === 3) throw e;
        await this.sleep(500 * (attempt + 1));
        continue;
      }
      const status = xhr.status;
      if (status === 429 || status >= 500) {
        if (attempt === 3) {
          throw new Error(status === 429
            ? 'OpenAlex 接口限流（429），请稍后重试'
            : 'OpenAlex HTTP ' + status);
        }
        await this.sleep(700 * (attempt + 1));
        continue;
      }
      if (status !== 200) {
        // 记录响应片段，便于排查 400（常见是 select 参数被二次编码）
        let detail = '';
        try {
          detail = String(xhr.responseText || JSON.stringify(xhr.response)).slice(0, 300);
        } catch (e) {}
        Zotero.debug('Zotero Graph OpenAlex HTTP ' + status + ' url=' + url
          + ' finalURL=' + (xhr.responseURL || '?') + ' body=' + detail);
        throw new Error('OpenAlex HTTP ' + status + ' @ ' + path + (detail ? ' | ' + detail : ''));
      }
      let data = xhr.response;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); }
        catch (e) { throw new Error('OpenAlex 返回非 JSON 数据'); }
      }
      return data;
    }
  },

  /**
   * OpenAlex 原始响应 → 内部 paper 结构。
   *
   * 必须幂等：缓存（oa:raw:v2:*）里存的就是归一化后的对象，只有 paperId/externalIds，
   * 没有 id/display_name/authorships。曾经的 bug 是 loadNeighborhood 对缓存对象再
   * normalize 一次 → shortId(undefined)='' → 所有候选被 `if (!paperId) return` 丢掉，
   * 图谱窗口报「没有可用的参考文献/施引文献」，而条目面板（不走 normalize）正常显示。
   */
  normalize(paper, relation) {
    if (!paper) return null;
    if (paper.paperId || paper.externalIds) {
      const ext = paper.externalIds || {};
      return {
        paperId: String(paper.paperId || ''),
        externalIds: {
          DOI: ext.DOI || '',
          OpenAlexID: ext.OpenAlexID || String(paper.paperId || '')
        },
        title: paper.title || '(untitled)',
        year: paper.year || null,
        authors: paper.authors || [],
        citationCount: paper.citationCount || 0,
        venue: paper.venue || '',
        url: paper.url || '',
        relation: relation || paper.relation,
        _refs: new Set(paper._refs || [])
      };
    }

    const ids = paper.ids || {};
    const doi = String(paper.doi || ids.doi || '').replace(/^https?:\/\/doi\.org\//i, '');
    const authors = [];
    for (const a of (paper.authorships || []).slice(0, 8)) {
      const name = ((a || {}).author || {}).display_name || '';
      if (name) authors.push({ name });
    }
    const loc = paper.primary_location || {};
    const src = loc.source || {};
    return {
      paperId: this.shortId(paper.id),
      externalIds: { DOI: doi, OpenAlexID: this.shortId(paper.id) },
      title: paper.display_name || paper.title || '(untitled)',
      year: paper.publication_year || null,
      authors,
      citationCount: paper.cited_by_count || 0,
      venue: src.display_name || '',
      url: paper.id || '',
      relation,
      _refs: new Set((paper.referenced_works || []).map(x => this.shortId(x)))
    };
  },

  async resolveSeed(query) {
    const raw = String(query || '').trim();
    if (!raw) throw new Error('请输入 DOI 或论文标题');
    const looksDOI = /^10\./i.test(raw) || /doi\.org\//i.test(raw);

    if (looksDOI) {
      const doi = raw.replace(/^https?:\/\/doi\.org\//i, '').replace(/^doi:\s*/i, '').trim();
      const key = 'oa:seed:doi:' + doi;
      return ZoteroGraphCache.wrap(key, async () => {
        // works/doi:<doi> 对含斜杠的 DOI 在 Zotero 网络栈下易返回 400/404；
        // 改用 filter=doi:，命中率更稳且即便查不到也返回 200 + count=0，便于给出明确提示。
        // 不要整体 encodeURIComponent：Zotero 的 URL 处理对 %2F 不稳定，
        // 只转义真正会造成歧义的字符，保留 DOI 内的 / 和 -。
        const safeDoi = doi.replace(/\s+/g, '%20').replace(/&/g, '%26').replace(/#/g, '%23');
        const data = await this.request('works?filter=doi:' + safeDoi);
        const hits = data.results || [];
        if (!hits.length) {
          throw new Error('OpenAlex 未找到 DOI「' + doi
            + '」。请核对 DOI 是否完整（图书 DOI 常在末尾带 -3 等后缀），或直接输入论文标题检索。');
        }
        return this.normalize(hits[0], 'seed');
      });
    }

    const key = 'oa:seed:title:' + raw.toLowerCase();
    return ZoteroGraphCache.wrap(key, async () => {
      const data = await this.request('works?search=' + encodeURIComponent(raw)
        + '&per-page=5');
      const hits = data.results || [];
      if (!hits.length) throw new Error('OpenAlex 未找到匹配的种子文献');
      const seed = this.normalize(hits[0], 'seed');
      seed.needsConfirm = hits.length !== 1;
      seed.alternatives = hits.slice(1).map(h => this.normalize(h, 'candidate'));
      return seed;
    });
  },

  // 精简记录：用于持久化与条目面板展示，去掉内部 Set 字段
  slim(paper) {
    return {
      paperId: paper.paperId,
      title: paper.title,
      year: paper.year,
      authors: paper.authors,
      venue: paper.venue,
      externalIds: paper.externalIds,
      citationCount: paper.citationCount,
      url: paper.url
    };
  },

  deserializeRaw(payload) {
    const toPaper = p => Object.assign({}, p, {
      _refs: new Set(p._refs || []),
      _citedBy: new Set()
    });
    return {
      seedId: payload.seedId,
      seedPaper: payload.seedPaper,
      seedRefs: new Set(payload.seedRefs || []),
      refPapers: (payload.refPapers || []).map(toPaper),
      citePapers: (payload.citePapers || []).map(toPaper)
    };
  },

  /**
   * 原始邻域：种子 + 参考文献全集 + 施引文献全集。
   * 图谱构图（loadNeighborhood）和条目面板（loadRelations）共用这一份缓存，
   * 避免同一篇文献在两个入口各拉一遍网络。
   */
  async loadRaw(seedId) {
    const cacheKey = 'oa:raw:v2:' + seedId;
    const cached = ZoteroGraphCache.get(cacheKey);
    if (cached) return this.deserializeRaw(cached);

    const maxCitingPapers = Zotero.Prefs.get('extensions.zotero-graph.maxCitingPapers', true) || 20;

    // 1) 种子元数据 + 参考文献 ID 列表
    const seedData = await this.request('works/' + encodeURIComponent(seedId));
    const seedPaper = this.normalize(seedData, 'seed');
    const seedRefs = new Set((seedData.referenced_works || []).map(x => this.shortId(x)));

    // 2) 参考文献元数据（分批，OpenAlex 单次 OR 上限 50）
    const refIds = [...seedRefs].filter(Boolean).slice(0, 200);
    const refRows = [];
    for (let i = 0; i < refIds.length; i += 50) {
      const batch = refIds.slice(i, i + 50);
      // OpenAlex 的 OR 只允许同一字段多值：openalex_id:A|B|C。
      // 写成 openalex_id:A|openalex_id:B 会被判为跨 filter OR 并返回 HTTP 400。
      const filter = 'openalex_id:' + batch.join('|');
      const data = await this.request('works?filter=' + encodeURIComponent(filter)
        + '&per-page=50');
      refRows.push(...(data.results || []));
    }

    // 3) 施引文献
    const citeData = await this.request('works?filter=cites:' + encodeURIComponent(seedId)
      + '&per-page=' + Math.min(50, Math.max(1, maxCitingPapers)));
    const citeRows = citeData.results || [];

    const serializePaper = (p, relation) => {
      const n = this.normalize(p, relation);
      return Object.assign({}, n, { _refs: [...(n._refs || [])] });
    };
    const payload = {
      seedId,
      seedPaper,
      seedRefs: [...seedRefs],
      refPapers: refRows.map(p => serializePaper(p, 'reference')),
      citePapers: citeRows.map(p => serializePaper(p, 'citation'))
    };
    ZoteroGraphCache.set(cacheKey, payload);
    return this.deserializeRaw(payload);
  },

  /** 条目面板用：只取引用 / 施引两类记录，附带方向标注所需的原始字段 */
  async loadRelations(seedId) {
    const raw = await this.loadRaw(seedId);
    const dedupe = list => {
      const seen = new Set([seedId]);
      const out = [];
      for (const p of list) {
        if (!p.paperId || seen.has(p.paperId)) continue;
        seen.add(p.paperId);
        out.push(this.slim(p));
      }
      return out;
    };
    return {
      seedId,
      seedPaper: raw.seedPaper,
      references: dedupe(raw.refPapers),
      citations: dedupe(raw.citePapers)
    };
  },

  /**
   * 从原始邻域构造构图候选（纯函数，可单测）。
   * 关键：raw.refPapers / citePapers 已经是归一化对象，这里只能「拷贝 + 打关系标记」，
   * 绝不能再 normalize 一遍（那会把 paperId 清空，导致候选全丢）。
   */
  candidatesFromRaw(raw, maxCandidates) {
    const seedIds = new Set(
      [raw.seedId].concat((raw.seedPapers || []).map(p => p && p.paperId)).filter(Boolean)
    );
    const limit = Number.isFinite(maxCandidates) && maxCandidates > 0 ? maxCandidates : 60;
    const seen = new Set(seedIds);
    const candidates = [];

    const add = (paper, relation) => {
      const pid = String((paper && paper.paperId) || '');
      if (!pid || seen.has(pid)) return;
      seen.add(pid);
      candidates.push({
        paperId: pid,
        externalIds: Object.assign({}, paper.externalIds || {}),
        title: paper.title || '(untitled)',
        year: paper.year || null,
        authors: paper.authors || [],
        citationCount: paper.citationCount || 0,
        venue: paper.venue || '',
        url: paper.url || '',
        relation,
        _refs: new Set(paper._refs || []),
        _citedBy: new Set()
      });
    };
    for (const p of (raw.refPapers || [])) add(p, 'reference');
    for (const p of (raw.citePapers || [])) add(p, 'citation');
    candidates.sort((a, b) => (b.citationCount || 0) - (a.citationCount || 0));
    const top = candidates.slice(0, limit);

    // 共引：施引文献的参考文献集合里出现的候选，记下是哪些施引文献共引了它
    const topById = new Map(top.map(p => [p.paperId, p]));
    for (const c of (raw.citePapers || [])) {
      for (const refId of (c._refs || [])) {
        const target = topById.get(refId);
        if (target) target._citedBy.add(c.paperId);
      }
    }
    return top;
  },

  async loadNeighborhood(seedId) {
    const raw = await this.loadRaw(seedId);
    const maxCandidates = Zotero.Prefs.get('extensions.zotero-graph.maxCandidates', true) || 60;
    const top = this.candidatesFromRaw(raw, maxCandidates);

    return {
      seedId,
      seedRefs: raw.seedRefs,
      seedPaper: raw.seedPaper,
      candidates: top,
      // 持久化用的全量记录（带类型标注），由 relations 模块写入本地存储
      references: raw.refPapers.map(p => this.slim(p)),
      citations: raw.citePapers.map(p => this.slim(p))
    };
  }
};
