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
  const modules = [
    'modules/cache.js',
    'modules/identity.js',
    'modules/relations.js',
    'modules/openalex.js',
    'modules/similarity.js',
    // graph-layout 必须在 item-pane 之前：条目面板的几何与截断都从它取
    'modules/graph-layout.js',
    'modules/item-pane.js'
  ];
  for (const modulePath of modules) {
    try {
      Services.scriptloader.loadSubScript(rootURI + modulePath);
    }
    catch (e) {
      log('module load failed ' + modulePath + ': ' + e);
    }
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
