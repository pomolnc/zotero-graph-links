/**
 * 图谱窗口启动器：窗口里不许再加载 modules/*.js。
 *
 * 这条用例直接跑 content/graph-boot.js 本身（不是它的复制品）：
 * 桩一个 window/document/Services，断言它只加载了 content/graph.js，
 * 并且核心缺失时把话说在 #bootStatus 上，而不是回退到逐个 loadSubScript。
 * 回退是最危险的那种"修复"——它会把第二份副本重新造出来，症状消失但根因回来了。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const BOOT = fileURLToPath(new URL('../content/graph-boot.js', import.meta.url));
const SCRIPT_ROOT = 'file:///plugin/root/';

function makeElement() {
  return {
    textContent: '',
    className: '',
    removed: false,
    remove() { this.removed = true; }
  };
}

/**
 * @param {object} opts
 *  - slot: Zotero.__zoteroGraph 的内容；传 undefined 表示槽位不存在
 *  - args: window.arguments[0]
 *  - failGraphLoad: 让 content/graph.js 加载抛错
 */
function runBoot(opts = {}) {
  const elements = new Map([['bootStatus', makeElement()], ['status', makeElement()]]);
  const loaded = [];
  const inits = [];
  const scope = {
    console, JSON, Promise, Object, String, Error, Array, Date, Math,
    document: {
      getElementById: id => elements.get(id) || null
    },
    Services: {
      scriptloader: {
        loadSubScript(path, target) {
          loaded.push(path);
          if (opts.failGraphLoad && /content\/graph\.js$/.test(path)) {
            throw new Error('boom');
          }
          if (/content\/graph\.js$/.test(path)) {
            target.ZoteroGraphUI = { init: args => inits.push(args) };
          }
          // 任何 modules/*.js 若被加载，这里会留下记录，用例直接判失败
        }
      }
    },
    Zotero: Object.assign({ debug: () => {} }, opts.zoteroExtra || {})
  };
  if ('slot' in opts) scope.Zotero.__zoteroGraph = opts.slot;
  if (!opts.noZotero) {
    // 保留 Zotero，让"核心缺失"走到可读报错分支
  }
  scope.window = scope;
  scope.arguments = [opts.args || { scriptRoot: SCRIPT_ROOT }];

  vm.createContext(scope);
  vm.runInContext(fs.readFileSync(BOOT, 'utf8'), scope, { filename: BOOT });

  return { scope, loaded, inits, boot: elements.get('bootStatus'), status: elements.get('status') };
}

/** 一个正常登记过 8 个模块的槽位 */
function goodSlot(core) {
  return {
    version: 2,
    core,
    names: {
      cache: 'ZoteroGraphCache',
      identity: 'ZoteroGraphIdentity',
      relations: 'ZoteroGraphRelations',
      similarity: 'ZoteroGraphSimilarity',
      semanticScholar: 'ZoteroGraphS2',
      openalex: 'ZoteroGraphOpenAlex',
      layout: 'ZoteroGraphLayout',
      itemPane: 'ZoteroGraphItemPane'
    },
    modules: {
      cache: { kind: 'cache' },
      identity: { kind: 'identity' },
      relations: { kind: 'relations' },
      similarity: { kind: 'similarity' },
      semanticScholar: { kind: 's2' },
      openalex: { kind: 'openalex' },
      layout: { kind: 'layout' },
      itemPane: { kind: 'item-pane' }
    },
    missing: []
  };
}

const fakeCore = {
  bind(win, slot) {
    const bound = [];
    for (const [key, globalName] of Object.entries(slot.names)) {
      const value = slot.modules[key];
      if (!value) continue;
      win[globalName] = value;
      bound.push(key);
    }
    return { bound, slot };
  }
};

test('启动器只加载 content/graph.js，一个 modules/*.js 都不碰', () => {
  const slot = goodSlot(fakeCore);
  const { loaded, boot } = runBoot({ slot });

  assert.deepEqual(loaded, [SCRIPT_ROOT + 'content/graph.js'], '窗口只该加载视图控制器');
  assert.equal(loaded.filter(p => /modules\//.test(p)).length, 0, '禁止在窗口加载共享模块');
  assert.equal(boot.removed, true, '成功启动后移除 boot 提示条');
});

test('绑定后窗口全局名就是槽位里的同一引用', () => {
  const slot = goodSlot(fakeCore);
  const { scope } = runBoot({ slot });
  assert.equal(scope.ZoteroGraphRelations, slot.modules.relations);
  assert.equal(scope.ZoteroGraphCache, slot.modules.cache);
  assert.equal(scope.ZoteroGraphS2, slot.modules.semanticScholar);
});

test('init 收到的是 window.arguments[0]', () => {
  const args = { scriptRoot: SCRIPT_ROOT, autoBuild: true, itemIDs: [7] };
  const { inits } = runBoot({ slot: goodSlot(fakeCore), args });
  assert.equal(inits.length, 1, 'init 必须恰好调用一次');
  assert.deepEqual(inits[0], args);
});

test('槽位不存在时给出可读报错，且不加载任何脚本', () => {
  const { loaded, boot, status } = runBoot({});
  assert.match(boot.textContent, /核心未登记|重启 Zotero/);
  assert.match(status.textContent, /初始化失败/);
  assert.deepEqual(loaded, [], '核心缺失时连 graph.js 都不该盲加载，更不能回退去加载模块');
});

test('缺少必需模块时点名缺了谁，不静默继续', () => {
  const slot = goodSlot(fakeCore);
  delete slot.modules.cache;
  const core = {
    bind(win, s) {
      for (const [key, globalName] of Object.entries(s.names)) {
        const value = s.modules[key];
        if (!value) continue;
        win[globalName] = value;
      }
      if (!s.modules.cache) throw new Error('模块缺失：cache（插件启动时未加载，请重装插件或重启 Zotero）');
      return { bound: Object.keys(s.names), slot: s };
    }
  };
  slot.core = core;
  const { boot, loaded } = runBoot({ slot });
  assert.match(boot.textContent, /cache/);
  assert.deepEqual(loaded, [], '缺模块时不许回退到 loadSubScript');
});

test('槽位是旧版本（没有 core.bind）时明确拒绝', () => {
  const slot = goodSlot(undefined);
  const { boot } = runBoot({ slot });
  assert.match(boot.textContent, /登记表|bind|核心/);
});

test('graph.js 加载失败时把原因写在可见位置', () => {
  const { boot } = runBoot({ slot: goodSlot(fakeCore), failGraphLoad: true });
  assert.match(boot.textContent, /graph\.js/);
  assert.match(boot.textContent, /失败/);
});

test('缺少插件根路径时报错，不去猜 chrome URL', () => {
  const { loaded, boot } = runBoot({ slot: goodSlot(fakeCore), args: {} });
  assert.match(boot.textContent, /scriptRoot|rootURI/);
  assert.deepEqual(loaded, [], '没根路径就不该猜路径加载');
});
