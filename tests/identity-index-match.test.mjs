/**
 * 真实 buildIndex + 标题匹配快速路径的差分回归用例。
 *
 * 背景：全库批量挖掘写入 3.8 万条库外记录后，总览构图对每条「未收录」记录都要
 * 跑一次标题模糊匹配。旧实现对全库 4 千条目逐条长度剪枝，且每条候选都调用
 * `dice()` 重新做两次 Unicode 归一化 + 建 Map，真机实测主线程卡死 57.7 秒。
 * 现在 buildIndex 预建「年份 ±1 / 首作者」倒排表与排序 bigram 码表，匹配只扫
 * 少量候选桶并用数值双指针算 Dice。
 *
 * 这里守三件事：
 *   1. 预建字段齐全（titleByYear / titleByAuthor / order / codes）；
 *   2. 快速路径与「裸索引退回旧全表扫描」对同一批 paper 给出逐字段一致的结果
 *      （level / reason / item.id / score，含平分与首个 ≥0.97 的取舍）；
 *   3. `_sortedDice` 与旧 `dice()` 对同一对已归一化标题给出完全相同的分数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../modules/identity.js', import.meta.url));
const state = { items: [], byId: new Map() };
const Zotero = {
  debug() {},
  Items: {
    getAll: async () => state.items.map(it => it.id),
    getAsync: async ids => ids.map(id => state.byId.get(id))
  }
};
const context = { console, Zotero, Uint32Array, Math, Map, Set, Number, String, Object, Array, JSON };
vm.createContext(context);
vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
const Identity = context.ZoteroGraphIdentity;

function makeItem(spec) {
  return {
    id: spec.id,
    key: 'K' + spec.id,
    libraryID: 1,
    isRegularItem: () => true,
    getField(name) {
      if (name === 'title') return spec.title || '';
      if (name === 'DOI') return spec.doi || '';
      if (name === 'date') return spec.year ? String(spec.year) : '';
      return '';
    },
    getCreators() {
      return spec.author ? [{ lastName: spec.author, firstName: '' }] : [];
    }
  };
}

async function buildRealIndex(specs) {
  state.items = specs.map(makeItem);
  state.byId = new Map(state.items.map(it => [it.id, it]));
  return Identity.buildIndex([1]);
}

/** 去掉加速表后的同一份索引：match 会退回旧的全表扫描路径，作为差分基准 */
function withoutFastTables(index) {
  const legacy = Object.assign({}, index, {
    titleByYear: undefined,
    titleByAuthor: undefined,
    matchCache: new Map()
  });
  return legacy;
}

function comparePaper(paper, fast, slow, label) {
  const f = Identity.match(paper, fast);
  const s = Identity.match(paper, slow);
  assert.equal(f.level, s.level, label + ' level');
  assert.equal(f.reason || '', s.reason || '', label + ' reason');
  assert.equal(f.item ? f.item.id : null, s.item ? s.item.id : null, label + ' item');
  if (f.score !== undefined || s.score !== undefined) {
    assert.equal(f.score, s.score, label + ' score');
  }
}

test('buildIndex 建好倒排表与 bigram 码表', async () => {
  const index = await buildRealIndex([
    { id: 1, title: 'Alpha beta gamma delta', year: 2020, author: 'Smith' },
    { id: 2, title: 'Alpha beta gamma delta epsilon', year: 2021, author: 'Jones' },
    { id: 3, title: 'No year and no author title', year: 0, author: '' }
  ]);
  assert.equal(index.titleEntries.length, 3);
  assert.ok(index.titleByYear instanceof context.Map);
  assert.ok(index.titleByAuthor instanceof context.Map);
  for (let i = 0; i < index.titleEntries.length; i++) {
    const entry = index.titleEntries[i];
    assert.equal(entry.order, i, 'order 记录原始顺序');
    assert.ok(entry.codes && typeof entry.codes.length === 'number', 'codes 已编码');
  }
  assert.equal(index.titleByYear.get(2020).length, 1);
  assert.equal(index.titleByAuthor.get('smith').length, 1);
});

test('快速路径与旧全表扫描逐字段一致（含平局、首个 ≥0.97、作者/年份分支）', async () => {
  const specs = [
    { id: 1, title: 'Haptic virtual fixtures for robot assisted manipulation', year: 2007, author: 'Marayong' },
    // 与 #1 标题只在大小写/标点上不同，year 也落在 ±1：两条都 ≥0.97，旧实现扫到靠前的 #1 就返回
    { id: 2, title: 'Haptic virtual fixtures for robot-assisted manipulation', year: 2008, author: 'Marayong' },
    // 同一作者、年份差 10 年：只能走 sameAuthor 分支
    { id: 3, title: 'A constrained optimization approach to virtual fixtures', year: 2005, author: 'Li' },
    { id: 4, title: 'A constrained optimization approach to virtual fixtures', year: 2015, author: 'Li' },
    // 无年份、与 paper 同年 ±1 的边界（entry.year=0 对 pYear=1 也算 sameYear）
    { id: 5, title: 'Ancient manuscript on mechanics', year: 0, author: 'Hero' },
    // 完全无关
    { id: 6, title: 'Quantum entanglement in superconducting circuits', year: 2015, author: 'Zhang' },
    // 两个年份相近、相似度落在 0.88–0.97 的候选：取分数高者，平分取靠前者
    { id: 7, title: 'Deep learning methods for welding seam tracking in robotic arc welding', year: 2019, author: 'Wang' },
    { id: 8, title: 'Deep learning methods for welding seam tracking in robotic arc welding process', year: 2019, author: 'Wang' }
  ];
  const index = await buildRealIndex(specs);
  const slow = withoutFastTables(index);
  const papers = [
    { paperId: 'p1', title: 'Haptic Virtual Fixtures for Robot Assisted Manipulation', year: 2007, authors: [{ name: 'P. Marayong' }] },
    { paperId: 'p2', title: 'A constrained optimization approach to virtual fixtures', year: 2005, authors: [{ name: 'Someone' }] },
    { paperId: 'p3', title: 'A constrained optimization approach to virtual fixtures', year: 2015, authors: [{ name: 'Li' }] },
    { paperId: 'p4', title: 'Ancient manuscript on mechanics', year: 1, authors: [] },
    { paperId: 'p5', title: 'Deep learning methods for welding seam tracking in robotic arc welding', year: 2020, authors: [{ name: 'Wang' }] },
    { paperId: 'p6', title: 'Deep learning methods for welding seam tracking in robotic arc welding processes', year: 2019, authors: [{ name: 'Liu' }] },
    { paperId: 'p7', title: 'Unrelated title with absolutely different words', year: 2007, authors: [{ name: 'Nobody' }] },
    { paperId: 'p8', title: 'Haptic virtual fixtures for robot assisted manipulation', year: 1990, authors: [{ name: 'Marayong' }] }
  ];
  for (const paper of papers) comparePaper(paper, index, slow, paper.paperId);

  // 显式钉住旧实现「首个 ≥0.97 立即返回」的语义：不是取分数最高，而是取顺序靠前
  const tie = Identity.match(papers[0], index);
  assert.equal(tie.level, 'matched');
  assert.equal(tie.item.id, 1);
  // 作者相同但年份差 10 年仍能命中（sameAuthor 分支）
  const byAuthor = Identity.match(papers[2], index);
  assert.equal(byAuthor.level, 'matched');
  assert.ok(byAuthor.item.id === 3 || byAuthor.item.id === 4);
});

test('随机标题差分：快速路径与旧扫描结果完全一致', async () => {
  const words = ['robot', 'welding', 'neural', 'network', 'control', 'vision', 'sensor',
    'learning', 'adaptive', 'motion', 'planning', 'tracking', 'fusion', 'simulation',
    'optimization', 'design', 'analysis', 'system', 'model', 'method'];
  let seed = 20261217;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const specs = [];
  for (let i = 0; i < 160; i++) {
    const n = 4 + Math.floor(rand() * 6);
    const title = Array.from({ length: n }, () => pick(words)).join(' ');
    specs.push({
      id: i + 1,
      title,
      year: 1995 + Math.floor(rand() * 25),
      author: pick(['Smith', 'Li', 'Wang', 'Park', 'Doe', 'Zhang'])
    });
  }
  const index = await buildRealIndex(specs);
  const slow = withoutFastTables(index);
  for (let k = 0; k < 400; k++) {
    const base = pick(specs);
    const mutate = rand();
    let title = base.title;
    if (mutate < 0.3) title = title + ' ' + pick(words);
    else if (mutate < 0.5) title = title.split(' ').slice(0, -1).join(' ');
    else if (mutate < 0.7) title = title.toUpperCase();
    else if (mutate < 0.85) title = 'totally unrelated ' + pick(words) + ' ' + pick(words);
    const paper = {
      paperId: 'r' + k,
      title,
      year: base.year + (Math.floor(rand() * 3) - 1),
      authors: [{ name: (rand() < 0.6 ? base.author : pick(['Other', 'Nobody'])) + ' X' }]
    };
    comparePaper(paper, index, slow, 'random#' + k);
  }
});

test('_sortedDice 与 dice 对同一对归一化标题给出相同分数', () => {
  const pairs = [
    ['haptic virtual fixtures for robot assisted manipulation', 'haptic virtual fixtures for robot-assisted manipulation'],
    ['a b c d e', 'a b c d f'],
    ['x', 'x'],
    ['ab', 'ba'],
    ['deep learning for welding seam tracking', 'deep learning for welding seam tracking and control']
  ];
  for (const [a, b] of pairs) {
    const na = Identity.normalizeTitle(a);
    const nb = Identity.normalizeTitle(b);
    const old = Identity.dice(na, nb);
    const fast = na === nb ? 1 : Identity._sortedDice(Identity._bigramCodes(na), Identity._bigramCodes(nb));
    assert.equal(fast, old, a + ' vs ' + b);
  }
});

test('年份桶之外的同名条目不参与（与旧 sameYear/sameAuthor 剪枝一致）', async () => {
  const index = await buildRealIndex([
    { id: 1, title: 'Recovered paper about robotic surgery', year: 2001, author: 'Alpha' }
  ]);
  const slow = withoutFastTables(index);
  const paper = { paperId: 'x', title: 'Recovered paper about robotic surgery', year: 2022, authors: [{ name: 'Beta' }] };
  comparePaper(paper, index, slow, 'outside-buckets');
  assert.equal(Identity.match(paper, index).level, 'missing');
});
