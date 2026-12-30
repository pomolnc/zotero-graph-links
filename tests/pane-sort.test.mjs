/**
 * 引用与被引列表：排序（时间 / 关联度 / 被引数）、分页加载更多与紧凑样式。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadItemPane, createDocument, createElement, findAll } from './helpers/pane-harness.mjs';

const Pane = loadItemPane();

function rec(overrides) {
  return Object.assign({
    type: 'reference',
    paperId: 'W1',
    title: 'Paper',
    authors: ['Ada Lovelace'],
    year: 2020,
    venue: 'Journal',
    citationCount: 0,
    localLevel: 'missing'
  }, overrides || {});
}

const itemsOf = node => findAll(node, 'div')
  .filter(d => (d.attrs.class || '').split(/\s+/).includes('zgp-item'));
const titleOf = item => item.children[0].children[1].textContent;
const titlesOf = node => itemsOf(node).map(titleOf);

test('sortRecords：时间（新到旧、缺年份靠后）、被引数、关联度三种排序', () => {
  const records = [
    rec({ paperId: 'A', title: 'A', year: 2010, citationCount: 5 }),
    rec({ paperId: 'B', title: 'B', year: 2020, citationCount: 1 }),
    rec({ paperId: 'C', title: 'C', type: 'citation', year: null, citationCount: 9 }),
    rec({ paperId: 'D', title: 'D', year: 2010, citationCount: 8 })
  ];

  // 时间：2020 → 2010（被引数多者在前）→ 缺年份垫底
  assert.deepEqual(
    Pane.sortRecords(records, 'time').map(r => r.paperId),
    ['B', 'D', 'A', 'C']
  );
  // 被引数：9 → 8 → 5 → 1
  assert.deepEqual(
    Pane.sortRecords(records, 'citations').map(r => r.paperId),
    ['C', 'D', 'A', 'B']
  );
  // 关联度：高者在前；同分按被引数
  const sim = new Map([['A', 0.6], ['B', 0.35], ['C', 0.6], ['D', 0.45]]);
  assert.deepEqual(
    Pane.sortRecords(records, 'relevance', sim).map(r => r.paperId),
    ['C', 'A', 'D', 'B']
  );
  // 没有关联度数据时退回方向基线（引用 0.45 / 被引 0.35），组内不是随机顺序
  assert.deepEqual(
    Pane.sortRecords(records, 'relevance', null).map(r => r.paperId),
    ['D', 'A', 'B', 'C']
  );
  // 非法排序键回落默认（时间）
  assert.deepEqual(
    Pane.sortRecords(records, 'nope').map(r => r.paperId),
    ['B', 'D', 'A', 'C']
  );
  // 原数组不被改动
  assert.deepEqual(records.map(r => r.paperId), ['A', 'B', 'C', 'D']);
});

test('renderGroup 按当前排序键重排，且首屏 10 条、加载更多逐批追加', () => {
  const doc = createDocument();
  const body = createElement('div', 'html');
  body.ownerDocument = doc;
  const records = Array.from({ length: 12 }, (_, i) => rec({
    paperId: 'P' + i,
    title: 'Paper ' + i,
    type: 'citation',
    year: 2000 + i,
    citationCount: i
  }));
  const ctx = { body, sortKey: 'citations' };
  const group = Pane.renderGroup(doc, { seed: {}, records }, 'citation', ctx);
  body.appendChild(group);

  // 被引数降序：P11, P10, ... P2 先出前 10 条
  assert.deepEqual(titlesOf(group).slice(0, 3), ['Paper 11', 'Paper 10', 'Paper 9']);
  assert.equal(itemsOf(group).length, 10);
  const more = findAll(group, 'button').find(b => /加载更多/.test(b.textContent || ''));
  assert.match(more.textContent, /剩余 2 条/);
  more.listeners.click[0]();
  assert.deepEqual(titlesOf(group).slice(-2), ['Paper 1', 'Paper 0']);
  assert.equal(itemsOf(group).length, 12);
  assert.equal(findAll(group, 'button').find(b => /加载更多/.test(b.textContent || '')), undefined);

  // 换排序键重新渲染：时间降序
  ctx.sortKey = 'time';
  const group2 = Pane.renderGroup(doc, { seed: {}, records }, 'citation', ctx);
  assert.deepEqual(titlesOf(group2).slice(0, 3), ['Paper 11', 'Paper 10', 'Paper 9']);
  // 时间与被引数在这组数据上同向，改测关联度：把 P0 抬到最高分
  const ctx3 = { body, sortKey: 'relevance', simMap: new Map([['P0', 0.85]]) };
  const group3 = Pane.renderGroup(doc, { seed: {}, records }, 'citation', ctx3);
  assert.equal(titlesOf(group3)[0], 'Paper 0');
});

test('面板内切换排序按钮：默认时间，点被引数后列表重排并保留当前项高亮', async () => {
  const entry = {
    seed: { paperId: 'S', title: 'Seed' },
    updatedAt: Date.now(),
    counts: { references: 2, citations: 1 },
    records: [
      rec({ paperId: 'R1', title: 'Old high', year: 2010, citationCount: 50 }),
      rec({ paperId: 'R2', title: 'New low', year: 2022, citationCount: 2 }),
      rec({ paperId: 'C1', title: 'Citing', type: 'citation', year: 2015, citationCount: 10 })
    ]
  };
  const relations = {
    async init() {},
    get() { return entry; },
    stats(e) {
      const records = (e && e.records) || [];
      const references = records.filter(r => r.type !== 'citation').length;
      const citations = records.filter(r => r.type === 'citation').length;
      return { references, citations, total: records.length };
    }
  };
  const Pane2 = loadItemPane({ globals: { ZoteroGraphRelations: relations } });
  const doc = createDocument();
  doc.getElementById = () => null;
  doc.head = createElement('div', 'html');
  const container = createElement('div', 'html');
  container.ownerDocument = doc;
  const item = { id: 5, libraryID: 1, isRegularItem: () => true, getField: () => 'Seed' };
  Pane2.mountReferences(container, item, {});
  await new Promise(r => setImmediate(r));

  const root = container.children[0];
  const toolbar = root.children[0];
  assert.match(toolbar.attrs.class, /zgp-toolbar/);
  const sortbar = toolbar.children.find(c => /zgp-sortbar/.test((c.attrs.class || '')));
  assert.ok(sortbar, '排序条挂在工具栏内');
  const buttons = sortbar.children.filter(c => c.tag === 'button');
  assert.deepEqual(buttons.map(b => b.textContent), ['时间', '关联度', '被引数']);
  // 刷新按钮与排序控件同一行（同一个 toolbar 里、排在排序条之后）
  const refreshBtn = toolbar.children.find(c => /zgp-refresh/.test((c.attrs.class || '')));
  assert.ok(refreshBtn, '刷新按钮与排序控件同行');
  assert.equal(refreshBtn.textContent, '重新获取');
  assert.ok(toolbar.children.indexOf(sortbar) < toolbar.children.indexOf(refreshBtn));
  // 状态行不再重复「引用 N 条 · 被引 M 条」，空时隐藏
  const statLine = root.children.find(c => /zgp-stat/.test((c.attrs.class || '')));
  assert.ok(statLine, '状态行仍保留（进度/失败提示用）');
  assert.equal(statLine.getAttribute('hidden'), 'hidden', '无提示时隐藏');
  assert.equal(statLine.textContent, '');
  assert.ok(!/引用 \d+ 条/.test(toolbar.children.map(c => c.textContent || '').join(' ')),
    '工具栏不再显示引用/被引计数');
  const pressed = () => buttons.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);
  assert.deepEqual(pressed(), ['时间'], '默认按时间排序');
  assert.equal(sortbar.getAttribute('hidden'), null, '有记录时排序条可见');

  const listOf = () => root.children
    .filter(c => !c.attrs.class && c.children && c.children.some(g => /zgp-group/.test(g.attrs.class || '')))[0];
  const firstGroupTitles = () => titlesOf(listOf().children[0]).slice(0, 2);
  assert.deepEqual(firstGroupTitles(), ['New low', 'Old high'], '时间：新的在前');

  // 切到「被引数」
  buttons[2].listeners.click[0]();
  assert.deepEqual(pressed(), ['被引数']);
  assert.match(buttons[2].attrs.class, /is-active/);
  assert.deepEqual(firstGroupTitles(), ['Old high', 'New low'], '被引数：高被引在前');

  // 切到「关联度」：无缓存时引用侧同分，按被引数兜底，不被误当时间
  buttons[1].listeners.click[0]();
  assert.deepEqual(pressed(), ['关联度']);
  assert.deepEqual(firstGroupTitles(), ['Old high', 'New low']);
});

test('样式：列表项之间没有分割线，整体字号缩小一号，排序按钮有独立样式', () => {
  const appended = [];
  const docStub = {
    getElementById: () => null,
    createElementNS: (ns, tag) => ({ tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } }),
    head: { appendChild(el) { appended.push(el); } }
  };
  Pane.ensureStyle(docStub);
  const css = appended[0].textContent;
  const rule = sel => {
    const i = css.indexOf(sel + ' {');
    assert.ok(i >= 0, 'missing rule ' + sel);
    return css.slice(i, css.indexOf('}', i));
  };
  // 不再给 .zgp-item 加 border-top；组框边界除外
  assert.ok(!/\.zgp-item\s*\{[^}]*border-top/.test(css), 'item 之间不能有分割线');
  // 字号整体降一档：根 13→12，次级 12→11，小字 12.5→11.5
  assert.match(rule('.zgp-root'), /font-size:\s*12px/);
  assert.match(rule('.zgp-meta'), /font-size:\s*11px/);
  assert.match(rule('.zgp-badge'), /font-size:\s*11px/);
  assert.match(rule('.zgp-btn'), /font-size:\s*11px/);
  assert.match(rule('.zgp-empty'), /font-size:\s*11\.5px/);
  assert.match(rule('.zgp-detail-title'), /font-size:\s*12px/);
  // 排序条样式
  assert.ok(css.includes('.zgp-sortbar {'));
  assert.ok(css.includes('.zgp-sort-btn.is-active'));
  // 刷新按钮靠右与排序同行；提示行空时隐藏
  assert.match(rule('.zgp-toolbar .zgp-refresh'), /margin-left:\s*auto/);
  assert.ok(css.includes('.zgp-stat[hidden]'));
});
