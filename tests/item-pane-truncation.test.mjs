/**
 * P1 回归：截断不能静默——条目面板底栏要明确写出数据源返回数、上限与截断条数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createDocument, createElement } from './helpers/pane-harness.mjs';

function loadPane() {
  const layoutFile = fileURLToPath(new URL('../modules/graph-layout.js', import.meta.url));
  const paneFile = fileURLToPath(new URL('../modules/item-pane.js', import.meta.url));
  const context = {
    console,
    Zotero: { debug() {} },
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

function render(entry) {
  const Pane = loadPane();
  const doc = createDocument();
  const body = createElement('div', 'html');
  body.ownerDocument = doc;
  const status = createElement('span', 'html');
  Pane.paintReferences({ body, status }, entry);
  const footer = body.children.find(node => /zgp-foot/.test((node.attrs && node.attrs.class) || ''));
  return { footer, status, body };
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
  assert.match(footer.textContent, /数据源返回 引用 4 · 施引 3/);
  assert.match(footer.textContent, /每侧上限 2 条/);
  assert.match(footer.textContent, /已截断 3 条/);
  assert.match(footer.textContent, /每侧记录上限/);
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
  assert.doesNotMatch(footer.textContent, /已截断/);
  assert.match(footer.textContent, /已保存到本地/);
});

test('两侧上限不同时按 limits 分别显示引用与施引上限', () => {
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
  assert.match(footer.textContent, /上限 引用 200 条 · 施引 20 条/);
  assert.doesNotMatch(footer.textContent, /每侧上限/);
  assert.match(footer.textContent, /已截断 102 条/);
});
