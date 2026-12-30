# 模块接口总览

本项目的 `modules/` 是**平铺的 JS 文件**（没有子目录、没有模块系统），每个文件把一个全局对象挂到插件作用域：

| 全局对象 | 文件 | 层 |
|---|---|---|
| `ZoteroGraph` | `main.js` | 入口层（菜单/栏目/开窗） |
| `ZoteroGraphCore` | `modules/core-registry.js` | 引导层（进程级模块登记表，无状态） |
| `ZoteroGraphUI` | `content/graph.js` | 窗口层（图谱窗口控制器） |
| `ZoteroGraphItemPane` | `modules/item-pane.js` | 面板层（栏目编排/列表/详情；委托 mini-graph 与 pane-style） |
| `ZoteroGraphMiniGraph` | `modules/mini-graph.js` | 视图组件（交互式缩略图谱：SVG 构建 + 拖拽/缩放/选中 + rAF，零 Zotero 单例） |
| `ZoteroGraphPaneStyle` | `modules/pane-style.js` | 常量（条目面板 `.zgp-*` CSS，由 `ensureStyle` 注入） |
| `ZoteroGraphOpenAlex` | `modules/openalex.js` | 服务层（默认数据源） |
| `ZoteroGraphS2` | `modules/semantic-scholar.js` | 服务层（备用数据源） |
| `ZoteroGraphSimilarity` | `modules/similarity.js` | 服务层（纯函数） |
| `ZoteroGraphLayout` | `modules/graph-layout.js` | 视图层（纯函数：几何/截断/样式，条目面板用） |
| `ZoteroGraphStyle` | `modules/graph-style.js` | 视图层（纯函数：节点统一半径与关联度→透明度映射，图谱窗口与离线查看器共用） |
| `ZoteroGraphForce` | `modules/force-layout.js` | 视图层（力导向适配层：坐标/调度/拖拽 alpha，图谱窗口用；受力由 vendored d3-force 提供） |
| `ZoteroGraphD3Force` | `modules/d3-force.bundle.js` | 第三方引擎（d3-force@3.0.1 经典 IIFE，`npm run vendor:d3` 生成，勿手改） |
| `ZoteroGraphIdentity` | `modules/identity.js` | 服务层（本地库） |
| `ZoteroGraphRelations` | `modules/relations.js` | 持久层 |
| `ZoteroGraphCache` | `modules/cache.js` | 持久层 |
| `ZoteroGraphSyncFormat` | `modules/sync-format.js` | 同步层（纯函数：`zgl-sync/1` 笔记格式/编解码/胜负判定） |
| `ZoteroGraphSyncMerge` | `modules/sync-merge.js` | 同步层（纯函数：远端载荷合入本地） |
| `ZoteroGraphSyncStore` | `modules/sync-store.js` | 同步层（专用分类/同步笔记/状态文件/扫描） |
| `ZoteroGraphSync` | `modules/sync.js` | 同步层（生命周期/防抖上传/Notifier 拉取/`syncNow` 编排/失败重试退避/状态） |
| `ZoteroGraphAutoFetch` | `modules/auto-fetch.js` | 服务层（可选：Notifier 监听新建条目，按偏好自动抓取引用/被引数据） |
| `ZoteroGraphLabels` | `modules/graph-labels.js` | 视图层（纯函数：标题截断/节点标签/缩放档位标签预算/`pickLabeledNodes`，图谱窗口用） |
| `ZoteroGraphDetail` | `modules/graph-detail.js` | 视图层（图谱窗口右侧详情栏 DOM 构建：空态/徽标/关键数字/折叠「更多信息」，文案与折叠态由调用方注入） |
| `ZoteroGraphToast` | `modules/graph-toast.js` | 视图层（图谱窗口右下角临时通知：`show/dismiss/clear`，定时器挂调用方 `state.toastTimers`） |
| `ZoteroGraphExport` | `modules/graph-export.js` | 服务层（导出：CSV/样式表/SVG 序列化/落盘与下载回退） |
| `ZoteroGraphTimelinePaint` | `modules/graph-timeline-paint.js` | 视图层（时间轴年表散点图 SVG 构建：背景层 + 标注层，返回 `id → 标注组`） |

因此模块文档集中放在本目录，**不在 `modules/` 下建 `README.md` 子目录树**——那会和 `loadSubScript` 的平铺加载方式冲突，也让 `scripts/build.py` 的打包路径变复杂。

## 依赖关系

```
bootstrap ──> core-registry.publish ──> Zotero.__zoteroGraph
graph-boot ─> core-registry.bind   ──> 图谱窗口 window（同一批引用）
main.js ──> item-pane ──> cache, identity, openalex, relations, graph-layout, mini-graph, pane-style
graph-ui ─> style, cache, identity, openalex, s2, similarity, force-layout, relations,
            labels, detail, toast, export, timeline-paint
labels   ─> 无业务依赖（纯函数）
detail   ─> 无业务依赖（DOM 由调用方传入）
toast    ─> 无业务依赖（DOM 由调用方传入，定时器挂 state.toastTimers）
export   ─> 无业务依赖（纯拼装 + 可注入的 DOM/Zotero 单例）
timeline-paint ─> 无业务依赖（几何来自 layout.timeline，DOM 由调用方传入）
force-layout ─> d3-force.bundle（全局 ZoteroGraphD3Force，经典脚本）
openalex ─> cache
s2       ─> cache, identity
sync-merge ─> sync-format
sync-store ─> sync-format（Zotero 对象模型 + <ProfD> 文件 IO）
sync       ─> sync-format, sync-merge, sync-store, relations
auto-fetch ─> item-pane（运行时调 fetchRelations/notifyRelationsChanged）、Zotero.Notifier、Zotero.Prefs
relations  ─> 无业务依赖（写盘成功后可选回调 sync.onLocalChange，未加载时静默）
overview, identity ─> 可选查询 sync.getSyncCollectionID（无同步模块时不误伤）
similarity, relations, d3-force.bundle ─> 无业务依赖
```

`graph-layout.js` 与 `force-layout.js` 名字像但职责不相交：前者算**条目面板小图**的几何与截断（板块内 120 次 FR 松弛），后者算**图谱窗口**的力导向主循环（0.5.0 起为 d3-force 适配层：初始坐标/钉死/边界/按规模标定/调度/拖拽 alpha，含四叉树近似由 d3 内部完成）。放着不动是因为拆开的动机不同——一个是"中文截断要用断言保护"，另一个是"布局与绘制必须能分开量性能"。
`d3-force.bundle.js` 是随 xpi 分发的第三方产物（ISC，许可证文本 `modules/d3-force.LICENSE.txt`），加载顺序在 `bootstrap.js` 里排在 `force-layout.js` 之前；`node --test` 的 vm 上下文同样先加载它并补 `Float64Array`/定时器/`performance` 桩。

无环。零 Zotero 依赖的模块（`similarity.js`、`force-layout.js`、`identity.js`、`graph-layout.js`、`graph-style.js`、`graph-labels.js`、`core-registry.js`、`sync-format.js`、`sync-merge.js`、`d3-force.bundle.js`）能在 `node --test` 下裸跑；`graph-detail.js` / `graph-toast.js` / `graph-export.js` / `graph-timeline-paint.js` 加载时不碰 `Zotero`，文档对象由调用方传入（单测用极简桩 doc）；
`item-pane.js` 依赖 DOM，用 `tests/helpers/pane-harness.mjs` 的桩 DOM 也能测，不需要开 Zotero。图谱窗口侧的单测统一经 `tests/helpers/graph-modules.mjs`（`GRAPH_UI_MODULE_FILES` / `loadGraphUiModules`）先加载这 5 个模块再加载 `content/graph.js`。

## 加载规则（2026-12 起）

**共享模块只由 `bootstrap.js` 加载一次**，登记到 `Zotero.__zoteroGraph`；图谱窗口用 `modules/core-registry.js` 的 `bind()` 复用同一批引用，**不再 `loadSubScript` 任何 `modules/*.js`**。详见 [ADR-0007](../adr/0007-single-instance-module-registry.md)。

唯一按窗口加载的是 `content/graph.js`：它裸用 `document`/`window`，是绑定到具体文档的视图控制器，不在插件作用域存在第二份。

## 两个数据源必须保持同形

`openalex.js` 与 `semantic-scholar.js` 对外暴露同名方法，返回同构数据，`graph.js` 才能按 `provider` 直接分派并自动回退：

| 方法 | 返回 |
|---|---|
| `resolveSeed(query)` | 单个 paper（`paperId`/`title`/`year`/`authors`/`externalIds.DOI`/`citationCount`/`url`/`relation='seed'`） |
| `loadNeighborhood(seedId)` | `{ seedId, seedPaper, seedRefs:Set, seedRefsById?, candidates: paper[] }`，每个 candidate 带 `_refs:Set`、`_citedBy:Set`、`relation`、可选 `_seedIds` |

改其中一边的字段，必须同步另一边，否则切换数据源时会静默丢节点（历史 bug 见 [`../troubleshooting.md#e`](../troubleshooting.md#e)）。

## 新增模块的三步

1. 新建 `modules/<name>.js`，首行 `var ZoteroGraph<Name> = { ... };`，不用 `import/export`。
2. 登记**一处**：`bootstrap.js` 的 `modules` 数组（顺序即依赖顺序，被依赖的在前，例如 `graph-layout.js` 必须排在 `item-pane.js` 之前），并在同文件的 `ZoteroGraphCore.publish` map 里加一项，同时把逻辑名加进 `modules/core-registry.js` 的 `NAMES`。
   **不要**再往 `content/graph.xhtml` 加模块——窗口复用登记好的引用，多加载一次就会造出第二份副本。
3. 若含纯函数，按模块建 `tests/<module>.test.mjs` 补用例（`tests/core.test.mjs` 只留跨模块的核心算法）。测试用**最小 vm 上下文**加载，不 mock 整个 Zotero：

```js
function loadModule(relativePath) {
  const file = fileURLToPath(new URL(relativePath, import.meta.url));
  const context = { console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}
const { ZoteroGraphSimilarity } = loadModule('../modules/similarity.js');
```

要求：模块在**加载时**不能触碰 `Zotero`/`Services`（只能在函数体内用），否则 `node --test` 会直接抛 `Zotero is not defined`。`relations.js`、`openalex.js` 目前满足这一点，`item-pane.js`、`graph.js` 因依赖 DOM 不做单测。

## 各模块文档

`bootstrap-main.md` · `core-registry.md` · `auto-fetch.md` · `openalex.md` · `semantic-scholar.md` · `similarity.md` · `identity.md` · `relations.md` · `cache.md` · `item-pane.md` · `mini-graph.md` · `pane-style.md` · `graph-ui.md` · `graph-labels.md` · `graph-detail.md` · `graph-toast.md` · `graph-export.md` · `graph-timeline-paint.md` · `graph-layout.md` · `graph-style.md` · `force-layout.md` · `sync-format.md` · `sync-merge.md` · `sync-store.md` · `sync.md`
