# `modules/item-pane.js` — `ZoteroGraphItemPane`

条目窗口两个栏目的渲染层。跑在**主窗口进程**，因此模块必须在 `bootstrap.js` 预加载，不能只靠图谱弹窗里的 `loadSubScript`。

## 接口

| 方法 | 说明 |
|---|---|
| `ensureStyle(doc)` | 注入 `.zgp-*` CSS：样式字符串在 [`pane-style.md`](pane-style.md) 的 `ZoteroGraphPaneStyle.css`，这里只负责 `id` 守卫（已有同 id 的 style 就跳过）与创建 `<style>`；样式模块未加载时不注入空 style（不占 id、可重试） |
| `mountReferences(container, item, opts)` | 建"引用与被引"骨架：工具条 `.zgp-toolbar`（排序条 `.zgp-sortbar`：时间 / 关联度 / 被引数，默认 `DEFAULT_SORT='time'`，无记录时 `hidden`；刷新按钮 `.zgp-refresh` 同行靠右）→ 提示行 `.zgp-stat`（默认 `hidden`，只在进度/失败时有文案；不再重复引用/被引计数）→ 列表 body；`opts.setSectionSummary` 用于折叠摘要。排序条常驻不随列表重画，切换时只重画 body |
| `fillReferences(ctx)` | 异步读 `Relations.get(item)` → 从本地缓存 `oa:raw:v2:<seedId>` 算关联度表 `ctx.simMap`（`buildRelationScores`，不联网）→ `paintReferences` |
| `paintReferences(ctx, entry)` | 记录 `ctx.entry`、同步排序条选中态（`syncSortBar`）、渲染两个分组（按 `ctx.sortKey` / `ctx.simMap` 排序）、空态；**底栏只在截断时出现**（由 `buildTruncationFoot` 生成）；数据源/更新时间/已保存到本地与云端同步状态不再显示；写盘失败（`entry.persisted === false`）改为经 `setStatus` 在提示行报「写入本地存储失败，重启后会丢失」 |
| `buildTruncationFoot(doc, entry, counts)` | 截断提示底栏：`entry.truncated.total > 0` 才返回 `.zgp-foot` 节点（否则 `null`）。写「已截断 N 条：数据源返回 引用 a · 被引 b，上限 …」并附「调大「每侧保存记录上限」 ↗」按钮（`openPreferencesPane('zotero-graph-prefs')`，点击阻止冒泡）；有 `truncated.limits` 时分别显示引用/被引上限，否则按 `truncated.limit` 显示每侧上限；`totals` 缺省回落 `counts` |
| `levelBadge(level)` | 库内状态徽标唯一映射：`matched` → `{label:'库内', cls:'zgp-badge-ok', needsCreate:false}`；`ambiguous` → `{label:'疑似库内', cls:'zgp-badge-warn', needsCreate:false}`；其余（含缺失）→ `{label:'未收录', cls:'zgp-badge-miss', needsCreate:true}`。列表行与节点详情共用 |
| `relationBadge(relation)` | 节点关系徽标唯一映射：`seed` → `{label:'种子文献', cls:'zgp-badge-seed'}`；`citation` → `{label:'被引文献', cls:'zgp-badge-in'}`；其余 → `{label:'本文引用', cls:'zgp-badge-out'}` |
| `sortRecords(records, sortKey, simMap)` | 纯排序（返回新数组不改原数组）：`time` 年份从新到旧（缺年份靠后，同年按被引数、原顺序）；`relevance` 关联度从高到低（同分按被引数、年份、原顺序）；`citations` 被引数从多到少（同数按年份、原顺序）；非法键回落 `DEFAULT_SORT` |
| `relationScore(rec, simMap)` / `seedScoreOfPaper(paper, seedRefs)` | 记录关联度：先查 `simMap`（paperId → 分数），缺失退回方向基线（引用 0.45 / 被引 0.35）；原始邻域文献的分数与图谱种子边同口径（优先调 `ZoteroGraphSimilarity.seedSimilarity`，缺失时按同公式兜底：共享参考文献 ≥2 篇时 `min(0.85, base + shared/20)`） |
| `buildRelationScores(entry)` | 从缓存 `ZoteroGraphCache.get('oa:raw:v2:' + seedId)` 读原始邻域（`refPapers` + `citePapers` 的 `_refs` 与 `seedRefs`），生成 `Map(paperId → 关联度)`；缓存缺失/异常返回 `null`（不联网、不抛错） |
| `normalizeSortKey(key)` / `syncSortBar(ctx, entry)` | 排序键校验与回落；有记录时显示排序条并同步三个按钮的 `aria-pressed` 与 `.is-active`，无记录时隐藏 |
| `mountNetwork(container, item, opts)` | 建"关系图谱"骨架（交互式 SVG 容器 + 隐藏的 `.zgp-detail` 详情区） |
| `paintNetwork(ctx, entry, notice)` | 同上：画可交互缩略图谱，不再输出统计/图例/更新时间/云端同步页脚；空态仍带「重新读取本地数据」与可选 `notice`；重画前调 `destroyNetworkView(ctx)` 取消旧动画 |
| `reloadNetwork(ctx, btn)` | 空态里强制重读磁盘（`Relations.reload()`），不联网 |
| `refresh(ctx)` | "获取引用数据 / 重新获取"：`fetchRelations` → 落盘 → 重绘 → **通知图谱栏**；进度与写盘失败经 `setStatus(ctx, text)` 写入提示行 |
| `setStatus(ctx, text)` | 提示行显隐：空串收起并设 `hidden`，有文案才显示；`ctx.status` 缺失时静默跳过 |
| `notifyRelationsChanged(item)` | 优先 `ZoteroGraph.refreshSection('zotero-graph-network')`，失败时 DOM 兜底重挂 |
| `remountNetwork(item)` | 兜底：按 `data-pane` 找活着的 body 重挂图谱栏 |
| `setSummaryText(ctx, text)` / `applySummary(ctx, entry)` | 折叠摘要；两栏文案相同（`引用 N · 施引 M`），数字不一致即不同步 |
| `fetchRelations(item, onProgress)` | DOI → 标题回退 → `OpenAlex.resolveSeed` → `loadRelations` → `Identity.match(paper, index, { libraryID: item.libraryID })` 逐条匹配 |
| `renderGroup(doc, entry, type, ctx?)` | 单分组列表：先按 `ctx.sortKey`（默认 `DEFAULT_SORT='time'`）与 `ctx.simMap` 用 `sortRecords` 排序，再渲染；默认只渲染前 `PAGE_SIZE=10` 个可折叠列表项，底部「加载更多（剩余 N 条）」每点一次追加 10 项，加载完移除按钮；`ctx` 透传给列表项（创建按钮与「同一面板最多展开一项」的归属都挂在 `ctx` 上） |
| `renderRow(doc, rec, index, opts?)` | 单个可折叠列表项 `.zgp-item`：折叠态只显示折叠箭头 + 文献名（`.zgp-item-head`，`role="button"`，Enter/空格切换，`aria-expanded`）；展开区 `.zgp-item-body` 默认 `hidden`，含方向 `→/←` + 作者/年份/venue/被引元信息、库内状态/互引徽标（`localConflicts > 1` 时追加 `重复候选 ×N` 警告徽标与说明）、未收录行的「创建条目」按钮，以及「打开条目/打开网页 ↗」按钮（`title` 提示目标）；`opts.ctx` 供创建成功后原地更新 |
| `renderRow` 的拆分子方法 | `buildRowStatus(doc, rec, tags, row, ctx, index)` 建状态徽标（未收录行附带创建按钮）、`buildCreateButton(doc, rec, row, ctx, index)` 建「创建条目」按钮并阻止点击/按键冒泡；折叠状态的辅助方法：`setItemOpen(item, head, body, caret, open)` 只改单项 DOM/aria、`itemScope(item, ctx)` 定位展开归属（优先 `ctx`，无则取列表根节点）、`collapseExpandedItem(scope, except)` 折叠旧的展开项、`toggleItem(item, ctx)` 切换并保证同一 scope 最多展开一项 |
| `createRecord(rec, ctx, ui)` | 行内「创建条目」编排：`importRecord` 导入 → `createdPatch` 生成匹配补丁 → `commitCreated` 落盘并刷新界面；失败时按钮变为「创建失败，重试」并保留未收录状态 |
| `createKey(ctx, rec)` / `importRecord(rec, ctx, doc)` / `createdPatch(item, reused)` / `commitCreated(ctx, rec, item, patch)` | 防重入键；`Identity.paperFromRecord` + `importPaper(paper, win, {silent: true, libraryID})`（不弹确认框，库内精确命中则复用）；匹配字段补丁；`Relations.markMatched` 落盘 → 原地更新同 `paperId` 行 → 失效本地索引缓存并通知图谱栏刷新 |
| `updateCreatedRows(ctx, rec, patch)` / `findRows(node, paperId)` | 把当前栏里同 `paperId` 的引用/施引两行一起更新（`localLevel=matched`、徽标「库内」、按钮 `hidden`、展开区「打开网页/条目」文案改为「打开条目 ↗」），不整栏重绘、不丢滚动位置 |
| `openRecord(rec)` | 优先跳库内条目（`localItemID`，创建成功后指向新条目），否则打开 DOI/URL |
| `buildNetworkSvg(doc, seedTitle, refs, cits, panelWidth)` | **退化布局**：单列 + 左侧正交干线，引用/施引合计最多 `GRAPH_LIMIT=12` 条（缩略图取不到邻域时用它）；几何、配额、截断委托 [`graph-layout.md`](graph-layout.md)；每个邻接节点由 `_networkNodeGroup(doc, row, geo, y)` 建、种子由 `_networkSeedGroup(doc, seedTitle, geo)` 建 |
| `paintMiniGraph(ctx, entry, seedTitle, canvas, detail, width)` | 缩略图谱：`loadNeighborhood` + `buildGraph`（与独立窗口同一份缓存、同一个构图函数），节点预算 `MINI_NODES=16`；邻域数据取不到时用 `buildFallbackGraph` 拼星形图（左上角小字「按引用清单显示」）；建 `buildMiniGraphView` 并把选中/取消/打开回调接到详情区；追加右下角放大/缩小/重置视图按钮 |
| `buildMiniGraphView(doc, graph, levels, width, height, opts)` | **薄委托**：转调 `ZoteroGraphMiniGraph.createView(...)`（实现在 [`mini-graph.md`](mini-graph.md)，交互契约、控制器形状与控制器字段都在那）；模块缺失时抛「图形视图没能加载，请重新打开条目后再试」。保留方法名让 `paintMiniGraph` / 测试夹具 / `buildMiniGraphSvg` 的入口不变 |
| `buildMiniGraphSvg(doc, graph, levels, width, height, opts)` | 薄包装：`buildMiniGraphView(...).svg`，给基线快照与只需 SVG 的场景用 |
| `layoutMiniGraph(nodes, edges, box)` | 薄包装调 `ZoteroGraphLayout.layoutMiniGraph` 拿坐标再就地写回 `x/y`（度数表已移到 `ZoteroGraphMiniGraph.degrees`） |
| `buildFallbackGraph(entry, seedTitle)` | 无邻域数据时的兜底星形图：种子 + 落盘记录（最多 `MINI_NODES` 个节点），边全是 `kind:'seed'` |
| `networkNodeInfo(node, rec)` | 详情字段归一化：标题/作者（节点对象作者或记录字符串作者）/年份/期刊/被引数/DOI/URL/关系/库内状态/`localItemID` |
| `networkConnectionSummary(node, graph)` | 连接概况文案：非种子给「与种子直连/未与种子直连 · 邻居关联 N 条」；种子按引用/被引拆分直连数（详情区不单独显示，折叠进元信息行的 `title` 悬停提示） |
| `paintNodeDetail(detail, node, rec, graph, view, ctx)` / `hideNodeDetail(detail)` | 在下方 `.zgp-detail` 渲染选中节点的精简详情，固定三块：① 头部（关系与库内徽标 + 行内「打开条目/打开网页 ↗」文字按钮 + `×` 关闭，关闭走 `view.clearSelection()`）；② 标题（`.zgp-detail-title`，CSS 最多两行，`title` 存全标题）；③ 单行元信息 `.zgp-detail-meta`「第一作者 等 N 人 · 年份 · 被引数 · 期刊」（单行省略），`title` 折叠作者全名单、DOI 与连接概况。无可打开入口（非库内、无 URL/DOI）时不渲染打开按钮。未选中时详情区 `hidden` 且为空 |
| `openNetworkNode(node, rec, ctx)` | 节点打开：有记录走 `openRecord(rec)`；种子无记录时退回当前条目 `ctx.item.id`；否则按 `localItemID/url/doi` 走 `openRecord` |
| `destroyNetworkView(ctx)` | 取消当前栏目的动画循环并置空 `ctx.networkView`（重画/重新读取前调用） |
| `openFullGraph(ctx)` | 右上角「全图 ↗」：`ZoteroGraph.openGraph(win, { items: [item], autoBuild: true })` |
| `resolveBody(paneID, body)` | body 解析兜底（见下） |
| `getIndex(force)` | 复用 `Identity.buildIndex` 结果，避免每栏重建索引 |
| `el` / `clear` / `fmtTime` / `fmtAuthors` / `isRegular` | 内部工具 |

## 跨栏刷新

`refresh` 只在 `onInit` 的 props 里下发（`itemPaneCustomSection.js#_handleInit` → `_forceRenderAll()`），`onRender` / `onItemChange` 拿不到。所以 `main.js` 在 `onInit` 里登记，暴露：

| 方法 | 说明 |
|---|---|
| `ZoteroGraph.trackSectionRefresh(paneID, body, refresh)` | 按 `body` 去重登记（多窗口各一份实例） |
| `ZoteroGraph.refreshSection(paneID)` | 触发存活的实例刷新，返回是否至少命中一个；已脱离文档的实例跳过并剔除 |


## 徽标口径

| 呈现 | 来源 |
|---|---|
| 展开项信息行首 `→` / `←` | `record.type`（`reference` / `citation`），方向只在组头与展开项信息行出现 |
| `互引` | `record.mutual` |
| `库内` / `疑似库内` / `未收录` | `record.localLevel`（`matched` / `ambiguous` / `missing`） |
| `创建条目` 按钮 | 仅 `localLevel === 'missing'`（`未收录`）行显示；成功后徽标原地改为 `库内`、按钮隐藏，`record.localItemID/localLibraryID/localLevel/localReason` 同步更新并落盘 |
| `重复候选 ×N` | `record.localConflicts`（`>1` 时显示；悬停说明用大白话「库里可能有 N 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇」） |

`DOI` 不再当徽标贴（几乎每行都有，无区分度）；折叠态只显示文献名，展开后才显示作者/年份/期刊/被引、徽标与「打开」动作，DOI/URL 由打开动作使用。

## 窄面板的三个硬约束

1. **`viewBox` 必须按容器实测宽度**：`W = body.getBoundingClientRect().width`，然后 `viewBox="0 0 W H"`。固定 760 宽在 450px 面板里会被等比缩小，10.5px 字渲染成 6px。
2. **种子标签放顶部独占一行**：不能用"种子居中 + 标签压中间行"，居中标签会横穿两侧行标签。截断长度按 `(半幅宽 - 42) / 5.6` 估算。
3. **栏内内容不能撑宽面板**：两栏挂在 Zotero 的 `item-details`（网格子项，`min-width:auto`）里，任何 `white-space: nowrap` 的长文本都会把它的 min-content 撑成整行宽度（实测 372px → 1086px）：引用栏按新宽度重排、行高塌掉几千像素，被滚到顶部的图谱栏随上移，而 `scrollTop` 因底部 `--min-scroll-height` 占位保持不变，视口落进空白占位区——表现就是选中节点后整块条目面板变空白。因此 `.zgp-root` 固定 `min-width: 0; contain: inline-size`，单行省略一律用单行 `-webkit-line-clamp`（`.zgp-detail-meta`），不要写 `nowrap`。

节点颜色只表达库内状态，标签**不再拼** `[库内]/[疑似]/[未]`（与颜色重复且挤压标题），只保留 `[种子]`。

## 异步守卫

两个栏目共用 `item-pane.js` 的 ctx，切换条目会复用容器。守卫只判 token，**不要**再判 `body.isConnected`：

```js
if (token !== this._tokenRefs) return;   // 旧请求回来直接丢弃
```

`isConnected` 在 Zotero 面板折叠/重挂时会短暂为 `false`，用它做守卫会把正常渲染也丢掉（曾导致"有数据但栏目空白"）。

## `resolveBody` 为什么存在

`ItemPaneManager` 传给 `onRender` 的 `body` 在不同 Zotero 版本里可能是 `collapsible-section` 本身、也可能是内部 `div[data-type="body"]`。`resolveBody(paneID, body)` 依次尝试：直接匹配 → `querySelector('[data-type="body"]')` → 按 `paneID` 在文档里找 `collapsible-section` 再取 body，最后兜底返回传入节点。
