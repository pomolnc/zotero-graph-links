/**
 * 重新生成 README 用的演示截图（docs/assets/screenshots/*.png）。
 *
 * 不启动 Zotero、不碰真实文献库：在无头 Edge 里加载插件真实的渲染代码——
 *  - 独立图谱窗口：content/graph.xhtml 的 DOM + content/style.css + modules/* + content/graph.js；
 *  - 条目面板（侧栏）：「引用与被引」「关系图谱」两个栏目，走 modules/item-pane.js +
 *    modules/pane-style.js + modules/mini-graph.js 的真实挂载与交互。
 * 数据统一用 offline/graph-data.json 的公开文献示例（Attention Is All You Need 邻域），
 * 只补齐节点在本地库里的「库内 / 疑似 / 未收录」状态，用于展示三种状态色。
 *
 * 用法：
 *   node scripts/readme-shots.mjs            # 生成全部截图
 *   node scripts/readme-shots.mjs --keep     # 保留 build/readme-shots/ 下的演示 HTML 便于排查
 *
 * 需要本机有 Edge（EDGE_PATH 可覆盖路径），与 bench/run-browser.mjs 同一套路，不装 npm 依赖。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const EDGE = process.env.EDGE_PATH
  || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT_DIR = path.join(root, 'docs', 'assets', 'screenshots');
const WORK_DIR = path.join(root, 'build', 'readme-shots');

const WIDTH = 1440;
const HEIGHT = 900;
const SCALE = 2;

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 图谱窗口渲染用到的一屏模块（与 bootstrap.js 的必选清单一致，去掉条目面板与网络层） */
const WINDOW_MODULES = [
  'modules/graph-style.js',
  'modules/similarity.js',
  'modules/d3-force.bundle.js',
  'modules/force-layout.js',
  'modules/layout-modes.js',
  'modules/graph-labels.js',
  'modules/graph-detail.js',
  'modules/graph-toast.js',
  'modules/graph-export.js',
  'modules/graph-timeline-paint.js'
];

/** 条目面板两个栏目渲染用到的模块（与 bootstrap.js 的加载顺序一致，去掉网络/同步/自动抓取） */
const PANEL_MODULES = [
  'modules/pane-style.js',
  'modules/graph-style.js',
  'modules/graph-layout.js',
  'modules/similarity.js',
  'modules/d3-force.bundle.js',
  'modules/force-layout.js',
  'modules/mini-graph.js',
  'modules/item-pane.js'
];

/** 解析 FTL 的值形式消息（只取 `key = value`，属性形式忽略，够图谱窗口用） */
function parseFtl(text) {
  const out = {};
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || /^\s*#/.test(raw)) { cur = null; continue; }
    const m = /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(raw);
    if (m) { cur = m[1]; out[cur] = m[2]; continue; }
    if (/^\s+\./.test(raw)) { cur = null; continue; }
    if (/^\s+/.test(raw) && cur) out[cur] += '\n' + raw.trim();
  }
  return out;
}

/** 给公开示例数据补上本库状态：引用数最高的 6 篇设为库内、随后 3 篇设为疑似，其余未收录 */
function buildDemoGraph(raw) {
  const nodes = raw.nodes.map(n => Object.assign({}, n));
  const seed = nodes.find(n => n.relation === 'seed');
  const rest = nodes.filter(n => n !== seed)
    .sort((a, b) => (b.citationCount || 0) - (a.citationCount || 0));
  const matched = new Set(rest.slice(0, 6).map(n => n.id));
  const ambiguous = new Set(rest.slice(6, 9).map(n => n.id));
  nodes.forEach((n, i) => {
    let level = 'missing';
    if (n === seed || matched.has(n.id)) level = 'matched';
    else if (ambiguous.has(n.id)) level = 'ambiguous';
    n.local = {
      level,
      reason: level === 'seed' ? 'seed item' : (level === 'missing' ? '' : 'title match'),
      score: level === 'missing' ? 0 : (level === 'ambiguous' ? 0.82 : 1),
      item: level === 'matched' ? { id: 1000 + i } : null
    };
  });
  return { nodes, edges: raw.edges.map(e => Object.assign({}, e)) };
}

function buildWindowHtml() {
  const xhtml = fs.readFileSync(path.join(root, 'content', 'graph.xhtml'), 'utf8');
  const bodyMatch = /<body>([\s\S]*)<\/body>/.exec(xhtml);
  if (!bodyMatch) throw new Error('content/graph.xhtml 里找不到 <body>');
  const body = bodyMatch[1]
    .replace(/<script src="graph-boot\.js"><\/script>/, '');

  const ftl = parseFtl(fs.readFileSync(path.join(root, 'locale', 'zh-CN', 'zotero-graph.ftl'), 'utf8'));
  const rawGraph = JSON.parse(fs.readFileSync(path.join(root, 'offline', 'graph-data.json'), 'utf8'));
  const demoGraph = buildDemoGraph(rawGraph);

  const scripts = WINDOW_MODULES.map(m => `<script src="../../${m}"></script>`).join('\n  ');

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8"/>
<title>Zotero Graph Links</title>
<link rel="stylesheet" href="../../content/style.css"/>
<style>
  /* 演示窗口铺满视口，模拟真实的独立图谱窗口 */
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
  body { background: var(--zg-bg); color: var(--zg-fg); font-family: var(--zg-font-ui); }
</style>
<script>
  // —— 宿主桩：只补图谱窗口渲染路径真正会碰到的 Zotero/Services/Localization ——
  // 1=浅色 0=深色；由页面加载前注入的脚本决定，没注入时默认浅色
  if (window.__ZG_PREF_THEME__ === undefined) window.__ZG_PREF_THEME__ = 1;
  window.Zotero = {
    debug() {},
    Prefs: {
      get(key) { return key === 'browser.theme.toolbar-theme' ? window.__ZG_PREF_THEME__ : null; },
      set() {}, clear() {}
    },
    getMainWindow() { return null; }
  };
  window.Services = {
    prefs: {
      addObserver() {}, removeObserver() {},
      getIntPref() { return 0; }, getBoolPref() { return false; }, getCharPref() { return ''; }
    },
    scriptloader: {}
  };
  window.__FTL = ${JSON.stringify(ftl)};
  window.Localization = function () {
    this.formatMessagesSync = function (items) {
      return items.map(function (it) {
        var v = window.__FTL[it.id];
        if (v == null) return { id: it.id };
        if (it.args) {
          v = v.replace(/\\{\\s*\\$(\\w+)\\s*\\}/g, function (_, n) {
            return (n in it.args) ? String(it.args[n]) : '{' + n + '}';
          });
        }
        return { id: it.id, value: v };
      });
    };
  };
</script>
<body>
${body}
  ${scripts}
<script src="../../content/graph.js"></script>
<script>
window.__ZG_GRAPH__ = ${JSON.stringify(demoGraph)};
window.__zgDemoRender = async function (layout) {
  const graph = window.__ZG_GRAPH__;
  ZoteroGraphUI.init({});
  // 演示桩：本地条目只暴露详情栏会读的 getField('title')
  graph.nodes.forEach(function (n) {
    if (n.local && n.local.item && !n.local.item.getField) {
      n.local.item.getField = function () { return n.title; };
    }
  });
  const seed = graph.nodes.find(function (n) { return n.relation === 'seed'; });
  const seedInput = document.getElementById('seedInput');
  if (seedInput) seedInput.value = (seed.externalIds && seed.externalIds.DOI) || seed.title;
  ZoteroGraphUI.state.rawGraph = graph;
  ZoteroGraphUI.render(graph);
  if (layout && layout !== 'force') ZoteroGraphUI.setLayoutMode(layout);
  else ZoteroGraphUI.setStatus('完成：' + graph.nodes.length + ' 个节点，' + graph.edges.length + ' 条边。');
  const boot = document.getElementById('bootStatus');
  if (boot) boot.remove();
  return true;
};
/** 力导向等收敛（rAF 循环自己停），确定性布局同步完成直接返回 */
window.__zgDemoSettled = function () {
  const UI = ZoteroGraphUI;
  if (UI.state.layout && UI.state.layout.deterministic) return true;
  return UI.state.timer == null;
};
window.__zgDemoFinish = function () {
  ZoteroGraphUI.fitView();
  return true;
};
</script>
</body>
</html>`;
}

/**
 * 给条目面板演示准备数据：引用 / 被引记录、库内状态，以及喂给真实构图函数的邻域候选。
 * 状态口径与图谱窗口一致：引用数最高的 6 篇「库内」、随后 3 篇「疑似库内」、其余「未收录」。
 * 邻域候选的 _refs / _citedBy 按示例图里的相似边合成私有 token（每对候选各自一组），
 * 让 ZoteroGraphSimilarity.buildGraph 能算出同样结构的缩略图。
 */
function buildPaneDemo(rawGraph) {
  const nodes = rawGraph.nodes;
  const seed = nodes.find(n => n.relation === 'seed');
  const others = nodes.filter(n => n !== seed);
  const byCite = others.slice().sort((a, b) => (b.citationCount || 0) - (a.citationCount || 0));
  const matched = new Set(byCite.slice(0, 6).map(n => n.paperId));
  const ambiguous = new Set(byCite.slice(6, 9).map(n => n.paperId));
  const levelOf = id => (matched.has(id) ? 'matched' : (ambiguous.has(id) ? 'ambiguous' : 'missing'));

  let itemSeq = 0;
  const toRecord = (n, type) => {
    const level = levelOf(n.paperId);
    const rec = {
      type,
      paperId: n.paperId,
      title: n.title,
      authors: (n.authors || []).map(a => (a && a.name ? a.name : String(a))),
      year: n.year || null,
      venue: n.venue || '',
      citationCount: n.citationCount || 0,
      doi: (n.externalIds && n.externalIds.DOI) || '',
      url: n.url || '',
      localLevel: level
    };
    if (level === 'matched') rec.localItemID = 1000 + (itemSeq++);
    return rec;
  };
  const refs = others.filter(n => n.relation === 'reference').map(n => toRecord(n, 'reference'));
  const cits = others.filter(n => n.relation === 'citation').map(n => toRecord(n, 'citation'));

  const candidates = new Map();
  for (const n of others) {
    candidates.set(n.paperId, {
      paperId: n.paperId,
      externalIds: n.externalIds || {},
      title: n.title,
      year: n.year || null,
      authors: n.authors || [],
      citationCount: n.citationCount || 0,
      venue: n.venue || '',
      url: n.url || '',
      relation: n.relation,
      _refs: [],
      _citedBy: []
    });
  }
  let edgeSeq = 0;
  for (const e of rawGraph.edges) {
    if (e.kind !== 'similarity') continue;
    const a = candidates.get(e.source);
    const b = candidates.get(e.target);
    if (!a || !b) continue;
    edgeSeq++;
    const sharedRef = Math.min(4, Math.max(0, e.sharedRef || 0));
    const sharedCite = Math.min(4, Math.max(0, e.sharedCite || 0));
    if (sharedRef >= 2) {
      for (let t = 0; t < sharedRef; t++) {
        a._refs.push('R' + edgeSeq + '_' + t);
        b._refs.push('R' + edgeSeq + '_' + t);
      }
    }
    if (sharedCite >= 2) {
      for (let t = 0; t < sharedCite; t++) {
        a._citedBy.push('C' + edgeSeq + '_' + t);
        b._citedBy.push('C' + edgeSeq + '_' + t);
      }
    }
    if (sharedRef < 2 && sharedCite < 2) {
      for (let t = 0; t < 2; t++) {
        a._refs.push('R' + edgeSeq + '_' + t);
        b._refs.push('R' + edgeSeq + '_' + t);
      }
    }
  }

  // 给两篇高频引用的参考文献补上与种子共享的参考文献清单，让种子边关联度有高低差异
  const seedRefs = [];
  ['W2194775991', 'W2964121744'].forEach((id, idx) => {
    const c = candidates.get(id);
    if (!c) return;
    for (let t = 0; t < 2 + idx; t++) {
      const tok = 'S' + t;
      if (!seedRefs.includes(tok)) seedRefs.push(tok);
      c._refs.push(tok);
    }
  });

  return {
    seed: {
      paperId: seed.paperId,
      title: seed.title,
      doi: (seed.externalIds && seed.externalIds.DOI) || '',
      year: seed.year || null
    },
    refs,
    cits,
    raw: { seedId: seed.paperId, seedRefs, candidates: [...candidates.values()] }
  };
}

/** 条目面板演示页：两块 360px 宽的栏目卡片并排，样式只提供 Zotero 设计令牌的浅色近似值 */
function buildPaneHtml() {
  const rawGraph = JSON.parse(fs.readFileSync(path.join(root, 'offline', 'graph-data.json'), 'utf8'));
  const demo = buildPaneDemo(rawGraph);

  const scripts = PANEL_MODULES.map(m => `<script src="../../${m}"></script>`).join('\n  ');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>Zotero Graph Links — 条目面板</title>
<style>
  /* Zotero 浅色主题设计令牌的近似值：栏内样式全部来自 modules/pane-style.js */
  :root {
    --fill-primary: #26231f;
    --fill-secondary: #6f695d;
    --fill-tertiary: #9a9a9a;
    --fill-quinary: rgba(118, 108, 92, 0.10);
    --material-border-quinary: rgba(118, 108, 92, 0.32);
    --accent-blue: #4072e5;
    --tag-purple: #9a5fd0;
    --accent-green: #2a9a4b;
    --accent-gold: #9a6b00;
    --accent-red: #c62828;
    --color-background: #ffffff;
  }
  html, body { margin: 0; padding: 0; }
  body {
    background: #f4f2ee;
    color: #26231f;
    font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
    font-size: 13px;
    -webkit-font-smoothing: antialiased;
  }
  #stage { display: inline-flex; align-items: flex-start; gap: 16px; padding: 16px; }
  .pane-frame {
    box-sizing: border-box; width: 360px; padding: 10px 10px 12px;
    background: #ffffff; border: 1px solid #e3ded4; border-radius: 10px;
  }
  .pane-head {
    display: flex; align-items: center; gap: 6px; padding: 2px 2px 8px;
    margin-bottom: 8px; border-bottom: 1px solid #ece8df;
    font-size: 13px; font-weight: 600; color: #26231f;
  }
  .pane-caret { font-size: 11px; opacity: 0.6; }
  .pane-summary { margin-left: auto; font-size: 11px; font-weight: 400; color: #8a8378; }
</style>
<script>
  window.Zotero = {
    debug() {},
    getMainWindow() { return null; },
    Utilities: { Internal: { openPreferences() {} } }
  };
</script>
</head>
<body>
<div id="stage">
  <section class="pane-frame" id="refsFrame">
    <div class="pane-head"><span class="pane-caret">▾</span><span class="pane-title">引用与被引</span><span class="pane-summary" id="refsSummary"></span></div>
    <div id="refsRoot"></div>
  </section>
  <section class="pane-frame" id="netFrame">
    <div class="pane-head"><span class="pane-caret">▾</span><span class="pane-title">关系图谱</span><span class="pane-summary" id="netSummary"></span></div>
    <div id="netRoot"></div>
  </section>
</div>
  ${scripts}
<script>
window.__ZG_PANE__ = ${JSON.stringify(demo)};
window.__zgPaneInit = function () {
  const P = window.__ZG_PANE__;
  const candidates = P.raw.candidates.map(function (c) {
    return Object.assign({}, c, { _refs: new Set(c._refs), _citedBy: new Set(c._citedBy) });
  });
  const slim = function (r, relation) {
    return {
      paperId: r.paperId, title: r.title, year: r.year,
      authors: (r.authors || []).map(function (name) { return { name: name }; }),
      citationCount: r.citationCount, venue: r.venue, relation: relation,
      _refs: new Set(), _citedBy: new Set()
    };
  };
  window.__ZG_RAW__ = {
    seedId: P.seed.paperId,
    seedRefs: P.raw.seedRefs.slice(),
    seedPaper: P.seed,
    candidates: candidates,
    refPapers: P.refs.map(function (r) { return slim(r, 'reference'); }),
    citePapers: P.cits.map(function (r) { return slim(r, 'citation'); })
  };
  window.__ZG_ENTRY__ = {
    provider: 'openalex',
    seed: P.seed,
    records: P.refs.concat(P.cits).map(function (r) { return Object.assign({}, r); }),
    updatedAt: Date.now(),
    persisted: true
  };
  window.__ZG_ITEM__ = {
    id: 9001, libraryID: 1, key: 'DEMO0001',
    isRegularItem: function () { return true; },
    getField: function (f) {
      if (f === 'title') return P.seed.title;
      if (f === 'DOI') return P.seed.doi || '';
      return '';
    }
  };
  window.ZoteroGraphCache = {
    init: async function () {},
    get: function (key) {
      return key === 'oa:raw:v2:' + P.seed.paperId ? window.__ZG_RAW__ : null;
    },
    set: function () {}
  };
  window.ZoteroGraphOpenAlex = {
    loadNeighborhood: async function () { return window.__ZG_RAW__; }
  };
  window.ZoteroGraphRelations = {
    init: async function () {},
    get: function () { return window.__ZG_ENTRY__; },
    stats: function (entry) {
      const records = (entry && entry.records) || [];
      const references = records.filter(function (r) { return r.type !== 'citation'; }).length;
      const citations = records.filter(function (r) { return r.type === 'citation'; }).length;
      return { references: references, citations: citations, total: records.length };
    },
    reload: async function () {}
  };
};
window.__zgPaneRefs = async function () {
  window.__zgPaneInit();
  ZoteroGraphItemPane.mountReferences(document.getElementById('refsRoot'), window.__ZG_ITEM__, {
    setSectionSummary: function (t) { document.getElementById('refsSummary').textContent = t; }
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 5000 && !document.querySelector('#refsRoot .zgp-item')) await new Promise(r => setTimeout(r, 40));
  // 按被引数排序，再把第一条「库内」记录展开，展示元信息、徽标与动作按钮
  const sortBtn = document.querySelector('#refsRoot .zgp-sort-btn[data-sort="citations"]');
  if (sortBtn) sortBtn.click();
  const rows = Array.from(document.querySelectorAll('#refsRoot .zgp-item'));
  const pick = rows.find(function (el) { return el._zgpRec && el._zgpRec.localLevel === 'matched'; }) || rows[0];
  if (pick) pick.querySelector('.zgp-item-head').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  // 折叠第二组「被引文献」，画面里只展开第一组
  const heads = document.querySelectorAll('#refsRoot .zgp-group-head');
  if (heads.length > 1) heads[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return rows.length;
};
window.__zgPaneNet = async function () {
  ZoteroGraphItemPane.mountNetwork(document.getElementById('netRoot'), window.__ZG_ITEM__, {
    setSectionSummary: function (t) { document.getElementById('netSummary').textContent = t; }
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 && !document.querySelector('#netRoot .zgp-mini .zgp-node')) await new Promise(r => setTimeout(r, 40));
  // 选中一篇「库内」的施引文献（没有则退而选「库内」的参考文献），展开下方详情卡片
  const recBy = new Map(window.__ZG_ENTRY__.records.map(function (r) { return [r.paperId, r]; }));
  const groups = Array.from(document.querySelectorAll('#netRoot .zgp-mini .zgp-node'));
  const info = groups.map(function (g) {
    return { g: g, id: g.getAttribute('data-node-id'), rec: recBy.get(g.getAttribute('data-node-id')) };
  });
  const target = info.find(function (x) { return x.rec && x.rec.localLevel === 'matched' && x.rec.type === 'citation'; })
    || info.find(function (x) { return x.rec && x.rec.localLevel === 'matched'; })
    || info[0];
  if (target) target.g.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  return info.length;
};
window.__zgPaneStageRect = function () {
  const r = document.getElementById('stage').getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};
</script>
</body>
</html>`;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      this.events.push(msg);
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async waitEvent(method, timeout = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const idx = this.events.findIndex(e => e.method === method);
      if (idx >= 0) return this.events.splice(idx, 1)[0];
      await sleep(40);
    }
    throw new Error('等待事件超时：' + method);
  }

  async evaluate(expression, timeout = 60000) {
    const timer = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('页面求值超时：' + expression.slice(0, 60))), timeout);
    });
    const call = this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true
    }).then(res => {
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        throw new Error('页面异常：' + (d.exception && d.exception.description || d.text));
      }
      return res.result.value;
    });
    return Promise.race([call, timer]);
  }
}

async function waitForDebugger(port) {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    }
    catch (e) { /* 还没起来 */ }
    await sleep(120);
  }
  throw new Error('Edge 调试端口没起来');
}

async function openWindow(port, url, prefTheme, width = WIDTH, height = HEIGHT) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: SCALE, mobile: false
  });
  // 在页面脚本执行前写死主题偏好
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__ZG_PREF_THEME__ = ${prefTheme};`
  });
  await cdp.send('Page.navigate', { url });
  await cdp.waitEvent('Page.loadEventFired');
  return { cdp, targetId: target.id };
}

async function shoot(port, baseUrl, { layout, theme, file, waitMs }) {
  const prefTheme = theme === 'dark' ? 0 : 1;
  const { cdp, targetId } = await openWindow(port, baseUrl, prefTheme);
  try {
    const errors = await cdp.evaluate(`(() => {
      const orig = console.error;
      window.__errs = [];
      console.error = (...a) => { window.__errs.push(a.join(' ')); orig(...a); };
      window.addEventListener('error', e => window.__errs.push(String(e.message)));
      return true;
    })()`);
    const boot = await cdp.evaluate(`window.__zgDemoRender(${JSON.stringify(layout)})`);
    if (!boot) throw new Error('页面初始化失败: ' + JSON.stringify(errors));
    // 等力导向收敛（最长 25s），确定性布局立即完成
    const t0 = Date.now();
    while (Date.now() - t0 < 25000) {
      const settled = await cdp.evaluate('window.__zgDemoSettled()');
      if (settled) break;
      await sleep(120);
    }
    await cdp.evaluate('window.__zgDemoFinish()');
    await sleep(waitMs || 500);
    const errs = await cdp.evaluate('window.__errs');
    if (errs && errs.length) throw new Error('页面报错：' + errs.join(' | '));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const outPath = path.join(OUT_DIR, file);
    fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
    console.log('saved', path.relative(root, outPath));
  }
  finally {
    try { await fetch(`http://127.0.0.1:${port}/json/close/${targetId}`); } catch (e) { /* ignore */ }
    try { cdp.ws.close(); } catch (e) { /* ignore */ }
  }
}

/** 条目面板：挂载两个栏目 → 展开一条引用 + 选中一个图谱节点 → 截取两块卡片 */
async function shootPane(port, url, file) {
  const { cdp, targetId } = await openWindow(port, url, 1, 820, 1200);
  try {
    await cdp.evaluate(`(() => {
      const orig = console.error;
      window.__errs = [];
      console.error = (...a) => { window.__errs.push(a.join(' ')); orig(...a); };
      window.addEventListener('error', e => window.__errs.push(String(e.message)));
      return true;
    })()`);
    const refRows = await cdp.evaluate('window.__zgPaneRefs()');
    if (!refRows) throw new Error('引用面板没有渲染出记录');
    const netNodes = await cdp.evaluate('window.__zgPaneNet()');
    if (!netNodes) throw new Error('图谱面板没有渲染出节点');
    await sleep(700);
    const errs = await cdp.evaluate('window.__errs');
    if (errs && errs.length) throw new Error('页面报错：' + errs.join(' | '));
    const rect = await cdp.evaluate('window.__zgPaneStageRect()');
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: {
        x: Math.floor(rect.x),
        y: Math.floor(rect.y),
        width: Math.ceil(rect.width),
        height: Math.ceil(rect.height),
        scale: 1
      }
    });
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const outPath = path.join(OUT_DIR, file);
    fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
    console.log('saved', path.relative(root, outPath),
      `(${Math.ceil(rect.width)}x${Math.ceil(rect.height)} css)`);
  }
  finally {
    try { await fetch(`http://127.0.0.1:${port}/json/close/${targetId}`); } catch (e) { /* ignore */ }
    try { cdp.ws.close(); } catch (e) { /* ignore */ }
  }
}

async function main() {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const htmlPath = path.join(WORK_DIR, 'window.html');
  fs.writeFileSync(htmlPath, buildWindowHtml());
  const paneHtmlPath = path.join(WORK_DIR, 'pane.html');
  fs.writeFileSync(paneHtmlPath, buildPaneHtml());

  const port = 9400 + (process.pid % 400);
  const userDataDir = path.join(os.tmpdir(), 'zgraph-readme-' + Date.now());
  const proc = spawn(EDGE, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--allow-file-access-from-files',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--force-color-profile=srgb',
    '--window-size=' + WIDTH + ',' + HEIGHT,
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    const version = await waitForDebugger(port);
    console.log('引擎：' + version.Browser);
    const baseUrl = pathToFileURL(htmlPath).href;
    const shots = [
      { layout: 'force', theme: 'light', file: 'graph-force-light.png' },
      { layout: 'radial', theme: 'dark', file: 'graph-radial-dark.png' },
      { layout: 'timeline', theme: 'light', file: 'graph-timeline-light.png' }
    ];
    for (const s of shots) await shoot(port, baseUrl, s);
    await shootPane(port, pathToFileURL(paneHtmlPath).href, 'pane-light.png');
  }
  finally {
    try { proc.kill(); } catch (e) { /* ignore */ }
    if (!process.argv.includes('--keep')) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
  }
}

main().catch(err => {
  console.error('失败：' + (err && err.stack || err));
  process.exit(1);
});
