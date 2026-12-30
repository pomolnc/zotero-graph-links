/**
 * 图谱窗口右下角的临时通知（toast）：从 content/graph.js 的 showToast / dismissToast /
 * clearToasts 抽出。定时器句柄挂在调用方传入的 state.toastTimers（Map<元素, id>）上，
 * 模块自身无状态；文案与关闭按钮无障碍标签由调用方传入。
 */
var ZoteroGraphToast = {
  /** 默认自动消失时长（毫秒）：不占工具栏，到点自己收起 */
  DEFAULT_TIMEOUT_MS: 6000,

  /** 关掉一条 toast 时用的兜底无障碍标签（调用方未传 FTL 文案时） */
  CLOSE_LABEL: '关闭通知',

  /**
   * 弹一条通知。带 key 时按 `[data-toast-key="key"]` 原地更新内容并重新计时，不堆叠。
   * 返回创建的 toast 元素；没有文本或找不到 host 时返回 null。
   */
  show(doc, state, text, options, closeLabel) {
    if (!text) return null;
    const host = doc.getElementById('toastHost');
    if (!host) return null;
    state = state || {};
    const opts = options || {};
    const key = opts.key || '';
    let toast = null;
    if (key && typeof host.querySelector === 'function') {
      toast = host.querySelector('[data-toast-key="' + key + '"]');
    }
    if (!toast) {
      toast = doc.createElement('div');
      toast.className = 'zg-toast' + (opts.kind === 'info' ? '' : ' zg-toast-warn');
      if (key) toast.setAttribute('data-toast-key', key);
      const content = doc.createElement('span');
      content.className = 'zg-toast-text';
      const close = doc.createElement('button');
      close.type = 'button';
      close.className = 'zg-toast-close';
      close.textContent = '×';
      close.setAttribute('aria-label', closeLabel || this.CLOSE_LABEL);
      close.addEventListener('click', () => this.dismiss(doc, state, key, toast));
      toast.appendChild(content);
      toast.appendChild(close);
      toast.__zgToastText = content;
      host.appendChild(toast);
    }
    const content = toast.__zgToastText
      || (typeof toast.querySelector === 'function' ? toast.querySelector('.zg-toast-text') : null);
    if (content) content.textContent = text;
    else toast.textContent = text;
    const timers = state.toastTimers || (state.toastTimers = new Map());
    if (timers.has(toast)) clearTimeout(timers.get(toast));
    const ms = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : this.DEFAULT_TIMEOUT_MS;
    timers.set(toast, setTimeout(() => this.dismiss(doc, state, key, toast), ms));
    return toast;
  },

  /**
   * 移除一条 toast 并清掉它的自动消失定时器。
   * 传入 toast 元素时直接按元素关（关闭按钮/自动定时用）；只有 key 时按
   * `[data-toast-key="key"]` 找。找不到就安静返回，不抛错。
   */
  dismiss(doc, state, key, toast) {
    if (!doc) return;
    const host = doc.getElementById('toastHost');
    if (!host) return;
    let target = toast || null;
    if (!target && key && typeof host.querySelector === 'function') {
      target = host.querySelector('[data-toast-key="' + key + '"]');
    }
    if (!target) return;
    const timers = state && state.toastTimers;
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
  clear(doc, state, prefix) {
    if (!doc) return;
    const host = doc.getElementById('toastHost');
    if (!host) return;
    const timers = state && state.toastTimers;
    for (const toast of Array.from(host.children || [])) {
      const key = (toast.getAttribute && toast.getAttribute('data-toast-key')) || '';
      if (prefix && key.indexOf(prefix) !== 0) continue;
      if (timers && timers.has(toast)) {
        clearTimeout(timers.get(toast));
        timers.delete(toast);
      }
      host.removeChild(toast);
    }
  }
};
