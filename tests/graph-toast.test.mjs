/**
 * 窗口右下角 toast 通知模块（modules/graph-toast.js）：从 content/graph.js 抽出的 showToast/dismissToast/clearToasts。
 *
 * 覆盖：warn/info 样式与关闭按钮无障碍标签、带 key 原地更新并重置计时、默认 6000ms 自动消失、
 * 自定义 timeoutMs、按 key/元素关闭、按前缀清理、缺失 host/文本的静默返回、UI 薄委托。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const toastFile = fileURLToPath(new URL('../modules/graph-toast.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function makeDom() {
  function el(tag) {
    return {
      tag, className: '', textContent: '', type: '', attrs: {}, children: [],
      listeners: {}, parentNode: null,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        if (child) child.parentNode = null;
        return child;
      },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      click() { for (const fn of (this.listeners.click || []).slice()) fn(); },
      querySelector(sel) {
        const m = /^\[data-toast-key="(.*)"\]$/.exec(sel || '');
        for (const child of this.children) {
          if (sel && sel[0] === '.') {
            const cls = sel.slice(1);
            if ((' ' + (child.className || '') + ' ').includes(' ' + cls + ' ')) return child;
          }
          else if (m && child.attrs && child.attrs['data-toast-key'] === m[1]) return child;
          const deep = child.querySelector ? child.querySelector(sel) : null;
          if (deep) return deep;
        }
        return null;
      },
      get firstChild() { return this.children[0] || null; }
    };
  }
  const host = el('div');
  const doc = {
    getElementById(id) { return id === 'toastHost' ? host : null; },
    createElement(tag) { return el(tag); }
  };
  return { doc, host, el };
}

function makeTimers() {
  let seq = 1;
  const map = new Map();
  return {
    map,
    setTimeout(fn, ms) { const id = seq++; map.set(id, { fn, ms }); return id; },
    clearTimeout(id) { map.delete(id); },
    delays() { return Array.from(map.values()).map(t => t.ms); },
    fireAll() {
      for (const [id, item] of Array.from(map.entries())) {
        map.delete(id);
        item.fn();
      }
    }
  };
}

function loadToast(timers) {
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, Promise,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(toastFile, 'utf8'), context, { filename: toastFile });
  return context.ZoteroGraphToast;
}

function fixture() {
  const timers = makeTimers();
  const dom = makeDom();
  return { timers, dom, Toast: loadToast(timers), state: {} };
}

test('show：默认 warn 样式、内容与关闭按钮、默认 6000ms 自动消失', () => {
  const { dom, timers, Toast, state } = fixture();
  const toast = Toast.show(dom.doc, state, '未收敛', { key: 'force-budget' }, '关闭通知');
  assert.ok(toast);
  assert.equal(dom.host.children.length, 1);
  assert.equal(toast.className, 'zg-toast zg-toast-warn');
  assert.equal(toast.getAttribute('data-toast-key'), 'force-budget');
  assert.equal(toast.children[0].className, 'zg-toast-text');
  assert.equal(toast.children[0].textContent, '未收敛');
  assert.equal(toast.children[1].className, 'zg-toast-close');
  assert.equal(toast.children[1].type, 'button');
  assert.equal(toast.children[1].textContent, '×');
  assert.equal(toast.children[1].getAttribute('aria-label'), '关闭通知');
  assert.equal(toast.__zgToastText, toast.children[0]);
  assert.equal(state.toastTimers instanceof Map, true);
  assert.equal(state.toastTimers.size, 1);
  assert.deepEqual(timers.delays(), [6000]);
});

test('show：info 样式不带 warn；自定义 timeoutMs 生效；未给关闭标签时用兜底文案', () => {
  const { dom, timers, Toast, state } = fixture();
  const toast = Toast.show(dom.doc, state, '提示', { kind: 'info', timeoutMs: 1234 });
  assert.equal(toast.className, 'zg-toast');
  assert.equal(toast.getAttribute('data-toast-key'), null);
  assert.equal(toast.children[1].getAttribute('aria-label'), '关闭通知');
  assert.deepEqual(timers.delays(), [1234]);
});

test('show：同 key 原地更新文案并重置计时，不堆叠；不同 key 各自一条', () => {
  const { dom, timers, Toast, state } = fixture();
  const first = Toast.show(dom.doc, state, 'one', { key: 'k1' });
  const firstTimer = state.toastTimers.get(first);
  const second = Toast.show(dom.doc, state, 'two', { key: 'k1' });
  assert.equal(second, first, '同 key 必须复用同一个 toast 元素');
  assert.equal(dom.host.children.length, 1);
  assert.equal(first.children[0].textContent, 'two');
  assert.equal(timers.map.has(firstTimer), false, '旧定时器必须清掉');
  assert.equal(timers.map.size, 1);
  assert.equal(state.toastTimers.size, 1);

  Toast.show(dom.doc, state, 'other', { key: 'k2' });
  assert.equal(dom.host.children.length, 2);
  assert.equal(state.toastTimers.size, 2);
});

test('关闭按钮点击：移除 toast 并清掉定时器', () => {
  const { dom, timers, Toast, state } = fixture();
  const toast = Toast.show(dom.doc, state, 'x', { key: 'k1' });
  toast.children[1].click();
  assert.equal(dom.host.children.length, 0);
  assert.equal(state.toastTimers.size, 0);
  assert.equal(timers.map.size, 0);
});

test('自动消失：定时器到点移除 toast 并清掉记录', () => {
  const { dom, timers, Toast, state } = fixture();
  Toast.show(dom.doc, state, 'x', { key: 'k1' });
  timers.fireAll();
  assert.equal(dom.host.children.length, 0);
  assert.equal(state.toastTimers.size, 0);
  assert.equal(timers.map.size, 0);
});

test('dismiss：按 key 找元素关闭；找不到/空参数静默返回', () => {
  const { dom, timers, Toast, state } = fixture();
  Toast.show(dom.doc, state, 'x', { key: 'k1' });
  Toast.dismiss(dom.doc, state, 'nope');
  assert.equal(dom.host.children.length, 1);
  Toast.dismiss(dom.doc, state, 'k1');
  assert.equal(dom.host.children.length, 0);
  assert.equal(timers.map.size, 0);
  Toast.dismiss(dom.doc, state, '', null);
  Toast.dismiss(null, state, 'k1');
});

test('clear：按前缀只清对应通知；不传前缀清空全部', () => {
  const { dom, timers, Toast, state } = fixture();
  Toast.show(dom.doc, state, 'a', { key: 'a-1' });
  Toast.show(dom.doc, state, 'b', { key: 'b-1' });
  assert.equal(timers.map.size, 2);
  Toast.clear(dom.doc, state, 'a-');
  assert.equal(dom.host.children.length, 1);
  assert.equal(dom.host.children[0].getAttribute('data-toast-key'), 'b-1');
  assert.equal(timers.map.size, 1);
  Toast.clear(dom.doc, state);
  assert.equal(dom.host.children.length, 0);
  assert.equal(timers.map.size, 0);
});

test('缺文本/缺 host 返回 null；state 没有 toastTimers 时自动建表', () => {
  const { dom, Toast, state } = fixture();
  assert.equal(Toast.show(dom.doc, state, '', { key: 'k' }), null);
  assert.equal(dom.host.children.length, 0);
  assert.equal(Toast.show({ getElementById: () => null }, state, 'x', {}), null);
  const fresh = {};
  Toast.show(dom.doc, fresh, 'x', { key: 'k' });
  assert.equal(fresh.toastTimers instanceof Map, true);
});

test('ZoteroGraphUI.showToast / dismissToast / clearToasts 委托给模块', () => {
  const timers = makeTimers();
  const dom = makeDom();
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON,
    document: dom.doc,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(toastFile, 'utf8'), context, { filename: toastFile });
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  const ui = Object.assign(Object.create(context.ZoteroGraphUI), {
    state: { l10n: null, toastTimers: new Map() }
  });
  const toast = ui.showToast('hello', { key: 'ui-1' });
  assert.ok(toast);
  assert.equal(dom.host.children.length, 1);
  assert.equal(toast.children[0].textContent, 'hello');
  assert.equal(toast.children[1].getAttribute('aria-label'), '关闭通知');
  assert.equal(ui.showToast('', { key: 'x' }), null);
  ui.dismissToast('ui-1');
  assert.equal(dom.host.children.length, 0);
  ui.showToast('a', { key: 'p-1' });
  ui.showToast('b', { key: 'p-2' });
  ui.clearToasts('p-');
  assert.equal(dom.host.children.length, 0);
});
