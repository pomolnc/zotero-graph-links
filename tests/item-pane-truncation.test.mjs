/**
 * P1 回归：截断不能静默——条目面板底栏要明确写出数据源返回数、上限与截断条数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createDocument, createElement } from './helpers/pane-harness.mjs';

function loadPane(opened) {
  const layoutFile = fileURLToPath(new URL('../modules/graph-layout.js', import.meta.url));
  const paneFile = fileURLToPath(new URL('../modules/item-pane.js', import.meta.url));
  const context = {
    console,
    Zotero: {
      debug() {},
      Utilities: { Internal: { openPreferences(id) { if (opened) opened.push(id); } } }
    },
    ZoteroGraphRelations: {
      stats(entry) {
        const counts = (entry && entry.counts) || { references: 0, citations: 0 };
        return {
          references: counts.references || 0,
          citations: counts.citations || 0,
          total: (counts.references || 0) + (counts.citations || 0)
        };
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(layoutFile, 'utf8'), context, { filename: layoutFile });
  vm.runInContext(fs.readFileSync(paneFile, 'utf8'), context, { filename: paneFile });
  return context.ZoteroGraphItemPane;
}

function textOf(node) {
  if (!node) return '';
  let out = node.textContent || '';
  for (const child of node.children || []) out += textOf(child);
  return out;
}

function render(entry, opened) {
  const Pane = loadPane(opened);
  const doc = createDocument();
  const body = createElement('div', 'html');
  body.ownerDocument = doc;
  const status = createElement('span', 'html');
  Pane.paintReferences({ body, status }, entry);
  const footer = body.children.find(node => /zgp-foot/.test((node.attrs && node.attrs.class) || ''));
  return { footer, status, body, Pane };
}

test('截断的条目在面板底栏显示返回数、上限与截断数', () => {
  const { footer } = render({
    updatedAt: Date.now(),
    counts: { references: 2, citations: 2 },
    totals: { references: 4, citations: 3 },
    truncated: { references: 2, citations: 1, total: 3, limit: 2 },
    records: []
  });
  assert.ok(footer, '底栏必须存在');
  assert.match(textOf(footer), /数据源返回 引用 4 · 被引 3/);
  assert.match(textOf(footer), /每侧上限 2 条/);
  assert.match(textOf(footer), /已截断 3 条/);
  assert.match(textOf(footer), /每侧保存记录上限/);
});

test('未截断的条目底栏不出现截断提示', () => {
  const { footer } = render({
    updatedAt: Date.now(),
    counts: { references: 1, citations: 0 },
    totals: { references: 1, citations: 0 },
    truncated: { references: 0, citations: 0, total: 0, limit: 300 },
    records: []
  });
  assert.ok(footer);
  assert.doesNotMatch(textOf(footer), /已截断/);
  assert.match(textOf(footer), /已保存到本地/);
});

test('两侧上限不同时按 limits 分别显示引用与被引上限', () => {
  const { footer } = render({
    updatedAt: Date.now(),
    counts: { references: 2, citations: 1 },
    totals: { references: 5, citations: 100 },
    truncated: {
      references: 3, citations: 99, total: 102,
      limit: 200, limits: { references: 200, citations: 20 }
    },
    records: []
  });
  assert.ok(footer);
  assert.match(textOf(footer), /上限 引用 200 条 · 被引 20 条/);
  assert.doesNotMatch(textOf(footer), /每侧上限/);
  assert.match(textOf(footer), /已截断 102 条/);
});

test('页脚拆成状态行与截断行：状态行不含截断数字，截断行的「调大上限」直达设置面板', () => {
  const opened = [];
  const { footer, Pane } = render({
    updatedAt: Date.now(),
    counts: { references: 2, citations: 2 },
    totals: { references: 4, citations: 3 },
    truncated: { references: 2, citations: 1, total: 3, limit: 2 },
    records: []
  }, opened);
  assert.ok(footer, '底栏必须存在');
  const statusLine = footer.children.find(c => /zgp-foot-status/.test((c.attrs && c.attrs.class) || ''));
  const truncLine = footer.children.find(c => /zgp-foot-trunc/.test((c.attrs && c.attrs.class) || ''));
  assert.ok(statusLine && truncLine, '状态行与截断行分开两行');
  assert.match(statusLine.textContent, /数据源 OpenAlex · 更新于/);
  assert.match(statusLine.textContent, /已保存到本地/);
  assert.doesNotMatch(textOf(statusLine), /已截断|数据源返回/, '截断信息不挤在状态行里');
  assert.match(textOf(truncLine), /已截断 3 条：数据源返回 引用 4 · 被引 3，每侧上限 2 条/);

  const link = truncLine.children.find(c => c.tag === 'button' && /zgp-linkbtn/.test((c.attrs && c.attrs.class) || ''));
  assert.ok(link, '截断行带可点入口');
  assert.match(link.textContent, /调大「每侧保存记录上限」/);
  assert.equal(Pane.PREF_PANE_ID, 'zotero-graph-prefs');
  let stopped = false;
  link.listeners.click[0]({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true, '点击链接不冒泡成整行打开条目');
  assert.deepEqual(opened, ['zotero-graph-prefs'], '链接打开插件自己的设置面板');

  // 面板 id 必须和 bootstrap.js 注册时写死的 id 一致，否则点了设置页不会选中本插件
  const bootstrap = fs.readFileSync(fileURLToPath(new URL('../bootstrap.js', import.meta.url)), 'utf8');
  assert.ok(bootstrap.includes("id: 'zotero-graph-prefs'"), 'bootstrap 注册的面板 id 必须与页脚链接一致');
});
