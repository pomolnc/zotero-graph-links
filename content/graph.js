var ZoteroGraphUI = {
  state: {
    args: null,
    seedItem: null,
    // 多选种子：右键菜单一次传入多条条目时，全部作为种子构图
    itemIDs: [],
    seedItems: [],
    seedItemByPaper: new Map(),
    rawGraph: null,
    graph: null,
    layout: null,
    selectedId: null,
    timer: null,
    // 视图变换：translate(x,y) scale(k)，作用于统一 viewport 层
    view: { x: 0, y: 0, k: 1 },
    viewport: null,
    drag: null,
    // 力导向参数：滑块实时修改，tick() 每帧读取
    force: { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
    alpha: 1
  },

  reportError(message) {
    try {
      Zotero.debug('Zotero Graph Links UI error: ' + message);
      const status = document.getElementById('status');
      if (status) status.textContent = '错误：' + message;
      const boot = document.getElementById('bootStatus');
      if (boot) { boot.textContent = '图谱初始化失败：' + message; boot.className = 'zg-boot zg-boot-error'; }
    }
    catch (e) {}
  },

  /**
   * 主题：与 Zotero 主窗口外观保持一致。
   * Zotero 的「外观」设置写在 browser.theme.toolbar-theme：0=深色 1=浅色 2=跟随系统。
   * 这个窗口不继承主窗的 prefers-color-scheme 强制值，所以必须自己读偏好再落到
   * <html data-theme> 上，style.css 里两套 --zg-* 令牌据此切换。
   */
  resolveDark() {
    let pref = null;
    try { pref = Zotero.Prefs.get('browser.theme.toolbar-theme', true); }
    catch (e) { pref = null; }
    if (pref === 0) return true;
    if (pref === 1) return false;
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches; }
    catch (e) { return false; }
  },

  applyTheme() {
    const dark = this.resolveDark();
    const next = dark ? 'dark' : 'light';
    const root = document.documentElement;
    if (root.getAttribute('data-theme') !== next) root.setAttribute('data-theme', next);
    if (this._themeBound) return;
    this._themeBound = true;
    // 主窗口切浅色/深色时立刻跟随（同一个 pref）
    try {
      this._themeObserver = { observe: () => this.applyTheme() };
      Services.prefs.addObserver('browser.theme.toolbar-theme', this._themeObserver);
    }
    catch (e) { this._themeObserver = null; }
    try {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      if (mql.addEventListener) mql.addEventListener('change', () => this.applyTheme());
    }
    catch (e) {}
    window.addEventListener('unload', () => {
      try {
        if (this._themeObserver) {
          Services.prefs.removeObserver('browser.theme.toolbar-theme', this._themeObserver);
        }
      }
      catch (e) {}
      this._themeObserver = null;
    }, { once: true });
  },

  init(args) {
    Zotero.debug('Zotero Graph Links UI: init begin');
    // 先定主题再渲染，避免首帧白底
    this.applyTheme();
    this.state.args = args || (window.arguments && window.arguments[0]) || {};
    window.addEventListener('error', event => {
      this.reportError(event.message + ' @ ' + event.filename + ':' + event.lineno);
    });
    window.addEventListener('unhandledrejection', event => {
      this.reportError('Promise: ' + event.reason);
    });

    const required = ['buildBtn', 'resetBtn', 'applyFilterBtn', 'clearFilterBtn',
      'openBtn', 'importBtn', 'csvBtn', 'svgBtn', 'minSim', 'minSimValue',
      'seedInput', 'status', 'graph', 'detail', 'zoomIn', 'zoomOut',
      'zoomReset', 'resetView', 'fitView', 'zoomValue',
      'repulsion', 'repulsionValue', 'attraction', 'attractionValue',
      'linkDistance', 'linkDistanceValue', 'resetForces'];
    for (const id of required) {
      if (!document.getElementById(id)) { this.reportError('缺少 DOM 节点 #' + id); return; }
    }

    try {
      document.getElementById('buildBtn').addEventListener('click', () => this.build());
      document.getElementById('resetBtn').addEventListener('click', () => this.render(this.state.rawGraph));
      document.getElementById('applyFilterBtn').addEventListener('click', () => this.applyFilters());
      document.getElementById('clearFilterBtn').addEventListener('click', () => this.clearFilters());
      document.getElementById('openBtn').addEventListener('click', () => this.openSelected());
      document.getElementById('importBtn').addEventListener('click', () => this.importSelected());
      document.getElementById('csvBtn').addEventListener('click', () => this.exportCSV());
      document.getElementById('svgBtn').addEventListener('click', () => this.exportSVG());
      document.getElementById('minSim').addEventListener('input', event => {
        document.getElementById('minSimValue').textContent = event.target.value + '%';
      });
      document.getElementById('zoomIn').addEventListener('click', () => this.zoomCenter(1.2));
      document.getElementById('zoomOut').addEventListener('click', () => this.zoomCenter(1 / 1.2));
      document.getElementById('zoomReset').addEventListener('click', () => this.resetView());
      document.getElementById('resetView').addEventListener('click', () => this.resetView());
      document.getElementById('fitView').addEventListener('click', () => this.fitView());
      this.bindForceControls();
      this.readForces();

      this.bindGraphEvents();
      this.drawPlaceholder();

      const argIDs = Array.isArray(this.state.args.itemIDs)
        ? this.state.args.itemIDs.filter(id => Number.isInteger(id))
        : [];
      this.state.itemIDs = argIDs;
      if (argIDs.length) {
        this.prefillSeed(argIDs[0]);
        if (argIDs.length > 1) {
          this.setStatus('已选 ' + argIDs.length + ' 篇文献，将作为多种子合并构图');
        }
        // 右键菜单入口：打开即生成，不需要用户再点一次
        if (this.state.args.autoBuild) {
          setTimeout(() => {
            try { this.build(); }
            catch (e) { this.reportError(String(e && e.message ? e.message : e)); }
          }, 350);
        }
      }
      Zotero.debug('Zotero Graph Links UI: init done, buildBtn bound, items=' + argIDs.length);
    }
    catch (e) {
      this.reportError(String(e && e.message ? e.message : e));
    }
  },

  drawPlaceholder() {
    const svg = document.getElementById('graph');
    if (!svg || svg.childNodes.length) return;
    const text = svgEl('text', {
      x: '400', y: '300', 'text-anchor': 'middle', class: 'zg-placeholder'
    });
    text.textContent = '输入 DOI 或标题，点击「生成图谱」';
    svg.appendChild(text);
  },

  setStatus(message) {
    const status = document.getElementById('status');
    if (status) status.textContent = message;
    // 同步到画布中央横幅：底部状态栏在部分窗口高度下不可见，导致“点了没反应”
    const banner = document.getElementById('canvasBanner');
    if (banner) {
      banner.textContent = message;
      banner.classList.remove('zg-canvas-banner-error');
      banner.hidden = false;
    }
    Zotero.debug('Zotero Graph Links status: ' + message);
  },

  setBannerError(message) {
    const banner = document.getElementById('canvasBanner');
    if (banner) {
      banner.textContent = '⚠ ' + message;
      banner.classList.add('zg-canvas-banner-error');
      banner.hidden = false;
    }
    const status = document.getElementById('status');
    if (status) status.textContent = message;
  },

  async prefillSeed(itemID) {
    try {
      const ids = this.state.itemIDs && this.state.itemIDs.length
        ? this.state.itemIDs : [itemID];
      const items = [];
      for (const id of ids) {
        const item = await Zotero.Items.getAsync(id);
        if (item && (!item.isRegularItem || item.isRegularItem())) items.push(item);
      }
      if (!items.length) return;
      this.state.seedItems = items;
      this.state.seedItem = items[0];

      const doi = items[0].getField('DOI');
      document.getElementById('seedInput').value = doi || items[0].getField('title') || '';

      if (items.length > 1) {
        const names = items
          .map(it => String(it.getField('title') || '').slice(0, 20))
          .join(' / ');
        this.setStatus('多种子模式（' + items.length + ' 篇）：' + names);
      }
      else if (!doi) {
        this.setStatus('未检测到 DOI，将按标题检索；建议手工填入 DOI 以提高精度。');
      }
    }
    catch (e) {
      this.setStatus('读取种子条目失败：' + e);
    }
  },

  async build() {
    const query = document.getElementById('seedInput').value.trim();
    const itemIDs = (this.state.itemIDs || []).slice(0, 8);
    Zotero.debug('Zotero Graph Links UI: build clicked, query=' + query
      + ' items=' + itemIDs.length);
    if (!query && !itemIDs.length) { this.setStatus('请输入 DOI 或论文标题'); return; }

    const buildBtn = document.getElementById('buildBtn');
    if (buildBtn) buildBtn.disabled = true;

    try {
      this.setStatus('初始化缓存…');
      await ZoteroGraphCache.init();
      await ZoteroGraphRelations.init();
      // 本轮网络失败原因（若有），用于本地兜底成功/失败时的说明
      this.state.networkError = '';

      // 选择数据源：OpenAlex 免 key、无 429，作为默认优先源；
      // Semantic Scholar 仅在设置里明确指定且提供 API Key 时作为首选，否则仅作为降级源。
      let provider = prefStr('extensions.zotero-graph.provider', 'openalex');
      if (provider !== 'semanticScholar' && provider !== 'openalex') provider = 'openalex';
      const apiKey = prefStr('extensions.zotero-graph.apiKey', '');
      if (provider === 'semanticScholar' && !apiKey) provider = 'openalex';
      const argProvider = this.state.args && this.state.args.provider;
      if (argProvider === 'semanticScholar' && apiKey) provider = 'semanticScholar';

      const source = provider === 'openalex' ? ZoteroGraphOpenAlex : ZoteroGraphS2;
      const providerName = provider === 'openalex' ? 'OpenAlex' : 'Semantic Scholar';

      const seeds = [];
      let seedPrimary = null;

      if (itemIDs.length > 1) {
        // 多种子模式：条目列表多选后右键触发。逐条解析，单条失败不影响整体。
        const items = [];
        for (const id of itemIDs) {
          try {
            const item = await Zotero.Items.getAsync(id);
            if (item) items.push(item);
          }
          catch (e) {
            Zotero.debug('Zotero Graph Links UI: getAsync failed for ' + id + ': ' + e);
          }
        }
        this.setStatus('多种子模式：解析 ' + items.length + ' 篇文献…');

        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const title = String(item.getField('title') || '(无标题)').slice(0, 28);
          this.setStatus('解析第 ' + (i + 1) + '/' + items.length + ' 篇：' + title);
          const queries = [item.getField('DOI'), item.getField('title')]
            .map(x => String(x || '').trim())
            .filter(Boolean);

          let resolved = null;
          for (const q of queries) {
            try { resolved = await source.resolveSeed(q); break; }
            catch (e) {
              Zotero.debug('Zotero Graph Links UI: multi seed resolve failed for '
                + title + ' q=' + q + ': ' + e);
            }
          }
          if (!resolved) continue;

          try {
            const raw = await source.loadNeighborhood(resolved.paperId);
            seeds.push({ item, seed: resolved, raw });
            if (!seedPrimary) seedPrimary = resolved;
          }
          catch (e) {
            Zotero.debug('Zotero Graph Links UI: multi seed neighborhood failed: ' + e);
          }
        }
        if (!seeds.length) {
          throw new Error('已选 ' + itemIDs.length + ' 篇文献都没能解析出引用数据，请检查 DOI 或标题');
        }
        if (seeds.length < itemIDs.length) {
          Zotero.debug('Zotero Graph Links UI: multi seed partial, ok=' + seeds.length);
        }
      }
      else {
        this.setStatus('解析种子文献（' + providerName + '）…');
        let seed;
        let raw;
        try {
          seed = await source.resolveSeed(query);
          Zotero.debug('Zotero Graph Links UI: seed=' + (seed && seed.paperId));
          if (seed.needsConfirm) {
            this.setStatus('标题检索返回多条结果，已取第一条：' + seed.title + '；建议改用 DOI。');
          }
          this.setStatus('拉取参考文献与施引文献…');
          raw = await source.loadNeighborhood(seed.paperId);
        }
        catch (e) {
          // 主源失败不立即放弃：先用 Zotero 种子条目的标题重试（DOI 可能不完整/失效），
          // 再按配置跨源降级；无 Key 的 Semantic Scholar 直接跳过，避免无意义的 429。
          Zotero.debug('Zotero Graph Links UI: primary source failed: ' + e);
          const msg = err => String(err && err.message ? err.message : err);
          const errors = [providerName + '：' + msg(e)];

          let title = '';
          try {
            title = this.state.seedItem
              ? String(this.state.seedItem.getField('title') || '').trim() : '';
          }
          catch (ignore) {}
          if (title && title.toLowerCase() !== query.toLowerCase()) {
            try {
              this.setStatus('DOI 检索失败，改用 Zotero 条目标题重试…');
              seed = await source.resolveSeed(title);
              raw = await source.loadNeighborhood(seed.paperId);
              if (seed.needsConfirm) {
                this.setStatus('标题检索返回多条结果，已取第一条：' + seed.title + '；建议改用完整 DOI。');
              }
            }
            catch (e2) {
              errors.push('标题重试：' + msg(e2));
            }
          }

          if (!raw) {
            const fallback = provider === 'openalex' ? ZoteroGraphS2 : ZoteroGraphOpenAlex;
            const fallbackName = provider === 'openalex' ? 'Semantic Scholar' : 'OpenAlex';
            if (provider === 'openalex' && !apiKey) {
              errors.push('Semantic Scholar：未配置 API Key，已跳过（匿名请求会限流 429）');
            }
            else {
              this.setStatus('主数据源失败，切换 ' + fallbackName + '…');
              try {
                seed = await fallback.resolveSeed(query);
                raw = await fallback.loadNeighborhood(seed.paperId);
              }
              catch (e3) {
                errors.push(fallbackName + '：' + msg(e3));
              }
            }
          }
          if (!raw) {
            // 网络全失败也不立刻放弃：后面的本地兜底会用条目窗口已保存的记录构图
            this.state.networkError = errors.join('；');
            Zotero.debug('Zotero Graph Links UI: network failed, fallback to local: '
              + this.state.networkError);
          }
        }

        seedPrimary = seed;
        if (raw) seeds.push({ item: this.state.seedItem, seed, raw });
      }

      let seedIds = seeds.filter(s => s.seed).map(s => s.seed.paperId);
      Zotero.debug('Zotero Graph Links UI: seeds=' + seedIds.join(','));

      let raw = seeds.length > 1
        ? this.mergeRaw(seeds)
        : (seeds[0] ? seeds[0].raw : null);
      let usedLocal = false;

      // 兜底：网络侧没有可用邻域（OpenAlex 缺 referenced_works、接口超时/限流），
      // 但条目窗口已经存过引用/施引数据 —— 直接用本地记录构图，两个入口数据一致。
      if (!raw || !raw.candidates || !raw.candidates.length) {
        const local = this.rawFromLocalRelations(seeds);
        if (local) {
          raw = local;
          seedIds = local.seedIds;
          usedLocal = true;
          Zotero.debug('Zotero Graph Links UI: built from local relations, records='
            + raw.candidates.length);
        }
      }

      if (!raw || !raw.candidates || !raw.candidates.length) {
        throw new Error(this.state.networkError || '该文献没有可用的参考文献/施引文献，无法构图');
      }
      if (usedLocal) {
        this.setStatus('网络侧没有可用邻域，改用本地已保存的引用/施引数据（'
          + raw.candidates.length + ' 条）构图…');
      }

      this.setStatus('建立 Zotero 本地索引…');
      const libraryIDs = await ZoteroGraphIdentity.getScopeLibraryIDs();
      const index = await ZoteroGraphIdentity.buildIndex(libraryIDs);

      this.setStatus(seeds.length > 1
        ? '计算 ' + seeds.length + ' 篇种子的共引与文献耦合…'
        : '计算共引与文献耦合…');
      const graph = ZoteroGraphSimilarity.buildGraph(raw, seedIds, {
        maxNodes: prefNum('extensions.zotero-graph.maxNodes', 60),
        minShared: prefNum('extensions.zotero-graph.minShared', 2),
        maxEdgesPerNode: prefNum('extensions.zotero-graph.maxEdgesPerNode', 6)
      });

      // 用数据源返回的真实种子元数据替换占位节点
      for (const entry of seeds) {
        if (!entry.seed) continue;
        const node = graph.nodes.find(n => n.relation === 'seed'
          && n.paperId === entry.seed.paperId);
        if (!node) continue;
        node.title = entry.seed.title || node.title;
        node.year = entry.seed.year || node.year;
        node.citationCount = entry.seed.citationCount || 0;
      }

      // 本地匹配：种子节点直接对应到选中条目，其余按 DOI/标题匹配
      this.state.seedItemByPaper = new Map();
      for (const entry of seeds) {
        if (entry.item && entry.seed) {
          this.state.seedItemByPaper.set(entry.seed.paperId, entry.item);
        }
      }
      if (usedLocal && this.state.seedItem) {
        for (const sid of seedIds) {
          if (!this.state.seedItemByPaper.has(sid)) {
            this.state.seedItemByPaper.set(sid, this.state.seedItem);
          }
        }
      }
      for (const node of graph.nodes) {
        const owner = this.state.seedItemByPaper.get(node.paperId);
        if (owner) {
          node.local = { level: 'matched', item: owner, reason: 'seed item', score: 1 };
        }
        else {
          node.local = ZoteroGraphIdentity.match(node, index);
        }
      }

      // 持久化：把本次拉到的引用/施引记录按条目写入本地存储，
      // 条目窗口的两个栏目直接复用，不必重新联网。
      // 本轮数据本身来自本地时不要回写，否则会用空的 references/citations 覆盖已有记录。
      if (!usedLocal) {
        try {
          this.setStatus('保存引用与施引数据…');
          await this.persistRelations(seeds, index, provider);
        }
        catch (e) {
          Zotero.debug('Zotero Graph Links UI: persist failed: ' + e);
        }
      }

      Zotero.debug('Zotero Graph Links UI: graph nodes=' + graph.nodes.length
        + ' edges=' + graph.edges.length);
      this.state.rawGraph = graph;
      this.render(graph);
      const suffix = seeds.length > 1 ? '（' + seeds.length + ' 篇种子）' : '';
      this.setStatus('完成' + suffix + '：' + graph.nodes.length + ' 个节点，'
        + graph.edges.length + ' 条边。');
      Zotero.debug('Zotero Graph Links UI: render done');
    }
    catch (e) {
      const msg = String(e && e.message ? e.message : e);
      Zotero.debug('Zotero Graph Links build failed: ' + msg + '\n' + (e && e.stack || ''));
      this.setBannerError('生成失败：' + msg);
    }
    finally {
      if (buildBtn) buildBtn.disabled = false;
    }
  },

  /**
   * 用条目窗口已保存的引用/施引记录拼一份 raw（离线可构图）。
   *
   * 与网络路径的唯一差异：本地记录里没有每篇文献的 referenced_works，
   * 所以只有「种子—文献」的骨架边，没有文献之间的共引/耦合边；
   * 节点集合、方向（reference/citation）与条目面板完全一致。
   */
  rawFromLocalRelations(seeds) {
    const entries = [];
    for (const entry of (seeds || [])) {
      if (entry.item) entries.push({ item: entry.item, seedId: entry.seed && entry.seed.paperId });
    }
    if (!entries.length && this.state.seedItem) {
      entries.push({ item: this.state.seedItem, seedId: null });
    }

    const seedIds = [];
    const seedPapers = [];
    const seedRefsById = {};
    const candidates = [];
    const seen = new Set();

    for (const { item, seedId } of entries) {
      let record = null;
      try { record = ZoteroGraphRelations.get(item); }
      catch (e) { record = null; }
      if (!record || !Array.isArray(record.records) || !record.records.length) continue;

      const sid = seedId || (record.seed && record.seed.paperId) || ('item-' + item.id);
      if (seen.has(sid)) continue;
      seen.add(sid);
      seedIds.push(sid);
      seedPapers.push({
        paperId: sid,
        title: (record.seed && record.seed.title)
          || String(item.getField('title') || '(未命名条目)'),
        year: (record.seed && record.seed.year) || null,
        citationCount: 0
      });
      seedRefsById[sid] = [];

      for (const r of record.records) {
        const pid = String(r.paperId || '');
        if (!pid || seen.has(pid)) continue;
        seen.add(pid);
        candidates.push({
          paperId: pid,
          externalIds: { DOI: String(r.doi || '') },
          title: String(r.title || '(untitled)'),
          year: r.year || null,
          authors: (r.authors || []).map(name => ({ name: String(name) })),
          venue: String(r.venue || ''),
          citationCount: Number(r.citationCount) || 0,
          url: String(r.url || ''),
          relation: r.type === 'citation' ? 'citation' : 'reference',
          _refs: new Set(),
          _citedBy: new Set(),
          _seedIds: [sid]
        });
      }
    }

    if (!seedIds.length || !candidates.length) return null;
    return {
      seedIds,
      seedPapers,
      seedRefs: new Set(),
      seedRefsById,
      candidates,
      references: [],
      citations: [],
      fromLocal: true
    };
  },

  /** 多个种子的邻域合并成一份 raw，供 buildGraph 统一构图 */
  mergeRaw(seeds) {
    const merged = {
      seedRefs: new Set(),
      seedRefsById: {},
      seedPapers: [],
      candidates: [],
      references: [],
      citations: []
    };
    const byId = new Map();
    for (const entry of seeds) {
      const sid = entry.seed.paperId;
      merged.seedPapers.push({
        paperId: sid,
        title: entry.seed.title,
        year: entry.seed.year,
        citationCount: entry.seed.citationCount || 0
      });
      const refs = [...(entry.raw.seedRefs || [])];
      merged.seedRefsById[sid] = refs;
      for (const id of refs) merged.seedRefs.add(id);

      for (const candidate of (entry.raw.candidates || [])) {
        if (!candidate.paperId) continue;
        const existing = byId.get(candidate.paperId);
        if (existing) {
          if (!existing._seedIds.includes(sid)) existing._seedIds.push(sid);
          continue;
        }
        const copy = Object.assign({}, candidate, {
          _refs: candidate._refs instanceof Set
            ? candidate._refs : new Set(candidate._refs || []),
          _citedBy: candidate._citedBy instanceof Set
            ? candidate._citedBy : new Set(candidate._citedBy || []),
          _seedIds: [sid]
        });
        byId.set(candidate.paperId, copy);
        merged.candidates.push(copy);
      }
    }
    return merged;
  },

  /** 写入本地持久化：每个种子条目一份引用/施引记录 */
  async persistRelations(seeds, index, provider) {
    const matchFn = paper => (index
      ? ZoteroGraphIdentity.match(paper, index)
      : { level: 'missing' });
    for (const entry of seeds) {
      if (!entry.item || !entry.item.key) continue;
      const references = (entry.raw.references || [])
        .map(p => ZoteroGraphRelations.toRecord(p, 'reference', matchFn));
      const citations = (entry.raw.citations || [])
        .map(p => ZoteroGraphRelations.toRecord(p, 'citation', matchFn));
      if (!references.length && !citations.length) continue;
      try {
        const saved = await ZoteroGraphRelations.saveForItem(entry.item, {
          provider,
          seed: {
            paperId: entry.seed.paperId,
            title: entry.seed.title,
            doi: (entry.seed.externalIds && entry.seed.externalIds.DOI) || '',
            year: entry.seed.year || null
          },
          references,
          citations
        });
        if (saved && saved.persisted === false) {
          Zotero.debug('Zotero Graph Links UI: relations NOT persisted for item '
            + entry.item.key + ': ' + (ZoteroGraphRelations.lastError || 'unknown'));
        }
        else {
          Zotero.debug('Zotero Graph Links UI: relations saved for item '
            + entry.item.key + ' refs=' + references.length + ' cits=' + citations.length);
        }
      }
      catch (e) {
        Zotero.debug('Zotero Graph Links UI: relations save failed: ' + e);
      }
    }
  },

  filteredGraph() {
    const source = this.state.rawGraph;
    if (!source) return null;
    const status = document.getElementById('statusFilter').value;
    const text = document.getElementById('searchInput').value.trim().toLowerCase();
    const minSim = Number(document.getElementById('minSim').value) / 100;
    const from = Number(document.getElementById('yearFrom').value) || 0;
    const to = Number(document.getElementById('yearTo').value) || 9999;

    // 节点只受“收录状态 / 标题 / 年份”影响；“最小关联度”不再隐藏节点
    const nodes = source.nodes.filter(node => {
      if (node.relation === 'seed') return true;
      const level = node.local ? node.local.level : 'missing';
      if (status !== 'all' && level !== status) return false;
      if (text && !String(node.title || '').toLowerCase().includes(text)) return false;
      const year = Number(node.year) || 0;
      if (from && year && year < from) return false;
      if (to < 9999 && year && year > to) return false;
      return true;
    });

    // 阈值作用于边权：只隐藏低权重连线，节点保留
    const ids = new Set(nodes.map(node => node.id));
    const edges = source.edges.filter(edge =>
      ids.has(edge.source) && ids.has(edge.target) && (edge.sim || 0) >= minSim);
    return { nodes, edges };
  },

  applyFilters() {
    const graph = this.filteredGraph();
    if (!graph) return;
    this.render(graph);
    this.setStatus('筛选后：' + graph.nodes.length + ' 个节点，' + graph.edges.length + ' 条边。');
  },

  clearFilters() {
    document.getElementById('statusFilter').value = 'all';
    document.getElementById('searchInput').value = '';
    document.getElementById('minSim').value = '0';
    document.getElementById('minSimValue').textContent = '0%';
    document.getElementById('yearFrom').value = '';
    document.getElementById('yearTo').value = '';
    if (this.state.rawGraph) this.render(this.state.rawGraph);
  },

  render(graph) {
    if (!graph) return;
    const banner = document.getElementById('canvasBanner');
    if (banner) banner.hidden = true;
    const svg = document.getElementById('graph');
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    // 统一 viewport：所有边/节点都挂在其下，缩放平移只改这一层
    this.state.viewport = svgEl('g', { class: 'zg-viewport' });
    svg.appendChild(this.state.viewport);
    const viewport = this.state.viewport;

    const layout = this.makeLayout(graph);
    this.state.graph = graph;
    this.state.layout = layout;

    // 半径按“与种子的关联度”映射，先建好 sim 查询表
    // 多种子时所有种子节点都参与，simToSeed 取「任一」种子边上的最大值
    const seedNodes = graph.nodes.filter(n => n.relation === 'seed');
    const seedIDSet = new Set(seedNodes.map(n => n.id));
    const seedID = seedNodes.length ? seedNodes[0].id : null;
    const simToSeed = new Map();
    for (const edge of graph.edges) {
      if (seedIDSet.has(edge.source)) {
        simToSeed.set(edge.target, Math.max(simToSeed.get(edge.target) || 0, edge.sim || 0));
      }
      if (seedIDSet.has(edge.target)) {
        simToSeed.set(edge.source, Math.max(simToSeed.get(edge.source) || 0, edge.sim || 0));
      }
    }
    this.state.simToSeed = simToSeed;
    this.state.seedID = seedID;
    this.state.seedIDSet = seedIDSet;

    const edgeElements = layout.edges.map(edge => {
      // 内联 stroke 作为保底：即使外部 CSS 未加载，连线也不会完全不可见
      const line = svgEl('line', {
        class: 'zg-edge' + (edge.kind === 'seed' ? ' seed' : ''),
        stroke: edge.kind === 'seed'
          ? this.themeVar('--zg-edge-seed', '#dfa63c')
          : this.themeVar('--zg-edge', '#a3a3a3'),
        'stroke-width': edge.kind === 'seed' ? '2' : '1.5',
        'stroke-opacity': edge.kind === 'seed' ? '0.9' : '0.7'
      });
      viewport.appendChild(line);
      edge.element = line;
      // 同步挂到原始 graph.edges，selectNode() 才能切换 path 类
      if (edge.original) edge.original.element = line;
      return line;
    });

    const nodeElements = layout.nodes.map(node => {
      const level = node.local ? node.local.level : 'missing';
      const group = svgEl('g', {
        class: 'zg-node ' + level + (node.relation === 'seed' ? ' seed' : '')
      });
      group.addEventListener('click', () => {
        if (this.state.suppressClick) { this.state.suppressClick = false; return; }
        this.selectNode(node.id);
      });
      group.addEventListener('dblclick', () => {
        this.selectNode(node.id);
        this.openSelected();
      });

      const style = this.nodeStyle(level);
      const r = this.nodeRadius(node);
      node.r = r;
      const circle = svgEl('circle', { r: String(r), fill: style.fill, stroke: style.stroke });
      if (level === 'ambiguous') circle.setAttribute('stroke-dasharray', '4 3');

      const text = svgEl('text', { x: '0', y: String(r + 14), 'text-anchor': 'middle', 'font-size': '11' });
      text.textContent = this.nodeLabel(node);
      const title = svgEl('title');
      const sim = seedIDSet.has(node.id) ? 1 : (simToSeed.get(node.id) || 0);
      title.textContent = (node.title || '') + ' · 关联度 ' + (sim * 100).toFixed(1) + '%';

      group.appendChild(circle);
      group.appendChild(text);
      group.appendChild(title);
      viewport.appendChild(group);
      node.element = group;
      node.circle = circle;
      node.text = text;
      node.groupID = node.id;
      // 同步到原始 graph.nodes，selectNode() 才能切换 selected 类
      if (node.source) node.source.element = group;
      return group;
    });

    if (this.state.timer) cancelAnimationFrame(this.state.timer);
    this.state.timer = null;
    const tick = () => {
      this.state.timer = null;
      layout.tick();
      for (const edge of layout.edges) {
        edge.element.setAttribute('x1', String(edge.a.x));
        edge.element.setAttribute('y1', String(edge.a.y));
        edge.element.setAttribute('x2', String(edge.b.x));
        edge.element.setAttribute('y2', String(edge.b.y));
      }
      for (const node of layout.nodes) {
        node.element.setAttribute('transform', 'translate(' + node.x + ',' + node.y + ')');
      }
      if (layout.alpha > 0.02 || (this.state.drag && this.state.drag.type === 'node')) {
        this.state.timer = requestAnimationFrame(tick);
      }
    };
    this.state.layoutTick = tick;
    tick();

    this.resetView();
    if (this.state.selectedId && graph.nodes.some(n => n.id === this.state.selectedId)) {
      this.selectNode(this.state.selectedId);
    }
    else if (graph.nodes.length) {
      this.selectNode(graph.nodes[0].id);
    }
  },

  makeLayout(graph) {
    const ui = this;
    const width = 800;
    const height = 600;
    // 必须继承源节点属性（title/relation/local/...）：nodeLabel、nodeRadius、
    // nodeStyle 都直接读布局节点的这些字段，丢掉就会全部显示 untitled/[未]。
    const nodes = graph.nodes.map((node, index) => Object.assign({}, node, {
      source: node,
      id: node.id,
      x: 400 + Math.cos(index * 2.399) * (120 + index * 4),
      y: 300 + Math.sin(index * 2.399) * (90 + index * 3),
      vx: 0,
      vy: 0
    }));
    const byID = new Map(nodes.map(node => [node.id, node]));
    const edges = graph.edges.map(edge => Object.assign({}, edge, {
      original: edge,
      a: byID.get(edge.source),
      b: byID.get(edge.target)
    })).filter(edge => edge.a && edge.b);

    const state = { alpha: 1 };
    state.tick = () => {
      const alpha = state.alpha;
      const forceParams = ui.state.force;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let dist2 = dx * dx + dy * dy;
          if (dist2 < 1) { dist2 = 1; dx = 0.1; dy = 0.1; }
          const force = (forceParams.repulsion * alpha) / dist2;
          const dist = Math.sqrt(dist2);
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          a.vx += fx; a.vy += fy;
          b.vx -= fx; b.vy -= fy;
        }
      }

      for (const edge of edges) {
        const a = edge.a;
        const b = edge.b;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const target = forceParams.linkDistance * (1 - 0.6 * (edge.sim || 0));
        const force = ((dist - target) / dist) * forceParams.attraction * alpha;
        const fx = dx * force;
        const fy = dy * force;
        a.vx += fx; a.vy += fy;
        b.vx -= fx; b.vy -= fy;
      }

      for (const node of nodes) {
        if (node.pinned) {
          node.x = node.fx;
          node.y = node.fy;
          node.vx = 0;
          node.vy = 0;
          continue;
        }
        node.vx += (width / 2 - node.x) * 0.0015 * alpha;
        node.vy += (height / 2 - node.y) * 0.0015 * alpha;
        node.vx *= 0.84;
        node.vy *= 0.84;
        node.x = Math.max(40, Math.min(width - 40, node.x + node.vx));
        node.y = Math.max(30, Math.min(height - 30, node.y + node.vy));
      }
      state.alpha *= 0.986;
      if (ui.state.drag && ui.state.drag.type === 'node') state.alpha = Math.max(state.alpha, 0.08);
    };
    return Object.assign(state, { nodes, edges, width, height });
  },

  // 关联度 → 半径：实测种子边 0.35–0.85，映射到 6–24，放大视觉差异
  nodeRadius(node) {
    if (node.relation === 'seed') return 25;
    const sim = this.state.simToSeed ? (this.state.simToSeed.get(node.id) || 0) : 0;
    const t = Math.max(0, Math.min(1, (sim - 0.35) / 0.5));
    return 6 + 18 * Math.pow(t, 0.75);
  },

  // 读当前主题下的 CSS 变量：内联 SVG 属性也要跟着浅色/深色走（导出 SVG 同理）
  themeVar(name, fallback) {
    try {
      const value = getComputedStyle(document.documentElement)
        .getPropertyValue(name).trim();
      return value || fallback;
    }
    catch (e) { return fallback; }
  },

  nodeStyle(level) {
    if (level === 'matched') {
      return {
        fill: this.themeVar('--zg-node-ok', '#2a9d5c'),
        stroke: this.themeVar('--zg-node-ok-stroke', '#1c7a44')
      };
    }
    if (level === 'ambiguous') {
      return {
        fill: this.themeVar('--zg-node-amb', '#d9a800'),
        stroke: this.themeVar('--zg-node-amb-stroke', '#a87f00')
      };
    }
    return {
      fill: this.themeVar('--zg-node-miss', '#8c8c8c'),
      stroke: this.themeVar('--zg-node-miss-stroke', '#666666')
    };
  },

  nodeLabel(node) {
    const title = String(node.title || 'untitled');
    const short = title.length > 20 ? title.slice(0, 19) + '…' : title;
    // 库内/疑似/未收录已经用节点颜色区分（图例也给了色块），标签里不再加 [库内]/[未] 后缀
    return short + (node.relation === 'seed' ? ' [种子]' : '');
  },

  // ---- 力参数实时调节 ----
  readForces() {
    this.state.force.repulsion = Number(document.getElementById('repulsion').value);
    this.state.force.attraction = Number(document.getElementById('attraction').value);
    this.state.force.linkDistance = Number(document.getElementById('linkDistance').value);
    document.getElementById('repulsionValue').textContent = String(this.state.force.repulsion);
    document.getElementById('attractionValue').textContent = this.state.force.attraction.toFixed(3);
    document.getElementById('linkDistanceValue').textContent = String(this.state.force.linkDistance);
  },

  // 拖动过的节点被 pinned，tick() 跳过它；调整力参数时必须解除固定，
  // 否则该节点停在 fx/fy 不动。正在拖拽的节点除外。
  unpinAll() {
    const layout = this.state.layout;
    if (!layout) return;
    for (const n of layout.nodes) {
      const drag = this.state.drag;
      if (drag && drag.type === 'node' && drag.node === n) continue;
      n.pinned = false;
      n.fx = null;
      n.fy = null;
    }
  },

  bindForceControls() {
    const UI = this;
    for (const id of ['repulsion', 'attraction', 'linkDistance']) {
      document.getElementById(id).addEventListener('input', function () {
        UI.readForces();
        UI.unpinAll();
        UI.reheat(0.9);
      });
    }
    document.getElementById('resetForces').addEventListener('click', function () {
      document.getElementById('repulsion').value = '2600';
      document.getElementById('attraction').value = '0.025';
      document.getElementById('linkDistance').value = '200';
      UI.readForces();
      UI.unpinAll();
      UI.reheat(1);
    });
  },

  reheat(alpha) {
    const layout = this.state.layout;
    if (!layout || !this.state.layoutTick) return;
    layout.alpha = Math.max(layout.alpha, alpha == null ? 0.85 : alpha);
    if (!this.state.timer) {
      this.state.timer = requestAnimationFrame(this.state.layoutTick);
    }
  },

  // ---- 视图变换与交互 ----
  // 连线粗细/透明度随缩放比例动态调整：缩小视图时变细变淡，避免密集连线杂乱；
  // 放大视图时轻微加粗但设上限，防止遮住节点。保留 non-scaling-stroke，
  // 这里写入的 stroke-width 即屏幕像素值。
  refreshEdgeStyles() {
    const layout = this.state.layout;
    if (!layout) return;
    const k = this.state.view.k;
    const wf = Math.max(0.45, Math.min(1.5, Math.pow(k, 0.45)));
    const of = Math.max(0.55, Math.min(1, 0.55 + 0.45 * k));
    for (const edge of layout.edges) {
      if (!edge.element) continue;
      const base = edge.isPath ? 3.2 : edge.kind === 'seed' ? 2.2 : 1.6;
      const baseOpacity = edge.isPath ? 1 : edge.kind === 'seed' ? 0.9 : 0.72;
      edge.element.style.strokeWidth = (base * wf).toFixed(2);
      edge.element.style.opacity = (baseOpacity * of).toFixed(2);
    }
  },

  applyView() {
    const v = this.state.view;
    if (this.state.viewport) {
      this.state.viewport.setAttribute('transform',
        'translate(' + v.x + ',' + v.y + ') scale(' + v.k + ')');
    }
    const zoomValue = document.getElementById('zoomValue');
    if (zoomValue) zoomValue.textContent = Math.round(v.k * 100) + '%';
    // 标签字号反向缩放，缩放时保持屏幕可读；位置按模型半径补偿
    if (this.state.layout) {
      for (const n of this.state.layout.nodes) {
        if (!n.text) continue;
        const fs = 11 / v.k;
        n.text.setAttribute('font-size', fs.toFixed(2));
        n.text.setAttribute('y', String((n.r || this.nodeRadius(n)) + fs + 3));
      }
    }
    this.refreshEdgeStyles();
  },

  setView(x, y, k) {
    this.state.view.x = x;
    this.state.view.y = y;
    this.state.view.k = Math.max(0.25, Math.min(6, k));
    this.applyView();
  },

  svgPoint(evt) {
    const svg = document.getElementById('graph');
    const p = svg.createSVGPoint();
    p.x = evt.clientX;
    p.y = evt.clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const q = p.matrixTransform(ctm.inverse());
    return { x: q.x, y: q.y };
  },

  zoomAt(factor, sx, sy) {
    const v = this.state.view;
    const k2 = Math.max(0.25, Math.min(6, v.k * factor));
    const f = k2 / v.k;
    this.setView(sx - (sx - v.x) * f, sy - (sy - v.y) * f, k2);
  },

  zoomCenter(factor) {
    this.zoomAt(factor, 400, 300);
  },

  resetView() {
    this.setView(0, 0, 1);
  },

  pan(dx, dy) {
    this.setView(this.state.view.x + dx, this.state.view.y + dy, this.state.view.k);
  },

  fitView() {
    const layout = this.state.layout;
    if (!layout || !layout.nodes.length) return this.resetView();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of layout.nodes) {
      const r = n.r || this.nodeRadius(n);
      minX = Math.min(minX, n.x - r - 30);
      maxX = Math.max(maxX, n.x + r + 30);
      minY = Math.min(minY, n.y - r - 20);
      maxY = Math.max(maxY, n.y + r + 30);
    }
    const k = Math.max(0.25, Math.min(3, Math.min(800 / Math.max(1, maxX - minX),
      600 / Math.max(1, maxY - minY))));
    this.setView(-((minX + maxX) / 2) * k + 400, -((minY + maxY) / 2) * k + 300, k);
  },

  nodeAtSvgPoint(p) {
    if (!this.state.layout) return null;
    const v = this.state.view;
    const mx = (p.x - v.x) / v.k;
    const my = (p.y - v.y) / v.k;
    let best = null;
    let bestDist = Infinity;
    for (const n of this.state.layout.nodes) {
      const r = (n.r || this.nodeRadius(n)) + 4 / v.k;
      const d = Math.hypot(n.x - mx, n.y - my);
      if (d <= r && d < bestDist) { best = n; bestDist = d; }
    }
    return best;
  },

  moveNode(node, modelX, modelY) {
    node.x = Math.max(20, Math.min(780, modelX));
    node.y = Math.max(20, Math.min(580, modelY));
    node.fx = node.x;
    node.fy = node.y;
    node.pinned = true;
    node.vx = 0;
    node.vy = 0;
    node.element.setAttribute('transform', 'translate(' + node.x + ',' + node.y + ')');
    if (!this.state.layout) return;
    for (const edge of this.state.layout.edges) {
      if (edge.a !== node && edge.b !== node) continue;
      edge.element.setAttribute('x1', String(edge.a.x));
      edge.element.setAttribute('y1', String(edge.a.y));
      edge.element.setAttribute('x2', String(edge.b.x));
      edge.element.setAttribute('y2', String(edge.b.y));
    }
    // 拖拽节点时持续重算，其他节点按当前力参数响应
    this.reheat(0.7);
  },

  bindGraphEvents() {
    const svg = document.getElementById('graph');
    if (!svg || this.state.eventsBound) return;
    this.state.eventsBound = true;

    const UI = this;
    svg.addEventListener('mousedown', function (evt) {
      if (evt.button !== 0) return;
      const p = UI.svgPoint(evt);
      const node = UI.nodeAtSvgPoint(p);
      UI.state.drag = node
        ? { type: 'node', node, start: p, moved: false }
        : { type: 'pan', start: p, moved: false };
      svg.classList.add('zg-panning');
    }, true);

    window.addEventListener('mousemove', function (evt) {
      const drag = UI.state.drag;
      if (!drag) return;
      const p = UI.svgPoint(evt);
      const dx = p.x - drag.start.x;
      const dy = p.y - drag.start.y;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.type === 'pan') {
        UI.pan(dx, dy);
        drag.start = p;
      }
      else if (drag.type === 'node') {
        const v = UI.state.view;
        UI.moveNode(drag.node, (p.x - v.x) / v.k, (p.y - v.y) / v.k);
      }
    }, true);

    window.addEventListener('mouseup', function () {
      const drag = UI.state.drag;
      UI.state.drag = null;
      svg.classList.remove('zg-panning');
      if (drag && drag.moved) {
        UI.state.suppressClick = true;
        setTimeout(function () { UI.state.suppressClick = false; }, 0);
      }
      if (drag && drag.type === 'node') {
        UI.state.suppressClick = true;
        setTimeout(function () { UI.state.suppressClick = false; }, 0);
        if (drag.moved) UI.reheat(0.55);
        else UI.selectNode(drag.node.id);
      }
    }, true);

    svg.addEventListener('wheel', function (evt) {
      evt.preventDefault();
      const p = UI.svgPoint(evt);
      UI.zoomAt(evt.deltaY < 0 ? 1.12 : 1 / 1.12, p.x, p.y);
    }, { passive: false });

    window.addEventListener('keydown', function (evt) {
      const tag = (evt.target && evt.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      const key = evt.key;
      if (key === '+' || key === '=') { UI.zoomCenter(1.2); evt.preventDefault(); }
      else if (key === '-' || key === '_') { UI.zoomCenter(1 / 1.2); evt.preventDefault(); }
      else if (key === '0') { UI.resetView(); evt.preventDefault(); }
      else if (key === 'f' || key === 'F') { UI.fitView(); evt.preventDefault(); }
      else if (key === 'r' || key === 'R') { UI.render(UI.state.rawGraph); evt.preventDefault(); }
      else if (key === 'Tab') {
        const nodes = UI.state.layout ? UI.state.layout.nodes : [];
        if (!nodes.length) return;
        evt.preventDefault();
        let idx = nodes.findIndex(n => n.id === UI.state.selectedId);
        idx = (idx + (evt.shiftKey ? -1 : 1) + nodes.length) % nodes.length;
        UI.selectNode(nodes[idx].id);
        const n = nodes[idx], v = UI.state.view;
        UI.setView(400 - n.x * v.k, 300 - n.y * v.k, v.k);
      }
      else if (key.indexOf('Arrow') === 0) {
        evt.preventDefault();
        const step = 24;
        const d = {
          ArrowLeft: [-step, 0], ArrowRight: [step, 0],
          ArrowUp: [0, -step], ArrowDown: [0, step]
        }[key];
        if (evt.shiftKey && UI.state.selectedId && UI.state.layout) {
          const n = UI.state.layout.nodes.find(x => x.id === UI.state.selectedId);
          const v = UI.state.view;
          if (n) UI.moveNode(n, n.x + d[0] / v.k, n.y + d[1] / v.k);
        }
        else UI.pan(d[0], d[1]);
      }
    }, true);
  },

  selectNode(id) {
    const graph = this.state.graph;
    if (!graph) return;
    this.state.selectedId = id;
    const node = graph.nodes.find(n => n.id === id);
    if (!node) return;

    const seedNode = graph.nodes.find(n => n.relation === 'seed');
    if (seedNode && seedNode.id !== id) {
      const path = ZoteroGraphSimilarity.shortestPath(graph, seedNode.id, id);
      const pathSet = new Set();
      for (let i = 0; i < path.length - 1; i++) {
        pathSet.add(path[i] + '>' + path[i + 1]);
        pathSet.add(path[i + 1] + '>' + path[i]);
      }
      for (const edge of graph.edges) {
        const key = edge.source + '>' + edge.target;
        edge.isPath = pathSet.has(key);
        edge.element?.classList.toggle('path', edge.isPath);
      }
    }
    else {
      for (const edge of graph.edges) {
        edge.isPath = false;
        edge.element?.classList.remove('path');
      }
    }
    // 布局边是 graph.edges 的副本，同步 isPath 并按当前缩放刷新线宽
    if (this.state.layout) {
      for (const edge of this.state.layout.edges) {
        edge.isPath = !!(edge.original && edge.original.isPath);
        edge.element?.classList.toggle('path', edge.isPath);
      }
      this.refreshEdgeStyles();
    }

    for (const item of graph.nodes) {
      item.element?.classList.toggle('selected', item.id === id);
    }
    this.showDetail(node, graph);
  },

  showDetail(node, graph) {
    const box = document.getElementById('detail');
    while (box.firstChild) box.removeChild(box.firstChild);

    const h = document.createElement('h3');
    h.textContent = node.title || '(untitled)';
    box.appendChild(h);

    const level = node.local ? node.local.level : 'missing';
    const levelText = level === 'matched' ? '已收录' : level === 'ambiguous' ? '疑似已收录' : '未收录';
    const sim = this.similarityToSeed(node, graph);
    const lines = [
      ['作者', (node.authors || []).map(a => a.name).filter(Boolean).join(', ') || '—'],
      ['年份', node.year || '—'],
      ['期刊/会议', node.venue || '—'],
      ['被引数', String(node.citationCount ?? 0)],
      ['与种子关联度', sim === null ? '—' : (sim * 100).toFixed(1) + '%'],
      ['节点半径', (this.state.layout?.nodes.find(n => n.id === node.id)?.r ||
        this.nodeRadius(node)).toFixed(1) + '（关联度决定）'],
      ['库内状态', levelText + (node.local?.reason ? '（' + node.local.reason + '）' : '')],
      ['本地条目', node.local?.item ? node.local.item.getField('title') : '—'],
      ['DOI', (node.externalIds && node.externalIds.DOI) || '—']
    ];
    for (const [label, value] of lines) {
      const p = document.createElement('p');
      const strong = document.createElement('strong');
      strong.textContent = label + '：';
      p.appendChild(strong);
      p.appendChild(document.createTextNode(value));
      box.appendChild(p);
    }
  },

  similarityToSeed(node, graph) {
    const seedIDs = new Set(graph.nodes
      .filter(n => n.relation === 'seed').map(n => n.id));
    if (!seedIDs.size || seedIDs.has(node.id)) return null;
    let best = null;
    for (const edge of graph.edges) {
      const hit = (seedIDs.has(edge.source) && edge.target === node.id)
        || (seedIDs.has(edge.target) && edge.source === node.id);
      if (!hit) continue;
      const sim = edge.sim || 0;
      if (best === null || sim > best) best = sim;
    }
    return best === null ? 0 : best;
  },

  currentNode() {
    const graph = this.state.graph;
    if (!graph || !this.state.selectedId) return null;
    return graph.nodes.find(n => n.id === this.state.selectedId) || null;
  },

  openSelected() {
    const node = this.currentNode();
    if (!node) return;
    if (node.local && node.local.item) {
      const win = Zotero.getMainWindow();
      try { win.ZoteroPane.selectItem(node.local.item.id); win.focus(); }
      catch (e) { this.setStatus('打开 Zotero 条目失败：' + e); }
      return;
    }
    const url = node.url || (node.paperId
      ? 'https://www.semanticscholar.org/paper/' + encodeURIComponent(node.paperId)
      : '');
    if (url) Zotero.launchURL(url);
  },

  async importSelected() {
    const node = this.currentNode();
    if (!node || !node.paperId) return;
    try {
      const item = await ZoteroGraphIdentity.importPaper(node, window);
      if (!item) { this.setStatus('已取消导入'); return; }
      node.local = { level: 'matched', item, reason: 'just imported', score: 1 };
      this.render(this.state.graph);
      this.setStatus('已导入：' + item.getField('title'));
    }
    catch (e) {
      this.setStatus('导入失败：' + e.message);
    }
  },

  exportCSV() {
    const graph = this.state.graph;
    if (!graph) return;
    const rows = [['title', 'year', 'doi', 'status', 'similarity', 'radius', 'citations', 'localItemKey']];
    for (const node of graph.nodes) {
      rows.push([
        node.title || '',
        node.year || '',
        (node.externalIds && node.externalIds.DOI) || '',
        node.local ? node.local.level : 'missing',
        this.similarityToSeed(node, graph) ?? '',
        (this.state.layout?.nodes.find(n => n.source === node)?.r || this.nodeRadius(node)).toFixed(2),
        String(node.citationCount ?? 0),
        node.local?.item ? String(node.local.item.key) : ''
      ]);
    }
    const csv = rows.map(row => row.map(cell => '"' + String(cell).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    download('zotero-graph.csv', new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  },

  exportSVG() {
    const svg = document.getElementById('graph');
    if (!svg || !svg.childNodes.length) return;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const text = new XMLSerializer().serializeToString(clone);
    download('zotero-graph.svg', new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
  }
};

function prefNum(name, fallback) {
  try {
    const value = Zotero.Prefs.get(name, true);
    return Number.isFinite(value) ? value : fallback;
  }
  catch (e) {
    return fallback;
  }
}

function prefStr(name, fallback) {
  try {
    const value = Zotero.Prefs.get(name, true);
    return value ? String(value) : fallback;
  }
  catch (e) {
    return fallback;
  }
}

function svgEl(name, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const key in attrs) {
    if (Object.prototype.hasOwnProperty.call(attrs, key)) el.setAttribute(key, attrs[key]);
  }
  return el;
}

function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Initialized explicitly by the boot script in graph.xhtml after all modules load.
