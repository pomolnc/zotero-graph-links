/**
 * 全库总览图：身份、证据、覆盖率、截断、孤立与中心规则。
 *
 * 这批用例守的都是「图看起来完整」的反面：
 *   - 同一篇文献不能出两个点；
 *   - 旧快照说未收录、后来库里有条目，必须能认出来；
 *   - 没抓过的条目不能消失，也不能因为截断被悄悄裁掉；
 *   - 孤立条目要单独归置且可点选；
 *   - 放射状中心不能取「数组第一个」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

/** 用最小沙箱加载模块：这些文件是普通脚本（var 挂全局），不是 ESM */
function loadModule(rel) {
  const code = fs.readFileSync(path.join(root, rel), 'utf8');
  const sandbox = {
    console,
    Math,
    Date,
    Map,
    Set,
    Number,
    String,
    Object,
    Array,
    JSON,
    Infinity,
    NaN,
    Zotero: { debug() {} }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: rel });
  return sandbox;
}

const box = loadModule('modules/overview.js');
const simBox = loadModule('modules/similarity.js');
const Overview = box.ZoteroGraphOverview;
const Similarity = simBox.ZoteroGraphSimilarity;

/** 假条目：只实现构图会碰的三个方法 */
function makeItem({ id, key, title, year = 2020, doi = '', libraryID = 1, authors = ['Smith'] }) {
  return {
    id,
    key,
    libraryID,
    isRegularItem: () => true,
    getField(name) {
      if (name === 'title') return title;
      if (name === 'DOI') return doi;
      if (name === 'date') return year ? String(year) : '';
      if (name === 'publicationTitle') return 'Journal of Tests';
      return '';
    },
    getCreators() {
      return authors.map(name => ({ lastName: name, firstName: '' }));
    }
  };
}

/** 记录工厂：默认模拟「已经匹配到库内条目」的快照 */
function record(overrides) {
  return Object.assign({
    type: 'reference',
    relation: 'cites',
    direction: 'out',
    paperId: 'P1',
    title: 'Some reference',
    year: 2019,
    authors: ['Doe'],
    venue: 'Venue',
    doi: '',
    citationCount: 10,
    url: '',
    localLevel: 'missing',
    localItemID: null,
    localReason: ''
  }, overrides || {});
}

/** 用「标题/DOI 精确匹配」当 match 桩，口径与 identity.match 的一致即可 */
function matchFactory(items) {
  const byDOI = new Map();
  const byTitle = new Map();
  for (const item of items) {
    const doi = String(item.getField('DOI') || '').toLowerCase();
    if (doi) byDOI.set(doi, item);
    const title = String(item.getField('title') || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (title) byTitle.set(title, item);
  }
  return paper => {
    const doi = String((paper.externalIds && paper.externalIds.DOI) || '').toLowerCase();
    if (doi && byDOI.has(doi)) return { level: 'matched', item: byDOI.get(doi), reason: 'DOI', score: 1 };
    const title = String(paper.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (title && byTitle.has(title)) {
      return { level: 'matched', item: byTitle.get(title), reason: 'title', score: 1 };
    }
    return { level: 'missing' };
  };
}

function build(items, store, options) {
  const itemByID = new Map();
  for (const item of items) itemByID.set(item.id, item);
  return Overview.build({
    items,
    relations: { items: store },
    itemByID,
    match: matchFactory(items),
    similarity: Similarity,
    options: Object.assign({ minShared: 2, maxEdgesPerNode: 8 }, options || {})
  });
}

test('同一篇文献既有 DOI 又只有标题，图上只有一个点', () => {
  const a = makeItem({ id: 1, key: 'AAAA1111', title: 'Anchor Paper', doi: '10.1/aaa' });
  const b = makeItem({ id: 2, key: 'BBBB2222', title: 'Target Paper' });
  // 同一个目标条目被两条记录指认：一条带 DOI，一条只有标题（且当时没匹配上）
  const store = {
    '1-AAAA1111': {
      updatedAt: 1,
      records: [
        record({ paperId: 'P-doi', title: 'Target Paper', doi: '10.2/bbb' }),
        record({ paperId: 'P-title', title: 'Target Paper', year: 2020 })
      ]
    }
  };
  const result = build([a, b], store);
  assert.equal(result.nodes.length, 2, '两个本地条目就是两个节点');
  // 模块在 vm 沙箱里跑，返回值里的数组属于另一个 realm，比较前先搬回本 realm
  const ids = Array.from(result.nodes, n => n.id).sort();
  assert.deepEqual(ids, ['1-AAAA1111', '1-BBBB2222'], '节点身份取本地条目 key');
  const cites = result.edges.filter(e => e.kind === 'cite');
  assert.equal(cites.length, 1, '两条记录指向同一条目，只应产生一条边');
  assert.equal(cites[0].source, '1-AAAA1111');
  assert.equal(cites[0].target, '1-BBBB2222');
  assert.equal(result.coverage.recovered, 2, '两条都靠重算才认出来，要计入 recovered');
});

test('库里后来才出现的条目，总览能把它认出来（快照说未收录也不影响）', () => {
  const a = makeItem({ id: 11, key: 'SRC00001', title: 'Source' });
  const b = makeItem({ id: 12, key: 'NEW00001', title: 'Later Added' });
  const store = {
    '1-SRC00001': {
      updatedAt: 1,
      records: [record({ paperId: 'X', title: 'Later Added', localLevel: 'missing', localItemID: null })]
    }
  };
  const result = build([a, b], store);
  const cites = result.edges.filter(e => e.kind === 'cite');
  assert.equal(cites.length, 1);
  assert.equal(cites[0].recovered, true, '这条边的身份是重算出来的，要能单独标出');
  assert.equal(result.coverage.recovered, 1);
  assert.equal(result.coverage.revalidated, 0);
});

test('快照指向已删除条目时不画边，且计入 broken', () => {
  const a = makeItem({ id: 21, key: 'GONE0001', title: 'Source' });
  const store = {
    '1-GONE0001': {
      updatedAt: 1,
      records: [record({ paperId: 'Y', title: 'Deleted', localLevel: 'matched', localItemID: 999 })]
    }
  };
  const result = build([a], store);
  assert.equal(result.edges.length, 0);
  assert.equal(result.coverage.broken, 1);
});

test('没抓过的条目照样在图上，只是标记为未抓取且不出边', () => {
  const a = makeItem({ id: 31, key: 'FET00001', title: 'Fetched' });
  const b = makeItem({ id: 32, key: 'UNF00001', title: 'Never Fetched' });
  const store = {
    '1-FET00001': { updatedAt: 1, records: [record({ paperId: 'Z', title: 'Unrelated', localLevel: 'missing' })] }
  };
  const result = build([a, b], store);
  assert.equal(result.nodes.length, 2, '未抓取的条目绝不能被丢弃');
  const unfetched = result.nodes.find(n => n.id === '1-UNF00001');
  assert.equal(unfetched.fetched, false);
  assert.equal(result.coverage.fetched, 1);
  assert.equal(result.coverage.unfetched, 1);
  assert.equal(unfetched.isolated, true, '没边又没记录，就是孤岛');
});

test('记录指向本次口径外的条目（另一个分类）时不画边，但计入 outside', () => {
  const a = makeItem({ id: 41, key: 'IN000001', title: 'In Cohort' });
  const outside = makeItem({ id: 42, key: 'OUT00001', title: 'Other Collection' });
  const store = {
    '1-IN000001': { updatedAt: 1, records: [record({ paperId: 'Q', title: 'Other Collection' })] }
  };
  const result = Overview.build({
    items: [a],
    relations: { items: store },
    itemByID: new Map([[41, a], [42, outside]]),
    match: matchFactory([a, outside]),
    similarity: Similarity
  });
  assert.equal(result.nodes.length, 1);
  assert.equal(result.edges.length, 0);
  assert.equal(result.coverage.recordsOutside, 1);
});

test('自引不算边', () => {
  const a = makeItem({ id: 51, key: 'SELF0001', title: 'Self' });
  const store = { '1-SELF0001': { updatedAt: 1, records: [record({ title: 'Self' })] } };
  const result = build([a], store);
  assert.equal(result.edges.length, 0);
  assert.equal(result.coverage.recordsResolved, 0);
});

test('截断只发生一次且报数，孤立条目有独立配额', () => {
  const items = [];
  const store = {};
  // 30 篇有边：0 引 1、1 引 2 …… 最后 60 篇完全孤立
  for (let i = 0; i < 30; i++) {
    items.push(makeItem({ id: 1000 + i, key: 'C' + String(i).padStart(7, '0'), title: 'Chain ' + i }));
  }
  for (let i = 0; i < 60; i++) {
    items.push(makeItem({ id: 2000 + i, key: 'I' + String(i).padStart(7, '0'), title: 'Island ' + i }));
  }
  for (let i = 0; i < 29; i++) {
    store['1-C' + String(i).padStart(7, '0')] = {
      updatedAt: 1,
      records: [record({ paperId: 'p' + (i + 1), title: 'Chain ' + (i + 1) })]
    };
  }
  const result = build(items, store, { maxNodes: 40 });
  assert.equal(result.nodes.length, 40, 'maxNodes 是硬上限');
  assert.equal(result.coverage.truncated.total, 90);
  assert.equal(result.coverage.truncated.dropped, 50);
  assert.equal(result.coverage.truncated.dropped + result.nodes.length,
    result.coverage.truncated.total, '保留数 + 丢弃数 = 总数，不许有中间消失的');
  const islands = result.nodes.filter(n => n.isolated);
  assert.ok(islands.length >= 20, '孤立配额至少 20 条，孤岛不能被截断全吃掉');
  assert.ok(result.nodes.filter(n => !n.isolated).length <= 30);
});

test('保留节点的度数按裁剪后的图重算，不给假度数', () => {
  const items = [];
  const store = {};
  for (let i = 0; i < 6; i++) {
    items.push(makeItem({ id: 300 + i, key: 'K' + String(i).padStart(7, '0'), title: 'Node ' + i }));
  }
  // 0 连 1..5；截到 3 个节点后，0 的度数不可能还是 5
  store['1-K0000000'] = {
    updatedAt: 1,
    records: [1, 2, 3, 4, 5].map(i => record({ paperId: 'q' + i, title: 'Node ' + i }))
  };
  const result = build(items, store, { maxNodes: 3 });
  const hub = result.nodes.find(n => n.id === '1-K0000000');
  assert.ok(hub, '度数最大的节点必须被保留');
  assert.equal(hub.degree, 2, '只留下两个邻居，度数就得是 2');
});

test('孤立节点在模型框有效区内确定性地散开：计入占位、不越界、不再围成正圆', () => {
  const items = [];
  for (let i = 0; i < 39; i++) {
    items.push(makeItem({ id: 500 + i, key: 'R' + String(i).padStart(7, '0'), title: 'Ring ' + i }));
  }
  const result = build(items, {});
  const width = 1200;
  const height = 900;
  const marginX = 40;
  const marginY = 30;
  const bounds = new Map(result.nodes.map(n => [n.id, { half: 30, top: 8, bottom: 22 }]));
  const options = { width, height, marginX, marginY, bounds };
  const ring = Overview.isolatedRing(result.nodes, options);
  assert.equal(ring.length, 39);
  const again = Overview.isolatedRing(result.nodes, options);
  assert.deepEqual(ring, again, '同一份数据两次落位必须一致');

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let sumX = 0, sumY = 0;
  const quadrants = [0, 0, 0, 0];
  const cx = width / 2;
  const cy = marginY + 8 + (height - marginY * 2 - 8 - 22) / 2;
  const rx = width / 2 - marginX - 30;
  const ry = (height - marginY * 2 - 8 - 22) / 2;
  const radial = [];
  for (const spot of ring) {
    assert.equal(spot.pinned, true, '必须钉住，否则力导向会把它们吸到中心');
    assert.ok(spot.x - 30 >= marginX - 1e-9 && spot.x + 30 <= width - marginX + 1e-9,
      '水平占位越出模型框：' + spot.x);
    assert.ok(spot.y - 8 >= marginY - 1e-9 && spot.y + 22 <= height - marginY + 1e-9,
      '垂直占位越出模型框：' + spot.y);
    minX = Math.min(minX, spot.x); maxX = Math.max(maxX, spot.x);
    minY = Math.min(minY, spot.y); maxY = Math.max(maxY, spot.y);
    sumX += spot.x; sumY += spot.y;
    quadrants[(spot.x >= cx ? 1 : 0) + (spot.y >= cy ? 2 : 0)]++;
    radial.push(Math.hypot((spot.x - cx) / rx, (spot.y - cy) / ry));
  }
  assert.ok(Math.abs(sumX / ring.length - cx) < width * 0.1, '重心应在模型框中心附近，不能缩在左上角');
  assert.ok(Math.abs(sumY / ring.length - cy) < height * 0.1, '重心应在模型框中心附近');
  assert.ok(Math.abs(minX - (marginX + 30)) < width * 0.15 && Math.abs((width - marginX - 30) - maxX) < width * 0.15,
    '应铺到框的左右两侧');
  assert.ok(Math.abs(minY - (cy - ry)) < height * 0.15 && Math.abs((cy + ry) - maxY) < height * 0.15,
    '应铺到框的上下两侧');
  assert.ok(quadrants.every(count => count > 0), '四个象限都要有节点，不能只围成一圈/挤在边角');

  // 不再围成圆/环：到中心的归一化距离必须有大有小（有靠中心的也有靠外的），不是同一半径
  const minR = Math.min(...radial);
  const maxR = Math.max(...radial);
  assert.ok(minR < 0.45, '应有节点落在中心附近，而不是全部贴在圆周上（最小归一化距离 ' + minR.toFixed(2) + '）');
  assert.ok(maxR > 0.9, '应有节点铺到外侧（最大归一化距离 ' + maxR.toFixed(2) + '）');
  assert.ok(maxR - minR > 0.5, '径向距离必须散开，不能是一个圆');

  // 不传 options 也走 800×600 默认框，全部点仍在框内
  const fallback = Overview.isolatedRing(result.nodes);
  assert.equal(fallback.length, 39);
  for (const spot of fallback) {
    assert.ok(spot.x >= 40 && spot.x <= 760 && spot.y >= 30 && spot.y <= 570);
  }
});

test('孤立节点很多时仍在占位内散开，不丢节点也不越界', () => {
  const nodes = [];
  for (let i = 0; i < 160; i++) {
    nodes.push({ id: '1-ISO' + String(i).padStart(5, '0'), isolated: true, title: 'Paper ' + i });
  }
  const width = 900;
  const height = 700;
  const marginX = 40;
  const marginY = 30;
  const bounds = new Map(nodes.map(n => [n.id, { half: 40, top: 10, bottom: 26 }]));
  const ring = Overview.isolatedRing(nodes, { width, height, marginX, marginY, bounds });
  assert.equal(ring.length, 160);
  assert.equal(new Set(ring.map(p => p.id)).size, 160, '不许丢节点或重复同一节点');
  for (const spot of ring) {
    assert.equal(spot.pinned, true);
    assert.ok(spot.x - 40 >= marginX - 1e-9 && spot.x + 40 <= width - marginX + 1e-9);
    assert.ok(spot.y - 10 >= marginY - 1e-9 && spot.y + 26 <= height - marginY + 1e-9);
  }
});

test('放射状中心取度数最大的节点，并列时按 localKey 字典序，不取数组第一个', () => {
  const nodes = [
    { id: '1-ZZZZZZZZ' }, { id: '1-AAAAAAAA' }, { id: '1-MMMMMMM' }
  ];
  const edges = [
    { source: '1-AAAAAAAA', target: '1-ZZZZZZZZ' },
    { source: '1-AAAAAAAA', target: '1-MMMMMMM' },
    { source: '1-ZZZZZZZZ', target: '1-MMMMMMM' }
  ];
  assert.equal(Overview.pickCenter(nodes, edges), '1-AAAAAAAA');

  const tie = [{ id: '1-BBBBBBBB' }, { id: '1-AAAAAAAA' }];
  assert.equal(Overview.pickCenter(tie, [{ source: '1-BBBBBBBB', target: '1-AAAAAAAA' }]),
    '1-AAAAAAAA', '度数并列时取字典序最小，保证确定性');

  const allIsolated = build(
    [makeItem({ id: 601, key: 'ISO00001', title: 'A' }), makeItem({ id: 602, key: 'ISO00002', title: 'B' })],
    {}
  );
  assert.equal(allIsolated.centerId, '1-ISO00001');
  assert.equal(Overview.centerIsFallback(allIsolated), true, '全孤立要能说清「没有骨架」');
});

test('耦合边只在双方都抓过时成立，且计入 coverage', () => {
  const shared = ['R1', 'R2', 'R3'];
  const a = makeItem({ id: 701, key: 'COU0000A', title: 'A' });
  const b = makeItem({ id: 702, key: 'COU0000B', title: 'B' });
  const c = makeItem({ id: 703, key: 'COU0000C', title: 'C' }); // 没抓过
  const store = {
    '1-COU0000A': { updatedAt: 1, records: shared.map(id => record({ paperId: id, title: 'Ref ' + id })) },
    '1-COU0000B': { updatedAt: 1, records: shared.map(id => record({ paperId: id, title: 'Ref ' + id })) }
  };
  const result = build([a, b, c], store);
  const coupling = result.edges.filter(e => e.kind === 'coupling');
  assert.equal(coupling.length, 1, '共享三篇参考文献就是一条耦合边');
  assert.equal(coupling[0].weight, 3);
  assert.equal(result.coverage.edges.coupling, 1);
  const cov = result.edges.filter(e => e.kind === 'cocitation');
  assert.equal(cov.length, 0);
  assert.equal(result.coverage.unfetched, 1);
});

/* ---------------- P2：快照校验与冲突可见 ---------------- */

test('快照库归属与 DOI 都一致时才复用（DOI 采用归一化比较）', () => {
  const a = makeItem({ id: 65, key: 'SRC00065', title: 'Source Paper' });
  const b = makeItem({ id: 66, key: 'TGT00066', title: 'Target Paper', doi: '10.2/same' });
  const store = {
    '1-SRC00065': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Target Paper', doi: 'https://doi.org/10.2/Same',
        localLevel: 'matched', localItemID: 66, localLibraryID: 1, localReason: 'DOI'
      })]
    }
  };
  const result = build([a, b], store);
  assert.equal(result.coverage.snapshotReused, 1);
  assert.equal(result.coverage.revalidated, 0);
  assert.equal(result.edges.length, 1);
  assert.equal(
    Overview.snapshotStillValid({ doi: 'https://doi.org/10.2/Same', localLibraryID: 1 }, b),
    true
  );
});

test('条目 DOI 被改写后快照失效：不复用旧匹配，改由活索引重算', () => {
  const a = makeItem({ id: 61, key: 'SRC00061', title: 'Source Paper' });
  const b = makeItem({ id: 62, key: 'TGT00062', title: 'Target Paper', doi: '10.2/new' });
  const store = {
    '1-SRC00061': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Target Paper', doi: '10.2/old',
        localLevel: 'matched', localItemID: 62, localLibraryID: 1, localReason: 'DOI'
      })]
    }
  };
  const result = build([a, b], store);
  assert.equal(result.coverage.snapshotReused, 0, 'DOI 已不一致，快照不能复用');
  assert.equal(result.coverage.revalidated, 1, '活索引按标题仍认出同一篇，记 revalidated');
  assert.equal(result.edges.length, 1);
  assert.equal(result.edges[0].recovered, false);
});

test('快照失效且活索引也找不到时不画边，计 recordsUnresolved 而非 broken', () => {
  const a = makeItem({ id: 63, key: 'SRC00063', title: 'Source Paper' });
  const b = makeItem({ id: 64, key: 'TGT00064', title: 'Renamed Target', doi: '10.2/new' });
  const store = {
    '1-SRC00063': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Old Target', doi: '10.2/old',
        localLevel: 'matched', localItemID: 64, localLibraryID: 1, localReason: 'DOI'
      })]
    }
  };
  const result = build([a, b], store);
  assert.equal(result.coverage.snapshotReused, 0);
  assert.equal(result.edges.length, 0, '不能拿失效快照错画边');
  assert.equal(result.coverage.recordsResolved, 0);
  assert.equal(result.coverage.recordsUnresolved, 1);
  assert.equal(result.coverage.broken, 0, '条目还在，只是不再是同一篇');
});

test('快照库归属不符时落到活索引重算并计入 revalidated', () => {
  const a = makeItem({ id: 63, key: 'SRC00063', title: 'Source Paper' });
  const b = makeItem({ id: 64, key: 'TGT00064', title: 'Target Paper', doi: '10.2/ok' });
  const store = {
    '1-SRC00063': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Target Paper', doi: '10.2/ok',
        localLevel: 'matched', localItemID: 64, localLibraryID: 2, localReason: 'DOI'
      })]
    }
  };
  const result = build([a, b], store);
  assert.equal(result.coverage.snapshotReused, 0, '库归属不符，不能直接复用');
  assert.equal(result.edges.length, 1, '重算按 DOI 仍能确认同一目标');
  assert.equal(result.coverage.revalidated, 1);
  assert.equal(result.edges[0].recovered, false, '原本 matched，重算后记 revalidated 而非 recovered');
});

test('旧记录缺 localLibraryID / DOI 时跳过对应校验，不倒退成全部不可复用', () => {
  const a = makeItem({ id: 67, key: 'SRC00067', title: 'Source Paper' });
  const b = makeItem({ id: 68, key: 'TGT00068', title: 'Target Paper', doi: '10.2/legacy' });
  const store = {
    '1-SRC00067': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Target Paper', doi: '',
        localLevel: 'matched', localItemID: 68, localReason: 'title+author/year'
      })]
    }
  };
  const result = build([a, b], store);
  assert.equal(result.coverage.snapshotReused, 1);
  assert.equal(result.edges.length, 1);
});

test('重复候选记录计入 coverage.conflictRecords（快照与活索引两路）', () => {
  const a = makeItem({ id: 71, key: 'SRC00071', title: 'Source Paper' });
  const b = makeItem({ id: 72, key: 'DUP00072', title: 'Duplicate Paper', doi: '10.1/dup' });
  const c = makeItem({ id: 73, key: 'DUP00073', title: 'Duplicate Paper', doi: '10.1/dup' });

  // 快照路径：记录里带着上次匹配时的冲突候选数
  const viaSnapshot = build([a, b], {
    '1-SRC00071': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Duplicate Paper', doi: '10.1/dup',
        localLevel: 'matched', localItemID: 72, localLibraryID: 1, localConflicts: 2
      })]
    }
  });
  assert.equal(viaSnapshot.coverage.snapshotReused, 1);
  assert.equal(viaSnapshot.coverage.conflictRecords, 1);

  // 活索引路径：快照失效后重算，match 返回 conflicts 候选
  const viaLive = Overview.build({
    items: [a, b, c],
    relations: {
      items: {
        '1-SRC00071': {
          updatedAt: 1,
          records: [record({
            paperId: 'P', title: 'Duplicate Paper', doi: '10.1/dup',
            localLevel: 'matched', localItemID: null, localReason: 'DOI'
          })]
        }
      }
    },
    itemByID: new Map([[71, a], [72, b], [73, c]]),
    match: () => ({
      level: 'matched', item: b, reason: 'DOI', score: 1,
      conflicts: [{ id: 72, libraryID: 1 }, { id: 73, libraryID: 1 }]
    }),
    similarity: Similarity
  });
  assert.equal(viaLive.coverage.revalidated, 1);
  assert.equal(viaLive.coverage.conflictRecords, 1);
  assert.equal(viaLive.edges.length, 1);

  // 无冲突记录不计
  assert.equal(viaSnapshot.coverage.conflictRecords + 0, 1);
  const plain = build([a, b], {
    '1-SRC00071': {
      updatedAt: 1,
      records: [record({
        paperId: 'P', title: 'Duplicate Paper', doi: '10.1/dup',
        localLevel: 'matched', localItemID: 72, localLibraryID: 1
      })]
    }
  });
  assert.equal(plain.coverage.conflictRecords, 0);
});

test('similarity 只有旧接口时退回 pairSimilarity，结果与预计算路径逐字段一致', () => {
  const a = makeItem({ id: 1, key: 'AAAA1111', title: 'Anchor Paper', doi: '10.1/aaa' });
  const b = makeItem({ id: 2, key: 'BBBB2222', title: 'Target Paper', doi: '10.2/bbb' });
  const c = makeItem({ id: 3, key: 'CCCC3333', title: 'Other Paper', doi: '10.3/ccc' });
  const recs = ids => ids.map(id => record({ paperId: id, title: 'Paper ' + id, localLevel: 'missing' }));
  const store = {
    '1-AAAA1111': { updatedAt: 1, records: recs(['R1', 'R2', 'R3']) },
    '1-BBBB2222': { updatedAt: 1, records: recs(['R1', 'R2', 'R4']) },
    '1-CCCC3333': { updatedAt: 1, records: recs(['R1', 'R3', 'R4']) }
  };
  const items = [a, b, c];
  const itemByID = new Map([[1, a], [2, b], [3, c]]);
  const opts = { minShared: 2, maxEdgesPerNode: 8 };
  const legacy = {
    buildDF: (...args) => Similarity.buildDF(...args),
    idfMap: (...args) => Similarity.idfMap(...args),
    sharedPairs: (...args) => Similarity.sharedPairs(...args),
    pairSimilarity: (...args) => Similarity.pairSimilarity(...args)
  };
  const viaNew = Overview.build({
    items, relations: { items: store }, itemByID,
    match: matchFactory(items), similarity: Similarity, options: opts
  });
  const viaOld = Overview.build({
    items, relations: { items: store }, itemByID,
    match: matchFactory(items), similarity: legacy, options: opts
  });
  const sig = r => JSON.stringify({
    coverage: r.coverage,
    edges: Array.from(r.edges, e => ({
      source: e.source, target: e.target, kind: e.kind, sim: e.sim, weight: e.weight
    }))
  });
  assert.equal(viaNew.coverage.edges.coupling, 3);
  assert.equal(sig(viaNew), sig(viaOld));
});

test('hideUnfetched 去掉无记录节点，并把保留子图的度数、孤立、边数与隐藏数一起重算', () => {
  const a = makeItem({ id: 1, key: 'AAAA0001', title: 'Anchor Paper' });
  const b = makeItem({ id: 2, key: 'BBBB0002', title: 'Target Paper' });
  const c = makeItem({ id: 3, key: 'CCCC0003', title: 'Lonely One' });
  const d = makeItem({ id: 4, key: 'DDDD0004', title: 'Lonely Two' });
  const e = makeItem({ id: 5, key: 'EEEE0005', title: 'Fetched No Edge' });
  const store = {
    '1-AAAA0001': {
      updatedAt: 1,
      records: [record({ paperId: 'P-B', title: 'Target Paper' })]
    },
    '1-BBBB0002': {
      updatedAt: 1,
      records: [record({ paperId: 'P-X', title: 'Outside Paper' })]
    },
    '1-EEEE0005': {
      updatedAt: 1,
      records: [record({ paperId: 'P-Y', title: 'Another Outside Paper' })]
    }
  };
  const items = [a, b, c, d, e];

  const before = build(items, store);
  assert.equal(before.nodes.length, 5);
  assert.equal(before.coverage.hiddenUnfetched, 0, '默认口径（未开开关）一个都不隐藏');

  const after = build(items, store, { hideUnfetched: true });
  assert.deepEqual(Array.from(after.nodes, n => n.id).sort(),
    ['1-AAAA0001', '1-BBBB0002', '1-EEEE0005']);
  assert.ok(Array.from(after.nodes).every(n => n.fetched));
  assert.equal(after.edges.length, 1, '只留两端都在的引用边');
  assert.equal(after.coverage.hiddenUnfetched, 2);
  assert.equal(after.coverage.kept, 3);
  assert.equal(after.coverage.isolated, 1, 'E 无库内边，仍是孤岛；C/D 已不在图上');
  assert.equal(after.coverage.edges.cite, 1);
  assert.equal(after.coverage.oneSided, 1);
  assert.equal(after.coverage.mutual, 0);
  const byID = new Map(Array.from(after.nodes, n => [n.id, n]));
  assert.equal(byID.get('1-AAAA0001').degree, 1);
  assert.equal(byID.get('1-AAAA0001').outDegree, 1);
  assert.equal(byID.get('1-BBBB0002').degree, 1);
  assert.equal(byID.get('1-BBBB0002').inDegree, 1);
  assert.equal(byID.get('1-EEEE0005').degree, 0);
  assert.equal(byID.get('1-EEEE0005').isolated, true);
  assert.equal(after.centerId, '1-AAAA0001', '中心取保留后的图（度数并列取字典序最小）');
});

test('hideUnfetched 在截断之后剔除，不拿上限余量回填被截掉的条目', () => {
  const a = makeItem({ id: 1, key: 'AAAA0001', title: 'Anchor Paper' });
  const b = makeItem({ id: 2, key: 'BBBB0002', title: 'Target Paper' });
  const c = makeItem({ id: 3, key: 'CCCC0003', title: 'Lonely One' });
  const d = makeItem({ id: 4, key: 'DDDD0004', title: 'Lonely Two' });
  const store = {
    '1-AAAA0001': {
      updatedAt: 1,
      records: [record({ paperId: 'P-B', title: 'Target Paper' })]
    },
    '1-BBBB0002': {
      updatedAt: 1,
      records: [record({ paperId: 'P-X', title: 'Outside Paper' })]
    }
  };
  const result = build([a, b, c, d], store, { maxNodes: 3, hideUnfetched: true });
  // maxNodes=3 → 孤立配额 2（C/D），有边配额 1（A）；B 在截断时已丢。
  assert.deepEqual(Array.from(result.nodes, n => n.id), ['1-AAAA0001']);
  assert.equal(result.coverage.truncated.dropped, 1, '截断只发生一次，B 不会被回填');
  assert.equal(result.coverage.hiddenUnfetched, 2);
  assert.equal(result.coverage.kept, 1);
  assert.equal(result.coverage.isolated, 1, 'A 的唯一边随 B 截断消失，A 成孤岛');
  assert.equal(result.edges.length, 0);
  assert.equal(result.coverage.edges.cite, 0);
  assert.equal(result.nodes[0].degree, 0);
});
