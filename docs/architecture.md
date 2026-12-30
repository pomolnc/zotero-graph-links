# 架构概览

> 只写"为什么这样切分"与数据如何流动。单函数签名与字段细节见 [`api/`](api/README.md)。

## 1. 分层

```
┌──────────────────────────────────────────────────────────────┐
│ 引导层   bootstrap.js                                        │
│          install/startup/shutdown、registerChrome、           │
│          预加载 modules/*、注册/注销条目面板栏目、退出清理      │
├───────────────────────────┬──────────────────────────────────┤
│ 入口层   main.js           │ 窗口层 content/graph.xhtml        │
│  （主窗口进程）             │  + graph.js（独立 openDialog）    │
│  视图菜单 / 条目右键菜单    │  完整画布、筛选、导入导出、主题     │
│  ItemPaneManager 注册       │                                  │
├───────────────────────────┴──────────────────────────────────┤
│ 面板层   modules/item-pane.js                                │
│          条目窗口两个栏目（列表 + 关系 SVG），跑在主窗口       │
├──────────────────────────────────────────────────────────────┤
│ 服务层   openalex.js / semantic-scholar.js                    │
│          similarity.js（构图纯函数）/ identity.js（本地匹配）   │
│          force-layout.js（力导向适配层，零 DOM 零 Zotero；受力由            │
│            d3-force.bundle.js 提供，经典 IIFE 随包分发）                  │
│          layout-modes.js（放射状/时间轴纯函数，零 DOM 零 Zotero）  │
├──────────────────────────────────────────────────────────────┤
│ 持久层   relations.js（<ProfD>/zotero-graph-relations.json）   │
│          cache.js（<ProfD> 下 JSON，TTL 失效）                 │
├──────────────────────────────────────────────────────────────┤
│ 同步层（可选、默认关闭）                                       │
│   sync-format.js / sync-merge.js（纯函数，零 Zotero）          │
│   sync-store.js（专用分类/同步笔记/<ProfD> 状态文件/扫描）      │
│   sync.js（生命周期、防抖上传、Notifier 拉取、合并、重试退避、状态）│
└──────────────────────────────────────────────────────────────┘
```

**分层的理由**：条目面板在主窗口进程里同步渲染，图谱窗口是独立 chrome 文档，两者必须共用同一套服务层与持久层，否则"面板有数据、图谱说没有"这类不一致会反复出现（真实踩过，见 `troubleshooting.md#e`、`#k`）。所以业务逻辑一律放 `modules/`，两个 UI 只负责渲染。

**"共用"不只是同一段代码，而是同一个对象**：`modules/` 下的共享模块只由 `bootstrap.js` 加载一次，引用登记在 `Zotero.__zoteroGraph`（见 [`modules/core-registry.js`](api/core-registry.md)）；图谱窗口绑定引用，不加载第二份。否则 `cache.memory` / `relations.data` 会各有两份，先抓的数据在别处操作后就会"消失"（[ADR-0007](adr/0007-single-instance-module-registry.md)）。

## 2. 数据流

### 2.1 图谱窗口（联网优先，本地兜底）

```
main.js#openGraphForSelection / openGraph
  → window.openDialog(chrome://zotero-graph/content/graph.xhtml, args{items, autoBuild, scriptRoot})
  → graph.xhtml: <script src="graph-boot.js">
      → 取 Zotero.__zoteroGraph（bootstrap 登记的槽位）
      → core.bind(window, slot)              // 挂上同一批模块引用，不加载模块文件
      → loadSubScript(content/graph.js)      // 唯一按窗口加载的脚本
  → ZoteroGraphUI.init(args)
      → autoBuild ? build() : drawPlaceholder()

ZoteroGraphUI.build()
  → Cache.init()
  → provider = pref('provider')            // openalex | semanticScholar
  → resolveSeed(query) × N                 // 多种子
  → loadNeighborhood(seedId)               // 拉引用/施引 + 原始邻域
  → mergeRaw(seeds)                        // 合并候选池，标记 relation
  → Identity.buildIndex()                  // 本地库索引
  → Similarity.buildGraph(raw, seedIds)    // 节点 + 相似边 + 种子边
  → persistRelations(seeds, index)         // 写 relations.json
  → render(graph) → makeLayout（按 state.layoutMode 交给 force-layout 或 layout-modes）→ tick 逐帧 / 一次铺完 → paintLayout
```

失败路径：主数据源抛错 → 自动切另一源；两源都拿不到邻域或候选为空 → `rawFromLocalRelations()` 用条目面板已存的记录构图，**不回写**本地存储。

### 2.2 条目面板（本地优先，按需联网）

```
ItemPaneManager.onRender（同步）→ mountReferences / mountNetwork 画骨架
  → onAsyncRender → fillReferences / fillNetwork
      → Relations.get(item)                // 只读本地 JSON，切换条目不联网
      → paintReferences / paintNetwork

点击"获取引用数据"
  → ItemPane.fetchRelations(item)
      → OpenAlex.resolveSeed(DOI → 标题回退)
      → OpenAlex.loadRelations(seedId)
      → Identity.match() 逐条判定库内/疑似/未收录
      → Relations.saveForItem(item, payload)
      → paintReferences 重绘
```

### 2.3 云端同步（可选，借道 Zotero 官方数据同步；默认关闭）

```
relations.saveForItem / markMatched / removeForItem 写盘成功
  → relations._notifySync(key, deleted)
  → ZoteroGraphSync.onLocalChange          // 未启用/未加载时静默
      → 脏集合 + 防抖（syncDebounceMs，默认 1500ms）→ syncNow({trigger:'upload'})

syncNow()（串行队列；也由启动、「立即同步」、Notifier 拉取触发）
  → ensureCollection()                     // 个人文库「Zotero Graph Links · 同步数据（请勿删除）」
  → scanCollection(colID)                  // 扫描分类笔记：条目修订/墓碑/未知/校验失败
  → _pullScan(scan)                        // 远端条目 mergeRemoteEntry / 墓碑 applyTombstone
       → relations.save() + trash 旧笔记 → 广播 zotero-graph:relations-changed
  → _buildPlan(scan)                       // 与状态文件 (rev, sha, 笔记仍存活) 比对
  → 分批上传（BATCH_SIZE=30）：encodeEntry → createNotes(新修订) → 状态落盘 → trashNotes(旧修订/旧墓碑)
       （每批 saveState + 广播 + 让出主线程；进度写状态）

Zotero.Notifier（item add/modify/trash/delete，仅同步分类里的笔记）
  → 防抖 800ms → syncNow({trigger:'pull'}) → _pullScan 合入本地

本机状态：<ProfD>/zotero-graph-sync-state.json（deviceId、账号、分类、各条目已上传修订与墓碑）
界面：设置页同步分组（开关/立即同步/状态/进度）；图谱窗口 #syncBadge；条目面板页脚只读一行
```

- 只同步个人文库（`u:<userID>:<itemKey>`）；群组库 v1 跳过；`overview.js` / `identity.js` 用 `getSyncCollectionID()` 跳过同步分类笔记。
- 统一走 `sync-format.js`（格式/sha）、`sync-merge.js`（合并）、`sync-store.js`（对象模型与状态文件）；失败、校验异常、账号更换等口径见 [`api/sync.md`](api/sync.md) 与 [`docs/specs/cloud-sync.md`](specs/cloud-sync.md)。**不调用 `Zotero.Sync.Runner.sync()`**（文件同步故障会卡住 Runner），状态以同步笔记扫描结果与状态文件为准。

### 2.4 离线链路（不经 Zotero，用于隔离故障）

```
offline/fetch_demo_openalex.py --doi ... → graph-data.json → demo.html（内嵌数据，双击可开）
```

用途：证明"抓取 → 构图 → 渲染"三链路本身正常。若离线正常而 Zotero 内异常，问题一定在窗口初始化、脚本作用域或权限层。

## 3. 模块依赖

箭头表示"调用/依赖"，无环。

| 模块 | 依赖 | 被谁调用 |
|---|---|---|
| `openalex.js` | `cache` | `graph.js`、`item-pane.js` |
| `semantic-scholar.js` | `cache`、`identity` | `graph.js` |
| `similarity.js` | 无（纯函数） | `graph.js`、`tests/`、`bench/` |
| `force-layout.js` | `d3-force.bundle.js`（全局 `ZoteroGraphD3Force`；缺失时抛错并显示横幅）；其余零 DOM 零 Zotero | `graph.js`、`bench/` |
| `d3-force.bundle.js` | 无（vendored d3-force@3.0.1 + quadtree/dispatch/timer，ISC，`npm run vendor:d3` 重建） | `force-layout.js` |
| `layout-modes.js` | 无（纯函数，零 DOM 零 Zotero） | `graph.js`、`tests/`、`bench/` |
| `graph-labels.js` | 无（纯函数，零 DOM 零 Zotero） | `graph.js`（薄委托）、`tests/` |
| `graph-detail.js` | 无（DOM 由调用方传入，文案/折叠态由调用方注入） | `graph.js`（`showDetail/showEmptyDetail`）、`tests/` |
| `graph-toast.js` | 无（DOM 由调用方传入，定时器挂 `state.toastTimers`） | `graph.js`（`showToast/dismissToast/clearToasts`）、`tests/` |
| `graph-export.js` | 无（纯拼装 + 可注入的 DOM/`Zotero` 单例） | `graph.js`（`exportCSV/exportSVG/saveExport`）、`tests/` |
| `graph-timeline-paint.js` | 无（几何来自 `layout.timeline`，DOM 由调用方传入） | `graph.js`（`paintTimelineChart`）、`tests/` |
| `identity.js` | Zotero.Items API | `graph.js`、`item-pane.js`、`semantic-scholar.js` |
| `relations.js` | `<ProfD>` 文件 IO | `graph.js`、`item-pane.js` |
| `cache.js` | `<ProfD>` 文件 IO | `openalex`、`semantic-scholar`、`graph.js` |
| `sync-format.js` | 无（纯函数，零 Zotero 零 DOM） | `sync-merge.js`、`sync-store.js`、`sync.js` |
| `sync-merge.js` | `sync-format.js`（`mergeDecision` 等） | `sync.js` |
| `sync-store.js` | `sync-format.js`、Zotero 对象模型、`<ProfD>` 状态文件 | `sync.js`、`main.js`（经 `modules.syncStore`） |
| `sync.js` | `sync-format.js`、`sync-merge.js`、`sync-store.js`、`relations.js`、`Zotero.Notifier` | `main.js`、`bootstrap.js`（shutdown）、`content/preferences.js`、`content/graph.js`、`item-pane.js`（经 `modules.sync`） |
| `item-pane.js` | `cache`、`identity`、`openalex`、`relations` | `main.js`（栏目注册后的回调） |
| `graph.js` (`ZoteroGraphUI`) | 除 `item-pane` 外全部服务层 | 图谱窗口 |
| `main.js` (`ZoteroGraph`) | `item-pane`（栏目） | `bootstrap.js` |
| `core-registry.js` (`ZoteroGraphCore`) | 无（只读写 `Zotero` 上的槽位） | `bootstrap.js`（publish）、`content/graph-boot.js`（bind） |
| `content/graph-boot.js` | `ZoteroGraphCore`、`graph.js` | `content/graph.xhtml` |

`similarity.js` 刻意保持零依赖：构图算法是唯一能用 `node --test` 真跑的部分，任何 Zotero API 触碰都会让它不可测。

`force-layout.js` 同理，且额外要求零 DOM：布局（算出坐标）与绘制（把坐标画到屏幕）必须能分开测、分开换。前者是"排成什么样"，后者是"怎么画快"。二者混在一个 `tick()` 里的直接后果是——想换布局算法就得动绘制代码，想改绘制就得重算一遍布局，而**哪一边拖慢了帧率根本量不出来**（[`specs/graph-performance.md`](specs/graph-performance.md) 里 300 节点一帧 93.8ms 中力循环只占 0.45ms，绘制占 94.2ms）。分开之后：布局可脱离 DOM 跑黄金样本回归，绘制可只改"写多少次属性"。分层还带来一个复用口子——`create(spec)` 接受 `positions` 钉死初始坐标。0.3.0 试过用它做放射状/时间轴：**不通**，把节点全钉死再让斥力"自己排开"没有不动点，而"跑到收敛为止"又回到机器相关的迭代次数（[ADR-0008](adr/0008-deterministic-layout-modes.md)）。最后另起一个同样零 DOM 的 `layout-modes.js`，用闭式规则算坐标；两者产出**同一个布局对象形状**（`nodes/edges/width/height` + `contentBox` + `deterministic`），所以绘制层只多一处"要不要进 rAF"的分岔，其余（适应视图、导出、主题、筛选、选中）一行没分叉。

## 4. 关键设计取舍

| 取舍 | 结论 | 记录 |
|---|---|---|
| 默认数据源 | OpenAlex（免 key、无限流），S2 需 key 且匿名 429 | [ADR-0001](adr/0001-openalex-as-default-provider.md) |
| HTTP 层 | `Zotero.HTTP.request`，不用 `fetch` | [ADR-0002](adr/0002-http-via-zotero-http-request.md) |
| 引用/施引存储 | profile 下单个 JSON，按条目分桶 | [ADR-0003](adr/0003-relations-json-storage.md) |
| 主题 | 图谱窗口自带 `--zg-*` 令牌，读外观偏好 | [ADR-0004](adr/0004-self-contained-theme-tokens.md) |
| 相似度 | IDF 加权 Jaccard 近似共引/耦合 | [ADR-0005](adr/0005-idf-weighted-jaccard.md) |
| 布局与绘制 | 拆成两层：坐标计算进 `force-layout.js`，属性写入留窗口 | [`specs/graph-performance.md`](specs/graph-performance.md) |
| 力引擎 | 0.5.0 起受力/连线/向心/碰撞/alpha 交给 d3-force@3.0.1；esbuild 打成经典 IIFE 随 xpi 分发，适配层保留原接口与对象形状 | [ADR-0010](adr/0010-d3-force-engine.md) |
| 确定性布局 | 闭式规则算坐标（`layout-modes.js`），不复用力引擎、不留迭代 | [ADR-0008](adr/0008-deterministic-layout-modes.md) |
| 边绘制 | 同类边合并成 3 条 `<path>` 批量写，不逐条建 `<line>` | 同上 |
| 力参数 | 世界尺寸与受力按 `sqrt(N/60)` 标定，滑块值仍是"60 节点下的手感" | 同上 |
| 模块加载 | bootstrap 加载一次 + 窗口绑定同一引用（不再二次加载） | [ADR-0007](adr/0007-single-instance-module-registry.md)（取代 [ADR-0006](adr/0006-module-loading-strategy.md)） |
| 云端同步 | 借道 Zotero 官方数据同步的独立笔记（专用分类 + `zgl-sync/1` 分片 + 墓碑 + 只增不改修订），不引第三方后端、不直传 Web API/附件、不原地改笔记 | [ADR-0012](adr/0012-cloud-sync-via-notes.md) |

## 5. 边界与不做的事

- 不读 `zotero.sqlite`、不写条目字段（除用户显式"导入 Zotero"）。
- 不做全库共引、不做摘要 embedding、不做服务器端（跨设备同步只借 Zotero 官方数据同步的独立笔记，不自建后端）。
- 不用 `Zotero.Search`、不用 `CookieSandbox`、不用单数 collection getter（Zotero 10 已移除/会抛错）。
- 不自动合并"疑似"条目。
