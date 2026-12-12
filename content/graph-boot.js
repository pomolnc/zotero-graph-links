/**
 * 图谱窗口的启动器。
 *
 * 只做三件事：从插件作用域登记好的槽位取模块引用 → 挂到本窗口全局 → 加载视图控制器。
 *
 * **不要在这里加载 modules/*.js**。那样每个窗口都会造出一份 cache / relations，
 * 两份内存表互不可见，0.1.2「先抓的条目数据在别处操作后就没了」就是这么来的。
 * 共享模块由 bootstrap.js 在插件作用域加载一次，这里只复用同一批对象引用。
 *
 * 失败路径一律写到窗口里看得见的 #bootStatus / #status，
 * 并且**不回退**到逐个 loadSubScript —— 回退等于把根因原样装回去。
 */
(function () {
  var LOG = 'Zotero Graph Links dialog boot: ';
  var VIEW_CONTROLLER = 'content/graph.js';

  function fail(message) {
    const text = String(message || '未知错误');
    const box = document.getElementById('bootStatus');
    if (box) {
      box.textContent = '图谱窗口初始化失败：' + text;
      box.className = 'zg-boot zg-boot-error';
    }
    const status = document.getElementById('status');
    if (status) status.textContent = '初始化失败：' + text;
    try { Zotero.debug(LOG + 'failed: ' + text); } catch (e) {}
  }

  function boot() {
    if (typeof Zotero === 'undefined' || typeof Services === 'undefined') {
      fail('Zotero/Services 未注入（include.js 未加载）');
      return;
    }

    const args = (window.arguments && window.arguments[0]) || {};
    const slot = Zotero.__zoteroGraph;
    if (!slot || !slot.modules) {
      fail('插件核心未登记（Zotero.__zoteroGraph 缺失），请完全重启 Zotero');
      return;
    }
    const core = slot.core;
    if (!core || typeof core.bind !== 'function') {
      fail('模块登记表版本不匹配（槽位里没有 core.bind），请重装插件后完全重启 Zotero');
      return;
    }

    try {
      const result = core.bind(window, slot);
      Zotero.debug(LOG + 'modules bound: ' + result.bound.join(','));
    }
    catch (e) {
      fail(e && e.message ? e.message : e);
      return;
    }

    // 视图控制器必须用插件文件根路径加载：chrome 包只注册了 content provider。
    const root = args.scriptRoot || args.rootURI || '';
    if (!root) {
      fail('缺少插件根路径 scriptRoot/rootURI，无法加载 ' + VIEW_CONTROLLER);
      return;
    }
    try {
      Services.scriptloader.loadSubScript(root + VIEW_CONTROLLER, window);
      Zotero.debug(LOG + 'loaded ' + VIEW_CONTROLLER);
    }
    catch (e) {
      fail('加载 ' + VIEW_CONTROLLER + ' 失败：' + e);
      return;
    }

    if (typeof ZoteroGraphUI === 'undefined') {
      fail(VIEW_CONTROLLER + ' 未定义 ZoteroGraphUI');
      return;
    }
    try {
      ZoteroGraphUI.init(args);
    }
    catch (e) {
      fail(String(e && e.message ? e.message : e));
      return;
    }

    const box = document.getElementById('bootStatus');
    if (box) box.remove();
    Zotero.debug(LOG + 'init ok');
  }

  try {
    boot();
  }
  catch (e) {
    fail(String(e && e.message ? e.message : e));
  }
})();
