/**
 * 文献状态/关系徽标映射的唯一来源：levelBadge / relationBadge。
 *
 * 之前列表行（buildRowStatus）与图谱节点详情（paintNodeDetail）各写了一份
 * matched/ambiguous/missing 的文案与徽标类三元判断，改一处漏一处；
 * 这里钉住统一后的契约，并验证两处渲染都走同一张表。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadItemPane, createDocument, findAll } from './helpers/pane-harness.mjs';

const Pane = loadItemPane();

test('levelBadge：库内 / 疑似库内 / 未收录的文案、徽标类与是否需要「创建条目」', () => {
  const matched = Pane.levelBadge('matched');
  assert.equal(matched.label, '库内');
  assert.equal(matched.cls, 'zgp-badge-ok');
  assert.equal(matched.needsCreate, false);

  const ambiguous = Pane.levelBadge('ambiguous');
  assert.equal(ambiguous.label, '疑似库内');
  assert.equal(ambiguous.cls, 'zgp-badge-warn');
  assert.equal(ambiguous.needsCreate, false);

  for (const level of ['missing', undefined, null, 'unknown']) {
    const miss = Pane.levelBadge(level);
    assert.equal(miss.label, '未收录', 'level=' + String(level));
    assert.equal(miss.cls, 'zgp-badge-miss');
    assert.equal(miss.needsCreate, true, '只有未收录才给出创建入口');
  }
});

test('relationBadge：种子 / 被引 / 引用的文案与徽标类', () => {
  const seed = Pane.relationBadge('seed');
  assert.equal(seed.label, '种子文献');
  assert.equal(seed.cls, 'zgp-badge-seed');

  const cit = Pane.relationBadge('citation');
  assert.equal(cit.label, '被引文献');
  assert.equal(cit.cls, 'zgp-badge-in');

  for (const relation of ['reference', undefined, null, 'other']) {
    const ref = Pane.relationBadge(relation);
    assert.equal(ref.label, '本文引用', 'relation=' + String(relation));
    assert.equal(ref.cls, 'zgp-badge-out');
  }
});

test('列表行徽标与 levelBadge 一致：只有未收录行出现「创建条目」', () => {
  const badgesOf = level => {
    const doc = createDocument();
    const row = Pane.renderRow(doc, {
      type: 'reference', paperId: 'p', title: 'T', localLevel: level
    }, 1);
    return {
      text: findAll(row, 'span')
        .filter(s => /zgp-badge/.test(s.attrs.class || '')).map(s => s.textContent),
      cls: findAll(row, 'span')
        .filter(s => /zgp-badge/.test(s.attrs.class || '')).map(s => s.attrs.class),
      hasCreate: findAll(row, 'button').some(b => /zgp-create/.test(b.attrs.class || ''))
    };
  };
  for (const level of ['matched', 'ambiguous', 'missing']) {
    const expected = Pane.levelBadge(level);
    const row = badgesOf(level);
    assert.deepEqual(row.text, [expected.label]);
    assert.ok(row.cls[0].includes(expected.cls));
    assert.equal(row.hasCreate, expected.needsCreate, 'level=' + level);
  }
});

test('图谱节点详情徽标与两个映射一致：关系 + 库内状态', () => {
  const detailBadges = (relation, level) => {
    const doc = createDocument();
    const detail = Pane.el(doc, 'div', { class: 'zgp-detail' });
    Pane.paintNodeDetail(detail, { id: 'x', title: 'T', relation, authors: [] },
      { localLevel: level }, { nodes: [], edges: [] }, { clearSelection() {} }, { item: { id: 1 } });
    const head = detail.children[0];
    return findAll(head, 'span').map(s => ({ text: s.textContent, cls: s.attrs.class }));
  };

  const cases = [
    ['seed', 'matched'],
    ['citation', 'ambiguous'],
    ['reference', 'missing']
  ];
  for (const [relation, level] of cases) {
    const badges = detailBadges(relation, level);
    const rel = Pane.relationBadge(relation);
    const lvl = Pane.levelBadge(level);
    assert.equal(badges[0].text, rel.label);
    assert.ok(badges[0].cls.includes(rel.cls));
    assert.equal(badges[1].text, lvl.label);
    assert.ok(badges[1].cls.includes(lvl.cls));
  }
});
