/**
 * 图谱窗口导出模块（modules/graph-export.js）：CSV 行/文本、导出用 CSS、SVG 序列化与落盘。
 *
 * 从 content/graph.js 的 exportCSV / exportStyleSheet / exportSvgString / saveExport / download
 * 抽出。覆盖：CSV 列（种子 8 列 / 总览追加 4 列）、引号转义与 BOM、导出样式表（基础 + 时间轴追加、
 * 标签描边随 1/k）、SVG 克隆补 style 与背景、落盘重名加序号与失败回调、无 Zotero 时的下载回退。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const exportFile = fileURLToPath(new URL('../modules/graph-export.js', import.meta.url));

function load() {
  const context = { console, Math, Date, Map, Set, Number, String, Object, Array, JSON, Promise };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(exportFile, 'utf8'), context, { filename: exportFile });
  return context.ZoteroGraphExport;
}

const Export = load();
const THEME = {
  fg: '#111', bg: '#222', focus: '#333', edgeCite: '#444', edgeCo: '#555',
  muted: '#666', surface: '#777', border: '#888'
};

test('csv：种子视图 8 列、总览追加 4 列，引号转义并带 BOM', () => {
  const graph = {
    nodes: [
      {
        title: 'Paper "A"', year: 2020, externalIds: { DOI: '10.1/a' },
        local: { level: 'matched', item: { key: 'K1' } }, citationCount: 5
      },
      {
        title: 'B', year: null, local: { level: 'missing' }, citationCount: 0,
        fetched: false, degree: 2, inDegree: 1, outDegree: 1
      }
    ]
  };
  const similarity = node => (node.title === 'B' ? 0.5 : '');
  const radius = () => 10;

  const seed = Export.csv(graph, { overview: false, similarity, radius });
  assert.ok(seed.startsWith('\ufeff'), 'CSV 以 BOM 开头');
  const seedRows = seed.slice(1).split('\r\n');
  assert.equal(seedRows[0], '"title","year","doi","status","similarity","radius","citations","localItemKey"');
  assert.equal(seedRows[1],
    '"Paper ""A""","2020","10.1/a","matched","","10.00","5","K1"');
  assert.equal(seedRows[2],
    '"B","","","missing","0.5","10.00","0",""');

  const overview = Export.csv(graph, { overview: true, similarity, radius });
  const ovRows = overview.slice(1).split('\r\n');
  assert.equal(ovRows[0],
    '"title","year","doi","status","similarity","radius","citations","localItemKey",'
    + '"degree","inDegree","outDegree","fetched"');
  assert.equal(ovRows[2],
    '"B","","","missing","0.5","10.00","0","","2","1","1","no"');
  assert.ok(ovRows[1].endsWith('"0","0","0","yes"'));
});

test('styleSheet：基础规则含标签颜色/背景/选中环/总览边，标签描边宽度随 1/k', () => {
  const base = Export.styleSheet(THEME, { timeline: false, k: 2 });
  assert.ok(base.includes('.zg-edge{vector-effect:non-scaling-stroke}'));
  assert.ok(base.includes('.zg-edge-preview{display:none}'));
  assert.ok(base.includes('.zg-node text{fill:#111;'));
  assert.ok(base.includes(';stroke:#222;stroke-width:1.50;stroke-linejoin:round}'), '3 / k 保留两位');
  assert.ok(base.includes('.zg-node.selected circle{stroke:#333;stroke-width:4;opacity:1}'));
  assert.ok(base.includes('.zg-edge.cite{stroke:#444}'));
  assert.ok(base.includes('.zg-edge.cocitation{stroke:#555;stroke-dasharray:5 4}'));
  assert.ok(base.includes('.zg-arrow{fill:#444}'));
  assert.equal(base.includes('.zg-tl-axis'), false, '非时间轴不带时间轴规则');

  // 默认主题兜底
  const defaults = Export.styleSheet({}, {});
  assert.ok(defaults.includes('fill:#26221c'));
  assert.ok(defaults.includes('stroke:#fbf8f1'));
  assert.ok(defaults.includes('stroke-width:3.00;stroke-linejoin:round}'));
});

test('styleSheet：时间轴模式追加轴/网格/未知区/标注规则', () => {
  const css = Export.styleSheet(THEME, { timeline: true, k: 1 });
  assert.ok(css.includes('.zg-tl-axis{stroke:#666;stroke-opacity:0.65;stroke-width:1}'));
  assert.ok(css.includes('.zg-tl-grid{stroke:#666;stroke-opacity:0.16;stroke-width:1}'));
  assert.ok(css.includes('.zg-tl-tick.major{stroke-opacity:0.55}'));
  assert.ok(css.includes('.zg-tl-unknown-panel{fill:#777;stroke:#888;stroke-width:1}'));
  assert.ok(css.includes('.zg-tl-label{fill:#111;font-size:12px;paint-order:stroke;stroke:#222;'
    + 'stroke-width:3px;stroke-linejoin:round;'));
  assert.ok(css.includes('.zg-tl-callout.selected .zg-tl-label{fill:#333;font-weight:600}'));
  assert.ok(css.includes('.zg-tl-leader{stroke:#666;stroke-opacity:0.5;stroke-width:1}'));
});

test('svgString：空画布返回 null；非空时克隆补 xmlns、style 与背景 rect 再序列化', () => {
  const clone = {
    attrs: {},
    children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    insertBefore(node, ref) {
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(node);
      else this.children.splice(i, 0, node);
      return node;
    },
    get firstChild() { return this.children[0] || null; }
  };
  const svg = {
    childNodes: [{}],
    getAttribute(k) { return k === 'viewBox' ? '0 0 800 600' : null; },
    cloneNode() { return clone; }
  };
  const doc = {
    createElementNS(ns, tag) {
      return {
        tag, ns, attrs: {}, textContent: '',
        setAttribute(k, v) { this.attrs[k] = String(v); }
      };
    }
  };
  const serializer = {
    serializeToString(node) {
      return node.children.map(c => c.tag + ':' + (c.attrs.fill || '') + ':' + (c.textContent || ''))
        .join('|');
    }
  };

  assert.equal(Export.svgString(doc, { childNodes: [] }, { sheet: 'css', bg: '#fff', serializer }), null);
  assert.equal(Export.svgString(doc, null, { sheet: 'css', bg: '#fff', serializer }), null);

  const text = Export.svgString(doc, svg, { sheet: '.x{}', bg: '#123456', serializer });
  assert.equal(text, 'style::.x{}|rect:#123456:');
  assert.equal(clone.attrs.xmlns, 'http://www.w3.org/2000/svg');
  assert.equal(clone.children.length, 2);
  assert.deepEqual(clone.children[1].attrs, {
    x: '0', y: '0', width: '800', height: '600', fill: '#123456'
  });
});

test('save：写盘到 <数据目录>/export，重名自动加序号，成功/失败回调可观测', async () => {
  const createdDirs = [];
  const written = [];
  const existing = new Set(['C:\\data\\export\\out.csv']);
  const zotero = {
    isWin: true,
    DataDirectory: { dir: 'C:\\data' },
    File: {
      async createDirectoryIfMissingAsync(dir) { createdDirs.push(dir); },
      pathToFile(path) { return { exists: () => existing.has(path) }; },
      async putContentsAsync(path, text) { written.push([path, text]); }
    }
  };
  const saved = [];
  const errors = [];
  const result = await Export.save(zotero, 'out.csv', 'hello', {
    onSaved: path => saved.push(path),
    onError: e => errors.push(e)
  });
  assert.deepEqual(createdDirs, ['C:\\data\\export']);
  assert.equal(written[0][0], 'C:\\data\\export\\out-2.csv');
  assert.equal(written[0][1], 'hello');
  assert.equal(result, 'C:\\data\\export\\out-2.csv');
  assert.deepEqual(saved, ['C:\\data\\export\\out-2.csv']);
  assert.equal(errors.length, 0);

  // 写失败：错误交给 onError，返回 null，不抛出
  const failing = {
    isWin: false,
    DataDirectory: { dir: '/data' },
    File: {
      async createDirectoryIfMissingAsync() {},
      pathToFile() { return { exists: () => false }; },
      async putContentsAsync() { throw new Error('disk full'); }
    }
  };
  const failed = [];
  const errResult = await Export.save(failing, 'x.svg', '<svg/>', {
    onSaved: () => { throw new Error('不该调 onSaved'); },
    onError: e => failed.push(e.message)
  });
  assert.equal(errResult, null);
  assert.deepEqual(failed, ['disk full']);
});

test('save：没有 Zotero 写盘能力时退化为浏览器下载（返回 null 不抛错）', async () => {
  const result = await Export.save(null, 'zotero-graph.csv', 'text', {});
  assert.equal(result, null);
});

test('download：用 a[download] 触发下载并在 1 秒后回收 object URL', () => {
  const appended = [];
  const link = {
    href: '', download: '', clicked: 0, removed: 0,
    click() { this.clicked++; },
    remove() { this.removed++; }
  };
  const doc = {
    body: { appendChild(el) { appended.push(el); } },
    createElement(tag) { return tag === 'a' ? link : null; }
  };
  const blobs = [];
  const revoked = [];
  class FakeBlob {
    constructor(parts, opts) { this.parts = parts; this.opts = opts; }
  }
  const URLImpl = {
    createObjectURL(blob) { blobs.push(blob); return 'blob:url'; },
    revokeObjectURL(url) { revoked.push(url); }
  };
  const timers = [];
  const env = {
    document: doc, Blob: FakeBlob, URL: URLImpl,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; }
  };

  Export.download('zotero-graph.csv', 'hello', env);
  assert.equal(link.download, 'zotero-graph.csv');
  assert.equal(link.href, 'blob:url');
  assert.equal(link.clicked, 1);
  assert.equal(link.removed, 1);
  assert.equal(appended[0], link);
  assert.equal(blobs[0].parts[0], 'hello');
  assert.equal(blobs[0].opts.type, 'text/plain;charset=utf-8');
  assert.equal(timers[0].ms, 1000);
  timers[0].fn();
  assert.deepEqual(revoked, ['blob:url']);
});
