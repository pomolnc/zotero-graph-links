import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadGraphUiModules } from './helpers/graph-modules.mjs';

function loadModule(relativePath) {
  const file = fileURLToPath(new URL(relativePath, import.meta.url));
  const context = { console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}

const { ZoteroGraphIdentity } = loadModule('../modules/identity.js');
const { ZoteroGraphSimilarity } = loadModule('../modules/similarity.js');

test('DOI normalization handles prefixes and case', () => {
  assert.equal(
    ZoteroGraphIdentity.normalizeDOI(' https://doi.org/10.1234/ABC.XY '),
    '10.1234/abc.xy'
  );
  assert.equal(ZoteroGraphIdentity.normalizeDOI('doi:10.1/ABC'), '10.1/abc');
});

test('Extra field parses external IDs', () => {
  const extra = 'Semantic Scholar ID: abc123\nOpenAlex: W12345\nPMID: 98765\narXiv: 2401.01234';
  const parsed = ZoteroGraphIdentity.parseExtra(extra);
  assert.equal(parsed.s2.join(','), 'abc123');
  assert.equal(parsed.openAlex.join(','), 'W12345');
  assert.equal(parsed.pmid.join(','), '98765');
  assert.equal(parsed.arxiv.join(','), '2401.01234');
});

test('title similarity is high for minor punctuation changes', () => {
  const score = ZoteroGraphIdentity.dice(
    'Deep learning for welding: a review',
    'Deep learning for welding a review'
  );
  assert.ok(score > 0.9, `expected > 0.9, got ${score}`);
});

test('weighted Jaccard counts shared references', () => {
  const a = new Set(['r1', 'r2', 'r3']);
  const b = new Set(['r1', 'r2', 'r4']);
  const df = new Map([['r1', 3], ['r2', 2], ['r3', 1], ['r4', 1]]);
  const result = ZoteroGraphSimilarity.weightedJaccard(a, b, df, 4);
  assert.equal(result.shared, 2);
  assert.ok(result.score > 0 && result.score < 1);
});

test('buildGraph includes seed and keeps strong edges', () => {
  const raw = {
    seedRefs: new Set(['r1', 'r2', 'r3']),
    candidates: [
      { paperId: 'a', relation: 'reference', title: 'A', citationCount: 10, _refs: new Set(['r1', 'r2', 'x']), _citedBy: new Set(['c1']) },
      { paperId: 'b', relation: 'reference', title: 'B', citationCount: 8, _refs: new Set(['r1', 'r2', 'y']), _citedBy: new Set(['c1']) },
      { paperId: 'c', relation: 'citation', title: 'C', citationCount: 1, _refs: new Set(['z']), _citedBy: new Set() },
    ],
  };
  const graph = ZoteroGraphSimilarity.buildGraph(raw, 'seed', {
    maxNodes: 4,
    minShared: 2,
    maxEdgesPerNode: 6,
  });
  assert.equal(graph.nodes.length, 4);
  assert.ok(graph.nodes.some(node => node.id === 'seed'));
  assert.ok(graph.edges.some(edge =>
    (edge.source === 'a' && edge.target === 'b') ||
    (edge.source === 'b' && edge.target === 'a')
  ));
});

test('shortest path walks similarity edges', () => {
  const graph = {
    nodes: [{ id: 's' }, { id: 'a' }, { id: 'b' }],
    edges: [
      { source: 's', target: 'a', sim: 0.2 },
      { source: 'a', target: 'b', sim: 0.8 },
    ],
  };
  assert.equal(ZoteroGraphSimilarity.shortestPath(graph, 's', 'b').join(','), 's,a,b');
});

test('multi-seed graph keeps every seed and wires candidates to their own seed', () => {
  const raw = {
    seedRefs: new Set(['r1', 'r2']),
    seedRefsById: { s1: ['r1', 'r2'], s2: ['r1', 'r2'] },
    seedPapers: [
      { paperId: 's1', title: 'Seed One', year: 2007 },
      { paperId: 's2', title: 'Seed Two', year: 2010 },
    ],
    candidates: [
      { paperId: 'a', relation: 'reference', title: 'A', citationCount: 9, _refs: new Set(['r1', 'r2', 'x']), _citedBy: new Set(), _seedIds: ['s1'] },
      { paperId: 'b', relation: 'citation', title: 'B', citationCount: 4, _refs: new Set(['r1', 'r2', 'y']), _citedBy: new Set(), _seedIds: ['s2'] },
    ],
  };
  const graph = ZoteroGraphSimilarity.buildGraph(raw, ['s1', 's2'], {
    maxNodes: 10,
    minShared: 2,
    maxEdgesPerNode: 6,
  });
  const seeds = graph.nodes.filter(n => n.relation === 'seed').map(n => n.id).sort();
  // 跨 vm realm 的数组原型不同，deepEqual 会误报，用字符串比较
  assert.equal(seeds.join(','), 's1,s2');
  assert.equal(graph.nodes.find(n => n.id === 's1').title, 'Seed One');
  assert.ok(graph.edges.some(e => e.source === 's1' && e.target === 'a' && e.kind === 'seed'));
  assert.ok(graph.edges.some(e => e.source === 's2' && e.target === 'b' && e.kind === 'seed'));
  // 候选只连回把它带进图的那个种子，不应同时挂到另一个种子上
  assert.ok(!graph.edges.some(e => e.kind === 'seed' && e.source === 's1' && e.target === 'b'));
});

test('relation records label direction for references and citations', () => {
  const { ZoteroGraphRelations } = loadModule('../modules/relations.js');
  const ref = ZoteroGraphRelations.toRecord({
    paperId: 'W1',
    title: 'A referenced work',
    year: 2001,
    externalIds: { DOI: '10.1/x' },
    authors: [{ name: 'Ada Lovelace' }],
    citationCount: 5,
  }, 'reference');
  assert.equal(ref.type, 'reference');
  assert.equal(ref.relation, 'cites');
  assert.equal(ref.direction, 'out');
  assert.equal(ref.label, '本文引用');

  const cit = ZoteroGraphRelations.toRecord({ paperId: 'W2', title: 'A citing work' }, 'citation');
  assert.equal(cit.type, 'citation');
  assert.equal(cit.relation, 'citedBy');
  assert.equal(cit.direction, 'in');
  assert.equal(cit.label, '引用本文');
});

test('relations item key is scoped by library', () => {
  const { ZoteroGraphRelations } = loadModule('../modules/relations.js');
  assert.equal(ZoteroGraphRelations.itemKey({ libraryID: 1, key: 'ABCD1234' }), '1-ABCD1234');
  assert.equal(ZoteroGraphRelations.itemKey({ libraryID: 2, key: 'ABCD1234' }), '2-ABCD1234');
  assert.equal(ZoteroGraphRelations.itemKey({ key: 'ABCD1234' }), '');
});

// 回归：缓存里存的已是归一化对象（只有 paperId，没有 id/display_name）。
// 旧实现让 loadNeighborhood 对缓存对象再 normalize 一次 → paperId='' → 候选全丢，
// 图谱窗口报「没有可用的参考文献/施引文献」，而条目面板正常显示。
test('normalize is idempotent for already normalized papers', () => {
  const { ZoteroGraphOpenAlex } = loadModule('../modules/openalex.js');
  const apiPaper = {
    id: 'https://openalex.org/W1',
    ids: { doi: 'https://doi.org/10.1/x' },
    display_name: 'A work',
    publication_year: 2001,
    authorships: [{ author: { display_name: 'Ada' } }],
    cited_by_count: 7,
    primary_location: { source: { display_name: 'J' } },
    referenced_works: ['https://openalex.org/W2'],
  };
  const once = ZoteroGraphOpenAlex.normalize(apiPaper, 'reference');
  const twice = ZoteroGraphOpenAlex.normalize(once, 'reference');
  assert.equal(once.paperId, 'W1');
  assert.equal(twice.paperId, 'W1');
  assert.equal(twice.title, 'A work');
  assert.equal([...twice._refs].join(','), 'W2');
  assert.equal(twice.externalIds.DOI, '10.1/x');
  assert.equal(twice._refs.size, 1);
});

test('candidatesFromRaw keeps cached references and citations', () => {
  const { ZoteroGraphOpenAlex } = loadModule('../modules/openalex.js');
  // 结构等同 oa:raw:v2:* 缓存里的 payload（已归一化）
  const raw = {
    seedId: 'Wseed',
    seedRefs: new Set(['W1', 'W2']),
    seedPaper: { paperId: 'Wseed', title: 'Seed' },
    refPapers: [
      { paperId: 'W1', title: 'Ref One', citationCount: 5, _refs: new Set(['Wx']) },
      { paperId: 'W2', title: 'Ref Two', citationCount: 9, _refs: new Set() },
    ],
    citePapers: [
      { paperId: 'W3', title: 'Cit One', citationCount: 1, _refs: new Set(['W1']) },
    ],
  };
  const top = ZoteroGraphOpenAlex.candidatesFromRaw(raw, 60);
  assert.equal(top.length, 3);
  // 按被引数降序
  assert.equal(top.map(p => p.paperId).join(','), 'W2,W1,W3');
  assert.equal(top.find(p => p.paperId === 'W1').relation, 'reference');
  assert.equal(top.find(p => p.paperId === 'W3').relation, 'citation');
  // 共引：W3 引用了 W1
  assert.equal([...top.find(p => p.paperId === 'W1')._citedBy].join(','), 'W3');
  // 种子自身不会被当成候选
  assert.ok(!top.some(p => p.paperId === 'Wseed'));
});

test('graph can be built from locally saved relations when network has nothing', () => {
  const file = fileURLToPath(new URL('../content/graph.js', import.meta.url));
  const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
  const store = {
    '1-KEY1': {
      seed: { paperId: 'Wseed', title: 'Seed Paper', year: 2007, doi: '10.1/seed' },
      records: [
        { type: 'reference', paperId: 'W1', title: 'Ref One', authors: ['Ada'], citationCount: 4 },
        { type: 'citation', paperId: 'W3', title: 'Cit One', authors: ['Bob'] },
      ],
    },
  };
  const context = {
    console,
    Zotero: { debug: () => {} },
    ZoteroGraphRelations: {
      get: item => store[item.libraryID + '-' + item.key] || null,
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  loadGraphUiModules(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const UI = context.ZoteroGraphUI;
  const item = { id: 42, libraryID: 1, key: 'KEY1', getField: () => 'Seed Paper' };

  const raw = UI.rawFromLocalRelations([{ item, seedId: null }]);
  assert.ok(raw, 'expected a raw payload from local relations');
  assert.equal(raw.seedIds.join(','), 'Wseed');
  assert.equal(raw.candidates.length, 2);
  assert.equal(raw.candidates.find(p => p.paperId === 'W1').relation, 'reference');
  assert.equal(raw.candidates.find(p => p.paperId === 'W3').relation, 'citation');
  assert.equal(raw.seedPapers[0].title, 'Seed Paper');

  // 没有本地记录时返回 null，而不是抛错
  assert.equal(UI.rawFromLocalRelations([{ item: { ...item, key: 'NONE' }, seedId: null }]), null);
});
