/**
 * 详情栏渲染模块（modules/graph-detail.js）：从 content/graph.js 抽出的右侧详情面板 DOM 构建。
 *
 * 覆盖：空态、状态徽标（收录/总览有记录/孤立）、关键数字（被引/连线数/关联度）、
 * 「更多信息」折叠区（连线构成/抓取/孤立/观测时间 + 本地条目/DOI/匹配依据），
 * 以及 ZoteroGraphUI.showDetail / showEmptyDetail 的薄委托。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));
const detailFile = fileURLToPath(new URL('../modules/graph-detail.js', import.meta.url));
const uiFile = fileURLToPath(new URL('../content/graph.js', import.meta.url));

function makeDocument() {
  function el(tag) {
    return {
      tag, className: '', textContent: '', title: '', open: false,
      children: [], listeners: {},
      appendChild(child) { this.children.push(child); return child; },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        return child;
      },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      fire(type) { for (const fn of (this.listeners[type] || []).slice()) fn(); },
      get firstChild() { return this.children[0] || null; }
    };
  }
  return {
    createElement: tag => el(tag),
    createTextNode: text => ({ nodeText: String(text) })
  };
}

function find(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const child of node.children || []) find(child, pred, out);
  return out;
}

function textOf(node) {
  if (!node) return '';
  if (node.nodeText != null) return node.nodeText;
  let s = node.textContent || '';
  for (const child of node.children || []) s += textOf(child);
  return s;
}

function loadModules() {
  const document = makeDocument();
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON, document };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(detailFile, 'utf8'), context, { filename: detailFile });
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  return { Detail: context.ZoteroGraphDetail, UI: context.ZoteroGraphUI, document };
}

const cached = loadModules();
const { Detail, UI } = cached;

test('empty：清空后写「文献详情」标题与提示语，空消息回落默认句', () => {
  const doc = makeDocument();
  const box = doc.createElement('div');
  box.appendChild(doc.createElement('p'));
  Detail.empty(doc, box, '自定义提示');
  assert.equal(box.children.length, 2);
  assert.equal(box.children[0].tag, 'h3');
  assert.equal(box.children[0].textContent, '文献详情');
  assert.equal(box.children[1].tag, 'p');
  assert.equal(box.children[1].textContent, '自定义提示');

  Detail.empty(doc, box, '');
  assert.equal(box.children[1].textContent, '点击节点查看关联路径与库内状态。');
  // box 为空也不抛错
  Detail.empty(doc, null, 'x');
});

test('levelBadge：收录状态三档映射统一', () => {
  assert.deepEqual({ ...Detail.levelBadge('matched') }, { label: '库内', kind: 'ok' });
  assert.deepEqual({ ...Detail.levelBadge('ambiguous') }, { label: '疑似库内', kind: 'warn' });
  assert.deepEqual({ ...Detail.levelBadge('missing') }, { label: '未收录', kind: 'miss' });
  assert.deepEqual({ ...Detail.levelBadge(undefined) }, { label: '未收录', kind: 'miss' });
});

test('badges：收录徽标带匹配依据 title；总览追加有记录/无记录与孤立', () => {
  const doc = makeDocument();
  const seed = Detail.badges(doc, { local: { level: 'matched', reason: 'seed item' } }, false, 3);
  assert.equal(seed.className, 'zg-detail-badges');
  assert.equal(seed.children.length, 1);
  assert.equal(seed.children[0].className, 'zg-detail-badge ok');
  assert.equal(textOf(seed.children[0]), '库内');
  assert.equal(seed.children[0].title, 'seed item');

  const miss = Detail.badges(doc, { local: null }, false, 0);
  assert.equal(miss.children[0].className, 'zg-detail-badge miss');
  assert.equal(textOf(miss.children[0]), '未收录');
  assert.equal(miss.children[0].title, '');

  const ambiguous = Detail.badges(doc, { local: { level: 'ambiguous' } }, false, 0);
  assert.equal(ambiguous.children[0].className, 'zg-detail-badge warn');
  assert.equal(textOf(ambiguous.children[0]), '疑似库内');

  const ov = Detail.badges(doc, { local: { level: 'matched' }, fetched: true }, true, 0);
  assert.deepEqual(Array.from(ov.children).map(c => textOf(c)), ['库内', '有记录', '孤立']);
  assert.equal(ov.children[1].className, 'zg-detail-badge ok');
  assert.equal(ov.children[2].className, 'zg-detail-badge miss');

  const ov2 = Detail.badges(doc, { local: { level: 'missing' }, fetched: false }, true, 2);
  assert.deepEqual(Array.from(ov2.children).map(c => textOf(c)), ['未收录', '无记录']);
  assert.equal(ov2.children[1].className, 'zg-detail-badge miss');
});

test('stats：被引恒显示，总览报连线数，种子视图有关联度才显示', () => {
  const doc = makeDocument();
  const s1 = Detail.stats(doc, { citationCount: 12 }, false, 0, null);
  assert.equal(s1.className, 'zg-detail-stats');
  assert.equal(s1.children.length, 1);
  assert.equal(textOf(s1.children[0]), '被引 12');

  const s2 = Detail.stats(doc, { citationCount: 7 }, true, 4, 0.5);
  assert.equal(s2.children.length, 2);
  assert.equal(textOf(s2.children[0]), '被引 7');
  assert.equal(textOf(s2.children[1]), '连线数 4');

  const s3 = Detail.stats(doc, { citationCount: null }, false, 0, 0.456);
  assert.equal(textOf(s3.children[0]), '被引 0');
  assert.equal(textOf(s3.children[1]), '与种子关联度 45.6%');
});

test('more：总览折叠区行序、折叠态与 toggle 回调；缺文案时标签退到 key 末段', () => {
  const doc = makeDocument();
  const observed = 1700000000000;
  const node = {
    local: { item: { getField: () => 'Seed Title' }, reason: 'doi exact' },
    externalIds: { DOI: '10.1/x' },
    fetched: false,
    degree: 0,
    records: { references: 3, citations: 4 },
    observedAt: observed
  };
  const toggles = [];
  const labels = {
    'zg-detail-degree': '连线构成',
    'zg-detail-fetched': '抓取',
    'zg-detail-never-fetched': '从未抓取',
    'zg-detail-island': '孤立原因',
    'zg-detail-island-why': '没有记录',
    'zg-detail-observed': '观测时间'
  };
  const details = Detail.more(doc, node, true, 0, {
    text: key => labels[key] || '',
    textf: (key, args) => {
      if (key === 'zg-detail-degree-value') return args.inCount + '/' + args.outCount;
      if (key === 'zg-detail-records') return args.references + '+' + args.citations;
      return '';
    },
    open: true,
    onToggle: value => toggles.push(value)
  });
  assert.equal(details.tag, 'details');
  assert.equal(details.className, 'zg-detail-more');
  assert.equal(details.open, true);
  assert.equal(details.children[0].tag, 'summary');
  assert.equal(details.children[0].textContent, '更多信息');
  const rows = details.children.slice(1).map(textOf);
  assert.deepEqual(rows, [
    '连线构成：0/0',
    '抓取：从未抓取',
    '孤立原因：没有记录',
    '观测时间：' + new Date(observed).toLocaleString(),
    '本地条目：Seed Title',
    'DOI：10.1/x',
    '匹配依据：doi exact'
  ]);
  assert.deepEqual(toggles, []);
  details.open = false;
  details.fire('toggle');
  assert.deepEqual(toggles, [false]);

  // 抓取过有记录时走 records 分支；折叠态由调用方给 open
  const fetched = Detail.more(doc, {
    fetched: true, degree: 2, records: { references: 3, citations: 4 }, local: null
  }, true, 2, {
    text: key => labels[key] || '',
    textf: (key, args) => (key === 'zg-detail-records' ? args.references + '+' + args.citations : ''),
    open: false
  });
  assert.equal(fetched.open, false);
  const fetchedRows = fetched.children.slice(1).map(textOf);
  assert.equal(fetchedRows.includes('抓取：3+4'), true);
  assert.equal(fetchedRows.includes('本地条目：—'), true);
  assert.equal(fetchedRows.includes('DOI：—'), true);

  // 种子视图（非总览）不写连线/抓取/孤立/观测行；缺文案时标签退到 key 去掉 zg- 前缀
  const seed = Detail.more(doc, { local: null }, false, 0, {
    text: () => '',
    textf: () => ''
  });
  assert.deepEqual(seed.children.slice(1).map(textOf), ['本地条目：—', 'DOI：—']);
  const fallback = Detail.more(doc, { local: null }, true, 1, {
    text: () => '',
    textf: () => '',
    open: false
  });
  assert.ok(fallback.children.slice(1).map(textOf)
    .some(row => row.startsWith('detail-fetched：')), '缺文案时标签用 key 去掉 zg- 前缀');
});

test('populate：标题/作者年份期刊/徽标/数字/折叠区按顺序组装，缺元数据不留空行', () => {
  const doc = makeDocument();
  const box = doc.createElement('div');
  box.appendChild(doc.createElement('stale'));
  const node = {
    title: '',
    authors: [{ name: 'Ada' }, { name: '' }, { name: 'Bob' }],
    year: 2020,
    venue: 'Nature',
    citationCount: 3,
    local: { level: 'matched', reason: 'seed item' },
    externalIds: { DOI: '10.1/a' }
  };
  Detail.populate(doc, box, node, {
    overview: false, degree: 0, sim: 0.5,
    text: () => '', textf: () => '', moreOpen: false, onMoreToggle: () => {}
  });
  assert.deepEqual(Array.from(box.children).map(c => c.tag),
    ['h3', 'p', 'div', 'div', 'details']);
  assert.equal(box.children[0].textContent, '(untitled)');
  assert.equal(box.children[1].className, 'zg-detail-meta');
  assert.equal(box.children[1].textContent, 'Ada, Bob · 2020 · Nature');
  assert.equal(box.children[2].className, 'zg-detail-badges');
  assert.equal(box.children[3].className, 'zg-detail-stats');
  assert.equal(textOf(box.children[3]), '被引 3与种子关联度 50.0%');
  assert.equal(box.children[4].className, 'zg-detail-more');
  assert.equal(box.children[4].open, false);

  // 没有作者/年份/期刊时不插元数据行
  const box2 = doc.createElement('div');
  Detail.populate(doc, box2, { title: 'T', local: { level: 'missing' } }, {
    overview: false, degree: 0, sim: null,
    text: () => '', textf: () => '', moreOpen: true, onMoreToggle: () => {}
  });
  assert.deepEqual(Array.from(box2.children).map(c => c.tag), ['h3', 'div', 'div', 'details']);
  assert.equal(box2.children[3].open, true);
});

test('ZoteroGraphUI.showDetail / showEmptyDetail 委托给模块并回写 detailMoreOpen', () => {
  const doc = makeDocument();
  const box = doc.createElement('div');
  doc.getElementById = id => (id === 'detail' ? box : null);
  const context = {
    console, Math, Date, Map, Set, Number, String, Object, Array, JSON, document: doc
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(detailFile, 'utf8'), context, { filename: detailFile });
  vm.runInContext(fs.readFileSync(uiFile, 'utf8'), context, { filename: uiFile });
  const ui = Object.assign(Object.create(context.ZoteroGraphUI), {
    state: { scope: 'seed', detailMoreOpen: false }
  });

  ui.showEmptyDetail('空着');
  assert.equal(box.children[0].textContent, '文献详情');
  assert.equal(box.children[1].textContent, '空着');

  const node = {
    id: 'n1', title: 'Hello', local: { level: 'matched' }, citationCount: 2
  };
  ui.showDetail(node, { nodes: [node], edges: [] });
  assert.equal(box.children[0].textContent, 'Hello');
  assert.equal(textOf(box), 'Hello库内被引 2更多信息本地条目：—DOI：—');
  const details = find(box, n => n.tag === 'details')[0];
  details.open = true;
  details.fire('toggle');
  assert.equal(ui.state.detailMoreOpen, true);
});
