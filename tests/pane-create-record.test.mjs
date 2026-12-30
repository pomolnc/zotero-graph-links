/**
 * 回归：条目面板「未收录」行内「创建条目」。
 *
 * 守住四件事：
 *   1. 只有未收录（missing）行有创建按钮；库内/疑似库内行没有；
 *   2. 点击后按记录元数据静默创建条目（不弹确认框），落盘/内存都标成「库内」；
 *   3. 同 paperId 的引用与施引两行一起更新，按钮隐藏，之后整行点击打开新条目；
 *   4. 创建失败时按钮恢复可重试，记录仍保持未收录。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createDocument, createElement, walk } from './helpers/pane-harness.mjs';

function loadPane(globals) {
  const layoutFile = fileURLToPath(new URL('../modules/graph-layout.js', import.meta.url));
  const paneFile = fileURLToPath(new URL('../modules/item-pane.js', import.meta.url));
  const context = Object.assign({ console, Zotero: { debug() {} } }, globals || {});
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(layoutFile, 'utf8'), context, { filename: layoutFile });
  vm.runInContext(fs.readFileSync(paneFile, 'utf8'), context, { filename: paneFile });
  return context.ZoteroGraphItemPane;
}

function createButtons(row) {
  const out = [];
  walk(row, node => {
    if (node.tag === 'button' && /zgp-create/.test((node.attrs && node.attrs.class) || '')) out.push(node);
  });
  return out;
}

function stateBadge(row) {
  let found = null;
  walk(row, node => {
    if (node.tag === 'span' && /zgp-badge-(ok|warn|miss)/.test((node.attrs && node.attrs.class) || '')) {
      found = node;
    }
  });
  return found;
}

function findOpenButton(row) {
  let found = null;
  walk(row, node => {
    if (node.tag === 'button' && /zgp-item-open/.test((node.attrs && node.attrs.class) || '')) found = node;
  });
  return found;
}

function record(overrides) {
  return Object.assign({
    type: 'reference',
    paperId: 'W1',
    title: 'A paper',
    year: 2008,
    authors: ['Bill Ross'],
    venue: 'Springer',
    doi: '10.1/demo',
    url: '',
    citationCount: 3,
    localLevel: 'missing'
  }, overrides || {});
}

function makeEnv(overrides) {
  const calls = { importPaper: [], markMatched: [] };
  const selected = [];
  const env = Object.assign({
    importResult: { id: 777, libraryID: 1, key: 'NEWKEY' },
    importError: null,
    reused: false
  }, overrides || {});
  const identity = {
    lastImport: null,
    paperFromRecord(rec) {
      return {
        paperId: rec.paperId,
        title: rec.title,
        year: rec.year,
        authors: (rec.authors || []).map(name => ({ name })),
        venue: rec.venue,
        externalIds: { DOI: rec.doi || '' },
        url: rec.url || ''
      };
    },
    async importPaper(paper, win, opts) {
      calls.importPaper.push({ paper, win, opts });
      if (env.importError) throw env.importError;
      this.lastImport = { item: env.importResult, reused: !!env.reused, reason: '' };
      return env.importResult;
    }
  };
  const relations = {
    async markMatched(seedItem, paperId, item, patch) {
      calls.markMatched.push({ seedItem, paperId, item, patch });
      return true;
    }
  };
  const Pane = loadPane({
    Zotero: {
      debug() {},
      getMainWindow() {
        return {
          ZoteroPane: { selectItem(id) { selected.push(id); } },
          Zotero_Tabs: { select() {} }
        };
      }
    },
    ZoteroGraphIdentity: identity,
    ZoteroGraphRelations: relations
  });
  return { Pane, calls, env, selected };
}

test('未收录行带「创建条目」按钮，库内/疑似库内行不带', () => {
  const Pane = loadPane();
  const doc = createDocument();
  const missing = Pane.renderRow(doc, record(), 1);
  const btns = createButtons(missing);
  assert.equal(btns.length, 1);
  assert.equal(btns[0].textContent, '创建条目');
  assert.equal(missing.getAttribute('data-paper-id'), 'W1');

  assert.equal(createButtons(Pane.renderRow(doc, record({ localLevel: 'matched' }), 1)).length, 0);
  assert.equal(createButtons(Pane.renderRow(doc, record({ localLevel: 'ambiguous' }), 1)).length, 0);
});

test('点击创建：静默创建条目、同 paperId 两行一起标为库内并落盘', async () => {
  const { Pane, calls, env, selected } = makeEnv();
  Pane._tokenRefs = 5;
  Pane._index = { stale: true };
  Pane._indexAt = 123;
  const doc = createDocument();
  const body = createElement('div', 'html');
  body.ownerDocument = doc;
  const status = createElement('span', 'html');
  const ctx = { body, status, token: 5, item: { id: 1, libraryID: 1, key: 'SEED' } };

  const refRec = record({ type: 'reference' });
  const citRec = record({ type: 'citation', paperId: 'W1' });
  const refRow = Pane.renderRow(doc, refRec, 1, { ctx });
  const citRow = Pane.renderRow(doc, citRec, 2, { ctx });
  body.appendChild(refRow);
  body.appendChild(citRow);

  const btn = createButtons(refRow)[0];
  assert.equal(btn.listeners.click.length, 1);
  const pending = btn.listeners.click[0]({ stopPropagation() {} });
  assert.ok(pending && typeof pending.then === 'function', '点击处理应返回可等待的 Promise');
  const created = await pending;

  assert.equal(created, env.importResult);
  assert.equal(calls.importPaper.length, 1);
  assert.equal(calls.importPaper[0].opts.silent, true);
  assert.equal(calls.importPaper[0].opts.libraryID, 1, '在种子条目所在库里创建');
  assert.equal(calls.importPaper[0].paper.title, 'A paper');
  assert.equal(calls.importPaper[0].paper.externalIds.DOI, '10.1/demo');

  for (const rec of [refRec, citRec]) {
    assert.equal(rec.localLevel, 'matched');
    assert.equal(rec.localItemID, 777);
    assert.equal(rec.localLibraryID, 1);
    assert.equal(rec.localReason, 'created');
    assert.equal(rec.localConflicts, 0);
  }
  assert.equal(calls.markMatched.length, 1);
  assert.equal(calls.markMatched[0].seedItem, ctx.item);
  assert.equal(calls.markMatched[0].paperId, 'W1');
  assert.equal(calls.markMatched[0].item.id, 777);

  for (const row of [refRow, citRow]) {
    const badge = stateBadge(row);
    assert.equal(badge.textContent, '库内');
    assert.match(badge.attrs.class, /zgp-badge-ok/);
    const button = createButtons(row)[0];
    assert.equal(button.getAttribute('hidden'), 'hidden');
    assert.equal(button.disabled, true);
  }
  assert.equal(Pane._index, null, '新建条目后本地索引缓存失效');
  assert.equal(Pane._indexAt, 0);

  // 创建后展开项里的「打开条目」按钮应打开新建条目（不再是外链 DOI/URL）
  const openBtn = findOpenButton(refRow);
  assert.equal(openBtn.textContent, '打开条目 ↗');
  openBtn.listeners.click[0]({ stopPropagation() {} });
  assert.deepEqual(selected, [777]);
});

test('创建失败时按钮可重试，记录保持未收录', async () => {
  const { Pane, calls } = makeEnv({ importError: new Error('库只读') });
  Pane._tokenRefs = 1;
  const doc = createDocument();
  const body = createElement('div', 'html');
  body.ownerDocument = doc;
  const ctx = { body, status: createElement('span', 'html'), token: 1, item: { id: 1, libraryID: 1, key: 'S' } };
  const rec = record();
  const row = Pane.renderRow(doc, rec, 1, { ctx });
  const btn = createButtons(row)[0];
  const result = await btn.listeners.click[0]({ stopPropagation() {} });
  assert.equal(result, null);
  assert.equal(calls.markMatched.length, 0);
  assert.equal(rec.localLevel, 'missing');
  assert.equal(stateBadge(row).textContent, '未收录');
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '创建失败，重试');
  assert.match(btn.title, /库只读/);
});
