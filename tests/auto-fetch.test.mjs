/**
 * 新建条目自动获取引用 / 被引数据：设置页开关默认值与绑定、Notifier 监听、
 * 普通条目筛选、批量导入/连续新建跳过、关闭开关与失败隔离。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const MODULE = fileURLToPath(new URL('../modules/auto-fetch.js', import.meta.url));
const PREF = 'extensions.zotero-graph.autoFetchOnNewItem';
const flush = () => new Promise(r => setImmediate(r));
const arr = v => Array.from(v || []);

function makeItem(id, overrides) {
  return Object.assign({
    id,
    deleted: false,
    isFeedItem: false,
    isRegularItem() { return true; },
    getField(field) { return field === 'title' ? 'A Title ' + id : ''; }
  }, overrides || {});
}

function makeHarness(opts = {}) {
  const state = {
    pref: opts.pref, // undefined 表示偏好没写过；模块应按关闭处理
    relations: opts.relations || (() => null),
    fetchImpl: opts.fetchImpl || null,
    fetched: [],
    notified: [],
    refreshed: [],
    timers: [],
    items: new Map(),
    observer: null,
    observerTypes: null,
    observerID: null,
    unregistered: null,
    prefKeys: []
  };
  const context = {
    console, JSON, Promise, Date, Math, Object, String, Number, Array, Error, Set, Map,
    setTimeout(fn, ms) {
      const id = state.timers.length + 1;
      state.timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = state.timers.find(x => x.id === id);
      if (t) t.cleared = true;
    },
    Zotero: {
      debug() {},
      Prefs: {
        get(key, global) {
          state.prefKeys.push(key);
          assert.equal(global, true);
          return state.pref;
        }
      },
      Notifier: {
        registerObserver(observer, types, id) {
          state.observer = observer;
          state.observerTypes = types;
          state.observerID = id;
          return id;
        },
        unregisterObserver(id) {
          state.unregistered = id;
          state.observer = null;
        }
      },
      Items: {
        get(id) { return state.items.get(id) || null; }
      }
    },
    ZoteroGraphRelations: {
      get(item) { return state.relations(item); }
    },
    ZoteroGraphItemPane: {
      async fetchRelations(item) {
        state.fetched.push(item.id);
        if (state.fetchImpl) return state.fetchImpl(item);
        return { ok: true };
      },
      notifyRelationsChanged(item) { state.notified.push(item.id); }
    },
    ZoteroGraph: {
      refreshSection(id) { state.refreshed.push(id); return true; }
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(MODULE, 'utf8'), context, { filename: MODULE });
  return { AutoFetch: context.ZoteroGraphAutoFetch, state };
}

test('默认关闭：偏好未设置或为 false 时，新增条目不入队、不抓取', async () => {
  for (const pref of [undefined, false]) {
    const { AutoFetch, state } = makeHarness({ pref });
    assert.equal(AutoFetch.isEnabled(), false);
    assert.equal(AutoFetch.init(), true);
    assert.deepEqual(arr(state.observerTypes), ['item'], '观察 item 事件');
    state.items.set(7, makeItem(7));
    state.observer.notify('add', 'item', [7]);
    assert.equal(AutoFetch.queue.length, 0, '关闭时不能入队');
    assert.equal(state.timers.length, 0, '关闭时不排定时器');
    await AutoFetch.drain();
    assert.deepEqual(state.fetched, [], '关闭时不能抓取');
  }
});

test('设置页：prefs.js 默认关闭，设置页有绑定该偏好的开关与说明文字', () => {
  const prefs = fs.readFileSync(fileURLToPath(new URL('../prefs.js', import.meta.url)), 'utf8');
  assert.ok(prefs.includes('pref("extensions.zotero-graph.autoFetchOnNewItem", false);'),
    '默认值必须显式写为 false');

  const xhtml = fs.readFileSync(fileURLToPath(new URL('../content/preferences.xhtml', import.meta.url)), 'utf8');
  assert.match(xhtml, /<html:input[^>]*id="zg-auto-fetch"[^>]*type="checkbox"[^>]*preference="extensions\.zotero-graph\.autoFetchOnNewItem"/,
    '复选框绑定偏好，由 Zotero 设置页自动读写与持久化');
  assert.match(xhtml, /<html:label[^>]*for="zg-auto-fetch"[^>]*>新建条目时自动生成引用和被引用数据<\/html:label>/);
  assert.match(xhtml, /默认关闭/);
  assert.match(xhtml, /批量导入|批量新增/);
});

test('开启后新建普通条目：延迟触发定时器 → 拉取 → 刷新引用与图谱两栏', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  state.items.set(7, makeItem(7));
  state.observer.notify('add', 'item', [7]);
  assert.deepEqual(arr(AutoFetch.queue), [7]);
  assert.equal(state.timers.length, 1);
  assert.equal(state.timers[0].ms, AutoFetch.DELAY_MS, '新建后延迟一小段时间再抓');
  assert.deepEqual(state.fetched, [], '定时器未到时不抓');

  state.timers[0].fn();
  await flush();
  assert.deepEqual(arr(state.fetched), [7]);
  assert.deepEqual(arr(state.notified), [7], '通知图谱栏刷新');
  assert.deepEqual(arr(state.refreshed), ['zotero-graph-references'], '引用栏也刷新');
  assert.equal(AutoFetch.queue.length, 0);
});

test('只抓普通文献条目：笔记/附件、已删除、信息流条目、已有记录的条目都跳过', async () => {
  const { AutoFetch, state } = makeHarness({
    pref: true,
    relations: item => (item.id === 4 ? { records: [{ paperId: 'X' }] } : null)
  });
  AutoFetch.init();
  state.items.set(1, makeItem(1, { isRegularItem: () => false })); // 笔记 / 附件
  state.items.set(2, makeItem(2, { deleted: true }));
  state.items.set(3, makeItem(3, { isFeedItem: true }));
  state.items.set(4, makeItem(4));
  state.items.set(5, makeItem(5));
  state.observer.notify('add', 'item', [1, 2, 3, 4, 5]);
  assert.deepEqual(arr(AutoFetch.queue), [1, 2, 3, 4, 5], '同一批 5 条未超上限，正常入队');
  await AutoFetch.drain();
  assert.deepEqual(arr(state.fetched), [5], '只抓符合条件的普通条目');
  assert.deepEqual(arr(state.notified), [5]);
});

test('事件过滤：modify / trash / delete 与非 item 类型不触发', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  state.items.set(7, makeItem(7));
  for (const [evt, type] of [['modify', 'item'], ['trash', 'item'], ['delete', 'item'], ['add', 'note'], ['add', 'collection']]) {
    state.observer.notify(evt, type, [7]);
  }
  assert.equal(AutoFetch.queue.length, 0);
  assert.equal(state.timers.length, 0);
  await AutoFetch.drain();
  assert.deepEqual(state.fetched, []);
});

test('批量导入/短时连续新建跳过：同批 6 条不抓；5 秒窗口内第 6 条清空队列；窗口过后恢复', async () => {
  // 同一批 6 条：整批跳过
  let h = makeHarness({ pref: true });
  h.AutoFetch.init();
  for (let i = 1; i <= 6; i++) h.state.items.set(i, makeItem(i));
  h.state.observer.notify('add', 'item', [1, 2, 3, 4, 5, 6]);
  assert.equal(h.AutoFetch.queue.length, 0);
  assert.equal(h.state.timers.length, 0);

  // 5 秒内逐条新增：前 5 条入队，第 6 条判定为突发，整批放弃
  h = makeHarness({ pref: true });
  h.AutoFetch.init();
  let clock = 100000;
  h.AutoFetch.now = () => clock;
  for (let i = 1; i <= 6; i++) h.state.items.set(i, makeItem(i));
  for (let i = 1; i <= 5; i++) h.state.observer.notify('add', 'item', [i]);
  assert.deepEqual(arr(h.AutoFetch.queue), [1, 2, 3, 4, 5]);
  clock += 1500;
  h.state.observer.notify('add', 'item', [6]);
  assert.equal(h.AutoFetch.queue.length, 0, '突发超限后清空待抓队列');
  await h.AutoFetch.drain();
  assert.deepEqual(arr(h.state.fetched), [], '批量突发一律不抓');

  // 窗口过后再新建：恢复正常
  clock += 6000;
  h.state.observer.notify('add', 'item', [6]);
  assert.deepEqual(arr(h.AutoFetch.queue), [6]);
  await h.AutoFetch.drain();
  assert.deepEqual(arr(h.state.fetched), [6]);
});

test('抓取中途关闭开关：剩余队列清空，不再继续抓', async () => {
  const { AutoFetch, state } = makeHarness({
    pref: true,
    fetchImpl: async () => { state.pref = false; return { ok: true }; }
  });
  AutoFetch.init();
  state.items.set(1, makeItem(1));
  state.items.set(2, makeItem(2));
  state.observer.notify('add', 'item', [1, 2]);
  await AutoFetch.drain();
  assert.deepEqual(arr(state.fetched), [1], '开关关闭后第二条不再抓');
  assert.equal(AutoFetch.queue.length, 0);
});

test('抓取失败不影响后续条目，也不通知刷新', async () => {
  const { AutoFetch, state } = makeHarness({
    pref: true,
    fetchImpl: async item => {
      if (item.id === 1) throw new Error('OpenAlex 503');
      return { ok: true };
    }
  });
  AutoFetch.init();
  state.items.set(1, makeItem(1));
  state.items.set(2, makeItem(2));
  state.observer.notify('add', 'item', [1, 2]);
  await AutoFetch.drain();
  assert.deepEqual(arr(state.fetched), [1, 2], '第一条失败后仍处理第二条');
  assert.deepEqual(arr(state.notified), [2], '失败的不通知刷新');
  assert.deepEqual(arr(state.refreshed), ['zotero-graph-references']);
});

test('init 注册 item 观察者；shutdown 注销观察者并清定时器与队列', () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  assert.equal(AutoFetch.init(), true);
  assert.equal(state.observerTypes.length, 1);
  assert.equal(state.observerTypes[0], 'item');
  state.items.set(9, makeItem(9));
  state.observer.notify('add', 'item', [9]);
  assert.equal(state.timers.length, 1);
  assert.equal(AutoFetch.queue.length, 1);

  AutoFetch.shutdown();
  assert.equal(state.unregistered, state.observerID, '注销观察者');
  assert.equal(state.timers[0].cleared, true, '清掉待触发的定时器');
  assert.equal(AutoFetch.queue.length, 0);
  assert.equal(AutoFetch._timer, null);
  // 注销后重复 init 能重新注册
  assert.equal(AutoFetch.init(), true);
  assert.equal(state.unregistered, state.observerID);
});

test('偏好键一致性：偏好没写过时 isEnabled 返回 false（不抛）', () => {
  const h = makeHarness({ pref: undefined });
  assert.equal(h.AutoFetch.isEnabled(), false);
  assert.equal(h.state.prefKeys[0], PREF);
});

test('空条目先不抓，补全标题保存（modify）后再抓；抓成后不再跟进；超过有效期不再跟进', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  let clock = 100000;
  AutoFetch.now = () => clock;

  let title = '';
  const blank = makeItem(8, { getField: f => (f === 'title' ? title : '') });
  state.items.set(8, blank);
  state.observer.notify('add', 'item', [8]);
  await AutoFetch.drain();
  assert.deepEqual(arr(state.fetched), [], '还没标题的空条目先不抓');
  assert.ok(AutoFetch._pending[8], '记入待补全表');

  // 用户补上标题并保存 → modify 触发抓取
  title = 'Filled Title';
  state.observer.notify('modify', 'item', [8]);
  assert.deepEqual(arr(AutoFetch.queue), [8]);
  await AutoFetch.drain();
  assert.deepEqual(arr(state.fetched), [8]);

  // 抓成之后再编辑（modify）不会反复抓
  title = 'Filled Title (typo fix)';
  state.observer.notify('modify', 'item', [8]);
  assert.equal(AutoFetch.queue.length, 0, '已抓过的不再跟 modify');

  // 空条目超过待补全有效期后补标题：不再跟进
  let title9 = '';
  state.items.set(9, makeItem(9, { getField: f => (f === 'title' ? title9 : '') }));
  state.observer.notify('add', 'item', [9]);
  await AutoFetch.drain();
  assert.deepEqual(arr(state.fetched), [8]);
  clock += AutoFetch.PENDING_TTL_MS + 1000;
  title9 = 'Too Late';
  state.observer.notify('modify', 'item', [9]);
  assert.equal(AutoFetch.queue.length, 0, '超过有效期后不再跟进');
});

test('关闭开关时清空待补全表：之后重新打开也不会补抓旧条目', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  state.items.set(11, makeItem(11, { getField: () => '' }));
  state.observer.notify('add', 'item', [11]);
  assert.ok(AutoFetch._pending[11]);
  state.pref = false;
  state.observer.notify('modify', 'item', [11]);
  assert.equal(AutoFetch._pending[11], undefined, '关闭时清空');
  state.pref = true;
  state.items.set(11, makeItem(11));
  state.observer.notify('modify', 'item', [11]);
  assert.equal(AutoFetch.queue.length, 0, '旧空条目不再被 modify 唤起');
});

test('id 归一化：非正整数被忽略，单值 id 也接受，重复 add 不重复排队', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  for (let i = 1; i <= 8; i++) state.items.set(i, makeItem(i));

  state.observer.notify('add', 'item', [0, -3, '7', 2.5, null, undefined, 7]);
  assert.deepEqual(arr(AutoFetch.queue), [7], '只留正整数 id');
  state.observer.notify('add', 'item', [7]);
  assert.deepEqual(arr(AutoFetch.queue), [7], '同一 id 重复 add 不重复排队');
  assert.equal(state.timers.length, 1, '已有定时器时不重复排');
  state.observer.notify('add', 'item', 8);
  assert.deepEqual(arr(AutoFetch.queue), [7, 8], '单个数字（非数组）也要接受');

  // 全部非法：不入队也不排定时器
  const blank = makeHarness({ pref: true });
  blank.AutoFetch.init();
  blank.state.observer.notify('add', 'item', [0, null, undefined, 'x']);
  assert.equal(blank.AutoFetch.queue.length, 0);
  assert.equal(blank.state.timers.length, 0);
});

test('modify：空条目保持待补全；条目已不存在时清掉待补全记录；非待补全条目直接忽略', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  state.items.set(21, makeItem(21, { getField: () => '' }));
  state.items.set(22, makeItem(22));
  state.observer.notify('add', 'item', [21]);
  await AutoFetch.drain();
  assert.ok(AutoFetch._pending[21], '空条目留在待补全表');

  // 仍然只有空标题：modify 不排队、也不删待补全记录
  state.observer.notify('modify', 'item', [21]);
  assert.equal(AutoFetch.queue.length, 0);
  assert.ok(AutoFetch._pending[21]);

  // 非待补全条目：modify 不做任何事
  state.observer.notify('modify', 'item', [22]);
  assert.equal(AutoFetch.queue.length, 0);

  // 条目被删掉：清掉待补全记录
  state.items.delete(21);
  state.observer.notify('modify', 'item', [21]);
  assert.equal(AutoFetch._pending[21], undefined);
});

test('process：不存在的条目返回 false 且不刷新任何面板', async () => {
  const { AutoFetch, state } = makeHarness({ pref: true });
  AutoFetch.init();
  assert.equal(await AutoFetch.process(404), false);
  assert.deepEqual(state.fetched, []);
  assert.deepEqual(state.notified, []);
  assert.deepEqual(state.refreshed, []);
});
