# `content/graph.js` — `ZoteroGraphUI`

独立图谱窗口的控制器。由 `graph.xhtml` 的内联 boot 脚本在模块加载完成后调用 `init(args)` 启动。

## 生命周期与状态

| 方法 | 说明 |
|---|---|
| `init(args)` | 校验必需 DOM（含 `forcesToggle`、`minSimName`、`syncBadge`，缺失报「图谱窗口界面不完整，请重新安装插件后再试」）→ `applyTheme()` → `bindToolbarControls()` 绑工具栏/缩放条 → 绑其余事件 → 填文案 → 初始化按钮/筛选态 → `initSyncBadge()` 订阅同步状态 → 按 `scope` 走 `scheduleAutoBuild(buildOverview)` / `scheduleAutoBuild(build)` 或 `drawPlaceholder()` |
| `initSyncBadge()` | 工具栏 `#syncBadge` 只读徽标的初始化：取 `ZoteroGraphSync`（缺失或没有 `getStatus` 时 `hidden = true` 直接返回）→ `renderSyncBadge(getStatus())` 渲染首帧 → `sync.subscribe(status => this.renderSyncBadge(status))` 订阅变化，返回值存 `this._syncUnsub`，并在窗口 `unload`（`{ once: true }`）时退订、清空引用。不调用任何同步动作，开关与进度都在 Zotero 设置页 |
| `renderSyncBadge(status)` | 按状态快照写 `#syncBadge`：`!status || !status.enabled` → `hidden = true`；否则按顺序取文案——`state === 'uploading'` 且 `progress.total > 0` → `zg-sync-badge-uploading { done, total }`；`state === 'pulling'` → `zg-sync-badge-pulling`；`state === 'error'` → `zg-sync-badge-error`；`pendingUpload + pendingDelete > 0` → `zg-sync-badge-pending { pending }`；否则 `zg-sync-badge-idle { synced: syncedEntries, local: localEntries }`（缺文案时回落键名 `zg-sync-badge`）。`title` 用 `zg-sync-badge-title { collection: collectionName }` 说明专用分类与设置入口，`status.error` 非空时换行追加错误原文。最后 `hidden = false`。只碰徽标文案与 `title`，不碰画布/布局 |
| `bindToolbarControls()` / `scheduleAutoBuild(run)` | 工具栏与缩放条按钮绑定；首帧后 350ms 延迟触发 `run.call(this)`，错误写画布横幅 |
| `build()` | 主流程编排：`Cache.init` → `pickProvider()` → `resolveMultiSeeds()` / `resolveSingleSeed()` → 本地兜底 `rawFromLocalRelations` → `Identity.buildIndex` → `Similarity.buildGraph` → `applySeedMetadata()` → `matchLocalNodes()` → `persistRelations` → `render` |
| `pickProvider()` | 数据源选择：OpenAlex 默认优先；Semantic Scholar 仅在显式配置且带 API Key 时可用 |
| `resolveMultiSeeds(itemIDs, source)` / `resolveSingleSeed(query, source, ctx)` | 多种子逐条解析（单条失败不影响整体）；单种子解析失败按标题重试、再跨源降级，仍失败记入 `state.networkError` 留给本地兜底 |
| `applySeedMetadata(graph, seeds)` / `matchLocalNodes(graph, seeds, index, { usedLocal, seedIds })` | 用数据源真实种子元数据替换占位节点；种子节点直连选中条目，其余按 `Identity.match` 匹配 |
| `prefillSeed(itemID)` | 用条目元数据预填输入框（视图菜单入口，`autoBuild=false`） |
| `setStatus(msg)` | 只写底部状态栏（不再同步画布横幅，同一句话不显示两遍） |
| `setBannerError(msg)` / `reportError(message, technical)` | 写画布中央横幅（红底，仅错误/告警）；界面只显示用户能照做的中文（空则回落「界面出了点小故障，关掉这个窗口重新打开即可」），`message` 与 `technical`（模块名/DOM id/异常原文）一起写 `Zotero.debug` |
| `friendlyErrorText(error, fallback)` | 净化异常文案：空、`undefined/null`、`Cannot see`、`is not a`、`modules/`、`bootstrap.js`、`@`、`#id`、`TypeError/ReferenceError` 等原文一律换 `fallback`，其余返回 `error.message` |
## 总览（全库 / 全分类）

| 方法 | 说明 |
|---|---|
| `buildOverview()` | 强制 `Relations.reload()` → `Identity.buildIndex(libraryIDs)` → `collectOverviewItems` → `ZoteroGraphOverview.build({ ..., options: { hideUnfetched: !state.showUnfetched } })` → 写 `state.overview` / `rawGraph` → `updateCoverage` → `render(rawGraph)` |
| `bindOverviewControls()` | 绑定范围下拉、`#overviewReload`（重算覆盖）、`#overviewDetailsToggle`、`#overviewWarnMore`（展开统计详情）、`#overviewShowUnfetched`（切换 `state.showUnfetched` 后重建，默认隐藏无记录） |
| `bindEdgeToggle()` | 绑定工具栏「显示连线」`#showEdgesToggle` 的 `change` → `setEdgesVisible(checked)`（只重画边层，不触发 `render`） |
| `edgeVisibilityFor(edgeCount, threshold, manual)` | 纯规则：`edgeCount <= threshold` 默认显示、`>` 阈值默认隐藏；`manual` 非 null 时优先；返回 `{ visible, auto, edgeCount, threshold }`；阈值非法回落 240、负数夹 0 |
| `applyEdgeVisibility(layout, chartMode)` | `render` 中调用：读 `prefNum('edgeCountThreshold', ZoteroGraphDefaultEdgeThreshold)` 与 `layout.edges.length`，把 `edgesVisible/edgeCount/edgeThreshold` 写进 `state`（`chartMode` 时间轴恒 `edgesVisible=false`），并 `updateEdgeToggleUi()` |
| `updateEdgeToggleUi()` | 同步 `#showEdgesToggle` 的 `checked`（时间轴/无边不勾）、`disabled`（无图/时间轴/0 边）与 `title`（`zg-show-edges-title` 报边数与阈值；时间轴用 `zg-show-edges-timeline`） |
| `setEdgesVisible(visible)` | 手动显隐全部连线：写 `state.edgesManual/edgesVisible` → 总览走 `updateFocusEdges()`（隐藏态焦点邻边）、种子走 `paintEdges()`；`edgeLod` 开启时同步 `paintPreviewEdges()`；更新勾选框并在状态栏回显条数；**不调用 `render()`、不重排、不动视图/选中、不打断力循环** |
| `updateCoverage(result)` | 写覆盖标题行 `#overviewCoverage`；截断 / 身份冲突 / 无骨架写进常驻警示行 `#overviewWarn`（`#overviewWarnText` 用短句 ` · ` 连接，行尾 `#overviewWarnMore` 展开统计详情；无警示时整行 `hidden`），完整句子留在统计详情 `#overviewDetailLines`，不再弹 toast |
| `showToast(text, { key, kind, timeoutMs })` | 往窗口右下角 `#toastHost` 弹临时通知（薄委托 `ZoteroGraphToast.show(document, state, text, options, closeLabel)`，详见 [graph-toast.md](graph-toast.md)）。带 `key` 时按 `[data-toast-key="key"]` 原地更新并重新计时；默认 `ZoteroGraphToast.DEFAULT_TIMEOUT_MS = 6000` 自动消失；不占工具栏；目前只用于 `force-budget` |
| `dismissToast(key, toast)` / `clearToasts(prefix)` | 转发 `ZoteroGraphToast.dismiss/clear`：关掉一条（可传 toast 元素）并清定时器；`clearToasts` 按 `data-toast-key` 前缀清（传前缀只清该类，不传清全部） |
| `overviewEmptyKind(graph)` | 纯判断：有节点→`null`；`graph === state.rawGraph` 且 `coverage.fetched === 0 && coverage.hiddenUnfetched > 0`→`'unfetched'`；其余空图（筛选筛空等）→`'filtered'` |
| `drawOverviewEmpty(graph)` | 空画布提示：在 svg 根追加 `<g class="zg-overview-empty">`（不随 viewport 缩放平移）；`unfetched` 写「范围 N 篇都没有引用记录 + 下一步提示」，`filtered` 写筛选为空。`render` 在 `isOverview` 时调用 |
| `drawPlaceholder()` | 空态提示 |
| `toggleOverviewDetails(open)` | 总览「统计详情」折叠区开合，同步按钮文案与 `aria-expanded` |
| `bindDisclosure(toggleId, panelId, labelKey)` | 通用折叠开关（操作说明 `#helpPanel`、图例 `#legendPanel`）：切 `hidden`、同步 `aria-expanded` 与两套 FTL 文案 |

## 数据组装

| 方法 | 说明 |
|---|---|
| `mergeRaw(seeds)` | 多源合并：去重、标 `relation`、补 `_seedIds`、合并 `_refs`/`_citedBy` |
| `rawFromLocalRelations(seeds)` | **本地兜底**：网络拿不到邻域/候选为空时，用 `relations.json` 已存记录构图，且**不回写**存储 |
| `persistRelations(seeds, index, provider)` | 生成成功后把记录写回 `relations.json` |

## 渲染与布局

| 方法 | 说明 |
|---|---|
| `render(graph)` | 编排：清画布 → `seedSimilarityMap` → `makeLayout` → `applyEdgeVisibility(layout, chartMode)`（按 `edgeCountThreshold` 与当前图边数定默认显隐，手动选择优先；时间轴恒隐藏边）→ `buildEdgeLayers`（时间轴则 `state.painter = state.arrows = null`）→ `buildNodeElements` → 箭头层/图例/`paintTimelineChart` → `finishRender`。`chartMode = layout.mode === 'timeline'` 时不建边层/箭头层、节点建为 `.zg-node.zg-tl-mark`（`key` / `year-unknown` / 级别类，圆点 `r = node.markRadius`、`stroke-dasharray="2 2"`，不建 `<text>`）；`<title>` 由 `nodeTooltip` 统一拼 |
| `finishRender(graph, layout, { isOverview })` | 渲染收尾：清上一轮 rAF/标签/力预算提示 → 确定性布局 `paintLayout(true)+fitView`，否则 `startForceLoop+resetView` → 总览空态 → 恢复选中或空态引导 |
| `buildEdgeLayers(layout, isOverview)` | 过滤各类边、挂 `createEdgeLayers()` 建的 `<path>` 层与 `buildPreviewEdges()` 抽样预览边，登记 `state.painter` |
| `createEdgeLayers(isOverview)` / `buildPreviewEdges(viewport, allEdges, isOverview)` | 按类别建边 `<path>`（相似/种子/高亮，总览加 `cite`/`cocitation`）；大种子图另建 `.zg-edge-preview` 与抽样表（不烘焙 `d`） |
| `buildNodeElements(layout, chartMode, isOverview, { seedIDSet, simToSeed })` | 建节点 `<g>`（圆点、标签、`<title>`、点击/双击/总览悬停事件）并挂到 `viewport`；圆点经 `makeNodeCircle`，`node.r` 仍写统一半径 |
| `startForceLoop(layout)` | 力导向 rAF 循环：`ZoteroGraphForce.tick(layout, iterationsPerFrame(layout), prefNum('layoutFrameBudgetMs', 8))` → `paintLayout(step.moved > 0 \|\| layout.dragging)`；`!converged && !cutByBudget` 才续排；收敛且 `pendingFit` 时 `fitView`；总览受 `overviewForceBudgetMs` 墙钟截停——每帧按 `state.layoutBudgetStart` 现算 `cutByBudget`（不得把截停结果留在闭包里），截停时 `showToast(..., { key: 'force-budget' })` 弹未收敛 toast（轮数只报 `layout.iterations - state.layoutBudgetIterStart` 本轮值）；`render` 重排前 `dismissToast('force-budget')` |
| `makeLayout(graph, radii)` | 薄包装：确定性模式交给 `ZoteroGraphLayoutModes.create`；力导向交给 `ZoteroGraphForce.create({ nodes, edges, params: state.force, radii, algorithm: 'auto', positions })`（`state.layoutResume` 用于切回力导向续算，坐标先经 `ZoteroGraphForce.centerPositions` 平移到力场中心；总览分支传 `config: OVERVIEW_DEFAULTS` 并把模型框设成正方形 `width = height = worldSize(N).width`；≥`LARGE_MIN_NODES` 的种子图传 `config: LARGE_DEFAULTS`）；`create` 抛错时 `render` 捕获并把技术细节写 `Zotero.debug`，界面横幅写「布局没能加载，请关掉窗口重新打开；仍不行请重装插件」、清空画布 |
| `iterationsPerFrame(layout)` | 每帧迭代数：≤90 → 2、≤220 → 3、≤380 → 4、否则 5 |
| `paintLayout(moved)` | 只检查 `layout` 是否存在（**不看 `painter`**，时间轴无 edge 层但节点 `transform` 仍要写）；节点位移 ≥0.05px 才写 `transform`；`paintEdges()` 自身在 `painter` 为空时直接返回；`state.edgeLod` 开启且 `moved !== false` 时再调 `paintPreviewEdges()` 刷新预览边 |
| `paintTimelineChart(layout)` | 薄委托 `ZoteroGraphTimelinePaint.paint(document, viewport, layout.timeline, { text, textf })`（详见 [graph-timeline-paint.md](graph-timeline-paint.md)）：建 `g.zg-tl-chart`（每年网格线、刻度线、年份文字、轴线、纵轴说明、未知年份面板，插在点层之下）与 `g.zg-tl-callouts`（引线层 + 标签层，追加在末尾），并把返回的 `id → g.zg-tl-callout` 写入 `state.timelineCallouts` |
| `paintEdges()` / `edgePath(edges)` | 生成 `M x1 y1 L x2 y2 …`，按 `state.edgesVisible` 写边层：种子图显示时写 `sim/seed` 全量边、隐藏时清空基础层（保留选中 `highlight` 路径）；总览显示时写 `sim/cite/co` 全量边、隐藏时只写 `painter.focus` 的焦点邻边；`edgePath` 对空/缺省边集返回 `''` |
| `setEdgeLod(on)` / `paintPreviewEdges()` | 切换 `#graph.zg-edge-lod` 并记 `state.edgeLod`；**开启时按节点当前坐标重算**抽样预览边 `d`（`painter.previewEdges` 只在 `render` 存抽样表，不烘焙初值坐标）；布局推进且 LOD 开启时也刷新预览边；`state.edgesVisible === false` 时预览层写 `''`，隐藏态手势不会冒出预览边 |
| `nodeRadius(node)` | 恒返回统一半径 `ZoteroGraphNodeRadius`（取自 `ZoteroGraphStyle.NODE_RADIUS = 10`；碰撞/命中/CSV/详情都按它） |
| `nodeOpacity(node)` | 仅文献图谱：按与种子关联度经 `ZoteroGraphStyle.opacityFromSim(sim)` 映射（`sim≤0.35→0.25`，`≥0.85→1`，中间线性）；种子恒 1；总览恒 1 |
| `seedSimilarityMap(graph)` | 纯方法：从边算 `{ seedID, seedIDSet, simToSeed }`（多种子取任一最大 `sim`；非种子边不进表） |
| `nodeTooltip(node, sim, { isOverview, chartMode })` | 纯方法：节点 `<title>` 文案（总览报连线数/抓取状态，文献图谱报关联度，时间轴追加年份与关键节点） |
| `makeNodeCircle(radius, style, opacity, level, dashArray)` | 建节点圆点：`<circle r fill stroke>`，`opacity < 1` 才写 `opacity` 属性，`ambiguous` 加 `stroke-dasharray` |
| `nodeStyle(level)` / `nodeLabel(node)` / `themeVar(name, fallback)` | 颜色/标签/主题取值；`nodeLabel`（连同 `shortLabel` / `labelBudget` / `pickLabeledNodes`）为 `ZoteroGraphLabels` 的薄委托（详见 [graph-labels.md](graph-labels.md)） |
| `applyLegend(layout)` | 按布局显隐图例：孤立项仅「存在 `isolated` 节点且（总览或放射状）」时显示；种子项在总览或时间轴下隐藏；`.zg-legend-timeline` 仅时间轴显示（`render` 每次都会调用） |
| `refreshEdgeStyles()` | 按缩放系数重算三层 path 的线宽与透明度（不再逐条边写属性） |

## 交互

| 方法 | 说明 |
|---|---|
| `bindGraphEvents()` | 只注册 `mousedown` / `mousemove` / `mouseup` / `wheel` / `keydown` 五个监听，逻辑分派到 `beginCanvasDrag(evt)`（左键起手；时间轴不命中节点 → 整图平移）、`onCanvasPointerMove(evt)`（拖过 3px 才切边 LOD）、`onCanvasPointerUp()`（拖过的节点 `releaseNodePin` + `finishNodeDrag` + `reheat(0.25)`，未拖动按单击选中；`suppressClick` 压掉后续 click）、`onCanvasWheel(evt)`（缩放 + 160ms 手势节流）、`onGraphKeyDown(evt)`（缩放/适应/重排/`N`/`P` 循环选中/方向键平移；时间轴下跳过 `Shift`+方向键；`Tab` 不拦截，焦点在 `input/select/textarea/button/a/summary` 或可编辑元素上时全部让给控件） |
| `cycleSelectedNode(dir)` | 按 `layout.nodes` 顺序选中下一个（`dir=1`）/ 上一个（`dir=-1`）节点，并把视图居中到它；无节点返回 `false` |
| `selectNode(id)` | 选中 + 更新详情；拆成 `markSelectionPath(graph, id)`（总览高亮焦点邻边 / 种子高亮到种子的最短路径 / 清空旧高亮，返回命中的边集或路径）→ `syncSelectionPathToLayout()`（把高亮边同步到布局边、让 `painter` 画高亮、`refreshEdgeStyles()`）；时间轴下（无 path）改为同步 `state.timelineCallouts` 中同 id 的 `g.zg-tl-callout` 加/去 `.selected` |
| `showDetail(node, graph)` / `showEmptyDetail(msg)` / `similarityToSeed(node, graph)` | 详情栏 / 空态；`showDetail` 算 `similarityToSeed` 后委托 `ZoteroGraphDetail.populate(document, #detail, node, { overview, degree, sim, moreOpen: state.detailMoreOpen, text, textf, onMoreToggle })`（徽标/关键数字/折叠的「更多信息」DOM 全在 [graph-detail.md](graph-detail.md) 的模块里，`buildDetailBadges/buildDetailStats/buildDetailMore` 已移出 `graph.js`）；`showEmptyDetail` 委托 `ZoteroGraphDetail.empty` |
| `updateActionButtons(node)` | 按选中节点与是否有图设置打开/导入/导出的禁用态与文案 |
| `webUrlOf(node)` | 节点可打开的网页地址：优先 `node.url`，缺省按 `paperId` 拼 Semantic Scholar 论文页 |
| `nodeAtSvgPoint(p)` / `moveNode(node, x, y)` | 命中测试（`(p.x - view.x)/view.k` 换算模型坐标，半径取 `node.r || nodeRadius(node)` + 4/k）与拖拽中的节点位移（写 `fx/fy` + `pinned` 临时固定）；`moveNode` 先把 `layout.config` 并到 `ZoteroGraphForce.DEFAULTS` 上再读 `marginX/marginY`（放射状布局的 config 只有 `alphaMin/quietRounds`，直接读会得到 `undefined` 把坐标算成 `NaN`）；`moveNode` 末尾调 `wakeNodeDrag()`；**时间轴下 `moveNode` 直接返回**（位置是年份编码，不允许手拖） |
| `releaseNodePin(node)` | 松手或 `Shift`+方向键移动后解除临时固定（清 `pinned/fx/fy`、`vx=vy=0`），节点回到力布局；`mouseup` 随后 `finishNodeDrag()` + `reheat(0.25)` |
| `beginNodeDrag(node)` / `endNodeDrag(node)` | 按住节点：记录 DOM 原位置 `__zgDragHome` 并 `appendChild` 提到最上层，加 `.zg-node-dragging` 与 `#graph.zg-dragging-node`；松手恢复原 DOM 顺序与类。松手时对拖过的节点调用 `releaseNodePin`，不再永久固定 |
| `wakeNodeDrag()` / `finishNodeDrag()` | `wakeNodeDrag` 调 `ZoteroGraphForce.wakeDrag(layout)` 并确保 rAF 在跑（低档 alpha 0.06 脉冲）；`finishNodeDrag` 置 `layout.dragging=false`、`alphaTarget=0`；`reheat` 每次调用都重置 `state.layoutBudgetStart` 与 `state.layoutBudgetIterStart`（即使循环正在跑，连续拖滑块也得到最新冷却窗口）；`finishNodeDrag` 松手即重置，拖动/调参续算不受上一轮预算起点影响；拖动过的节点由 `releaseNodePin` 解除固定后再 `reheat(0.25)` 回到布局 |
| `openSelected()` / `importSelected()` | 打开条目/DOI；确认后导入 Zotero |
| `applyView()` / `setView(x,y,k)` / `zoomAt` / `zoomCenter` / `resetView` / `pan` / `fitView` | 视图变换，统一改 `viewport` 层的 `translate + scale`；`resetView` 把整个模型空间装进画布；缩放条（`+ − 适应 ⟲`）是唯一的视图操作入口，`resetView` 方法保留给 `0` 键与内部调用 |
| `cancelAutoFit()` | 用户接管视图时清 `state.pendingFit`；平移/缩放/`0`/`F` 入口统一先调 |

## 力参数

| 方法 | 说明 |
|---|---|
| `readForces()` | 读三个滑块（排斥力/吸引力/目标长度）到 `state.force` |
| `bindForceControls()` | `input` 事件 → 更新 + `unpinAll()` + `reheat(0.9)` |
| `applyLayoutModeUi()` | 切布局时更新 `#forceHint` 文案并调 `applyForcePanelUi()`；不再改网格模板 |
| `bindForceToggle()` / `applyForcePanelUi()` | 「布局参数」按钮（`#forcesToggle`）切换 `state.forcesOpen`；`applyForcePanelUi()` 按 `!deterministic && forcesOpen` 写 `#forcePanel.hidden`，确定性布局下按钮也隐藏，同步 `aria-expanded` 与 `zg-force-toggle` / `zg-force-toggle-collapse` 文案 |
| `unpinAll()` | 调力参数/重置时清 `pinned`/`fx`/`fy`（正在拖拽的节点除外）；正常拖拽松手已由 `releaseNodePin` 解除 |

## 筛选与导出

| 方法 | 说明 |
|---|---|
| `bindFilterControls()` / `scheduleApplyFilters(delay)` | 筛选即时生效：下拉 change 立即筛；文本/年份/滑块输入防抖后筛 |
| `filterThresholdMeta(overview)` | 阈值滑块标签：总览用 `zg-filter-edge-strength`（连线强度）及提示，种子视图用 `zg-filter-similarity`（关联度）及提示；`applyScopeUi()` 写 `#minSimName` 与 `#minSimLabel.title` |
| `filteredGraph()` / `filterGraph(source, opts)` / `applyFilters()` / `clearFilters()` | `filteredGraph()` 读控件值后调纯方法 `filterGraph(source, {status,text,minSim,from,to,overview,coverage})`（不碰 DOM，可单测；种子节点无条件保留、年份未知不参与年份筛选、`minSim` **只过滤边**）；筛选结果只写状态栏 |
| `hasActiveFilters()` / `updateFilterControls()` | 判断是否有生效条件，控制「清除」按钮禁用态 |
| `exportCSV()` | 节点表（含 `radius`、`similarity`）+ 边表；委托 `ZoteroGraphExport.csv(graph, { overview, similarity, radius })`（详见 [graph-export.md](graph-export.md)），`radius` 取 `(laid && laid.r) \|\| nodeRadius(node)` |
| `exportSVG()` | 导出当前画布，颜色取自 `readThemeVars()`（经 `themeVar` 读 `--zg-fg / --zg-bg / --zg-focus / --zg-edge-cite / --zg-edge-co / --zg-fg-muted / --zg-surface / --zg-border`），导出件与屏幕一致 |
| `exportSvgString()` | 克隆 DOM + 内联 `exportStyleSheet()` + 补背景，返回完整 SVG 文本（委托 `ZoteroGraphExport.svgString`）；bench 也走这条 |
| `exportStyleSheet()` | 转发 `ZoteroGraphExport.styleSheet(readThemeVars(), { timeline, k })`：节点/边/选中/孤立/总览边类；**仅当 `state.layout.mode === 'timeline'`** 时追加 `.zg-tl-*` |
| `saveExport(name, text)` | 转发 `ZoteroGraphExport.save(Zotero, name, text, { onSaved, onError })`：落盘到 `<Zotero 数据目录>/export/`，重名加 `-2/-3`，成功后状态栏回显完整路径，失败写「导出失败：…」 |

导出**不弹保存对话框**：`<a download>` 在 Zotero 的 chrome 窗口里被吞（点击不报错也不产生文件），`nsIFilePicker` 在部分桌面会话里 `show()` 永远不 resolve（Zotero 自带的「导出文献库」同样弹不出）。直接写盘是唯一两条环境都成立的路。详见 [troubleshooting](../troubleshooting.md)。

## 主题

`applyTheme()` 读 `browser.theme.toolbar-theme`（**0=深色 1=浅色 2=跟随系统**），写 `<html data-theme="dark|light">`；同时挂 `Services.prefs` observer 与 `matchMedia` 监听，窗口 `unload` 时注销。详见 [ADR-0004](../adr/0004-self-contained-theme-tokens.md)。

独立 `openDialog` **不继承**主窗 `prefers-color-scheme` 的强制值，所以不能只靠媒体查询，必须读偏好。

## 坑

- 任何在 `bindGraphEvents()` 之前抛出的异常，表现为"按钮点了没反应"——`init` 必须逐步 `try/catch` 并 `reportError`。
- 节点/边元素引用要同步回原始 `graph.nodes/edges`（不是布局副本），否则选中高亮、路径查找会拿不到元素。
