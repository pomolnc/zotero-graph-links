// 设置页脚本：驱动「云端同步」分组（开关、状态、首次全量进度、立即同步）。
// 直接读写 Zotero 单例槽位里登记好的同步模块（bootstrap.js 已 publish），不另加载 modules/*.js，
// 避免同一进程出现第二份同步状态。其余设置项由 XUL preference 绑定自动保存，这里不碰。
(function () {
  'use strict';

  var LOG = 'Zotero Graph Links prefs: ';
  var doc = document;
  var bound = false;
  var unsubscribe = null;

  function log(msg) {
    try { Zotero.debug(LOG + msg); }
    catch (e) {}
  }

  function getSync() {
    try {
      var slot = Zotero && Zotero.__zoteroGraph;
      if (slot && slot.modules && slot.modules.sync) return slot.modules.sync;
    }
    catch (e) { /* 槽位不存在时返回 null */ }
    return null;
  }

  function $(id) {
    try { return doc.getElementById(id); } catch (e) { return null; }
  }

  function fmtTime(ts) {
    if (!ts) return '';
    try {
      var d = new Date(Number(ts));
      var pad = function (n) { return (n < 10 ? '0' : '') + n; };
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
        + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }
    catch (e) { return ''; }
  }

  /** 把同步模块的状态快照翻成设置页文案（中文；设置页其它文案同样直接写中文）。 */
  function describe(status) {
    if (!status) return { text: '同步模块未加载，请重装插件或完全重启 Zotero。', hint: '', pending: false };
    if (!status.enabled) {
      var base = '未启用。本地已保存 ' + (status.localEntries || 0) + ' 条引用记录';
      if (status.error) {
        return {
          text: '未启用：' + status.error,
          hint: '',
          pending: false
        };
      }
      return {
        text: base + '；开启后会全部上传到你的 Zotero 文库（首次约 ' + (status.localEntries || 0) + ' 条），之后只同步改动。',
        hint: '',
        pending: false
      };
    }
    var lines = [];
    var stateText = '';
    switch (status.state) {
      case 'uploading':
        stateText = '正在上传同步笔记…';
        break;
      case 'pulling':
        stateText = '正在合并其它设备的改动…';
        break;
      case 'error':
        stateText = (status.retryAttempt
          ? '同步出错，正在自动重试（第 ' + status.retryAttempt + ' 次）'
          : '同步出错');
        break;
      default:
        stateText = (status.pendingUpload || status.pendingDelete) ? '已开启 · 等待上传' : '已开启 · 空闲';
    }
    lines.push(stateText
      + ' · 本地 ' + (status.localEntries || 0) + ' 条'
      + ' · 已上传 ' + (status.syncedEntries || 0) + ' 条'
      + (status.tombstoneEntries ? ' · 已移除 ' + status.tombstoneEntries + ' 条' : '')
      + ((status.pendingUpload || status.pendingDelete)
        ? ' · 待上传 ' + (status.pendingUpload || 0) + ' 条'
          + (status.pendingDelete ? '，待写入移除 ' + status.pendingDelete + ' 条' : '')
        : ''));
    if (status.lastSyncAt) lines.push('上次同步：' + fmtTime(status.lastSyncAt));
    if (status.collectionName) lines.push('同步分类：' + status.collectionName);
    if (status.warning) lines.push('⚠ ' + status.warning);
    if (status.error) lines.push('⚠ ' + status.error);

    var hint = '';
    if (status.state === 'uploading' || status.state === 'pulling' || (status.pendingUpload || status.pendingDelete)) {
      hint = '同步笔记通过 Zotero 自己的自动同步上传；写完后不需要点「立即同步」，Zotero 会在后台自动同步。若一直停在待上传，可点「立即同步」重试。';
    }
    else if (status.state === 'error') {
      hint = status.retryAttempt
        ? '写同步笔记或合并时遇到临时错误，会自动重试（间隔逐次加倍，最多 5 次）；也可以点「立即同步」马上重试。'
        : '同步出错，请查看上面的提示；稍后可点「立即同步」重试。';
    }
    else if (status.state === 'idle') {
      hint = '已全部上传。之后每次抓取或删除引用记录，会在约 1.5 秒后自动写入新修订并交给 Zotero 同步。';
    }
    return { text: lines.join('\n'), hint: hint, pending: false };
  }

  function render() {
    var sync = getSync();
    var checkbox = $('zg-sync-enabled');
    var statusBox = $('zg-sync-status');
    var nowBtn = $('zg-sync-now');
    var progressWrap = $('zg-sync-progress-wrap');
    var progress = $('zg-sync-progress');
    var progressText = $('zg-sync-progress-text');
    var hintBox = $('zg-sync-hint');
    if (!checkbox || !statusBox) return;

    var status = null;
    try { status = sync && typeof sync.getStatus === 'function' ? sync.getStatus() : null; }
    catch (e) { status = null; log('getStatus failed: ' + e); }

    var enabled = !!(status && status.enabled);
    if (checkbox.checked !== enabled) checkbox.checked = enabled;
    checkbox.disabled = !!render.busy;
    if (nowBtn) nowBtn.disabled = !!render.busy || !enabled || !!(status && status.state === 'uploading');
    if (nowBtn) nowBtn.textContent = (status && status.state === 'uploading') ? '正在同步…' : '立即同步';

    var info = describe(status);
    statusBox.textContent = info.text;
    if (hintBox) {
      hintBox.textContent = info.hint;
      hintBox.hidden = !info.hint;
    }
    var prog = status && status.progress ? status.progress : null;
    var showProgress = !!(enabled && prog && prog.total > 0 && status.state === 'uploading');
    if (progressWrap) progressWrap.hidden = !showProgress;
    if (showProgress && progress) {
      progress.max = prog.total;
      progress.value = prog.done;
      if (progressText) progressText.textContent = '上传 ' + prog.done + ' / ' + prog.total + ' 条';
    }
  }

  /** 用户切换开关：先置忙、调用模块，再以模块最终状态回填（失败会自动回滚并展示原因）。 */
  async function onToggle() {
    var sync = getSync();
    var checkbox = $('zg-sync-enabled');
    if (!sync || !checkbox) return;
    if (render.busy) return;
    var want = !!checkbox.checked;
    render.busy = true;
    render();
    try {
      if (want && typeof sync.enable === 'function') await sync.enable();
      else if (!want && typeof sync.disable === 'function') sync.disable();
    }
    catch (e) {
      log('toggle failed: ' + e);
    }
    finally {
      render.busy = false;
      render();
    }
  }

  async function onSyncNow() {
    var sync = getSync();
    if (!sync || render.busy) return;
    render.busy = true;
    render();
    try {
      if (typeof sync.syncNow === 'function') await sync.syncNow({ trigger: 'ui' });
    }
    catch (e) {
      log('syncNow failed: ' + e);
    }
    finally {
      render.busy = false;
      render();
    }
  }

  function bind() {
    if (bound) return true;
    var checkbox = $('zg-sync-enabled');
    if (!checkbox) return false;
    bound = true;
    checkbox.addEventListener('change', onToggle);
    var nowBtn = $('zg-sync-now');
    if (nowBtn) nowBtn.addEventListener('click', onSyncNow);
    var sync = getSync();
    if (sync && typeof sync.subscribe === 'function') {
      unsubscribe = sync.subscribe(function () { render(); });
    }
    try {
      // 面板重开/刷新时重新拉一次状态（模块可能刚在启动时完成初始化）
      if (sync && typeof sync.init === 'function') sync.init({ autoStart: true }).then(render, render);
      else render();
    }
    catch (e) { render(); }
    return true;
  }

  function setup() {
    // 设置页脚本文本可能在面板片段插入前执行：轮询等控件出现（最多约 3 秒）
    if (bind()) return;
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (bind() || tries > 30) clearInterval(timer);
    }, 100);
  }

  try {
    if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
      window.addEventListener('unload', function () {
        try { if (typeof unsubscribe === 'function') unsubscribe(); } catch (e) {}
        unsubscribe = null;
        bound = false;
      }, { once: true });
    }
  }
  catch (e) {}

  if (doc && doc.readyState === 'loading') {
    try { doc.addEventListener('DOMContentLoaded', setup, { once: true }); }
    catch (e) { setup(); }
  }
  else {
    setup();
  }
})();
