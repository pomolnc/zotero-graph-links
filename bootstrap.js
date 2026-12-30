var ZoteroGraphChromeHandle = null;

function install(data, reason) {}

function uninstall(data, reason) {
  try {
    Services.prefs.deleteBranch('extensions.zotero-graph.');
  }
  catch (e) {
    Zotero.logError(e);
  }
}

function log(msg) {
  try { Zotero.debug('Zotero Graph Links: ' + msg); }
  catch (e) {}
}

function startup({ id, version, rootURI }, reason) {
  log('startup begin, version=' + version);

  try {
    if (Zotero.PreferencePanes && typeof Zotero.PreferencePanes.register === 'function') {
      Zotero.PreferencePanes.register({
        pluginID: id,
        // 固定 id：条目面板页脚「调大上限」按钮用 Zotero.Utilities.Internal.openPreferences()
        // 直接打开本面板；不传 id 会生成随机 plugin-pane-xxx，外部无法引用。
        id: 'zotero-graph-prefs',
        src: rootURI + 'content/preferences.xhtml',
        scripts: [rootURI + 'content/preferences.js']
      });
      log('preferences pane registered');
    }
    else {
      log('PreferencePanes API unavailable; skipped');
    }
  }
  catch (e) {
    log('preferences pane registration failed: ' + e);
  }

  try {
    const aomStartup = Cc['@mozilla.org/addons/addon-manager-startup;1']
      .getService(Ci.amIAddonManagerStartup);
    // registerChrome 的第 3 项是 package 的根目录。chrome://zotero-graph/content/X
    // 会映射到 <root>/X，因此必须传 rootURI + 'content/'，不能只传 rootURI。
    ZoteroGraphChromeHandle = aomStartup.registerChrome(
      Services.io.newURI(rootURI + 'manifest.json'),
      [['content', 'zotero-graph', rootURI + 'content/', 'contentaccessible=yes']]
    );
    log('chrome://zotero-graph/ registered, base=' + rootURI + 'content/');
  }
  catch (e) {
    ZoteroGraphChromeHandle = null;
    log('chrome registration failed: ' + e);
  }

  // 条目窗口栏目在主窗口进程里渲染，这些模块必须先加载到插件作用域，
  // 不能只依赖图谱弹窗里按需 loadSubScript。
  //
  // 这一份列表现在是**唯一**的模块加载点：图谱窗口不再加载 modules/*.js，
  // 只把这里登记好的对象引用挂到自己的 window（见 modules/core-registry.js）。
  const modules = [
    // 登记表本身必须最先加载：后面 publish 要用它
    'modules/core-registry.js',
    // 样式常量/映射（纯算术）：图谱窗口与离线查看器共用一份公式，最先加载
    'modules/graph-style.js',
    'modules/cache.js',
    'modules/identity.js',
    'modules/relations.js',
    'modules/openalex.js',
    'modules/similarity.js',
    // semantic-scholar 在主窗用不到，但窗口不再自己加载，必须由这里提供单例
    'modules/semantic-scholar.js',
    // graph-layout 必须在 item-pane 之前：条目面板的几何与截断都从它取
    'modules/graph-layout.js',
    // 条目面板「关系图谱」栏的交互式缩略图谱视图（SVG 构建 + 指针交互 + rAF 调度），
    // 只依赖 graph-layout / 可选的 force-layout，必须在 item-pane 之前加载
    'modules/mini-graph.js',
    // force-layout 是图谱窗口画布的力导向布局（纯算术），必须在 content/graph.js 之前可用。
    // d3-force 随包分发为经典脚本（产物提交在仓库里，不联网、不依赖 node_modules），
    // 必须先于适配层加载，否则 force.create() 会抛「力导向引擎未加载」并显示在窗口横幅。
    'modules/d3-force.bundle.js',
    'modules/force-layout.js',
    // 放射状 / 时间轴两种确定性布局，与 force-layout 同形输出
    'modules/layout-modes.js',
    // 图谱窗口的展示/导出辅助（content/graph.js 委托调用）：标签规则、详情栏、toast、
    // 导出、时间轴 SVG 构建。窗口不自己加载模块，必须在这里进插件作用域再经登记表绑定
    'modules/graph-labels.js',
    'modules/graph-detail.js',
    'modules/graph-toast.js',
    'modules/graph-export.js',
    'modules/graph-timeline-paint.js',
    // 全库/全分类总览构图：只读已保存的引用记录 + 活索引，不联网。
    // 依赖 similarity 的倒排/IDF，必须排在其后
    'modules/overview.js',
    // 条目面板 CSS 常量（.zgp-* 规则），ensureStyle 注入时从这里取
    'modules/pane-style.js',
    'modules/item-pane.js',
    // 新建条目自动抓取引用/被引数据（Prefs 开关控制，默认关闭）；复用 item-pane.fetchRelations
    'modules/auto-fetch.js',
    // 云端同步：格式/合并（纯逻辑）必须排在存储与编排之前；
    // 编排层运行期还会用到 relations（onLocalChange 回调），所以放在 relations 之后
    'modules/sync-format.js',
    'modules/sync-merge.js',
    'modules/sync-store.js',
    'modules/sync.js'
  ];
  for (const modulePath of modules) {
    try {
      Services.scriptloader.loadSubScript(rootURI + modulePath);
    }
    catch (e) {
      log('module load failed ' + modulePath + ': ' + e);
    }
  }

  // 把模块对象登记到 Zotero 单例上，供图谱窗口绑定同一批引用。
  // 用 typeof 守卫逐个取值：某个模块加载失败时不能在这里抛 ReferenceError，
  // 否则整个 startup 中断，连"哪个模块缺了"都看不到。
  try {
    if (typeof ZoteroGraphCore === 'undefined') {
      log('core registry missing; graph windows will refuse to open');
    }
    else {
      const slot = ZoteroGraphCore.publish(Zotero, {
        style: typeof ZoteroGraphStyle !== 'undefined' ? ZoteroGraphStyle : null,
        cache: typeof ZoteroGraphCache !== 'undefined' ? ZoteroGraphCache : null,
        identity: typeof ZoteroGraphIdentity !== 'undefined' ? ZoteroGraphIdentity : null,
        relations: typeof ZoteroGraphRelations !== 'undefined' ? ZoteroGraphRelations : null,
        similarity: typeof ZoteroGraphSimilarity !== 'undefined' ? ZoteroGraphSimilarity : null,
        semanticScholar: typeof ZoteroGraphS2 !== 'undefined' ? ZoteroGraphS2 : null,
        openalex: typeof ZoteroGraphOpenAlex !== 'undefined' ? ZoteroGraphOpenAlex : null,
        layout: typeof ZoteroGraphLayout !== 'undefined' ? ZoteroGraphLayout : null,
        force: typeof ZoteroGraphForce !== 'undefined' ? ZoteroGraphForce : null,
        layoutModes: typeof ZoteroGraphLayoutModes !== 'undefined' ? ZoteroGraphLayoutModes : null,
        graphLabels: typeof ZoteroGraphLabels !== 'undefined' ? ZoteroGraphLabels : null,
        graphDetail: typeof ZoteroGraphDetail !== 'undefined' ? ZoteroGraphDetail : null,
        graphToast: typeof ZoteroGraphToast !== 'undefined' ? ZoteroGraphToast : null,
        graphExport: typeof ZoteroGraphExport !== 'undefined' ? ZoteroGraphExport : null,
        graphTimelinePaint: typeof ZoteroGraphTimelinePaint !== 'undefined' ? ZoteroGraphTimelinePaint : null,
        overview: typeof ZoteroGraphOverview !== 'undefined' ? ZoteroGraphOverview : null,
        itemPane: typeof ZoteroGraphItemPane !== 'undefined' ? ZoteroGraphItemPane : null,
        autoFetch: typeof ZoteroGraphAutoFetch !== 'undefined' ? ZoteroGraphAutoFetch : null,
        syncFormat: typeof ZoteroGraphSyncFormat !== 'undefined' ? ZoteroGraphSyncFormat : null,
        syncMerge: typeof ZoteroGraphSyncMerge !== 'undefined' ? ZoteroGraphSyncMerge : null,
        syncStore: typeof ZoteroGraphSyncStore !== 'undefined' ? ZoteroGraphSyncStore : null,
        sync: typeof ZoteroGraphSync !== 'undefined' ? ZoteroGraphSync : null
      });
      log('core registry published, modules=' + Object.keys(slot.modules).length
        + (slot.missing.length ? ', missing=' + slot.missing.join(',') : ''));
    }
  }
  catch (e) {
    log('core registry publish failed: ' + e);
  }

  try {
    Services.scriptloader.loadSubScript(rootURI + 'main.js');
    log('main.js loaded');
  }
  catch (e) {
    log('main.js load failed: ' + e);
    return;
  }

  try {
    if (typeof ZoteroGraph === 'undefined') {
      log('ZoteroGraph undefined after load; aborting');
      return;
    }
    ZoteroGraph.init({
      id, version, rootURI,
      chromeRegistered: !!ZoteroGraphChromeHandle
    });
    ZoteroGraph.addToAllWindows();
    ZoteroGraph.registerItemPanes();
    log('startup done');
  }
  catch (e) {
    log('UI injection failed: ' + e);
  }
}

function onMainWindowLoad({ window }) {
  try {
    if (typeof ZoteroGraph !== 'undefined') ZoteroGraph.addToWindow(window);
  }
  catch (e) {
    log('onMainWindowLoad failed: ' + e);
  }
}

function onMainWindowUnload({ window }) {
  try {
    if (typeof ZoteroGraph !== 'undefined') ZoteroGraph.removeFromWindow(window);
  }
  catch (e) {
    log('onMainWindowUnload failed: ' + e);
  }
}

function shutdown(data, reason) {
  try {
    if (typeof ZoteroGraph !== 'undefined' && typeof ZoteroGraph.shutdownSync === 'function') {
      ZoteroGraph.shutdownSync();
    }
  }
  catch (e) {
    log('sync shutdown failed: ' + e);
  }
  try {
    if (typeof ZoteroGraph !== 'undefined' && typeof ZoteroGraph.shutdownAutoFetch === 'function') {
      ZoteroGraph.shutdownAutoFetch();
    }
  }
  catch (e) {
    log('auto-fetch shutdown failed: ' + e);
  }
  try {
    if (typeof ZoteroGraph !== 'undefined') ZoteroGraph.unregisterItemPanes();
  }
  catch (e) {
    log('item pane unregister failed: ' + e);
  }
  try {
    if (typeof ZoteroGraph !== 'undefined') ZoteroGraph.removeFromAllWindows();
  }
  catch (e) {
    log('shutdown failed: ' + e);
  }
  try {
    for (const win of Services.wm.getEnumerator('zotero-graph-window')) win.close();
  }
  catch (e) {
    log('dialog cleanup failed: ' + e);
  }
  // 关窗之后才清槽位：窗口关闭流程里还有回调会取模块，先清会踩空。
  // 清掉是必须的——插件禁用再启用时要拿到新对象，不能沿用旧槽。
  try {
    if (typeof ZoteroGraphCore !== 'undefined') ZoteroGraphCore.clear(Zotero);
  }
  catch (e) {
    log('core registry clear failed: ' + e);
  }
  try {
    if (ZoteroGraphChromeHandle) {
      ZoteroGraphChromeHandle.destruct();
      ZoteroGraphChromeHandle = null;
      log('chrome registration released');
    }
  }
  catch (e) {
    log('chrome release failed: ' + e);
  }
  log('shutdown done');
}
