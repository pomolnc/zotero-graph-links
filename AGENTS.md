# AGENTS.md

> 面向任何读 Markdown 的 AI agent。**改代码前读本文件，写文档前先查 `docs/INDEX.md`。**

## 1. 项目概述

| 项 | 值 |
|---|---|
| 名称 | Zotero Graph Links（插件 ID `zotero-graph-links@pomolnc`） |
| 版本 | `0.6.0`（`manifest.json` / `package.json` / `update.json` 三处需同步） |
| 形态 | Zotero 10 **bootstrapped** 插件，`manifest_version: 2`，非 overlay |
| 技术栈 | 纯 JS（无模块系统、无运行时打包器）+ XHTML + CSS + Fluent(FTL)；唯一第三方运行时依赖是随包分发的 `modules/d3-force.bundle.js`（esbuild 产物提交在仓库，`npm run vendor:d3` 重建，ISC）；Python 仅用于打包/截图脚本 |
| 定位 | 以 Zotero 条目为种子，拉取参考文献/施引文献，算近似共引与文献耦合，出力导向关系图谱，并标注"库内 / 疑似 / 未收录" |
| 宿主 | Zotero **10.0.x**（Firefox 140 ESR），开发与验证在 Windows + Zotero 10.0.6 |

三处界面入口：条目列表右键菜单、条目窗口"引用与施引"栏目、条目窗口"关系图谱"栏目。另有独立图谱窗口（视图菜单）。

## 2. 常用命令

| 目的 | 命令 |
|---|---|
| 跑单测 | `npm test`（即 `node --test tests/*.test.mjs`，当前 458/458） |
| 重建 vendored d3-force 产物 | `npm install && npm run vendor:d3`（仅升级/审计时需要；日常测试与打包不依赖 `node_modules`） |
| 跑性能测量（无头浏览器，不需 Zotero） | `node bench/run-browser.mjs --label=after` → `node bench/report.mjs`，口径见 `bench/README.md` |
| 跑总览构图/布局耗时（纯 node） | `node bench/run-overview.mjs`（300/500 两档，结果落 `bench/results/overview.json`），口径见 `docs/specs/graph-performance.md` §9 |
| 扫描库内学术文献/书籍并批量挖引用关系 | `python scripts/mine_citations.py scan` / `mine`（缓存与报告在 `build/`，口径见 `docs/mine-citations.md`） |
| 打包 | `npm run build` → `build/zotero-graph-<version>.xpi`（即 `python scripts/build.py`） |
| 打包并部署到本机 profile | `sh scripts/deploy.sh` |
| 单文件语法检查 | `node --check main.js`（`modules/*.js`、`content/graph.js` 同理） |
| 离线验证（不进 Zotero） | `cd offline && python fetch_demo_openalex.py --doi "10.48550/arXiv.1706.03762"` |
| 带日志启动 Zotero | `zotero -ZoteroDebugText -purgecaches` |
| 抓主窗口截图 | `python scripts/grab_main.py <出图路径>` |
| 抓整屏（含弹窗/菜单） | `python scripts/grab_screen.py <出图路径>` |
| 模拟点击选中条目 | `python scripts/click.py <x> <y>`（客户区坐标） |

`scripts/deploy.sh` 的 profile 路径不再硬编码：默认从 `profiles.ini` 挑 `Default=1` 的 profile（Windows 走 `$APPDATA/Zotero/Zotero`，Linux/macOS 依次探测），可用 `ZOTERO_PROFILE` / `ZOTERO_PROFILE_DIR` 覆盖，换机不用改代码。首次安装仍需在 Zotero「工具 → 插件 → Install Add-on From File」装一次 xpi——投放式 sideload 会被登记为禁用态。部署后必须**完全重启 Zotero**，开关插件不重启通常不生效。

## 3. 目录结构

| 路径 | 职责 | 不负责 |
|---|---|---|
| `manifest.json` | 插件元数据、版本上下限 | — |
| `bootstrap.js` | install/startup/shutdown 生命周期、`registerChrome`、**唯一**的 `modules/*` 加载点、`ZoteroGraphCore.publish`、注册/注销条目面板栏目、退出清理 | 业务逻辑 |
| `main.js` | `ZoteroGraph`：视图菜单与条目右键菜单注入、显示/禁用规则、`ItemPaneManager` 注册、打开图谱窗口 | 网络与构图 |
| `prefs.js` | `extensions.zotero-graph.*` 默认值 | 运行时读写 |
| `content/graph.xhtml` | 独立图谱窗口 UI；只引 `graph-boot.js`，不再自己加载模块 | 业务计算 |
| `content/graph-boot.js` | 窗口启动器：取 `Zotero.__zoteroGraph` → `bind(window)` → 加载 `content/graph.js` | 模块加载与绑定 |
| `content/graph.js` | `ZoteroGraphUI`：状态机、多种子构图、布局、渲染、筛选、缩放（rAF 合帧 / 标签节流 / 大图边 LOD）、边数阈值默认显隐连线（`edgeCountThreshold`，可手动切换）、总览焦点邻边、导出接线、主题；标签/详情/toast/导出/时间轴绘制薄委托给 5 个 `graph-*` 辅助模块 | 数据抓取细节、辅助模块内部 DOM/纯规则实现 |
| `content/style.css` | 图谱窗口自带 `--zg-*` 双主题令牌 | 条目面板样式（面板 CSS 在 `modules/pane-style.js`，由 `item-pane.ensureStyle` 注入） |
| `content/preferences.xhtml\|.js` | 设置面板（其余项走 XUL `preference` 绑定；「云端同步」分组由脚本驱动开关/立即同步/状态/进度） | — |
| `modules/openalex.js` | `ZoteroGraphOpenAlex`：种子解析、`cites:` 邻域、原始邻域缓存（默认数据源） | UI |
| `modules/semantic-scholar.js` | `ZoteroGraphS2`：备用数据源，分页 + 429 退避 | UI |
| `modules/similarity.js` | `ZoteroGraphSimilarity`：IDF 加权 Jaccard、倒排索引构图、最短路径 | 网络 IO |
| `modules/force-layout.js` | `ZoteroGraphForce`：力导向适配层（初始坐标/钉死/边界按半径+标签占位夹取/`nodeExtents`/按规模标定/手动 tick 调度/拖拽 alpha/碰撞参数），受力由 d3-force 提供，零 DOM | 绘制与交互 |
| `modules/d3-force.bundle.js` | 第三方产物：d3-force@3.0.1 + d3-quadtree/d3-dispatch/d3-timer 打成经典 IIFE，全局 `ZoteroGraphD3Force`；许可证内嵌 banner 并另附 `d3-force.LICENSE.txt`；**勿手改**，用 `npm run vendor:d3` 重建 | 业务逻辑 |
| `modules/d3-force.LICENSE.txt` | 上述四包 ISC 许可证全文，随 xpi 分发 | — |
| `modules/layout-modes.js` | `ZoteroGraphLayoutModes`：放射状 / 时间轴（年表散点图）两种确定性布局（闭式规则算坐标，无随机无迭代），零 DOM | 绘制与交互 |
| `modules/graph-style.js` | `ZoteroGraphStyle`：节点统一半径与关联度→透明度映射（图谱窗口与离线查看器共用的唯一一份公式），零 DOM 零 Zotero | 绘制与交互 |
| `modules/overview.js` | `ZoteroGraphOverview`：全库/全分类总览构图（身份归并、边证据、覆盖率、截断、中心规则），零 DOM 零网络 | 网络 IO、布局、绘制 |
| `modules/identity.js` | `ZoteroGraphIdentity`：本地库索引（模糊匹配的标题/年份/作者预计算）、DOI>标题匹配、导入条目（`paperFromRecord` / `importPaper`，含 silent 静默创建与查重） | 图谱布局 |
| `modules/relations.js` | `ZoteroGraphRelations`：引用/施引落盘与读取、记录收录状态更新（`markMatched`） | 网络 IO |
| `modules/sync-format.js` | `ZoteroGraphSyncFormat`：云端同步笔记格式（`zgl-sync/1`）、可移植键、纯 JS utf8/base64/sha256（阶段 5 优化编解码热点，输出不变）、`projectEntry`/`encodeEntry`/`encodeTombstone`/`parseNote`/`decodeEntry`/`mergeDecision`；零 DOM 零 Zotero；阶段 3 起由 bootstrap 加载 | 网络 IO、落盘、合并改写 |
| `modules/sync-merge.js` | `ZoteroGraphSyncMerge`：远端载荷合入本地（`mergeRemoteEntry` 保留本地 `local*`、新记录置 `missing`、元数据回退、回声/内容一致 `noop`；`applyTombstone` 新删旧忽略）；依赖 `ZoteroGraphSyncFormat` 的 `mergeDecision`，零 DOM 零 Zotero；阶段 3 起由 bootstrap 加载 | 写盘、广播、Zotero API |
| `modules/sync-store.js` | `ZoteroGraphSyncStore`：同步状态文件 `<ProfD>/zotero-graph-sync-state.json` 读写；专用分类确保/重建（`ensureCollection`）；同步笔记创建/回收（`createNote/createNotes/trashNotes`）与分类扫描分组（`scanCollection`：条目修订/墓碑/未知/校验失败）；`listCollectionNotes` | 合并判定、节流编排、UI |
| `modules/sync.js` | `ZoteroGraphSync`：云端同步编排——`init/enable/disable/shutdown`、防抖上传（`relations.js` 写盘后 `onLocalChange`）、`Notifier` 拉取（800ms 防抖）、`syncNow()`（扫描→`_pullScan`→`_buildPlan`→每批 30 条写修订/墓碑）、回声抑制、同刻决胜（未上传的本地条目用本机 `deviceId` 与实际投影 `sha`）、失败自动重试（5s 起指数退避、封顶 60s、最多 5 次；不可重试错误直接放弃；部分失败只补剩余）、状态查询 `getStatus/getEntryStatus/getSyncCollectionID`（含 `retryAttempt/nextRetryAt`）、`subscribe` 广播 | 笔记格式细节、合并字段规则、渲染 |
| `modules/auto-fetch.js` | `ZoteroGraphAutoFetch`：新建条目自动抓取引用/被引数据（Notifier `item` add/modify 监听、偏好 `autoFetchOnNewItem` 实时读取、延迟队列、批量/突发跳过、空条目补全标题后重试、成功后刷新两栏）；`onNotify` 拆为 `_validIds/_resumePending/_isBurst/_enqueueNew`，`process` 拆为 `_getItem/_skipItem/_hasRelations/_canFetch/_refreshPanes`；可选模块，不在必选清单里 | 栏目渲染、网络协议 |
| `modules/cache.js` | `ZoteroGraphCache`：按 TTL 缓存 JSON 到 profile | 数据清洗 |
| `modules/pane-style.js` | `ZoteroGraphPaneStyle`：条目面板 `.zgp-*` 全部 CSS 常量（`CSS_ID` + `css`，空白回归两条硬约束在注释与测试里钉死）；bootstrap 在 item-pane 之前加载 | 样式注入、业务逻辑 |
| `modules/mini-graph.js` | `ZoteroGraphMiniGraph`：交互式缩略图谱视图（`createView` 建 SVG 图层 + 拖拽/平移/缩放/点选 + rAF 调度；`degrees` 度数表），只依赖 `ZoteroGraphLayout` 与可选的 `ZoteroGraphForce`，零 Zotero 单例；bootstrap 在 item-pane 之前加载 | 面板栏目编排、数据抓取 |
| `modules/item-pane.js` | `ZoteroGraphItemPane`：条目窗口两个栏目的 DOM 渲染与编排（引用/被引可折叠列表、排序分页、创建条目、图谱栏容器与节点详情；样式走 `pane-style.js`，缩略视图走 `mini-graph.js`） | 抓取决策、缩略图交互实现 |
| `modules/graph-layout.js` | `ZoteroGraphLayout`：条目面板小图几何/截断/样式纯函数（120 次 FR 松弛） | 图谱窗口力导向（走 `force-layout.js`） |
| `modules/graph-labels.js` | `ZoteroGraphLabels`：图谱窗口标签纯规则（`shortLabel` 词边界/硬截、`nodeLabel` 种子后缀、`labelBudget` 缩放档位、`pickLabeledNodes`），零 DOM 零 Zotero；`graph.js` 同名薄委托 | 绘制与交互 |
| `modules/graph-detail.js` | `ZoteroGraphDetail`：右侧详情栏 DOM（`empty`/`levelBadge`/`badges`/`stats`/`more`/`populate`），文案与折叠态由调用方注入（`opts.open`/`onMoreToggle`），不持有状态 | 状态机、数据抓取 |
| `modules/graph-toast.js` | `ZoteroGraphToast`：右下角通知（`show`/`dismiss`/`clear`，`DEFAULT_TIMEOUT_MS=6000`），定时器挂调用方 `state.toastTimers`，模块自身无状态 | 业务触发时机 |
| `modules/graph-export.js` | `ZoteroGraphExport`：导出（`csvRows`/`csvText`/`csv`、`styleSheet`、`svgString`、`save` 落盘到 `<数据目录>/export` 重名加序号、`download` 浏览器回退），主题色由调用方传入 | 主题读取、半径/关联度计算 |
| `modules/graph-timeline-paint.js` | `ZoteroGraphTimelinePaint`：时间轴年表散点图 SVG 构建（`paint(doc, viewport, tl, {text,textf})` → `{chart, callouts}`；背景层插点层前、标注层追加末尾，引线/标签分层） | 时间轴几何计算、选中态 |
| `modules/core-registry.js` | `ZoteroGraphCore`：进程级模块登记表（publish/bind/clear，**自身无状态**） | 业务算法 |
| `locale/{en-US,zh-CN}/*.ftl` | 菜单与栏目文案 | — |
| `tests/core.test.mjs` | 纯函数单测（`node:test`） | 真机验证 |
| `tests/layout-modes.test.mjs` | 确定性布局单测：两模式逐点确定性、放射状环序/孤立点、时间轴年份轴/点阵/关键标注（贴年份柱不横向扇开、同年叠行 0..3 不重叠、标注中心=夹取后年份柱、24 字按词边界截断且早空格不砍短）、未知年份附录、所有点统一 markRadius、无 DOM 可跑 | — |
| `tests/graph-style.test.mjs` | 共用样式模块：节点统一半径 10、关联度→透明度映射边界/单调性/NaN 回落 | — |
| `tests/edge-threshold.test.mjs` | 边数阈值显隐：`edgeVisibilityFor` ≤/＞/手动优先/非法阈值回落、`applyEdgeVisibility` 读配置与时间轴/无边禁用、种子与总览图层隐藏/显示、`paintPreviewEdges` 隐藏态清空、`setEdgesVisible` 不触发 `render` 且布局/选中不变 | — |
| `tests/graph-helpers.test.mjs` | `graph.js` 纯辅助方法：`seedSimilarityMap` 多种子取最大、`nodeTooltip` 总览/文献/时间轴文案、`filterGraph` 种子豁免/年份未知/阈值只作用于边/总览覆盖筛选、`overviewEmptyKind` 全无记录/筛选空态区分 | — |
| `tests/graph-node-style.test.mjs` | 图谱节点样式：库总览/文献图谱统一半径 10、文献节点透明度随与种子关联度升高而降低（种子/总览恒 1）、拖拽松手 releaseNodePin 后节点重新受力活动 | — |
| `tests/graph-edge-lod.test.mjs` | 边 LOD 预览与 makeLayout 配置：开启 LOD 按节点当前坐标重算预览边（不沿用 render 旧坐标）、布局推进时同步刷新、≥100 节点用大图受力档小图保持默认、续算坐标平移到力场中心 | — |
| `tests/force-layout.test.mjs` | 力导向适配层：60 节点黄金轨迹逐位一致、确定性、钉死/边界/碰撞/缺失端点/参数引用、拖拽 alpha 稳态、大种子图受力档 0 贴边、centerPositions 平移居中 | — |
| `tests/overview.test.mjs` | 总览构图单测：同一篇多套 ID 只出一个点、先抓后导入能认出、快照指向已删条目、未抓条目照样在图上、口径外目标不成边、自引、截断只一次且报数、度数按裁剪后重算、中心规则、耦合边只对双方都抓过的成立、快照库归属/DOI 校验与旧记录兼容、冲突计数、similarity 旧接口回退与预计算路径逐字段一致 | — |
| `tests/overview-force-budget.test.mjs` | 总览力导向预算与通知 toast：截停后拖动/调参续算重置计时继续推进、循环运行中连续 reheat（拖滑块）重置本轮起点不误报未收敛、拖拽期间不截停且松手获新预算、`showToast` 同 key 就地更新/无 key 追加/6s 自动消失/× 立即关闭、`updateCoverage` 截断/冲突写常驻警示行 `#overviewWarn` 与统计详情且不弹 toast（无警示收起）、警示行 DOM/入口齐全 | — |
| `tests/similarity-build.test.mjs` | 相似度构图回归：黄金样本逐位比对、sharedPairs 与暴力解一致、`weightView`+`weightedJaccardView` 与 `weightedJaccard` 逐位相同 | — |
| `tests/xhtml-wellformed.test.mjs` | XHTML 良构守护（裸布尔属性、空元素自闭合、标签配平）：这类错误在 Zotero 里是整窗白屏，不是小瑕疵 | — |
| `tests/locale-parity.test.mjs` | 文案体系守护：中英 FTL 键集一致、无重复键、`graph.xhtml` 的 `data-l10n-id` 都有定义 | — |
| `tests/identity-match.test.mjs` | 匹配回归：预计算索引与逐条现取结果逐条一致、读字段次数不随「记录数 × 条目数」增长、同候选只算一次、剪枝不漏模糊命中（0.3.1 全图卡死的护栏） | — |
| `tests/identity-dedup.test.mjs` | 导入去重与索引冲突：多值 DOI/外部 ID 进 `index.conflicts`、默认主选 itemID 最小者、`match` 按 `opts.libraryID` 同库优先且缓存隔离、`importPaper` 命中复用/取消/疑似警告、silent 静默创建/复用且不弹框、`paperFromRecord` 记录转 paper、占位 DOI 过滤 | — |
| `tests/identity-index-match.test.mjs` | 标题模糊匹配的倒排快速路径（年份±1/首作者桶 + 排序 bigram 码表）：建表、与旧全表扫描逐字段差分一致（含平局/阈值/作者年份剪枝）、随机标题差分、`_sortedDice` 与 `dice` 同分 | — |
| `tests/identity-match-cache.test.mjs` | 跨会话匹配缓存：索引指纹稳定且字段/条目变化必变、指纹一致命中不重算且结果逐字段一致、matched/ambiguous/missing/conflicts 还原、指纹变化/损坏/版本不符/itemID 失效一律重算、缓存键含 DOI | — |
| `tests/relations-reload-stamp.test.mjs` | `relations.reload()` 读盘短路：文件未变不重读、外部改写（mtime/size）重读、同进程另一副本写代数强制重读、自己写后不重读、无 `pathToFile` 退回无条件重读 | — |
| `tests/cache-concurrency.test.mjs` | 缓存并发：跨实例写队列、写前读盘按 ts 合并、写盘清过期、`wrap` 在途去重与失败重试、读盘异常不覆盖磁盘 | — |
| `tests/item-pane-truncation.test.mjs` | 条目面板底栏截断提示：状态行与截断行分开；截断行显示数据源返回数、每侧上限、截断条数；「调大「每侧保存记录上限」↗」按钮点击调 `Zotero.Utilities.Internal.openPreferences('zotero-graph-prefs')`（bootstrap 注册同 id）；未截断不显示截断行；`buildTruncationFoot` 直测（空条目/未截断返回 null、两种上限口径、缺省 totals 回落 counts） | — |
| `tests/mini-graph.test.mjs` | 缩略图谱独立模块（`modules/mini-graph.js`）：只依赖 graph-layout 可建视图；单击选中/双击打开/点空白取消；缩放夹在 `MIN_K–MAX_K`、`resetView` 复位；缺 graph-layout 报可读错误；`item-pane.buildMiniGraphView` 委托 `createView` 且源码不再含指针交互实现；模块缺失抛可读错误 | — |
| `tests/pane-style.test.mjs` | 面板样式模块（`modules/pane-style.js`）：CSS 含空白回归两条硬约束；`ensureStyle` 从模块取样式且共用 `CSS_ID`、已有同 id 不重复注入；`item-pane.js` 不再内嵌 CSS、样式模块缺失时不注入空 style | — |
| `tests/pane-badges.test.mjs` | 状态/关系徽标映射唯一来源：`levelBadge`（matched/ambiguous/其他 → 库内/疑似库内/未收录 + `needsCreate`）、`relationBadge`（seed/citation/reference）；列表行与图谱节点详情的徽标与映射一致 | — |
| `tests/conflict-visible.test.mjs` | 重复本地候选在条目面板行内显示「重复候选 ×N」徽标与说明；无冲突/旧记录不误报 | — |
| `tests/sync-format.test.mjs` | 云端同步格式（`modules/sync-format.js`，vm 裸上下文）：sha256/base64/UTF-8 与 node:crypto/Buffer 一致、可移植键 `makeKey/parseKey/toLocalKey`、`projectEntry` 剥 `local*` 与记录元数据（紧凑/展开两种入参投影一致、`totals/truncated` 可选、无 paperId 记录元数据内联）、分片边界与乱序拼装、篡改/缺片/重复/混键/截断/未知版本/坏结构检测、写入前 key/deviceId/版本/updatedAt/250k 上限校验、未知 kind 不误判、墓碑与合并判定对称收敛 | — |
| `tests/sync-merge.test.mjs` | 云端同步合并（`modules/sync-merge.js` + `sync-format`，vm 裸上下文）：无本地条目物化（`missing` 默认值 + 远端元数据）、远端更新保留本地 `local*`、旧远端忽略、同刻 deviceId 决胜与同修订判 local、内容一致 `noop`、`(type, paperId)` 对齐与重复键、旧记录缺字段默认、元数据回退链（远端 papers > 本地记录 > 本地 papers 表 > 默认）、远端 `local*` 防注入、未知字段透传、入参不变、二次合并幂等且重投影逐字符还原远端载荷、双端收敛、墓碑新删旧忽略、坏解码入参拒绝、缺依赖报错 | — |
| `tests/sync-store.test.mjs` | 云端同步存储（`modules/sync-store.js` + `tests/helpers/sync-harness.mjs` 内存桩）：`deviceId` 持久化、状态文件损坏回退默认、`ensureCollection` 首次创建/按 key 复用/被删后重建/按名字复用、`scanCollection` 修订与分片归组/未知与校验失败/回收站过滤、墓碑归组、状态文件写入 | — |
| `tests/sync-orchestrator.test.mjs` | 云端同步编排（`modules/sync.js` + 内存桩）：首次全量上传、自回声判 `noop` 不再写、远端更新合并（保留 `local*`、新记录 `missing`、退旧修订）、本地修改上传与删除墓碑、远端墓碑删本地/旧墓碑忽略、同步笔记被删后补写、校验失败笔记不覆盖不删除并记 warning、群组库条目不参与、停用、账号更换拒绝、Notifier 事件过滤与防抖拉取、防抖自动推送 | — |
| `tests/sync-exclusion.test.mjs` | 同步分类排除与设置页守护：`overview` 与 `identity` 跳过同步分类笔记（无同步模块时不误伤）、`prefs.js` 默认 `syncEnabled=false`、设置页控件 id 齐全且开关不带 `preference` 绑定、脚本存在 `sync.enable()/disable()/syncNow(` 与 `Zotero.__zoteroGraph` 取单例 | — |
| `tests/sync-dual-device.test.mjs` | 双设备端到端收敛（`shared` 世界，两台设备共用云端笔记与分类、各自独立 profile/状态文件/观察者）：A 首传 B 首次只拉不重写、A 更新后 B 合并保留本地匹配且新记录 `missing` 旧修订退回收站、同时修改按 `updatedAt` 新者胜、同毫秒按 `deviceId` 字典序收敛、双向墓碑与退旧笔记、一端离线恢复后拉取与补传收敛 | — |
| `tests/sync-retry.test.mjs` | 失败自动重试与指数退避（`modules/sync.js` + 内存桩）：退避间隔序列/非法参数回落/自定义 base/max 封顶、前两次 `createNotes` 失败后自动重试恢复 `idle` 并落新版本、重试耗尽停在 `error` 不再排期、手动 `syncNow` 成功后重置、账号更换不可重试不排定时器、批量上传第 2 条失败只补剩余条目 | — |
| `tests/sync-fault-injection.test.mjs` | 故障注入（`modules/sync.js` + 内存桩）：专用分类进回收站后重建并补写、旧修订退回收站且再同步幂等；未知 `kind`/未知载荷版本/普通笔记共存时忽略、计数、不删不改且不重传；120 个 `Notifier` 事件在防抖窗口内合批为 1 轮拉取 | — |
| `tests/auto-fetch.test.mjs` | 新建条目自动抓取：默认关闭不抓、设置页复选框绑定 `autoFetchOnNewItem` 且默认 false、延迟定时器→拉取→刷新两栏、普通条目筛选（笔记/附件/已删除/信息流/已有记录跳过）、事件过滤、同批与 5 秒突发超 5 条跳过（窗口过后恢复）、空条目补全标题后 `modify` 触发与 10 分钟待补全有效期、关闭开关清队列与待补全表、抓取失败隔离、init/shutdown 生命周期；id 归一化（非正整数忽略/单值接受/重复不排队）、modify 边界（空条目保留待补全、条目已删清标记、非待补全忽略）、`process` 对不存在条目返回 false 且不刷新 | — |
| `tests/graph-labels.test.mjs` | 图谱窗口标签纯规则（`modules/graph-labels.js`）：`shortLabel` 词边界/中文硬截/尾部标点/空串 `untitled`/默认 28 字、`nodeLabel` 种子后缀、`labelBudget` 两种档位与 `k` 回落、`pickLabeledNodes` 预算与 `alwaysIds`/Infinity 规则，以及 `ZoteroGraphUI` 同名委托 | — |
| `tests/graph-detail.test.mjs` | 详情栏 DOM（`modules/graph-detail.js`）：`empty`/`levelBadge`/`badges`/`stats`/`more` 总览行序与 toggle/缺文案退到 key/`populate` 子节点顺序与缺元数据不留空行，以及 UI `showDetail/showEmptyDetail` 委托与 `state.detailMoreOpen` 回写 | — |
| `tests/graph-toast.test.mjs` | 右下角通知（`modules/graph-toast.js`）：`show` 新建/同 key 就地更新/无 key 追加/自动消失/关闭按钮、`dismiss` 按元素与按 key、`clear` 按前缀与全清，以及 UI 三个委托 | — |
| `tests/graph-export.test.mjs` | 导出（`modules/graph-export.js`）：`csv` 种子/总览列与引号转义/BOM/CRLF、`styleSheet` 基础与时间轴规则及 `3/k`、`svgString` 空输入与 xmlns/style/背景/序列化、`save` 落盘/重名序号/失败回调/无 Zotero 退化下载、`download` 的 a[download] 与 1 秒 revoke | — |
| `tests/graph-timeline-paint.test.mjs` | 时间轴 SVG 构建（`modules/graph-timeline-paint.js`）：`paint` 返回 `{chart, callouts}` 与图层插入位置/子节点顺序/属性、缺文案中文兜底、空 `tl`/`viewport` 返回 null，以及 UI `paintTimelineChart` 委托回写 `state.timelineCallouts` | — |
| `tests/pane-sort.test.mjs` | 条目面板「引用与被引」排序与分页：时间/关联度/被引数三种排序（缺年份靠后、同分按被引数/年份/原顺序、非法键回落）、分组首屏 10 条逐批加载更多、面板内切换排序按钮的高亮与重排、去分割线与整体字号缩小一号的样式约束 | — |
| `tests/pane-collapsible.test.mjs` | 条目面板「引用与被引」可折叠列表项：折叠态只露文献名（元信息/徽标/打开动作都在隐藏展开区）、点击/键盘展开收起、同一面板最多展开一项（展开第二项自动折叠第一项）、展开归属按面板隔离且分页追加的新项同样互斥；首屏 10 条、加载更多每批 10 条直到按钮消失 | — |
| `tests/pane-create-record.test.mjs` | 条目面板「创建条目」：仅未收录项有按钮；点击静默创建条目、同 paperId 两项一起标为库内并落盘、按钮隐藏且展开区「打开条目」按钮打开新条目；失败可重试且保持未收录 | — |
| `bench/*` | 免 Zotero 的性能测量装置（固定数据集、无头浏览器、对比报告） | 功能正确性 |
| `scripts/*` | `build.py` 打包、`deploy.sh` 部署、`addon_state.py` 查插件注册状态、`grab_*.py`/`click.py` 真机验证、`mine_citations.py` 全库扫描与批量引用挖掘、`readme-shots.mjs` 生成 README 演示截图（图谱窗口三种布局 + 条目面板两个栏目，输出到 `docs/assets/screenshots/`） | 运行时代码 |
| `scripts/spikes/cloud-sync/*` | 云端同步验证与体检（2026-12-27）：`proto.js`（可行性验证原型，存档，已被 `modules/sync-format.js` 取代）、`analyze.mjs`（真实数据体检；阶段 2 起加载生产模块 `modules/sync-{format,merge}.js` 并含合并/墓碑体检，报告写 `build/sync-phase2-report.json`）、`perf.mjs`（阶段 5 性能基准：真实 667 条 / 2,001 条真实体量 / 1,000 个 Notifier 事件，内存 Zotero API 桩，结果写 `build/sync-phase5-perf.json`）、`real-machine-*.js` 真机探针（阶段 4 双设备 `real-machine-phase4-{dual,diag}.js`；阶段 5 故障注入 `real-machine-phase5-{faults,cleanup}.js`，5 轮 48 项检查：篡改笔记/未知笔记/分类进回收站/临时写入失败退避重试）。设计见 `docs/specs/cloud-sync.md`；**未被插件加载** | 运行时代码 |
| `offline/*` | 免 Zotero 的抓取→构图→HTML 查看器链路 | 插件功能 |
| `docs/` | 文档体系（见 `docs/INDEX.md`） | — |

## 4. 编码约定

- **无模块系统**：每个文件用 `var ZoteroGraphXxx = { ... }` 挂到插件作用域全局，跨文件靠全局名直接调用。不要引入 `import`/`export`/`require`。
- **模块只加载一次**：`bootstrap.js` 加载 `modules/*.js` 并 `ZoteroGraphCore.publish` 到 `Zotero.__zoteroGraph`；图谱窗口只 `bind` 同一批引用。**不要在任何窗口/XHTML 里 `loadSubScript` 一个 `modules/*.js`**——那会造出第二份带状态的副本（见 ADR-0007）。
- 缩进 2 空格、单引号、行尾分号；对象内方法用简写 `name(args) {}`。
- 异步统一 `async/await`；对外 API 抛 `Error`，UI 层 `try/catch` 后把文案写到**可见横幅**（`#canvasBanner` / 栏目 `status`），不要只写 debug 日志。
- 日志统一 `Zotero.debug('Zotero Graph Links: ' + msg)`，新日志沿用该前缀，便于 `grep` 定位阶段。
- **网络必须走 `Zotero.HTTP.request`**，`successCodes: false` 自己判状态码，429/5xx 指数退避。
- 样式分两套策略：图谱窗口用自带 `--zg-*` 令牌 + `<html data-theme>`；条目面板用 Zotero 真实令牌 + `fill: currentColor`。新增颜色一律走令牌，不写死 hex。
- FTL 里栏目 header/sidenav **只写属性**（`.label` / `.tooltiptext`）。
- 纯函数（`normalize`、`match`、`weightedJaccard`、`buildGraph`、`toRecord`、`radial`、`timeline`、`hops`、`tierOf`、`yearOf`）必须能脱离 Zotero 运行；单测用最小打桩（`Object.assign` 造 `Zotero`/`Services`）加载模块。
- **算坐标与写 DOM 分开**：布局算法进 `modules/force-layout.js`（零 DOM，迭代式）与 `modules/layout-modes.js`（零 DOM，闭式确定性），绘制留在 `content/graph.js`。改布局不许碰元素，改绘制不许重算物理——混在一起就量不出是哪一边慢（`bench/` 全靠这条线成立）。
- **确定性布局不许借道力引擎**：判据是"同输入两次逐点一致（`1e-9`）"，而力引擎的迭代次数由帧预算与机器快慢决定，天生给不了这个性质。理由与否决项见 `docs/adr/0008-deterministic-layout-modes.md`。
- 测试风格 `node:test` + `node:assert/strict`；**每个 bug 修复补一条回归用例**，用例名用英文完整句描述行为。
- 注释写"为什么"（踩过的坑、Zotero 限制），不写"做了什么"。

## 5. 禁忌清单

1. **不要用 Zotero 7 的设计令牌**：`--material-foreground`、`--muted-foreground`、`--accent-purple`、`--border`、`--status-success` 在 Zotero 10 都不存在，用了会静默回退（暗色下文字近黑不可读）。
2. **不要把栏目 FTL 写成"值"形式**：`key = 文本` 会让 l10n 引擎把 `collapsible-section` 的 `textContent` 覆盖掉，header+body 整体清空，栏目一片空白。
3. **不要用 `window.fetch` 调外部 API**：特权 chrome 文档的 CSP/CORS 行为不可靠；统一 `Zotero.HTTP.request`。
4. **不要读 `zotero.sqlite` 或复制主库**：Zotero 10 启用 WAL，复制得到不一致快照；一律走 `Zotero.Items` API。
5. **不要用单数选择器**：`getSelectedCollection()` / `getSelectedLibraryID()` 在多选时抛错，只用 `getSelectedLibraryIDs()` / `Zotero.getActiveZoteroPane().getSelectedItems()`。
6. **`registerChrome` 第 3 项不要传插件根**：它是 chrome provider 根，`chrome://zotero-graph/content/X` 映射到 `<root>/X`，必须传 `rootURI + 'content/'`。
7. **不要对已归一化对象再 `normalize()`**：`normalize` 必须幂等，缓存的邻域走 `candidatesFromRaw()`，否则候选会被静默丢空。
8. **不要把新文档塞进 `README.md`**：先查 `docs/INDEX.md` 定位归属文件。
9. **不要放宽版本上限**：`strict_min_version=10.0`、`strict_max_version=10.0.*`，发布版会拒绝 `99.*` 或缺失上限；`update.json` 必须与 `manifest.json` 一致。
10. **不要在提交前留调试探针**：临时 `window.__dbg`、计数器、改过的 `browser.theme.*` 偏好都要清空/还原。
11. **不要只改源码不部署**：本机验证必须 `sh scripts/deploy.sh` + 完全重启 Zotero，源码改了不等于运行时改了。
12. **不要在窗口里加载 `modules/*.js`**：共享模块由 `bootstrap.js` 单点加载并登记，窗口只用 `ZoteroGraphCore.bind` 绑定引用。加载第二份会让 `cache`/`relations` 各有一份内存，数据看起来「凭空消失」。
13. **不要把 `content/graph.js` 的 UI 状态挂到共享模块上**：它按窗口实例化，共享模块会被多个窗口共用，挂 DOM 引用会在关窗后残留。

## 6. 文档管理

### 路由表

| 内容类型 | 放哪里 | 规则 |
|---|---|---|
| 架构决策（为什么选 X） | `docs/adr/NNNN-title.md` | 一个决策一个文件，4 位序号 |
| 模块接口 | `docs/api/<module>.md` | 本项目 `modules/` 是平铺文件，模块文档集中放这里，不建目录树 |
| 配置项 / 调参口径 | `docs/configuration.md` | 新增 pref 必须同 PR 更新 |
| 宿主兼容与适配 | `docs/compatibility.md` | Zotero 升级或踩到 API 差异时 |
| 排障 / 常见故障 | `docs/troubleshooting.md` | 按症状分节，>300 行再拆子文件 |
| 新人上手 / 开发流程 | `docs/onboarding.md` | 环境、构建、调试、真机验证 |
| 功能规格 / 验收清单 | `docs/specs/<feature>.md` | 开发前先写，验收勾选 |
| 架构概览 | `docs/architecture.md` | 只写"为什么这样切"，实现细节进 `api/` |
| 不确定放哪 | 在 `docs/INDEX.md` 登记一行 | 不要塞进 README |

### 规则

- 写任何文档前先查 `docs/INDEX.md`，确认目标文件与 scope。
- 单文件超 300 行考虑拆分；超 30 天未更新要审计是否还准确。
- `README.md` 只保留定位、入口、快速开始、目录、导航，**不再增长**。
- 文档改动后同步 `docs/INDEX.md` 的"当前状态"列与日期。

## 7. 工作流

1. 读 `docs/INDEX.md`，按内容类型取相关文档（改渲染先读 `specs/graph-canvas.md`，改数据源先读 `api/openalex.md`）。
2. 用全局对象名 grep 定位（`ZoteroGraphUI`、`ZoteroGraphOpenAlex` …）。
3. 改代码 → `node --check <file>` → `npm test`。
4. `sh scripts/deploy.sh` → 完全重启 Zotero → 真机验证；视觉类改动用 `scripts/grab_main.py` / `grab_screen.py` 留证。
5. 需要联网验证时优先离线链路（`offline/`）先证明数据与构图没问题，再查窗口/UI。
6. 补文档：功能写 `specs/`，坑写 `troubleshooting.md`，选型写 `adr/`。
7. 更新 `docs/INDEX.md` 状态列。
8. 交付时报告：改了哪些文件、验证证据（日志/截图/单测数）、遗留风险。

## 8. 相关文档

- 文档地图：`docs/INDEX.md`
- 架构与数据流：`docs/architecture.md`
- 模块接口：`docs/api/README.md`
- 排障：`docs/troubleshooting.md`
- 上手：`docs/onboarding.md`
