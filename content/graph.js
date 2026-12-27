// 连续缩放期间标签/描边落盘的最小间隔（毫秒）：真机上每帧重写 600 个 <text>
// 的 font-size/y 会触发整棵文本重排，是滚轮缩放卡顿的大头
var ZoteroGraphLabelThrottleMs = 120;
// 大图连续手势（滚轮缩放/拖拽平移/拖节点）期间预览边上限：真机上 2937 条边整批重绘
// 约 130ms/帧（Gecko 软件光栅），抽样到 240 条只剩十几毫秒；手势停下立刻换回全量边
var ZoteroGraphEdgeLodMax = 240;
// 边数阈值默认值（pref `edgeCountThreshold`）：图里边数 <= 阈值时默认显示全部连线，
// > 阈值时默认隐藏全部连线（可勾选「显示连线」临时强制显示）。
// 240 取自 Gecko 软件光栅实测（600 节点/2937 边整批重绘约 130ms/帧；抽样到 ~240 条边后
// 回到空 rAF 上限附近，见 docs/specs/graph-performance.md §14/§19）；可按硬件自行调整。
var ZoteroGraphDefaultEdgeThreshold = 240;
// 节点样式常量与公式来自共用模块 modules/graph-style.js：图谱窗口与离线查看器同一份，
// 不再两处各写一遍；文献图谱用透明度编码与中心文献的关联度（见 ZoteroGraphUI#nodeOpacity）
var ZoteroGraphNodeRadius = ZoteroGraphStyle.NODE_RADIUS;
var ZoteroGraphOpacityFloor = ZoteroGraphStyle.OPACITY_FLOOR;
// 偏好键统一前缀：调用处只写短键名，不在每行重复拼 'extensions.zotero-graph.'
var ZoteroGraphPrefPrefix = 'extensions.zotero-graph.';
// 筛选年份的“无上限”哨兵：年份上限输入框留空时用它，年份未知节点不再命中
var ZoteroGraphYearMax = 9999;
// 窗口右下角临时通知（toast）的自动消失时长：不占工具栏，到点自己收起；
// 统计详情里仍保留同样的文字，错过 toast 也能展开查
var ZoteroGraphToastMs = 6000;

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
    // 总览里鼠标正悬停的节点 id；悬停期间优先于 selectedId 决定显示哪批邻边
    hoverId: null,
    // 标签临时显示用的悬停 id（种子视图与总览共用）：悬停任意节点都临时显示它的标签
    labelHoverId: null,
    timer: null,
    // 力导向「本轮续算」的墙钟起点（总览预算用）：初次布局与每次交互续算
    // （拖动、调参）重新拉起循环时重置，否则截停后的续算会被旧起点立刻再次截停
    layoutBudgetStart: 0,
    // 本轮预算起点时的累计迭代数：截停提示里只报本轮跑了多少轮，不把前几轮累计进来
    layoutBudgetIterStart: 0,
    // 视图变换：translate(x,y) scale(k)，作用于统一 viewport 层
    view: { x: 0, y: 0, k: 1 },
    viewport: null,
    // 视图提交（applyView）的 rAF 句柄：一帧内多次 setView 只落一次 DOM
    viewRaf: null,
    // 标签反向缩放最近一次落盘的 k；k 没变（平移、选中）就不重写 600 个 <text>
    appliedLabelK: null,
    // 连续缩放手势标志（滚轮连发期间为 true）与标签节流句柄/上次落盘时刻
    zooming: false,
    zoomTimer: null,
    labelTimer: null,
    labelAt: 0,
    // 边 LOD 是否开启：开启时只显示抽样预览边，布局推进要顺带刷新它的 d
    edgeLod: false,
    drag: null,
    // 力导向参数：滑块实时修改，tick() 每帧读取
    force: { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
    // 布局模式：force 是默认值，升级后打开窗口不能发现图变了个样
    layoutMode: 'force',
    // 用户在这次开窗里是否亲手换过布局。总览的默认值要换成放射状，但只在这一位
    // 为 false 时换 —— 用户自己选了力导向，就不能被"默认值"顶回去
    layoutModeTouched: false,
    // 切回 force 时要继承的坐标（确定性布局的当前落点）。null 表示重新生成
    layoutResume: null,
    // 时间轴图的关键标注元素（id → g），选中时同步高亮
    timelineCallouts: null,
    // FTL 消息束（取不到文案时保持 key，便于诊断，不写死中英文）
    l10n: null,
    // 布局落位后是否还要自动适应视图（用户自己缩放/平移就作废）
    pendingFit: false,
    alpha: 1,
    // 视图口径：'seed' 是原来的单/多种子邻域视图（行为不变），
    // 'overview' 是全库/全分类总览（不联网，只读已保存的引用记录）
    scope: 'seed',
    // 总览的统计口径（coverage/截断/中心），只在 overview 下有值
    overview: null,
    overviewCenterId: null,
    // 开窗时捕获的分类上下文 {id,name,libraryID}；没捕获到就只能看整库
    collection: null,
    // 筛选输入防抖句柄：搜索/年份/阈值连续输入时只重画最后一次
    filterTimer: null,
    // 总览「统计详情」是否展开。默认折叠，状态只在本窗口内保留
    overviewDetailsOpen: false,
    // 总览是否把无记录条目也画出来（默认 false = 隐藏，见 buildOverview 的 hideUnfetched）。
    // 整个范围一条记录都没有时，用户至少能勾上它看到节点清单，不至于对着一块空画布猜
    showUnfetched: false,
    // 连线显隐：edgesManual 是用户本次窗口里手动勾选的结果（null = 跟随阈值默认规则，
    // 新建图/重新统计时重置）；edgesVisible 是当前实际是否画全量连线（render 算好，
    // paintEdges 只读它）。edgeCount/edgeThreshold 供开关提示与状态栏回显。
    edgesVisible: false,
    edgesManual: null,
    edgeCount: 0,
    edgeThreshold: ZoteroGraphDefaultEdgeThreshold,
    // 详情栏「更多信息」是否展开：换选节点时不让折叠区自己弹回
    detailMoreOpen: false,
    // toast 的自动消失定时器（toast 元素 → timer id）；全部走 clearTimeout 收尾
    toastTimers: new Map()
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
   * 带参数的文案（FTL 里的 { $kept } 之类占位符）。
   * 参数一律转字符串：Fluent 的 NUMBER 会走 Intl 格式化，把 1200 写成 1,200，
   * 覆盖率里的计数不需要千分位，也不该随语言变。
   */
  textf(key, args) {
    const bundle = this.state.l10n;
    if (!bundle) return '';
    const safe = {};
    for (const name of Object.keys(args || {})) safe[name] = String(args[name]);
    try {
      const messages = bundle.formatMessagesSync([{ id: key, args: safe }]);
      const value = messages && messages[0] && messages[0].value;
      return value ? String(value) : '';
    }
    catch (e) {
      Zotero.debug('Zotero Graph Links UI: 取带参文案失败 ' + key + ': ' + e);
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
      // 缺失文案只进日志：界面已退到可读的占位字，不把 locale 文件名抛给用户
      Zotero.debug('Zotero Graph Links UI: 缺少文案 ' + missing.join(','));
    }
    return missing;
  },

  /**
   * 报错分工：用户只看到「出了什么事、下一步怎么做」，模块路径/DOM id/堆栈这类
   * 排障信息写进 Zotero 调试日志（帮助 → 调试输出日志）。
   */
  reportError(message, technical) {
    try {
      Zotero.debug('Zotero Graph Links UI error: ' + (technical ? message + ' | ' + technical : message));
      const text = message || '界面出了点小故障，关掉这个窗口重新打开即可';
      const status = document.getElementById('status');
      if (status) status.textContent = text;
      const boot = document.getElementById('bootStatus');
      if (boot) { boot.textContent = text; boot.className = 'zg-boot zg-boot-error'; }
    }
    catch (e) {}
  },

  /**
   * 把异常翻译成用户能看懂的一句话：业务层自己写好的中文提示（没有 DOI、没有可用
   * 文献…）原样保留；JS 运行时错误、模块路径、内部字段名一律换成兜底句。
   */
  friendlyErrorText(error, fallback) {
    const raw = String(error && error.message ? error.message : (error == null ? '' : error));
    const generic = fallback || '出了点问题，关掉窗口重新打开再试';
    if (!raw) return generic;
    if (/undefined|null|is not a|Cannot|modules\/|bootstrap\.js| @ |#[A-Za-z]|TypeError|ReferenceError/.test(raw)) {
      return generic;
    }
    return raw;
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
      this.reportError('界面出了点小故障，关掉这个窗口重新打开即可',
        event.message + ' @ ' + event.filename + ':' + event.lineno);
    });
    window.addEventListener('unhandledrejection', event => {
      this.reportError('界面出了点小故障，关掉这个窗口重新打开即可', String(event.reason));
    });

    const required = ['buildBtn', 'resetBtn', 'clearFilterBtn',
      'openBtn', 'importBtn', 'csvBtn', 'svgBtn', 'minSim', 'minSimValue',
      'seedInput', 'status', 'graph', 'detail', 'zoomIn', 'zoomOut',
      'zoomReset', 'fitView', 'zoomValue',
      'helpToggle', 'helpPanel', 'legendToggle', 'legendPanel',
      'searchInput', 'yearFrom', 'yearTo', 'statusFilter',
      'repulsion', 'repulsionValue', 'attraction', 'attractionValue',
      'linkDistance', 'linkDistanceValue', 'resetForces',
      'layoutMode', 'forcesToggle', 'forcePanel', 'forceHint', 'showEdgesToggle',
      // 总览栏：口径选择、重算按钮、覆盖率文本、统计详情折叠区、覆盖状态筛选、常驻警示行
      'overviewBar', 'overviewScope', 'overviewReload', 'overviewCoverage',
      'overviewDetail', 'overviewDetailLines', 'toastHost',
      'overviewWarn', 'overviewWarnText', 'overviewWarnMore',
      'overviewDetailsToggle', 'coverageFilter',
      'edgeNotice', 'edgeNoticeText', 'edgeNoticeShow', 'minSimName', 'syncBadge'];
    for (const id of required) {
      if (!document.getElementById(id)) {
        this.reportError('图谱窗口界面不完整，请重新安装插件后再试', '缺少 DOM 节点 #' + id);
        return;
      }
    }

    try {
      this.bindToolbarControls();
      // 视图操作统一收在缩放条；工具栏只留数据/布局类操作
      this.bindDisclosure('helpToggle', 'helpPanel', 'zg-help-toggle');
      this.bindDisclosure('legendToggle', 'legendPanel', 'zg-legend-toggle');
      this.bindForceControls();
      this.bindForceToggle();
      this.bindLayoutControls();
      this.bindEdgeToggle();
      this.readForces();
      // 文案必须在绑定之后、首帧之前填：初始化失败时也能看到控件上的字
      this.applyLabels();
      this.applyLayoutModeUi();
      this.updateActionButtons(null);
      this.updateFilterControls();
      this.updateEdgeToggleUi();
      this.initSyncBadge();

      this.bindGraphEvents();
      this.drawPlaceholder();

      // 两种口径共用同一个窗口：种子视图的 DOM 与交互一律保留，只是总览下隐藏掉
      // 那些「必须先有起点」的控件。scope 只影响分支，不改种子路径的任何行为。
      this.state.scope = this.state.args.scope === 'overview' ? 'overview' : 'seed';
      this.state.collection = this.state.args.collection || null;
      this.bindOverviewControls();
      this.applyScopeUi();

      const argIDs = Array.isArray(this.state.args.itemIDs)
        ? this.state.args.itemIDs.filter(id => Number.isInteger(id))
        : [];
      this.state.itemIDs = argIDs;
      if (this.state.scope === 'overview') {
        if (this.state.args.autoBuild) this.scheduleAutoBuild(this.buildOverview);
      }
      else if (argIDs.length) {
        this.prefillSeed(argIDs[0]);
        if (argIDs.length > 1) {
          this.setStatus('已选 ' + argIDs.length + ' 篇文献，将作为多种子合并构图');
        }
        // 右键菜单入口：打开即生成，不需要用户再点一次
        if (this.state.args.autoBuild) this.scheduleAutoBuild(this.build);
      }
      Zotero.debug('Zotero Graph Links UI: init done, buildBtn bound, items=' + argIDs.length);
    }
    catch (e) {
      this.reportError('图谱窗口初始化失败，请关掉重新打开；仍不行请重装插件',
        String(e && e.message ? e.message : e));
    }
  },

  /** 绑定工具栏与缩放条按钮：生成/重置/筛选/打开/导入/导出/缩放/适应视图 */
  bindToolbarControls() {
    document.getElementById('buildBtn').addEventListener('click', () => this.build());
    document.getElementById('resetBtn').addEventListener('click', () => this.relayout());
    this.bindFilterControls();
    document.getElementById('clearFilterBtn').addEventListener('click', () => this.clearFilters());
    document.getElementById('openBtn').addEventListener('click', () => this.openSelected());
    document.getElementById('importBtn').addEventListener('click', () => this.importSelected());
    document.getElementById('csvBtn').addEventListener('click', () => this.exportCSV());
    document.getElementById('svgBtn').addEventListener('click', () => this.exportSVG());
    document.getElementById('zoomIn').addEventListener('click', () => { this.cancelAutoFit(); this.zoomCenter(1.2); });
    document.getElementById('zoomOut').addEventListener('click', () => { this.cancelAutoFit(); this.zoomCenter(1 / 1.2); });
    document.getElementById('zoomReset').addEventListener('click', () => { this.cancelAutoFit(); this.resetView(); });
    document.getElementById('fitView').addEventListener('click', () => { this.cancelAutoFit(); this.fitView(); });
  },

  /** 首帧之后延迟自动生成：右键菜单等入口打开即构图，错误写到画布横幅 */
  scheduleAutoBuild(run) {
    setTimeout(() => {
      try { run.call(this); }
      catch (e) { this.reportError('生成图谱时出错，请重新打开窗口再试', String(e && e.message ? e.message : e)); }
    }, 350);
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

  /**
   * 写底部状态栏。常规状态不再同步到画布中央横幅：同一句话显示两遍既重复，
   * 又挡住节点。横幅只留给错误与非预期告警（setBannerError）。
   */
  /**
   * 云端同步只读徽标（工具栏）：未启用时隐藏；启用后显示 已上传/待上传/上传中/合并中/出错。
   * 只读——开关与进度在 Zotero 设置页；这里只订阅同步模块的状态变化并更新文案。
   */
  initSyncBadge() {
    const badge = document.getElementById('syncBadge');
    if (!badge) return;
    let sync = null;
    try {
      if (typeof ZoteroGraphSync !== 'undefined' && ZoteroGraphSync) sync = ZoteroGraphSync;
    }
    catch (e) { sync = null; }
    if (!sync || typeof sync.getStatus !== 'function') {
      badge.hidden = true;
      return;
    }
    this.renderSyncBadge(sync.getStatus());
    if (typeof sync.subscribe === 'function') {
      this._syncUnsub = sync.subscribe(status => this.renderSyncBadge(status));
      window.addEventListener('unload', () => {
        try { if (this._syncUnsub) this._syncUnsub(); }
        catch (e) { /* 卸载清理忽略 */ }
        this._syncUnsub = null;
      }, { once: true });
    }
  },

  renderSyncBadge(status) {
    const badge = document.getElementById('syncBadge');
    if (!badge) return;
    if (!status || !status.enabled) {
      badge.hidden = true;
      return;
    }
    let text = '';
    const prog = status.progress || null;
    if (status.state === 'uploading' && prog && prog.total > 0) {
      text = this.textf('zg-sync-badge-uploading', { done: prog.done || 0, total: prog.total });
    }
    else if (status.state === 'pulling') {
      text = this.text('zg-sync-badge-pulling');
    }
    else if (status.state === 'error') {
      text = this.text('zg-sync-badge-error');
    }
    else if ((status.pendingUpload || 0) + (status.pendingDelete || 0) > 0) {
      text = this.textf('zg-sync-badge-pending', {
        pending: (status.pendingUpload || 0) + (status.pendingDelete || 0)
      });
    }
    else {
      text = this.textf('zg-sync-badge-idle', {
        synced: status.syncedEntries || 0,
        local: status.localEntries || 0
      });
    }
    if (!text) text = 'zg-sync-badge';
    badge.textContent = text;
    const title = this.textf('zg-sync-badge-title', {
      collection: status.collectionName || ''
    });
    if (title) badge.title = title;
    if (status.error) badge.title = (title ? title + '\n' : '') + status.error;
    badge.hidden = false;
  },

  /**
   * 状态栏统一的节点/边摘要：连线被阈值默认隐藏时明说，避免出现
   * 「状态栏报 399 条边、画布上一根线都没有」的自相矛盾。
   */
  graphSummary(graph) {
    if (!graph) return '';
    const chart = !!(this.state.layout && this.state.layout.mode === 'timeline');
    const hidden = !chart && graph.edges.length > 0 && this.state.edgesVisible === false;
    return graph.nodes.length + ' 个节点，' + graph.edges.length + ' 条边'
      + (hidden ? '（连线已隐藏）' : '');
  },

  setStatus(message) {
    const status = document.getElementById('status');
    if (status) status.textContent = message;
    Zotero.debug('Zotero Graph Links status: ' + message);
  },

  setBannerError(message) {
    const banner = document.getElementById('canvasBanner');
    if (banner) {
      banner.textContent = '⚠ ' + message;
      banner.classList.add('zg-canvas-banner-error');
      banner.hidden = false;
    }
    // 错误横幅与连线提示条同位置，不能叠在一起：错误优先
    const notice = document.getElementById('edgeNotice');
    if (notice) notice.hidden = true;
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

  // ---- 全库 / 全分类总览 ----

  /**
   * 折叠入口的统一开关（操作说明、图例）：按钮带 aria-expanded，
   * 文案在「展开 / 收起」两套 FTL 之间切换，面板本身只切 hidden。
   */
  bindDisclosure(toggleId, panelId, labelKey) {
    const btn = document.getElementById(toggleId);
    const panel = document.getElementById(panelId);
    if (!btn || !panel) return;
    btn.addEventListener('click', () => {
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.textContent = this.text(open ? labelKey + '-collapse' : labelKey)
        || (open ? '收起' : '展开');
    });
  },

  bindOverviewControls() {
    const reload = document.getElementById('overviewReload');
    if (reload) reload.addEventListener('click', () => this.buildOverview());
    const scope = document.getElementById('overviewScope');
    if (scope) {
      scope.value = this.state.collection ? 'collection' : 'library';
      // 没捕获到分类上下文时，「当前分类」这一项没有意义，直接禁用并说明原因
      const option = scope.querySelector('option[value="collection"]');
      if (option) {
        option.disabled = !this.state.collection;
        if (!this.state.collection) option.title = this.text('zg-overview-no-collection');
      }
      scope.addEventListener('change', () => this.buildOverview());
    }
    const toggle = document.getElementById('overviewDetailsToggle');
    if (toggle) toggle.addEventListener('click', () => this.toggleOverviewDetails());
    // 常驻警示行上的入口：展开统计详情看完整句子（折叠仍由上方的「收起详情」负责）
    const warnMore = document.getElementById('overviewWarnMore');
    if (warnMore) warnMore.addEventListener('click', () => this.toggleOverviewDetails(true));
    const showUnfetched = document.getElementById('overviewShowUnfetched');
    if (showUnfetched) {
      showUnfetched.checked = !!this.state.showUnfetched;
      showUnfetched.addEventListener('change', () => {
        this.state.showUnfetched = !!showUnfetched.checked;
        this.buildOverview();
      });
    }
  },

  /**
   * 「布局参数」折叠：力参数默认收起，点开才占一行；确定性布局下入口整项隐藏。
   * 折叠状态存在 state.forcesOpen，切回力导向时还用户上次的开合选择。
   */
  bindForceToggle() {
    const btn = document.getElementById('forcesToggle');
    this.state.forcesOpen = !!this.state.forcesOpen;
    if (btn) btn.addEventListener('click', () => {
      if (this.state.layoutMode !== 'force') return;
      this.state.forcesOpen = !this.state.forcesOpen;
      this.applyForcePanelUi();
    });
  },

  /** 按布局模式与折叠状态同步力参数面板/入口；不碰滑块取值 */
  applyForcePanelUi() {
    const deterministic = this.state.layoutMode !== 'force';
    const open = !deterministic && !!this.state.forcesOpen;
    const panel = document.getElementById('forcePanel');
    if (panel) {
      panel.hidden = !open;
      panel.classList.toggle('zg-forces-disabled', deterministic);
    }
    const btn = document.getElementById('forcesToggle');
    if (btn) {
      btn.hidden = deterministic;
      btn.disabled = deterministic;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      const key = open ? 'zg-force-toggle-collapse' : 'zg-force-toggle';
      btn.textContent = this.text(key) || (open ? '收起布局参数' : '布局参数');
    }
  },

  /**
   * 阈值滑块的标签随口径切换：种子视图是「关联度」（与种子的相似度），
   * 总览没有种子，改叫「连线强度」（边自身的相似度）。
   */
  filterThresholdMeta(overview) {
    return overview
      ? {
          key: 'zg-filter-edge-strength',
          fallback: '连线强度',
          tipKey: 'zg-filter-edge-strength-tip',
          tipFallback: '两篇文献共享参考文献或被同一批文献引用的加权重合比例；库内引用记录恒为 100%'
        }
      : {
          key: 'zg-filter-similarity',
          fallback: '关联度',
          tipKey: 'zg-filter-similarity-tip',
          tipFallback: '与种子文献的关联度：两篇文献共享参考文献、被引文献的加权重合比例，越高越相关'
        };
  },

  /** 「显示连线」复选框：改状态后原地重画边层，不重建布局/视图/选中 */
  bindEdgeToggle() {
    const toggle = document.getElementById('showEdgesToggle');
    if (!toggle) return;
    toggle.checked = !!this.state.edgesVisible;
    toggle.addEventListener('change', () => this.setEdgesVisible(!!toggle.checked));
    const show = document.getElementById('edgeNoticeShow');
    if (show) show.addEventListener('click', () => this.setEdgesVisible(true));
  },

  /**
   * 纯规则：画布内提示条是否显示（不碰 DOM，可单测）。
   * 只在非时间轴、有边且当前被阈值规则隐藏时出现。
   */
  edgeNoticeFor(info, chartMode) {
    const count = info && Number.isFinite(Number(info.edgeCount))
      ? Math.max(0, Math.floor(Number(info.edgeCount))) : 0;
    const visible = !!(info && info.visible);
    return { show: !chartMode && count > 0 && !visible };
  },

  /** 同步画布顶部的「连线已隐藏」提示条：与 state 里的边显隐保持同一口径 */
  updateEdgeNotice() {
    const box = document.getElementById('edgeNotice');
    if (!box) return;
    const layout = this.state.layout;
    const chartMode = !!(layout && layout.mode === 'timeline');
    const info = {
      edgeCount: this.state.edgeCount || 0,
      threshold: this.state.edgeThreshold == null
        ? ZoteroGraphDefaultEdgeThreshold : this.state.edgeThreshold,
      visible: !!this.state.edgesVisible
    };
    const { show } = this.edgeNoticeFor(info, chartMode);
    box.hidden = !show;
    if (!show) return;
    const text = document.getElementById('edgeNoticeText');
    if (text) {
      text.textContent = this.textf('zg-edges-hidden-notice', {
        edges: info.edgeCount, threshold: info.threshold
      }) || ('连线已隐藏：共 ' + info.edgeCount + ' 条，超过阈值 ' + info.threshold + ' 条');
    }
  },

  /**
   * 纯规则：按当前图边数与阈值决定默认是否画全量连线（不碰 DOM，可单测）。
   * 边数 <= 阈值默认显示，> 阈值默认隐藏；manual 非 null 时以用户手动选择优先。
   */
  edgeVisibilityFor(edgeCount, threshold, manual) {
    const count = Math.max(0, Math.floor(Number(edgeCount) || 0));
    const limit = Number.isFinite(Number(threshold))
      ? Math.max(0, Math.floor(Number(threshold)))
      : ZoteroGraphDefaultEdgeThreshold;
    const auto = count <= limit;
    return {
      visible: manual == null ? auto : !!manual,
      auto,
      edgeCount: count,
      threshold: limit
    };
  },

  /**
   * render 时按 `edgeCountThreshold` 与当前图边数定默认显隐（用户本次手动选择优先）。
   * 阈值与边数都写进 state，供「显示连线」勾选框提示与状态栏回显。
   */
  applyEdgeVisibility(layout, chartMode) {
    const edges = (layout && layout.edges) || [];
    const threshold = prefNum('edgeCountThreshold', ZoteroGraphDefaultEdgeThreshold);
    const info = this.edgeVisibilityFor(edges.length, threshold, this.state.edgesManual);
    this.state.edgeCount = info.edgeCount;
    this.state.edgeThreshold = info.threshold;
    this.state.edgesVisible = chartMode ? false : info.visible;
    this.updateEdgeToggleUi();
    this.updateEdgeNotice();
    return info;
  },

  /** 同步「显示连线」勾选框：状态、禁用（时间轴/无边/无图）与说明提示 */
  updateEdgeToggleUi() {
    let toggle = null;
    try { toggle = document.getElementById('showEdgesToggle'); }
    catch (e) { toggle = null; }
    if (!toggle) return;
    const layout = this.state.layout;
    const chartMode = !!(layout && layout.mode === 'timeline');
    const count = this.state.edgeCount || 0;
    const threshold = this.state.edgeThreshold == null
      ? ZoteroGraphDefaultEdgeThreshold : this.state.edgeThreshold;
    toggle.checked = !chartMode && count > 0 && !!this.state.edgesVisible;
    toggle.disabled = !layout || chartMode || count === 0;
    let title = '';
    if (chartMode) title = this.text('zg-show-edges-timeline');
    else if (layout) title = this.textf('zg-show-edges-title', { edges: count, threshold });
    toggle.title = title || '';
  },

  /**
   * 显示/隐藏全部连线（手动优先）。只原地重写边层 path 的 d，不重新布局、
   * 不动视图与选中、不打断正在跑的力循环/拖拽；切到总览由 updateFocusEdges 接管。
   */
  setEdgesVisible(visible) {
    const next = !!visible;
    if (this.state.edgesVisible === next && this.state.edgesManual === next) return next;
    this.state.edgesManual = next;
    this.state.edgesVisible = next;
    if (this.state.scope === 'overview' && typeof this.updateFocusEdges === 'function') {
      this.updateFocusEdges();
    }
    else {
      this.paintEdges();
    }
    if (this.state.edgeLod && typeof this.paintPreviewEdges === 'function') {
      this.paintPreviewEdges();
    }
    this.updateEdgeToggleUi();
    this.updateEdgeNotice();
    if (typeof this.setStatus === 'function') {
      const count = this.state.edgeCount || 0;
      this.setStatus(next
        ? '已显示全部连线（' + count + ' 条）'
        : '已隐藏全部连线（' + count + ' 条）');
    }
    return next;
  },

  toggleOverviewDetails(open) {
    const next = open == null ? !this.state.overviewDetailsOpen : !!open;
    this.state.overviewDetailsOpen = next;
    const box = document.getElementById('overviewDetail');
    if (box) box.hidden = !next;
    const btn = document.getElementById('overviewDetailsToggle');
    if (btn) {
      btn.setAttribute('aria-expanded', next ? 'true' : 'false');
      btn.textContent = this.text(next
        ? 'zg-overview-details-collapse' : 'zg-overview-details')
        || (next ? '收起详情' : '统计详情');
    }
  },

  /** 两套口径共用窗口：这里只按 scope 切换可见性，不动任何交互逻辑 */
  applyScopeUi() {
    const overview = this.state.scope === 'overview';
    // 总览默认放射状：确定性布局是闭式解，几百节点也在 10ms 内出终局；力导向
    // 在 300 节点要 2.7s、500 节点 11s 才收敛（bench/run-overview.mjs），
    // 让总览一打开就抖十秒是本末倒置。力导向仍在列表里，选中后会按墙钟预算跑。
    // 种子视图这一位为 false 时不进这个分支，默认值仍是 force（行为不变）。
    if (overview && !this.state.layoutModeTouched && this.state.layoutMode === 'force') {
      this.state.layoutMode = 'radial';
      const select = document.getElementById('layoutMode');
      if (select) select.value = 'radial';
      this.applyLayoutModeUi();
    }
    const hide = (id, hidden) => {
      const el = document.getElementById(id);
      if (el) el.hidden = hidden;
    };
    for (const id of ['seedLabel', 'seedInput', 'buildBtn', 'statusFilterLabel', 'statusFilter']) {
      hide(id, overview);
    }
    for (const id of ['overviewBar', 'coverageFilterLabel', 'coverageFilter']) {
      hide(id, !overview);
    }
    hide('overviewDetail', !overview || !this.state.overviewDetailsOpen);
    // 警示行只在总览里有意义；切出总览立刻收起，切回总览后由下一次重算覆盖重新写入
    if (!overview) hide('overviewWarn', true);
    const meta = this.filterThresholdMeta(overview);
    const simName = document.getElementById('minSimName');
    if (simName) simName.textContent = this.text(meta.key) || meta.fallback;
    const simLabel = document.getElementById('minSimLabel');
    if (simLabel) simLabel.title = this.text(meta.tipKey) || meta.tipFallback;
    this.updateFilterControls();
    // 图例：总览多三类边 + 从未抓取 + 大小口径；种子视图一个都不能出现
    // （否则单种子观感被改）。两套图例用 class 分流，不靠顺序。
    for (const el of document.querySelectorAll('.zg-legend-overview')) {
      el.hidden = !overview;
    }
    for (const el of document.querySelectorAll('.zg-legend-seed')) {
      el.hidden = overview;
    }
    document.title = overview ? 'Zotero Graph Links · ' + this.text('zg-overview-title') : 'Zotero Graph Links';
  },

  /**
   * 总览的条目口径。
   *
   * 分类口径必须自己取条目：索引是按库建的（这样「记录指向库内、但不在本分类」的
   * 目标才能被认成"口径外"而不是"未收录"）。两者不能互换。
   */
  async collectOverviewItems(index) {
    const scope = document.getElementById('overviewScope');
    const wantCollection = this.state.collection
      && (!scope || scope.value === 'collection');
    if (wantCollection) {
      try {
        const collection = Zotero.Collections.get(this.state.collection.id);
        if (collection) {
          const ids = collection.getChildItems(true) || [];
          const items = ids.length ? await Zotero.Items.getAsync(ids) : [];
          const list = Array.isArray(items) ? items : (items ? [items] : []);
          const regular = list.filter(it => it && typeof it.isRegularItem === 'function'
            && it.isRegularItem());
          if (regular.length) return regular;
          this.setStatus(this.textf('zg-overview-empty-collection', {
            name: this.state.collection.name || ''
          }));
        }
      }
      catch (e) {
        Zotero.debug('Zotero Graph Links UI: 读取分类条目失败: ' + e);
      }
    }
    return (index && index.items ? index.items : []).slice();
  },

  /**
   * 总览构图：不联网、不抓取，只读磁盘上已有的引用/施引记录。
   * 每一次重算都重新校验身份（见 modules/overview.js#resolveRecord），
   * 所以「库里后来补上的条目」这次就能被认出来，不依赖旧快照。
   */
  async buildOverview() {
    const btn = document.getElementById('overviewReload');
    if (btn) btn.disabled = true;
    const startedAt = Date.now();
    try {
      if (typeof ZoteroGraphOverview === 'undefined') {
        Zotero.debug('Zotero Graph Links UI: modules/overview.js not loaded');
        throw new Error('总览功能暂时用不了，请重装插件后再试');
      }
      this.state.scope = 'overview';
      this.applyScopeUi();
      this.setStatus(this.text('zg-overview-loading'));

      // 别的窗口可能刚写过记录：强制重读一次，避免拿内存里的旧视图当"磁盘上的全部"
      try { await ZoteroGraphRelations.reload(); }
      catch (e) { await ZoteroGraphRelations.init(); }

      const collection = this.state.collection;
      const scopeEl = document.getElementById('overviewScope');
      const useCollection = collection && (!scopeEl || scopeEl.value === 'collection');
      const libraryIDs = useCollection && Number.isInteger(collection.libraryID)
        ? [collection.libraryID]
        : await ZoteroGraphIdentity.getScopeLibraryIDs();

      this.setStatus(this.text('zg-overview-indexing'));
      const index = await ZoteroGraphIdentity.buildIndex(libraryIDs);
      // 跨会话匹配缓存：索引指纹没变时，上次算过的「记录 → 库内条目」结论直接复用，
      // 不再对几万条库外记录重跑标题模糊匹配；指纹变了 loadMatchCache 自动 miss。
      try { await ZoteroGraphIdentity.loadMatchCache(index); }
      catch (e) { Zotero.debug('Zotero Graph Links UI: match cache load skipped: ' + e); }
      const items = await this.collectOverviewItems(index);
      if (!items.length) throw new Error(this.text('zg-overview-no-items'));

      const itemByID = new Map();
      for (const item of index.items || []) {
        if (item && Number.isInteger(item.id)) itemByID.set(item.id, item);
      }
      const result = ZoteroGraphOverview.build({
        items,
        relations: ZoteroGraphRelations.data,
        itemByID,
        match: (paper, opts) => ZoteroGraphIdentity.match(paper, index, opts),
        similarity: typeof ZoteroGraphSimilarity !== 'undefined' ? ZoteroGraphSimilarity : null,
        options: {
          maxNodes: prefNum('overviewMaxNodes', 600),
          maxEdgesPerNode: prefNum('maxEdgesPerNode', 6),
          minShared: prefNum('minShared', 2),
          // 全库/分类总览默认不显示「无记录」条目（图上只有空心点、没有边）：截断后剔除，
          // 不拿它们补位。隐藏数由 coverage.hiddenUnfetched 如实报在覆盖面板上；
          // 用户勾了「显示无记录」时改为保留（画成空心点线圆）
          hideUnfetched: !this.state.showUnfetched
        }
      });
      try { await ZoteroGraphIdentity.saveMatchCache(index); }
      catch (e) { Zotero.debug('Zotero Graph Links UI: match cache save skipped: ' + e); }
      Zotero.debug('Zotero Graph Links UI: overview match cache hits=' + (index.diskHits || 0)
        + ' entries=' + (index.diskCacheCount || 0));

      this.state.overview = result.coverage;
      this.state.overviewCenterId = result.centerId;
      // 新的一次总览统计：回到「按边数阈值判定默认显隐」，不沿用上一次手动勾选
      this.state.edgesManual = null;
      this.state.rawGraph = { nodes: result.nodes, edges: result.edges };
      this.state.selectedId = null;
      this.updateCoverage(result);
      this.render(this.state.rawGraph);

      const coverage = result.coverage;
      this.setStatus(this.textf('zg-overview-status', {
        kept: coverage.kept,
        total: coverage.truncated.total,
        fetched: coverage.fetched,
        isolated: coverage.isolated
      }));
      Zotero.debug('Zotero Graph Links UI: overview nodes=' + result.nodes.length
        + ' edges=' + result.edges.length + ' items=' + coverage.items
        + ' fetched=' + coverage.fetched + ' unfetched=' + coverage.unfetched
        + ' truncated=' + coverage.truncated.dropped);
    }
    catch (e) {
      const msg = String(e && e.message ? e.message : e);
      Zotero.debug('Zotero Graph Links UI: overview failed: ' + msg + '\n' + (e && e.stack || ''));
      this.setBannerError(this.friendlyErrorText(e, '总览没能算出来，请关掉窗口重新打开再试'));
    }
    finally {
      if (btn) btn.disabled = false;
    }
  },

  /**
   * 覆盖率面板，分三层：
   *  1) 标题行 #overviewCoverage：显示 X / Y 篇 · 有记录 · 无记录 · 孤立，常驻工具栏；
   *  2) 警示行 #overviewWarn：截断篇数、身份冲突、无中心骨架这些结论常驻在工具栏下方
   *     一行（短句，用 · 连接），不再靠 6 秒 toast 一闪而过；没有警示时整行收起；
   *  3) 统计详情 #overviewDetailLines：边构成、截断规则、记录侧异常、身份重算、只读口径，
   *     以及警示的完整句子留档——默认折叠，点「统计详情」展开。
   *
   * 警示不再弹 toast：常驻的警示行本身就是提醒，完整口径就在统计详情里，错过也能查。
   */
  updateCoverage(result) {
    const coverage = result && result.coverage;
    const headline = document.getElementById('overviewCoverage');
    const detail = document.getElementById('overviewDetailLines');
    if (!coverage) return;
    if (headline) {
      // 默认口径隐藏无记录条目：headline 换成带「已隐藏 N 篇」的文案，
      // 不让「显示 441 篇」与库里 661 篇有记录的差额变成说不清的黑箱
      headline.textContent = coverage.hiddenUnfetched > 0
        ? this.textf('zg-overview-coverage-hidden', {
            kept: coverage.kept,
            total: coverage.truncated.total,
            fetched: coverage.fetched,
            isolated: coverage.isolated,
            hidden: coverage.hiddenUnfetched
          })
        : this.textf('zg-overview-coverage', {
            kept: coverage.kept,
            total: coverage.truncated.total,
            fetched: coverage.fetched,
            unfetched: coverage.unfetched,
            isolated: coverage.isolated
          });
    }
    if (detail) while (detail.firstChild) detail.removeChild(detail.firstChild);
    const add = (container, text, className) => {
      if (!container || !text) return;
      const div = document.createElement('div');
      div.className = 'zg-overview-line' + (className ? ' ' + className : '');
      div.textContent = text;
      container.appendChild(div);
    };

    const strip = [];
    const warn = (text, shortText) => {
      if (!text) return;
      // 统计详情留档：警示行上是短句，完整句子留在这里可查
      add(detail, text);
      strip.push(shortText || text);
    };
    if (coverage.truncated.dropped > 0) {
      warn(this.textf('zg-overview-truncated', {
        dropped: coverage.truncated.dropped,
        droppedFetched: coverage.truncated.droppedFetched,
        droppedUnfetched: coverage.truncated.droppedUnfetched
      }), this.textf('zg-overview-warn-truncated', {
        dropped: coverage.truncated.dropped
      }));
    }
    if (coverage.conflictRecords > 0) {
      warn(this.textf('zg-overview-conflicts', {
        count: coverage.conflictRecords
      }), this.textf('zg-overview-warn-conflicts', {
        count: coverage.conflictRecords
      }));
    }
    if (typeof ZoteroGraphOverview !== 'undefined'
      && ZoteroGraphOverview.centerIsFallback(result)) {
      warn(this.text('zg-overview-no-center'), this.text('zg-overview-warn-no-center'));
    }
    const warnBox = document.getElementById('overviewWarn');
    if (warnBox) {
      const warnText = document.getElementById('overviewWarnText');
      const joined = strip.join(' · ');
      if (warnText) warnText.textContent = joined;
      else warnBox.textContent = joined;
      warnBox.hidden = strip.length === 0;
    }

    add(detail, this.textf('zg-overview-edges', {
      cite: coverage.edges.cite,
      mutual: coverage.mutual,
      oneSided: coverage.oneSided,
      coupling: coverage.edges.coupling,
      cocitation: coverage.edges.cocitation
    }));
    if (coverage.truncated.dropped > 0) {
      add(detail, this.textf('zg-overview-truncated-rule', {
        kept: coverage.kept
      }));
    }
    if (coverage.recordsOutside || coverage.recordsAmbiguous
      || coverage.broken || coverage.recordsUnresolved) {
      add(detail, this.textf('zg-overview-records', {
        outside: coverage.recordsOutside,
        ambiguous: coverage.recordsAmbiguous,
        broken: coverage.broken,
        unresolved: coverage.recordsUnresolved
      }));
    }
    if (coverage.recovered || coverage.revalidated) {
      add(detail, this.textf('zg-overview-revalidated', {
        recovered: coverage.recovered,
        revalidated: coverage.revalidated,
        snapshot: coverage.snapshotReused
      }));
    }
    add(detail, this.text('zg-overview-readonly'));
  },

  /**
   * 窗口右下角的临时通知：不占工具栏/菜单栏，默认 6s 后自动消失，也可点 × 立即关掉。
   * 带 key 的通知重复触发时原地更新内容并重新计时，不堆叠；统计详情留档由调用方负责。
   */
  showToast(text, options) {
    if (!text) return null;
    const host = document.getElementById('toastHost');
    if (!host) return null;
    const opts = options || {};
    const key = opts.key || '';
    let toast = null;
    if (key && typeof host.querySelector === 'function') {
      toast = host.querySelector('[data-toast-key="' + key + '"]');
    }
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'zg-toast' + (opts.kind === 'info' ? '' : ' zg-toast-warn');
      if (key) toast.setAttribute('data-toast-key', key);
      const content = document.createElement('span');
      content.className = 'zg-toast-text';
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'zg-toast-close';
      close.textContent = '×';
      close.setAttribute('aria-label', this.text('zg-toast-close') || '关闭通知');
      close.addEventListener('click', () => this.dismissToast(key, toast));
      toast.appendChild(content);
      toast.appendChild(close);
      toast.__zgToastText = content;
      host.appendChild(toast);
    }
    const content = toast.__zgToastText
      || (typeof toast.querySelector === 'function' ? toast.querySelector('.zg-toast-text') : null);
    if (content) content.textContent = text;
    else toast.textContent = text;
    const timers = this.state.toastTimers || (this.state.toastTimers = new Map());
    if (timers.has(toast)) clearTimeout(timers.get(toast));
    const ms = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : ZoteroGraphToastMs;
    timers.set(toast, setTimeout(() => this.dismissToast(key, toast), ms));
    return toast;
  },

  /**
   * 移除一条 toast 并清掉它的自动消失定时器。
   * 传入 toast 元素时直接按元素关（关闭按钮/自动定时用）；只有 key 时按
   * `[data-toast-key="key"]` 找。找不到就安静返回，不抛错。
   */
  dismissToast(key, toast) {
    const host = document.getElementById('toastHost');
    if (!host) return;
    let target = toast || null;
    if (!target && key && typeof host.querySelector === 'function') {
      target = host.querySelector('[data-toast-key="' + key + '"]');
    }
    if (!target) return;
    const timers = this.state.toastTimers;
    if (timers && timers.has(target)) {
      clearTimeout(timers.get(target));
      timers.delete(target);
    }
    if (target.parentNode === host) host.removeChild(target);
    else if (typeof host.removeChild === 'function') {
      try { host.removeChild(target); } catch (e) { /* 已不在容器里 */ }
    }
  },

  /**
   * 清掉 toast；给 prefix 时只清 key 以该前缀开头的那些
   * （按类别清理时不会误关另一类通知，比如力导向预算那条）。
   */
  clearToasts(prefix) {
    const host = document.getElementById('toastHost');
    if (!host) return;
    const timers = this.state.toastTimers;
    for (const toast of Array.from(host.children || [])) {
      const key = (toast.getAttribute && toast.getAttribute('data-toast-key')) || '';
      if (prefix && key.indexOf(prefix) !== 0) continue;
      if (timers && timers.has(toast)) {
        clearTimeout(timers.get(toast));
        timers.delete(toast);
      }
      host.removeChild(toast);
    }
  },

  /**
   * 总览空画布的原因（纯判断，不碰 DOM，可单测）：
   *  - 'unfetched'：原始总览一个节点都没留下，且是被 hideUnfetched 隐藏的无记录条目
   *    （整个范围一条引用记录都没有，页面不能只留一块黑）；
   *  - 'filtered'：有图但被当前筛选条件筛空（或其它空图情形）；
   *  - null：有节点可画。
   */
  overviewEmptyKind(graph) {
    const nodes = graph && graph.nodes ? graph.nodes : [];
    if (nodes.length) return null;
    const cov = this.state && this.state.overview;
    const raw = this.state && this.state.rawGraph;
    if (graph && graph === raw && cov && cov.fetched === 0 && cov.hiddenUnfetched > 0) {
      return 'unfetched';
    }
    return 'filtered';
  },

  /**
   * 总览空画布提示：把「为什么没有内容、下一步点哪里」直接写在画布中央。
   * 节点挂在 viewport（缩放平移只动它），提示挂 svg 根元素，不跟着视口跑。
   */
  drawOverviewEmpty(graph) {
    const svg = document.getElementById('graph');
    if (!svg) return;
    const old = svg.querySelector('.zg-overview-empty');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const kind = this.overviewEmptyKind(graph);
    if (!kind) return;
    const cov = this.state.overview || {};
    let title;
    let hint = '';
    if (kind === 'unfetched') {
      const total = cov.truncated && cov.truncated.total ? cov.truncated.total : (cov.items || 0);
      title = this.textf('zg-overview-empty-unfetched', {
        total: total,
        hidden: cov.hiddenUnfetched || 0
      }) || ('当前范围 ' + total + ' 篇都没有引用记录，无记录节点已隐藏');
      hint = this.text('zg-overview-empty-unfetched-hint')
        || '先在条目上生成一次文献图谱抓取引用与被引记录，或勾选「显示无记录」；也可以把范围切到「整个库」';
    }
    else {
      title = this.text('zg-overview-empty-filtered') || '当前筛选条件下没有可显示的节点';
    }
    const box = svgEl('g', { class: 'zg-overview-empty' });
    const main = svgEl('text', {
      x: '400', y: hint ? '286' : '300', 'text-anchor': 'middle', class: 'zg-placeholder'
    });
    main.textContent = title;
    box.appendChild(main);
    if (hint) {
      const sub = svgEl('text', {
        x: '400', y: '318', 'text-anchor': 'middle', class: 'zg-overview-empty-hint'
      });
      sub.textContent = hint;
      box.appendChild(sub);
    }
    svg.appendChild(box);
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

      const { provider, apiKey, source, providerName } = this.pickProvider();
      const seeds = itemIDs.length > 1
        ? await this.resolveMultiSeeds(itemIDs, source)
        : await this.resolveSingleSeed(query, source, { provider, apiKey, providerName });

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
        throw new Error(this.state.networkError || '该文献没有可用的参考文献或被引文献，无法构图');
      }
      if (usedLocal) {
        this.setStatus('网络暂无结果，改用本地保存的引用与被引记录（'
          + raw.candidates.length + ' 条）构图…');
      }

      this.setStatus('建立 Zotero 本地索引…');
      const libraryIDs = await ZoteroGraphIdentity.getScopeLibraryIDs();
      const index = await ZoteroGraphIdentity.buildIndex(libraryIDs);

      this.setStatus(seeds.length > 1
        ? '计算 ' + seeds.length + ' 篇种子的共引与文献耦合…'
        : '计算共引与文献耦合…');
      const graph = ZoteroGraphSimilarity.buildGraph(raw, seedIds, {
        maxNodes: prefNum('maxNodes', 300),
        minShared: prefNum('minShared', 2),
        maxEdgesPerNode: prefNum('maxEdgesPerNode', 6)
      });

      this.applySeedMetadata(graph, seeds);
      this.matchLocalNodes(graph, seeds, index, { usedLocal, seedIds });

      // 持久化：把本次拉到的引用/施引记录按条目写入本地存储，
      // 条目窗口的两个栏目直接复用，不必重新联网。
      // 本轮数据本身来自本地时不要回写，否则会用空的 references/citations 覆盖已有记录。
      if (!usedLocal) {
        try {
          this.setStatus('保存引用与被引记录…');
          await this.persistRelations(seeds, index, provider);
        }
        catch (e) {
          Zotero.debug('Zotero Graph Links UI: persist failed: ' + e);
        }
      }

      Zotero.debug('Zotero Graph Links UI: graph nodes=' + graph.nodes.length
        + ' edges=' + graph.edges.length);
      // 新建图默认按边数阈值决定连线显隐，不继承上一张图的手动勾选
      this.state.edgesManual = null;
      this.state.rawGraph = graph;
      this.render(graph);
      const suffix = seeds.length > 1 ? '（' + seeds.length + ' 篇种子）' : '';
      this.setStatus('完成' + suffix + '：' + this.graphSummary(graph) + '。');
      Zotero.debug('Zotero Graph Links UI: render done');
    }
    catch (e) {
      const msg = String(e && e.message ? e.message : e);
      Zotero.debug('Zotero Graph Links UI: build failed: ' + msg + '\n' + (e && e.stack || ''));
      this.setBannerError('生成失败：' + this.friendlyErrorText(e, '请稍后再试'));
    }
    finally {
      if (buildBtn) buildBtn.disabled = false;
    }
  },

  /** 数据源选择：OpenAlex 默认优先；Semantic Scholar 仅在显式配置且带 API Key 时可用 */
  pickProvider() {
    let provider = prefStr('provider', 'openalex');
    if (provider !== 'semanticScholar' && provider !== 'openalex') provider = 'openalex';
    const apiKey = prefStr('apiKey', '');
    if (provider === 'semanticScholar' && !apiKey) provider = 'openalex';
    const argProvider = this.state.args && this.state.args.provider;
    if (argProvider === 'semanticScholar' && apiKey) provider = 'semanticScholar';
    const source = provider === 'openalex' ? ZoteroGraphOpenAlex : ZoteroGraphS2;
    const providerName = provider === 'openalex' ? 'OpenAlex' : 'Semantic Scholar';
    return { provider, apiKey, source, providerName };
  },

  /** 多种子：条目列表多选后右键触发，逐条解析，单条失败不影响整体 */
  async resolveMultiSeeds(itemIDs, source) {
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

    const seeds = [];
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
    return seeds;
  },

  /** 单种子：解析 DOI/标题 → 拉取邻域；失败时按标题重试、跨源降级，仍失败则留给本地兜底 */
  async resolveSingleSeed(query, source, { provider, apiKey, providerName }) {
    this.setStatus('解析种子文献（' + providerName + '）…');
    let seed;
    let raw;
    try {
      seed = await source.resolveSeed(query);
      Zotero.debug('Zotero Graph Links UI: seed=' + (seed && seed.paperId));
      if (seed.needsConfirm) {
        this.setStatus('标题检索返回多条结果，已取第一条：' + seed.title + '；建议改用 DOI。');
      }
      this.setStatus('拉取参考文献与被引文献…');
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

    if (!raw) return [];
    return [{ item: this.state.seedItem, seed, raw }];
  },

  /** 用数据源返回的真实种子元数据替换占位节点 */
  applySeedMetadata(graph, seeds) {
    for (const entry of seeds) {
      if (!entry.seed) continue;
      const node = graph.nodes.find(n => n.relation === 'seed'
        && n.paperId === entry.seed.paperId);
      if (!node) continue;
      node.title = entry.seed.title || node.title;
      node.year = entry.seed.year || node.year;
      node.citationCount = entry.seed.citationCount || 0;
    }
  },

  /** 本地匹配：种子节点直接对应到选中条目，其余按 DOI/标题匹配 */
  matchLocalNodes(graph, seeds, index, { usedLocal, seedIds }) {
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
    const seedLibraries = new Set();
    for (const entry of seeds) {
      if (entry.item && Number.isInteger(entry.item.libraryID)) {
        seedLibraries.add(entry.item.libraryID);
      }
    }
    const seedMatchOpts = seedLibraries.size === 1
      ? { libraryID: [...seedLibraries][0] }
      : undefined;
    for (const node of graph.nodes) {
      const owner = this.state.seedItemByPaper.get(node.paperId);
      if (owner) {
        node.local = { level: 'matched', item: owner, reason: 'seed item', score: 1 };
      }
      else {
        node.local = ZoteroGraphIdentity.match(node, index, seedMatchOpts);
      }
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
    for (const entry of seeds) {
      if (!entry.item || !entry.item.key) continue;
      // 每篇种子按自己所在库偏好解析冲突 DOI，避免把群组库条目错认成个人库副本
      const matchOpts = Number.isInteger(entry.item.libraryID)
        ? { libraryID: entry.item.libraryID }
        : undefined;
      const matchFn = paper => (index
        ? ZoteroGraphIdentity.match(paper, index, matchOpts)
        : { level: 'missing' });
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
    const coverageEl = document.getElementById('coverageFilter');
    return this.filterGraph(source, {
      status: document.getElementById('statusFilter').value,
      text: document.getElementById('searchInput').value.trim().toLowerCase(),
      minSim: Number(document.getElementById('minSim').value) / 100,
      from: Number(document.getElementById('yearFrom').value) || 0,
      to: Number(document.getElementById('yearTo').value) || ZoteroGraphYearMax,
      overview: this.state.scope === 'overview',
      coverage: coverageEl ? coverageEl.value : 'all'
    });
  },

  /**
   * 按筛选条件剪裁图（纯逻辑，不碰 DOM）。节点只受「收录状态 / 覆盖状态 / 标题 /
   * 年份」影响，「最小关联度」不隐藏节点；阈值作用于边权，只隐藏低权重连线。
   * 种子节点无条件保留，否则输入标题反而把中心文献筛没了。
   */
  filterGraph(source, opts) {
    const { status, text, minSim, from, to, overview, coverage } = opts;
    const nodes = source.nodes.filter(node => {
      if (!overview && node.relation === 'seed') return true;
      if (overview) {
        // 总览里所有节点都是库内条目，收录状态恒为 matched；无记录条目已在构建时
        // 按 hideUnfetched 隐藏（覆盖面板会报数），这里只剩「有记录 / 孤立」两个维度
        if (coverage === 'fetched' && node.fetched === false) return false;
        if (coverage === 'isolated' && !node.isolated) return false;
      }
      else {
        const level = node.local ? node.local.level : 'missing';
        if (status !== 'all' && level !== status) return false;
      }
      if (text && !String(node.title || '').toLowerCase().includes(text)) return false;
      // 年份条件一旦生效，年份未知的节点不参与（保留它们会让人以为筛选漏了）；
      // 两个框都是空时年份未知的节点照常显示。
      const yearActive = from > 0 || to < ZoteroGraphYearMax;
      const year = Number(node.year) || 0;
      if (yearActive) {
        if (!year) return false;
        if (from && year < from) return false;
        if (to < ZoteroGraphYearMax && year > to) return false;
      }
      return true;
    });
    const ids = new Set(nodes.map(node => node.id));
    const edges = source.edges.filter(edge =>
      ids.has(edge.source) && ids.has(edge.target) && (edge.sim || 0) >= minSim);
    return { nodes, edges };
  },

  /**
   * 筛选即时生效：下拉与按钮类控件 change 即重画；文本/日期/滑块防抖后重画。
   * 这样不会有「改了条件但图没动，以为坏了」的空档，也省掉一个「应用筛选」按钮。
   */
  bindFilterControls() {
    const status = document.getElementById('statusFilter');
    if (status) status.addEventListener('change', () => this.applyFilters());
    const coverage = document.getElementById('coverageFilter');
    if (coverage) coverage.addEventListener('change', () => this.applyFilters());
    for (const id of ['searchInput', 'yearFrom', 'yearTo']) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.addEventListener('input', () => {
        this.updateFilterControls();
        this.scheduleApplyFilters(180);
      });
    }
    const search = document.getElementById('searchInput');
    if (search) {
      search.addEventListener('keydown', evt => {
        if (evt.key !== 'Enter') return;
        evt.preventDefault();
        this.applyFilters();
      });
    }
    const minSim = document.getElementById('minSim');
    if (minSim) {
      minSim.addEventListener('input', event => {
        document.getElementById('minSimValue').textContent = event.target.value + '%';
        this.updateFilterControls();
        this.scheduleApplyFilters(160);
      });
    }
  },

  scheduleApplyFilters(delay) {
    if (this.state.filterTimer) clearTimeout(this.state.filterTimer);
    this.state.filterTimer = setTimeout(() => {
      this.state.filterTimer = null;
      this.applyFilters();
    }, delay == null ? 180 : delay);
  },

  hasActiveFilters() {
    const overview = this.state.scope === 'overview';
    const status = document.getElementById('statusFilter');
    const coverage = document.getElementById('coverageFilter');
    if (overview) {
      if (coverage && coverage.value !== 'all') return true;
    }
    else if (status && status.value !== 'all') {
      return true;
    }
    const search = document.getElementById('searchInput');
    if (search && search.value.trim()) return true;
    const minSim = document.getElementById('minSim');
    if (minSim && Number(minSim.value) > 0) return true;
    const from = document.getElementById('yearFrom');
    const to = document.getElementById('yearTo');
    return !!((from && from.value) || (to && to.value));
  },

  /** 「清除」只在确实有条件可清时可用，避免看起来能点却什么都不发生 */
  updateFilterControls() {
    const clear = document.getElementById('clearFilterBtn');
    if (clear) clear.disabled = !this.hasActiveFilters();
  },

  applyFilters() {
    if (this.state.filterTimer) {
      clearTimeout(this.state.filterTimer);
      this.state.filterTimer = null;
    }
    const graph = this.filteredGraph();
    if (!graph) return;
    this.render(graph);
    this.updateFilterControls();
    const suffix = this.hasActiveFilters() ? '（已筛选）' : '';
    this.setStatus('显示 ' + this.graphSummary(graph) + suffix);
  },

  /**
   * 「重排」：按当前筛选后的图从头排一遍（清掉固定节点）。
   * 不能用 rawGraph——那会把用户正在看的筛选结果整个丢掉；按钮和 R 键都走这里。
   */
  relayout() {
    if (!this.state.rawGraph) return;
    if (this.state.filterTimer) {
      clearTimeout(this.state.filterTimer);
      this.state.filterTimer = null;
    }
    const graph = this.filteredGraph() || this.state.graph || this.state.rawGraph;
    if (!graph) return;
    // 清掉切布局时留下的续算坐标，否则力导向会接着旧落点算，按 R 看不出变化
    this.state.layoutResume = null;
    this.render(graph);
    this.updateFilterControls();
    const suffix = this.hasActiveFilters() ? '（已筛选）' : '';
    this.setStatus('已重排 · ' + this.graphSummary(graph) + suffix);
  },

  clearFilters() {
    if (this.state.filterTimer) {
      clearTimeout(this.state.filterTimer);
      this.state.filterTimer = null;
    }
    document.getElementById('statusFilter').value = 'all';
    const coverage = document.getElementById('coverageFilter');
    if (coverage) coverage.value = 'all';
    document.getElementById('searchInput').value = '';
    document.getElementById('minSim').value = '0';
    document.getElementById('minSimValue').textContent = '0%';
    document.getElementById('yearFrom').value = '';
    document.getElementById('yearTo').value = '';
    this.updateFilterControls();
    if (this.state.rawGraph) {
      this.render(this.state.rawGraph);
      this.setStatus('已清除筛选 · ' + this.graphSummary(this.state.rawGraph));
    }
  },

  render(graph) {
    if (!graph) return;
    const banner = document.getElementById('canvasBanner');
    if (banner) banner.hidden = true;
    const svg = document.getElementById('graph');
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.classList.remove('zg-edge-lod');
    this.state.edgeLod = false;
    this.state.hoverId = null;
    this.state.labelHoverId = null;
    this.state.timelineCallouts = null;

    // 统一 viewport：所有边/节点都挂在其下，缩放平移只改这一层
    this.state.viewport = svgEl('g', { class: 'zg-viewport' });
    svg.appendChild(this.state.viewport);
    const viewport = this.state.viewport;

    // 先建好种子关联度查询表（透明度与悬停提示用），再交给布局引擎算碰撞：
    // 碰撞也要用真实节点半径；两者都只读图数据，不碰 DOM
    const { seedID, seedIDSet, simToSeed } = this.seedSimilarityMap(graph);
    this.state.simToSeed = simToSeed;
    this.state.seedID = seedID;
    this.state.seedIDSet = seedIDSet;

    const radii = new Map();
    for (const node of graph.nodes) radii.set(node.id, this.nodeRadius(node));
    this.state.radii = radii;

    let layout;
    try {
      layout = this.makeLayout(graph, radii);
    }
    catch (e) {
      // 引擎/依赖缺失不能只在日志里留一行：清空画布并在可见横幅写原因
      const message = String(e && e.message ? e.message : e);
      Zotero.debug('Zotero Graph Links UI: makeLayout failed: ' + message);
      this.setBannerError(this.friendlyErrorText(e, '布局没算出来，请关掉窗口重新打开再试'));
      return;
    }
    this.state.graph = graph;
    this.state.layout = layout;
    // 时间轴走独立的年表散点图绘制路径：不画边、不画箭头，轴/网格/关键标注由
    // paintTimelineChart() 按 layout.timeline 的几何画
    const chartMode = layout.mode === 'timeline';
    const isOverview = this.state.scope === 'overview';
    // 边数阈值：≤ 阈值默认显示全部边，> 阈值默认隐藏（用户手动勾选优先）。
    // 必须在建边层/节点之前定下来，paintEdges 与后续布局推进只读 state.edgesVisible。
    this.applyEdgeVisibility(layout, chartMode);
    // 布局落位后自动铺满视图；用户一旦自己缩放/平移就作废（见 cancelAutoFit）
    this.state.pendingFit = true;

    if (chartMode) {
      // 时间轴图是年表散点图，不画边、不建箭头层
      this.state.painter = null;
      this.state.arrows = null;
    }
    else {
      this.buildEdgeLayers(layout, isOverview);
    }

    this.buildNodeElements(layout, chartMode, isOverview, { seedIDSet, simToSeed });

    if (!chartMode) {
      // 方向箭头单独一层，挂在节点之后：只在选中某个节点时为它的边画。
      // 全局给每条边画箭头 = 300 个图元 + 满屏尖角，方向信息反而看不清；
      // 「顺着某篇看谁引了谁」才是需要方向的时刻。
      this.state.arrows = svgEl('g', { class: 'zg-arrows' });
      viewport.appendChild(this.state.arrows);
    }

    if (chartMode) this.paintTimelineChart(layout);
    this.applyLegend(layout);

    this.finishRender(graph, layout, { isOverview });
  },

  /** 渲染收尾：清上一轮力导向状态、启动布局循环（或直接铺满），并恢复选中/空态 */
  finishRender(graph, layout, { isOverview }) {
    if (this.state.timer) cancelAnimationFrame(this.state.timer);
    this.state.timer = null;
    this.state.layoutTick = null;
    // 新画布重排：上一轮力导向的「没收敛」提醒不再适用，先收起
    this.dismissToast('force-budget');
    // 新画布 = 新节点元素：旧的标签落盘记录作废，下一帧视图提交必须重写一次标签
    this.state.appliedLabelK = null;
    if (this.state.labelTimer) { clearTimeout(this.state.labelTimer); this.state.labelTimer = null; }

    if (layout.deterministic) {
      // 闭式解没有收敛过程：一次画完，直接铺满视图。
      // 绝不能进 rAF 循环 —— 那就等于在确定性布局里偷偷继续跑力导向。
      this.paintLayout(true);
      this.state.pendingFit = false;
      this.fitView();
    }
    else {
      this.startForceLoop(layout);
      this.resetView();
    }
    if (isOverview) this.drawOverviewEmpty(graph);
    if (this.state.selectedId && graph.nodes.some(n => n.id === this.state.selectedId)) {
      this.selectNode(this.state.selectedId);
    }
    else if (this.state.scope === 'overview') {
      // 总览没有起点，自动选数组第一个节点等于随机选中一篇；不预选，详情栏给引导语
      this.state.selectedId = null;
      this.showEmptyDetail('点击节点查看详情与关联路径。');
      this.updateActionButtons(null);
    }
    else if (graph.nodes.length) {
      this.selectNode(graph.nodes[0].id);
    }
    else {
      // 筛选后一个节点都不剩：清掉选中态，详情栏给空态，操作按钮回禁用，
      // 不能让「打开 / 导入 / 导出」对着上一张图继续生效
      this.state.selectedId = null;
      this.showEmptyDetail('当前筛选条件下没有符合条件的节点。');
      this.updateActionButtons(null);
    }
    this.refreshLabelVisibility();
  },

  /**
   * 建边图层：按类别各一条 <path>（相似/种子/高亮，总览再加引用与共被引），
   * 挂到 viewport 并登记到 state.painter。大图另建抽样预览边层（只存抽样表，
   * 几何由 paintPreviewEdges() 按节点当前坐标算，不在这里烘焙）。
   */
  buildEdgeLayers(layout, isOverview) {
    const viewport = this.state.viewport;
    // 边不再一条一个 <line>：300 节点是 1159 条边，每帧 4600 次属性写入 + 1159 个图元
    // 重绘，实测 62ms/帧（bench/COMPARISON.md）。改成按类别各画一条 <path>：
    // 每帧只有 2–3 次 d 写入，配色/虚线/非缩放描边仍由同一批 CSS 类决定。
    //
    // 总览多了两种边：库内引用（有方向，暖色实线）与共被引（虚线）。耦合沿用原来的
    // 相似边图层。种子视图的图层与配色一个不改。
    const seedEdges = layout.edges.filter(edge => edge.kind === 'seed');
    const citeEdges = isOverview ? layout.edges.filter(edge => edge.kind === 'cite') : [];
    const coEdges = isOverview ? layout.edges.filter(edge => edge.kind === 'cocitation') : [];
    const simEdges = layout.edges.filter(edge => (isOverview
      ? edge.kind === 'coupling'
      : edge.kind !== 'seed'));
    const edgeLayers = this.createEdgeLayers(isOverview);
    viewport.appendChild(edgeLayers.sim);
    if (edgeLayers.co) viewport.appendChild(edgeLayers.co);
    viewport.appendChild(edgeLayers.seed);
    if (edgeLayers.cite) viewport.appendChild(edgeLayers.cite);
    viewport.appendChild(edgeLayers.highlight);
    const preview = this.buildPreviewEdges(viewport, layout.edges || [], isOverview);
    if (preview) edgeLayers.preview = preview.preview;
    this.state.painter = {
      layers: edgeLayers,
      simEdges,
      seedEdges,
      citeEdges,
      coEdges,
      previewEdges: preview ? preview.sample : null,
      pathEdges: []
    };
  },

  /** 按类别建边图层 <path>：相似/种子/高亮，总览再加引用与共被引 */
  createEdgeLayers(isOverview) {
    const edgeLayers = {
      sim: svgEl('path', {
        class: 'zg-edge',
        fill: 'none',
        stroke: this.themeVar('--zg-edge', '#b3aa97'),
        'stroke-width': '1.5',
        'stroke-opacity': '0.7'
      }),
      seed: svgEl('path', {
        class: 'zg-edge seed',
        fill: 'none',
        stroke: this.themeVar('--zg-edge-seed', '#b5822b'),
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
    if (isOverview) {
      edgeLayers.cite = svgEl('path', {
        class: 'zg-edge cite',
        fill: 'none',
        stroke: this.themeVar('--zg-edge-cite', '#a94a26'),
        'stroke-width': '2',
        'stroke-opacity': '0.85'
      });
      edgeLayers.co = svgEl('path', {
        class: 'zg-edge cocitation',
        fill: 'none',
        stroke: this.themeVar('--zg-edge-co', '#6f5b86'),
        'stroke-width': '1.3',
        'stroke-opacity': '0.55'
      });
    }
    return edgeLayers;
  },

  /**
   * 大图抽样预览边（≤ ZoteroGraphEdgeLodMax 条）：只在连续手势期间显示。
   * 几何不能在这里烘焙：render 刚建好布局时节点还在螺旋初值上，之后物理会把它们搬走；
   * 烘焙下来缩放时就会在画布角上出现一簇和任何节点都不相连的“幽灵边”。
   * 这里只留抽样表，开 LOD 与布局推进时由 paintPreviewEdges() 按当前坐标重算。
   */
  buildPreviewEdges(viewport, allEdges, isOverview) {
    if (isOverview || allEdges.length <= ZoteroGraphEdgeLodMax) return null;
    const stride = Math.ceil(allEdges.length / ZoteroGraphEdgeLodMax);
    const sample = [];
    for (let i = 0; i < allEdges.length; i += stride) sample.push(allEdges[i]);
    const preview = svgEl('path', {
      class: 'zg-edge-preview',
      fill: 'none',
      stroke: this.themeVar('--zg-edge', '#b3aa97'),
      'stroke-width': '1.4',
      'stroke-opacity': '0.6'
    });
    viewport.appendChild(preview);
    return { preview, sample };
  },

  /**
   * 建节点元素组（圆点、标签、悬停提示与点击事件）并挂到 viewport。
   * 时间轴与普通节点共用同一套圆点/提示口径，只在半径来源与标签元素上有差异。
   */
  buildNodeElements(layout, chartMode, isOverview, { seedIDSet, simToSeed }) {
    const viewport = this.state.viewport;
    return layout.nodes.map(node => {
      const level = node.local ? node.local.level : 'missing';
      const group = svgEl('g', {
        class: 'zg-node ' + level
          + (chartMode ? ' zg-tl-mark' + (node.key ? ' key' : '')
            + (node.yearUnknown ? ' year-unknown' : '') : '')
          + (node.relation === 'seed' ? ' seed' : '')
          + (node.isolated ? ' isolated' : '')
          // 「从未抓取」在全库图里必须一眼可辨：灰环虚点，与孤立/疑似用不同节奏
          + (isOverview && node.fetched === false ? ' unfetched' : '')
      });
      group.addEventListener('click', () => {
        if (this.state.suppressClick) { this.state.suppressClick = false; return; }
        this.selectNode(node.id);
      });
      group.addEventListener('dblclick', () => {
        this.selectNode(node.id);
        this.openSelected();
      });
      if (!chartMode) {
        // 悬停任意节点都临时显示它的标签；总览另把与它直接相连的边画出来（离开即收）。
        // 平移/拖拽进行中不抢焦点，否则图动的时候标签/边跟着乱闪
        // 用冒泡的 mouseover/mouseout 而不是 mouseenter/mouseleave：后者在 SVG <g>
        // 上不能稳定触发（点在 <circle> 上，进不到组）。组内换目标不算离开。
        group.addEventListener('mouseover', evt => {
          if (evt.relatedTarget && group.contains(evt.relatedTarget)) return;
          if (this.state.drag) return;
          if (isOverview) this.setHoverNode(node.id);
          if (this.state.labelHoverId !== node.id) {
            this.state.labelHoverId = node.id;
            this.refreshLabelVisibility();
          }
        });
        group.addEventListener('mouseout', evt => {
          if (evt.relatedTarget && group.contains(evt.relatedTarget)) return;
          if (this.state.labelHoverId === node.id) {
            this.state.labelHoverId = null;
            this.refreshLabelVisibility();
          }
          if (isOverview && this.state.hoverId === node.id) this.setHoverNode(null);
        });
      }

      const style = this.nodeStyle(level);
      const r = this.nodeRadius(node);
      const opacity = this.nodeOpacity(node);
      node.r = r;
      const sim = seedIDSet.has(node.id) ? 1 : (simToSeed.get(node.id) || 0);
      // 标签排序依据（越小越优先）：种子/中心置顶，总览按度数，孤立点永不进预算
      if (isOverview) {
        node.labelRank = node.isolated ? Infinity
          : (node.id === this.state.overviewCenterId ? -1 : -(Number(node.degree) || 0));
      }
      else {
        node.labelRank = node.relation === 'seed' ? -1 : -sim;
      }
      const title = svgEl('title');
      title.textContent = this.nodeTooltip(node, sim, { isOverview, chartMode });
      let circle;
      if (chartMode) {
        // 时间轴散点：点半径由布局给（同图所有点同尺寸），不再用统一的节点 r；
        // node.r 仍保留语义半径，CSV/详情里的「节点半径」口径不变
        circle = this.makeNodeCircle(node.markRadius || r, style, opacity, level, '2 2');
        group.appendChild(circle);
        group.appendChild(title);
        viewport.appendChild(group);
        node.element = group;
        node.circle = circle;
        node.groupID = node.id;
        if (node.source) node.source.element = group;
        return group;
      }
      circle = this.makeNodeCircle(r, style, opacity, level, '4 3');
      const text = svgEl('text', {
        x: '0', y: String(r + 14), 'text-anchor': 'middle', 'font-size': '11',
        class: 'zg-label-hidden'
      });
      text.textContent = this.nodeLabel(node);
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
  },

  /**
   * 力导向的 rAF 循环：每帧步进并刷新布局，收敛或超出总览墙钟预算后收尾。
   * 确定性布局不进这里：闭式解一次画完，不偷偷续跑力导向。
   */
  startForceLoop(layout) {
    this.state.layoutBudgetStart = Date.now();
    this.state.layoutBudgetIterStart = layout.iterations || 0;
    let frames = 0;
    // 总览的力导向有墙钟预算（默认 3s）：alpha 从 1 衰到 0.02 恒定 277 轮，
    // 500 节点实测 11s 才停（bench/run-overview.mjs）。与其让画面抖十秒，
    // 不如在预算处停住并在面板上写明「没收敛」——不假装已经排好了。
    // 种子视图预算是 0，走原来的收敛判定，一个字节都不变。
    // 预算按「本轮续算」计时：截停后拖动/调参重新拉起循环会重置起点，
    // 续算不再受旧起点牵连；截停提示用固定 key 就地更新，不堆叠。
    const budgetMs = this.state.scope === 'overview'
      ? prefNum('overviewForceBudgetMs', 3000)
      : 0;
    const tick = () => {
      this.state.timer = null;
      frames++;
      // 拖节点时邻居要实时响应，力循环不能停
      layout.dragging = !!(this.state.drag && this.state.drag.type === 'node');
      // 每帧迭代数有上限（2–5 轮），再叠加 8ms 时间预算防止单帧卡死；
      // 超预算只影响帧被拆成几段，总步进序列不变，收敛结果仍是确定的。
      const step = ZoteroGraphForce.tick(
        layout,
        this.iterationsPerFrame(layout),
        prefNum('layoutFrameBudgetMs', 8)
      );
      // 位移为 0 的轮次不必重写 DOM（收敛尾声几乎都是 0）
      this.paintLayout(step.moved > 0 || layout.dragging);
      const converged = ZoteroGraphForce.shouldStop(layout);
      // 预算每帧按本轮起点现算：不能把截停标志留在闭包外——一旦置真，
      // 之后拖动/调参重新拉起循环会被永久判成「已截停」，一帧都跑不动
      const cutByBudget = !converged && !layout.dragging && budgetMs > 0
        && (Date.now() - this.state.layoutBudgetStart) > budgetMs;
      // 拖拽时不再强制续帧：按住不动会靠 quiet 判据停住调度（不空转）；
      // 指针再动时 wakeNodeDrag() 会重新拉起 tick。
      if (!converged && !cutByBudget) {
        this.state.timer = requestAnimationFrame(tick);
        return;
      }
      const elapsed = Date.now() - this.state.layoutBudgetStart;
      Zotero.debug('Zotero Graph Links UI: layout '
        + (cutByBudget ? 'cut by budget' : 'converged') + ' in ' + elapsed
        + 'ms, frames=' + frames + ', iterations=' + layout.iterations
        + ', nodes=' + layout.nodes.length + ', algorithm=' + layout.algorithm);
      if (cutByBudget) {
        this.showToast(this.textf('zg-overview-force-budget', {
          iterations: Math.max(0, (layout.iterations || 0)
            - (this.state.layoutBudgetIterStart || 0))
        }), { key: 'force-budget', kind: 'warn' });
      }
      // 布局落位后铺满视图一次：大图在 800×600 视图里按 100% 缩放着看不全。
      // 用户在布局过程中自己缩放过就不动它。
      if (this.state.pendingFit) {
        this.state.pendingFit = false;
        this.fitView();
      }
    };
    this.state.layoutTick = tick;
    tick();
  },

  showEmptyDetail(message) {
    const box = document.getElementById('detail');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    const h = document.createElement('h3');
    h.textContent = '文献详情';
    box.appendChild(h);
    const p = document.createElement('p');
    p.textContent = message || '点击节点查看关联路径与库内状态。';
    box.appendChild(p);
  },

  makeLayout(graph, radii) {
    const mode = this.state.layoutMode;
    const overview = this.state.scope === 'overview';
    if (mode === 'radial' || mode === 'timeline') {
      if (typeof ZoteroGraphLayoutModes === 'undefined') {
        Zotero.debug('Zotero Graph Links UI: modules/layout-modes.js not loaded');
        throw new Error('布局没能加载，请关掉窗口重新打开；仍不行请重装插件');
      }
      return ZoteroGraphLayoutModes.create(mode, {
        nodes: graph.nodes,
        edges: graph.edges,
        params: this.state.force,
        // 全库图没有种子，中心由构图阶段按「度数最大、并列取字典序」算好后传进来;
        // 不传就退回布局模块内部的度数兜底，绝不取数组第一个
        center: overview ? this.state.overviewCenterId : null,
        // 总览节点多、标签宽，弧长间距保留 62（节点统一半径 10 后仍给标签留空间）；
        // 小图（整圈放得下）整圈均分，三五篇别挤在一条弧上。
        // 种子视图这两个字段不传，布局模块走原常数，一个像素都不变。
        minArc: overview ? 62 : undefined,
        spread: overview ? 'even' : undefined
      });
    }
    if (typeof ZoteroGraphForce === 'undefined') {
      Zotero.debug('Zotero Graph Links UI: modules/force-layout.js not loaded');
      throw new Error('布局没能加载，请关掉窗口重新打开；仍不行请重装插件');
    }
    // 模型空间与受力尺度都由布局模块按节点数标定：800×600 只是 60 节点档的参考尺寸，
    // 300 个节点挤在同一个框（同一段弦长）里必然糊成一片 —— 那是画面问题，不是算法问题。
    // 力参数按引用传入：滑块改 state.force 立即生效，不必重建布局。
    const spec = {
      nodes: graph.nodes,
      edges: graph.edges,
      params: this.state.force,
      radii,
      algorithm: 'auto'
    };
    // 从确定性布局切回来时接着当前坐标算。用一次就清掉，否则「重排」也会被
    // 这份旧坐标钉住，用户按 R 看不出任何变化。
    if (this.state.layoutResume && this.state.layoutResume.length) {
      spec.positions = this.state.layoutResume;
      this.state.layoutResume = null;
    }
    if (overview) {
      // 总览换成专用受力档（modules/force-layout.js#OVERVIEW_DEFAULTS）：默认档在几百个
      // 节点时斥力远压过向心，会把整张图推到模型框边界、被硬夹取成矩形边框。
      // 总览的孤立节点也不钉死（不再用固定散点占满模型框），跟同一套力一起落到外围。
      spec.config = Object.assign({}, ZoteroGraphForce.OVERVIEW_DEFAULTS);
      // 力场各向同性，团近似方/圆；800×600 的 4:3 模型框会先撞上下两边。
      // 宽沿用 worldSize（scale 不变、受力标定不变），高取同宽成正方形。
      const world = ZoteroGraphForce.worldSize(graph.nodes.length);
      spec.width = world.width;
      spec.height = world.width;
    }
    else if (graph.nodes.length >= ZoteroGraphForce.LARGE_MIN_NODES) {
      // 大种子图也用专用受力档：默认 60 节点档在 200+ 节点时平衡尺寸撑满模型框，
      // 边界夹取会把节点压成直线；改档后团留在框内五到七成，小图手感不变。
      spec.config = Object.assign({}, ZoteroGraphForce.LARGE_DEFAULTS);
    }
    // 从确定性布局续算的坐标各在不同模型空间：先平移到力场中心再跑物理，
    // 否则整团偏在一侧，弱向心拉不回中心，扩展后顶到边墙堆成直线。
    if (spec.positions && spec.positions.length) {
      const world = ZoteroGraphForce.worldSize(graph.nodes.length);
      spec.positions = ZoteroGraphForce.centerPositions(
        spec.positions, spec.width || world.width, spec.height || world.height);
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

  /**
   * 所有节点统一半径（圆点）：库总览不再按连线数区分大小，文献图谱也不再按关联度
   * 区分大小。保留方法签名与节点.r，布局碰撞/命中/导出/详情仍按它取几何。
   */
  nodeRadius() {
    return ZoteroGraphNodeRadius;
  },

  /**
   * 文献图谱的节点透明度 = 与中心（种子）文献的关联度编码：关联度越高越不透明
   * （越明显），越低越透明。总览没有这个口径，全部不透明；种子恒为 1。
   * 实测种子边 0.35–0.85 线性映射到 [0.25, 1]：低于 0.35 或没有种子边同为 0.25。
   */
  nodeOpacity(node) {
    if (this.state.scope === 'overview') return 1;
    if (!node || node.relation === 'seed') return 1;
    const sim = this.state.simToSeed ? (this.state.simToSeed.get(node.id) || 0) : 0;
    return ZoteroGraphStyle.opacityFromSim(sim);
  },

  /**
   * 从边数据算种子关联度查询表：只读 graph，不碰 DOM。
   * 多种子时所有种子节点都参与，simToSeed 取「任一」种子边上的最大值；
   * seedID 取第一个种子，仅作单种子视图的展示锚点。
   */
  seedSimilarityMap(graph) {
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
    return { seedID, seedIDSet, simToSeed };
  },

  /**
   * 节点悬停提示（<title>）：总览没有关联度，报连线数与抓取状态；
   * 文献图谱报与种子的关联度；时间轴追加年份与关键节点标记。
   */
  nodeTooltip(node, sim, { isOverview, chartMode }) {
    let text = (node.title || '');
    if (isOverview) {
      text += ' · 连线数 ' + (node.degree || 0)
        + (node.fetched === false ? ' · 无记录' : '');
    }
    else {
      text += ' · 关联度 ' + (sim * 100).toFixed(1) + '%';
    }
    if (chartMode) {
      if (node.yearUnknown) text += ' · 年份未知';
      else if (node.year != null) text += ' · ' + node.year;
      if (node.key) text += ' · 关键节点';
    }
    return text;
  },

  /** 节点圆点：半径由调用方给，透明度 <1 才写属性，疑似条目用虚线描边 */
  makeNodeCircle(radius, style, opacity, level, dashArray) {
    const attrs = { r: String(radius), fill: style.fill, stroke: style.stroke };
    if (opacity < 1) attrs.opacity = opacity.toFixed(2);
    const circle = svgEl('circle', attrs);
    if (level === 'ambiguous') circle.setAttribute('stroke-dasharray', dashArray);
    return circle;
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
        fill: this.themeVar('--zg-node-ok', '#4f7f57'),
        stroke: this.themeVar('--zg-node-ok-stroke', '#2f5a38')
      };
    }
    if (level === 'ambiguous') {
      return {
        fill: this.themeVar('--zg-node-amb', '#c79a2e'),
        stroke: this.themeVar('--zg-node-amb-stroke', '#8f6c14')
      };
    }
    return {
      fill: this.themeVar('--zg-node-miss', '#9c968a'),
      stroke: this.themeVar('--zg-node-miss-stroke', '#6f6a5f')
    };
  },

  /** 标签截断：按词边界保留区分尾部（中文无空格则硬截），避免多条标签截成同一句 */
  shortLabel(title, max = 28) {
    const s = String(title || 'untitled').trim();
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(' ');
    const head = sp >= max * 0.6 ? cut.slice(0, sp) : cut;
    return head.replace(/[\s,;:.\-]+$/, '') + '…';
  },

  nodeLabel(node) {
    // 库内/疑似/未收录已经用节点颜色区分（图例也给了色块），标签里不再加 [库内]/[未] 后缀
    return this.shortLabel(node.title, 28) + (node.relation === 'seed' ? ' [种子]' : '');
  },

  /** 缩放档位 → 常显标签数：缩得越小越少，避免大图缩略时满屏文字噪点 */
  labelBudget(k, overview) {
    const tiers = overview
      ? [[0.9, 40], [0.6, 16], [0.35, 8], [0, 4]]
      : [[0.9, 30], [0.6, 14], [0.35, 8], [0, 4]];
    const zoom = Number(k) || 1;
    for (const [min, n] of tiers) if (zoom >= min) return n;
    return 4;
  },

  /** 按 labelRank 取预算内的节点 id（选中/悬停始终在内；孤立点不占名额） */
  pickLabeledNodes(nodes, { budget, alwaysIds } = {}) {
    const keep = new Set(alwaysIds || []);
    const limit = Math.max(0, Math.floor(Number(budget) || 0));
    const rankOf = n => (Number.isFinite(n.labelRank) ? n.labelRank : Infinity);
    const ranked = (nodes || []).slice().sort((a, b) => {
      const ra = rankOf(a), rb = rankOf(b);
      if (ra === rb) return 0;
      return ra < rb ? -1 : 1;
    });
    for (const n of ranked) {
      if (keep.size >= limit) break;
      if (!Number.isFinite(n.labelRank)) continue;
      keep.add(n.id);
    }
    return keep;
  },

  /** 按当前缩放档位与选中/悬停状态刷新哪些标签显示（只改变化的节点，避免整图重排） */
  refreshLabelVisibility() {
    const layout = this.state.layout;
    if (!layout || layout.mode === 'timeline') return;
    const overview = this.state.scope === 'overview';
    const k = this.state.view ? this.state.view.k : 1;
    const budget = this.labelBudget(k, overview);
    const always = [this.state.selectedId, this.state.hoverId, this.state.labelHoverId]
      .filter(Boolean);
    const keep = this.pickLabeledNodes(layout.nodes, { budget, alwaysIds: always });
    for (const n of layout.nodes) {
      if (!n.text) continue;
      const show = keep.has(n.id);
      if (n.labelShown === show) continue;
      n.labelShown = show;
      n.text.classList.toggle('zg-label-hidden', !show);
    }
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

  // 拖拽中的节点临时 pinned，tick() 跳过它；调整力参数时解除其余节点的固定，
  // 正在拖拽的节点除外（松手后由 releaseNodePin 解除，不再永久钉住）。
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
    // 调参/重热就是新一轮冷却的开始：即使循环正在跑（定时器非空）也要重置墙钟和
    // 轮次起点。否则连续拖滑块时 alpha 被反复托高、预算却从旧起点照扣，3 秒一到
    // 就被判成「跑了 N 百轮还没收敛」——实际是还没得到完整的冷却窗口
    this.state.layoutBudgetStart = Date.now();
    this.state.layoutBudgetIterStart = layout.iterations || 0;
    if (!this.state.timer) {
      this.state.timer = requestAnimationFrame(this.state.layoutTick);
    }
  },

  /**
   * 节点拖拽的加热：只托到低档 alpha，不拉到接近满值。
   * 每次指针移动调一次；布局若已经 quiet 停住，这里负责把调度拉起来。
   */
  wakeNodeDrag() {
    const layout = this.state.layout;
    if (!layout || !this.state.layoutTick || layout.deterministic) return;
    // 只托到低档 dragAlphaFloor 并给这一帧打脉冲；引擎在无脉冲的下一帧加速冷却，
    // 所以按住不动会很快安静，指针一动立刻续上
    ZoteroGraphForce.wakeDrag(layout);
    if (!this.state.timer) {
      this.state.layoutBudgetStart = Date.now();
      this.state.layoutBudgetIterStart = layout.iterations || 0;
      this.state.timer = requestAnimationFrame(this.state.layoutTick);
    }
  },

  /**
   * 拖拽结束：目标 alpha 归零（alphaTarget=0），不再把 alpha 拉回 0.55。
   * 若按住时已经 quiet 停住，释放后直接把 alpha 落到 alphaMin 当帧即静；
   * 若还在冷却中，继续让现有 tick 把低档 alpha 衰减到 alphaMin 后停止。
   */
  finishNodeDrag() {
    const layout = this.state.layout;
    if (!layout || layout.deterministic) return;
    layout.dragging = false;
    layout.alphaTarget = 0;
    // 松手即开始新一轮冷却计时：拖了多久都只算拖拽期间，不能一松手就被
    // 拖拽前/拖动期间的旧墙钟起点立刻截停
    this.state.layoutBudgetStart = Date.now();
    this.state.layoutBudgetIterStart = layout.iterations || 0;
    if (layout.quiet >= layout.config.quietRounds) {
      layout.alpha = Math.min(layout.alpha, layout.config.alphaMin);
      return;
    }
    if (layout.alpha > layout.config.alphaMin && this.state.timer == null && this.state.layoutTick) {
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
   * 演化过去的。只有用户自己点「重排」（或按 R）才回到无初值重排。
   */
  setLayoutMode(mode) {
    if (!ZoteroGraphLayoutModes || !ZoteroGraphLayoutModes.isKnownMode(mode)) return;
    if (mode === this.state.layoutMode) return;
    this.state.layoutResume = this.snapshotPositions();
    this.state.layoutMode = mode;
    this.state.layoutModeTouched = true;
    // 下拉框跟着状态走：程序里改模式（验证脚本、以后可能有的工具栏按钮）时，
    // 控件不能停在旧值上，否则「状态栏说时间轴、下拉框说放射状」自相矛盾
    const select = document.getElementById('layoutMode');
    if (select && select.value !== mode) select.value = mode;
    this.applyLayoutModeUi();
    // 用当前正在显示的图（可能是筛选后的）重排，不回头去读原始图，筛选条件才能保住
    const graph = this.state.graph || this.state.rawGraph;
    if (!graph) return;
    this.render(graph);
    const key = mode === 'force' ? 'zg-layout-status-force'
      : (mode === 'radial'
        ? (this.state.scope === 'overview' ? 'zg-layout-status-radial-overview' : 'zg-layout-status-radial')
        : 'zg-layout-status-timeline');
    const label = this.text(key) || mode;
    this.setStatus(label + ' · ' + this.graphSummary(graph));
  },

  /** 当前落点，用于切回力导向时续算。带 pinned 一起给（拖拽中的临时固定）；松手已解除 */
  snapshotPositions() {
    const layout = this.state.layout;
    if (!layout || !layout.nodes || !layout.nodes.length) return null;
    return layout.nodes.map(n => ({ id: n.id, x: n.x, y: n.y, pinned: !!n.pinned }));
  },

  /**
   * 确定性布局下力参数没有意义：整行隐藏，而不是留在那里压暗占一行高度。
   * 控件同步 disabled 保持状态一致；再给 .zg-app 换行模板，画布把这一行的高度收回来。
   */
  applyLayoutModeUi() {
    const deterministic = this.state.layoutMode !== 'force';
    for (const id of ['repulsion', 'attraction', 'linkDistance', 'resetForces']) {
      const el = document.getElementById(id);
      if (el) el.disabled = deterministic;
    }
    const app = document.querySelector('.zg-app');
    if (app) app.classList.toggle('zg-no-forces', deterministic);
    for (const id of ['repulsionValue', 'attractionValue', 'linkDistanceValue']) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('zg-force-value-disabled', deterministic);
    }
    const hint = document.getElementById('forceHint');
    if (hint) {
      const key = deterministic ? 'zg-force-disabled-hint' : 'zg-force-hint';
      hint.textContent = this.text(key) || key;
    }
    this.applyForcePanelUi();
  },

  /**
   * 总览焦点边：鼠标悬停某个节点优先，离开后回到选中节点的邻边；两者都没有就不画边。
   * 这里只记状态并重算「与焦点直接相连的边」，实际绘制仍走 paintEdges 的分层 path。
   */
  setHoverNode(id) {
    if (this.state.scope !== 'overview') return;
    if (this.state.hoverId === id) return;
    this.state.hoverId = id;
    this.updateFocusEdges();
  },

  /**
   * 重算焦点节点的相邻边（按类型分组缓存到 painter.focus）。
   * 边几何不复制：缓存的 layout 边持有 a/b 节点引用，力导向每帧更新坐标后
   * paintEdges 直接拿最新坐标重拼 d。焦点节点不在当前图（被筛选掉）时为空集。
   */
  updateFocusEdges() {
    const painter = this.state.painter;
    const layout = this.state.layout;
    if (!painter || !layout) return;
    const focusId = this.state.hoverId || this.state.selectedId;
    const sets = { coupling: [], cite: [], cocitation: [] };
    let exists = false;
    if (focusId) {
      for (const node of layout.nodes) {
        if (node.id === focusId) { exists = true; break; }
      }
    }
    if (exists) {
      for (const edge of layout.edges) {
        if (edge.source !== focusId && edge.target !== focusId) continue;
        if (edge.kind === 'cite') sets.cite.push(edge);
        else if (edge.kind === 'cocitation') sets.cocitation.push(edge);
        else sets.coupling.push(edge);
      }
    }
    painter.focus = sets;
    this.paintEdges();
  },

  /**
   * 大图连续手势期间切换边 LOD：全量边层隐藏，改画抽样预览边（≤ ZoteroGraphEdgeLodMax 条）。
   * 预览边的几何每次开启时按节点当前坐标重算——render 阶段的初值坐标还不是最终位置。
   */
  setEdgeLod(on) {
    const painter = this.state.painter;
    if (!painter || !painter.layers || !painter.layers.preview) return;
    this.state.edgeLod = !!on;
    const svg = document.getElementById('graph');
    if (svg) svg.classList.toggle('zg-edge-lod', !!on);
    if (on) this.paintPreviewEdges();
  },

  /** 按当前节点坐标重写抽样预览边的 d（只在 LOD 显示时调用/刷新） */
  paintPreviewEdges() {
    const painter = this.state.painter;
    if (!painter || !painter.layers || !painter.layers.preview || !painter.previewEdges) return;
    // 手动/阈值隐藏全部边时，手势期间也不能把抽样预览边放出来
    if (this.state.edgesVisible === false) {
      painter.layers.preview.setAttribute('d', '');
      return;
    }
    painter.layers.preview.setAttribute('d', this.edgePath(painter.previewEdges));
  },

  // ---- 视图变换与交互 ----
  // 连线粗细/透明度随缩放比例动态调整：缩小视图时变细变淡，避免密集连线杂乱；
  // 放大视图时轻微加粗但设上限，防止遮住节点。连线只有 5 条 path，保留
  // non-scaling-stroke，这里写入的 stroke-width 即屏幕像素值。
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

  /**
   * 标签字号与节点描边按当前 k 反向缩放：标签屏幕字号恒为 11px，节点圆描边屏幕宽度
   * 恒为 CSS 里写的档位（2 / 4 / 2.5 …）。
   *
   * 为什么描边不用 vector-effect: non-scaling-stroke：600 个圆逐个在绘制时算屏幕描边，
   * 比 5 条边的 path 贵得多；改成把 1/k 写进 SVG 根上的 --zg-stroke-scale，style.css
   * 里各档描边宽度都乘它 —— 屏幕宽度一样，但只触发一次样式重算。
   *
   * 为什么单独成函数：一次要写 600 个 <text> 的 font-size/y 并触发整棵文本重排，
   * 是滚轮缩放卡顿的大头；连续缩放期间由 applyView 节流调用（见 ZoteroGraphLabelThrottleMs）。
   */
  applyLabelScale(k) {
    if (this.state.labelTimer) {
      clearTimeout(this.state.labelTimer);
      this.state.labelTimer = null;
    }
    if (this.state.appliedLabelK === k) return;
    this.state.appliedLabelK = k;
    const svg = document.getElementById('graph');
    if (svg) svg.style.setProperty('--zg-stroke-scale', (1 / k).toFixed(4));
    if (!this.state.layout) return;
    for (const n of this.state.layout.nodes) {
      if (!n.text) continue;
      const fs = 11 / k;
      n.text.setAttribute('font-size', fs.toFixed(2));
      n.text.setAttribute('y', String((n.r || this.nodeRadius(n)) + fs + 3));
    }
    this.refreshLabelVisibility();
  },

  applyView() {
    const v = this.state.view;
    if (this.state.viewport) {
      this.state.viewport.setAttribute('transform',
        'translate(' + v.x + ',' + v.y + ') scale(' + v.k + ')');
    }
    const zoomValue = document.getElementById('zoomValue');
    if (zoomValue) zoomValue.textContent = Math.round(v.k * 100) + '%';
    // 平移（k 不变）只改 transform，标签和描边一个字节都不重写
    if (this.state.appliedLabelK !== v.k) {
      if (this.state.zooming) {
        // 连续缩放期间节流：距上次落盘不足 ZoteroGraphLabelThrottleMs 就推迟到窗口末尾补一次，
        // 手势不停就一直不写，手势停下后一次写准
        const wait = ZoteroGraphLabelThrottleMs - (Date.now() - this.state.labelAt);
        if (wait > 0) {
          if (!this.state.labelTimer) {
            this.state.labelTimer = setTimeout(() => {
              this.state.labelTimer = null;
              this.applyLabelScale(this.state.view.k);
              this.state.labelAt = Date.now();
            }, wait);
          }
        } else {
          this.applyLabelScale(v.k);
          this.state.labelAt = Date.now();
        }
      } else {
        this.applyLabelScale(v.k);
      }
    }
    this.refreshEdgeStyles();
  },

  /**
   * 视图提交合帧：一帧内连发多次 setView（滚轮洪泛、触控板、拖拽 mousemove）只落一次 DOM。
   * state.view 是同步更新的，svgPoint 走 <svg> 自身的 CTM（不含 viewport 组 transform），
   * 所以下一帧的坐标换算不会用到过期视图。
   */
  scheduleView() {
    if (this.state.viewRaf != null) return;
    this.state.viewRaf = requestAnimationFrame(() => {
      this.state.viewRaf = null;
      this.applyView();
    });
  },

  setView(x, y, k) {
    this.state.view.x = x;
    this.state.view.y = y;
    // 下限 0.05 而不是 0.25：时间轴/放射状的大图适应视图时可能要缩到 0.3 以下，
    // 夹在 0.25 会让「适应视图」失效、图露出视口外。手动缩放的下限仍在 zoomAt 里管。
    this.state.view.k = Math.max(0.05, Math.min(6, k));
    this.scheduleView();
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
    // 时间轴图没有 painter（不画边），但同样要把点组写到各自坐标上
    if (!layout) return;
    if (moved !== false) this.paintEdges();
    // 拖拽节点时布局仍在推进：LOD 预览边跟着当前坐标刷新，停手前就不会落后于节点
    if (this.state.edgeLod && moved !== false) this.paintPreviewEdges();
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
    const full = this.state.edgesVisible !== false;
    if (this.state.scope === 'overview') {
      // 边数超过阈值时默认一条边都不写（全量 2900+ 段路径的光栅化和重绘是缩放/首屏卡顿的大头），
      // 只有焦点节点（悬停或选中）的相邻边按类型落到各自图层，离开/取消即清空；
      // 边数 ≤ 阈值或用户勾选「显示连线」时直接画全量三类边，悬停不再需要换层。
      if (full) {
        painter.layers.sim.setAttribute('d', this.edgePath(painter.simEdges));
        painter.layers.seed.setAttribute('d', '');
        if (painter.layers.cite) painter.layers.cite.setAttribute('d', this.edgePath(painter.citeEdges));
        if (painter.layers.co) painter.layers.co.setAttribute('d', this.edgePath(painter.coEdges));
      }
      else {
        const focus = painter.focus || {};
        painter.layers.sim.setAttribute('d', this.edgePath(focus.coupling));
        painter.layers.seed.setAttribute('d', '');
        if (painter.layers.cite) painter.layers.cite.setAttribute('d', this.edgePath(focus.cite));
        if (painter.layers.co) painter.layers.co.setAttribute('d', this.edgePath(focus.cocitation));
      }
      painter.layers.highlight.setAttribute('d', this.edgePath(painter.pathEdges));
      return;
    }
    if (full) {
      painter.layers.sim.setAttribute('d', this.edgePath(painter.simEdges));
      painter.layers.seed.setAttribute('d', this.edgePath(painter.seedEdges));
      if (painter.layers.cite) painter.layers.cite.setAttribute('d', this.edgePath(painter.citeEdges));
      if (painter.layers.co) painter.layers.co.setAttribute('d', this.edgePath(painter.coEdges));
    }
    else {
      // 隐藏全部连线：清空基础边层，只保留选中路径的绿色高亮（交互反馈，不是全量边）
      painter.layers.sim.setAttribute('d', '');
      painter.layers.seed.setAttribute('d', '');
      if (painter.layers.cite) painter.layers.cite.setAttribute('d', '');
      if (painter.layers.co) painter.layers.co.setAttribute('d', '');
    }
    painter.layers.highlight.setAttribute('d', this.edgePath(painter.pathEdges));
  },

  /**
   * 为选中节点的引用边画方向箭头。
   *
   * 引用边是**有方向**的（source 引用 target），但全局画箭头的代价是每条边一个图元，
   * 300 条边就是一屏尖角。这里只在选中时为该节点的边画，并把命中/未命中的方向分开：
   * 指向该节点的（别人引它）与指出去的（它引别人）在详情里也有文字说明。
   */
  paintArrows(nodeId) {
    const layer = this.state.arrows;
    if (!layer) return;
    while (layer.firstChild) layer.removeChild(layer.firstChild);
    if (!nodeId || this.state.scope !== 'overview') return;
    const layout = this.state.layout;
    if (!layout) return;
    const byId = new Map();
    for (const node of layout.nodes) byId.set(node.id, node);
    const color = this.themeVar('--zg-edge-cite', '#a94a26');
    for (const edge of layout.edges) {
      if (edge.kind !== 'cite') continue;
      if (edge.source !== nodeId && edge.target !== nodeId) continue;
      const a = byId.get(edge.source);
      const b = byId.get(edge.target);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      // 落在边的 62% 处：避开两端的节点圆与标签
      const cx = a.x + dx * 0.62;
      const cy = a.y + dy * 0.62;
      const size = 7;
      const bx = -ux;
      const by = -uy;
      const nx = -uy;
      const ny = ux;
      const path = svgEl('path', {
        class: 'zg-arrow',
        d: 'M' + cx.toFixed(2) + ' ' + cy.toFixed(2)
          + 'l' + (bx * size + nx * size * 0.55).toFixed(2) + ' ' + (by * size + ny * size * 0.55).toFixed(2)
          + 'l' + (nx * size * -1.1).toFixed(2) + ' ' + (ny * size * -1.1).toFixed(2)
          + 'z',
        fill: color,
        'fill-opacity': '0.9'
      });
      layer.appendChild(path);
    }
  },

  /**
   * 时间轴图（年表散点图）。几何全部来自 layout.timeline：
   * - 背景层（轴、刻度、网格、未知年份附录）插到所有点之前；
   * - 关键节点标注与引线挂最上层（点之上），选中时由 selectNode() 同步高亮。
   *
   * 这里不做任何年份/坐标计算，也不做关键节点判定 —— 那些都在 layout-modes.timeline。
   * 文字不反向缩放（图表字号随缩放走）：fitView 后仍是可读的图表字号，放大更清楚。
   */
  paintTimelineChart(layout) {
    const tl = layout && layout.timeline;
    const viewport = this.state.viewport;
    if (!tl || !viewport) return;
    const chart = svgEl('g', { class: 'zg-tl-chart' });

    for (const tick of tl.ticks) {
      if (tick.labeled) {
        chart.appendChild(svgEl('line', {
          class: 'zg-tl-grid',
          x1: tick.x.toFixed(2), y1: tl.plot.top.toFixed(2),
          x2: tick.x.toFixed(2), y2: tl.axisY.toFixed(2)
        }));
      }
      chart.appendChild(svgEl('line', {
        class: 'zg-tl-tick' + (tick.labeled ? ' major' : ''),
        x1: tick.x.toFixed(2), y1: tl.axisY.toFixed(2),
        x2: tick.x.toFixed(2), y2: (tl.axisY + (tick.labeled ? 5 : 3)).toFixed(2)
      }));
      if (tick.labeled) {
        const label = svgEl('text', {
          class: 'zg-tl-tick-label',
          x: tick.x.toFixed(2), y: (tl.axisY + 17).toFixed(2),
          'text-anchor': 'middle'
        });
        label.textContent = String(tick.year);
        chart.appendChild(label);
      }
    }
    // 轴线盖在网格线之上，收住网格底端
    chart.appendChild(svgEl('line', {
      class: 'zg-tl-axis',
      x1: tl.plot.left.toFixed(2), y1: tl.axisY.toFixed(2),
      x2: tl.plot.right.toFixed(2), y2: tl.axisY.toFixed(2)
    }));
    // 纵轴说明：同一年从下往上堆，点数即该年文献数（没有数值刻度，只能靠一句话说明）
    if (tl.caption) {
      const note = svgEl('text', {
        class: 'zg-tl-axis-note',
        x: tl.caption.x.toFixed(2), y: tl.caption.y.toFixed(2)
      });
      note.textContent = this.text('zg-timeline-axis-note')
        || '纵轴：同一年从下往上堆，每点 1 篇，堆得越高该年文献越多';
      chart.appendChild(note);
    }

    if (tl.unknown) {
      const u = tl.unknown;
      chart.appendChild(svgEl('rect', {
        class: 'zg-tl-unknown-panel',
        x: u.x.toFixed(2), y: u.y.toFixed(2),
        width: u.width.toFixed(2), height: u.height.toFixed(2), rx: '8'
      }));
      const title = svgEl('text', {
        class: 'zg-tl-unknown-title',
        x: u.titleX.toFixed(2), y: u.titleY.toFixed(2)
      });
      title.textContent = this.textf('zg-timeline-unknown-count', { count: u.count })
        || ((this.text('zg-timeline-unknown') || '年份未知') + ' · ' + u.count);
      chart.appendChild(title);
    }
    viewport.insertBefore(chart, viewport.firstChild);

    // 引线与标签分层画：所有引线在下、标签（带纸底）在上。
    // 旧版逐个 callout 画「引线 + 标签」，后面那组的引线会从前面标签的文字上划过去；
    // 分层后跨行引线最多伸到标签纸底边缘就被遮住，不再切字。
    const callouts = svgEl('g', { class: 'zg-tl-callouts' });
    const leaderLayer = svgEl('g', { class: 'zg-tl-leaders' });
    const labelLayer = svgEl('g', { class: 'zg-tl-labels' });
    const map = new Map();
    for (const callout of tl.callouts) {
      leaderLayer.appendChild(svgEl('line', {
        class: 'zg-tl-leader',
        x1: callout.leader.x1.toFixed(2), y1: callout.leader.y1.toFixed(2),
        x2: callout.leader.x2.toFixed(2), y2: callout.leader.y2.toFixed(2)
      }));
      const group = svgEl('g', { class: 'zg-tl-callout' });
      // 纸底色块垫在文字下：压住穿过的网格线与引线，深浅主题都取 --zg-bg
      group.appendChild(svgEl('rect', {
        class: 'zg-tl-label-bg',
        x: (callout.x - callout.width / 2 + 2).toFixed(2),
        y: (callout.y - 13).toFixed(2),
        width: Math.max(0, callout.width - 4).toFixed(2),
        height: '17',
        rx: '3'
      }));
      const label = svgEl('text', {
        class: 'zg-tl-label',
        x: callout.x.toFixed(2), y: callout.y.toFixed(2),
        'text-anchor': 'middle'
      });
      label.textContent = callout.label;
      group.appendChild(label);
      labelLayer.appendChild(group);
      map.set(callout.id, group);
    }
    callouts.appendChild(leaderLayer);
    callouts.appendChild(labelLayer);
    viewport.appendChild(callouts);
    this.state.timelineCallouts = map;
  },

  /**
   * 图例随布局模式切换：
   * - 孤立项只在放射状/总览里出现孤立节点时显示（时间轴下「孤立」不是观察维度）；
   * - 文献图谱的种子图例写「节点大小统一 · 透明度表示与种子关联度」，总览与时间轴下隐藏；
   *   时间轴另显示「点 = 1 篇 + 关键节点标注」说明。
   */
  applyLegend(layout) {
    const overview = this.state.scope === 'overview';
    const timeline = !!(layout && layout.mode === 'timeline');
    const item = document.querySelector('.zg-legend-isolated');
    if (item) {
      const show = !!(layout && layout.nodes && layout.nodes.some(n => n.isolated)
        && (overview || layout.mode === 'radial'));
      item.hidden = !show;
    }
    const seedLegend = document.querySelector('.zg-legend-seed');
    if (seedLegend) seedLegend.hidden = overview || timeline;
    const tlLegend = document.querySelector('.zg-legend-timeline');
    if (tlLegend) tlLegend.hidden = !timeline;
  },

  /** 一批线段合成一条 path 的 d：两点坐标各保留 2 位小数（0.005px，肉眼不可见） */
  edgePath(edges) {
    if (!edges || !edges.length) return '';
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
    // 时间轴图不允许拖动节点：位置是年份编码，不能手动改
    if (this.state.layout && this.state.layout.mode === 'timeline') return;
    // 模型空间随节点数放大，拖拽的墙也得跟着走，否则大图只能拖左上角一小块；
    // 拖拽落点同样按节点占位（半径/描边/标签）内缩，不能让手动拖的节点把标签拖出模型框
    const width = this.state.layout ? this.state.layout.width : 800;
    const height = this.state.layout ? this.state.layout.height : 600;
    // 确定性布局（放射状）自己的 config 只有 alphaMin/quietRounds，不带上力导向的
    // margin/strokePad 等几何参数；直接读 cfg.marginX 会得到 undefined，夹取算成 NaN
    // 把节点坐标写成 NaN（整个圆从画布上消失）。必须并上 DEFAULTS 再读。
    const cfg = Object.assign({}, ZoteroGraphForce.DEFAULTS,
      (this.state.layout && this.state.layout.config) || {});
    const extent = ZoteroGraphForce.nodeExtents(node, cfg);
    const minX = cfg.marginX + extent.half;
    const maxX = width - cfg.marginX - extent.half;
    const minY = cfg.marginY + extent.top;
    const maxY = height - cfg.marginY - extent.bottom;
    node.x = minX > maxX ? width / 2 : Math.max(minX, Math.min(maxX, modelX));
    node.y = minY > maxY ? height / 2 : Math.max(minY, Math.min(maxY, modelY));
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
    // 拖拽节点时保持低而稳定的 alpha：邻居按当前力参数持续响应，但不再每次移动拉满
    this.wakeNodeDrag();
  },

  /**
   * 解除节点的临时固定：拖拽或键盘移动结束后调用，节点重新参与力布局，
   * 拖别的节点时也会跟着受力响应（修复「拖过一次就永久固定」）。
   */
  releaseNodePin(node) {
    if (!node) return;
    node.pinned = false;
    node.fx = null;
    node.fy = null;
    node.vx = 0;
    node.vy = 0;
  },

  /** 拖拽抓取态：节点提到最上层（记下原位，松手恢复），加抓取样式类 */
  beginNodeDrag(node) {
    if (!node || !node.element || !node.element.parentNode) return;
    const parent = node.element.parentNode;
    node.element.__zgDragHome = {
      parent,
      next: node.element.nextSibling,
      raised: false
    };
    if (node.element.parentNode.lastChild !== node.element) {
      parent.appendChild(node.element);
      node.element.__zgDragHome.raised = true;
    }
    node.element.classList.add('zg-node-dragging');
    node.element.style.cursor = 'grabbing';
    const svg = document.getElementById('graph');
    if (svg) svg.classList.add('zg-dragging-node');
  },

  endNodeDrag(node) {
    if (!node || !node.element) return;
    node.element.classList.remove('zg-node-dragging');
    node.element.style.cursor = '';
    const home = node.element.__zgDragHome;
    if (home && home.parent && home.raised) {
      // 恢复原 DOM 顺序：节点上的 click/键盘顺序不应因一次拖拽改变
      if (home.next && home.next.parentNode === home.parent) {
        home.parent.insertBefore(node.element, home.next);
      }
      else {
        home.parent.appendChild(node.element);
      }
    }
    if (node.element) node.element.__zgDragHome = null;
    const svg = document.getElementById('graph');
    if (svg) svg.classList.remove('zg-dragging-node');
  },

  bindGraphEvents() {
    const svg = document.getElementById('graph');
    if (!svg || this.state.eventsBound) return;
    this.state.eventsBound = true;

    const UI = this;
    svg.addEventListener('mousedown', function (evt) { UI.beginCanvasDrag(evt); }, true);
    window.addEventListener('mousemove', function (evt) { UI.onCanvasPointerMove(evt); }, true);
    window.addEventListener('mouseup', function () { UI.onCanvasPointerUp(); }, true);
    svg.addEventListener('wheel', function (evt) { UI.onCanvasWheel(evt); }, { passive: false });
    window.addEventListener('keydown', function (evt) { UI.onGraphKeyDown(evt); }, true);
  },

  /** 画布按下：左键起手。时间轴只平移（点的位置是年份编码）；按住节点进入抓取态 */
  beginCanvasDrag(evt) {
    if (evt.button !== 0) return;
    this.cancelAutoFit();
    const p = this.svgPoint(evt);
    const chart = !!(this.state.layout && this.state.layout.mode === 'timeline');
    const node = chart ? null : this.nodeAtSvgPoint(p);
    this.state.drag = node
      ? { type: 'node', node, start: p, moved: false }
      : { type: 'pan', start: p, moved: false };
    document.getElementById('graph').classList.add('zg-panning');
    // 按住节点即刻进入抓取态（提到最上层 + 光标反馈）；按住不动本身不启动物理
    if (node) this.beginNodeDrag(node);
  },

  /** 指针移动：真拖过 3px 才切边 LOD；平移跟手、拖节点写临时坐标 */
  onCanvasPointerMove(evt) {
    const drag = this.state.drag;
    if (!drag) return;
    const p = this.svgPoint(evt);
    const dx = p.x - drag.start.x;
    const dy = p.y - drag.start.y;
    if (Math.hypot(dx, dy) > 3) {
      // 真拖起来了才切边 LOD：单击选中不该白白多付一次全量边重绘
      if (!drag.moved) { drag.moved = true; this.setEdgeLod(true); }
    }
    if (drag.type === 'pan') {
      this.pan(dx, dy);
      drag.start = p;
    }
    else if (drag.type === 'node') {
      const v = this.state.view;
      this.moveNode(drag.node, (p.x - v.x) / v.k, (p.y - v.y) / v.k);
    }
  },

  /** 松手：拖过的节点解除临时固定、回到力布局；未拖动的节点按单击选中处理 */
  onCanvasPointerUp() {
    const drag = this.state.drag;
    this.state.drag = null;
    document.getElementById('graph').classList.remove('zg-panning');
    // 滚轮手势还没停就交给 zoomTimer 收尾，别提前把全量边放出来
    if (drag && drag.moved && !this.state.zooming) this.setEdgeLod(false);
    if (drag && drag.moved) {
      this.state.suppressClick = true;
      setTimeout(() => { this.state.suppressClick = false; }, 0);
    }
    if (!drag || drag.type !== 'node') return;
    this.endNodeDrag(drag.node);
    this.state.suppressClick = true;
    setTimeout(() => { this.state.suppressClick = false; }, 0);
    if (drag.moved) {
      // 松手解除临时固定并轻度加热：拖过的节点回到力布局里继续受力，
      // 再拖别的节点时它会跟着响应，而不是停在落点不动
      this.releaseNodePin(drag.node);
      this.finishNodeDrag();
      this.reheat(0.25);
    }
    else {
      this.finishNodeDrag();
      this.selectNode(drag.node.id);
    }
  },

  /** 滚轮缩放：连续手势期间开 LOD 与标签节流，停手 160ms 后把最终 k 精确落盘一次 */
  onCanvasWheel(evt) {
    evt.preventDefault();
    this.cancelAutoFit();
    const p = this.svgPoint(evt);
    this.state.zooming = true;
    this.setEdgeLod(true);
    if (this.state.zoomTimer) clearTimeout(this.state.zoomTimer);
    this.state.zoomTimer = setTimeout(() => {
      this.state.zoomTimer = null;
      this.state.zooming = false;
      this.applyLabelScale(this.state.view.k);
      if (!this.state.drag) this.setEdgeLod(false);
    }, 160);
    this.zoomAt(evt.deltaY < 0 ? 1.12 : 1 / 1.12, p.x, p.y);
  },

  /**
   * 键盘快捷键：缩放/适应/重排/N·P 轮选节点/方向键平移（Shift+方向键移动选中节点）。
   * Tab 不再拦截：焦点落在画布上时 Tab 照常走向下一个控件，键盘用户才出得了画布。
   */
  onGraphKeyDown(evt) {
    const target = evt.target || null;
    const tag = (target && target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea'
      || tag === 'button' || tag === 'a' || tag === 'summary'
      || (target && target.isContentEditable)) return;
    const key = evt.key;
    if (key === '+' || key === '=') { this.cancelAutoFit(); this.zoomCenter(1.2); evt.preventDefault(); }
    else if (key === '-' || key === '_') { this.cancelAutoFit(); this.zoomCenter(1 / 1.2); evt.preventDefault(); }
    else if (key === '0') { this.cancelAutoFit(); this.resetView(); evt.preventDefault(); }
    else if (key === 'f' || key === 'F') { this.cancelAutoFit(); this.fitView(); evt.preventDefault(); }
    else if (key === 'r' || key === 'R') { this.relayout(); evt.preventDefault(); }
    else if (key === 'n' || key === 'N' || key === 'p' || key === 'P') {
      const dir = (key === 'p' || key === 'P') ? -1 : 1;
      if (this.cycleSelectedNode(dir)) evt.preventDefault();
    }
    else if (key.indexOf('Arrow') === 0) {
      evt.preventDefault();
      const step = 24;
      const d = {
        ArrowLeft: [-step, 0], ArrowRight: [step, 0],
        ArrowUp: [0, -step], ArrowDown: [0, step]
      }[key];
      if (evt.shiftKey && this.state.selectedId && this.state.layout
        && this.state.layout.mode !== 'timeline') {
        const n = this.state.layout.nodes.find(x => x.id === this.state.selectedId);
        const v = this.state.view;
        if (n) {
          this.moveNode(n, n.x + d[0] / v.k, n.y + d[1] / v.k);
          this.releaseNodePin(n);
          this.reheat(0.25);
        }
      }
      else this.pan(d[0], d[1]);
    }
  },

  /** 键盘切换选中：按当前布局顺序取上一个/下一个节点并居中，无节点返回 false */
  cycleSelectedNode(dir) {
    const nodes = this.state.layout ? this.state.layout.nodes : [];
    if (!nodes.length) return false;
    let idx = nodes.findIndex(n => n.id === this.state.selectedId);
    idx = (idx + (dir < 0 ? -1 : 1) + nodes.length) % nodes.length;
    this.selectNode(nodes[idx].id);
    const n = nodes[idx], v = this.state.view;
    this.setView(400 - n.x * v.k, 300 - n.y * v.k, v.k);
    return true;
  },

  selectNode(id) {
    const graph = this.state.graph;
    if (!graph) return;
    this.state.selectedId = id;
    // 键盘切换选中时指针可能还停在别的节点上：清掉悬停焦点，让选中节点成为焦点
    this.state.hoverId = null;
    const node = graph.nodes.find(n => n.id === id);
    if (!node) return;

    const seedNode = graph.nodes.find(n => n.relation === 'seed');
    if (this.state.scope === 'overview') {
      // 总览没有起点：高亮这个节点的所有邻边（方向靠箭头单独表达），不画「路径」，
      // 因为全库图里不存在「到种子的最短路径」这回事
      for (const edge of graph.edges) {
        edge.isPath = edge.source === id || edge.target === id;
      }
    }
    else if (seedNode && seedNode.id !== id) {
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
        if (this.state.scope === 'overview') this.updateFocusEdges();
        else this.paintEdges();
        this.refreshEdgeStyles();
      }
    }

    for (const item of graph.nodes) {
      item.element?.classList.toggle('selected', item.id === id);
    }
    if (this.state.timelineCallouts) {
      for (const [cid, el] of this.state.timelineCallouts) {
        el.classList.toggle('selected', cid === id);
      }
    }
    // 选中节点必须在标签预算之外也显示（总览/低缩放下常显只有几条）
    this.refreshLabelVisibility();
    // 箭头只跟选中节点走：换选中就重画，取消选中就清空
    this.paintArrows(id);
    this.showDetail(node, graph);
    this.updateActionButtons(node);
  },

  /**
   * 侧栏操作按钮的状态与文案跟着选中节点走：
   *  - 库内条目：「在 Zotero 中打开」，不显示「导入 Zotero」（已收录，导入了也是重复）；
   *  - 未收录但可定位到网页：「打开网页」+「导入 Zotero」；
   *  - 两者都做不到：按钮禁用并写清原因，不再点了没反应；
   *  - 导出按钮只依赖图上有没有节点。
   */
  updateActionButtons(node) {
    const openBtn = document.getElementById('openBtn');
    const importBtn = document.getElementById('importBtn');
    const csvBtn = document.getElementById('csvBtn');
    const svgBtn = document.getElementById('svgBtn');
    const graph = this.state.graph;
    const hasGraph = !!(graph && graph.nodes && graph.nodes.length);
    const needGraph = this.text('zg-action-need-graph') || '先生成图谱';
    const needSelection = this.text('zg-action-need-selection') || '请先选择一个节点';
    for (const btn of [csvBtn, svgBtn]) {
      if (!btn) continue;
      btn.disabled = !hasGraph;
      btn.title = hasGraph ? '' : needGraph;
    }
    if (!node) {
      if (openBtn) {
        openBtn.disabled = true;
        openBtn.textContent = this.text('zg-action-open') || '打开';
        openBtn.title = needSelection;
      }
      if (importBtn) {
        importBtn.hidden = false;
        importBtn.disabled = true;
        importBtn.textContent = this.text('zg-action-import') || '导入 Zotero';
        importBtn.title = needSelection;
      }
      return;
    }
    const inLibrary = !!(node.local && node.local.item);
    const webUrl = this.webUrlOf(node);
    if (openBtn) {
      openBtn.disabled = !(inLibrary || webUrl);
      openBtn.textContent = inLibrary
        ? (this.text('zg-action-open-zotero') || '在 Zotero 中打开')
        : (this.text('zg-action-open-web') || '打开网页');
      openBtn.title = inLibrary
        ? (this.text('zg-action-open-zotero-tip') || '在 Zotero 主窗口选中该条目')
        : (webUrl
          ? (this.text('zg-action-open-web-tip') || '在浏览器打开这篇文献的页面')
          : (this.text('zg-action-open-unavailable') || '没有可打开的内容'));
    }
    if (importBtn) {
      importBtn.textContent = this.text('zg-action-import') || '导入 Zotero';
      if (inLibrary || !node.paperId) {
        // 已在库内直接隐藏（导入了也是重复）；缺少 paperId 时留在页面上但禁用，
        // 让用户知道「为什么没有导入入口」
        importBtn.hidden = inLibrary;
        importBtn.disabled = true;
        importBtn.title = inLibrary
          ? ''
          : (this.text('zg-action-import-unavailable') || '没有可导入的来源');
      }
      else {
        importBtn.hidden = false;
        importBtn.disabled = false;
        importBtn.title = '';
      }
    }
  },

  /**
   * 详情栏按主次分层：一眼要的（标题、作者·年份·期刊、状态徽标、被引/关联度/连线数）
   * 常显；解释口径与诊断字段（节点半径、连线构成、抓取详情、记录保存时间、本地条目、
   * DOI、匹配依据）收进默认折叠的「更多信息」。换选节点时保留折叠的开合状态。
   */
  showDetail(node, graph) {
    const box = document.getElementById('detail');
    while (box.firstChild) box.removeChild(box.firstChild);

    const overview = this.state.scope === 'overview';
    const degree = Number(node.degree) || 0;
    const sim = this.similarityToSeed(node, graph);

    const h = document.createElement('h3');
    h.textContent = node.title || '(untitled)';
    box.appendChild(h);

    // 作者 · 年份 · 期刊：缺哪项就跳过哪项，不排一串「—」占地方
    const authors = (node.authors || []).map(a => a.name).filter(Boolean);
    const metaBits = [authors.join(', '), node.year, node.venue].filter(Boolean);
    if (metaBits.length) {
      const meta = document.createElement('p');
      meta.className = 'zg-detail-meta';
      meta.textContent = metaBits.join(' · ');
      box.appendChild(meta);
    }

    box.appendChild(this.buildDetailBadges(node, overview, degree));
    box.appendChild(this.buildDetailStats(node, overview, degree, sim));
    box.appendChild(this.buildDetailMore(node, overview, degree));
  },

  /** 详情状态徽标：收录状态 + 总览的有记录/孤立标记 */
  buildDetailBadges(node, overview, degree) {
    const badges = document.createElement('div');
    badges.className = 'zg-detail-badges';
    const addBadge = (text, kind, tip) => {
      const span = document.createElement('span');
      span.className = 'zg-detail-badge' + (kind ? ' ' + kind : '');
      span.textContent = text;
      if (tip) span.title = tip;
      badges.appendChild(span);
    };
    const level = node.local ? node.local.level : 'missing';
    addBadge(level === 'matched' ? '库内' : level === 'ambiguous' ? '疑似库内' : '未收录',
      level === 'matched' ? 'ok' : level === 'ambiguous' ? 'warn' : 'miss',
      node.local?.reason || '');
    if (overview) {
      addBadge(node.fetched === false ? '无记录' : '有记录',
        node.fetched === false ? 'miss' : 'ok');
      if (degree === 0) addBadge('孤立', 'miss');
    }
    return badges;
  },

  /** 详情关键数字一行：被引数 + 总览连线数或种子视图的关联度 */
  buildDetailStats(node, overview, degree, sim) {
    const stats = document.createElement('div');
    stats.className = 'zg-detail-stats';
    const addStat = (label, value) => {
      const item = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = label;
      item.appendChild(b);
      item.appendChild(document.createTextNode(' ' + value));
      stats.appendChild(item);
    };
    addStat('被引', String(node.citationCount ?? 0));
    if (overview) addStat('连线数', String(degree));
    else if (sim !== null) addStat('与种子关联度', (sim * 100).toFixed(1) + '%');
    return stats;
  },

  /** 详情折叠区「更多信息」：连线构成、记录来源与匹配依据（节点半径/透明度等绘制参数不上界面） */
  buildDetailMore(node, overview, degree) {
    const label = key => this.text(key) || key.replace(/^zg-/, '');
    const more = [];
    if (overview) {
      more.push([label('zg-detail-degree'), this.textf('zg-detail-degree-value', {
        inCount: Number(node.inDegree) || 0, outCount: Number(node.outDegree) || 0
      })]);
      more.push([label('zg-detail-fetched'), node.fetched === false
        ? this.text('zg-detail-never-fetched')
        : this.textf('zg-detail-records', {
          references: node.records ? node.records.references : 0,
          citations: node.records ? node.records.citations : 0
        })]);
      if (degree === 0) {
        more.push([label('zg-detail-island'), this.text('zg-detail-island-why')]);
      }
      if (node.observedAt) {
        more.push([label('zg-detail-observed'),
          new Date(node.observedAt).toLocaleString()]);
      }
    }
    more.push(['本地条目', node.local?.item ? node.local.item.getField('title') : '—']);
    more.push(['DOI', (node.externalIds && node.externalIds.DOI) || '—']);
    if (node.local?.reason) more.push(['匹配依据', node.local.reason]);

    const details = document.createElement('details');
    details.className = 'zg-detail-more';
    details.open = !!this.state.detailMoreOpen;
    const summary = document.createElement('summary');
    summary.textContent = '更多信息';
    details.appendChild(summary);
    details.addEventListener('toggle', () => {
      this.state.detailMoreOpen = details.open;
    });
    for (const [rowLabel, value] of more) {
      const p = document.createElement('p');
      const strong = document.createElement('strong');
      strong.textContent = rowLabel + '：';
      p.appendChild(strong);
      p.appendChild(document.createTextNode(value));
      details.appendChild(p);
    }
    return details;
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

  /** 节点可打开的网页地址：优先数据源给的 url，缺省退回 Semantic Scholar 论文页 */
  webUrlOf(node) {
    return (node && node.url) || (node && node.paperId
      ? 'https://www.semanticscholar.org/paper/' + encodeURIComponent(node.paperId)
      : '');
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
    const url = this.webUrlOf(node);
    if (url) Zotero.launchURL(url);
  },

  async importSelected() {
    const node = this.currentNode();
    if (!node || !node.paperId) return;
    try {
      const item = await ZoteroGraphIdentity.importPaper(node, window);
      if (!item) { this.setStatus('已取消导入'); return; }
      const reused = !!(ZoteroGraphIdentity.lastImport && ZoteroGraphIdentity.lastImport.reused);
      node.local = {
        level: 'matched', item,
        reason: reused ? 'existing in library' : 'just imported', score: 1
      };
      this.render(this.state.graph);
      this.setStatus((reused ? '库内已存在，已打开：' : '已导入：') + item.getField('title'));
    }
    catch (e) {
      this.setStatus('导入失败：' + e.message);
    }
  },

  exportCSV() {
    const graph = this.state.graph;
    if (!graph) return;
    const overview = this.state.scope === 'overview';
    const rows = [['title', 'year', 'doi', 'status', 'similarity', 'radius', 'citations', 'localItemKey']];
    // 总览在原有 8 列之后追加，不动前 8 列的语义：单种子导出的口径不能被这次功能改掉
    if (overview) rows[0].push('degree', 'inDegree', 'outDegree', 'fetched');
    for (const node of graph.nodes) {
      const row = [
        node.title || '',
        node.year || '',
        (node.externalIds && node.externalIds.DOI) || '',
        node.local ? node.local.level : 'missing',
        this.similarityToSeed(node, graph) ?? '',
        (this.state.layout?.nodes.find(n => n.source === node)?.r || this.nodeRadius(node)).toFixed(2),
        String(node.citationCount ?? 0),
        node.local?.item ? String(node.local.item.key) : ''
      ];
      if (overview) {
        row.push(String(node.degree ?? 0), String(node.inDegree ?? 0),
          String(node.outDegree ?? 0), node.fetched === false ? 'no' : 'yes');
      }
      rows.push(row);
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
    const fg = this.themeVar('--zg-fg', '#26221c');
    const focus = this.themeVar('--zg-focus', '#2e6472');
    const font = '"Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif';
    const labelK = this.state.view && this.state.view.k ? this.state.view.k : 1;
    const base = '.zg-edge{vector-effect:non-scaling-stroke}'
      + '.zg-edge-preview{display:none}'
      + '.zg-node circle{stroke-width:2;vector-effect:non-scaling-stroke}'
      + '.zg-node.seed circle{stroke-width:4}'
      + '.zg-node text{fill:' + fg
      + ';font-family:' + font
      + ';paint-order:stroke;stroke:' + this.themeVar('--zg-bg', '#fbf8f1')
      + ';stroke-width:' + (3 / labelK).toFixed(2) + ';stroke-linejoin:round}'
      + '.zg-node text.zg-label-hidden{display:none}'
      + '.zg-node.selected circle{stroke:' + focus + ';stroke-width:4;opacity:1}'
      + '.zg-node.selected text{font-weight:600}'
      // 放射状的孤立节点：虚线描边，与「疑似收录」的 dasharray 用不同节奏区分
      + '.zg-node.isolated circle{stroke-dasharray:2 4;stroke-width:2.5}'
      // 总览的三类边与「从未抓取」节点：导出件脱离 style.css 后这些全是默认黑，
      // 不补就会把「有证据 / 没证据」的区分丢掉
      + '.zg-edge.cite{stroke:' + this.themeVar('--zg-edge-cite', '#a94a26') + '}'
      + '.zg-edge.cocitation{stroke:' + this.themeVar('--zg-edge-co', '#6f5b86')
      + ';stroke-dasharray:5 4}'
      + '.zg-node.unfetched circle{fill:none;stroke-opacity:0.9}'
      + '.zg-node.unfetched text{fill:' + this.themeVar('--zg-fg-muted', '#6f695d') + '}'
      + '.zg-arrow{fill:' + this.themeVar('--zg-edge-cite', '#a94a26') + '}';
    // 时间轴图（年表散点图）的轴/网格/未知区/关键标注都不在 base 里，导出件脱离
    // style.css 后必须把颜色、字号、引线、选中态一并带上；只在时间轴图时追加，
    // 免得放射状/力导向的导出件白背一段用不上的规则
    if (!this.state.layout || this.state.layout.mode !== 'timeline') return base;
    const muted = this.themeVar('--zg-fg-muted', '#6f695d');
    const bg = this.themeVar('--zg-bg', '#fbf8f1');
    const surface = this.themeVar('--zg-surface', '#efe9dc');
    const border = this.themeVar('--zg-border', '#d9d0bd');
    return base
      + '.zg-tl-axis{stroke:' + muted + ';stroke-opacity:0.65;stroke-width:1}'
      + '.zg-tl-grid{stroke:' + muted + ';stroke-opacity:0.16;stroke-width:1}'
      + '.zg-tl-tick{stroke:' + muted + ';stroke-opacity:0.35;stroke-width:1}'
      + '.zg-tl-tick.major{stroke-opacity:0.55}'
      + '.zg-tl-tick-label{fill:' + muted + ';font-family:' + font + ';font-size:12px}'
      + '.zg-tl-axis-note{fill:' + muted + ';font-family:' + font + ';font-size:12px}'
      + '.zg-tl-unknown-panel{fill:' + surface + ';stroke:' + border + ';stroke-width:1}'
      + '.zg-tl-unknown-title{fill:' + fg + ';font-weight:600;font-size:12px;font-family:' + font + '}'
      + '.zg-tl-mark circle{stroke-width:1.2}'
      + '.zg-tl-mark.ambiguous circle{stroke-dasharray:2 2}'
      + '.zg-tl-mark.key circle{stroke-width:1.6}'
      + '.zg-tl-mark.selected circle{stroke:' + focus + ';stroke-width:2.6}'
      + '.zg-tl-label{fill:' + fg + ';font-size:12px;paint-order:stroke;stroke:' + bg
      + ';stroke-width:3px;stroke-linejoin:round;font-family:' + font + '}'
      + '.zg-tl-callout.selected .zg-tl-label{fill:' + focus + ';font-weight:600}'
      + '.zg-tl-leader{stroke:' + muted + ';stroke-opacity:0.5;stroke-width:1}';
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
    bg.setAttribute('fill', this.themeVar('--zg-bg', '#fbf8f1'));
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
    const value = Zotero.Prefs.get(ZoteroGraphPrefPrefix + name, true);
    return Number.isFinite(value) ? value : fallback;
  }
  catch (e) {
    return fallback;
  }
}

function prefStr(name, fallback) {
  try {
    const value = Zotero.Prefs.get(ZoteroGraphPrefPrefix + name, true);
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
