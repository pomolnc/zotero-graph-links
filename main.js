var ZoteroGraph = {
  id: null,
  version: null,
  rootURI: null,
  chromeRegistered: false,
  addedElementIDs: [],
  _paneKeys: [],
  _panesRegistered: false,
  _menuHandlers: new Map(),
  // paneID -> [{ body, refresh }]，refresh 只能从 onInit 拿到（见 trackSectionRefresh）
  _paneRefresh: new Map(),

  init({ id, version, rootURI, chromeRegistered }) {
    if (this.rootURI) return;
    this.id = id;
    this.version = version;
    this.rootURI = rootURI;
    this.chromeRegistered = !!chromeRegistered;
    this.preloadRelations();
    this.initSync();
    this.initAutoFetch();
  },

  /**
   * 新建条目自动抓取：挂上 Notifier 观察者即可，开关在事件发生时实时读偏好
   * （默认关闭，在设置页「自动获取」里打开）。模块缺失或其他异常只写日志。
   */
  initAutoFetch() {
    try {
      if (typeof ZoteroGraphAutoFetch === 'undefined' || !ZoteroGraphAutoFetch) return;
      if (typeof ZoteroGraphAutoFetch.init === 'function') ZoteroGraphAutoFetch.init();
      this.log('auto-fetch observer ready, enabled=' + !!ZoteroGraphAutoFetch.isEnabled());
    }
    catch (e) {
      this.log('auto-fetch init skipped: ' + e);
    }
  },

  shutdownAutoFetch() {
    try {
      if (typeof ZoteroGraphAutoFetch !== 'undefined' && ZoteroGraphAutoFetch
        && typeof ZoteroGraphAutoFetch.shutdown === 'function') {
        ZoteroGraphAutoFetch.shutdown();
      }
    }
    catch (e) {
      this.log('auto-fetch shutdown skipped: ' + e);
    }
  },

  /**
   * 云端同步启动：偏好 syncEnabled 为 false 时只加载状态（不建分类、不写笔记）；
   * 为 true 时注册 Notifier 并在后台跑一轮增量/全量同步。失败只写日志与同步状态，
   * 不影响插件其它功能（同步模块缺失也不该拖垮主窗）。
   */
  initSync() {
    try {
      if (typeof ZoteroGraphSync === 'undefined' || !ZoteroGraphSync) return;
      ZoteroGraphSync.init({ autoStart: true })
        .then(status => {
          this.log('sync init done, enabled=' + !!(status && status.enabled)
            + ', state=' + (status && status.state));
        })
        .catch(e => this.log('sync init failed: ' + e));
    }
    catch (e) {
      this.log('sync init skipped: ' + e);
    }
  },

  shutdownSync() {
    try {
      if (typeof ZoteroGraphSync !== 'undefined' && ZoteroGraphSync
        && typeof ZoteroGraphSync.shutdown === 'function') {
        ZoteroGraphSync.shutdown();
      }
    }
    catch (e) {
      this.log('sync shutdown skipped: ' + e);
    }
  },

  /**
   * 启动时预读一次引用/施引数据。
   *
   * 两个作用：栏目首次挂载不用再等读盘；持久化出问题时，审计日志
   * （<profile>/zotero-graph-relations.log）第一行就是 `init items=N`，
   * 不必等用户点开栏目才发现"磁盘上其实有数据"。
   */
  preloadRelations() {
    try {
      if (typeof ZoteroGraphRelations === 'undefined' || !ZoteroGraphRelations) return;
      ZoteroGraphRelations.init()
        .then(data => {
          const n = Object.keys((data && data.items) || {}).length;
          this.log('relations preloaded, items=' + n);
        })
        .catch(e => this.log('relations preload failed: ' + e));
    }
    catch (e) {
      this.log('relations preload skipped: ' + e);
    }
  },

  log(msg) {
    Zotero.debug("Zotero Graph Links: " + msg);
  },

  getPref(name, fallback) {
    try {
      return Zotero.Prefs.get("extensions.zotero-graph." + name, true);
    }
    catch (e) {
      return fallback;
    }
  },

  addToWindow(window) {
    if (!winHasPane(window) || !window.document) return;
    let doc = window.document;
    if (doc.getElementById('zotero-graph-menuitem')) return;

    try {
      if (window.MozXULElement && typeof window.MozXULElement.insertFTLIfNeeded === 'function') {
        window.MozXULElement.insertFTLIfNeeded('zotero-graph.ftl');
        const ftlNode = doc.querySelector('link[rel="localization"][href="zotero-graph.ftl"]');
        if (ftlNode) ftlNode.id = 'zotero-graph-ftl';
      }
      else {
        this.log('insertFTLIfNeeded unavailable; using hardcoded menu label');
      }

      const parent = doc.getElementById('menu_viewPopup') || doc.getElementById('menu_toolsPopup');
      if (!parent) {
        this.log('No menu popup found');
        return;
      }

      const menuitem = doc.createXULElement
        ? doc.createXULElement('menuitem')
        : doc.createElement('menuitem');
      menuitem.id = 'zotero-graph-menuitem';
      // 先写死 label/accesskey 作为兜底：FTL 未加载成功时 data-l10n-id 不会填充文字，
      // 菜单项会变成空白不可点。FTL 生效后会覆盖这两个属性。
      menuitem.setAttribute('label', '生成文献关联图谱…');
      menuitem.setAttribute('accesskey', 'G');
      if (doc.createXULElement) {
        menuitem.setAttribute('data-l10n-id', 'zotero-graph-menu');
      }
      menuitem.addEventListener('command', () => this.openGraph(window));
      parent.appendChild(menuitem);
      this.addedElementIDs.push('zotero-graph-menuitem');
      this.log('menu item added');

      // 全库总览：不要求先选条目，所以放在「查看」菜单里而不是条目右键菜单
      const overviewItem = doc.createXULElement
        ? doc.createXULElement('menuitem')
        : doc.createElement('menuitem');
      overviewItem.id = 'zotero-graph-overview-menuitem';
      overviewItem.setAttribute('label', '全库总览图谱…');
      overviewItem.setAttribute('accesskey', 'O');
      if (doc.createXULElement) {
        overviewItem.setAttribute('data-l10n-id', 'zotero-graph-overview-menu');
      }
      overviewItem.addEventListener('command', () => this.openOverview(window));
      parent.appendChild(overviewItem);
      this.addedElementIDs.push('zotero-graph-overview-menuitem');
      this.log('overview menu item added');
    }
    catch (e) {
      this.log('addToWindow failed: ' + e);
    }

    this.addItemMenuItem(window);
  },

  /* ---------------- 条目列表右键菜单 ---------------- */

  createXul(doc, tag) {
    return doc.createXULElement ? doc.createXULElement(tag) : doc.createElement(tag);
  },

  getSelectedRegularItems(window) {
    try {
      const items = (window.ZoteroPane && window.ZoteroPane.getSelectedItems()) || [];
      return items.filter(item => item
        && typeof item.isRegularItem === 'function' && item.isRegularItem());
    }
    catch (e) {
      this.log('getSelectedItems failed: ' + e);
      return [];
    }
  },

  addItemMenuItem(window) {
    const doc = window.document;
    const popup = doc.getElementById('zotero-itemmenu');
    if (!popup) {
      this.log('zotero-itemmenu not found; item context menu skipped');
      return;
    }
    if (doc.getElementById('zotero-graph-itemmenu-item')) return;

    try {
      const sep = this.createXul(doc, 'menuseparator');
      sep.id = 'zotero-graph-itemmenu-sep';
      popup.appendChild(sep);

      const item = this.createXul(doc, 'menuitem');
      item.id = 'zotero-graph-itemmenu-item';
      // 与「查看」菜单一致：先写死中文，FTL 生效后再覆盖，避免出现空白菜单项
      item.setAttribute('label', '生成文献关联图谱…');
      item.setAttribute('accesskey', 'G');
      if (doc.createXULElement) item.setAttribute('data-l10n-id', 'zotero-graph-itemmenu');
      item.addEventListener('command', () => this.openGraphForSelection(window));
      popup.appendChild(item);

      // 右键菜单每次弹出都重算：未选中文献时隐藏，选中多条时显示条数
      const handler = () => this.syncItemMenuItem(window);
      popup.addEventListener('popupshowing', handler);
      this._menuHandlers.set(window, { popup, handler });

      this.addedElementIDs.push('zotero-graph-itemmenu-sep', 'zotero-graph-itemmenu-item');
      this.log('item context menu added');
    }
    catch (e) {
      this.log('addItemMenuItem failed: ' + e);
    }
  },

  syncItemMenuItem(window) {
    const doc = window.document;
    const item = doc.getElementById('zotero-graph-itemmenu-item');
    const sep = doc.getElementById('zotero-graph-itemmenu-sep');
    if (!item) return;

    const selected = this.getSelectedRegularItems(window);
    const visible = selected.length > 0;
    // 未选中（或只选中笔记/附件）时不显示该菜单项，避免出现永远点不动的灰项
    item.hidden = !visible;
    item.disabled = !visible;
    if (sep) sep.hidden = !visible;
    if (visible) {
      item.setAttribute('label', selected.length > 1
        ? '生成文献关联图谱（已选 ' + selected.length + ' 篇）…'
        : '生成文献关联图谱…');
    }
  },

  openGraphForSelection(window) {
    const items = this.getSelectedRegularItems(window);
    if (!items.length) {
      this.log('openGraphForSelection: nothing selected');
      return;
    }
    this.openGraph(window, { items, autoBuild: true });
  },

  /* ---------------- 全库 / 全分类总览 ---------------- */

  /**
   * 取开窗那一刻选中的分类。
   *
   * `getSelectedCollection()` 在多选库/分类时会抛错（AGENTS 禁忌 5 说的是「别让它把流程
   * 带崩」），这里 try/catch 兜住并退化为"整库"——总览的两个口径都能用，退化只是少一个
   * 选项，不该因为读不到分类就不开窗。
   */
  resolveCollection(window) {
    try {
      const pane = window && window.ZoteroPane;
      if (!pane) return null;
      let collection = null;
      // Zotero 10 移除了单数 getSelectedCollection()：调用它即使被 try/catch 兜住，
      // 宿主也会往控制台记一条 JS Error。优先走复数的 getSelectedCollections()。
      if (typeof pane.getSelectedCollections === 'function') {
        const list = pane.getSelectedCollections();
        collection = (list && list.length) ? list[0] : null;
      }
      else if (typeof pane.getSelectedCollection === 'function') {
        collection = pane.getSelectedCollection();
      }
      if (!collection || !Number.isInteger(collection.id)) return null;
      return {
        id: collection.id,
        name: String(collection.name || ''),
        libraryID: collection.libraryID
      };
    }
    catch (e) {
      this.log('resolveCollection skipped: ' + e);
      return null;
    }
  },

  openOverview(window) {
    const collection = this.resolveCollection(window);
    this.log('openOverview collection=' + (collection ? collection.id + ':' + collection.name : 'none'));
    this.openGraph(window, { scope: 'overview', autoBuild: true, collection });
  },

  /* ---------------- 条目窗口栏目 ---------------- */

  paneIcon(kind) {
    const svg = kind === 'network'
      ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">'
        + '<line x1="8" y1="8" x2="3" y2="3" stroke="#8a8a8a" stroke-width="1"/>'
        + '<line x1="8" y1="8" x2="3" y2="13" stroke="#8a8a8a" stroke-width="1"/>'
        + '<line x1="8" y1="8" x2="13" y2="3" stroke="#8a8a8a" stroke-width="1"/>'
        + '<line x1="8" y1="8" x2="13" y2="13" stroke="#8a8a8a" stroke-width="1"/>'
        + '<circle cx="8" cy="8" r="2.6" fill="#3b6fb0"/>'
        + '<circle cx="3" cy="3" r="1.7" fill="#7a52b3"/>'
        + '<circle cx="3" cy="13" r="1.7" fill="#7a52b3"/>'
        + '<circle cx="13" cy="3" r="1.7" fill="#7a52b3"/>'
        + '<circle cx="13" cy="13" r="1.7" fill="#7a52b3"/></svg>'
      : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">'
        + '<rect x="2" y="3" width="12" height="1.6" rx="0.8" fill="#8a8a8a"/>'
        + '<rect x="2" y="7.2" width="12" height="1.6" rx="0.8" fill="#8a8a8a"/>'
        + '<rect x="2" y="11.4" width="8" height="1.6" rx="0.8" fill="#8a8a8a"/>'
        + '<circle cx="14" cy="12.2" r="1.6" fill="#3b6fb0"/></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  },

  registerItemPanes() {
    if (this._panesRegistered) return;
    if (typeof Zotero.ItemPaneManager === 'undefined'
      || typeof Zotero.ItemPaneManager.registerSection !== 'function') {
      this.log('ItemPaneManager unavailable; item pane sections skipped');
      return;
    }
    if (typeof ZoteroGraphItemPane === 'undefined') {
      this.log('ZoteroGraphItemPane undefined; item pane sections skipped');
      return;
    }

    const register = (paneID, label, l10nID, kind, mountName) => {
      const options = {
        paneID,
        pluginID: this.id,
        header: {
          l10nID,
          // l10nArgs 必须给字符串（哪怕空对象），否则 Zotero 会写成
          // data-l10n-args="undefined"；同时 header 的 FTL 消息只能写 .label，
          // 不能写「值」——否则 l10n 会把 collapsible-section 的 textContent
          // 设成那个值，header 和 body 一起被清空，栏目变空白。
          l10nArgs: '{}',
          label,
          icon: this.paneIcon(kind)
        },
        sidenav: {
          l10nID: l10nID + '-sidenav',
          l10nArgs: '{}',
          label,
          icon: this.paneIcon(kind)
        },
        // 正文容器由 Zotero 自己生成（content() 里的 <html:div data-type="body">），
        // 内容全部在 onRender 里同步写入，不再用 bodyXHTML 预置占位节点。
        onInit: ({ body, doc: hookDoc, refresh }) => {
          try { ZoteroGraphItemPane.ensureStyle((body && body.ownerDocument) || hookDoc); }
          catch (e) { this.log('pane onInit failed: ' + e); }
          // refresh 只在 init 钩子里下发（itemPaneCustomSection.js#_handleInit），
          // 其余钩子拿不到，所以必须在这里存下来供后续主动刷新用。
          this.trackSectionRefresh(paneID, body, refresh);
        },
        onRender: ({ paneID, body, item, setSectionSummary }) => {
          // 必须同步：Zotero 在 render 之后才测量栏目高度，异步写入会导致高度固定为 0
          const target = ZoteroGraphItemPane.resolveBody(paneID, body) || body;
          if (!target) {
            this.log('pane onRender: body is null for ' + paneID);
            return;
          }
          try { ZoteroGraphItemPane[mountName](target, item, { setSectionSummary }); }
          catch (e) { this.log('pane onRender failed: ' + paneID + ': ' + e); }
        },
        // 仅当 pane 可见时才会调用；用来补一次渲染，覆盖“先渲染后被插入文档”的情况
        onAsyncRender: ({ paneID, body, item, setSectionSummary }) => {
          const target = ZoteroGraphItemPane.resolveBody(paneID, body) || body;
          if (!target) return;
          try { ZoteroGraphItemPane[mountName](target, item, { setSectionSummary }); }
          catch (e) { this.log('pane onAsyncRender failed: ' + e); }
        },
        onItemChange: ({ paneID, body, item, setSectionSummary }) => {
          const target = ZoteroGraphItemPane.resolveBody(paneID, body) || body;
          try { ZoteroGraphItemPane[mountName](target, item, { setSectionSummary }); }
          catch (e) { this.log('pane onItemChange failed: ' + e); }
        }
      };
      try {
        const key = Zotero.ItemPaneManager.registerSection(options);
        this.log('section ' + paneID + ' registered key=' + key);
        if (key) this._paneKeys.push(key);
      }
      catch (e) {
        this.log('section ' + paneID + ' registration failed: ' + e);
      }
    };

    register('zotero-graph-references', '引用与施引', 'zotero-graph-refs-header',
      'references', 'mountReferences');
    register('zotero-graph-network', '关系图谱', 'zotero-graph-net-header',
      'network', 'mountNetwork');
    this._panesRegistered = true;
  },

  /**
   * 记下 section 的 refresh 回调。
   *
   * 同一个 paneID 在多个窗口（主窗 + 独立条目窗）里会各有一份实例，所以按 body
   * 去重后存成列表；refresh 只在 init 钩子里下发，错过就没法刷新。
   */
  trackSectionRefresh(paneID, body, refresh) {
    if (typeof refresh !== 'function') {
      this.log('no refresh hook for ' + paneID + '; section cannot be refreshed');
      return;
    }
    const list = (this._paneRefresh.get(paneID) || []).filter(it => it.body !== body);
    list.push({ body, refresh });
    this._paneRefresh.set(paneID, list);
  },

  /**
   * 主动刷新某个栏目。
   *
   * Zotero 内部会清掉渲染标记后重跑 onRender/onAsyncRender，等于完整重挂一次；
   * 折叠状态下只置 pending，展开时自动补渲染。
   *
   * @returns {boolean} 是否至少触发了一个存活实例
   */
  refreshSection(paneID) {
    const list = this._paneRefresh.get(paneID);
    if (!list || !list.length) {
      this.log('refreshSection: no live hook for ' + paneID);
      return false;
    }
    const live = [];
    let called = 0;
    for (const item of list) {
      // 已销毁的 section 调 refresh 只会画进孤儿节点，顺手剔除
      if (item.body && item.body.isConnected === false) continue;
      live.push(item);
      try {
        const pending = item.refresh();
        if (pending && typeof pending.catch === 'function') {
          pending.catch(e => this.log('refreshSection(' + paneID + ') rejected: ' + e));
        }
        called++;
      }
      catch (e) {
        this.log('refreshSection(' + paneID + ') failed: ' + e);
      }
    }
    this._paneRefresh.set(paneID, live);
    this.log('refreshSection ' + paneID + ': called=' + called);
    return called > 0;
  },

  unregisterItemPanes() {
    if (typeof Zotero.ItemPaneManager === 'undefined') return;
    for (const key of this._paneKeys) {
      try {
        Zotero.ItemPaneManager.unregisterSection(key);
      }
      catch (e) {
        this.log('unregisterSection ' + key + ' failed: ' + e);
      }
    }
    this._paneKeys = [];
    this._panesRegistered = false;
    this._paneRefresh.clear();
  },

  addToAllWindows() {
    for (let win of Zotero.getMainWindows()) {
      if (win.ZoteroPane) this.addToWindow(win);
    }
  },

  removeFromWindow(window) {
    if (!window || !window.document) return;
    let doc = window.document;
    const entry = this._menuHandlers.get(window);
    if (entry) {
      try { entry.popup.removeEventListener('popupshowing', entry.handler); }
      catch (e) {}
      this._menuHandlers.delete(window);
    }
    for (let id of this.addedElementIDs) {
      doc.getElementById(id)?.remove();
    }
    doc.getElementById('zotero-graph-ftl')?.remove();
  },

  removeFromAllWindows() {
    for (let win of Zotero.getMainWindows()) {
      if (win.ZoteroPane) this.removeFromWindow(win);
    }
    this.addedElementIDs = [];
  },

  openGraph(window, options) {
    const opts = options || {};
    let selected = [];
    try {
      selected = Array.isArray(opts.items)
        ? opts.items
        : window.ZoteroPane.getSelectedItems().filter(item =>
          item && typeof item.isRegularItem === 'function' && item.isRegularItem()
        );
    }
    catch (e) {
      this.log('getSelectedItems failed: ' + e);
    }
    const itemIDs = selected
      .map(item => item.id)
      .filter(id => Number.isInteger(id));
    const itemID = itemIDs.length ? itemIDs[0] : null;
    const dialogRoot = this.chromeRegistered ? 'chrome://zotero-graph/' : this.rootURI;
    const dialogURI = dialogRoot + 'content/graph.xhtml';
    this.log('openGraph dialog=' + dialogURI + ' items=' + itemIDs.length);

    const configuredProvider = this.getPref('provider', 'openalex');
    const apiKey = this.getPref('apiKey', '');
    // 无 Key 时强制 OpenAlex；避免旧设置/旧窗口参数把生成流程拉回必然 429 的 S2。
    const effectiveProvider = configuredProvider === 'semanticScholar' && apiKey
      ? 'semanticScholar'
      : 'openalex';
    const args = {
      itemID,
      itemIDs,
      // 右键菜单入口直接开跑；「查看」菜单入口只预填，由用户点「生成图谱」
      autoBuild: !!opts.autoBuild,
      provider: effectiveProvider,
      // 视图口径：'overview' 走全库/全分类总览（不联网），其余都是种子邻域视图
      scope: opts.scope === 'overview' ? 'overview' : 'seed',
      collection: opts.collection || null,
      // 模块必须用插件文件根路径加载：chrome:// 包只注册了 content provider，
      // modules/*.js 不在 chrome URL 下，传 chrome 根会导致 loadSubScript 失败。
      rootURI: this.rootURI,
      scriptRoot: this.rootURI,
      dialogRoot
    };
    try {
      window.openDialog(
        dialogURI,
        'zotero-graph-window',
        'chrome,centerscreen,resizable=yes,width=1120,height=760',
        args
      );
      this.log('openDialog returned');
    }
    catch (e) {
      this.log('openDialog failed via chrome URL, retry file URL: ' + e);
      try {
        window.openDialog(
          this.rootURI + 'content/graph.xhtml',
          'zotero-graph-window',
          'chrome,centerscreen,resizable=yes,width=1120,height=760',
          args
        );
      }
      catch (e2) {
        this.log('openDialog failed via file URL: ' + e2);
      }
    }
  }
};

function winHasPane(win) {
  return !!(win && win.ZoteroPane);
}
