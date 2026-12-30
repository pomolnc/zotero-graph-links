// 桩 DOM + 模块加载器：让 item-pane 的 SVG 构造能脱离 Zotero 跑。
// item-pane 的方法只用到 createElementNS / setAttribute / appendChild / addEventListener，
// 这里如实实现这四件事即可；不模拟布局，所以不能用它断言"看起来对不对"，
// 只能断言"输出的属性和文本是什么"——这正是回归测试需要的。
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export function createElement(tag, ns) {
  const el = {
    tag,
    ns,
    attrs: {},
    children: [],
    textContent: '',
    listeners: {},
    parentNode: null,
    ownerDocument: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(child) {
      this.children.push(child);
      if (child && typeof child === 'object') child.parentNode = this;
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      if (child && typeof child === 'object') child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  };
  Object.defineProperty(el, 'firstChild', {
    get() { return this.children[0] || null; }
  });
  return el;
}

export function createDocument() {
  const doc = {
    createElement: null,
    createElementNS: null
  };
  const wrap = el => { el.ownerDocument = doc; return el; };
  doc.createElement = tag => wrap(createElement(tag, 'html'));
  doc.createElementNS = (ns, tag) => wrap(createElement(tag, ns));
  return doc;
}

export function loadItemPane(opts = {}) {
  // 真实运行环境里 bootstrap 先加载 graph-layout 再加载 item-pane，测试照抄这个顺序；
  // 传 { force: true } 时连同 d3-force 与力导向适配层一起加载，用来验证交互式缩略图的动态布局路径。
  const layoutFile = fileURLToPath(new URL('../../modules/graph-layout.js', import.meta.url));
  const file = fileURLToPath(new URL('../../modules/item-pane.js', import.meta.url));
  const context = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    performance,
    // 只提供模块顶层会用到的能力；被调用时才会碰的 Zotero API 一律不存在，
    // 这样一旦有纯几何逻辑偷偷去读 Zotero，测试会立刻炸。
    Zotero: { debug() {} }
  };
  vm.createContext(context);
  if (opts.globals) Object.assign(context, opts.globals);
  if (opts.force) {
    for (const rel of ['../../modules/d3-force.bundle.js', '../../modules/force-layout.js']) {
      const modFile = fileURLToPath(new URL(rel, import.meta.url));
      vm.runInContext(fs.readFileSync(modFile, 'utf8'), context, { filename: modFile });
    }
  }
  vm.runInContext(fs.readFileSync(layoutFile, 'utf8'), context, { filename: layoutFile });
  // item-pane 的缩略图谱视图委托给 mini-graph 模块；真实环境里 bootstrap 也是这个顺序
  const miniFile = fileURLToPath(new URL('../../modules/mini-graph.js', import.meta.url));
  vm.runInContext(fs.readFileSync(miniFile, 'utf8'), context, { filename: miniFile });
  // 面板 CSS 常量（ensureStyle 从它取样式字符串）
  const styleFile = fileURLToPath(new URL('../../modules/pane-style.js', import.meta.url));
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context.ZoteroGraphItemPane;
}

/** 把桩节点树压成纯数据，跨 vm realm 的 deepEqual 不可靠，统一走 JSON 比较 */
export function serialize(node) {
  if (!node) return null;
  const out = { tag: node.tag, attrs: node.attrs };
  if (node.textContent) out.text = node.textContent;
  if (node.children && node.children.length) out.children = node.children.map(serialize);
  return out;
}

export const toJSON = tree => JSON.stringify(serialize(tree));

export function walk(node, visit) {
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

export function findAll(node, tag) {
  const hits = [];
  walk(node, n => { if (n.tag === tag) hits.push(n); });
  return hits;
}

/** 行节点 = 带 zgp-node 类、且不是种子的 g */
export function rowGroups(svg) {
  return svg.children.filter(n => n.tag === 'g' && /zgp-(ref|cit)/.test(n.attrs.class || ''));
}

export function seedGroup(svg) {
  return svg.children.find(n => n.tag === 'g' && /zgp-seed/.test(n.attrs.class || '')) || null;
}

/** 取 g 节点里第一个指定标签的子元素 */
export const childOf = (g, tag) => (g ? g.children.find(c => c.tag === tag) || null : null);

/**
 * 跑一次缩略图布局 + 渲染。坐标先按 4 位小数固化再交给渲染，
 * 这样黄金样本的 JSON diff 只反映真实位移，不会出现 1e-13 的噪声。
 * 布局内框（左 17 / 右 width-17 / 上 22 / 下 height-12）是调用方的约定，
 * 与 item-pane.paintMiniGraph 保持一致；顶部 22px 是给「全图」按钮让的位。
 */
export function renderMini(Pane, doc, fixture, onOpen = () => {}) {
  const nodes = fixture.nodes.map(n => ({ ...n, x: 0, y: 0 }));
  Pane.layoutMiniGraph(nodes, fixture.edges, {
    left: 17, right: fixture.width - 17, top: 22, bottom: fixture.height - 12
  });
  const rounded = nodes.map(n => ({
    ...n,
    x: Number(n.x.toFixed(4)),
    y: Number(n.y.toFixed(4))
  }));
  return Pane.buildMiniGraphSvg(doc, { nodes: rounded, edges: fixture.edges },
    fixture.levels, fixture.width, fixture.height, onOpen);
}

/** 直接拿到交互式缩略图的控制器（不经过节流/异步），供点击、拖拽、缩放、详情测试用 */
export function miniView(Pane, doc, fixture, opts = {}) {
  return Pane.buildMiniGraphView(doc,
    { nodes: fixture.nodes.map(n => ({ ...n })), edges: fixture.edges.map(e => ({ ...e })) },
    fixture.levels, fixture.width, fixture.height, opts);
}
