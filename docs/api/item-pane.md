# `modules/item-pane.js` — `ZoteroGraphItemPane`

条目窗口两个栏目的渲染层。跑在**主窗口进程**，因此模块必须在 `bootstrap.js` 预加载，不能只靠图谱弹窗里的 `loadSubScript`。

## 接口

| 方法 | 说明 |
|---|---|
| `ensureStyle(doc)` | 注入整段 `.zgp-*` CSS（只注一次，带 `id` 守卫） |
| `mountReferences(container, item, opts)` | 建"引用与被引"骨架：工具条 + 状态行 + 两个分组容器；`opts.setSectionSummary` 用于折叠摘要 |
| `fillReferences(ctx)` | 异步读 `Relations.get(item)` → `paintReferences` |
| `paintReferences(ctx, entry)` | 渲染两个分组、计数、更新时间、空态；底栏分三行：`.zgp-foot-status` 只写数据源/更新时间/是否已落盘，`.zgp-foot-trunc` 只在 `entry.truncated.total > 0` 时出现，写「已截断 N 条：数据源返回 引用 a · 被引 b，上限 …」并带「调大「每侧保存记录上限」 ↗」按钮（`openPreferencesPane('zotero-graph-prefs')` 直达设置页，有 `truncated.limits` 时分别显示引用/被引上限），`.zgp-foot-sync` 只在 `syncFootnote(ctx.item)` 非空时追加（云端同步只读提示，见下） |
| `mountNetwork(container, item, opts)` | 建"关系图谱"骨架（SVG 容器） |
| `fillNetwork(ctx)` / `paintNetwork(ctx, entry, notice)` | 同上，画 SVG；空态带「重新读取本地数据」；页脚 `.zgp-foot` 同样在 `syncFootnote(item)` 非空时追加 `.zgp-foot-sync` 只读行 |
| `syncFootnote(item)` | 云端同步只读页脚提示：`ZoteroGraphRelations.itemKey(item)` 得本地键 → `ZoteroGraphSync.getEntryStatus(localKey)`；未启用、`state === 'none'`、模块缺失、键为空或异常一律返回 `''`（不占一行）；`synced` → `云端同步：此条已上传`；`pending` → `云端同步：此条待上传（改动会自动写入同步笔记）`。只读状态快照，不触发同步、不写 DOM；调用方仅在返回非空时建 `div.zgp-foot-sync` |
| `reloadNetwork(ctx, btn)` | 空态里强制重读磁盘（`Relations.reload()`），不联网 |
| `refresh(ctx)` | "获取引用数据 / 重新获取"：`fetchRelations` → 落盘 → 重绘 → **通知图谱栏** |
| `notifyRelationsChanged(item)` | 优先 `ZoteroGraph.refreshSection('zotero-graph-network')`，失败时 DOM 兜底重挂 |
| `remountNetwork(item)` | 兜底：按 `data-pane` 找活着的 body 重挂图谱栏 |
| `setSummaryText(ctx, text)` / `applySummary(ctx, entry)` | 折叠摘要；两栏文案相同（`引用 N · 施引 M`），数字不一致即不同步 |
| `fetchRelations(item, onProgress)` | DOI → 标题回退 → `OpenAlex.resolveSeed` → `loadRelations` → `Identity.match(paper, index, { libraryID: item.libraryID })` 逐条匹配 |
| `renderGroup(doc, entry, type, ctx?)` | 单分组列表；默认只渲染 `PAGE_SIZE=40` 行，其余按需展开；`ctx` 透传给行内「创建条目」按钮 |
| `renderRow(doc, rec, index, opts?)` | 单行：行首方向 `→/←` + 标题/年份/venue + 库内状态/互引徽标（`localConflicts > 1` 时追加 `重复候选 ×N` 警告徽标与说明）+ 行尾 `↗ 打开`；未收录行在「未收录」徽标后追加「创建条目」按钮；`opts.ctx` 供创建成功后原地更新；`role="button"` 支持 Enter/空格 |
| `renderRow` 的拆分子方法 | `buildRowStatus(doc, rec, tags, row, ctx, index)` 建状态徽标（未收录行附带创建按钮）、`buildCreateButton(doc, rec, row, ctx, index)` 建「创建条目」按钮并阻止点击/按键冒泡、`bindRowActivation(row, rec)` 绑定整行点击/回车打开 |
| `createRecord(rec, ctx, ui)` | 行内「创建条目」编排：`importRecord` 导入 → `createdPatch` 生成匹配补丁 → `commitCreated` 落盘并刷新界面；失败时按钮变为「创建失败，重试」并保留未收录状态 |
| `createKey(ctx, rec)` / `importRecord(rec, ctx, doc)` / `createdPatch(item, reused)` / `commitCreated(ctx, rec, item, patch)` | 防重入键；`Identity.paperFromRecord` + `importPaper(paper, win, {silent: true, libraryID})`（不弹确认框，库内精确命中则复用）；匹配字段补丁；`Relations.markMatched` 落盘 → 原地更新同 `paperId` 行 → 失效本地索引缓存并通知图谱栏刷新 |
| `updateCreatedRows(ctx, rec, patch)` / `findRows(node, paperId)` | 把当前栏里同 `paperId` 的引用/施引两行一起更新（`localLevel=matched`、徽标「库内」、按钮 `hidden`），不整栏重绘、不丢滚动位置 |
| `openRecord(rec)` | 优先跳库内条目（`localItemID`，创建成功后指向新条目），否则打开 DOI/URL |
| `buildNetworkSvg(doc, seedTitle, refs, cits, panelWidth)` | **退化布局**：单列 + 左侧正交干线，引用/施引合计最多 `GRAPH_LIMIT=12` 条（缩略图取不到邻域时用它）；几何、配额、截断委托 [`graph-layout.md`](graph-layout.md)；每个邻接节点由 `_networkNodeGroup(doc, row, geo, y)` 建、种子由 `_networkSeedGroup(doc, seedTitle, geo)` 建 |
| `paintMiniGraph(ctx, entry, seedTitle, canvas, cap, width)` | 缩略图谱：`loadNeighborhood` + `buildGraph`（与独立窗口同一份缓存、同一个构图函数），节点预算 `MINI_NODES=16` |
| `buildMiniGraphSvg(doc, graph, levels, width, height, onOpen)` | 把 `{nodes, edges}` 画成 SVG：`miniDegrees()` 统计度数 → `layoutMiniGraph()` 定位 → `appendMiniEdges()` 画边 → `appendMiniNodes()` 画节点；样式取自 `ZoteroGraphLayout.miniEdgeStyle` / `miniNodeStyle` |
| `miniDegrees(nodes, edges)` / `appendMiniEdges(doc, svg, edges, byId)` / `appendMiniNodes(doc, svg, nodes, levels, degree, onOpen)` | 缩略图拆分子步骤：度数表、边层（无 CSS 规则的 `.zgp-edge`）、节点层（圆点 + `<title>` + 点击） |
| `layoutMiniGraph(nodes, edges, box)` | 薄包装：调 `ZoteroGraphLayout.layoutMiniGraph` 拿坐标再就地写回 `x/y`，保留旧契约 |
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
| 行首 `→` / `←` | `record.type`（`reference` / `citation`），方向只在行首与组头出现一次 |
| `互引` | `record.mutual` |
| `库内` / `疑似库内` / `未收录` | `record.localLevel`（`matched` / `ambiguous` / `missing`） |
| `创建条目` 按钮 | 仅 `localLevel === 'missing'`（`未收录`）行显示；成功后徽标原地改为 `库内`、按钮隐藏，`record.localItemID/localLibraryID/localLevel/localReason` 同步更新并落盘 |
| `重复候选 ×N` | `record.localConflicts`（`>1` 时显示；悬停说明用大白话「库里可能有 N 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇」） |

`DOI` 不再逐行贴徽标（几乎每行都有，无区分度）；标题与年份仍在行内，DOI/URL 由点击行打开。

## 窄面板的两个硬约束

1. **`viewBox` 必须按容器实测宽度**：`W = body.getBoundingClientRect().width`，然后 `viewBox="0 0 W H"`。固定 760 宽在 450px 面板里会被等比缩小，10.5px 字渲染成 6px。
2. **种子标签放顶部独占一行**：不能用"种子居中 + 标签压中间行"，居中标签会横穿两侧行标签。截断长度按 `(半幅宽 - 42) / 5.6` 估算。

节点颜色只表达库内状态，标签**不再拼** `[库内]/[疑似]/[未]`（与颜色重复且挤压标题），只保留 `[种子]`。

## 异步守卫

两个栏目共用 `item-pane.js` 的 ctx，切换条目会复用容器。守卫只判 token，**不要**再判 `body.isConnected`：

```js
if (token !== this._tokenRefs) return;   // 旧请求回来直接丢弃
```

`isConnected` 在 Zotero 面板折叠/重挂时会短暂为 `false`，用它做守卫会把正常渲染也丢掉（曾导致"有数据但栏目空白"）。

## `resolveBody` 为什么存在

`ItemPaneManager` 传给 `onRender` 的 `body` 在不同 Zotero 版本里可能是 `collapsible-section` 本身、也可能是内部 `div[data-type="body"]`。`resolveBody(paneID, body)` 依次尝试：直接匹配 → `querySelector('[data-type="body"]')` → 按 `paneID` 在文档里找 `collapsible-section` 再取 body，最后兜底返回传入节点。
