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
    // 布局模式：force 是默认值，升级后打开窗口不能发现图变了个样
    layoutMode: 'force',
    // 切回 force 时要继承的坐标（确定性布局的当前落点）。null 表示重新生成
    layoutResume: null,
    // 时间轴列头的 text 元素，applyView 里统一反向缩放
    columnLabels: null,
    // FTL 消息束（取不到文案时保持 key，便于诊断，不写死中英文）
    l10n: null,
    // 布局落位后是否还要自动适应视图（用户自己缩放/平移就作废）
    pendingFit: false,
    alpha: 1
  },

  /**
   * 文案全部走插件自带 FTL（locale/{zh-CN,en-US}/zotero-graph.ftl）。
   *
   * 为什么不用 data-l10n-id + DOMLocalization：这个窗口是 XHTML chrome 文档，
   * DOMLocalization 会把带属性式消息的元素 textContent 整体替换，控件里再嵌 span 就被抹掉；
   * 而且在非 XUL 元素上的行为在 Zotero 各版本不一致。这里直接取消息再写 textContent，
   * 行为可预期；取不到时保留 key 原文做诊断，绝不写死中英文当兜底。
   */
  createLocalization() {
    const resources = ['zotero-graph.ftl'];
    try {
      if (typeof Localization !== 'undefined') return new Localization(resources, true);
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links UI: Localization 全局不可用: ' + e);
    }
    try {
      const mod = ChromeUtils.importESModule('resource://gre/modules/Localization.sys.mjs');
      if (mod && mod.Localization) return new mod.Localization(resources, true);
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links UI: 无法导入 Localization.sys.mjs: ' + e);
    }
    return null;
  },

  /** 取一条 FTL 消息的值；取不到返回空串，由调用方决定怎么显示 */
  text(key) {
    const bundle = this.state.l10n;
    if (!bundle) return '';
    try {
      const messages = bundle.formatMessagesSync([{ id: key }]);
      const value = messages && messages[0] && messages[0].value;
      return value ? String(value) : '';
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links UI: 取文案失败 ' + key + ': ' + e);
      return '';
    }
  },

  /**
   * 把窗口里所有 [data-l10n-id] 元素的文案填上。
   * 填不到就留 key 本身：按钮上有字可点、也能一眼看出是哪个消息缺了，
   * 比空白控件（点了没反应）和硬编码中文（英文界面露中文）都好排查。
   */
  applyLabels() {
    this.state.l10n = this.createLocalization();
    const nodes = document.querySelectorAll('[data-l10n-id]');
    const missing = [];
    for (const el of nodes) {
      const key = el.getAttribute('data-l10n-id');
      const value = this.text(key);
      if (value) el.textContent = value;
      else {
        // 取不到就退到 key 的末段（zg-layout-radial → layout-radial）：
        // 既不是硬编码中文也不是硬编码英文，控件上有字可点，还一眼看出缺哪条消息
        el.textContent = key.replace(/^zg-/, '');
        missing.push(key);
      }
    }
    if (missing.length) {
      Zotero.debug('Zotero Graph Links UI: 缺少文案 ' + missing.join(','));
      this.setStatus('缺少界面文案：' + missing.join(',') + '（检查 locale 与 zotero-graph.ftl）');
    }
    return missing;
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
      'linkDistance', 'linkDistanceValue', 'resetForces',
      'layoutMode', 'forcePanel', 'forceHint'];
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
      document.getElementById('zoomIn').addEventListener('click', () => { this.cancelAutoFit(); this.zoomCenter(1.2); });
      document.getElementById('zoomOut').addEventListener('click', () => { this.cancelAutoFit(); this.zoomCenter(1 / 1.2); });
      document.getElementById('zoomReset').addEventListener('click', () => { this.cancelAutoFit(); this.resetView(); });
      document.getElementById('resetView').addEventListener('click', () => { this.cancelAutoFit(); this.resetView(); });
      document.getElementById('fitView').addEventListener('click', () => { this.cancelAutoFit(); this.fitView(); });
      this.bindForceControls();
      this.bindLayoutControls();
      this.readForces();
      // 文案必须在绑定之后、首帧之前填：初始化失败时也能看到控件上的字
      this.applyLabels();
      this.applyLayoutModeUi();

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
        maxNodes: prefNum('extensions.zotero-graph.maxNodes', 300),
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
    this.state.columnLabels = null;
    // 布局落位后自动铺满视图；用户一旦自己缩放/平移就作废（见 cancelAutoFit）
    this.state.pendingFit = true;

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

    // 边不再一条一个 <line>：300 节点是 1159 条边，每帧 4600 次属性写入 + 1159 个图元
    // 重绘，实测 62ms/帧（bench/COMPARISON.md）。改成按类别各画一条 <path>：
    // 每帧只有 2–3 次 d 写入，配色/虚线/非缩放描边仍由同一批 CSS 类决定。
    const simEdges = layout.edges.filter(edge => edge.kind !== 'seed');
    const seedEdges = layout.edges.filter(edge => edge.kind === 'seed');
    const edgeLayers = {
      sim: svgEl('path', {
        class: 'zg-edge',
        fill: 'none',
        stroke: this.themeVar('--zg-edge', '#a3a3a3'),
        'stroke-width': '1.5',
        'stroke-opacity': '0.7'
      }),
      seed: svgEl('path', {
        class: 'zg-edge seed',
        fill: 'none',
        stroke: this.themeVar('--zg-edge-seed', '#dfa63c'),
        'stroke-width': '2',
        'stroke-opacity': '0.9'
      }),
      // 选中路径的高亮单独一层：原来的做法是给每条边加 .path 类，批量绘制后
      // 用覆盖层画同一批线段，视觉与"每边加类"完全等价
      highlight: svgEl('path', {
        class: 'zg-edge path',
        fill: 'none',
        'stroke-width': '3',
        'stroke-opacity': '1'
      })
    };
    viewport.appendChild(edgeLayers.sim);
    viewport.appendChild(edgeLayers.seed);
    viewport.appendChild(edgeLayers.highlight);
    this.state.painter = {
      layers: edgeLayers,
      simEdges,
      seedEdges,
      pathEdges: []
    };

    const nodeElements = layout.nodes.map(node => {
      const level = node.local ? node.local.level : 'missing';
      const group = svgEl('g', {
        class: 'zg-node ' + level + (node.relation === 'seed' ? ' seed' : '')
          + (node.isolated ? ' isolated' : '')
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

    // 时间轴列头：位置全部来自 layout.columns，这里只负责画
    this.paintColumnHeaders(layout);
    this.applyLegend(layout);

    if (this.state.timer) cancelAnimationFrame(this.state.timer);
    this.state.timer = null;
    this.state.layoutTick = null;

    if (layout.deterministic) {
      // 闭式解没有收敛过程：一次画完，直接铺满视图。
      // 绝不能进 rAF 循环 —— 那就等于在确定性布局里偷偷继续跑力导向。
      this.paintLayout(true);
      this.state.pendingFit = false;
      this.fitView();
    }
    else {
      const startedAt = Date.now();
      let frames = 0;
      const tick = () => {
        this.state.timer = null;
        frames++;
        // 拖节点时邻居要实时响应，力循环不能停
        layout.dragging = !!(this.state.drag && this.state.drag.type === 'node');
        const step = ZoteroGraphForce.tick(layout, this.iterationsPerFrame(layout));
        // 位移为 0 的轮次不必重写 DOM（收敛尾声几乎都是 0）
        this.paintLayout(step.moved > 0 || layout.dragging);
        if (!ZoteroGraphForce.shouldStop(layout) || layout.dragging) {
          this.state.timer = requestAnimationFrame(tick);
          return;
        }
        Zotero.debug('Zotero Graph Links UI: layout converged in ' + (Date.now() - startedAt)
          + 'ms, frames=' + frames + ', iterations=' + layout.iterations
          + ', nodes=' + layout.nodes.length + ', algorithm=' + layout.algorithm);
        // 布局落位后铺满视图一次：大图在 800×600 视图里按 100% 缩放着看不全。
        // 用户在布局过程中自己缩放过就不动它。
        if (this.state.pendingFit) {
          this.state.pendingFit = false;
          this.fitView();
        }
      };
      this.state.layoutTick = tick;
      tick();

      this.resetView();
    }
    if (this.state.selectedId && graph.nodes.some(n => n.id === this.state.selectedId)) {
      this.selectNode(this.state.selectedId);
    }
    else if (graph.nodes.length) {
      this.selectNode(graph.nodes[0].id);
    }
  },

  makeLayout(graph) {
    const mode = this.state.layoutMode;
    if (mode === 'radial' || mode === 'timeline') {
      if (typeof ZoteroGraphLayoutModes === 'undefined') {
        throw new Error('布局模块未加载：modules/layout-modes.js');
      }
      return ZoteroGraphLayoutModes.create(mode, {
        nodes: graph.nodes,
        edges: graph.edges,
        params: this.state.force
      });
    }
    if (typeof ZoteroGraphForce === 'undefined') {
      throw new Error('布局模块未加载：modules/force-layout.js');
    }
    // 模型空间与受力尺度都由布局模块按节点数标定：800×600 只是 60 节点档的参考尺寸，
    // 300 个节点挤在同一个框（同一段弦长）里必然糊成一片 —— 那是画面问题，不是算法问题。
    // 力参数按引用传入：滑块改 state.force 立即生效，不必重建布局。
    const spec = {
      nodes: graph.nodes,
      edges: graph.edges,
      params: this.state.force,
      algorithm: 'auto'
    };
    // 从确定性布局切回来时接着当前坐标算。用一次就清掉，否则「重新生成布局」也会被
    // 这份旧坐标钉住，用户按 R 看不出任何变化。
    if (this.state.layoutResume && this.state.layoutResume.length) {
      spec.positions = this.state.layoutResume;
      this.state.layoutResume = null;
    }
    return ZoteroGraphForce.create(spec);
  },

  /**
   * 每帧跑几轮物理积分。
   *
   * alpha 每轮衰减 0.986，从 1 到 0.02 恒定 277 轮 —— 收敛慢的根因是"一轮一帧"，
   * 不是算法慢（300 节点一轮只要 0.45ms）。一轮一帧时收敛时间被帧率绑架：帧越贵
   * 收敛越久。按规模给 2–5 轮/帧，物理过程完全等价，墙钟时间直接按比例缩短。
   */
  iterationsPerFrame(layout) {
    const count = layout && layout.nodes ? layout.nodes.length : 0;
    if (count <= 90) return 2;
    if (count <= 220) return 3;
    if (count <= 380) return 4;
    return 5;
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
    // 确定性布局没有物理过程：加热只会让 shouldStop 判定失效，
    // 而 tick 又会把闭式解算出来的坐标改掉 —— 那就不再是「确定」的了
    if (layout.deterministic) return;
    layout.alpha = Math.max(layout.alpha, alpha == null ? 0.85 : alpha);
    if (!this.state.timer) {
      this.state.timer = requestAnimationFrame(this.state.layoutTick);
    }
  },

  // ---- 布局模式（力导向 / 放射状 / 时间轴） ----

  bindLayoutControls() {
    const select = document.getElementById('layoutMode');
    if (!select) return;
    // 每次开窗都回到默认值：布局模式是本次看图的角度，不跨窗口记忆
    select.value = this.state.layoutMode;
    select.addEventListener('change', () => this.setLayoutMode(select.value));
    this.applyLayoutModeUi();
  },

  /**
   * 切布局。
   *
   * 关键一条：切回力导向要把「当前坐标」交给它当初始坐标。力导向的螺旋初值会得到一个
   * 完全陌生的形状，用户刚在放射状里看到的分布就白看了；从当前坐标接着算，图形是连续
   * 演化过去的。只有用户自己点「重新生成布局」才回到无初值重排。
   */
  setLayoutMode(mode) {
    if (!ZoteroGraphLayoutModes || !ZoteroGraphLayoutModes.isKnownMode(mode)) return;
    if (mode === this.state.layoutMode) return;
    this.state.layoutResume = this.snapshotPositions();
    this.state.layoutMode = mode;
    this.applyLayoutModeUi();
    // 用当前正在显示的图（可能是筛选后的）重排，不回头去读原始图，筛选条件才能保住
    const graph = this.state.graph || this.state.rawGraph;
    if (!graph) return;
    this.render(graph);
    const key = mode === 'force' ? 'zg-layout-status-force'
      : (mode === 'radial' ? 'zg-layout-status-radial' : 'zg-layout-status-timeline');
    const label = this.text(key) || mode;
    this.setStatus(label + ' · ' + graph.nodes.length + ' 个节点，' + graph.edges.length + ' 条边');
  },

  /** 当前落点，用于切回力导向时续算。带 pinned 一起给，拖过的节点仍然钉着 */
  snapshotPositions() {
    const layout = this.state.layout;
    if (!layout || !layout.nodes || !layout.nodes.length) return null;
    return layout.nodes.map(n => ({ id: n.id, x: n.x, y: n.y, pinned: !!n.pinned }));
  },

  /**
   * 确定性布局下力参数没有意义，禁用并说明原因。
   * 不做「能拖但没反应」：那比禁用更像 bug。
   */
  applyLayoutModeUi() {
    const deterministic = this.state.layoutMode !== 'force';
    for (const id of ['repulsion', 'attraction', 'linkDistance', 'resetForces']) {
      const el = document.getElementById(id);
      if (el) el.disabled = deterministic;
    }
    const panel = document.getElementById('forcePanel');
    if (panel) panel.classList.toggle('zg-forces-disabled', deterministic);
    for (const id of ['repulsionValue', 'attractionValue', 'linkDistanceValue']) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('zg-force-value-disabled', deterministic);
    }
    const hint = document.getElementById('forceHint');
    if (hint) {
      const key = deterministic ? 'zg-force-disabled-hint' : 'zg-force-hint';
      hint.textContent = this.text(key) || key;
    }
  },

  // ---- 视图变换与交互 ----
  // 连线粗细/透明度随缩放比例动态调整：缩小视图时变细变淡，避免密集连线杂乱；
  // 放大视图时轻微加粗但设上限，防止遮住节点。保留 non-scaling-stroke，
  // 这里写入的 stroke-width 即屏幕像素值。
  refreshEdgeStyles() {
    const painter = this.state.painter;
    if (!painter) return;
    const k = this.state.view.k;
    const wf = Math.max(0.45, Math.min(1.5, Math.pow(k, 0.45)));
    const of = Math.max(0.55, Math.min(1, 0.55 + 0.45 * k));
    const apply = (el, base, baseOpacity) => {
      el.style.strokeWidth = (base * wf).toFixed(2);
      el.style.opacity = (baseOpacity * of).toFixed(2);
    };
    apply(painter.layers.sim, 1.6, 0.72);
    apply(painter.layers.seed, 2.2, 0.9);
    apply(painter.layers.highlight, 3.2, 1);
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
    // 列头字号反向缩放但夹上限：不夹的话缩到 0.2 倍时字高 55px，会顶出画布
    if (this.state.columnLabels) {
      const fs = Math.max(11, Math.min(11 / v.k, 22)).toFixed(2);
      for (const el of this.state.columnLabels) el.setAttribute('font-size', fs);
    }
    this.refreshEdgeStyles();
  },

  setView(x, y, k) {
    this.state.view.x = x;
    this.state.view.y = y;
    // 下限 0.05 而不是 0.25：时间轴/放射状的大图适应视图时可能要缩到 0.3 以下，
    // 夹在 0.25 会让「适应视图」失效、图露出视口外。手动缩放的下限仍在 zoomAt 里管。
    this.state.view.k = Math.max(0.05, Math.min(6, k));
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

  /**
   * 重置视图 = 把整个模型空间放进画布。
   * 60 节点档模型空间就是 800×600，所以这里仍然是 100%（改造前行为不变）；
   * 大图模型空间更大，若照旧按 100% 显示就只能看到一角。
   */
  resetView() {
    const layout = this.state.layout;
    if (!layout || !layout.width) return this.setView(0, 0, 1);
    const k = Math.min(1, 800 / layout.width, 600 / layout.height);
    this.setView(400 - (layout.width / 2) * k, 300 - (layout.height / 2) * k, k);
  },

  /** 用户自己动过视图，就别在布局结束时把视图抢回"适应视图" */
  cancelAutoFit() {
    this.state.pendingFit = false;
  },

  pan(dx, dy) {
    this.setView(this.state.view.x + dx, this.state.view.y + dy, this.state.view.k);
  },

  fitView() {
    const layout = this.state.layout;
    if (!layout || !layout.nodes.length) return this.resetView();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    // 缩放下限：力导向沿用 0.25（节点还在动，再小就没意义）；
    // 确定性布局自带完整内容范围（含时间轴列头的留白），必须整张装进视口，
    // 所以下限放得很低 —— 宁可字小，也不能让用户切完布局自己去找图。
    let floor = 0.25;
    if (layout.contentBox) {
      minX = layout.contentBox.minX;
      minY = layout.contentBox.minY;
      maxX = layout.contentBox.maxX;
      maxY = layout.contentBox.maxY;
      floor = 0.05;
    }
    else {
      for (const n of layout.nodes) {
        const r = n.r || this.nodeRadius(n);
        minX = Math.min(minX, n.x - r - 30);
        maxX = Math.max(maxX, n.x + r + 30);
        minY = Math.min(minY, n.y - r - 20);
        maxY = Math.max(maxY, n.y + r + 30);
      }
    }
    const k = Math.max(floor, Math.min(3, Math.min(800 / Math.max(1, maxX - minX),
      600 / Math.max(1, maxY - minY))));
    this.setView(-((minX + maxX) / 2) * k + 400, -((minY + maxY) / 2) * k + 300, k);
  },

  /**
   * 把布局坐标写进 DOM。原则：
   * - 边按类别合并成 path，一批只写 2–3 个 `d`；
   * - 节点只在位移 ≥0.05px 时写 transform，收敛尾声几乎零写入；
   * - 这里不读任何 CSS/几何（读会强制同步布局，一帧就被拖垮）。
   */
  paintLayout(moved) {
    const layout = this.state.layout;
    if (!layout || !this.state.painter) return;
    if (moved !== false) this.paintEdges();
    for (const node of layout.nodes) {
      const el = node.element;
      if (!el) continue;
      if (node.paintedX !== undefined
        && Math.abs(node.paintedX - node.x) < 0.05
        && Math.abs(node.paintedY - node.y) < 0.05) continue;
      node.paintedX = node.x;
      node.paintedY = node.y;
      el.setAttribute('transform', 'translate(' + node.x.toFixed(2) + ',' + node.y.toFixed(2) + ')');
    }
  },

  paintEdges() {
    const painter = this.state.painter;
    if (!painter) return;
    painter.layers.sim.setAttribute('d', this.edgePath(painter.simEdges));
    painter.layers.seed.setAttribute('d', this.edgePath(painter.seedEdges));
    painter.layers.highlight.setAttribute('d', this.edgePath(painter.pathEdges));
  },

  /**
   * 时间轴列头。位置、列宽、列序全部来自 layout.columns —— 这里不做任何列计算，
   * 绘制层只负责把布局已经算好的东西画出来。
   *
   * 只标首列、末列和 5 的倍数年份：29 列全标的话字会叠成一片，等于没标。
   * 字号在 applyView 里按 1/k 反向缩放并夹到 22 上限：不夹的话缩到 0.2 倍时
   * 列头会向上顶出画布。
   */
  paintColumnHeaders(layout) {
    if (!layout || layout.mode !== 'timeline' || !layout.columns || !layout.columns.length) return;
    const viewport = this.state.viewport;
    if (!viewport) return;
    const group = svgEl('g', { class: 'zg-columns' });
    const labels = [];
    const lastIndex = layout.columns.length - 1;
    for (let i = 0; i <= lastIndex; i++) {
      const column = layout.columns[i];
      const isUnknown = !!column.unknown;
      if (!isUnknown && i !== 0 && i !== lastIndex && column.year % 5 !== 0) continue;
      const text = svgEl('text', {
        x: String(column.x),
        y: String(column.top - 14),
        // 未知列往左写：右边紧邻第一列，往右会压到它的列头
        'text-anchor': isUnknown ? 'end' : 'middle',
        'font-size': '11',
        class: 'zg-column-label' + (isUnknown ? ' unknown' : '')
      });
      const label = isUnknown ? this.text('zg-timeline-unknown') : String(column.year);
      text.textContent = label || '?';
      group.appendChild(text);
      labels.push(text);
      group.appendChild(svgEl('line', {
        x1: String(column.x), y1: String(column.top - 9),
        x2: String(column.x), y2: String(column.top - 3),
        class: 'zg-column-tick' + (isUnknown ? ' unknown' : '')
      }));
    }
    // 垫在最底层：列头在顶部留白里，压在线条之上会显得脏
    viewport.insertBefore(group, viewport.firstChild);
    this.state.columnLabels = labels;
  },

  /** 孤立点图例只在放射状且有孤立节点时出现 —— 时间轴下「孤立」不是观察维度 */
  applyLegend(layout) {
    const item = document.querySelector('.zg-legend-isolated');
    if (!item) return;
    const show = !!(layout && layout.mode === 'radial'
      && layout.nodes && layout.nodes.some(n => n.isolated));
    item.hidden = !show;
  },

  /** 一批线段合成一条 path 的 d：两点坐标各保留 2 位小数（0.005px，肉眼不可见） */
  edgePath(edges) {    if (!edges || !edges.length) return '';
    let d = '';
    for (const edge of edges) {
      d += 'M' + edge.a.x.toFixed(2) + ' ' + edge.a.y.toFixed(2)
        + 'L' + edge.b.x.toFixed(2) + ' ' + edge.b.y.toFixed(2);
    }
    return d;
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
    // 模型空间随节点数放大，拖拽的墙也得跟着走，否则大图只能拖左上角一小块
    const width = this.state.layout ? this.state.layout.width : 800;
    const height = this.state.layout ? this.state.layout.height : 600;
    node.x = Math.max(20, Math.min(width - 20, modelX));
    node.y = Math.max(20, Math.min(height - 20, modelY));
    node.fx = node.x;
    node.fy = node.y;
    node.pinned = true;
    node.vx = 0;
    node.vy = 0;
    if (node.element) {
      node.paintedX = node.x;
      node.paintedY = node.y;
      node.element.setAttribute('transform',
        'translate(' + node.x.toFixed(2) + ',' + node.y.toFixed(2) + ')');
    }
    this.paintEdges();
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
      UI.cancelAutoFit();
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
      UI.cancelAutoFit();
      const p = UI.svgPoint(evt);
      UI.zoomAt(evt.deltaY < 0 ? 1.12 : 1 / 1.12, p.x, p.y);
    }, { passive: false });

    window.addEventListener('keydown', function (evt) {
      const tag = (evt.target && evt.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      const key = evt.key;
      if (key === '+' || key === '=') { UI.cancelAutoFit(); UI.zoomCenter(1.2); evt.preventDefault(); }
      else if (key === '-' || key === '_') { UI.cancelAutoFit(); UI.zoomCenter(1 / 1.2); evt.preventDefault(); }
      else if (key === '0') { UI.cancelAutoFit(); UI.resetView(); evt.preventDefault(); }
      else if (key === 'f' || key === 'F') { UI.cancelAutoFit(); UI.fitView(); evt.preventDefault(); }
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
      }
    }
    else {
      for (const edge of graph.edges) edge.isPath = false;
    }
    // 高亮边的集合同步到布局边，再由覆盖层一条 path 画出来
    if (this.state.layout) {
      const painter = this.state.painter;
      const pathEdges = [];
      for (const edge of this.state.layout.edges) {
        edge.isPath = !!(edge.original && edge.original.isPath);
        if (edge.isPath) pathEdges.push(edge);
      }
      if (painter) {
        painter.pathEdges = pathEdges;
        this.paintEdges();
        this.refreshEdgeStyles();
      }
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
    this.saveExport('zotero-graph.csv', '\ufeff' + csv);
  },

  /**
   * 导出件的样式。屏幕上这些规则来自 style.css；导出件是独立文件，不带 CSS 就会丢：
   * 非缩放描边（线宽会跟着视图缩放变细）、标签颜色（深色主题下变黑）、选中环、背景色。
   * 只补「页面 CSS 里生效、而行内属性没写」的那几条，写多了会和行内属性打架。
   * 字号的 `font-size` 故意不写：标签已按 1/k 反向缩放过，再写死 11px 会让导出件字变小。
   */
  exportStyleSheet() {
    const fg = this.themeVar('--zg-fg', '#1a1a1a');
    const focus = this.themeVar('--zg-focus', '#3b82f6');
    return '.zg-edge{vector-effect:non-scaling-stroke}'
      + '.zg-node circle{stroke-width:2;vector-effect:non-scaling-stroke}'
      + '.zg-node.seed circle{stroke-width:4}'
      + '.zg-node text{fill:' + fg
      + ';font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}'
      + '.zg-node.selected circle{stroke:' + focus + ';stroke-width:4}'
      + '.zg-node.selected text{font-weight:600}'
      // 放射状的孤立节点：虚线描边，与「疑似收录」的 dasharray 用不同节奏区分
      + '.zg-node.isolated circle{stroke-dasharray:2 4;stroke-width:2.5}'
      // 时间轴列头：不在 .zg-node 下，颜色和字体要单独给，否则导出件上是黑字
      + '.zg-column-label{fill:' + fg
      + ';font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}'
      + '.zg-column-label.unknown{font-weight:600}'
      + '.zg-column-tick{stroke:' + fg + ';stroke-opacity:0.35;stroke-width:1}';
  },

  /** 导出用的 SVG 文本：克隆 DOM + 内联样式 + 补背景，与 exportSVG 同一条路径（bench 也调它） */
  exportSvgString() {
    const svg = document.getElementById('graph');
    if (!svg || !svg.childNodes.length) return null;
    const ns = 'http://www.w3.org/2000/svg';
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', ns);
    const style = document.createElementNS(ns, 'style');
    style.textContent = this.exportStyleSheet();
    clone.insertBefore(style, clone.firstChild);
    // 屏幕上的底色挂在 <html> 上，导出件自己补一块，否则深色主题会变成白底浅字
    const box = (svg.getAttribute('viewBox') || '0 0 800 600').split(/[\s,]+/).map(Number);
    const bg = document.createElementNS(ns, 'rect');
    bg.setAttribute('x', String(box[0]));
    bg.setAttribute('y', String(box[1]));
    bg.setAttribute('width', String(box[2]));
    bg.setAttribute('height', String(box[3]));
    bg.setAttribute('fill', this.themeVar('--zg-bg', '#ffffff'));
    clone.insertBefore(bg, style.nextSibling);
    return new XMLSerializer().serializeToString(clone);
  },

  exportSVG() {
    const text = this.exportSvgString();
    if (!text) return;
    this.saveExport('zotero-graph.svg', text);
  },

  /**
   * 落盘。两条“照理说能用”的路都不行，真机实测：
   * 1) `<a download>` 在 Zotero 的 chrome 窗口里被吞——点击不报错、也不产生文件；
   * 2) nsIFilePicker 在这个桌面会话里弹不出来（连 Zotero 自己的「导出文献库」也弹不出），
   *    `show()` 的 Promise 永远不 resolve，界面就此卡在“点了没反应”。
   * 所以这里直接写盘：落到 <Zotero 数据目录>/export/，重名自动加序号，路径回显到状态栏。
   * bench（无 Zotero/PathUtils）仍走 anchor 下载。
   */
  saveExport(filename, text) {
    const canWrite = typeof Zotero !== 'undefined' && Zotero.DataDirectory && Zotero.File
      && Zotero.File.createDirectoryIfMissingAsync && Zotero.File.putContentsAsync;
    if (!canWrite) {
      download(filename, new Blob([text], { type: 'text/plain;charset=utf-8' }));
      return;
    }
    const sep = Zotero.isWin ? '\\' : '/';
    const dir = Zotero.DataDirectory.dir + sep + 'export';
    const stem = filename.replace(/\.[^.]+$/, '');
    const suffix = filename.slice(stem.length);
    let path = dir + sep + filename;
    Zotero.File.createDirectoryIfMissingAsync(dir).then(() => {
      for (let i = 2; Zotero.File.pathToFile(path).exists(); i++) {
        path = dir + sep + stem + '-' + i + suffix;
      }
      return Zotero.File.putContentsAsync(path, text);
    }).then(() => {
      this.setStatus('已导出：' + path);
    }).catch(e => {
      this.setStatus('导出失败：' + (e && e.message ? e.message : e));
    });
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
