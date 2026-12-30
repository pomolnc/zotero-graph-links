/**
 * P1 回归：截断不能静默——条目面板底栏要明确写出数据源返回数、上限与截断条数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createDocument, createElement, findAll } from './helpers/pane-harness.mjs';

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

test('未截断的条目没有底栏（数据源/更新时间/云端同步文案不再显示）', () => {
  const { footer, body, status } = render({
    updatedAt: Date.now(),
    counts: { references: 1, citations: 0 },
    totals: { references: 1, citations: 0 },
    truncated: { references: 0, citations: 0, total: 0, limit: 300 },
    records: []
  });
  assert.equal(footer, undefined, '未截断时不渲染底栏');
  assert.equal(status.getAttribute('hidden'), 'hidden', '正常加载时提示行保持隐藏');
  assert.doesNotMatch(textOf(body), /数据源 OpenAlex|已保存到本地|云端同步/);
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

test('底栏只留截断行：不再有状态行/云端同步行，截断行的「调大上限」直达设置面板', () => {
  const opened = [];
  const { footer, Pane } = render({
    updatedAt: Date.now(),
    counts: { references: 2, citations: 2 },
    totals: { references: 4, citations: 3 },
    truncated: { references: 2, citations: 1, total: 3, limit: 2 },
    records: []
  }, opened);
  assert.ok(footer, '截断时底栏必须存在');
  const truncLine = footer.children.find(c => /zgp-foot-trunc/.test((c.attrs && c.attrs.class) || ''));
  assert.ok(truncLine, '截断行存在');
  assert.ok(!footer.children.some(c => /zgp-foot-status|zgp-foot-sync/.test((c.attrs && c.attrs.class) || '')),
    '状态行与云端同步行已移除');
  assert.doesNotMatch(textOf(footer), /数据源 OpenAlex|已保存到本地|云端同步/);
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

test('buildTruncationFoot：未截断或空条目返回 null；两种上限口径都产出可点的截断底栏', () => {
  const opened = [];
  const Pane = loadPane(opened);
  const doc = createDocument();

  // 没有 entry / 没有 truncated 字段 / truncated.total 为 0 都不产出底栏
  for (const entry of [
    null,
    undefined,
    { counts: { references: 1, citations: 0 }, records: [] },
    { counts: { references: 1, citations: 0 }, truncated: { references: 0, citations: 0, total: 0, limit: 300 } }
  ]) {
    assert.equal(Pane.buildTruncationFoot(doc, entry, { references: 1, citations: 0, total: 1 }), null,
      '不该有底栏：' + JSON.stringify(entry));
  }

  // 旧口径：单侧 limit
  const legacy = Pane.buildTruncationFoot(doc, {
    counts: { references: 2, citations: 2 },
    totals: { references: 4, citations: 3 },
    truncated: { references: 2, citations: 1, total: 3, limit: 2 }
  }, { references: 2, citations: 2, total: 4 });
  assert.ok(legacy, '截断时必须有底栏');
  assert.match(legacy.attrs.class, /zgp-foot/);
  assert.equal(legacy.children[0].attrs.class, 'zgp-foot-trunc');
  assert.match(textOf(legacy.children[0]), /已截断 3 条：数据源返回 引用 4 · 被引 3，每侧上限 2 条/);
  const link = findAll(legacy, 'button').find(b => /zgp-linkbtn/.test(b.attrs.class || ''));
  assert.ok(link, '截断行带设置入口');
  let stopped = false;
  link.listeners.click[0]({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true, '点击链接不冒泡成整行打开');
  assert.deepEqual(opened, ['zotero-graph-prefs']);

  // 新口径：limits 分别给出引用 / 被引上限
  const split = Pane.buildTruncationFoot(doc, {
    counts: { references: 2, citations: 1 },
    totals: { references: 5, citations: 100 },
    truncated: { references: 3, citations: 99, total: 102, limit: 200, limits: { references: 200, citations: 20 } }
  }, { references: 2, citations: 1, total: 3 });
  assert.ok(split);
  assert.match(textOf(split), /上限 引用 200 条 · 被引 20 条/);
  assert.doesNotMatch(textOf(split), /每侧上限/);
  // totals 缺省时回落到 counts
  const fallbackTotals = Pane.buildTruncationFoot(doc, {
    counts: { references: 2, citations: 1 },
    truncated: { references: 3, citations: 9, total: 12, limits: { references: 5, citations: null } }
  }, { references: 2, citations: 1, total: 3 });
  assert.match(textOf(fallbackTotals), /引用 2 · 被引 1/);
  assert.match(textOf(fallbackTotals), /上限 引用 5 条 · 被引 — 条/);
});
