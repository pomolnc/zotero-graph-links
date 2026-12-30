/**
 * 新建条目自动获取引用 / 被引数据。
 *
 * 设置页开关：`extensions.zotero-graph.autoFetchOnNewItem`（默认 false，见 prefs.js）。
 * 开启后监听 Zotero.Notifier 的 item add 事件：新建普通文献条目（笔记/附件/批注除外）后
 * 延迟一小段时间，复用条目面板的 `ZoteroGraphItemPane.fetchRelations(item)` 拉取并落盘，
 * 再把打开着的面板栏目刷新一遍。
 *
 * 防刷数据的护栏：
 *   - 同一批新增超过 `BATCH_LIMIT` 条，或 `BURST_WINDOW_MS` 内累计新增超过 `BATCH_LIMIT` 条
 *     （批量导入 / 连续拖入一堆 PDF）视为批量操作，整批跳过不抓；
 *   - 已有本地引用记录的条目（含从其它设备同步来的）不重复抓；
 *   - 关闭开关立即清空待处理队列，正在处理中的下一条也不再抓。
 *   - 刚建出来还没填标题/DOI 的空条目先记在待补全表里（`PENDING_TTL_MS` 内有效），
 *     等用户补全标题保存触发 modify 时再抓；补全后仍抓不到的（网络失败）不反复重试。
 * 失败只写 `Zotero.debug` 日志，不弹窗，不影响新建条目本身。
 */
var ZoteroGraphAutoFetch = {
  PREF: 'extensions.zotero-graph.autoFetchOnNewItem',
  OBSERVER_ID: 'zotero-graph-auto-fetch',
  /** 新建后稍等片刻再抓：等 Zotero 把条目保存/字段补齐，也把短时间内的连续新增并成一批判断 */
  DELAY_MS: 1200,
  /** 突发判定窗口：这段时间内新增超过 BATCH_LIMIT 条视为批量导入 */
  BURST_WINDOW_MS: 5000,
  BATCH_LIMIT: 5,
  /** 空条目等待补全标题/DOI 的最长时间：超过后不再跟它的 modify 事件 */
  PENDING_TTL_MS: 10 * 60 * 1000,

  queue: [],
  _recent: [],
  _pending: {},
  _timer: null,
  _draining: false,
  _observerID: null,
  _observer: null,
  _delayMs: 1200,

  debug(msg) {
    try {
      if (typeof Zotero !== 'undefined' && Zotero && typeof Zotero.debug === 'function') {
        Zotero.debug('Zotero Graph AutoFetch: ' + msg);
      }
    }
    catch (e) {}
  },

  /** 当前时间戳（单测可覆写） */
  now() {
    return Date.now();
  },

  /** 开关读取：偏好缺失/异常一律当关闭（默认不联网抓取） */
  isEnabled() {
    try {
      if (typeof Zotero === 'undefined' || !Zotero || !Zotero.Prefs
        || typeof Zotero.Prefs.get !== 'function') return false;
      return !!Zotero.Prefs.get(this.PREF, true);
    }
    catch (e) {
      return false;
    }
  },

  /**
   * 注册 Notifier 观察者。无论开关当前是否打开都先挂上——开关在事件发生时实时读取，
   * 用户在设置页切换后无需重启。返回是否注册成功。
   */
  init(opts) {
    if (opts && Number.isFinite(opts.delayMs) && opts.delayMs >= 0) this._delayMs = opts.delayMs;
    else this._delayMs = this.DELAY_MS;
    if (this._observerID) return true;
    try {
      if (typeof Zotero === 'undefined' || !Zotero || !Zotero.Notifier
        || typeof Zotero.Notifier.registerObserver !== 'function') return false;
      this._observer = {
        notify: (event, type, ids) => {
          try { this.onNotify(event, type, ids); }
          catch (e) { this.debug('observer failed: ' + e); }
        }
      };
      this._observerID = Zotero.Notifier.registerObserver(this._observer, ['item'], this.OBSERVER_ID);
      return !!this._observerID;
    }
    catch (e) {
      this.debug('registerObserver failed: ' + e);
      this._observer = null;
      this._observerID = null;
      return false;
    }
  },

  shutdown() {
    try { if (this._timer) clearTimeout(this._timer); }
    catch (e) {}
    this._timer = null;
    this.queue = [];
    this._recent = [];
    this._pending = {};
    if (this._observerID) {
      try { Zotero.Notifier.unregisterObserver(this._observerID); }
      catch (e) { this.debug('unregisterObserver failed: ' + e); }
    }
    this._observerID = null;
    this._observer = null;
  },

  /** 条目是否已经有可检索的 DOI 或标题；空条目要等用户补全后再抓 */
  hasQuery(item) {
    try {
      const doi = String(item.getField('DOI') || '').trim();
      const title = String(item.getField('title') || '').trim();
      return !!(doi || title);
    }
    catch (e) {
      return false;
    }
  },

  _prunePending(now) {
    const cutoff = now - this.PENDING_TTL_MS;
    for (const key of Object.keys(this._pending)) {
      if (this._pending[key] < cutoff) delete this._pending[key];
    }
  },

  /**
   * Notifier 回调：
   *   - `add`：批量/连续新建整批跳过，其余进队列等定时器统一处理，同时记进待补全表；
   *   - `modify`：只跟进待补全表里「之前新建过、还没抓成」的条目（典型场景：新建空条目后
   *     用户补了标题并保存），补全了 DOI/标题就入队。
   */
  onNotify(event, type, ids) {
    if (type !== 'item' || (event !== 'add' && event !== 'modify')) return;
    if (!this.isEnabled()) {
      // 开关关闭：待补全表与待抓队列一并清空，重新打开也不会补抓旧条目
      this._pending = {};
      this.queue = [];
      return;
    }
    const list = this._validIds(ids);
    if (!list.length) return;
    const now = this.now();
    this._prunePending(now);
    if (event === 'modify') this._resumePending(list);
    else this._enqueueNew(list, now);
  },

  /** Notifier 传来的 ids 可能是单个数字或混入 0 / 字符串 / 非整数，只留正整数 */
  _validIds(ids) {
    const raw = Array.isArray(ids) ? ids : [ids];
    return raw.filter(id => Number.isInteger(id) && id > 0);
  },

  /** modify 分支：待补全表里补全了查询字段的条目重新入队；条目已消失则清掉待补全标记 */
  _resumePending(list) {
    const retry = [];
    for (const id of list) {
      if (!Object.prototype.hasOwnProperty.call(this._pending, id)) continue;
      if (this.queue.indexOf(id) >= 0) continue;
      const item = this._getItem(id);
      if (!item) { delete this._pending[id]; continue; }
      if (!this.hasQuery(item)) continue; // 还没填标题/DOI，等下一次保存
      retry.push(id);
    }
    if (!retry.length) return;
    for (const id of retry) this.queue.push(id);
    this._schedule();
  },

  /** 突发判定：同批或窗口内累计新增超过 BATCH_LIMIT 条即视为批量导入（并记入本次时间戳） */
  _isBurst(list, now) {
    const cutoff = now - this.BURST_WINDOW_MS;
    this._recent = (this._recent || []).filter(t => t >= cutoff);
    for (let i = 0; i < list.length; i++) this._recent.push(now);
    return list.length > this.BATCH_LIMIT || this._recent.length > this.BATCH_LIMIT;
  },

  /** add 分支：批量新增整批放弃；否则去重入队并记入待补全表 */
  _enqueueNew(list, now) {
    if (this._isBurst(list, now)) {
      this.queue = [];
      this.debug('bulk add skipped (' + list.length + ' in batch, '
        + this._recent.length + ' in window)');
      return;
    }
    for (const id of list) {
      if (this.queue.indexOf(id) < 0) this.queue.push(id);
      this._pending[id] = now;
    }
    this._schedule();
  },

  _schedule() {
    if (this._timer || this._draining) return;
    if (!this.queue.length) return;
    const delay = this._delayMs;
    this._timer = setTimeout(() => {
      this._timer = null;
      try {
        const p = this.drain();
        if (p && typeof p.catch === 'function') p.catch(e => this.debug('drain failed: ' + e));
      }
      catch (e) { this.debug('drain failed: ' + e); }
    }, delay);
  },

  /** 顺序处理队列（一次只抓一篇，避免并发打爆数据源）。 */
  async drain() {
    if (this._draining) return;
    this._draining = true;
    try {
      while (this.queue.length) {
        if (!this.isEnabled()) { this.queue = []; break; }
        const id = this.queue.shift();
        try { await this.process(id); }
        catch (e) { this.debug('process ' + id + ' failed: ' + e); }
      }
    }
    finally {
      this._draining = false;
      if (this.queue.length) this._schedule();
    }
  },

  /** 取条目对象：Zotero.Items.get 缺失 / 抛错 / 找不到都按「不存在」处理 */
  _getItem(id) {
    try { return Zotero.Items.get(id); }
    catch (e) { return null; }
  },

  /** 不属于抓取范围的情况：不是普通条目、已删除、信息流条目 */
  _skipItem(item) {
    if (!item) return true;
    let regular = false;
    try { regular = typeof item.isRegularItem === 'function' && !!item.isRegularItem(); }
    catch (e) { regular = false; }
    if (!regular) return true;
    if (item.deleted) return true;
    try { if (item.isFeedItem) return true; }
    catch (e) { /* 旧对象/桩没有该字段时按非信息流处理 */ }
    return false;
  },

  /** 本地是否已有该条目的引用记录（含从其它设备同步来的） */
  _hasRelations(item) {
    try {
      return !!(typeof ZoteroGraphRelations !== 'undefined' && ZoteroGraphRelations
        && typeof ZoteroGraphRelations.get === 'function' && ZoteroGraphRelations.get(item));
    }
    catch (e) {
      return false;
    }
  },

  /** 面板的拉取能力是否就绪（item-pane 模块加载失败时整个功能静默关闭） */
  _canFetch() {
    return typeof ZoteroGraphItemPane !== 'undefined' && !!ZoteroGraphItemPane
      && typeof ZoteroGraphItemPane.fetchRelations === 'function';
  },

  /** 落盘后刷新可能正打开着的两个面板栏目（失败只记日志，不影响已保存的数据） */
  _refreshPanes(item) {
    try {
      if (typeof ZoteroGraphItemPane.notifyRelationsChanged === 'function') {
        ZoteroGraphItemPane.notifyRelationsChanged(item);
      }
    }
    catch (e) { this.debug('notifyRelationsChanged failed: ' + e); }
    try {
      if (typeof ZoteroGraph !== 'undefined' && ZoteroGraph
        && typeof ZoteroGraph.refreshSection === 'function') {
        ZoteroGraph.refreshSection('zotero-graph-references');
      }
    }
    catch (e) { /* 刷新失败不影响已落盘的数据 */ }
  },

  /**
   * 处理一条新增条目：非普通条目/已删除/信息流条目/已有记录一律跳过；
   * 否则拉取并落盘，再刷新可能正打开着的两个面板栏目。返回是否真的抓取了。
   */
  async process(id) {
    const item = this._getItem(id);
    if (this._skipItem(item)) return false;
    if (this._hasRelations(item)) {
      delete this._pending[id];
      return false;
    }
    if (!this._canFetch()) return false;

    // 空条目（刚点「新建条目」还没填标题）：留待补全后 modify 再抓，不算抓过
    if (!this.hasQuery(item)) return false;

    try {
      await ZoteroGraphItemPane.fetchRelations(item);
    }
    finally {
      // 成功或失败都移出待补全表：不因后续每次编辑反复请求数据源
      delete this._pending[id];
    }
    this._refreshPanes(item);
    return true;
  }
};
