/**
 * 可折叠列表项：折叠只露文献名，展开给出元信息/徽标/动作；同一面板最多展开一项。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadItemPane, createDocument, createElement, findAll } from './helpers/pane-harness.mjs';

const Pane = loadItemPane();

function makeRecord(overrides) {
  return Object.assign({
    type: 'reference',
    paperId: 'W1',
    title: 'A study of robotic welding',
    authors: ['Ada Lovelace', 'Alan Turing'],
    year: 2021,
    venue: 'Journal of Welding',
    citationCount: 42,
    doi: '10.1234/abc',
    localLevel: 'missing'
  }, overrides || {});
}

function makeBody() {
  const doc = createDocument();
  const body = createElement('div', 'html');
  body.ownerDocument = doc;
  return { doc, body };
}

const headOf = row => row.children.find(c => (c.attrs.class || '').split(/\s+/).includes('zgp-item-head'));
const bodyOf = row => row.children.find(c => (c.attrs.class || '').split(/\s+/).includes('zgp-item-body'));
const openOf = row => findAll(row, 'button').find(b => /zgp-item-open/.test(b.attrs.class || ''));

test('折叠态只显示文献名，元信息、徽标和动作全部收在隐藏的展开区', () => {
  const { doc, body } = makeBody();
  const ctx = { body };
  const rec = makeRecord();
  const row = Pane.renderRow(doc, rec, 1, { ctx });
  body.appendChild(row);

  const head = headOf(row);
  const itemBody = bodyOf(row);
  assert.ok(head && itemBody);
  // 头部只有折叠指示 + 标题（折叠指示不是内容）
  assert.equal(head.children.length, 2);
  assert.equal(head.children[0].textContent, '▸');
  assert.equal(head.children[1].attrs.class, 'zgp-item-title');
  assert.equal(head.children[1].textContent, rec.title);
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  // 展开区默认隐藏；作者/年份/期刊/被引/徽标/打开按钮都在里面
  assert.equal(itemBody.hidden, true);
  assert.equal(itemBody.getAttribute('hidden'), 'hidden');
  assert.equal(row._zgpOpen, false);
  const meta = findAll(itemBody, 'div').find(d => /zgp-meta/.test(d.attrs.class || ''));
  const metaText = meta.children.map(c => c.textContent).join('');
  assert.match(metaText, /Ada Lovelace 等 2 人 · 2021 · Journal of Welding · 被引 42/);
  assert.ok(findAll(itemBody, 'span').some(s => s.textContent === '未收录'));
  assert.ok(openOf(row), '展开区带打开动作');
  assert.equal(findAll(head, 'button').length, 0);
});

test('点击标题展开：aria、折叠箭头、展开区与打开动作都生效', () => {
  const { doc, body } = makeBody();
  const ctx = { body };
  const rec = makeRecord({ localLevel: 'matched', localItemID: 321 });
  const row = Pane.renderRow(doc, rec, 1, { ctx });
  body.appendChild(row);
  const head = headOf(row);
  const itemBody = bodyOf(row);

  head.listeners.click[0]();
  assert.equal(row._zgpOpen, true);
  assert.equal(itemBody.hidden, false);
  assert.equal(itemBody.getAttribute('hidden'), null);
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  assert.equal(head.children[0].textContent, '▾');
  assert.match(row.attrs.class, /zgp-item is-open/);

  const openBtn = openOf(row);
  assert.equal(openBtn.textContent, '打开条目 ↗');
  const opened = [];
  Pane.openRecord = r => opened.push(r);
  try {
    let stopped = false;
    openBtn.listeners.click[0]({ stopPropagation() { stopped = true; } });
    assert.equal(stopped, true, '打开动作不冒泡回标题');
    assert.deepEqual(opened, [rec]);
  }
  finally { delete Pane.openRecord; }

  // 再点一次收起
  head.listeners.click[0]();
  assert.equal(row._zgpOpen, false);
  assert.equal(itemBody.hidden, true);
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(row.attrs.class, 'zgp-item');
});

test('同一面板最多展开一项：展开第二项自动折叠第一项', () => {
  const { doc, body } = makeBody();
  const ctx = { body };
  const rows = [
    makeRecord({ paperId: 'A', title: 'First' }),
    makeRecord({ paperId: 'B', title: 'Second' }),
    makeRecord({ paperId: 'C', title: 'Third' })
  ].map((rec, i) => {
    const row = Pane.renderRow(doc, rec, i + 1, { ctx });
    body.appendChild(row);
    return row;
  });

  headOf(rows[0]).listeners.click[0]();
  assert.equal(rows[0]._zgpOpen, true);

  headOf(rows[1]).listeners.click[0]();
  assert.equal(rows[1]._zgpOpen, true);
  assert.equal(rows[0]._zgpOpen, false);
  assert.equal(rows[0].getAttribute('class'), 'zgp-item');
  assert.equal(headOf(rows[0]).getAttribute('aria-expanded'), 'false');
  assert.equal(bodyOf(rows[0]).hidden, true);

  // 键盘展开第三项同样保持互斥
  headOf(rows[2]).listeners.keydown[0]({ key: 'Enter', preventDefault() {} });
  assert.equal(rows[2]._zgpOpen, true);
  assert.equal(rows[1]._zgpOpen, false);
  assert.equal(rows[0]._zgpOpen, false);

  // 空格折叠当前项后允许 0 项展开
  headOf(rows[2]).listeners.keydown[0]({ key: ' ', preventDefault() {} });
  assert.equal(rows[2]._zgpOpen, false);
  assert.equal(rows[0]._zgpOpen || rows[1]._zgpOpen || rows[2]._zgpOpen, false);
});

test('展开项按面板隔离，分页加载新条目后互斥仍成立', () => {
  const { doc, body } = makeBody();
  const ctx = { body };
  const other = makeBody();
  const otherCtx = { body: other.body };

  const rowA = Pane.renderRow(doc, makeRecord({ paperId: 'A', title: 'Panel A' }), 1, { ctx });
  body.appendChild(rowA);
  const rowB = Pane.renderRow(other.doc, makeRecord({ paperId: 'B' }), 1, { ctx: otherCtx });
  other.body.appendChild(rowB);
  headOf(rowA).listeners.click[0]();
  headOf(rowB).listeners.click[0]();
  assert.equal(rowA._zgpOpen, true, '另一个面板的展开项不受影响');
  assert.equal(rowB._zgpOpen, true);

  // 41 条记录：首屏 10 条，之后每点一次「加载更多」追加 10 条
  const records = Array.from({ length: 41 }, (_, i) => makeRecord({
    paperId: 'P' + i,
    type: 'citation',
    title: 'Paper ' + i
  }));
  const groupBody = makeBody();
  const groupCtx = { body: groupBody.body };
  const group = Pane.renderGroup(groupBody.doc, { seed: {}, records }, 'citation', groupCtx);
  groupBody.body.appendChild(group);
  const itemsOf = () => findAll(group, 'div')
    .filter(d => (d.attrs.class || '').split(/\s+/).includes('zgp-item'));
  const moreOf = () => findAll(group, 'button').find(b => /加载更多/.test(b.textContent || ''));
  assert.equal(itemsOf().length, 10, '首屏只显示前 10 条');
  assert.match(moreOf().textContent, /加载更多（剩余 31 条）/);
  headOf(itemsOf()[0]).listeners.click[0]();
  assert.equal(itemsOf()[0]._zgpOpen, true);

  moreOf().listeners.click[0]();
  assert.equal(itemsOf().length, 20, '点一次再追加 10 条');
  assert.match(moreOf().textContent, /加载更多（剩余 21 条）/);
  assert.equal(itemsOf()[0]._zgpOpen, true, '追加条目不会折叠已展开项');

  // 继续点到全部载完：10 → 20 → 30 → 40 → 41，按钮消失
  moreOf().listeners.click[0]();
  moreOf().listeners.click[0]();
  assert.equal(itemsOf().length, 40);
  assert.match(moreOf().textContent, /加载更多（剩余 1 条）/);
  moreOf().listeners.click[0]();
  assert.equal(itemsOf().length, 41);
  assert.equal(moreOf(), undefined, '全部加载完后按钮移除');
  assert.equal(itemsOf()[0]._zgpOpen, true, '加载过程中展开态一直保留');
  headOf(itemsOf()[40]).listeners.click[0]();
  assert.equal(itemsOf()[40]._zgpOpen, true);
  assert.equal(itemsOf()[0]._zgpOpen, false);
});
