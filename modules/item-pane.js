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
  PAGE_SIZE: 40,
  // 图内最多画的节点总数（引用 + 施引合计）。单列布局下这个数直接决定图高：
  // 12 × 26px 行距 + 顶部种子区 ≈ 342px，加上图例和页脚仍落在面板可视高度内。
  GRAPH_LIMIT: 12,
  // 缩略图谱的节点预算。300px 宽的面板里超过十几个点就成毛球，
  // 完整图谱交给独立窗口（那里 maxNodes 默认 300）。
  MINI_NODES: 16,
  _tokenRefs: 0,
  _tokenNet: 0,
  _index: null,
  _indexAt: 0,
  _busy: new Set(),
  _creating: new Set(),

  /* ---------------- 基础设施 ---------------- */

  ensureStyle(doc) {
    if (!doc || doc.getElementById(this.CSS_ID)) return;
    const style = doc.createElementNS(this.XHTML, 'style');
    style.id = this.CSS_ID;
    style.setAttribute('type', 'text/css');
    // 只用 Zotero 10 真实存在的设计令牌。曾用 --material-foreground / --muted-foreground /
    // --accent-purple / --status-success，这些变量在 Zotero 里都不存在，暗色主题下
    // SVG 文字会落到回退的近黑色 #1a1a1a，几乎看不见。
    style.textContent = `
/* 条目面板的设计语言与图谱窗口同源：6px/8px 两级圆角、药丸形徽章、
   次要色只给元信息、当前可点的元素才有 hover，焦点环只在键盘操作时出现 */
.zgp-root { font-size: 13px; line-height: 1.5; padding: 2px 2px 10px; color: var(--fill-primary, inherit); }
.zgp-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.zgp-stat { color: var(--fill-secondary, #6f695d); }
.zgp-stat b { color: var(--fill-primary, inherit); font-variant-numeric: tabular-nums; }
.zgp-btn { padding: 3px 10px; border-radius: 6px;
  border: 1px solid var(--material-border-quinary, #8884);
  background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease; }
.zgp-btn:hover { background: var(--fill-quinary, #8881); }
.zgp-btn:active { background: var(--fill-quinary, #8882); }
.zgp-btn:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 1px; }
.zgp-btn[disabled] { opacity: 0.5; cursor: default; }
/* 排障入口用文字链接样式，不占空态主按钮位 */
.zgp-linkbtn { padding: 0; border: 0; background: transparent; color: var(--fill-secondary, #6f695d);
  font: inherit; font-size: 12px; cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
  transition: color 120ms ease; }
.zgp-linkbtn:hover { color: var(--fill-primary, inherit); }
.zgp-linkbtn:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 2px; }
.zgp-linkbtn[disabled] { opacity: 0.5; cursor: default; }
.zgp-group { border: 1px solid var(--material-border-quinary, #8884); border-radius: 8px;
  margin-bottom: 10px; overflow: hidden; }
.zgp-group-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px;
  background: var(--fill-quinary, #8881); cursor: pointer; font-weight: 600; }
.zgp-group-head:hover { background: var(--fill-quinary, #8882); }
.zgp-group-head:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: -2px; }
.zgp-group-head .zgp-caret { font-size: 12px; opacity: 0.65; width: 11px; }
.zgp-group-head .zgp-count { font-weight: 400; color: var(--fill-secondary, #6f695d); font-variant-numeric: tabular-nums; }
.zgp-rows { display: block; }
.zgp-rows[hidden] { display: none; }
.zgp-row { display: flex; align-items: flex-start; gap: 6px; padding: 6px 10px; cursor: pointer;
  border-top: 1px solid var(--fill-quinary, #8883); line-height: 1.45; }
.zgp-row:hover { background: var(--fill-quinary, #8881); }
.zgp-row:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: -2px; }
/* 方向只在这里和组头出现一次：行内不再重复「本文引用它 / 它引用本文」徽标 */
.zgp-row .zgp-dir { flex: none; width: 10px; text-align: center; font-size: 12px; line-height: 1.45; }
.zgp-row .zgp-dir.out { color: var(--accent-blue, #4072e5); }
.zgp-row .zgp-dir.in { color: var(--tag-purple, #9a5fd0); }
.zgp-row .zgp-idx { color: var(--fill-secondary, #6f695d); min-width: 16px;
  text-align: right; font-variant-numeric: tabular-nums; font-size: 12px; }
/* 行尾「↗ 打开」：整行可点，但先让人看出这里能点 */
.zgp-row .zgp-open { flex: none; align-self: center; color: var(--fill-secondary, #6f695d);
  font-size: 12px; white-space: nowrap; opacity: 0.55; }
.zgp-row:hover .zgp-open, .zgp-row:focus-visible .zgp-open { opacity: 1; color: var(--fill-primary, inherit); }
.zgp-main { flex: 1; min-width: 0; }
.zgp-title { display: block; overflow-wrap: anywhere; }
.zgp-meta { display: block; color: var(--fill-secondary, #6f695d); font-size: 12px; margin-top: 1px; }
.zgp-tags { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; margin-top: 4px; }
.zgp-badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 12px; line-height: 1.5;
  border: 1px solid var(--material-border-quinary, #8886); white-space: nowrap; }
/* 行内「创建条目」：和徽标同高，避免把行撑高；失败/创建中复用同一位置 */
.zgp-btn.zgp-create { padding: 1px 8px; border-radius: 999px; font-size: 12px; line-height: 1.5; }
.zgp-badge-out { color: var(--accent-blue, #4072e5); border-color: var(--accent-blue, #4072e5); }
.zgp-badge-in { color: var(--tag-purple, #9a5fd0); border-color: var(--tag-purple, #9a5fd0); }
.zgp-badge-ok { color: var(--accent-green, #2a9a4b); border-color: var(--accent-green, #2a9a4b); }
.zgp-badge-warn { color: var(--accent-gold, #9a6b00); border-color: var(--accent-gold, #9a6b00); }
.zgp-badge-miss { color: var(--fill-secondary, #6f695d); }
.zgp-empty { padding: 10px 4px; color: var(--fill-secondary, #6f695d); line-height: 1.6; font-size: 12.5px; }
.zgp-error { padding: 8px 10px; border-radius: 6px; color: var(--accent-red, #c62828);
  border: 1px solid var(--accent-red, #c62828); font-size: 12.5px; }
.zgp-more { padding: 6px 10px; text-align: center; }
.zgp-foot { color: var(--fill-secondary, #6f695d); font-size: 12px; margin-top: 6px; line-height: 1.55; }
.zgp-foot-status { display: block; }
.zgp-foot-trunc { display: block; margin-top: 3px; }
.zgp-foot-sync { display: block; margin-top: 3px; }
.zgp-foot-trunc .zgp-linkbtn { margin-left: 4px; }
.zgp-legend { display: flex; gap: 6px 12px; flex-wrap: wrap; margin-top: 8px; padding-top: 8px;
  border-top: 1px solid var(--fill-quinary, #8883);
  color: var(--fill-secondary, #6f695d); font-size: 12px; }
.zgp-svg { display: block; width: 100%; }
.zgp-svg text { fill: currentColor; }
.zgp-svg .zgp-link { stroke: var(--fill-secondary, #999); stroke-width: 1; opacity: 0.5; }
.zgp-svg .zgp-link.out { stroke: var(--accent-blue, #4072e5); }
.zgp-svg .zgp-link.in { stroke: var(--tag-purple, #9a5fd0); }
.zgp-svg .zgp-node { cursor: pointer; }
.zgp-svg .zgp-node circle { stroke-width: 1.5; }
.zgp-svg .zgp-node text { font-size: 10.5px; }
.zgp-svg .zgp-seed circle { fill: var(--accent-blue, #4072e5); stroke: var(--accent-blue, #4072e5); }
/* 种子标签会压在连线上，用背景色描边做一圈光晕保证可读 */
.zgp-svg .zgp-seed text { font-size: 11.5px; font-weight: 600;
  paint-order: stroke; stroke: var(--color-background, #fff); stroke-width: 3px;
  stroke-linejoin: round; }
.zgp-svg .zgp-ref circle { fill: var(--accent-blue, #4072e5); opacity: 0.75; }
.zgp-svg .zgp-cit circle { fill: var(--tag-purple, #9a5fd0); opacity: 0.75; }
.zgp-svg .zgp-miss circle { fill: var(--fill-tertiary, #9a9a9a); opacity: 0.9; }
/* 缩略图容器：角落按钮压在图上，所以要 position:relative */
.zgp-mini { position: relative; }
.zgp-mini-btn { position: absolute; top: 0; right: 0; z-index: 1; padding: 1px 7px; font-size: 12px; border-radius: 4px; }
.zgp-mini-cap { color: var(--fill-secondary, #6f695d); font-size: 12px; margin-top: 3px; line-height: 1.6; }
.zgp-mini-cap b { color: var(--fill-primary, inherit); font-variant-numeric: tabular-nums; }
`;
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
    const status = this.el(doc, 'span', { class: 'zgp-stat' }, '读取本地记录…');
    const refreshBtn = this.el(doc, 'button', { class: 'zgp-btn', type: 'button' },
      '获取引用数据');
    toolbar.appendChild(status);
    toolbar.appendChild(refreshBtn);
    root.appendChild(toolbar);

    const body = this.el(doc, 'div');
    root.appendChild(body);
    body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' }, '正在读取本地记录…'));

    const ctx = {
      container, root, status, refreshBtn, body, item, token,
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
    const { body, status, refreshBtn, item, token } = ctx;
    const doc = body.ownerDocument;
    if (token !== this._tokenRefs) return;

    if (!this.isRegular(item)) {
      this.clear(body);
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' }, '请选择一条文献条目。'));
      status.textContent = '未选择文献';
      refreshBtn.disabled = true;
      this.setSummaryText(ctx, '');
      return;
    }

    await ZoteroGraphRelations.init();
    if (token !== this._tokenRefs) return;

    const entry = ZoteroGraphRelations.get(item);
    refreshBtn.disabled = false;
    refreshBtn.textContent = entry ? '重新获取' : '获取引用数据';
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

  applySummary(ctx, entry) {
    if (!entry) {
      this.setSummaryText(ctx, '未获取');
      return;
    }
    const counts = ZoteroGraphRelations.stats(entry);
    this.setSummaryText(ctx, '引用 ' + counts.references + ' · 被引 ' + counts.citations);
  },

  paintReferences(ctx, entry) {
    const { body, status } = ctx;
    const doc = body.ownerDocument;
    this.clear(body);
    this.applySummary(ctx, entry);

    if (!entry) {
      status.textContent = '';
      status.appendChild(this.el(doc, 'span', null, '尚未获取'));
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        '该条目还没有保存引用数据。点击「获取引用数据」从 OpenAlex 拉取，'
        + '结果会按条目持久化到本地，之后切换条目无需重新联网。'));
      return;
    }

    const counts = ZoteroGraphRelations.stats(entry);
    status.textContent = '';
    status.appendChild(this.el(doc, 'span', null, '引用 '));
    status.appendChild(this.el(doc, 'b', null, String(counts.references)));
    status.appendChild(this.el(doc, 'span', null, ' 条 · 被引 '));
    status.appendChild(this.el(doc, 'b', null, String(counts.citations)));
    status.appendChild(this.el(doc, 'span', null, ' 条'));

    if (!counts.total) {
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        'OpenAlex 中没有该文献的引用或被引记录。'));
      return;
    }

    body.appendChild(this.renderGroup(doc, entry, 'reference', ctx));
    body.appendChild(this.renderGroup(doc, entry, 'citation', ctx));
    const totals = entry.totals || counts;
    const truncated = entry.truncated && Number(entry.truncated.total) > 0
      ? entry.truncated
      : null;
    const limits = truncated && truncated.limits && typeof truncated.limits === 'object'
      ? truncated.limits
      : null;
    const limitNote = limits
      // 批量挖掘脚本引用/施引两侧上限可分别设置（默认 200/20），分别报出
      ? '，上限 引用 ' + (limits.references != null ? limits.references : '—')
        + ' 条 · 被引 ' + (limits.citations != null ? limits.citations : '—') + ' 条'
      : '，每侧上限 ' + (truncated && truncated.limit || '—') + ' 条';
    // 页脚分两行：第一行只写状态（数据源/更新时间/是否已落盘），
    // 截断单独一行并带「调大上限」链接直达设置页对应项，不再把一串数字挤成日志。
    const foot = this.el(doc, 'div', { class: 'zgp-foot' });
    foot.appendChild(this.el(doc, 'div', { class: 'zgp-foot-status' },
      '数据源 OpenAlex · 更新于 ' + this.fmtTime(entry.updatedAt)
      + (entry.persisted === false
        // 写盘失败必须说清楚：重启/重读后这条就没了，不能继续显示"已保存"
        ? ' · 写入本地存储失败，重启后会丢失'
        : ' · 已保存到本地')));
    if (truncated) {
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
    }
    const syncNote = this.syncFootnote(ctx && ctx.item);
    if (syncNote) foot.appendChild(this.el(doc, 'div', { class: 'zgp-foot-sync' }, syncNote));
    body.appendChild(foot);
  },

  /**
   * 云端同步的只读页脚提示（未启用/模块缺失/群组库时返回空串，不占一行）。
   * 只查同步状态快照，不触发任何同步动作；开关与进度在 Zotero 设置页。
   */
  syncFootnote(item) {
    try {
      if (typeof ZoteroGraphSync === 'undefined' || !ZoteroGraphSync
        || typeof ZoteroGraphSync.getEntryStatus !== 'function') return '';
      if (typeof ZoteroGraphRelations === 'undefined' || !ZoteroGraphRelations
        || typeof ZoteroGraphRelations.itemKey !== 'function') return '';
      const localKey = ZoteroGraphRelations.itemKey(item);
      if (!localKey) return '';
      const st = ZoteroGraphSync.getEntryStatus(localKey);
      if (!st || !st.enabled) return '';
      if (st.state === 'synced') return '云端同步：此条已上传';
      if (st.state === 'pending') return '云端同步：此条待上传（改动会自动写入同步笔记）';
      if (st.state === 'none') return '';
      return '';
    }
    catch (e) {
      return '';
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
    const { refreshBtn, status, body, item } = ctx;
    if (this._busy.has(body)) return;
    this._busy.add(body);
    const original = refreshBtn.textContent;
    refreshBtn.disabled = true;
    try {
      refreshBtn.textContent = '获取中…';
      const entry = await this.fetchRelations(item, msg => {
        if (ctx.token === this._tokenRefs) status.textContent = msg;
      });
      refreshBtn.textContent = original;
      if (ctx.token !== this._tokenRefs) return;
      refreshBtn.textContent = '重新获取';
      this.paintReferences(ctx, entry);
      if (entry && entry.persisted === false) {
        status.textContent = '已获取，但写入本地存储失败：'
          + (ZoteroGraphRelations.lastError || '未知原因');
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
    const records = (entry.records || []).filter(r => r.type === type);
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

    let shown = 0;
    const appendBatch = limit => {
      const end = Math.min(records.length, shown + limit);
      for (let i = shown; i < end; i++) {
        rows.appendChild(this.renderRow(doc, records[i], i + 1, { ctx }));
      }
      shown = end;
    };
    appendBatch(this.PAGE_SIZE);

    if (records.length > shown) {
      const more = this.el(doc, 'div', { class: 'zgp-more' });
      const btn = this.el(doc, 'button', { class: 'zgp-btn', type: 'button' },
        '显示其余 ' + (records.length - shown) + ' 条');
      btn.addEventListener('click', () => {
        more.remove();
        appendBatch(records.length - shown);
      });
      more.appendChild(btn);
      rows.appendChild(more);
    }

    return group;
  },

  renderRow(doc, rec, index, opts) {
    const isRef = rec.type === 'reference';
    const ctx = opts && opts.ctx;
    const row = this.el(doc, 'div', {
      class: 'zgp-row', tabindex: '0', role: 'button'
    });
    if (rec.paperId) row.setAttribute('data-paper-id', String(rec.paperId));
    row.setAttribute('data-index', String(index));
    row._zgpRec = rec;
    // 方向：组头已经写明两组各是什么，行首只补一个 → / ←，不再每条重复整句徽标
    row.appendChild(this.el(doc, 'span', {
      class: 'zgp-dir ' + (isRef ? 'out' : 'in'),
      title: isRef ? '本文引用了这篇文献' : '这篇文献引用了本文'
    }, isRef ? '→' : '←'));
    row.appendChild(this.el(doc, 'span', { class: 'zgp-idx' }, String(index)));

    const main = this.el(doc, 'div', { class: 'zgp-main' });
    main.appendChild(this.el(doc, 'span', { class: 'zgp-title' }, rec.title || '(无标题)'));

    const bits = [];
    if (rec.authors && rec.authors.length) bits.push(this.fmtAuthors(rec));
    if (rec.year) bits.push(String(rec.year));
    if (rec.venue) bits.push(String(rec.venue).slice(0, 60));
    if (rec.citationCount) bits.push('被引 ' + rec.citationCount);
    if (bits.length) {
      main.appendChild(this.el(doc, 'span', { class: 'zgp-meta' }, bits.join(' · ')));
    }

    // 只有真正起区分作用的才做徽标：互引、库内状态。方向在行首，DOI 不再逐行贴
    const tags = this.el(doc, 'div', { class: 'zgp-tags' });
    if (rec.mutual) tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge' }, '互引'));

    const { stateBadge, createBtn } = this.buildRowStatus(doc, rec, tags, row, ctx, index);
    row._zgpBadge = stateBadge;
    row._zgpCreateBtn = createBtn;
    if (Number(rec.localConflicts) > 1) {
      tags.appendChild(this.el(doc, 'span', {
        class: 'zgp-badge zgp-badge-warn',
        title: '库里可能有 ' + rec.localConflicts
          + ' 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇'
      }, '重复候选 ×' + rec.localConflicts));
    }
    if (tags.children.length) main.appendChild(tags);

    row.appendChild(main);
    // 整行可点，但行尾给出可见的「↗ 打开」，让人知道这里能点
    row.appendChild(this.el(doc, 'span', { class: 'zgp-open' }, '↗ 打开'));
    this.bindRowActivation(row, rec);
    return row;
  },

  /** 行内状态徽标与「创建条目」按钮：只有未收录行才给出创建入口 */
  buildRowStatus(doc, rec, tags, row, ctx, index) {
    if (rec.localLevel === 'matched') {
      const stateBadge = this.el(doc, 'span', { class: 'zgp-badge zgp-badge-ok' }, '库内');
      tags.appendChild(stateBadge);
      return { stateBadge, createBtn: null };
    }
    if (rec.localLevel === 'ambiguous') {
      const stateBadge = this.el(doc, 'span', { class: 'zgp-badge zgp-badge-warn' }, '疑似库内');
      tags.appendChild(stateBadge);
      return { stateBadge, createBtn: null };
    }
    const stateBadge = this.el(doc, 'span', { class: 'zgp-badge zgp-badge-miss' }, '未收录');
    const createBtn = this.buildCreateButton(doc, rec, row, ctx, index);
    tags.appendChild(stateBadge);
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

  /** 整行激活：点击或回车/空格打开库内条目或文献网页 */
  bindRowActivation(row, rec) {
    row.addEventListener('click', () => this.openRecord(rec));
    row.addEventListener('keydown', evt => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        this.openRecord(rec);
      }
    });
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

    // 缩略图谱：和独立窗口共用缓存与构图函数，只是节点预算更小、布局一次算完不跑动画。
    // 角落按钮把「看全貌」这件事交还给独立窗口（那里有缩放、筛选、60 个节点的空间）。
    const canvas = this.el(doc, 'div', { class: 'zgp-mini' });
    const openBtn = this.el(doc, 'button', { class: 'zgp-btn zgp-mini-btn', type: 'button' },
      '全图 ↗');
    openBtn.title = '在独立窗口打开完整图谱（可缩放、可筛选）';
    openBtn.addEventListener('click', () => this.openFullGraph(ctx));
    canvas.appendChild(openBtn);
    body.appendChild(canvas);

    const cap = this.el(doc, 'div', { class: 'zgp-mini-cap' }, '正在计算邻居之间的关联…');
    body.appendChild(cap);

    this.paintMiniGraph(ctx, entry, seedTitle, canvas, cap, width).catch(e => {
      Zotero.debug('Zotero Graph ItemPane: paintMiniGraph failed: ' + e);
    });

    const netFoot = this.el(doc, 'div', { class: 'zgp-foot' },
      '更新于 ' + this.fmtTime(entry.updatedAt) + ' · 与独立图谱窗口同一份数据来源');
    const netSync = this.syncFootnote(item);
    if (netSync) netFoot.appendChild(this.el(doc, 'div', { class: 'zgp-foot-sync' }, netSync));
    body.appendChild(netFoot);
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
  async paintMiniGraph(ctx, entry, seedTitle, canvas, cap, width) {
    const doc = canvas.ownerDocument;
    const height = 250;
    const levels = new Map();
    for (const rec of entry.records || []) {
      if (rec && rec.paperId) levels.set(rec.paperId, rec);
    }

    let graph = null;
    try {
      const seedId = entry.seed && entry.seed.paperId;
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

    // 拿不到邻域（离线、缓存过期且网络失败）时退回邻域清单：星形也比空白强，
    // 但必须说清楚这不是图谱，别让人以为邻居之间真的没有关联。
    if (!graph || !graph.nodes || graph.nodes.length < 2) {
      canvas.appendChild(this.buildNetworkSvg(doc, seedTitle,
        (entry.records || []).filter(r => r.type === 'reference'),
        (entry.records || []).filter(r => r.type === 'citation'),
        width));
      cap.textContent = '邻居之间的关联边没算出来（离线或数据源缺参考文献集合），'
        + '下面先按清单显示；点右上角「全图」可在窗口里重试。';
      return;
    }

    const onOpen = (node, rec) => {
      if (rec) { this.openRecord(rec); return; }
      if (node.relation === 'seed') { this.openRecord({ localItemID: ctx.item.id }); return; }
      this.openRecord({
        url: node.url,
        doi: node.externalIds && node.externalIds.DOI
      });
    };
    canvas.appendChild(this.buildMiniGraphSvg(doc, graph, levels, width, height, onOpen));

    const stats = ZoteroGraphLayout.miniGraphStats(graph);
    const simEdges = stats.simEdges;
    const liEdges = stats.liEdges;
    cap.textContent = '';
    cap.appendChild(this.el(doc, 'b', null, String(stats.nodes)));
    cap.appendChild(this.el(doc, 'span', null, ' 个节点 · '));
    cap.appendChild(this.el(doc, 'b', null, String(simEdges)));
    cap.appendChild(this.el(doc, 'span', null,
      ' 条邻居关联边 · ' + liEdges + ' 条引用/被引边'
      + (liEdges + simEdges === 0 ? '（数据源没给出可比的参考文献集合）' : '')));
    cap.appendChild(this.el(doc, 'div', null,
      '线：蓝 引用 · 紫 被引 · 灰 邻居互引　点：绿 库内 / 金 疑似库内 / 灰 未收录'));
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

  buildMiniGraphSvg(doc, graph, levels, width, height, onOpen) {
    const SVGNS = 'http://www.w3.org/2000/svg';
    const nodes = graph.nodes || [];
    const edges = graph.edges || [];
    const byId = new Map(nodes.map(node => [node.id, node]));
    const degree = this.miniDegrees(nodes, edges);

    // 内框由模块给出：顶部 22px 是给角落「全图」按钮让的位，别让节点钻到按钮下面
    this.layoutMiniGraph(nodes, edges, ZoteroGraphLayout.miniBox(width, height));

    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'zgp-svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('width', '100%');
    // 不写 height：按 viewBox 比例算，缩放时线宽和字号才不失真

    this.appendMiniEdges(doc, svg, edges, byId);
    this.appendMiniNodes(doc, svg, nodes, levels, degree, onOpen);
    return svg;
  },

  /** 缩略图各节点度数（给 miniNodeStyle 定大小用） */
  miniDegrees(nodes, edges) {
    const degree = new Map(nodes.map(node => [node.id, 0]));
    for (const edge of edges) {
      if (degree.has(edge.source)) degree.set(edge.source, degree.get(edge.source) + 1);
      if (degree.has(edge.target)) degree.set(edge.target, degree.get(edge.target) + 1);
    }
    return degree;
  },

  /** 缩略图的边：画在节点下面，颜色/透明度按边类型与强度逐条给 */
  appendMiniEdges(doc, svg, edges, byId) {
    const SVGNS = 'http://www.w3.org/2000/svg';
    // 类名故意用没有 CSS 规则的 zgp-edge：颜色/透明度按边的类型和强度逐条给，
    // 用 .zgp-link 会被 CSS 里的固定 stroke 盖掉。
    for (const edge of edges) {
      const a = byId.get(edge.source);
      const b = byId.get(edge.target);
      if (!a || !b) continue;
      const style = ZoteroGraphLayout.miniEdgeStyle(edge, edge.kind === 'seed' ? b : null);
      const line = doc.createElementNS(SVGNS, 'line');
      line.setAttribute('x1', a.x.toFixed(1)); line.setAttribute('y1', a.y.toFixed(1));
      line.setAttribute('x2', b.x.toFixed(1)); line.setAttribute('y2', b.y.toFixed(1));
      line.setAttribute('stroke', style.stroke);
      line.setAttribute('stroke-width', style.width);
      line.setAttribute('stroke-opacity', style.opacity);
      line.setAttribute('class', 'zgp-edge');
      svg.appendChild(line);
    }
  },

  /** 缩略图的节点：圆点 + 悬停提示，点击按记录跳转/打开网页 */
  appendMiniNodes(doc, svg, nodes, levels, degree, onOpen) {
    const SVGNS = 'http://www.w3.org/2000/svg';
    for (const node of nodes) {
      const rec = levels.get(node.id) || null;
      const isSeed = node.relation === 'seed';
      const level = rec ? rec.localLevel : (isSeed ? 'matched' : 'missing');
      const style = ZoteroGraphLayout.miniNodeStyle(node, {
        isSeed, degree: degree.get(node.id) || 0, level
      });
      const g = doc.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'zgp-node');
      const tip = doc.createElementNS(SVGNS, 'title');
      tip.textContent = (node.title || '(untitled)')
        + (node.year ? ' (' + node.year + ')' : '')
        + (isSeed ? ' · 种子文献' : (node.relation === 'citation' ? ' · 被引' : ' · 引用'));
      g.appendChild(tip);
      const circle = doc.createElementNS(SVGNS, 'circle');
      circle.setAttribute('cx', node.x.toFixed(1));
      circle.setAttribute('cy', node.y.toFixed(1));
      circle.setAttribute('r', style.r.toFixed(1));
      circle.setAttribute('fill', style.fill);
      circle.setAttribute('fill-opacity', style.fillOpacity);
      // 种子加一圈底色描边：它是整个邻域的枢纽，又被自己的边包住，不描边认不出来
      if (style.stroke) {
        circle.setAttribute('stroke', style.stroke);
        circle.setAttribute('stroke-width', style.strokeWidth);
      }
      g.appendChild(circle);
      g.addEventListener('click', () => onOpen(node, rec));
      svg.appendChild(g);
    }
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
