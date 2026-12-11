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
  PAGE_SIZE: 40,
  // 图内最多画的节点总数（引用 + 施引合计）。单列布局下这个数直接决定图高：
  // 12 × 26px 行距 + 顶部种子区 ≈ 342px，加上图例和页脚仍落在面板可视高度内。
  GRAPH_LIMIT: 12,
  // 缩略图谱的节点预算。300px 宽的面板里超过十几个点就成毛球，
  // 完整图谱交给独立窗口（那里 maxNodes 默认 60）。
  MINI_NODES: 16,
  _tokenRefs: 0,
  _tokenNet: 0,
  _index: null,
  _indexAt: 0,
  _busy: new Set(),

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
.zgp-root { font-size: 13px; padding: 4px 2px 10px; color: var(--fill-primary, inherit); }
.zgp-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.zgp-stat { color: var(--fill-secondary, #6b6b6b); }
.zgp-stat b { color: var(--fill-primary, inherit); font-variant-numeric: tabular-nums; }
.zgp-btn { padding: 3px 10px; border-radius: 5px;
  border: 1px solid var(--material-border-quinary, #8884);
  background: transparent; color: inherit; font: inherit; cursor: pointer; }
.zgp-btn:hover { background: var(--fill-quinary, #8881); }
.zgp-btn[disabled] { opacity: 0.5; cursor: default; }
.zgp-group { border: 1px solid var(--material-border-quinary, #8884); border-radius: 7px;
  margin-bottom: 10px; overflow: hidden; }
.zgp-group-head { display: flex; align-items: center; gap: 8px; padding: 6px 9px;
  background: var(--fill-quinary, #8881); cursor: pointer; font-weight: 600; }
.zgp-group-head .zgp-caret { font-size: 10px; opacity: 0.7; width: 10px; }
.zgp-group-head .zgp-count { font-weight: 400; color: var(--fill-secondary, #6b6b6b); }
.zgp-rows { display: block; }
.zgp-rows[hidden] { display: none; }
.zgp-row { display: flex; align-items: flex-start; gap: 7px; padding: 5px 9px; cursor: pointer;
  border-top: 1px solid var(--fill-quinary, #8883); line-height: 1.45; }
.zgp-row:hover { background: var(--fill-quinary, #8881); }
.zgp-row .zgp-idx { color: var(--fill-secondary, #6b6b6b); min-width: 22px;
  text-align: right; font-variant-numeric: tabular-nums; }
.zgp-main { flex: 1; min-width: 0; }
.zgp-title { display: block; overflow-wrap: anywhere; }
.zgp-meta { display: block; color: var(--fill-secondary, #6b6b6b); font-size: 11.5px; margin-top: 1px; }
.zgp-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 3px; }
.zgp-badge { display: inline-block; padding: 0 6px; border-radius: 9px; font-size: 10.5px;
  border: 1px solid var(--material-border-quinary, #8886); white-space: nowrap; }
.zgp-badge-out { color: var(--accent-blue, #4072e5); border-color: var(--accent-blue, #4072e5); }
.zgp-badge-in { color: var(--tag-purple, #9a5fd0); border-color: var(--tag-purple, #9a5fd0); }
.zgp-badge-ok { color: var(--accent-green, #2a9a4b); border-color: var(--accent-green, #2a9a4b); }
.zgp-badge-warn { color: var(--accent-gold, #9a6b00); border-color: var(--accent-gold, #9a6b00); }
.zgp-badge-miss { color: var(--fill-secondary, #6b6b6b); }
.zgp-empty { padding: 10px 4px; color: var(--fill-secondary, #6b6b6b); line-height: 1.6; }
.zgp-error { padding: 8px 10px; border-radius: 6px; color: var(--accent-red, #c62828);
  border: 1px solid var(--accent-red, #c62828); }
.zgp-more { padding: 6px 9px; text-align: center; }
.zgp-foot { color: var(--fill-secondary, #6b6b6b); font-size: 11px; margin-top: 6px; }
.zgp-legend { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 6px;
  color: var(--fill-secondary, #6b6b6b); font-size: 11px; }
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
.zgp-mini-btn { position: absolute; top: 0; right: 0; z-index: 1; padding: 1px 7px; font-size: 11px; }
.zgp-mini-cap { color: var(--fill-secondary, #6b6b6b); font-size: 11px; margin-top: 3px; line-height: 1.6; }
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

    progress('拉取引用与施引文献…');
    const rel = await source.loadRelations(seed.paperId);

    progress('匹配本地库…');
    const index = await this.getIndex(true);
    const matchFn = paper => (index ? ZoteroGraphIdentity.match(paper, index) : { level: 'missing' });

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
    this.setSummaryText(ctx, '引用 ' + counts.references + ' · 施引 ' + counts.citations);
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
    status.appendChild(this.el(doc, 'span', null, ' 条 · 施引 '));
    status.appendChild(this.el(doc, 'b', null, String(counts.citations)));
    status.appendChild(this.el(doc, 'span', null, ' 条'));

    if (!counts.total) {
      body.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        'OpenAlex 中没有该文献的引用或施引记录。'));
      return;
    }

    body.appendChild(this.renderGroup(doc, entry, 'reference'));
    body.appendChild(this.renderGroup(doc, entry, 'citation'));
    body.appendChild(this.el(doc, 'div', { class: 'zgp-foot' },
      '数据源 OpenAlex · 更新于 ' + this.fmtTime(entry.updatedAt)
      + (entry.persisted === false
        // 写盘失败必须说清楚：重启/重读后这条就没了，不能继续显示"已保存"
        ? ' · 写入本地存储失败，重启后会丢失'
        : ' · 已保存到本地（zotero-graph-relations.json）')));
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

  renderGroup(doc, entry, type) {
    const isRef = type === 'reference';
    const records = (entry.records || []).filter(r => r.type === type);
    const group = this.el(doc, 'div', { class: 'zgp-group' });

    const head = this.el(doc, 'div', { class: 'zgp-group-head' });
    const caret = this.el(doc, 'span', { class: 'zgp-caret' }, '▾');
    head.appendChild(caret);
    head.appendChild(this.el(doc, 'span', null, isRef ? '本文引用的文献' : '引用本文的文献'));
    head.appendChild(this.el(doc, 'span', {
      class: 'zgp-badge ' + (isRef ? 'zgp-badge-out' : 'zgp-badge-in')
    }, isRef ? '→ 引用' : '← 施引'));
    head.appendChild(this.el(doc, 'span', { class: 'zgp-count' }, '（' + records.length + ' 条）'));
    group.appendChild(head);

    const rows = this.el(doc, 'div', { class: 'zgp-rows' });
    group.appendChild(rows);

    head.addEventListener('click', () => {
      rows.hidden = !rows.hidden;
      caret.textContent = rows.hidden ? '▸' : '▾';
    });

    if (!records.length) {
      rows.appendChild(this.el(doc, 'div', { class: 'zgp-empty' },
        isRef ? '没有检索到参考文献记录。' : '没有检索到施引文献记录。'));
      return group;
    }

    let shown = 0;
    const appendBatch = limit => {
      const end = Math.min(records.length, shown + limit);
      for (let i = shown; i < end; i++) {
        rows.appendChild(this.renderRow(doc, records[i], i + 1));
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

  renderRow(doc, rec, index) {
    const row = this.el(doc, 'div', { class: 'zgp-row' });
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

    // 每条记录都显式标注「引用 / 施引」类型与关联方向
    const tags = this.el(doc, 'div', { class: 'zgp-tags' });
    tags.appendChild(this.el(doc, 'span', {
      class: 'zgp-badge ' + (rec.type === 'reference' ? 'zgp-badge-out' : 'zgp-badge-in')
    }, rec.type === 'reference' ? '本文引用它' : '它引用本文'));
    if (rec.mutual) tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge' }, '互引'));

    if (rec.localLevel === 'matched') {
      tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge zgp-badge-ok' }, '库内'));
    }
    else if (rec.localLevel === 'ambiguous') {
      tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge zgp-badge-warn' }, '疑似库内'));
    }
    else {
      tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge zgp-badge-miss' }, '未收录'));
    }
    if (rec.doi) tags.appendChild(this.el(doc, 'span', { class: 'zgp-badge zgp-badge-miss' }, 'DOI'));
    main.appendChild(tags);

    row.appendChild(main);
    row.addEventListener('click', () => this.openRecord(rec));
    return row;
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
      this.clear(body);
      body.appendChild(this.el(doc, 'div', { class: 'zgp-error' },
        '绘制失败：' + (e && e.message ? e.message : e)));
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
        '该条目还没有关系数据。在「引用与施引」栏点「获取引用数据」联网拉一次，'
        + '两栏画的是同一份本地记录。'));
      // 内存里的 data 可能落后于磁盘（另一个窗口刚写过），给一个不联网的重读入口，
      // 免得用户被迫重新联网抓一遍。
      const row = this.el(doc, 'div', { class: 'zgp-toolbar' });
      const reread = this.el(doc, 'button', { class: 'zgp-btn', type: 'button' },
        '重新读取本地数据');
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
        '该条目没有引用或施引记录，无法绘制关系图谱。'));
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

    body.appendChild(this.el(doc, 'div', { class: 'zgp-foot' },
      '更新于 ' + this.fmtTime(entry.updatedAt) + ' · 与独立图谱窗口同一份数据来源'));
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
    const SVGNS = 'http://www.w3.org/2000/svg';
    const MAX_ROWS = this.GRAPH_LIMIT;
    const MIN_SIDE = 3;
    const rowHeight = 26;
    const seedR = 6.5;
    const seedY = 14;
    const padL = 12;
    const trunkX = padL;
    const dotX = 30;
    const dotR = 4;
    const labelX = dotX + dotR + 7;
    const top = seedY + seedR + 18;

    // 与容器同宽：1 个用户单位 = 1 个 CSS 像素
    const width = Math.max(240, Math.round(panelWidth || 300));
    // 标签从干线右侧铺到画布右缘，左右各留一点点余量
    const labelPx = width - labelX - 6;
    const seedX = trunkX + seedR + 7;
    const seedPx = width - seedX - 6;

    // 按显示宽度截断，不按字数：5.6px 只对拉丁文字成立，中文全角约 10.5px、箭头和
    // 省略号在中文字体里也是整字宽。按字数截会让中文标题顶出画布右缘，而 SVG 根节点
    // 会直接裁掉——连省略号都看不见。先量总宽，装得下就原样输出，装不下才留出「…」的位置。
    // widePx/narrowPx 跟着字号走：行标签 10.5px，种子 11.5px 加粗。
    const isWideChar = ch => /[\u1100-\u11ff\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u2190-\u21ff\u2026]/.test(ch);
    const fitText = (s, maxPx, widePx, narrowPx) => {
      const wide = widePx || 11;
      const narrow = narrowPx || 5.6;
      const wOf = ch => (isWideChar(ch) ? wide : narrow);
      const text = String(s || '');
      let total = 0;
      for (const ch of text) total += wOf(ch);
      if (total <= maxPx) return text;
      let used = 0;
      let i = 0;
      // 截到「再加一个省略号仍不超宽」为止
      while (i < text.length && used + wOf(text[i]) + wide <= maxPx) {
        used += wOf(text[i]);
        i++;
      }
      return text.slice(0, i) + '…';
    };

    let refCount = refs.length;
    let citCount = cits.length;
    if (refCount + citCount > MAX_ROWS) {
      const reserve = citCount > 0 ? MIN_SIDE : 0;
      refCount = Math.min(refCount, MAX_ROWS - reserve);
      citCount = Math.min(citCount, MAX_ROWS - refCount);
      // 施引侧装不满时把空位还给引用侧
      refCount = Math.min(refs.length, MAX_ROWS - citCount);
    }

    const rowsSpec = [];
    refs.slice(0, refCount).forEach(rec => rowsSpec.push({ rec, dir: 'out' }));
    cits.slice(0, citCount).forEach(rec => rowsSpec.push({ rec, dir: 'in' }));
    const rows = Math.max(rowsSpec.length, 1);
    const height = Math.max(96, Math.round(top + (rows - 1) * rowHeight + 14));

    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'zgp-svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('preserveAspectRatio', 'xMinYMin meet');
    svg.setAttribute('width', '100%');
    svg.setAttribute('data-shown', String(rowsSpec.length));
    svg.setAttribute('data-total', String(refs.length + cits.length));

    const yFor = i => top + i * rowHeight;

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
      const rec = row.rec;
      // 短横线只占干线到圆点之间那 22px，不进标签区
      addLine(trunkX, y, dotX - dotR - 2, y, row.dir);

      const g = doc.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'zgp-node '
        + (row.dir === 'out' ? 'zgp-ref' : 'zgp-cit')
        + (rec.localLevel === 'missing' ? ' zgp-miss' : ''));
      const title = doc.createElementNS(SVGNS, 'title');
      title.textContent = (rec.title || '')
        + (rec.year ? ' (' + rec.year + ')' : '')
        + (rec.type === 'reference' ? ' · 本文引用' : ' · 引用本文')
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
      text.textContent = fitText(
        (row.dir === 'out' ? '→ ' : '← ') + String(rec.title || '(untitled)'),
        labelPx);
      g.appendChild(text);

      g.addEventListener('click', () => this.openRecord(rec));
      svg.appendChild(g);
    });

    // 种子放最后画，压在干线之上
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
    seedText.textContent = fitText(seedTitle, seedPx, 11.5, 6.2);
    seedG.appendChild(seedText);
    svg.appendChild(seedG);

    return svg;
  },

  /**
   * 缩略图谱的数据与渲染。
   *
   * 关键点：走的是和独立窗口**同一条链**——
   *   ZoteroGraphOpenAlex.loadNeighborhood(seedId)
   *     → 缓存键 oa:raw:v2:<seedId>（两个入口共用，TTL 14 天）
   *     → ZoteroGraphSimilarity.buildGraph(raw, [seedId], {...})
   * 所以节点集合、关联边、库内匹配口径都是同一套；差别只有两点，而且都是显式参数：
   *   maxNodes（这里 16 / 窗口 60）、布局（这里一次松弛 / 窗口力导向 + 动画）。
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
      if (!seedId) throw new Error('本地记录里没有种子 paperId');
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

    const simEdges = graph.edges.filter(e => e.kind !== 'seed').length;
    const liEdges = graph.edges.filter(e => e.kind === 'seed').length;
    cap.textContent = '';
    cap.appendChild(this.el(doc, 'b', null, String(graph.nodes.length)));
    cap.appendChild(this.el(doc, 'span', null, ' 个节点 · '));
    cap.appendChild(this.el(doc, 'b', null, String(simEdges)));
    cap.appendChild(this.el(doc, 'span', null,
      ' 条邻居关联边 · ' + liEdges + ' 条引用/施引边'
      + (liEdges + simEdges === 0 ? '（数据源没给出可比的参考文献集合）' : '')));
    cap.appendChild(this.el(doc, 'div', null,
      '蓝线 本文引用 · 紫线 引用本文 · 灰线 邻居互引；绿点 库内 · 金点 疑似 · 灰点 未收录'));
  },

  /** 打开完整图谱窗口：复用「查看 → 关系图谱」那条入口，同一份数据、同一个构图函数 */
  openFullGraph(ctx) {
    try {
      const win = ctx.body && ctx.body.ownerDocument
        ? ctx.body.ownerDocument.defaultView
        : Zotero.getMainWindow();
      if (typeof ZoteroGraph === 'undefined' || !ZoteroGraph
        || typeof ZoteroGraph.openGraph !== 'function') {
        throw new Error('图谱窗口入口不可用');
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
    const degree = new Map(nodes.map(node => [node.id, 0]));
    for (const edge of edges) {
      if (degree.has(edge.source)) degree.set(edge.source, degree.get(edge.source) + 1);
      if (degree.has(edge.target)) degree.set(edge.target, degree.get(edge.target) + 1);
    }

    // 顶部留 22px 给角落按钮，别让节点钻到按钮下面
    this.layoutMiniGraph(nodes, edges, {
      left: 17, right: width - 17, top: 22, bottom: height - 12
    });

    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'zgp-svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('width', '100%');
    // 不写 height：按 viewBox 比例算，缩放时线宽和字号才不失真

    // 边画在节点下面。类名故意用没有 CSS 规则的 zgp-edge：颜色/透明度按边的类型
    // 和强度逐条给，用 .zgp-link 会被 CSS 里的固定 stroke 盖掉。
    for (const edge of edges) {
      const a = byId.get(edge.source);
      const b = byId.get(edge.target);
      if (!a || !b) continue;
      const seedEdge = edge.kind === 'seed';
      const target = seedEdge ? b : null;
      const stroke = seedEdge
        ? (target && target.relation === 'citation'
          ? 'var(--tag-purple, #9a5fd0)' : 'var(--accent-blue, #4072e5)')
        : 'var(--fill-tertiary, #9a9a9a)';
      const sim = edge.sim || 0;
      const line = doc.createElementNS(SVGNS, 'line');
      line.setAttribute('x1', a.x.toFixed(1)); line.setAttribute('y1', a.y.toFixed(1));
      line.setAttribute('x2', b.x.toFixed(1)); line.setAttribute('y2', b.y.toFixed(1));
      line.setAttribute('stroke', stroke);
      line.setAttribute('stroke-width', seedEdge ? '1.2' : (0.6 + sim * 1.4).toFixed(2));
      line.setAttribute('stroke-opacity', seedEdge ? '0.5' : (0.16 + sim * 0.45).toFixed(2));
      line.setAttribute('class', 'zgp-edge');
      svg.appendChild(line);
    }

    for (const node of nodes) {
      const rec = levels.get(node.id) || null;
      const isSeed = node.relation === 'seed';
      const level = rec ? rec.localLevel : (isSeed ? 'matched' : 'missing');
      const r = (isSeed ? 8 : 3.2 + Math.min(2, (degree.get(node.id) || 0) * 0.4));
      const g = doc.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'zgp-node');
      const tip = doc.createElementNS(SVGNS, 'title');
      tip.textContent = (node.title || '(untitled)')
        + (node.year ? ' (' + node.year + ')' : '')
        + (isSeed ? ' · 种子文献' : (node.relation === 'citation' ? ' · 引用本文' : ' · 本文引用'));
      g.appendChild(tip);
      const circle = doc.createElementNS(SVGNS, 'circle');
      circle.setAttribute('cx', node.x.toFixed(1));
      circle.setAttribute('cy', node.y.toFixed(1));
      circle.setAttribute('r', r.toFixed(1));
      circle.setAttribute('fill', level === 'matched'
        ? 'var(--accent-green, #2a9a4b)'
        : (level === 'ambiguous' ? 'var(--accent-gold, #9a6b00)' : 'var(--fill-tertiary, #9a9a9a)'));
      circle.setAttribute('fill-opacity', isSeed ? '1' : '0.95');
      // 种子加一圈底色描边：它是整个邻域的枢纽，又被自己的边包住，不描边认不出来
      if (isSeed) {
        circle.setAttribute('stroke', 'var(--color-background, #fff)');
        circle.setAttribute('stroke-width', '2');
      }
      g.appendChild(circle);
      g.addEventListener('click', () => onOpen(node, rec));
      svg.appendChild(g);
    }

    return svg;
  },

  /**
   * 一次算完的松弛布局（Fruchterman-Reingold 的简版），不跑 rAF。
   *
   * 面板每次切条目都会重建栏目，跑动画循环既费电又会让用户看到没收敛的半成品；
   * 这里固定 120 次迭代 + 温度退火，结果只跟节点顺序有关，是确定性的。
   * 最后加几轮「最小间距推开」，保证圆点不叠在一起（标签不参与，面板里本来也不显示）。
   */
  layoutMiniGraph(nodes, edges, box) {
    const n = nodes.length;
    if (!n) return;
    const byId = new Map(nodes.map(node => [node.id, node]));
    const cx = (box.left + box.right) / 2;
    const cy = (box.top + box.bottom) / 2;
    const w = Math.max(1, box.right - box.left);
    const h = Math.max(1, box.bottom - box.top);
    const k = Math.sqrt((w * h) / n) * 1.05;
    const clamp = node => {
      node.x = Math.min(box.right, Math.max(box.left, node.x));
      node.y = Math.min(box.bottom, Math.max(box.top, node.y));
    };

    // 初值：种子居中，其余按黄金角撒在同心圆上（确定性，不用随机数）
    nodes.forEach((node, i) => {
      if (node.relation === 'seed') { node.x = cx; node.y = cy; return; }
      const angle = i * 2.399963;
      const radius = Math.min(w, h) * (0.26 + (i % 4) * 0.07);
      node.x = cx + Math.cos(angle) * radius;
      node.y = cy + Math.sin(angle) * radius;
    });

    let temp = Math.min(w, h) / 5;
    for (let iter = 0; iter < 120; iter++) {
      for (const node of nodes) { node.dx = 0; node.dy = 0; }

      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 0.01) { dx = (i - j) * 0.3 + 0.1; dy = 0.3; dist = 0.4; }
          const force = (k * k) / dist / 2;
          const ux = dx / dist;
          const uy = dy / dist;
          a.dx += ux * force; a.dy += uy * force;
          b.dx -= ux * force; b.dy -= uy * force;
        }
      }

      for (const edge of edges) {
        const a = byId.get(edge.source);
        const b = byId.get(edge.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(0.4, Math.sqrt(dx * dx + dy * dy));
        // 种子边更硬：邻域骨架要拉住，否则节点会被斥力甩到角落
        const force = ((dist * dist) / k) * (edge.kind === 'seed' ? 1.5 : 1);
        const ux = dx / dist;
        const uy = dy / dist;
        a.dx += ux * force; a.dy += uy * force;
        b.dx -= ux * force; b.dy -= uy * force;
      }

      for (const node of nodes) {
        node.dx += (cx - node.x) * 0.06;
        node.dy += (cy - node.y) * 0.06;
        const len = Math.sqrt(node.dx * node.dx + node.dy * node.dy);
        if (len < 0.001) continue;
        const step = Math.min(len, temp);
        node.x += (node.dx / len) * step;
        node.y += (node.dy / len) * step;
        clamp(node);
      }
      temp *= 0.965;
    }

    for (let pass = 0; pass < 6; pass++) {
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = nodes[i];
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          const minDist = 15;
          if (dist >= minDist) continue;
          if (dist < 0.01) { dx = 0.5; dy = 0.5; dist = 0.7; }
          const push = (minDist - dist) / 2;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push; a.y -= uy * push;
          b.x += ux * push; b.y += uy * push;
        }
      }
      for (const node of nodes) clamp(node);
    }
  }
};
