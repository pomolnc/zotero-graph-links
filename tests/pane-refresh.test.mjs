/**
 * 回归：栏目之间的刷新一致性。
 *
 * 背景（2026-12 现场）：条目面板「引用与施引」点获取后列出 46 条，下方「关系图谱」
 * 仍显示"暂无关系数据"。根因是两栏各挂各的 section、各自只在挂载时读一次本地记录，
 * 抓取成功后只重绘了列表栏。
 *
 * 这里守三件事：
 *   1. 列表栏抓取成功后能主动刷新图谱栏（refreshSection 走 Zotero 官方 refresh 钩子）；
 *   2. 已销毁的 section 不会被 refresh，且会从登记表里剔除；
 *   3. 内存落后于磁盘时能强制重读，而不是逼用户重新联网抓一遍。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

function loadModule(relativePath, globals) {
  const file = fileURLToPath(new URL(relativePath, import.meta.url));
  const context = Object.assign({ console }, globals || {});
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}

const silentZotero = { debug: () => {} };

/* ---------------- refreshSection ---------------- */

test('refreshSection calls the live hook and reports success', () => {
  const { ZoteroGraph } = loadModule('../main.js', { Zotero: silentZotero });
  let calls = 0;
  const body = { isConnected: true };
  ZoteroGraph.trackSectionRefresh('zotero-graph-network', body, () => { calls++; });
  assert.equal(ZoteroGraph.refreshSection('zotero-graph-network'), true);
  assert.equal(calls, 1);
});

test('refreshSection returns false when no hook was registered', () => {
  const { ZoteroGraph } = loadModule('../main.js', { Zotero: silentZotero });
  assert.equal(ZoteroGraph.refreshSection('zotero-graph-references'), false);
});

test('refreshSection skips detached sections and prunes them', () => {
  const { ZoteroGraph } = loadModule('../main.js', { Zotero: silentZotero });
  const dead = { isConnected: false };
  let deadCalls = 0;
  let liveCalls = 0;
  ZoteroGraph.trackSectionRefresh('p', dead, () => { deadCalls++; });
  ZoteroGraph.trackSectionRefresh('p', { isConnected: true }, () => { liveCalls++; });

  assert.equal(ZoteroGraph.refreshSection('p'), true);
  assert.equal(deadCalls, 0, 'detached section must not be refreshed');
  assert.equal(liveCalls, 1);
  // 死实例已被剔掉，再刷只剩一个活着的
  assert.equal(ZoteroGraph._paneRefresh.get('p').length, 1);
});

test('trackSectionRefresh ignores a missing refresh callback', () => {
  const { ZoteroGraph } = loadModule('../main.js', { Zotero: silentZotero });
  ZoteroGraph.trackSectionRefresh('p', { isConnected: true }, undefined);
  assert.equal(ZoteroGraph.refreshSection('p'), false);
});

test('refreshSection survives a throwing hook', () => {
  const { ZoteroGraph } = loadModule('../main.js', { Zotero: silentZotero });
  ZoteroGraph.trackSectionRefresh('p', { isConnected: true }, () => { throw new Error('boom'); });
  assert.equal(ZoteroGraph.refreshSection('p'), false);
});

test('unregisterItemPanes clears tracked refreshes', () => {
  const manager = { unregisterSection: () => true };
  const { ZoteroGraph } = loadModule('../main.js', {
    Zotero: Object.assign({}, silentZotero, { ItemPaneManager: manager }),
  });
  ZoteroGraph.trackSectionRefresh('p', { isConnected: true }, () => {});
  ZoteroGraph.unregisterItemPanes();
  assert.equal(ZoteroGraph._paneRefresh.size, 0);
});

/* ---------------- 栏目标题摘要 ---------------- */

test('both panes show the same summary so a stale pane is visible', () => {
  const { ZoteroGraphItemPane } = loadModule('../modules/item-pane.js', {
    Zotero: silentZotero,
    ZoteroGraphRelations: { stats: () => ({ references: 26, citations: 20, total: 46 }) },
  });
  const shot = [];
  const refsCtx = { setSummary: text => shot.push(text) };
  const netCtx = { setSummary: text => shot.push(text) };

  ZoteroGraphItemPane.applySummary(refsCtx, { records: [] });
  ZoteroGraphItemPane.applySummary(netCtx, { records: [] });
  assert.equal(shot[0], shot[1]);
  assert.equal(shot[0], '引用 26 · 施引 20');

  shot.length = 0;
  ZoteroGraphItemPane.applySummary(refsCtx, null);
  assert.equal(shot[0], '未获取');
});

test('applySummary tolerates a missing setSectionSummary hook', () => {
  const { ZoteroGraphItemPane } = loadModule('../modules/item-pane.js', {
    Zotero: silentZotero,
    ZoteroGraphRelations: { stats: () => ({ references: 1, citations: 0, total: 1 }) },
  });
  // 旧版 Zotero 或兜底重挂路径拿不到该回调，不能因此抛错
  assert.doesNotThrow(() => ZoteroGraphItemPane.applySummary({}, { records: [] }));
});

/* ---------------- 通知图谱栏：官方钩子优先，DOM 兜底 ---------------- */

test('notifyRelationsChanged prefers the official section refresh', () => {
  let remount = 0;
  const { ZoteroGraphItemPane } = loadModule('../modules/item-pane.js', {
    Zotero: Object.assign({}, silentZotero, {
      getMainWindow: () => { remount++; return { document: { querySelector: () => null } }; },
    }),
    ZoteroGraphRelations: { stats: () => ({}) },
    ZoteroGraph: { refreshSection: () => true },
  });
  assert.equal(ZoteroGraphItemPane.notifyRelationsChanged({ key: 'K' }), true);
  assert.equal(remount, 0, 'official refresh succeeded, fallback must not run');
});

test('notifyRelationsChanged falls back to remounting the live body', () => {
  let mounted = 0;
  const body = { ownerDocument: { createElementNS: () => ({ setAttribute() {} }) } };
  const { ZoteroGraphItemPane } = loadModule('../modules/item-pane.js', {
    Zotero: Object.assign({}, silentZotero, {
      getMainWindow: () => ({
        document: { querySelector: () => ({ querySelector: () => body }) },
      }),
    }),
    ZoteroGraphRelations: { stats: () => ({}) },
    ZoteroGraph: { refreshSection: () => false },
  });
  // 只验证分支走向：真挂载依赖 DOM，这里替换掉 mountNetwork 计数
  ZoteroGraphItemPane.mountNetwork = () => { mounted++; };
  assert.equal(ZoteroGraphItemPane.notifyRelationsChanged({ key: 'K' }), true);
  assert.equal(mounted, 1);
});

/* ---------------- 强制重读本地文件 ---------------- */

function relationStore(initial) {
  // 按路径存：关系数据和审计日志是两个文件，共用一个槽位会让日志把 JSON 覆盖掉
  const DATA = 'C:/fake/zotero-graph-relations.json';
  const files = new Map([[DATA, initial]]);
  const state = {
    get content() { return files.get(DATA); },
    set content(v) { files.set(DATA, v); }
  };
  const globals = {
    Services: {
      dirsvc: {
        get: () => ({
          path: 'C:/fake',
          append(name) { this.path = 'C:/fake/' + name; }
        })
      }
    },
    Ci: { nsIFile: {} },
    Zotero: {
      debug: () => {},
      File: {
        getContentsAsync: async path => {
          if (!files.has(path)) throw new Error('NS_ERROR_FILE_NOT_FOUND');
          return files.get(path);
        },
        putContentsAsync: async (path, text) => { files.set(path, text); },
      },
    },
  };
  return { state, globals };
}

test('relations reload picks up records written by another window', async () => {
  const { state, globals } = relationStore(JSON.stringify({
    version: 1,
    items: { '1-KEY1': { updatedAt: 1, records: [{ type: 'reference' }] } },
  }));
  const { ZoteroGraphRelations } = loadModule('../modules/relations.js', globals);

  await ZoteroGraphRelations.init();
  const item1 = { libraryID: 1, key: 'KEY1' };
  const item2 = { libraryID: 1, key: 'KEY2' };
  assert.equal(ZoteroGraphRelations.get(item1).records.length, 1);
  assert.equal(ZoteroGraphRelations.get(item2), null);

  // 另一个窗口写入了 KEY2：内存里仍是旧快照，init() 不会再读盘
  state.content = JSON.stringify({
    version: 1,
    items: {
      '1-KEY1': { updatedAt: 1, records: [{ type: 'reference' }] },
      '1-KEY2': { updatedAt: 2, records: [{ type: 'citation' }] },
    },
  });
  await ZoteroGraphRelations.init();
  assert.equal(ZoteroGraphRelations.get(item2), null, 'init must stay a no-op once loaded');

  await ZoteroGraphRelations.reload();
  assert.equal(ZoteroGraphRelations.get(item2).records.length, 1);
  assert.equal(ZoteroGraphRelations.get(item1).records.length, 1);
});

test('relations reload does not lose the saved file when disk read fails', async () => {
  const { globals } = relationStore(JSON.stringify({ version: 1, items: {} }));
  globals.Zotero.File.getContentsAsync = async () => { throw new Error('EACCES'); };
  const { ZoteroGraphRelations } = loadModule('../modules/relations.js', globals);
  await ZoteroGraphRelations.reload();
  // 读失败时回到空结构，但 loaded 必须为 true，否则每次 get 都要重试读盘
  assert.equal(ZoteroGraphRelations.loaded, true);
  assert.equal(ZoteroGraphRelations.get({ libraryID: 1, key: 'X' }), null);
});

/* ---------------- 启动预读 ---------------- */

test('startup preloads relations once', () => {
  let calls = 0;
  const { ZoteroGraph } = loadModule('../main.js', {
    Zotero: silentZotero,
    ZoteroGraphRelations: {
      init: async () => { calls++; return { items: { '1-A': {} } }; }
    }
  });
  ZoteroGraph.init({ id: 'x', version: '1', rootURI: 'r://', chromeRegistered: true });
  assert.equal(calls, 1, '启动时应当预读一次');
});

test('startup preload tolerates a missing relations module', () => {
  const { ZoteroGraph } = loadModule('../main.js', { Zotero: silentZotero });
  assert.doesNotThrow(() => ZoteroGraph.init({ id: 'x', version: '1', rootURI: 'r://' }));
});
