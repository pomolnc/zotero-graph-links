/**
 * 条目窗口（Item Pane）两个独立栏目：
 *   1) 「引用与施引」—— 分类浏览持久化的引用 / 施引记录，每条显式标注类型与方向
 *   2) 「关系图谱」  —— 种子与引用、施引文献的关系图
 *
 * 渲染模型：onRender 回调必须是同步的，且 Zotero 会在条目切换时重建 section body。
 * 因此这里先同步把骨架写进 body，再异步读本地数据填充；异步回调只用 token 校验，
 * 保证不会写到上一次挂载的旧容器上。
 *
 * 注意：不能依赖回调里的 `body.isConnected` 判断「有没有显示」。曾经的坑是栏目
 * header 的 FTL 写成了「值」形式（`xxx-header = 引用与施引`），Zotero 的 l10n
 * 引擎会因此把 collapsible-section 的 textContent 设成该值，把 header 和 body
 * 一起清空；此时 body 仍在、parentNode 却已是 null。header/sidenav 的 FTL 必须
 * 只写属性（.label / .tooltiptext）。
 */
var ZoteroGraphItemPane = {
  XHTML: 'http://www.w3.org/1999/xhtml',
  CSS_ID: 'zotero-graph-pane-style',
  // 与 bootstrap.js 里 PreferencePanes.register 的 id 保持一致：页脚「调大上限」直达设置页
  PREF_PANE_ID: 'zotero-graph-prefs',
  // 列表首屏默认条数；之后每点一次「加载更多」再追加同样多的条数
  PAGE_SIZE: 10,
  DEFAULT_SORT: 'time',
  SORT_OPTIONS: [
    { key: 'time', label: '时间', title: '按发表年份从新到旧（缺年份排在最后）' },
    { key: 'relevance', label: '关联度', title: '与本文的关联度从高到低（共享参考文献越多越靠前）' },
    { key: 'citations', label: '被引数', title: '按被引次数从多到少' }
  ],
  // 图内最多画的节点总数（引用 + 施引合计）。单列布局下这个数直接决定图高：
  // 12 × 26px 行距 + 顶部种子区 ≈ 342px，加上图例和页脚仍落在面板可视高度内。
  GRAPH_LIMIT: 12,
  // 缩略图谱的节点预算。300px 宽的面板里超过十几个点就成毛球，
  // 完整图谱交给独立窗口（那里 maxNodes 默认 300）。
  MINI_NODES: 16,
  // 交互式缩略图：固定画布高（内力边界留白见 modules/mini-graph.js 的 MARGIN_X/MARGIN_Y）
  MINI_HEIGHT: 250,
  _tokenRefs: 0,
  _tokenNet: 0,
  _index: null,
  _indexAt: 0,
  _busy: new Set(),
  _creating: new Set(),

  /* ---------------- 基础设施 ---------------- */

  ensureStyle(doc) {
    if (!doc || doc.getElementById(this.CSS_ID)) return;
    if (typeof ZoteroGraphPaneStyle === 'undefined' || !ZoteroGraphPaneStyle
      || typeof ZoteroGraphPaneStyle.css !== 'string') {
      Zotero.debug('Zotero Graph ItemPane: modules/pane-style.js not loaded');
      return;
    }
    const style = doc.createElementNS(this.XHTML, 'style');
    style.id = this.CSS_ID;
    style.setAttribute('type', 'text/css');
    style.textContent = ZoteroGraphPaneStyle.css;
    (doc.head || doc.documentElement).appendChild(style);
  },

  el(doc, tag, attrs, text) {
    const node = doc.createElementNS(this.XHTML, tag);
    for (const key of Object.keys(attrs || {})) {
      const value = attrs[key];
      if (value === null || value === undefined || value === false) continue;
      node.setAttribute(key, String(value));
    }
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  },

  clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  },

  fmtTime(ts) {
    if (!ts) return '未知时间';
    try {
      const d = new Date(ts);
      const pad = n => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
        + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }
    catch (e) {
      return '未知时间';
    }
  },

  fmtAuthors(rec) {
    const list = (rec && rec.authors) || [];
    if (!list.length) return '';
    if (list.length === 1) return list[0];
    return list[0] + ' 等 ' + list.length + ' 人';
  },

  isRegular(item) {
    return !!(item && typeof item.isRegularItem === 'function' && item.isRegularItem());
  },

  /**
   * 拿到当前真实在文档里的栏目 body。
   * Zotero 在某些刷新路径下会重建 item-pane-custom-section，回调里带过来的 body
   * 可能已经脱离文档；此时按 paneID 重新解析一次，避免把内容画进孤儿节点。
   */
  resolveBody(paneID, body) {
    let doc = body && body.ownerDocument;
    if (!doc) {
      try { doc = Zotero.getMainWindow().document; }
      catch (e) { doc = null; }
    }
    if (!doc || !paneID) return body;
    try {
      const host = doc.querySelector(
        'item-pane-custom-section[data-pane="' + String(paneID).replace(/"/g, '\\"') + '"]'
      );
      const live = host && host.querySelector('[data-type="body"]');
      if (live) return live;
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: resolveBody failed: ' + e);
    }
    return body;
  },

  /* ---------------- 数据 ---------------- */

  async getIndex(force) {
    const now = Date.now();
    if (!force && this._index && now - this._indexAt < 60 * 1000) return this._index;
    try {
      const ids = await ZoteroGraphIdentity.getScopeLibraryIDs();
      this._index = await ZoteroGraphIdentity.buildIndex(ids);
      this._indexAt = now;
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: index failed: ' + e);
      this._index = null;
    }
    return this._index;
  },

  /** 现场拉取：条目 → 种子 → 引用/施引 → 标注类型与库内状态 → 落盘 */
  async fetchRelations(item, onProgress) {
    const progress = msg => { try { if (onProgress) onProgress(msg); } catch (e) {} };
    await ZoteroGraphCache.init();
    await ZoteroGraphRelations.init();

    const doi = String(item.getField('DOI') || '').trim();
    const title = String(item.getField('title') || '').trim();
    if (!doi && !title) throw new Error('该条目没有 DOI 或标题，无法检索引用数据');

    const source = ZoteroGraphOpenAlex;
    const queries = [];
    if (doi) queries.push(doi);
    if (title) queries.push(title);

    let seed = null;
    const errors = [];
    for (let i = 0; i < queries.length && !seed; i++) {
      progress('解析文献（' + (i === 0 ? 'DOI' : '标题') + '）…');
      try {
        seed = await source.resolveSeed(queries[i]);
      }
      catch (e) {
        errors.push(String(e && e.message ? e.message : e));
      }
    }
    if (!seed) throw new Error(errors.join('；') || '未能在 OpenAlex 中定位该文献');

    progress('拉取引用与被引文献…');
    const rel = await source.loadRelations(seed.paperId);

    progress('匹配本地库…');
    const index = await this.getIndex(true);
    const matchOpts = Number.isInteger(item.libraryID) ? { libraryID: item.libraryID } : undefined;
    const matchFn = paper => (index
      ? ZoteroGraphIdentity.match(paper, index, matchOpts)
      : { level: 'missing' });

    const references = rel.references
      .map(p => ZoteroGraphRelations.toRecord(p, 'reference', matchFn));
    const citations = rel.citations
      .map(p => ZoteroGraphRelations.toRecord(p, 'citation', matchFn));

    progress('写入本地存储…');
    return ZoteroGraphRelations.saveForItem(item, {
      provider: 'openalex',
      seed: {
        paperId: seed.paperId,
        title: seed.title,
        doi: (seed.externalIds && seed.externalIds.DOI) || doi,
        year: seed.year || null
      },
      references,
      citations
    });
  },

  /* ---------------- 引用与施引栏目 ---------------- */

  mountReferences(container, item, opts) {
    const doc = container.ownerDocument;
    this.ensureStyle(doc);
    const token = ++this._tokenRefs;

    this.clear(container);
    const root = this.el(doc, 'div', { class: 'zgp-root' });
    container.appendChild(root);

    const toolbar = this.el(doc, 'div', { class: 'zgp-toolbar' });
    root.appendChild(toolbar);

    // 排序切换（时间 / 关联度 / 被引数）：与刷新按钮同一行；切换时只重画列表 body，
    // 排序条自身不重建，键盘焦点不会丢。没有记录时排序条隐藏，刷新按钮仍靠右显示。
    const sortbar = this.el(doc, 'div', { class: 'zgp-sortbar', role: 'group', 'aria-label': '排序方式' });
    sortbar.setAttribute('hidden', 'hidden');
    sortbar.appendChild(this.el(doc, 'span', { class: 'zgp-sort-label' }, '排序'));
    const sortBtns = [];
    for (const opt of this.SORT_OPTIONS) {
      const btn = this.el(doc, 'button', {
        class: 'zgp-sort-btn', type: 'button', 'data-sort': opt.key,
        'aria-pressed': 'false', title: opt.title
      }, opt.label);
      btn.addEventListener('click', () => {
        if (ctx.token !== this._tokenRefs) return;
        if (this.normalizeSortKey(ctx.sortKey) === opt.key) return;
        ctx.sortKey = opt.key;
        this.syncSortBar(ctx, ctx.entry);
        if (ctx.entry) this.paintReferences(ctx, ctx.entry);
      });
      sortBtns.push(btn);
      sortbar.appendChild(btn);
    }
    toolbar.appendChild(sortbar);

    // 刷新按钮与排序控件同行、靠右
    const refreshBtn = this.el(doc, 'button', { class: 'zgp-btn zgp-refresh', type: 'button' },
      '获取引用数据');
    toolbar.appendChild(refreshBtn);

    // 进度 / 失败提示：默认隐藏，只在有话说时出现（计数在下方分组头里，不重复）
    const status = this.el(doc, 'span', { class: 'zgp-stat' });
    status.setAttribute('hidden', 'hidden');
    root.appendChild(status);

    const body = this.el(doc, 'div');
    root.appendChild(body);
    body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' }, '正在读取本地记录…'));

    const ctx = {
      container, root, status, refreshBtn, body, item, token,
      sortbar, sortBtns, sortKey: this.DEFAULT_SORT, simMap: null, entry: null,
      setSummary: opts && opts.setSectionSummary
    };
    refreshBtn.addEventListener('click', () => this.refresh(ctx));

    this.fillReferences(ctx).catch(e => {
      if (token !== this._tokenRefs) return;
      this.clear(body);
      body.appendChild(this.el(doc, 'div', { class: 'zgp-error' },
        '读取本地记录失败：' + (e && e.message ? e.message : e)));
    });
  },

  async fillReferences(ctx) {
    const { body, refreshBtn, item, token } = ctx;
    const doc = body.ownerDocument;
    if (token !== this._tokenRefs) return;

    if (!this.isRegular(item)) {
      this.clear(body);
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' }, '请选择一条文献条目。'));
      this.setStatus(ctx, '未选择文献');
      refreshBtn.disabled = true;
      this.setSummaryText(ctx, '');
      return;
    }

    await ZoteroGraphRelations.init();
    if (token !== this._tokenRefs) return;

    const entry = ZoteroGraphRelations.get(item);
    refreshBtn.disabled = false;
    refreshBtn.textContent = entry ? '重新获取' : '获取引用数据';
    ctx.simMap = entry ? await this.buildRelationScores(entry) : null;
    if (token !== this._tokenRefs) return;
    this.paintReferences(ctx, entry);
  },

  /**
   * 栏目标题在折叠时显示的摘要。
   *
   * 两栏刻意用同一串文案（`引用 26 · 施引 20`）：折叠状态下并排一看，数字不一致
   * 就说明其中一栏读的是旧数据——这正是这次「列表有数据、图谱说没有」的现场。
   */
  setSummaryText(ctx, text) {
    if (!ctx || typeof ctx.setSummary !== 'function') return;
    try { ctx.setSummary(String(text == null ? '' : text)); }
    catch (e) { Zotero.debug('Zotero Graph ItemPane: setSectionSummary failed: ' + e); }
  },

  /** 进度/失败提示行：有文案才显示，空串重新收起；ctx.status 缺失时静默跳过 */
  setStatus(ctx, text) {
    const st = ctx && ctx.status;
    if (!st) return;
    const s = text == null ? '' : String(text);
    st.textContent = s;
    if (s) st.removeAttribute('hidden');
    else st.setAttribute('hidden', 'hidden');
  },

  applySummary(ctx, entry) {
    if (!entry) {
      this.setSummaryText(ctx, '未获取');
      return;
    }
    const counts = ZoteroGraphRelations.stats(entry);
    this.setSummaryText(ctx, '引用 ' + counts.references + ' · 被引 ' + counts.citations);
  },

  paintReferences(ctx, entry) {
    const { body } = ctx;
    const doc = body.ownerDocument;
    this.clear(body);
    // 重画后旧的行节点已不在 DOM 里，展开归属一并清空
    if (ctx && typeof ctx === 'object') {
      ctx._zgpExpandedItem = null;
      ctx.entry = entry || null;
    }
    this.syncSortBar(ctx, entry);
    this.applySummary(ctx, entry);
    // 计数已经写在下方两个分组头里（「（47 条）」），工具栏不再重复；
    // 进度/失败提示行在每次重画时清空，只有刷新过程或失败才重新出现。
    this.setStatus(ctx, '');

    if (!entry) {
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        '该条目还没有保存引用数据。点击「获取引用数据」从 OpenAlex 拉取，'
        + '结果会按条目持久化到本地，之后切换条目无需重新联网。'));
      return;
    }

    const counts = ZoteroGraphRelations.stats(entry);

    if (!counts.total) {
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        'OpenAlex 中没有该文献的引用或被引记录。'));
      return;
    }

    body.appendChild(this.renderGroup(doc, entry, 'reference', ctx));
    body.appendChild(this.renderGroup(doc, entry, 'citation', ctx));
    // 底栏只保留截断提示（带「调大上限」链接直达设置页）：数据源/更新时间/落盘状态与
    // 云端同步状态不再写在面板里。写盘失败这种会丢数据的异常仍单独提示，不能静默。
    if (entry.persisted === false) {
      this.setStatus(ctx, '写入本地存储失败，重启后会丢失');
    }
    const foot = this.buildTruncationFoot(doc, entry, counts);
    if (foot) body.appendChild(foot);
  },

  /**
   * 截断提示底栏：未截断（或 total 为 0）返回 null。
   * 文案报出「已截断 N 条 / 数据源返回 引用 X · 被引 Y / 上限」，
   * 并附一个直达设置页「每侧保存记录上限」的链接。
   */
  buildTruncationFoot(doc, entry, counts) {
    const truncated = entry && entry.truncated && Number(entry.truncated.total) > 0
      ? entry.truncated
      : null;
    if (!truncated) return null;
    const totals = entry.totals || counts || {};
    const limits = truncated.limits && typeof truncated.limits === 'object'
      ? truncated.limits
      : null;
    const limitNote = limits
      // 批量挖掘脚本引用/施引两侧上限可分别设置（默认 200/20），分别报出
      ? '，上限 引用 ' + (limits.references != null ? limits.references : '—')
        + ' 条 · 被引 ' + (limits.citations != null ? limits.citations : '—') + ' 条'
      : '，每侧上限 ' + (truncated.limit || '—') + ' 条';
    const foot = this.el(doc, 'div', { class: 'zgp-foot' });
    const row = this.el(doc, 'div', { class: 'zgp-foot-trunc' });
    row.appendChild(this.el(doc, 'span', null,
      '已截断 ' + truncated.total + ' 条：数据源返回 引用 '
      + (totals.references || counts.references) + ' · 被引 '
      + (totals.citations || counts.citations) + limitNote));
    const link = this.el(doc, 'button', {
      class: 'zgp-linkbtn',
      type: 'button',
      title: '打开 Zotero 设置 → Zotero Graph Links'
    }, '调大「每侧保存记录上限」 ↗');
    link.addEventListener('click', evt => {
      if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
      this.openPreferencesPane(this.PREF_PANE_ID);
    });
    row.appendChild(link);
    foot.appendChild(row);
    return foot;
  },

  /**
   * 与种子文献的关联度表：paperId → 分数。
   *
   * 口径与图谱窗口的种子边完全一致（ZoteroGraphSimilarity.seedSimilarity）：
   * 文献与种子共享参考文献 ≥2 篇时在基线上加分（引用侧基线 0.45、被引侧 0.35），
   * 否则取基线。数据直接读图谱栏同一份原始邻域缓存 oa:raw:v2:<seedId>，不联网；
   * 缓存不在（过期或从未抓过原始邻域）时返回 null，排序退回方向基线 + 被引数。
   */
  async buildRelationScores(entry) {
    try {
      const seedId = entry && entry.seed && entry.seed.paperId;
      if (!seedId) return null;
      if (typeof ZoteroGraphCache === 'undefined' || !ZoteroGraphCache
        || typeof ZoteroGraphCache.get !== 'function') return null;
      if (typeof ZoteroGraphCache.init === 'function') await ZoteroGraphCache.init();
      const raw = ZoteroGraphCache.get('oa:raw:v2:' + seedId);
      if (!raw) return null;
      const seedRefs = new Set(raw.seedRefs || []);
      const scores = new Map();
      const papers = (raw.refPapers || []).concat(raw.citePapers || []);
      for (const paper of papers) {
        if (!paper || !paper.paperId) continue;
        const score = this.seedScoreOfPaper(paper, seedRefs);
        if (Number.isFinite(score)) scores.set(String(paper.paperId), score);
      }
      return scores.size ? scores : null;
    }
    catch (e) {
      return null;
    }
  },

  /** 单篇原始邻域文献对种子的关联度（与图谱窗口种子边同口径） */
  seedScoreOfPaper(paper, seedRefs) {
    try {
      if (typeof ZoteroGraphSimilarity !== 'undefined' && ZoteroGraphSimilarity
        && typeof ZoteroGraphSimilarity.seedSimilarity === 'function') {
        return Number(ZoteroGraphSimilarity.seedSimilarity(paper, seedRefs));
      }
    }
    catch (e) { /* 落到下面的同公式兜底 */ }
    const refs = paper && paper._refs ? paper._refs : [];
    let shared = 0;
    for (const id of refs) if (seedRefs.has(id)) shared++;
    const base = paper && paper.relation === 'reference' ? 0.45 : 0.35;
    return shared >= 2 ? Math.min(0.85, base + shared / 20) : base;
  },

  /** 记录在「关联度」排序里的分数；缺关联度数据时退回方向基线（引用 0.45 / 被引 0.35） */
  relationScore(rec, simMap) {
    const pid = rec && rec.paperId;
    if (simMap && pid !== undefined && pid !== null) {
      const key = String(pid);
      const value = typeof simMap.get === 'function' ? simMap.get(key) : simMap[key];
      if (Number.isFinite(value)) return value;
    }
    return rec && rec.type === 'citation' ? 0.35 : 0.45;
  },

  normalizeSortKey(key) {
    return this.SORT_OPTIONS.some(opt => opt.key === key) ? key : this.DEFAULT_SORT;
  },

  /**
   * 排序：返回新数组，不改 records。
   *   时间   —— 发表年份从新到旧，缺年份靠后；同年按被引数、原顺序
   *   关联度 —— 与种子的关联度从高到低；同分按被引数、年份、原顺序
   *   被引数 —— 被引次数从多到少；同数按年份、原顺序
   */
  sortRecords(records, sortKey, simMap) {
    const key = this.normalizeSortKey(sortKey);
    const list = Array.isArray(records) ? records : [];
    const rows = list.map((rec, idx) => ({
      rec,
      idx,
      year: Number(rec && rec.year) || 0,
      cites: Number(rec && rec.citationCount) || 0,
      score: key === 'relevance' ? this.relationScore(rec, simMap) : 0
    }));
    const byIdx = (a, b) => a.idx - b.idx;
    const byYear = (a, b) => b.year - a.year;
    const byCites = (a, b) => b.cites - a.cites;
    if (key === 'citations') {
      rows.sort((a, b) => byCites(a, b) || byYear(a, b) || byIdx(a, b));
    }
    else if (key === 'relevance') {
      rows.sort((a, b) => (b.score - a.score) || byCites(a, b) || byYear(a, b) || byIdx(a, b));
    }
    else {
      rows.sort((a, b) => byYear(a, b) || byCites(a, b) || byIdx(a, b));
    }
    return rows.map(row => row.rec);
  },

  /** 排序条显隐与当前选中态：无记录时隐藏；当前排序按钮 aria-pressed 与高亮同步 */
  syncSortBar(ctx, entry) {
    if (!ctx || !ctx.sortbar) return;
    const total = entry ? ((entry.records && entry.records.length) || 0) : 0;
    if (total > 0) ctx.sortbar.removeAttribute('hidden');
    else ctx.sortbar.setAttribute('hidden', 'hidden');
    const current = this.normalizeSortKey(ctx.sortKey);
    for (const btn of ctx.sortBtns || []) {
      const active = btn.getAttribute('data-sort') === current;
      btn.setAttribute('class', active ? 'zgp-sort-btn is-active' : 'zgp-sort-btn');
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  },

  /** 打开 Zotero 设置里的某个面板（插件面板 id 见 PREF_PANE_ID）；API 缺失时静默返回 false */
  openPreferencesPane(paneID) {
    try {
      const internal = typeof Zotero !== 'undefined' && Zotero && Zotero.Utilities
        && Zotero.Utilities.Internal;
      if (internal && typeof internal.openPreferences === 'function') {
        internal.openPreferences(paneID);
        return true;
      }
    }
    catch (e) {
      try { Zotero.debug('Zotero Graph ItemPane: openPreferences failed: ' + e); } catch (_) {}
    }
    return false;
  },

  async refresh(ctx) {
    const { refreshBtn, body, item } = ctx;
    if (this._busy.has(body)) return;
    this._busy.add(body);
    const original = refreshBtn.textContent;
    refreshBtn.disabled = true;
    try {
      refreshBtn.textContent = '获取中…';
      const entry = await this.fetchRelations(item, msg => {
        if (ctx.token === this._tokenRefs) this.setStatus(ctx, msg);
      });
      refreshBtn.textContent = original;
      if (ctx.token !== this._tokenRefs) return;
      refreshBtn.textContent = '重新获取';
      ctx.simMap = entry ? await this.buildRelationScores(entry) : null;
      if (ctx.token !== this._tokenRefs) return;
      this.paintReferences(ctx, entry);
      if (entry && entry.persisted === false) {
        this.setStatus(ctx, '已获取，但写入本地存储失败：'
          + (ZoteroGraphRelations.lastError || '未知原因'));
      }
      // 落盘成功必须让「关系图谱」栏跟着重画：两栏各持 token、各自只在挂载时读一次，
      // 列表栏重绘不会波及图谱栏——不通知就会出现「列表 46 条、图谱说暂无数据」。
      if (!this.notifyRelationsChanged(item)) {
        Zotero.debug('Zotero Graph ItemPane: network pane refresh unavailable,'
          + ' it will update on next mount');
      }
    }
    catch (e) {
      refreshBtn.textContent = original;
      if (ctx.token !== this._tokenRefs) return;
      this.clear(body);
      body.appendChild(this.el(body.ownerDocument, 'div', { class: 'zgp-error' },
        '获取失败：' + (e && e.message ? e.message : e)));
    }
    finally {
      refreshBtn.disabled = false;
      this._busy.delete(body);
    }
  },

  /**
   * 通知「关系图谱」栏重新渲染。
   *
   * 首选 Zotero 自己的 section refresh：它在 `onInit` 里以 `refresh` 属性下发
   * （`itemPaneCustomSection.js#_handleInit`），内部走 `_forceRenderAll()`，
   * 会清掉渲染标记后重跑 onRender/onAsyncRender，等于完整重挂一次栏目。
   * 拿不到（旧版本、或 onInit 未触发）时退回直接按 DOM 找 body 重画。
   */
  notifyRelationsChanged(item) {
    try {
      if (typeof ZoteroGraph !== 'undefined' && ZoteroGraph
        && typeof ZoteroGraph.refreshSection === 'function'
        && ZoteroGraph.refreshSection('zotero-graph-network')) {
        return true;
      }
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: refreshSection failed: ' + e);
    }
    return this.remountNetwork(item);
  },

  /** 兜底：按 paneID 找到活着的 body，直接重挂一次图谱栏 */
  remountNetwork(item) {
    let doc = null;
    try { doc = Zotero.getMainWindow().document; }
    catch (e) { doc = null; }
    if (!doc) return false;
    let host = null;
    try {
      host = doc.querySelector('item-pane-custom-section[data-pane="zotero-graph-network"]');
    }
    catch (e) { host = null; }
    const body = host && host.querySelector('[data-type="body"]');
    if (!body) return false;
    try {
      this.mountNetwork(body, item);
      return true;
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: remountNetwork failed: ' + e);
      return false;
    }
  },

  renderGroup(doc, entry, type, ctx) {
    const isRef = type === 'reference';
    const sortKey = ctx && ctx.sortKey !== undefined ? ctx.sortKey : this.DEFAULT_SORT;
    const simMap = ctx && ctx.simMap ? ctx.simMap : null;
    // 两个分组各自按当前排序键重排，组内顺序才是展示顺序（索引随之重编）
    const records = this.sortRecords(
      (entry.records || []).filter(r => r.type === type), sortKey, simMap
    );
    const group = this.el(doc, 'div', { class: 'zgp-group' });

    const head = this.el(doc, 'div', {
      class: 'zgp-group-head', tabindex: '0', role: 'button', 'aria-expanded': 'true'
    });
    const caret = this.el(doc, 'span', { class: 'zgp-caret' }, '▾');
    head.appendChild(caret);
    head.appendChild(this.el(doc, 'span', null, isRef ? '本文引用的文献' : '被引文献'));
    head.appendChild(this.el(doc, 'span', {
      class: 'zgp-badge ' + (isRef ? 'zgp-badge-out' : 'zgp-badge-in')
    }, isRef ? '→ 引用' : '← 被引'));
    head.appendChild(this.el(doc, 'span', { class: 'zgp-count' }, '（' + records.length + ' 条）'));
    group.appendChild(head);

    const rows = this.el(doc, 'div', { class: 'zgp-rows' });
    group.appendChild(rows);

    const toggleRows = () => {
      rows.hidden = !rows.hidden;
      caret.textContent = rows.hidden ? '▸' : '▾';
      head.setAttribute('aria-expanded', rows.hidden ? 'false' : 'true');
    };
    head.addEventListener('click', toggleRows);
    head.addEventListener('keydown', evt => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        toggleRows();
      }
    });

    if (!records.length) {
      rows.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        isRef ? '没有检索到本文引用的文献。' : '没有检索到被引文献。'));
      return group;
    }

    // 首屏只放 PAGE_SIZE（10）条，之后每点一次「加载更多」再追加 PAGE_SIZE 条，
    // 直到全部加载完按钮消失。新条目插在「加载更多」之前（先把按钮摘下来再挂回尾部）。
    let shown = 0;
    let more = null;
    const appendBatch = limit => {
      const end = Math.min(records.length, shown + limit);
      for (let i = shown; i < end; i++) {
        rows.appendChild(this.renderRow(doc, records[i], i + 1, { ctx }));
      }
      shown = end;
    };
    const removeMore = () => {
      if (!more) return;
      if (more.parentNode && typeof more.parentNode.removeChild === 'function') {
        more.parentNode.removeChild(more);
      }
      else if (typeof more.remove === 'function') {
        more.remove();
      }
    };
    const syncMore = () => {
      const remaining = records.length - shown;
      if (remaining <= 0) {
        removeMore();
        return;
      }
      if (!more) {
        more = this.el(doc, 'div', { class: 'zgp-more' });
        const btn = this.el(doc, 'button', { class: 'zgp-btn zgp-more-btn', type: 'button' }, '加载更多');
        btn.addEventListener('click', () => {
          removeMore();
          appendBatch(this.PAGE_SIZE);
          syncMore();
        });
        more._zgpBtn = btn;
        more.appendChild(btn);
      }
      more._zgpBtn.textContent = '加载更多（剩余 ' + remaining + ' 条）';
      rows.appendChild(more);
    };
    appendBatch(this.PAGE_SIZE);
    syncMore();

    return group;
  },

  /**
   * 列表项：可折叠。折叠态只显示文献名；展开后给出方向、作者/年份/期刊/被引、
   * 库内状态与「创建条目」，以及打开条目/网页的动作按钮。
   * 同一 scope（一个面板 body，测试里无 ctx 时取所在根节点）最多只展开一项，
   * 展开新项会先折叠旧项。
   */
  renderRow(doc, rec, index, opts) {
    const isRef = rec.type === 'reference';
    const ctx = opts && opts.ctx;
    const item = this.el(doc, 'div', { class: 'zgp-item' });
    if (rec.paperId) item.setAttribute('data-paper-id', String(rec.paperId));
    item.setAttribute('data-index', String(index));
    item._zgpRec = rec;

    const head = this.el(doc, 'div', {
      class: 'zgp-item-head', tabindex: '0', role: 'button', 'aria-expanded': 'false'
    });
    const caret = this.el(doc, 'span', { class: 'zgp-item-caret' }, '▸');
    head.appendChild(caret);
    head.appendChild(this.el(doc, 'span', { class: 'zgp-item-title' }, rec.title || '(无标题)'));
    item.appendChild(head);

    const body = this.el(doc, 'div', { class: 'zgp-item-body' });
    body.hidden = true;
    body.setAttribute('hidden', 'hidden');
    item.appendChild(body);

    // 方向在组头已经写明，展开信息里保留 → / ← 让每条记录自带方向
    const meta = this.el(doc, 'div', { class: 'zgp-meta' });
    meta.appendChild(this.el(doc, 'span', {
      class: 'zgp-dir ' + (isRef ? 'out' : 'in'),
      title: isRef ? '本文引用了这篇文献' : '这篇文献引用了本文'
    }, isRef ? '→' : '←'));
    const bits = [];
    if (rec.authors && rec.authors.length) bits.push(this.fmtAuthors(rec));
    if (rec.year) bits.push(String(rec.year));
    if (rec.venue) bits.push(String(rec.venue).slice(0, 60));
    if (rec.citationCount) bits.push('被引 ' + rec.citationCount);
    if (bits.length) meta.appendChild(this.el(doc, 'span', null, bits.join(' · ')));
    body.appendChild(meta);

    // 只有真正起区分作用的才做徽标：互引、库内状态、重复候选
    const tags = this.el(doc, 'div', { class: 'zgp-tags' });
    if (rec.mutual) tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge' }, '互引'));
    const { stateBadge, createBtn } = this.buildRowStatus(doc, rec, tags, item, ctx, index);
    item._zgpBadge = stateBadge;
    item._zgpCreateBtn = createBtn;
    if (Number(rec.localConflicts) > 1) {
      tags.appendChild(this.el(doc, 'span', {
        class: 'zgp-badge zgp-badge-warn',
        title: '库里可能有 ' + rec.localConflicts
          + ' 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇'
      }, '重复候选 ×' + rec.localConflicts));
    }

    const foot = this.el(doc, 'div', { class: 'zgp-item-foot' });
    foot.appendChild(tags);
    // 打开动作从「整行可点」挪进展开区：折叠态点标题只负责展开/收起
    const openBtn = this.el(doc, 'button', {
      class: 'zgp-btn zgp-item-open', type: 'button', title: '打开条目或文献网页'
    }, rec.localItemID ? '打开条目 ↗' : '打开网页 ↗');
    openBtn.addEventListener('click', evt => {
      if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
      this.openRecord(rec);
    });
    foot.appendChild(openBtn);
    item._zgpOpenBtn = openBtn;
    body.appendChild(foot);

    item._zgpOpen = false;
    item._zgpSetOpen = open => this.setItemOpen(item, head, body, caret, open);
    const toggle = () => this.toggleItem(item, ctx);
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', evt => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        toggle();
      }
    });
    return item;
  },

  /** 设置单个列表项的展开态（只改 DOM 与 aria，不处理互斥） */
  setItemOpen(item, head, body, caret, open) {
    item._zgpOpen = !!open;
    body.hidden = !open;
    if (open) body.removeAttribute('hidden');
    else body.setAttribute('hidden', 'hidden');
    caret.textContent = open ? '▾' : '▸';
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    item.setAttribute('class', open ? 'zgp-item is-open' : 'zgp-item');
  },

  /** 展开状态的归属：有 ctx 挂在 ctx 上（一次挂载一份），否则挂到列表所在的根节点 */
  itemScope(item, ctx) {
    if (ctx && typeof ctx === 'object') return ctx;
    let node = item;
    while (node && node.parentNode) node = node.parentNode;
    return node || item;
  },

  /** 折叠当前已展开的项（except 自己除外） */
  collapseExpandedItem(scope, except) {
    const prev = scope && scope._zgpExpandedItem;
    if (!prev || prev === except) return;
    scope._zgpExpandedItem = null;
    if (typeof prev._zgpSetOpen === 'function') prev._zgpSetOpen(false);
  },

  /** 切换列表项：展开新项前先折叠旧项，保证面板里最多只展开一条 */
  toggleItem(item, ctx) {
    const scope = this.itemScope(item, ctx);
    const opening = !item._zgpOpen;
    this.collapseExpandedItem(scope, item);
    item._zgpSetOpen(opening);
    scope._zgpExpandedItem = opening ? item : null;
  },

  /**
   * 库内状态徽标映射（唯一来源）：列表行与图谱节点详情共用。
   * needsCreate 为 true 时行内才给出「创建条目」入口（未收录）。
   */
  levelBadge(level) {
    if (level === 'matched') return { label: '库内', cls: 'zgp-badge-ok', needsCreate: false };
    if (level === 'ambiguous') return { label: '疑似库内', cls: 'zgp-badge-warn', needsCreate: false };
    return { label: '未收录', cls: 'zgp-badge-miss', needsCreate: true };
  },

  /** 节点与种子的关系徽标映射（图谱节点详情用） */
  relationBadge(relation) {
    if (relation === 'seed') return { label: '种子文献', cls: 'zgp-badge-seed' };
    if (relation === 'citation') return { label: '被引文献', cls: 'zgp-badge-in' };
    return { label: '本文引用', cls: 'zgp-badge-out' };
  },

  /** 行内状态徽标与「创建条目」按钮：只有未收录行才给出创建入口 */
  buildRowStatus(doc, rec, tags, row, ctx, index) {
    const badge = this.levelBadge(rec.localLevel);
    const stateBadge = this.el(doc, 'span', { class: 'zgp-badge ' + badge.cls }, badge.label);
    tags.appendChild(stateBadge);
    if (!badge.needsCreate) return { stateBadge, createBtn: null };
    const createBtn = this.buildCreateButton(doc, rec, row, ctx, index);
    tags.appendChild(createBtn);
    return { stateBadge, createBtn };
  },

  /** 未收录行的「创建条目」按钮：点击只触发创建，不冒泡成整行的「打开」 */
  buildCreateButton(doc, rec, row, ctx, index) {
    const createBtn = this.el(doc, 'button', {
      class: 'zgp-btn zgp-create',
      type: 'button',
      title: '按这条文献的元数据在 Zotero 中创建条目'
    }, '创建条目');
    createBtn.addEventListener('click', evt => {
      if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
      return this.createRecord(rec, ctx, { row, button: createBtn, index });
    });
    // 按钮上的回车/空格只触发创建，不能冒泡成整行的「打开」
    createBtn.addEventListener('keydown', evt => {
      if (evt && (evt.key === 'Enter' || evt.key === ' ')) evt.stopPropagation();
    });
    return createBtn;
  },

  /**
   * 未收录行点「创建条目」：按记录元数据在 Zotero 里建条目，成功后把该记录
   * （同 paperId 的引用/施引两条都算）就地更新为「库内」并落盘。
   *
   * 复用 Identity.importPaper 的元数据映射与查重；silent 模式不弹确认框，
   * 库里已有（DOI/标题精确命中）时直接复用已有条目，不新建重复条目。
   */
  async createRecord(rec, ctx, ui) {
    const button = ui && ui.button;
    const row = ui && ui.row;
    const doc = (ctx && ctx.body && ctx.body.ownerDocument)
      || (row && row.ownerDocument)
      || null;
    const key = this.createKey(ctx, rec);
    if (this._creating.has(key)) return null;
    this._creating.add(key);
    if (button) {
      button.disabled = true;
      button.textContent = '创建中…';
    }
    try {
      const item = await this.importRecord(rec, ctx, doc);
      const reused = !!(ZoteroGraphIdentity.lastImport && ZoteroGraphIdentity.lastImport.reused);
      const patch = this.createdPatch(item, reused);
      // 先更新内存记录：即使落盘失败，当前窗口与本次会话的显示也是「库内」
      Object.assign(rec, patch);
      await this.commitCreated(ctx, rec, item, patch);
      return item;
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: createRecord failed: ' + e);
      if (button) {
        button.disabled = false;
        button.textContent = '创建失败，重试';
        button.title = '创建失败：' + (e && e.message ? e.message : e);
      }
      return null;
    }
    finally {
      this._creating.delete(key);
    }
  },

  /** 防重入键：同一条目下同一篇文献只允许一个创建请求在途 */
  createKey(ctx, rec) {
    return (ctx && ctx.item ? ctx.item.libraryID + '-' + ctx.item.key : '')
      + ':' + (rec.paperId || rec.title || '');
  },

  /** 调 Identity 静默导入：不弹确认框，库里已有精确命中时直接复用已有条目 */
  async importRecord(rec, ctx, doc) {
    if (typeof ZoteroGraphIdentity === 'undefined' || !ZoteroGraphIdentity
      || typeof ZoteroGraphIdentity.importPaper !== 'function'
      || typeof ZoteroGraphIdentity.paperFromRecord !== 'function') {
      Zotero.debug('Zotero Graph ItemPane: modules/identity.js not loaded');
      throw new Error('导入功能暂时用不了，请重启 Zotero 后再试');
    }
    const paper = ZoteroGraphIdentity.paperFromRecord(rec);
    const win = doc && doc.defaultView ? doc.defaultView : null;
    const importOpts = { silent: true };
    if (ctx && ctx.item && Number.isInteger(ctx.item.libraryID)) {
      importOpts.libraryID = ctx.item.libraryID;
    }
    const item = await ZoteroGraphIdentity.importPaper(paper, win, importOpts);
    if (!item) throw new Error('未能创建条目');
    return item;
  },

  /** 创建成功后要写回记录的匹配字段 */
  createdPatch(item, reused) {
    return {
      localLevel: 'matched',
      localItemID: Number.isInteger(item.id) ? item.id : null,
      localLibraryID: Number.isInteger(item.libraryID) ? item.libraryID : null,
      localReason: reused ? 'created-existing' : 'created',
      localConflicts: 0
    };
  },

  /** 落盘匹配结果、失效本地索引缓存，并原地刷新两栏显示 */
  async commitCreated(ctx, rec, item, patch) {
    if (ctx && ctx.item && rec.paperId && typeof ZoteroGraphRelations !== 'undefined'
      && ZoteroGraphRelations && typeof ZoteroGraphRelations.markMatched === 'function') {
      try {
        await ZoteroGraphRelations.markMatched(ctx.item, rec.paperId, item, patch);
      }
      catch (e) {
        Zotero.debug('Zotero Graph ItemPane: markMatched failed: ' + e);
      }
    }
    // 新建条目会让本地索引过期，下次匹配/刷新要重建
    this._index = null;
    this._indexAt = 0;
    if (ctx && ctx.token === this._tokenRefs) {
      this.updateCreatedRows(ctx, rec, patch);
      if (ctx.item) this.notifyRelationsChanged(ctx.item);
    }
  },

  /** 把同 paperId 的行一起标成「库内」：引用/施引两侧可能各有一条记录 */
  updateCreatedRows(ctx, rec, patch) {
    const body = ctx && ctx.body;
    const paperId = rec && rec.paperId;
    if (!body || !paperId) return;
    for (const row of this.findRows(body, paperId)) {
      const other = row._zgpRec;
      if (other && other !== rec) Object.assign(other, patch || {});
      const badge = row._zgpBadge;
      if (badge) {
        badge.textContent = '库内';
        badge.setAttribute('class', 'zgp-badge zgp-badge-ok');
      }
      const btn = row._zgpCreateBtn;
      if (btn) {
        btn.setAttribute('hidden', 'hidden');
        btn.disabled = true;
      }
      if (row._zgpOpenBtn && patch && patch.localLevel === 'matched') {
        row._zgpOpenBtn.textContent = '打开条目 ↗';
      }
    }
  },

  /** 按 data-paper-id 找行（不用 querySelectorAll，桩 DOM 也能跑） */
  findRows(node, paperId) {
    const out = [];
    if (!node || !paperId) return out;
    const children = node.children || [];
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) continue;
      if (typeof child.getAttribute === 'function'
        && child.getAttribute('data-paper-id') === String(paperId)) {
        out.push(child);
      }
      if (child.children && child.children.length) {
        const nested = this.findRows(child, paperId);
        for (const hit of nested) out.push(hit);
      }
    }
    return out;
  },

  openRecord(rec) {
    try {
      if (rec.localItemID) {
        const win = Zotero.getMainWindow();
        if (win && win.ZoteroPane) {
          win.ZoteroPane.selectItem(rec.localItemID);
          if (win.Zotero_Tabs && win.Zotero_Tabs.select) win.Zotero_Tabs.select('zotero-pane');
          return;
        }
      }
      const url = rec.url || (rec.doi ? 'https://doi.org/' + rec.doi : '');
      if (url && Zotero.launchURL) Zotero.launchURL(url);
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: openRecord failed: ' + e);
    }
  },

  /* ---------------- 关系图谱栏目 ---------------- */

  mountNetwork(container, item, opts) {
    const doc = container.ownerDocument;
    this.ensureStyle(doc);
    const token = ++this._tokenNet;

    this.clear(container);
    const root = this.el(doc, 'div', { class: 'zgp-root' });
    container.appendChild(root);
    const body = this.el(doc, 'div');
    root.appendChild(body);
    body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' }, '正在读取关系数据…'));

    const ctx = {
      container, root, body, item, token,
      setSummary: opts && opts.setSectionSummary
    };
    this.fillNetwork(ctx).catch(e => {
      if (token !== this._tokenNet) return;
      Zotero.debug('Zotero Graph ItemPane: fillNetwork failed: '
        + (e && e.stack ? e.stack : e));
      this.clear(body);
      body.appendChild(this.el(doc, 'div', { class: 'zgp-error' },
        '关系图没能画出来，请重新打开该条目再试。'));
    });
  },

  async fillNetwork(ctx) {
    const { body, item, token } = ctx;
    const doc = body.ownerDocument;
    if (token !== this._tokenNet) return;

    if (!this.isRegular(item)) {
      this.clear(body);
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' }, '请选择一条文献条目。'));
      this.setSummaryText(ctx, '');
      return;
    }

    await ZoteroGraphRelations.init();
    if (token !== this._tokenNet) return;

    this.paintNetwork(ctx, ZoteroGraphRelations.get(item));
  },

  paintNetwork(ctx, entry, notice) {
    const { body, item } = ctx;
    const doc = body.ownerDocument;
    this.destroyNetworkView(ctx);
    this.clear(body);
    this.applySummary(ctx, entry);

    if (!entry) {
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        '该条目还没有关系数据。在「引用与被引」栏点「获取引用数据」联网拉一次，'
        + '两栏画的是同一份本地记录。'));
      // 内存里的 data 可能落后于磁盘（另一个窗口刚写过），给一个不联网的重读入口，
      // 免得用户被迫重新联网抓一遍。
      const row = this.el(doc, 'div', { class: 'zgp-toolbar' });
      const reread = this.el(doc, 'button', { class: 'zgp-linkbtn', type: 'button' },
        '重新读取本地数据');
      reread.title = '强制重读本地记录文件，不联网';
      reread.addEventListener('click', () => this.reloadNetwork(ctx, reread));
      row.appendChild(reread);
      body.appendChild(row);
      if (notice) body.appendChild(this.el(doc, 'div', { class: 'zgp-foot' }, notice));
      return;
    }

    const refs = (entry.records || []).filter(r => r.type === 'reference');
    const cits = (entry.records || []).filter(r => r.type === 'citation');
    if (!refs.length && !cits.length) {
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        '该条目没有引用或被引记录，无法绘制关系图谱。'));
      return;
    }

    const seedTitle = (entry.seed && entry.seed.title)
      || String(item.getField('title') || '(未命名条目)');

    // 面板宽度就是画布宽度。量不到时（栏目折叠状态下 clientWidth 为 0）按 300 兜底，
    // 不再跳 460：那个阈值让 299px 的面板被当成 460 来画，整图缩到 65%，
    // 10.5px 的字只剩 6.8px——图上什么都看不清。
    let width = 0;
    try {
      width = Math.round(body.getBoundingClientRect().width || body.clientWidth || 0);
    }
    catch (e) { width = 0; }
    if (!width) width = 300;

    // 缩略图谱：和独立窗口共用缓存与构图函数，节点预算更小；画布本身可拖拽/缩放/点选。
    // 角落按钮把「看全貌」这件事交还给独立窗口（那里有筛选、布局切换和 300 个节点的空间）。
    const canvas = this.el(doc, 'div', { class: 'zgp-mini' });
    const openBtn = this.el(doc, 'button', { class: 'zgp-btn zgp-mini-btn', type: 'button' },
      '全图 ↗');
    openBtn.title = '在独立窗口打开完整图谱（可筛选、可切换布局）';
    openBtn.addEventListener('click', () => this.openFullGraph(ctx));
    canvas.appendChild(openBtn);
    body.appendChild(canvas);

    // 选中节点后展开的详情区：未选中时隐藏，不占用视觉空间；底部不再放统计/图例/时间说明。
    const detail = this.el(doc, 'div', {
      class: 'zgp-detail', role: 'region', 'aria-label': '节点详情'
    });
    detail.setAttribute('hidden', 'hidden');
    body.appendChild(detail);

    this.paintMiniGraph(ctx, entry, seedTitle, canvas, detail, width).catch(e => {
      Zotero.debug('Zotero Graph ItemPane: paintMiniGraph failed: ' + e);
    });
  },

  destroyNetworkView(ctx) {
    if (!ctx || !ctx.networkView) return;
    try { ctx.networkView.destroy(); }
    catch (e) { Zotero.debug('Zotero Graph ItemPane: destroyNetworkView failed: ' + e); }
    ctx.networkView = null;
  },

  /** 空态下的「重新读取本地数据」：强制重读磁盘，不联网 */
  async reloadNetwork(ctx, btn) {
    const { item, token } = ctx;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '读取中…';
    }
    let ok = true;
    try {
      await ZoteroGraphRelations.reload();
    }
    catch (e) {
      ok = false;
      Zotero.debug('Zotero Graph ItemPane: relations reload failed: ' + e);
    }
    if (token !== this._tokenNet) return;
    if (!ok) {
      this.clear(ctx.body);
      ctx.body.appendChild(this.el(ctx.body.ownerDocument, 'div', { class: 'zgp-error' },
        '读取本地记录失败，稍后再试。'));
      return;
    }
    const entry = ZoteroGraphRelations.get(item);
    if (entry) {
      this.paintNetwork(ctx, entry);
      return;
    }
    // 空态里带上文件里现有多少条，避免"到底没读到还是本来没有"分不清
    let total = 0;
    try { total = Object.keys(ZoteroGraphRelations.data.items || {}).length; }
    catch (e) { total = 0; }
    this.paintNetwork(ctx, null, '已重新读取本地文件，其中仍没有该条目的记录。'
      + '（文件里现有 ' + total + ' 篇文献的记录）');
  },

  /**
   * 面板内的关系图：种子在左上，邻居单列竖排，连线走左侧竖直干线。
   *
   * 两个坑是被实测钉出来的，别改回去：
   *  1) viewBox 必须等于容器实测宽度。曾把宽度钳到 320（实际面板 300），整图缩
   *     6.25%，10.5px 的字落到 9.84px、1px 的线落到 0.94px，暗色下糊成一片。
   *     同理不要再写死 svg 的 height 属性，让浏览器按 viewBox 比例算，才 1:1。
   *  2) 连线不能从种子向两侧扇形发散。镜像双列时每条边都要横穿本列上方各行的
   *     标签，截图上标题被连线切掉三分之一。改成「竖直干线 + 短横线接节点」后，
   *     干支线全在标签左侧的专用通道里，几何上压不到字。
   *
   * 代价是单列矮一半：同样高度装不下原来 22 条，所以按比例截到 GRAPH_LIMIT 条
   * （任一侧有数据时至少留 MIN_SIDE 行，避免一侧被另一侧挤成零）。实际画了多少
   * 条写在 data-shown / data-total 上，由页脚如实报出，不在这里写死文案。
   */
  buildNetworkSvg(doc, seedTitle, refs, cits, panelWidth) {
    // 加载顺序错了就当场报错，别让面板画出一张静默错位的图
    if (typeof ZoteroGraphLayout === 'undefined') {
      Zotero.debug('Zotero Graph ItemPane: modules/graph-layout.js not loaded');
      throw new Error('图形布局没能加载，请重新打开条目后再试');
    }
    const SVGNS = 'http://www.w3.org/2000/svg';
    const MIN_SIDE = 3;
    // 配额与几何都搬到了 modules/graph-layout.js：那套算术以前只能靠截图验证
    const { refCount, citCount } = ZoteroGraphLayout.quotaFor(
      refs.length, cits.length, this.GRAPH_LIMIT, MIN_SIDE);
    const rowsSpec = [];
    refs.slice(0, refCount).forEach(rec => rowsSpec.push({ rec, dir: 'out' }));
    cits.slice(0, citCount).forEach(rec => rowsSpec.push({ rec, dir: 'in' }));

    const geo = ZoteroGraphLayout.listGeometry(panelWidth, rowsSpec.length);
    const { width, height, trunkX, dotX, dotR, seedY, seedR } = geo;
    const yFor = geo.rowY;

    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'zgp-svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('preserveAspectRatio', 'xMinYMin meet');
    svg.setAttribute('width', '100%');
    svg.setAttribute('data-shown', String(rowsSpec.length));
    svg.setAttribute('data-total', String(refs.length + cits.length));

    const addLine = (x1, y1, x2, y2, cls) => {
      const line = doc.createElementNS(SVGNS, 'line');
      line.setAttribute('x1', x1); line.setAttribute('y1', y1);
      line.setAttribute('x2', x2); line.setAttribute('y2', y2);
      line.setAttribute('class', 'zgp-link ' + cls);
      svg.appendChild(line);
    };

    // 主干：从种子底部垂直下行到最后一个节点，全程在标签左边界之外
    if (rowsSpec.length) {
      addLine(trunkX, seedY + seedR, trunkX, yFor(rowsSpec.length - 1), 'zgp-trunk');
    }

    rowsSpec.forEach((row, i) => {
      const y = yFor(i);
      // 短横线只占干线到圆点之间那 22px，不进标签区
      addLine(trunkX, y, dotX - dotR - 2, y, row.dir);
      svg.appendChild(this._networkNodeGroup(doc, row, geo, y));
    });

    svg.appendChild(this._networkSeedGroup(doc, seedTitle, geo));
    return svg;
  },

  /** 关系图里单个邻接节点：圆点 + 方向标签 + 悬停提示，点击打开该条记录 */
  _networkNodeGroup(doc, row, geo, y) {
    const SVGNS = 'http://www.w3.org/2000/svg';
    const rec = row.rec;
    const dotX = geo.dotX;
    const dotR = geo.dotR;
    const labelX = geo.labelX;
    const labelPx = geo.labelPx;
    const g = doc.createElementNS(SVGNS, 'g');
    g.setAttribute('class', 'zgp-node '
      + (row.dir === 'out' ? 'zgp-ref' : 'zgp-cit')
      + (rec.localLevel === 'missing' ? ' zgp-miss' : ''));
    const title = doc.createElementNS(SVGNS, 'title');
    title.textContent = (rec.title || '')
      + (rec.year ? ' (' + rec.year + ')' : '')
      + (rec.type === 'reference' ? ' · 引用' : ' · 被引')
      + (rec.localLevel === 'matched' ? ' · 库内' : '');
    g.appendChild(title);

    const circle = doc.createElementNS(SVGNS, 'circle');
    circle.setAttribute('cx', dotX); circle.setAttribute('cy', y);
    circle.setAttribute('r', dotR);
    g.appendChild(circle);

    const text = doc.createElementNS(SVGNS, 'text');
    text.setAttribute('x', labelX);
    text.setAttribute('y', y + 3.5);
    text.setAttribute('text-anchor', 'start');
    // 方向标记直接写进标签首字：单列后没有「左右两栏」可依，颜色又不能单独承载语义
    text.textContent = ZoteroGraphLayout.fitText(
      (row.dir === 'out' ? '→ ' : '← ') + String(rec.title || '(untitled)'),
      labelPx);
    g.appendChild(text);

    g.addEventListener('click', () => this.openRecord(rec));
    return g;
  },

  /** 关系图种子节点：放在最后画，压在干线之上 */
  _networkSeedGroup(doc, seedTitle, geo) {
    const SVGNS = 'http://www.w3.org/2000/svg';
    const trunkX = geo.trunkX;
    const seedX = geo.seedX;
    const seedY = geo.seedY;
    const seedR = geo.seedR;
    const seedPx = geo.seedPx;
    const seedG = doc.createElementNS(SVGNS, 'g');
    seedG.setAttribute('class', 'zgp-node zgp-seed');
    const seedTip = doc.createElementNS(SVGNS, 'title');
    seedTip.textContent = seedTitle;
    seedG.appendChild(seedTip);
    const seedCircle = doc.createElementNS(SVGNS, 'circle');
    seedCircle.setAttribute('cx', trunkX); seedCircle.setAttribute('cy', seedY);
    seedCircle.setAttribute('r', seedR);
    seedG.appendChild(seedCircle);
    const seedText = doc.createElementNS(SVGNS, 'text');
    seedText.setAttribute('x', seedX);
    seedText.setAttribute('y', seedY + 4);
    seedText.setAttribute('text-anchor', 'start');
    seedText.textContent = ZoteroGraphLayout.fitText(seedTitle, seedPx, { wide: 11.5, narrow: 6.2 });
    seedG.appendChild(seedText);

    return seedG;
  },

  /**
   * 缩略图谱的数据与渲染。
   *
   * 关键点：走的是和独立窗口**同一条链**——
   *   ZoteroGraphOpenAlex.loadNeighborhood(seedId)
   *     → 缓存键 oa:raw:v2:<seedId>（两个入口共用，TTL 14 天）
   *     → ZoteroGraphSimilarity.buildGraph(raw, [seedId], {...})
   * 所以节点集合、关联边、库内匹配口径都是同一套；差别只有两点，而且都是显式参数：
   *   maxNodes（这里 16 / 窗口 300）、布局（这里一次松弛 / 窗口力导向 + 动画）。
   *
   * 以前面板画不出邻居之间的边，不是因为算法不在，而是因为面板读的是落盘记录，
   * 而 relations.toRecord 只留了标题/年份/库内状态，把 _refs（每个邻居的参考文献集合）
   * 丢了 —— 没有它就算不出共引与文献耦合。这里绕开落盘记录，直接问同一个数据源。
   */
  async paintMiniGraph(ctx, entry, seedTitle, canvas, detail, width) {
    const doc = canvas.ownerDocument;
    const height = this.MINI_HEIGHT;
    const levels = new Map();
    for (const rec of entry.records || []) {
      if (rec && rec.paperId) levels.set(rec.paperId, rec);
    }
    const seedId = entry.seed && entry.seed.paperId;
    if (seedId && !levels.has(seedId)) {
      levels.set(seedId, {
        paperId: seedId,
        type: 'seed',
        localLevel: 'matched',
        localItemID: ctx.item && ctx.item.id,
        localLibraryID: ctx.item && ctx.item.libraryID,
        title: seedTitle
      });
    }

    let graph = null;
    try {
      if (!seedId) {
        Zotero.debug('Zotero Graph ItemPane: record has no seed paperId');
        throw new Error('本地记录不完整，无法绘制关系图，请重新获取引用数据');
      }
      await ZoteroGraphCache.init();
      const raw = await ZoteroGraphOpenAlex.loadNeighborhood(seedId);
      graph = ZoteroGraphSimilarity.buildGraph(raw, [seedId], {
        maxNodes: this.MINI_NODES,
        minShared: 2,
        maxEdgesPerNode: 3
      });
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: mini graph data failed: ' + e);
      graph = null;
    }
    // 异步回来时栏目可能已被重建/收起：token 变了就丢，容器已脱离文档也丢
    if (ctx.token !== this._tokenNet) return;
    if (typeof canvas.isConnected === 'boolean' && !canvas.isConnected) return;

    // 邻域数据拿不到（离线/缓存失效）时不再退回静态清单：用落盘的引用/被引记录拼一张
    // 以种子为中心的星形图，拖拽/缩放/选中看详情的交互与主路径完全一致。
    let fallback = false;
    if (!graph || !graph.nodes || graph.nodes.length < 2) {
      graph = this.buildFallbackGraph(entry, seedTitle);
      fallback = true;
    }
    if (!graph.nodes || graph.nodes.length < 2) {
      canvas.appendChild(this.buildNetworkSvg(doc, seedTitle,
        (entry.records || []).filter(r => r.type === 'reference'),
        (entry.records || []).filter(r => r.type === 'citation'),
        width));
      return;
    }
    if (fallback) {
      const note = this.el(doc, 'div', {
        class: 'zgp-mini-note',
        title: '邻居之间的关联边没算出来（离线或数据源缺参考文献集合），这里先按引用/被引清单画星形；点「全图」可在独立窗口重试'
      }, '按引用清单显示');
      canvas.appendChild(note);
    }

    let view = null;
    view = this.buildMiniGraphView(doc, graph, levels, width, height, {
      canvas,
      onSelect: (node, rec) => {
        if (ctx.token !== this._tokenNet) return;
        this.paintNodeDetail(detail, node, rec, graph, view, ctx);
      },
      onClear: () => this.hideNodeDetail(detail),
      onOpen: (node, rec) => this.openNetworkNode(node, rec, ctx)
    });
    ctx.networkView = view;
    canvas.appendChild(view.svg);

    const zoom = this.el(doc, 'div', { class: 'zgp-mini-zoom' });
    const addZoomBtn = (label, title, action) => {
      const btn = this.el(doc, 'button', {
        class: 'zgp-btn', type: 'button', title, 'aria-label': title
      }, label);
      btn.addEventListener('click', evt => {
        if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
        action();
      });
      zoom.appendChild(btn);
    };
    addZoomBtn('+', '放大', () => view.zoomAt(1.3, view.width / 2, view.height / 2));
    addZoomBtn('−', '缩小', () => view.zoomAt(1 / 1.3, view.width / 2, view.height / 2));
    addZoomBtn('⟲', '重置视图', () => view.resetView());
    canvas.appendChild(zoom);
  },

  /** 取不到邻域时的兜底图：种子 + 落盘记录组成的星形图（与交互层同构） */
  buildFallbackGraph(entry, seedTitle) {
    const seedId = (entry.seed && entry.seed.paperId) || 'seed';
    const nodes = [{
      id: seedId,
      paperId: seedId,
      title: seedTitle || '(未命名条目)',
      relation: 'seed',
      authors: [],
      year: (entry.seed && entry.seed.year) || null,
      citationCount: 0,
      venue: '',
      externalIds: {},
      url: ''
    }];
    const edges = [];
    const seen = new Set([String(seedId)]);
    for (const rec of entry.records || []) {
      if (!rec) continue;
      const pid = rec.paperId || ('rec:' + nodes.length + ':' + (rec.title || ''));
      if (seen.has(String(pid))) continue;
      seen.add(String(pid));
      nodes.push({
        id: pid,
        paperId: pid,
        title: rec.title || '(untitled)',
        relation: rec.type === 'citation' ? 'citation' : 'reference',
        authors: (rec.authors || []).map(name => (
          name && typeof name === 'object' ? name : { name: String(name) })),
        year: rec.year || null,
        venue: rec.venue || '',
        citationCount: Number(rec.citationCount) || 0,
        externalIds: { DOI: rec.doi || '' },
        url: rec.url || ''
      });
      edges.push({ source: seedId, target: pid, kind: 'seed', sim: 0 });
      if (nodes.length >= this.MINI_NODES) break;
    }
    return { nodes, edges };
  },

  /** 节点详情字段归一化：节点（构图输出）与记录（本地落盘）字段合并 */
  networkNodeInfo(node, rec) {
    const n = node || {};
    const r = rec || {};
    const relation = n.relation || (r.type === 'citation' ? 'citation'
      : (r.type === 'reference' ? 'reference' : 'seed'));
    const pickAuthors = list => {
      const out = [];
      for (const a of Array.isArray(list) ? list : []) {
        const name = a && typeof a === 'object' ? (a.name || '') : String(a || '');
        if (name) out.push(name);
      }
      return out;
    };
    let authors = pickAuthors(r.authors);
    if (!authors.length) authors = pickAuthors(n.authors);
    const ext = n.externalIds || {};
    return {
      title: String(n.title || r.title || '(无标题)'),
      authors,
      year: n.year || r.year || null,
      venue: String(n.venue || r.venue || ''),
      citationCount: Number(n.citationCount != null ? n.citationCount : (r.citationCount || 0)) || 0,
      doi: String(ext.DOI || n.doi || r.doi || ''),
      url: String(n.url || r.url || ''),
      relation,
      level: r.localLevel || (relation === 'seed' ? 'matched' : 'missing'),
      localItemID: r.localItemID || null
    };
  },

  /** 连接概况：直连种子边 + 邻居关联边，种子另按引用/被引拆开 */
  networkConnectionSummary(node, graph) {
    const id = String(node && node.id);
    const edges = (graph && graph.edges) || [];
    const byId = new Map(((graph && graph.nodes) || []).map(n => [String(n.id), n]));
    let seedCount = 0;
    let simCount = 0;
    let refCount = 0;
    let citCount = 0;
    for (const edge of edges) {
      const s = String(edge.source);
      const t = String(edge.target);
      if (s !== id && t !== id) continue;
      if (edge.kind === 'seed') {
        seedCount++;
        if (node && node.relation === 'seed') {
          const other = byId.get(s === id ? t : s);
          if (other && other.relation === 'citation') citCount++;
          else refCount++;
        }
      }
      else {
        simCount++;
      }
    }
    if (node && node.relation === 'seed') {
      const parts = [];
      if (seedCount) {
        parts.push('直接相连 ' + seedCount + ' 篇（引用 ' + refCount + ' · 被引 ' + citCount + '）');
      }
      if (simCount) parts.push('邻居关联 ' + simCount + ' 条');
      return parts.join(' · ');
    }
    const parts = [seedCount ? '与种子直连' : '未与种子直连'];
    parts.push(simCount ? '邻居关联 ' + simCount + ' 条' : '没有邻居关联边');
    return parts.join(' · ');
  },

  /**
   * 在下方详情区展示选中节点的核心信息：关系/库内徽标、标题（最多两行）、
   * 第一作者·年份·期刊·被引（单行省略），以及行内「打开条目/网页 ↗」与关闭。
   * 作者全名单、DOI、连接概况不占版面，折叠进元信息行的悬停提示。
   */
  paintNodeDetail(detail, node, rec, graph, view, ctx) {
    if (!detail || !node) return;
    const doc = detail.ownerDocument;
    this.clear(detail);
    detail.removeAttribute('hidden');
    const info = this.networkNodeInfo(node, rec);

    const rel = this.relationBadge(info.relation);
    const level = this.levelBadge(info.level);

    const head = this.el(doc, 'div', { class: 'zgp-detail-head' });
    const badges = this.el(doc, 'div', { class: 'zgp-detail-badges' });
    badges.appendChild(this.el(doc, 'span', { class: 'zgp-badge ' + rel.cls }, rel.label));
    badges.appendChild(this.el(doc, 'span', { class: 'zgp-badge ' + level.cls }, level.label));
    head.appendChild(badges);

    const tools = this.el(doc, 'div', { class: 'zgp-detail-tools' });
    const isLocal = !!(info.localItemID || (info.relation === 'seed' && ctx && ctx.item));
    const canOpen = !!(isLocal || info.url || info.doi);
    if (canOpen) {
      const openBtn = this.el(doc, 'button', {
        class: 'zgp-detail-open', type: 'button',
        title: isLocal ? '在 Zotero 中选中该条目' : '在浏览器中打开该文献页面'
      }, (isLocal ? '打开条目' : '打开网页') + ' ↗');
      openBtn.addEventListener('click', evt => {
        if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
        this.openNetworkNode(node, rec, ctx);
      });
      tools.appendChild(openBtn);
    }
    const close = this.el(doc, 'button', {
      class: 'zgp-detail-close', type: 'button', title: '关闭详情', 'aria-label': '关闭详情'
    }, '×');
    close.addEventListener('click', evt => {
      if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
      if (view && typeof view.clearSelection === 'function') view.clearSelection();
      this.hideNodeDetail(detail);
    });
    tools.appendChild(close);
    head.appendChild(tools);
    detail.appendChild(head);

    detail.appendChild(this.el(doc, 'div', {
      class: 'zgp-detail-title', title: info.title
    }, info.title));

    const authorText = this.fmtAuthors({ authors: info.authors });
    const metaBits = [];
    if (authorText) metaBits.push(authorText);
    if (info.year) metaBits.push(String(info.year));
    if (info.citationCount > 0) metaBits.push('被引 ' + info.citationCount);
    if (info.venue) metaBits.push(info.venue);
    if (metaBits.length) {
      // 悬停看全：作者全名单 · 年份 · 被引 · 期刊 · DOI · 连接概况
      const full = [];
      if (info.authors.length) full.push(info.authors.join(', '));
      if (info.year) full.push(String(info.year));
      if (info.citationCount > 0) full.push('被引 ' + info.citationCount);
      if (info.venue) full.push(info.venue);
      if (info.doi) full.push('DOI ' + info.doi);
      const conn = this.networkConnectionSummary(node, graph);
      if (conn) full.push(conn);
      detail.appendChild(this.el(doc, 'div', {
        class: 'zgp-detail-meta', title: full.join(' · ')
      }, metaBits.join(' · ')));
    }
  },

  hideNodeDetail(detail) {
    if (!detail) return;
    this.clear(detail);
    detail.setAttribute('hidden', 'hidden');
  },

  /** 打开节点：优先库内条目，其次 DOI/网页；种子节点退回当前条目 */
  openNetworkNode(node, rec, ctx) {
    const info = this.networkNodeInfo(node, rec);
    if (rec && (rec.localItemID || rec.url || rec.doi)) {
      this.openRecord(rec);
      return;
    }
    if (info.relation === 'seed' && ctx && ctx.item) {
      this.openRecord({ localItemID: ctx.item.id });
      return;
    }
    this.openRecord({ localItemID: info.localItemID, url: info.url, doi: info.doi });
  },

  /** 打开完整图谱窗口：复用「查看 → 关系图谱」那条入口，同一份数据、同一个构图函数 */
  openFullGraph(ctx) {
    try {
      const win = ctx.body && ctx.body.ownerDocument
        ? ctx.body.ownerDocument.defaultView
        : Zotero.getMainWindow();
      if (typeof ZoteroGraph === 'undefined' || !ZoteroGraph
        || typeof ZoteroGraph.openGraph !== 'function') {
        Zotero.debug('Zotero Graph ItemPane: ZoteroGraph.openGraph unavailable');
        throw new Error('图谱窗口打不开，请重启 Zotero 后再试');
      }
      ZoteroGraph.openGraph(win, { items: [ctx.item], autoBuild: true });
    }
    catch (e) {
      Zotero.debug('Zotero Graph ItemPane: openFullGraph failed: ' + e);
    }
  },

  buildMiniGraphSvg(doc, graph, levels, width, height, opts) {
    return this.buildMiniGraphView(doc, graph, levels, width, height, opts).svg;
  },

  /**
   * 交互式缩略图控制器（薄委托）：视图实现已抽到 modules/mini-graph.js。
   * 保留本方法名是为了让 paintMiniGraph / 测试夹具 / 文档的入口不变。
   */
  buildMiniGraphView(doc, graph, levels, width, height, opts) {
    if (typeof ZoteroGraphMiniGraph === 'undefined' || !ZoteroGraphMiniGraph) {
      Zotero.debug('Zotero Graph ItemPane: modules/mini-graph.js not loaded');
      throw new Error('图形视图没能加载，请重新打开条目后再试');
    }
    return ZoteroGraphMiniGraph.createView(doc, graph, levels, width, height, opts);
  },

  /**
   * 把模块算出的坐标写回节点。
   *
   * 数学（120 次迭代 + 温度退火 + 最小间距推开）在 modules/graph-layout.js，
   * 那里返回按输入顺序排列的坐标数组、不改入参；这里保留「就地写回」的旧契约，
   * 让渲染端照旧读 node.x / node.y，行为不变。
   */
  layoutMiniGraph(nodes, edges, box) {
    if (typeof ZoteroGraphLayout === 'undefined') {
      Zotero.debug('Zotero Graph ItemPane: modules/graph-layout.js not loaded');
      throw new Error('图形布局没能加载，请重新打开条目后再试');
    }
    const positions = ZoteroGraphLayout.layoutMiniGraph(nodes, edges, box);
    nodes.forEach((node, i) => {
      const p = positions[i];
      if (!p) return;
      node.x = p.x;
      node.y = p.y;
    });
  },

};
