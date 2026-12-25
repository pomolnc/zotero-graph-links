/**
 * P2 回归：重复本地候选（同一 DOI / 外部 ID 对应多条条目）在条目面板行内可见。
 *
 * 旧实现只把匹配结果落成 localLevel/localItemID，冲突候选被丢弃，用户看不到
 * 「这条记录命中过多个条目」；这里守住徽标与说明文案，并确认无冲突/旧记录不误报。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadItemPane, createDocument, walk } from './helpers/pane-harness.mjs';

function conflictBadges(rec) {
  const Pane = loadItemPane();
  const doc = createDocument();
  const row = Pane.renderRow(doc, rec, 1);
  const badges = [];
  walk(row, node => {
    if (node.tag === 'span' && /zgp-badge-warn/.test((node.attrs && node.attrs.class) || '')
      && /重复候选/.test(node.textContent || '')) {
      badges.push({ text: node.textContent, title: node.attrs.title || '' });
    }
  });
  return badges;
}

test('重复候选在关联行显示「重复候选 ×N」与说明', () => {
  const badges = conflictBadges({
    type: 'reference',
    title: 'Duplicate Paper',
    year: 2020,
    localLevel: 'matched',
    localConflicts: 2
  });
  assert.equal(badges.length, 1, '必须显示一条重复候选徽标');
  assert.equal(badges[0].text, '重复候选 ×2');
  assert.match(badges[0].title, /库里可能有 2 篇是同一篇/);
  assert.match(badges[0].title, /同一库中入库较早的那篇/);
  assert.doesNotMatch(badges[0].title, /itemID|共享同一 DOI/, 'tooltip 不再用数据库口径');
});

test('无冲突或旧记录（缺 localConflicts）不显示冲突徽标', () => {
  for (const rec of [
    { type: 'reference', title: 'Fine', localLevel: 'matched', localConflicts: 0 },
    { type: 'reference', title: 'Legacy', localLevel: 'matched' },
    { type: 'citation', title: 'Single', localLevel: 'ambiguous', localConflicts: 1 }
  ]) {
    assert.equal(conflictBadges(rec).length, 0);
  }
});
