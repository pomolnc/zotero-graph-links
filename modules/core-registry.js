/**
 * 模块登记表：让同一进程内的同名模块只有一个对象。
 *
 * 为什么需要它：插件作用域（条目面板）与每个图谱窗口的 window 是两个不同的全局。
 * 以前两边各自 loadSubScript 一遍 modules/*.js，进程里就有两份 cache / relations，
 * 各自的内存表与写队列互不可见，现场表现是"先抓的数据在别处操作后就没了"。
 * 写入侧的读盘合并只能把后果兜住，根因是**加载出了第二份副本**。
 *
 * 现在的路子：bootstrap.js 在插件作用域加载一次，把对象引用登记到 Zotero 单例上的
 * 槽位（跨作用域唯一能共享的普通对象）；图谱窗口只把槽位里的引用挂到自己的 window，
 * 供 content/graph.js 按全局名访问，不再加载任何 modules/*.js。
 *
 * 本文件自身**无状态**：所有真相都在 Zotero 的槽位里。因此它即使被加载两次
 * 也不会造成"第二份真相"——这一点与其它模块不同，也是它能安全地出现在两个作用域的原因。
 */
var ZoteroGraphCore = {
  VERSION: 2,
  /** 槽位键名。带命名空间，避免与别的插件抢注 Zotero 上的属性。 */
  SLOT: '__zoteroGraph',

  /** 逻辑名 → 全局名。publish / bind 都按这张表走，新增模块只改这里 + bootstrap 的 map。 */
  NAMES: {
    style: 'ZoteroGraphStyle',
    cache: 'ZoteroGraphCache',
    identity: 'ZoteroGraphIdentity',
    relations: 'ZoteroGraphRelations',
    similarity: 'ZoteroGraphSimilarity',
    semanticScholar: 'ZoteroGraphS2',
    openalex: 'ZoteroGraphOpenAlex',
    layout: 'ZoteroGraphLayout',
    // 力导向布局（窗口画布用）；与条目面板的 layout 是两个东西，别混
    force: 'ZoteroGraphForce',
    // 确定性布局（放射状 / 时间轴），与 force 同形输出，绘制层按 mode 分派
    layoutModes: 'ZoteroGraphLayoutModes',
    // 全库/全分类总览构图（只读记录 + 活索引）。**不进 WINDOW_REQUIRED**：
    // 它只服务总览口径，缺了不该把整窗打不开（种子视图一行代码都不该被牵连）
    overview: 'ZoteroGraphOverview',
    itemPane: 'ZoteroGraphItemPane',
    // 云端同步（阶段 2/3）：格式编解码、远端合并、Zotero 存储、编排。
    // 都不进 WINDOW_REQUIRED / PANEL_REQUIRED：缺了同步只是没有同步功能，不能拖垮窗口与面板
    syncFormat: 'ZoteroGraphSyncFormat',
    syncMerge: 'ZoteroGraphSyncMerge',
    syncStore: 'ZoteroGraphSyncStore',
    sync: 'ZoteroGraphSync',
    // 新建条目自动抓取（Notifier 监听 + 设置页开关）。可选功能，缺了不影响窗口与面板
    autoFetch: 'ZoteroGraphAutoFetch',
    // 图谱窗口的展示/交互辅助（content/graph.js 委托调用）：标签规则、详情栏、toast、
    // 导出、时间轴 SVG 构建。窗口作用域与插件作用域不同，必须经槽位绑定同一份引用
    graphLabels: 'ZoteroGraphLabels',
    graphDetail: 'ZoteroGraphDetail',
    graphToast: 'ZoteroGraphToast',
    graphExport: 'ZoteroGraphExport',
    graphTimelinePaint: 'ZoteroGraphTimelinePaint'
  },

  /** 面板（插件作用域）真正依赖的模块；缺了就不是"少个功能"，而是画不出来。 */
  PANEL_REQUIRED: ['cache', 'identity', 'relations', 'openalex', 'layout', 'itemPane'],
  /** 图谱窗口真正依赖的模块（不含 panel 专属的 layout / item-pane）。 */
  WINDOW_REQUIRED: ['style', 'cache', 'identity', 'relations', 'similarity', 'semanticScholar', 'openalex',
    'force', 'layoutModes', 'graphLabels', 'graphDetail', 'graphToast', 'graphExport', 'graphTimelinePaint'],

  root() {
    return (typeof Zotero !== 'undefined' && Zotero) ? Zotero : null;
  },

  /**
   * 把已加载的模块登记到进程级槽位。由 bootstrap.js 在模块加载完之后调用。
   *
   * 参数用显式 map（{cache: ZoteroGraphCache, ...}）而不是"作用域对象"：
   * bootstrap 里拿不到可靠的沙箱全局引用（顶层 this 不保证指向它），
   * 显式传值最稳，也让"忘了加新模块"在 missing 里立刻暴露。
   *
   * 必须**覆盖写**，不能 `||=`：插件禁用再启用后要拿到新对象，旧槽不能沿用。
   */
  publish(root, map) {
    const target = root || this.root();
    if (!target) throw new Error('无法定位 Zotero 单例，模块登记失败');

    const modules = {};
    const missing = [];
    for (const key of Object.keys(this.NAMES)) {
      const value = map && map[key];
      if (value && typeof value === 'object') modules[key] = value;
      else missing.push(key);
    }

    target[this.SLOT] = {
      version: this.VERSION,
      createdAt: Date.now(),
      modules,
      missing,
      names: Object.assign({}, this.NAMES),
      // 把登记表自身也放进槽位：窗口不需要再加载一份 core-registry.js 就能调用 bind，
      // 否则"绑定"这件事本身又得靠第二份副本，等于自相矛盾。
      core: this
    };
    return target[this.SLOT];
  },

  read(root) {
    const target = root || this.root();
    const slot = target && target[this.SLOT];
    return (slot && slot.modules) ? slot : null;
  },

  /**
   * 把槽位里的模块引用挂到某个全局（图谱窗口的 window），
   * 让 content/graph.js 继续按全局名访问，一行都不用改。
   *
   * 核心缺失或必需项缺失 → 抛 Error（带缺失键名）。
   * **绝不回退到 loadSubScript**：回退会把第二份副本重新造出来，
   * 等于把这次要消掉的根因原样装回去。
   */
  bind(scope, slot, options) {
    if (!scope) throw new Error('绑定目标不存在，无法挂载模块');
    const entry = slot || this.read();
    if (!entry || !entry.modules) {
      throw new Error('插件核心未登记（Zotero.' + this.SLOT + ' 缺失），请完全重启 Zotero');
    }
    const opts = options || {};
    const required = Array.isArray(opts.required) ? opts.required : this.WINDOW_REQUIRED;
    const names = entry.names || this.NAMES;

    const bound = [];
    for (const [key, globalName] of Object.entries(names)) {
      const value = entry.modules[key];
      if (!value) continue;
      scope[globalName] = value;
      bound.push(key);
    }

    const missing = required.filter(key => !entry.modules[key]);
    if (missing.length) {
      throw new Error('模块缺失：' + missing.join('、')
        + '（插件启动时未加载，请重装插件或重启 Zotero）');
    }
    return { bound, slot: entry };
  },

  clear(root) {
    const target = root || this.root();
    if (!target) return false;
    try {
      delete target[this.SLOT];
    }
    catch (e) {
      // 少数情况下属性不可删；置 null 也足以让 read/bind 拒绝服务
      target[this.SLOT] = null;
    }
    return true;
  }
};
