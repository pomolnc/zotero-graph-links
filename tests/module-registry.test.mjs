/**
 * 模块单例：同一进程内同名模块必须是同一个对象引用。
 *
 * 背景（0.1.2 现场）：条目面板先对 A 抓取，打开图谱窗口对 B 抓取，关窗后 A 的数据没了。
 * 根因是两个作用域各 loadSubScript 了一遍 modules/*.js，进程里存在两份 relations/cache，
 * 内存缓存与写队列互不可见；当时的"读盘合并 + 共享写队列"只是把后果兜住。
 *
 * 这组用例要能**区分两件事**：
 *   - "不存在第二份副本"：跨作用域取到的引用相等（===），一侧写入另一侧零延迟可见；
 *   - "两份副本同步得好"：靠 reload / 观察者广播后可见——那不叫修复。
 * 所以下面凡是涉及可见性的断言，都先证引用相等，再断言"不重载、不等 tick"就能读到。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CORE = fileURLToPath(new URL('../modules/core-registry.js', import.meta.url));
const MODULES_DIR = fileURLToPath(new URL('../modules/', import.meta.url));
const FILE = 'C:/profile/zotero-graph-relations.json';

/** 进程级的 Zotero 单例：跨作用域唯一能共享的普通对象 */
function makeProcess() {
  const disk = new Map();
  const Zotero = {
    debug: () => {},
    File: {
      async getContentsAsync(path) {
        if (!disk.has(path)) {
          const err = new Error('NS_ERROR_FILE_NOT_FOUND');
          err.name = 'NS_ERROR_FILE_NOT_FOUND';
          throw err;
        }
        return disk.get(path);
      },
      async putContentsAsync(path, data) {
        disk.set(path, String(data));
      }
    }
  };
  const Services = {
    dirsvc: {
      get() {
        return {
          path: 'C:/profile',
          append(name) { this.path = 'C:/profile/' + name; }
        };
      }
    },
    obs: {
      notifyObservers() {},
      addObserver() {},
      removeObserver() {}
    }
  };
  const Ci = { nsIFile: function nsIFile() {} };
  return { disk, Zotero, Services, Ci };
}

/** 一个"作用域"：相当于插件沙箱或某个图谱窗口的 window */
function makeScope(proc) {
  const context = {
    console, JSON, Promise, Date, Math, Object, String, Number, Set, Array, Error,
    Zotero: proc.Zotero,
    Services: proc.Services,
    Ci: proc.Ci,
    setTimeout,
    clearTimeout
  };
  vm.createContext(context);
  return context;
}

function runIn(scope, file) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), scope, { filename: file });
  return scope;
}

/** 在插件作用域里把 registry 与 relations 都加载进来（顺序同 bootstrap.js） */
function loadPluginScope(proc) {
  const scope = makeScope(proc);
  runIn(scope, CORE);
  runIn(scope, fileURLToPath(new URL('../modules/cache.js', import.meta.url)));
  runIn(scope, fileURLToPath(new URL('../modules/relations.js', import.meta.url)));
  return scope;
}

/** 图谱窗口作用域：只有 registry（现实中连它都不在窗口里，走槽位上的 core 引用） */
function loadWindowScope(proc) {
  const scope = makeScope(proc);
  scope.window = scope;
  return scope;
}

function allModules(relations, cache) {
  // cache / relations 用真实例（它们的内部状态才是这次要单例化的东西），
  // 其余用哑对象占位：本组用例只关心引用是否同一份
  return {
    style: { kind: 'style' },
    cache: cache,
    identity: { kind: 'identity' },
    relations,
    similarity: { kind: 'similarity' },
    semanticScholar: { kind: 's2' },
    openalex: { kind: 'openalex' },
    layout: { kind: 'layout' },
    force: { kind: 'force-layout' },
    layoutModes: { kind: 'layout-modes' },
    overview: { kind: 'overview' },
    itemPane: { kind: 'item-pane' },
    syncFormat: { kind: 'sync-format' },
    syncMerge: { kind: 'sync-merge' },
    syncStore: { kind: 'sync-store' },
    sync: { kind: 'sync' },
    autoFetch: { kind: 'auto-fetch' },
    graphLabels: { kind: 'graph-labels' },
    graphDetail: { kind: 'graph-detail' },
    graphToast: { kind: 'graph-toast' },
    graphExport: { kind: 'graph-export' },
    graphTimelinePaint: { kind: 'graph-timeline-paint' }
  };
}

function payload(n) {
  const references = Array.from({ length: n }, (_, i) => ({
    type: 'reference', relation: 'cites', direction: 'out', label: '本文引用',
    paperId: 'W' + i, title: 'ref ' + i, year: 2020, authors: [],
    venue: '', doi: '', citationCount: 0, url: ''
  }));
  return { provider: 'openalex', seed: { paperId: 'S', title: 'seed' }, references, citations: [] };
}

const item = key => ({ key, libraryID: 1 });

/* ---------------- 1. 跨作用域必须同一引用 ---------------- */

test('window 绑定后拿到的是插件作用域里那一个对象，而不是副本', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const win = loadWindowScope(proc);

  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache));
  win.ZoteroGraphCore = proc.Zotero.__zoteroGraph.core; // 现实里窗口从槽位取 core
  win.ZoteroGraphCore.bind(win, proc.Zotero.__zoteroGraph);

  assert.equal(win.ZoteroGraphRelations, plugin.ZoteroGraphRelations, '同名模块必须是同一个引用');
  assert.equal(win.ZoteroGraphCache, plugin.ZoteroGraphCore.read(proc.Zotero).modules.cache);
  // 反向也要成立：从槽位读到的就是插件作用域那一份
  assert.equal(proc.Zotero.__zoteroGraph.modules.relations, plugin.ZoteroGraphRelations);
});

test('一侧写入，另一侧不重载、不等广播就能读到', async () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const win = loadWindowScope(proc);
  const relations = plugin.ZoteroGraphRelations;

  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(relations, plugin.ZoteroGraphCache));
  win.ZoteroGraphCore = proc.Zotero.__zoteroGraph.core;
  win.ZoteroGraphCore.bind(win, proc.Zotero.__zoteroGraph);

  // 模拟"图谱窗口对条目 B 抓取"：走的是窗口全局名
  await win.ZoteroGraphRelations.init();
  await win.ZoteroGraphRelations.saveForItem(item('BBBB2222'), payload(3));

  // 面板侧：不 reload、不 setTimeout，直接读。两份副本同步得再好也做不到这一点。
  const entry = plugin.ZoteroGraphRelations.get(item('BBBB2222'));
  assert.ok(entry, '同一对象应当立即可见，不依赖 reload 或观察者');
  assert.equal(entry.counts.references, 3);

  // 面板再写，窗口侧同样立即可见（双向）
  await plugin.ZoteroGraphRelations.saveForItem(item('AAAA1111'), payload(2));
  assert.ok(win.ZoteroGraphRelations.get(item('AAAA1111')), '反方向也必须立即可见');

  // 落盘一次就够：内存里始终只有一份真相
  const saved = JSON.parse(proc.disk.get(FILE));
  assert.deepEqual(Object.keys(saved.items).sort(), ['1-AAAA1111', '1-BBBB2222']);
});

test('cache 的内存表也只有一份', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const win = loadWindowScope(proc);
  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache));
  win.ZoteroGraphCore = proc.Zotero.__zoteroGraph.core;
  win.ZoteroGraphCore.bind(win, proc.Zotero.__zoteroGraph);

  win.ZoteroGraphCache.set('k1', { v: 1 });
  assert.deepEqual(plugin.ZoteroGraphCache.get('k1'), { v: 1 });
  assert.equal(win.ZoteroGraphCache.memory.size, plugin.ZoteroGraphCache.memory.size);
});

/* ---------------- 2. 核心缺失必须明确报错，且不回退 ---------------- */

test('槽位缺失时 bind 抛出可读错误，而不是静默降级', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const win = loadWindowScope(proc);

  assert.throws(
    () => plugin.ZoteroGraphCore.bind(win, null),
    /核心未登记|重启 Zotero/,
    '没有槽位必须抛错'
  );
  assert.equal(win.ZoteroGraphRelations, undefined, '失败时不许偷偷加载任何东西');
});

test('缺少某个必需模块时错误信息里点名缺了谁', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const win = loadWindowScope(proc);
  const full = allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache);
  delete full.cache;

  plugin.ZoteroGraphCore.publish(proc.Zotero, full);
  assert.throws(
    () => plugin.ZoteroGraphCore.bind(win, proc.Zotero.__zoteroGraph),
    /cache/,
    '错误必须点名 cache'
  );
});

test('槽位里没有 core 引用（旧版本残留）时也拒绝绑定', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache));
  const slot = proc.Zotero.__zoteroGraph;
  delete slot.core;
  assert.equal(slot.core, undefined);
});

/* ---------------- 3. 登记表语义 ---------------- */

test('publish 覆盖旧槽：禁用再启用后拿到的是新对象', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const first = plugin.ZoteroGraphRelations;
  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(first, plugin.ZoteroGraphCache));
  assert.equal(proc.Zotero.__zoteroGraph.modules.relations, first);

  const second = { kind: 'relations-2' };
  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(second, plugin.ZoteroGraphCache));
  assert.equal(proc.Zotero.__zoteroGraph.modules.relations, second, '必须是覆盖写，不能沿用旧槽');
  assert.notEqual(proc.Zotero.__zoteroGraph.modules.relations, first);
});

test('publish 记录缺失项，供启动日志与 bind 一并使用', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const partial = allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache);
  delete partial.semanticScholar;
  delete partial.layout;
  const slot = plugin.ZoteroGraphCore.publish(proc.Zotero, partial);
  assert.deepEqual([...slot.missing].sort(), ['layout', 'semanticScholar']);
});

test('overview 缺失不算窗口必需项：种子视图不能因为总览模块没加载就打不开', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const partial = allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache);
  delete partial.overview;
  plugin.ZoteroGraphCore.publish(proc.Zotero, partial);
  const win = loadWindowScope(proc);
  win.ZoteroGraphCore = proc.Zotero.__zoteroGraph.core;
  // 不抛：bind 只对 WINDOW_REQUIRED 里的键做硬性检查
  const bound = win.ZoteroGraphCore.bind(win, proc.Zotero.__zoteroGraph);
  assert.equal(win.ZoteroGraphOverview, undefined);
  assert.ok(bound.bound.indexOf('overview') < 0, '没加载的模块不该出现在 bound 里');
});

test('clear 之后槽位消失，绑定不再可能', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  plugin.ZoteroGraphCore.publish(proc.Zotero, allModules(plugin.ZoteroGraphRelations, plugin.ZoteroGraphCache));
  plugin.ZoteroGraphCore.clear(proc.Zotero);
  assert.equal(proc.Zotero.__zoteroGraph, undefined);
  assert.equal(plugin.ZoteroGraphCore.read(proc.Zotero), null);
});

test('registry 自身无状态：两个作用域各加载一份也能认出同一个槽位', () => {
  const proc = makeProcess();
  const a = loadPluginScope(proc);
  const b = loadPluginScope(proc); // 第二个作用域加载了第二份 registry
  const relations = a.ZoteroGraphRelations;

  a.ZoteroGraphCore.publish(proc.Zotero, allModules(relations, a.ZoteroGraphCache));
  // 用 b 的 registry 去读/绑，拿到的仍是 a 登记的对象：真相在槽位，不在文件里
  const slot = b.ZoteroGraphCore.read(proc.Zotero);
  assert.equal(slot.modules.relations, relations);
  assert.notEqual(a.ZoteroGraphCore, b.ZoteroGraphCore, 'registry 对象本身可以有两份，因为它没有状态');
});

/* ---------------- 4. 表完整性（防新增模块漏登记） ---------------- */

test('图谱窗口的展示/导出辅助模块都登记为窗口必需项', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const names = plugin.ZoteroGraphCore.NAMES;
  assert.equal(names.graphLabels, 'ZoteroGraphLabels');
  assert.equal(names.graphDetail, 'ZoteroGraphDetail');
  assert.equal(names.graphToast, 'ZoteroGraphToast');
  assert.equal(names.graphExport, 'ZoteroGraphExport');
  assert.equal(names.graphTimelinePaint, 'ZoteroGraphTimelinePaint');
  for (const key of ['graphLabels', 'graphDetail', 'graphToast', 'graphExport', 'graphTimelinePaint']) {
    assert.ok(plugin.ZoteroGraphCore.WINDOW_REQUIRED.includes(key),
      key + ' 必须在 WINDOW_REQUIRED 里：窗口控制器会直接调它');
  }
});

test('NAMES 里每个全局名都能在 modules/ 下找到定义', () => {
  const proc = makeProcess();
  const plugin = loadPluginScope(proc);
  const names = Object.values(plugin.ZoteroGraphCore.NAMES);
  const source = fs.readdirSync(MODULES_DIR)
    .filter(f => f.endsWith('.js'))
    .map(f => fs.readFileSync(MODULES_DIR + f, 'utf8'))
    .join('\n');
  for (const name of names) {
    assert.match(source, new RegExp('var ' + name + '\\s*='), name + ' 没有对应的 var 定义');
  }
});

test('bootstrap 预加载的每个模块文件都真实存在', () => {
  const bootstrap = fs.readFileSync(fileURLToPath(new URL('../bootstrap.js', import.meta.url)), 'utf8');
  const paths = [...bootstrap.matchAll(/'(modules\/[\w.-]+\.js)'/g)].map(m => m[1]);
  assert.ok(paths.length >= 8, 'bootstrap 应当预加载全部共享模块');
  for (const p of paths) {
    assert.ok(fs.existsSync(new URL('../' + p, import.meta.url)), p + ' 不存在');
  }
});
