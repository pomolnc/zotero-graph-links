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
  GRAPH_LIMIT: 14,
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

    // 条目面板通常只有 400~500px 宽。viewBox 必须按实测宽度铺，否则整张图会被
    // 等比缩小，10.5px 的字最后只剩 6px。取不到宽度时退化到 460。
    let width = 0;
    try {
      width = Math.round(body.getBoundingClientRect().width || body.clientWidth || 0);
    }
    catch (e) { width = 0; }
    if (!width || width < 300) width = 460;

    body.appendChild(this.buildNetworkSvg(doc, seedTitle, refs, cits, width));

    const legend = this.el(doc, 'div', { class: 'zgp-legend' });
    legend.appendChild(this.el(doc, 'span', null, '左：本文引用的文献（' + refs.length + '）'));
    legend.appendChild(this.el(doc, 'span', null, '右：引用本文的文献（' + cits.length + '）'));
    legend.appendChild(this.el(doc, 'span', null, '灰点＝未收录，实心＝库内或疑似'));
    body.appendChild(legend);
    body.appendChild(this.el(doc, 'div', { class: 'zgp-foot' },
      '更新于 ' + this.fmtTime(entry.updatedAt)
      + (refs.length > this.GRAPH_LIMIT || cits.length > this.GRAPH_LIMIT
        ? ' · 图内每侧最多显示 ' + this.GRAPH_LIMIT + ' 条' : '')));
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

  buildNetworkSvg(doc, seedTitle, refs, cits, panelWidth) {
    const limit = this.GRAPH_LIMIT;
    const refSide = refs.slice(0, limit);
    const citSide = cits.slice(0, limit);
    const rows = Math.max(refSide.length, citSide.length, 1);
    const rowHeight = 28;
    // viewBox 与容器同宽：1 个用户单位 = 1 个 CSS 像素，字号不会被缩放吃掉
    const width = Math.max(320, Math.round(panelWidth || 460));
    const cx = width / 2;
    // 种子放在顶部做「轮毂」，标签落在两侧列之上，避免和任何一行标签抢位置
    const seedY = 26;
    const seedLabelY = seedY + 9 + 15;
    const top = seedLabelY + 20;
    const height = Math.max(180, top + (rows - 1) * rowHeight + 26);
    // 两侧节点贴边、标签向内展开
    const leftX = 22;
    const rightX = width - 22;
    // 每侧可用的标签宽度 ≈ 半个画布减去圆点与留白，按 5.6px/字估算截断长度
    const labelChars = Math.max(12, Math.floor((width / 2 - 42) / 5.6));
    const SVGNS = 'http://www.w3.org/2000/svg';

    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'zgp-svg');
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('preserveAspectRatio', 'xMinYMin meet');
    svg.setAttribute('height', String(height));
    svg.setAttribute('width', '100%');

    const yFor = i => top + i * rowHeight;

    const addLine = (x1, y1, x2, y2, cls) => {
      const line = doc.createElementNS(SVGNS, 'line');
      line.setAttribute('x1', x1); line.setAttribute('y1', y1);
      line.setAttribute('x2', x2); line.setAttribute('y2', y2);
      line.setAttribute('class', 'zgp-link ' + cls);
      svg.appendChild(line);
    };

    const addNode = (x, y, r, cls, label, anchor, record) => {
      const g = doc.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'zgp-node ' + cls);
      const title = doc.createElementNS(SVGNS, 'title');
      title.textContent = record
        ? (record.title || '')
          + (record.year ? ' (' + record.year + ')' : '')
          + (record.type === 'reference' ? ' · 本文引用' : ' · 引用本文')
          + (record.localLevel === 'matched' ? ' · 库内' : '')
        : seedTitle;
      g.appendChild(title);
      const circle = doc.createElementNS(SVGNS, 'circle');
      circle.setAttribute('cx', x); circle.setAttribute('cy', y); circle.setAttribute('r', r);
      g.appendChild(circle);
      const text = doc.createElementNS(SVGNS, 'text');
      if (anchor === 'middle') {
        text.setAttribute('x', x);
        text.setAttribute('y', y + r + 15);
      }
      else {
        text.setAttribute('x', anchor === 'end' ? x - r - 6 : x + r + 6);
        text.setAttribute('y', y + 3.5);
      }
      text.setAttribute('text-anchor', anchor);
      text.textContent = label;
      g.appendChild(text);
      if (record) g.addEventListener('click', () => this.openRecord(record));
      svg.appendChild(g);
      return g;
    };

    const truncate = (s, n) => {
      const text = String(s || '');
      return text.length > n ? text.slice(0, n - 1) + '…' : text;
    };

    refSide.forEach((rec, i) => addLine(cx - 10, seedY + 9, leftX + 5, yFor(i), 'out'));
    citSide.forEach((rec, i) => addLine(cx + 10, seedY + 9, rightX - 5, yFor(i), 'in'));

    refSide.forEach((rec, i) => {
      addNode(leftX, yFor(i), 4.5,
        'zgp-ref' + (rec.localLevel === 'missing' ? ' zgp-miss' : ''),
        truncate(rec.title, labelChars), 'start', rec);
    });
    citSide.forEach((rec, i) => {
      addNode(rightX, yFor(i), 4.5,
        'zgp-cit' + (rec.localLevel === 'missing' ? ' zgp-miss' : ''),
        truncate(rec.title, labelChars), 'end', rec);
    });

    // 种子标签独占顶部一行，横向空间大得多，按整幅宽度截断
    addNode(cx, seedY, 9, 'zgp-seed',
      truncate(seedTitle, Math.max(16, Math.floor((width - 80) / 6.2))), 'middle', null);

    return svg;
  }
};
