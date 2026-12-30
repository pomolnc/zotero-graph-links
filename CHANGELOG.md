# Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [Unreleased] - 2026-12-16

### 重构（2026-12-29）：TDD 拆分 graph.js 的标签/详情/通知/导出/时间轴绘制（行为不变）

- **抽取标签纯规则**：新增 `modules/graph-labels.js`（`ZoteroGraphLabels`：`DEFAULT_MAX=28`、`SEED_SUFFIX=' [种子]'`、`shortLabel/nodeLabel/labelBudget/pickLabeledNodes`）；`graph.js` 同名方法改为薄委托，原调用点与单测入口不变。
- **抽取详情栏 DOM**：新增 `modules/graph-detail.js`（`ZoteroGraphDetail`：`EMPTY_TITLE/EMPTY_HINT`、`levelBadge/empty/badges/stats/more/populate`）；原 `buildDetailBadges/buildDetailStats/buildDetailMore` 移入模块并由 `populate` 统一编排，文案由 `graph.js` 注入 `text/textf`，折叠态经 `opts.open/onMoreToggle` 回写 `state.detailMoreOpen`，模块不持有状态。
- **抽取右下角通知**：新增 `modules/graph-toast.js`（`ZoteroGraphToast`：`DEFAULT_TIMEOUT_MS=6000`、`CLOSE_LABEL`、`show/dismiss/clear`，定时器挂 `state.toastTimers`）；`graph.js` 删掉 `ZoteroGraphToastMs`，`showToast/dismissToast/clearToasts` 转发。
- **抽取导出**：新增 `modules/graph-export.js`（`ZoteroGraphExport`：`CSV_HEADER/OVERVIEW_HEADER/FONT_STACK/DEFAULT_THEME`、`csvRows/csvText/csv/styleSheet/svgString/save/download`）；`graph.js` 删掉全局 `download`，新增 `readThemeVars()` 经 `themeVar` 读 8 个 `--zg-*` 令牌传入；`exportCSV/exportStyleSheet/exportSvgString/saveExport` 转发，`saveExport` 接 `Zotero` 单例，`onSaved/onError` 写状态栏。
- **抽取时间轴绘制**：新增 `modules/graph-timeline-paint.js`（`ZoteroGraphTimelinePaint`：`SVGNS`、`AXIS_NOTE_FALLBACK/UNKNOWN_FALLBACK`、`el/paint`）；`paintTimelineChart` 转发并把 `{chart, callouts}` 写回，引线层/标签层分层与中文兜底原样保留。
- **`selectNode` 拆分**：拆出 `markSelectionPath(graph, id)`（总览邻边 / 种子最短路径 / 清高亮）与 `syncSelectionPathToLayout()`（布局边同步 + `painter` 画高亮 + `refreshEdgeStyles`），`selectNode` 只做编排。
- **登记与加载**：`modules/core-registry.js` 的 `NAMES` 与 `WINDOW_REQUIRED` 增 5 项；`bootstrap.js` 在 `layout-modes.js` 之后依次加载 5 个模块并 publish；`bench/page.html`、`bench/edge-cases.html` 同步引入。
- **测试**：先写失败测试再实现——新增 `tests/graph-labels.test.mjs`（5 条）、`tests/graph-detail.test.mjs`（7 条）、`tests/graph-toast.test.mjs`（8 条）、`tests/graph-export.test.mjs`（7 条）、`tests/graph-timeline-paint.test.mjs`（4 条）、`tests/helpers/graph-modules.mjs`（`loadGraphUiModules`），`tests/module-registry.test.mjs` 增「窗口辅助模块登记为必需项」1 条与 5 个哑项；旧图谱单测加载器统一改走 helper。`content/graph.js` 3862 → 3473 行（`graph-labels.js` 58、`graph-detail.js` 155、`graph-toast.js` 100、`graph-export.js` 213、`graph-timeline-paint.js` 128 行）；`npm test` **458/458**。
- **文档**：新增 `docs/api/graph-labels.md`、`graph-detail.md`、`graph-toast.md`、`graph-export.md`、`graph-timeline-paint.md`；同步 `docs/api/graph-ui.md`、`docs/api/README.md`、`docs/architecture.md`、`docs/INDEX.md`、`AGENTS.md`。

### 重构（2026-12-29）：TDD 拆分 item-pane 的大类与长函数（行为不变）

- **抽取缩略图谱视图模块**：`modules/item-pane.js` 的 `buildMiniGraphView`（~560 行，SVG 构建 + 指针拖拽/平移/缩放/点选 + rAF 调度）原样移到新模块 `modules/mini-graph.js`（`ZoteroGraphMiniGraph.createView` 与 `degrees`）。只依赖 `ZoteroGraphLayout` 与可选的 `ZoteroGraphForce`，零 Zotero 单例；`item-pane.buildMiniGraphView` 退化为薄委托（模块缺失抛「图形视图没能加载」），`MIN_K/MAX_K/画布最小尺寸/力导向边距/拖拽阈值/点击抑制时长` 收进模块常量。顺带修掉原 `const L = ZoteroGraphLayout` 先于 `typeof` 检查、缺模块时报 ReferenceError 而非可读错误的隐患。
- **抽取面板样式模块**：`ensureStyle` 内联的 ~170 行 `.zgp-*` CSS 原样移到 `modules/pane-style.js`（`ZoteroGraphPaneStyle.CSS_ID / css`）；`ensureStyle` 只留 `id` 幂等守卫与注入，样式模块缺失时不注入空 style（不占 id、可重试）。空白回归两条硬约束（`.zgp-root` `contain:inline-size`、`.zgp-detail-meta` 不用 `nowrap`）在模块注释与测试中钉死。
- **徽标映射去重**：新增 `levelBadge(level)`（matched/ambiguous/其余 → 库内/疑似库内/未收录 + `needsCreate`）与 `relationBadge(relation)`（seed/citation/reference），`buildRowStatus` 与 `paintNodeDetail` 共用，删掉两处重复三元判断。
- **截断底栏拆方法**：`paintReferences` 里的截断提示构建抽成 `buildTruncationFoot(doc, entry, counts)`（未截断返回 `null`，两种上限口径与缺省 totals 回落不变）。
- **auto-fetch 长方法拆分**：`onNotify` 拆为 `_validIds / _resumePending / _isBurst / _enqueueNew`，`process` 拆为 `_getItem / _skipItem / _hasRelations / _canFetch / _refreshPanes`；分派顺序与返回值语义逐条保持不变。
- **加载顺序**：`bootstrap.js` 在 `item-pane.js` 之前依次加载 `modules/mini-graph.js`、`modules/pane-style.js`；`tests/helpers/pane-harness.mjs` 同步。两者不登记 `ZoteroGraphCore.NAMES`（仅插件作用域条目面板使用，与 `d3-force.bundle.js` 同例）。
- **测试**：按 TDD 先写失败测试再改代码——新增 `tests/mini-graph.test.mjs`（6 条）、`tests/pane-style.test.mjs`（3 条）、`tests/pane-badges.test.mjs`（4 条）；`tests/item-pane-truncation.test.mjs` 增 `buildTruncationFoot` 直测 1 条，`tests/auto-fetch.test.mjs` 增边界用例 3 条（12→15）。`item-pane.js` 2390 → 1676 行，`mini-graph.js` 609 行、`pane-style.js` 177 行。`npm test` **425/425**。
- **文档**：新增 `docs/api/mini-graph.md`、`docs/api/pane-style.md`；同步 `docs/api/item-pane.md`、`docs/api/auto-fetch.md`、`docs/api/README.md`、`docs/INDEX.md`、`AGENTS.md`。

### 功能（2026-12-29）：新增「新建条目时自动生成引用和被引用数据」开关（默认关闭）

- **设置页**：`content/preferences.xhtml` 新增「自动获取」分组，复选框 `#zg-auto-fetch` 经 `preference="extensions.zotero-graph.autoFetchOnNewItem"` 绑定（由 Zotero 设置页自动读写并持久化，重启保持）；说明文字写明默认关闭、联网查询、批量导入跳过、空条目补全后抓取、已有记录不重抓。
- **默认值**：`prefs.js` 注册 `autoFetchOnNewItem = false`；偏好缺失/读取异常时模块按关闭处理，不联网。
- **自动抓取模块**：新增 `modules/auto-fetch.js`（`ZoteroGraphAutoFetch`）。`main.js` 启动时 `initAutoFetch()` 注册 `Zotero.Notifier` 的 `item` 观察者，关闭时 `shutdownAutoFetch()` 注销；bootstrap 加载该模块并 publish 到槽位，`core-registry` 的 `NAMES` 增加 `autoFetch`（可选模块，不进必选清单）。
  - `add` 事件：延迟 1200ms 后顺序处理队列，逐条过滤（普通条目/未删除/非信息流/本地无记录/有 DOI 或标题），复用 `ZoteroGraphItemPane.fetchRelations(item)` 拉取并落盘，成功后通知图谱栏并刷新引用栏。
  - 防刷数据源：同一批或 5 秒内新增超过 5 条视为批量导入，整批跳过并清空队列；关闭开关立即清队列与待补全表；失败只记日志不影响后续条目。
  - 空条目：刚建出来还没填标题/DOI 的先记入待补全表（10 分钟有效），补全标题保存触发 `modify` 后再抓。
- **测试**：新增 `tests/auto-fetch.test.mjs` 12 条；`tests/module-registry.test.mjs` 的模块表补 `autoFetch`；`npm test` **408/408**。文档：新增 `docs/api/auto-fetch.md`，同步 `docs/configuration.md`、`docs/api/README.md`、`docs/api/bootstrap-main.md`、`docs/specs/acceptance-checklist.md`、`AGENTS.md`、`docs/INDEX.md`。

### 界面（2026-12-29）：去掉引用与被引底栏的数据源/更新时间/云端同步文案

- **精简底栏**：不再渲染 `.zgp-foot-status`（「数据源 OpenAlex · 更新于 … · 已保存到本地」）与 `.zgp-foot-sync`（「云端同步：此条已上传 / 待上传」）；`syncFootnote()` 方法一并删除；底栏现在只在发生截断时出现 `.zgp-foot-trunc`（保留截断条数与「调大「每侧保存记录上限」 ↗」入口）。
- **异常仍提示**：写盘失败（`entry.persisted === false`）改在工具条下方 `.zgp-stat` 提示行报「写入本地存储失败，重启后会丢失」；`refresh()` 的失败提示不变。
- **测试**：`tests/item-pane-truncation.test.mjs` 更新为「未截断无底栏、无数据源/已保存/云端同步文案」「底栏只剩截断行」；`npm test` **396/396**。

### 界面（2026-12-29）：引用与被引工具条精简 + 刷新按钮并入排序行

- **去掉重复计数**：工具栏状态行不再写「引用 N 条 · 被引 M 条」（下方两个分组头已显示），`paintReferences` 每次重画清空提示行；状态元素保留为 `.zgp-stat` 提示行，默认 `hidden`，只在获取进度或写盘失败时经 `setStatus(ctx, text)` 显示。
- **刷新按钮同行**：`mountReferences` 把排序条 `.zgp-sortbar` 与「获取引用数据 / 重新获取」按钮 `.zgp-refresh` 装进同一个 `.zgp-toolbar`，刷新按钮 `margin-left: auto` 靠右；排序条无记录时隐藏、刷新按钮仍可见。
- **测试**：`tests/pane-sort.test.mjs` 更新工具条结构断言（排序条与刷新按钮同属 toolbar、刷新按钮在排序条之后、提示行隐藏且无计数）与 CSS 断言（`.zgp-toolbar .zgp-refresh` 靠右、`.zgp-stat[hidden]`）；`npm test` **396/396**。

### 界面（2026-12-29）：条目面板「引用与被引」默认 10 条 + 加载更多、新增排序（时间 / 关联度 / 被引数）、去分割线、整体字号缩一号

- **分页加载**（`PAGE_SIZE` `40 → 10`）：每个分组首屏只渲染前 10 项，底部按钮改为「加载更多（剩余 N 条）」，每点一次追加 10 项，按钮始终留在末尾，全部载完自动移除；展开态与同一面板「最多展开一项」的互斥在追加过程中保持不变。
- **排序切换**：工具条下方新增排序条 `.zgp-sortbar`（「时间 / 关联度 / 被引数」三个药丸按钮，`aria-pressed` + `.is-active` 高亮），默认按时间排序；切换只重画列表 `body`，排序条不重建、焦点不丢，分组折叠状态保留。
  - 时间：发表年份从新到旧，缺年份排最后，同年按被引数、原顺序；
  - 关联度：与种子文献的关联度从高到低，口径与图谱窗口种子边一致（`ZoteroGraphSimilarity.seedSimilarity`：共享参考文献 ≥2 篇时在基线 0.45/0.35 上加分），数据取图谱栏同一份本地原始邻域缓存 `oa:raw:v2:<seedId>`，不联网；缓存缺失时退回方向基线（引用 0.45 / 被引 0.35）+ 被引数兜底；
  - 被引数：被引次数从多到少，同数按年份、原顺序。
- **样式**：移除列表项之间 `.zgp-item` 的 `border-top` 分割线；整块条目面板字号整体降一档（根 13→12px，次级文字/徽标/按钮/元信息/页脚 12→11px，空态/错误 12.5→11.5px，详情标题 13→12px，缩略图 SVG 内标签几何字号不变）。
- **测试**：新增 `tests/pane-sort.test.mjs` 4 条（三种排序与非法键回落、分组排序 + 首屏 10 条/逐批加载更多、面板内切换排序按钮的互斥高亮与重排、样式约束）；`tests/pane-collapsible.test.mjs` 分页用例改为 10/批递增至 41 条；`npm test` **396/396**。

### 界面（2026-12-29）：条目面板「引用与被引」改为可折叠列表项，同一面板最多展开一项

- **可折叠 item**（`modules/item-pane.js#renderRow`）：旧的扁平行 `.zgp-row` 改为 `.zgp-item`。折叠态只显示折叠指示 + 文献名（`.zgp-item-head`，`role="button"`，`tabindex="0"`，`aria-expanded`，点击/Enter/空格切换）；展开区 `.zgp-item-body` 默认 `hidden`，包含方向 `→/←` + 作者/年份/期刊/被引数元信息、`互引` / 库内状态 / `重复候选 ×N` 徽标、未收录项的「创建条目」按钮，以及「打开条目/打开网页 ↗」按钮。
- **互斥展开**（`setItemOpen` / `itemScope` / `collapseExpandedItem` / `toggleItem`）：展开状态挂在当前挂载的 `ctx` 上（无 `ctx` 时取列表根节点），展开第二项前先折叠此前已展开的项，跨「引用」「被引」两个分组全局最多一项展开；再次点击当前项可收起为 0 项展开；分页「显示其余 N 条」追加的新项共享同一归属，互斥继续成立；重新渲染列表时清空归属。展开项按面板隔离。
- **保留原有交互**：打开动作从「整行点击」挪到展开区的显式按钮（库内条目显示「打开条目 ↗」，否则「打开网页 ↗」；创建成功并原地更新为库内时同步把文案改为「打开条目 ↗」）；「创建条目」按钮、重复候选徽标、截断底栏、分组折叠、分页加载、键盘操作全部保留。
- **样式**：新 `.zgp-item*` 规则（圆角分组内分隔线、悬停底色、展开项标题加粗底色、展开区左内缩 27px 与标题对齐、底部动作行 tags 左 / 打开按钮右）；移除旧的 `.zgp-row` / `.zgp-main` / `.zgp-title` / `.zgp-open` 等规则；`.zgp-meta` 改自动换行（`overflow-wrap: anywhere`），延续不撑宽面板约束。
- **测试**：新增 `tests/pane-collapsible.test.mjs` 4 条（折叠态只露标题且信息在隐藏展开区、点击/键盘展开与打开动作、同面板互斥展开与收起、面板隔离与分页追加后互斥）；`tests/pane-create-record.test.mjs` 改为点击展开区「打开条目」按钮验证创建后打开；`npm test` **392/392**。
- **文档**：`docs/api/item-pane.md`（`renderRow` 与折叠辅助方法、徽标口径）、`docs/specs/item-pane-sections.md`（栏目列表行为）、`AGENTS.md`、`docs/INDEX.md`、`docs/specs/acceptance-checklist.md`。

### 界面（2026-12-28）：条目面板「关系图谱」改为可交互动态图 + 节点详情

- **去掉底部说明文字**：`modules/item-pane.js` 的 `paintNetwork` 不再渲染节点/边统计、线点图例、更新时间与云端同步页脚（`.zgp-mini-cap` / `.zgp-foot` 在该栏移除；同步页脚仍保留在「引用与被引」栏与设置页），改由选中节点后的详情区承载信息。
- **静态图 → 可交互动态图**（`buildMiniGraphView`）：`svg > g.zgp-viewport > (g.zgp-edge-layer, g.zgp-node-layer)` 分层；节点 `<g data-node-id>` 含圆点 + 透明 `.zgp-hit` 命中区，边 `.zgp-edge` 随节点实时重写；支持节点拖拽（有 `ZoteroGraphForce` 时钉住拖动、邻居实时受力，松手释放并回温 alpha=0.2；无引擎时退化为仅移动节点）、空白拖拽平移、滚轮以指针为中心缩放（0.5–4×）、右下角 `+ / − / ⟲` 按钮、单击选中（高亮+变淡+相连边聚焦）、双击/键盘打开、点空白取消选中。初始坐标先走 `layoutMiniGraph` 确定性初值，再用 `ZoteroGraphForce` 同步预收敛（最多 320 轮，入场不跑 rAF，避免切条目闪半成品）；rAF 只在交互时运行并在容器脱离文档后自停。
- **选中节点后下方显示精简详情**（`.zgp-detail` + `paintNodeDetail`）：固定三块——① 关系徽标（种子文献/本文引用/被引文献）+ 库内徽标，同行右侧行内「打开条目/打开网页 ↗」与 `×`；② 标题（最多两行截断，悬停看全）；③ 单行元信息「第一作者 等 N 人 · 年份 · 被引数 · 期刊」（单行省略，作者全名单、DOI、连接概况折叠进 `title` 悬停提示）；未选中时隐藏且不占位。相比初版去掉了各占一行的作者全名单、DOI、连接概况与整行大按钮。
- **退化路径**：邻域数据取不到时用 `buildFallbackGraph` 拼以种子为中心的星形图（最多 `MINI_NODES=16`，左上角小字条「按引用清单显示」并带悬停原因），交互与详情一致；连两个节点都凑不出时才退回 `buildNetworkSvg` 单列清单。
- **测试**：`tests/item-pane-graph.test.mjs` 42 条（新增选中/双击/缩放/平移/节点拖拽/力导向预收敛与释放/详情渲染与动作/兜底图 7 组用例 + 空白面板回归 1 条：`.zgp-root` 必须 `contain: inline-size`、`.zgp-detail-meta` 禁 `nowrap` + 面板级集成 1 条：无底部说明、详情区默认隐藏、兜底图与缩放按钮齐全 + 指针抓取时机 1 条：单击不抓指针、拖动确认后才抓取 + 详情精简结构 2 条：固定三块与悬停折叠、单作者不写「等 N 人」且无入口不显打开按钮），`tests/helpers/pane-harness.mjs` 增 `loadItemPane({ force: true, globals })` 与 `miniView`；`tests/fixtures/item-pane-svg.json` 的缩略图基线随新结构重生成并 review；`npm test` **388/388**。
- **修复（选中节点后整块面板空白）**：根因不在选中逻辑——`.zgp-detail-meta` 的单行元信息用了 `white-space: nowrap`，在 `item-details`（网格子项，`min-width:auto`）里它的 min-content 等于整行文字宽度（实测 1046px）；选中节点展开详情卡后 `item-details` 从 372px 被撑到 1086px，引用栏 45 行按新宽度重排、总高少 2315px，已被滚到顶部的图谱栏随内容上移，而底部 `--min-scroll-height` 占位让 `scrollHeight` 不变、`scrollTop` 停在旧值，视口落进空白占位区 → 整块条目面板空白（截图现象与复现一致）。修复：`.zgp-detail-meta` 改单行 `-webkit-line-clamp: 1`（正常折行 + 省略号，最小宽度只剩最长单词）；`.zgp-root` 加 `min-width: 0; contain: inline-size`，栏内任何内容都不再影响面板宽度（系统级护栏）。真机（Zotero 10.0.8）热注入两条 CSS 后点节点复验：`item-details`/`#zotero-view-item` 宽 372、引用栏高 6185 不变、图谱栏仍贴顶、选中高亮与详情卡正常显示。文档：`docs/api/item-pane.md`（窄面板第三硬约束）、`docs/specs/item-pane-sections.md`（第四硬约束）。
- **修复（真机点选失效）**：`pointerdown` 时立即 `setPointerCapture` 会让浏览器把随后的 `click` / `dblclick` 改派到抓取元素 `svg`，节点组上的点击监听收不到，表现为点节点没反应、详情不出现。改为只在位移越过 3px 确认拖拽后才抓指针；同时在 `window` 上挂 move/up/cancel 兜底拖动出画布/窗口，销毁时摘除。文档：`docs/api/item-pane.md`、`docs/specs/item-pane-sections.md`、`docs/api/graph-layout.md`、`docs/INDEX.md`、`AGENTS.md`。
- **待做**：真机（Zotero 10）里对深/浅主题下的拖拽、滚轮缩放与详情区视觉效果做一次截图复验。

### 合并（2026-12-28）：云端同步阶段 1–5 合入 main

- `spike/cloud-sync-feasibility` 已快进合入 `main` 并推送（`5ddfa16`）；合入前复跑 `npm test` **377/377**。
- 补齐 2026-12-28 真机全量重传证据：旧机重新开启云端同步，将真实 667 条写成 695 条同步笔记（真实 SQLite 落盘约 245.9s），Web API 读回专用分类 `HNE4LZ6S`（collection 279，version 88184）内 `Total-Results=695`、`unsynced=[]`；新机登录同账号完成 Zotero 数据同步后已看到该分类与同步笔记。证据 `docs/assets/verification/cloud-sync-phase5/real-machine-resync-upload{,2}.json`，探针 `scripts/spikes/cloud-sync/real-machine-resync-upload{,2}.js`。
- 至此原遗留项「两台真实机器经 Zotero 服务器互传」已有真实两机观测（旧机上传→Zotero 服务器→新机拉取分类与笔记）；插件侧在新机完成合并跑完前仍属待复验。

### 新增（2026-12-27）：云端同步阶段 5——故障注入、重试退避与性能加固（分支 `spike/cloud-sync-feasibility`，已于 2026-12-28 合入 main）

- **失败自动重试与指数退避**（`modules/sync.js`）：新增常量 `RETRY_BASE_MS=5000`、`RETRY_MAX_MS=60000`、`RETRY_MAX_ATTEMPTS=5` 与 `_retryDelayFor/_clearRetryTimer/_resetRetry/_isRetryable/_scheduleRetry`；`syncNow` 每次开始清重试定时器，成功 `_resetRetry()`，失败 `_setError` → 仍需启用时排下一次重试 → `_notify()`；默认退避序列 5s→10s→20s→40s→60s（封顶），最多 5 次，耗尽停在 `error` 等手动/下次改动触发；账号更换/未登录/无法定位个人文库/未加载/未启用类错误标记 `nonRetryable` 不重试；`disable/shutdown/未启用 init` 清零重试计数；`getStatus()` 增 `retryAttempt/nextRetryAt`；部分上传失败时 `finally` 的 `_pending` 只保留未完成数量（如 2 条中第 2 条失败则 `pendingUpload=1`），失败轮不再误清 error 或回落 `idle`。
- **设置页重试文案**（`content/preferences.js`）：`error` 态且 `retryAttempt>0` 时状态行显示「同步出错，正在自动重试（第 N 次）」，并补 error 态提示（自动重试说明/手动重试提示）。
- **编解码性能优化**（`modules/sync-format.js`，纯 JS 零宿主不变、输出不变）：`utf8ToBytes` 预分配 `Uint8Array(len*3)` 后 `slice`；`bytesToUtf8` 按 8192 码元分块 `String.fromCharCode.apply`；`b64Encode` 查表直写 `Uint8Array` + 分块 ASCII；`b64Decode` 128 项反查表并严格校验填充/字符/长度；`sha256Hex` 内联 rotate 去闭包。真实 667 条首次全量本地编码 18,173ms → 3,720ms，空轮扫描 10,858ms → 1,534ms。
- **新增单测 9 条**（`npm test` **377/377**）：`tests/sync-retry.test.mjs`（6 条：退避序列与非法参数、失败两次自动恢复、重试耗尽、手动同步重置、账号更换不重试、批量第 2 条失败只补剩余）；`tests/sync-fault-injection.test.mjs`（3 条：专用分类进回收站重建并补写且再同步幂等、未知 `kind`/未知载荷 `v`/普通笔记共存时忽略计数不删不改、120 个 Notifier 事件防抖合批 1 轮拉取）。
- **性能基准脚本**（`scripts/spikes/cloud-sync/perf.mjs`，Node v22.23.4；结果归档 `docs/assets/verification/cloud-sync-phase5/`，口径为本地编排 + 纯 JS 编解码 + 内存 Zotero API 桩，不含 SQLite 写盘与服务器上传）：A 真实 667 条 → 695 条笔记首次全量 3,719.9ms（5.6ms/条）、空轮扫描 1,534ms；B 2,001 条真实体量（667×3 克隆）→ 2,085 条笔记首传 11,806ms、空轮 4,755.3ms、单条 `onLocalChange` 防抖写入含扫描 4,730.3ms；B′ 2,000 条合成小条目编解码优化后首传 2,355.7ms、空轮 365.1ms；C 1,000 个 Notifier 事件排期 3.8ms、合批 1 轮拉取。
- **真机故障注入**（Zotero 10.0.8，userID 3561009；`scripts/spikes/cloud-sync/real-machine-phase5-{faults,cleanup}.js`，5 轮 **48 项检查全过**）：r1 首次上传 3 条；r2 篡改 K1 同步笔记正文 → `corruptCount=1` + 校验失败 warning、本地条目不重传不改、坏笔记不删且保留用户文本；r3 未知 `kind="future-kind"`、未知载荷 `v=99`（sha 自洽）、普通笔记 → `unknownNotes=2`、`corruptCount=2`、三条原样保留、不阻断同步；r4 专用分类 279 移入回收站 → 下一轮重建分类 280（`229D4CYP`）、`uploaded=3`、新笔记 id 全部换新、旧笔记全部 `deleted=true`；r5 monkeypatch `store.createNotes` 前两次抛错 → `retryAttempt 1→2`、实测退避间隔 **5066ms / 10046ms**、第 3 次成功恢复 `idle/error=null/retryAttempt=0/nextRetryAt=0/pendingUpload=0`、K2 唯一有效修订含新记录 `W4100000099` 且 `localItemID 6002` 保留；最终 3 条目 / 3 活笔记、`unknown/corrupt=0`。清理 9 条同步笔记 + 1 条临时普通笔记 + 2 个专用分类、删状态文件；真实 `relations.json` 恢复并逐字节校验一致（17,632,191 bytes、sha256 `4a582e4a6fa7b4f6…`、items 667 / papers 27184）、无 `syncEnabled`/`parent.lock`/`zg-phase5-*` 残留。
- **文档**：`docs/api/sync.md`（重试与退避方法表、`RETRY_*` 常量、`getStatus` 新字段、pending 精度、硬规矩第 7 条、新测试）；`docs/api/sync-format.md`（编解码实现优化与严格校验错误文案）；`docs/configuration.md`（重试常量非偏好）；`docs/troubleshooting.md` §O（自动重试/重试耗尽/部分失败症状行与日志关键字）；`docs/specs/cloud-sync.md`（状态改为阶段 1–5 完成、新增 §4.7 故障注入与性能、阶段 5 已完成与遗留项）；`docs/specs/acceptance-checklist.md`（新增「云端同步（实验性）」条目、测试数 377/377）；`docs/INDEX.md`、`docs/assets/verification/README.md`（`cloud-sync-phase5/`）、`AGENTS.md`（377/377、新测试与探针表）、本文件。
- **遗留（未覆盖）**：两台真实机器经 Zotero 数据同步服务器互相同步的实测（需第二台真实机器或第二 profile 同账号；本轮以真机模拟设备 B + 生产模块覆盖协议与收敛）；真实 SQLite 写盘与服务器上传耗时未计入 §4.7 基准。

### 新增（2026-12-27）：云端同步阶段 4——ADR/API 文档与双设备实测（分支 `spike/cloud-sync-feasibility`，已于 2026-12-28 合入 main）

- **同刻并发决胜修正**（`modules/sync.js`）：`_pullScan` 中本地条目尚未上传（状态里 `rev` 与本地 `updatedAt` 不一致）时，`mergeDecision` 的 `localOpts` 改用本机 `state.deviceId` 与实际投影的 `localSha`（新增 `_projectEntryForSync(entry)`，与 `_buildPlan` 上传计划共用同一投影），不再沿用上次上传者的 `deviceId/sha`；只影响同毫秒并发、本机尚未上传时的决胜。
- **双设备自动化测试**（`tests/sync-dual-device.test.mjs`，6 条）：`tests/helpers/sync-harness.mjs` 新增 `shared` 世界（两台设备共用云端笔记/分类/计数器，各自独立文件系统/偏好/观察者/profile 路径）与 `world` 返回；用例覆盖 A 首传 B 首次只拉不重写、A 更新后 B 合并保留本地匹配（新记录 `missing`、旧修订退回收站）、同时修改按 `updatedAt` 新者胜、同毫秒按 `deviceId` 字典序收敛、双向墓碑与退旧笔记、一端离线恢复后收敛。`npm test` **368/368**。
- **真机双设备实测**（Zotero 10.0.8，userID 3561009；设备 A = 真实插件，设备 B = 探针内模拟设备 `zg-stage4-device-b`，B 复用生产 `sync-format/sync-merge/sync-store` 的扫描/建删笔记/合并/墓碑逻辑；`scripts/spikes/cloud-sync/real-machine-phase4-{dual,diag}.js`）：3 条真实条目 fixture（`S5YYDC3L`/`4XZZSJ3T`/`DL3YNRYV`）跑 7 轮 57 项检查全过——首次全量、B 首次拉取物化、A 更新后 B 合并保留 `localItemID 9101` 与 `stage4-B`、B 更新后 A 经 Notifier **905ms** 自动拉取并保留本地匹配、并发修改按 `updatedAt` 新者胜且双端投影一致、双向删除写墓碑并退旧笔记、A 停用离线期间 B 更新 → A 重新启用后 `syncNow` 合并收敛；最终 A/B 各 1 条目 + 2 墓碑、无 pending、`unknown/corrupt` 为 0。验证后清理全部同步笔记（10 条含回收站）与分类、删状态文件、恢复真实 `relations.json` 并逐字节比对一致（items 667 / papers 27184 / removed 0）。证据归档 `docs/assets/verification/cloud-sync-phase4/`。
- **文档**：新增 `docs/adr/0012-cloud-sync-via-notes.md`（已采纳；选项表与否决项、决策细节、后果与未覆盖项）与 `docs/api/{sync-format,sync-merge,sync-store,sync}.md`（全量接口签名与语义、6 条硬规矩、模块接线）；更新 `docs/api/README.md`（全局对象表/依赖图/裸跑列表）、`docs/architecture.md`（同步层与 §2.3 数据流）、`docs/configuration.md`（`syncDebounceMs` 夹取、状态文件字段与损坏回退）、`docs/troubleshooting.md` §O（数据同步 vs 文件同步、自查顺序、症状表、彻底移除/重置、日志关键字）、`docs/api/graph-ui.md`（`initSyncBadge/renderSyncBadge`）、`docs/api/item-pane.md`（`.zgp-foot-sync`/`syncFootnote`）、`docs/specs/cloud-sync.md`（状态、§4.6 双设备实测、阶段 4/5 完成情况）、`docs/INDEX.md`、`docs/assets/verification/README.md`、`AGENTS.md`（368/368、双设备测试与阶段 4 探针）。
- **仍待做（阶段 5 剩余）**：故障注入中的网络失败重试/退避与真机故障注入演练；首次全量 695 条在真实文库/第二 profile 的创建与上传耗时复测；`docs/specs/acceptance-checklist.md` 补云端同步条目；两台真实机器经 Zotero 服务器互相同步的实测。

### 新增（2026-12-27）：云端同步阶段 3——存储、编排与界面接入（分支 `spike/cloud-sync-feasibility`，已于 2026-12-28 合入 main）

- **`modules/sync-store.js`（`ZoteroGraphSyncStore`）**：同步状态文件 `<ProfD>/zotero-graph-sync-state.json`（`version 1`，`deviceId/userID/libraryID/collectionID/collectionKey/entries/tombstones/lastSyncAt/lastScanAt/lastError`；损坏回退默认并写回，串行写队列）；`ensureCollection()`（先按 `collectionKey`、再按专用分类名找存活、最后新建，返回 `{collection, created, recreated}`）；`scanCollection(colID)`（按 `sha|deviceId|updatedAt|total` 归组条目修订并 `decodeEntry`，单独归组墓碑、未知格式与校验失败并保留 `noteIDs/noteKeys`，过滤回收站笔记）；`createNote/createNotes`（失败回滚已建笔记）、`trashNotes`、`listCollectionNotes`（`DB.columnQueryAsync` 查 `collectionItems`，退回 `reload('childItems')`）；`getLibraryID/getUserID/statePath/makeDeviceId`。
- **`modules/sync.js`（`ZoteroGraphSync`）**：`init/enable/disable/shutdown` 生命周期（默认关闭；开启时校验账号与文库、注册 `Notifier` 观察者、确保专用分类，并在后台启动首轮同步；账号更换或未登录抛中文错误并回滚开关）；`onLocalChange(localKey, deleted)` 由 `relations.js` 在写盘成功后调用，入脏集合、广播并防抖（`syncDebounceMs` 默认 1500ms）上传；`Notifier` 只响应同步分类内笔记的 `add/modify/trash/delete` 并防抖 800ms 拉取；`syncNow()` 串行队列（`ensureCollection → scanCollection → _pullScan → _buildPlan → 分批上传`，每批 30 条落盘+广播+让出主线程）；`_pullScan` 用同步格式的 `mergeDecision` 选远端胜者，条目走 `mergeRemoteEntry`（`write` 更新 `relations` 与状态、`noop` 仅采纳状态、`ignore` 清理旧笔记）、墓碑走 `applyTombstone`（删本地条目、写 `relations.removed`、记墓碑状态），合并后一次 `rel.save()` 并广播 `zotero-graph:relations-changed`；回声抑制 = `_applyingRemote` 标记 + `_buildPlan` 按状态里 `(rev, sha, noteKeys 仍存活)` 判 `same`；校验失败笔记不覆盖不删除（`_corruptNoteIDs` 从退旧清理中排除）并计入 `warning/corruptCount`，未知格式只计 `unknownNotes`；`getSyncCollectionID()` 供总览/身份索引排除；`getStatus()/getEntryStatus()`、`subscribe()` 与 `zotero-graph:sync-status` 通知。
- **接入与 UI**：`bootstrap.js` 加载并 `publish` 4 个同步模块（`syncFormat/syncMerge/syncStore/sync`）、`shutdown` 先调 `ZoteroGraph.shutdownSync()`；`modules/core-registry.js` `NAMES` 增 4 项（不进 `PANEL_REQUIRED`/`WINDOW_REQUIRED`）；`main.js` `init` 末尾 `initSync()` 并新增 `shutdownSync()`；`prefs.js` 增 `extensions.zotero-graph.syncEnabled=false`、`syncDebounceMs=1500`；`modules/relations.js` 的 `saveForItem/markMatched/removeForItem` 写盘成功后 `_notifySync(key, deleted)`；`modules/overview.js` 与 `modules/identity.js` 加 `isSyncExcluded()` 跳过同步分类笔记。
- **设置页「云端同步（实验性）」**（`content/preferences.xhtml|.js`）：开关复选框（不走 XUL `preference` 绑定，由脚本调 `sync.enable()/disable()`）、「立即同步」按钮（启用后才可点，上传中禁用并显示「正在同步…」）、说明文案、多行状态（未启用/已开启空闲/上传中/合并中/出错 + 本地/已上传/已移除/待上传计数 + 上次同步时间 + 同步分类名 + warning/error）、进度条（`上传 done / total 条`）、提示行；脚本从 `Zotero.__zoteroGraph.modules.sync` 取单例，`sync.subscribe(render)` 实时刷新，`render.busy` 防重入。
- **图谱窗口徽标**（`content/graph.xhtml|.js`、`content/style.css`、FTL）：工具栏 `#syncBadge` 药丸（未启用隐藏；上传中/合并中/待上传/空闲/出错各有 `zg-sync-badge-*` 文案；空闲显示「云端同步：已上传 X / Y 条」；`title` 说明专用分类与设置入口）；中英 FTL 各新增 6 个键。
- **条目面板页脚**（`modules/item-pane.js`）：引用与被引 / 关系图谱两个 section 页脚加 `.zgp-foot-sync` 只读行「云端同步：此条已上传 / 待上传（改动会自动写入同步笔记）」，未启用或无记录时不显示。
- **测试**：新增 `tests/helpers/sync-harness.mjs`（内存文件系统 + Zotero 桩，在 `node:vm` 中加载 `sync-format/sync-merge/relations/sync-store/sync`）、`tests/sync-store.test.mjs` 7 条、`tests/sync-orchestrator.test.mjs` 11 条、`tests/sync-exclusion.test.mjs` 4 条；`tests/module-registry.test.mjs` 补 4 个哑对象。`npm test` **362/362**。
- **真机验证（Zotero 10.0.8，userID 3561009，归档 `docs/assets/verification/cloud-sync-phase3/`）**：设置页分组渲染（未启用/已开启两态与文案）、首次全量 3 条笔记、本地修改自动上传新修订并退旧笔记、本地删除写墓碑并退旧笔记、同步笔记进回收站后按 `missing-notes` 补写、按格式模拟远端更新笔记后由 `Notifier` 794ms 内自动拉取合并（保留本地结构、新增远端记录、退旧本机笔记）、模拟远端墓碑 877ms 内删除本地条目并写 `removed`、设置页点击开关「停用→再启用→停用」（停用不删笔记/分类，再启用复用分类与墓碑）、图谱徽标「云端同步：已上传 2 / 2 条」、面板页脚「云端同步：此条已上传」；验证用 3 条最小数据在结束后清理，真实 `relations.json` 恢复并与备份逐字节一致（items 667 / papers 27184 / removed 0），无同步分类/笔记/状态文件与偏好残留。
- **验证观察（非缺陷）**：手工构造的非规范远端载荷（`papers` 缺 `citationCount/url`、`records` 带 `local*`）合并后重投影 `sha` 不同于远端，会补写一次本机规范修订并退掉旧远端笔记再收敛；两台同版本设备互传规范载荷不会触发。设置页状态行已去掉与分类名重复的「（请勿删除或编辑）」后缀。
- **文档**：`docs/specs/cloud-sync.md`（状态改为阶段 3 已完成、§4.5 真机验证、阶段 3 实际落地明细）、`docs/INDEX.md`、`AGENTS.md`（模块/测试表与 362/362）、`docs/configuration.md`（同步偏好与状态文件）、`docs/api/{core-registry,bootstrap-main,relations}.md`、`docs/assets/verification/README.md`。**阶段 4/5（ADR 0012 与 `docs/api/sync-*.md` 等 API 文档、双设备实测、故障注入、性能）待做。**

### 新增（2026-12-27）：云端同步阶段 2——纯逻辑模块与合并（分支 `spike/cloud-sync-feasibility`，未接入插件）

- **`modules/sync-format.js`（`ZoteroGraphSyncFormat`，零 DOM 零 Zotero）**：从 `scripts/spikes/cloud-sync/proto.js` 提升为生产模块——`zgl-sync/1` 笔记格式（首行 `div[data-zgl-*]` + `<pre>` base64，墓碑单 div）、可移植键 `makeKey/parseKey/toLocalKey/isValidKey/isValidDeviceId`、纯 JS utf8/base64/sha256、`projectEntry`（剥 `local*` 与记录内文献元数据，papers 只带被引用元数据；紧凑/展开两种入参投影一致；补上原型漏掉的 `totals/truncated` 可选透传）、`encodeEntry/encodeTombstone/parseNote/decodeEntry`（写入前校验 key/deviceId/载荷版本/updatedAt 与 250,000 字符上限；解码校验载荷版本与结构，未知 kind 返回 `null`）、`mergeDecision`。
- **`modules/sync-merge.js`（`ZoteroGraphSyncMerge`，纯函数）**：`mergeRemoteEntry(localEntry, remoteDecoded, localPapers, opts)` 先按 `(updatedAt, deviceId, sha)` 判胜负（本地胜 `ignore`；远端胜但纯投影与远端载荷逐字符一致时 `noop` 不写，兜住「本地还没记下已同步 sha」的重复写）；`write` 时 `(type, paperId)` 对齐保留本地 `local*`、新记录置 `localLevel='missing'` 与默认值、元数据按「远端 papers > 本地记录 > 本地 papers 表 > 默认值」回退、远端 `local*` 一律不认、未知非本地字段透传，返回 `{changed, winner, action, entry, papers, stats}`；`applyTombstone(localEntry, tombUpdatedAt)` 更新/同刻墓碑删、旧墓碑忽略、无本地条目忽略；不改入参。
- **单测**：`tests/sync-format.test.mjs` 15 条（迁移原 spike 9 条 + 键/投影形状/版本/坏结构/上限/未知 kind 6 条）、`tests/sync-merge.test.mjs` 15 条（远端更新、旧远端忽略、同刻决胜、echo/noop、墓碑、`local*` 保留与防注入、元数据回退、入参不变、幂等与重投影逐字符一致、双端收敛、坏入参、缺依赖）；删除 `tests/cloud-sync-spike.test.mjs`。`npm test` **340/340**。
- **真实数据复检**：`scripts/spikes/cloud-sync/analyze.mjs` 改在 `node:vm` 裸上下文加载生产模块并对真实 667 条（39,015 记录）复跑——投影 695 条笔记（17,438,104 JSON 字符；最大单片 100,312 字符）、往返 667/667、与 node:crypto/Buffer 667/667 一致、`local*` 漏进载荷 0、自回声 667/667 零改写；模拟远端更新 667/667（保留本地匹配字段 38,352 个、元数据刷新 664、新记录置 missing 667、被删记录消失 663、`totals/truncated` 保留 655、重投影逐字符一致 667/667）；墓碑新删/旧忽略各 667/667；判定 9 场景全过。报告归档 `docs/assets/verification/cloud-sync-phase2/format-report.json`。
- **文档**：`docs/specs/cloud-sync.md`（状态改为阶段 2 已完成、补载荷 JSON 字段与 §4.4 复检、阶段 2 落地明细）、`docs/INDEX.md`、`AGENTS.md`、`docs/assets/verification/README.md`。**尚未接入 `bootstrap.js`/`core-registry.js`（阶段 3）**。

### 验证（2026-12-27）：云端同步可行性（分支 `spike/cloud-sync-feasibility`，已于 2026-12-28 合入 main）

- **调研结论**：插件自定义数据只能借道 Zotero 官方数据同步——个人文库专用分类里的独立笔记（无自定义对象类型/插件 KV；文件同步只认附件；WorkBuddy 云服务与 `chrome://` 插件源/登录态不兼容）。只同步 `relations.items` + 被引 `papers` + `removed` 墓碑，剥掉 `local*` 本地字段（现有数据 194,001 个）；缓存与偏好不同步。
- **方案**：`zgl-sync/1` 笔记（base64 JSON + sha256 + 分片，单片 ≤100,000 字符，带 key/rev/device/part 属性，首行标题「ZGL 同步数据 · <key> · i/n」）；只增不改的修订笔记（新建 + 退旧，规避 Zotero 对象级冲突弹窗）；墓碑 `kind=tomb`；拉取走 `Notifier` 观察 item 事件 + 扫分类；合并按 `(updatedAt, tombstone, deviceId, sha)` 决胜，两端收敛。详见 `docs/specs/cloud-sync.md`。
- **新增（仅验证用，未被插件加载）**：`scripts/spikes/cloud-sync/proto.js`（纯 JS 格式/分片/合并原型）、`analyze.mjs`（真实数据体检）、`real-machine-{env,probe,restore,bignote}.js`（Zotero 真机探针）；`tests/cloud-sync-spike.test.mjs`（9 条）；结果归档 `docs/assets/verification/cloud-sync-spike/`。
- **真机（Zotero 10.0.8，userID 3561009，我的文库）**：专用分类 + 3 条笔记（8,312 / 100,000 / 40,800 字符 base64）创建 402ms、入库重读逐字符一致、标题正确；上传 1.91s（version 87980，3 条 `synced=true`，无错误）；原地修改 1.25s 升版 87980→87981；`skipAutoSync` 保存的 `modify` 事件可被观察者识别（模拟远端写库）；笔记均 `isNote() && !isRegularItem()`、分类子项只有笔记；回收站 + 同步 2.71s（`deleted/synced=true`）、清空 + 同步 1.55s 后无残留。另建 100,307 字符单条笔记上传 2.26s 后用 Web API `GET /users/3561009/items/<key>` 回读：`exact=true`（serverLen=sentLen=100307），随后清理。
- **真实数据（667 条目 / 39,015 记录 / 17.63MB）**：投影 695 条笔记（639 单分片 + 28 两分片，最大单片 HTML 100,312 字符），往返 667/667，纯 JS sha256/base64 与 `node:crypto`/`Buffer` 667/667 一致，全量编码 12.8s（均摊 ≈19ms/条）；9 个合并场景 + 200 组随机副本对称收敛全过。
- **环境发现**：本机 WebDAV 文件同步不可达（`nas.home.xyz:5005` 返回 403）时启动同步长期停在「正在同步文件」，`Runner.stop()` 无效，数据同步早已完成但 `Runner.sync()` 被串行队列堵住。探针临时 `Zotero.Prefs.set('sync.storage.enabled', false)` 跳过（结束 `clear` 恢复，已确认 prefs.js 无残留）。**实现约定**：写路径不等 `Runner.sync()`，靠 Zotero 保存后自动同步与 `Notifier`；状态以条目 `version/synced` 为准。
- **测试**：`npm test` **319/319**。文档：`docs/specs/cloud-sync.md`（新增）、`docs/INDEX.md`、`AGENTS.md`、`docs/assets/verification/README.md`。

### 修复（2026-12-25）：体验走查 P2 六项

- **#11 条目面板页脚拆两行，截断给动作入口**（`modules/item-pane.js`）：`.zgp-foot` 拆成 `.zgp-foot-status`（只写「数据源 OpenAlex · 更新于 … · 已保存到本地」）与 `.zgp-foot-trunc`（仅截断时出现：「已截断 N 条：数据源返回 引用 a · 被引 b，上限 …」+「调大「每侧保存记录上限」 ↗」按钮）；按钮走 `openPreferencesPane('zotero-graph-prefs')` → `Zotero.Utilities.Internal.openPreferences()` 直达设置页对应项（`bootstrap.js` 为面板补注册 `id`）。页脚字号 12px，行高 1.55。
- **#12「重复候选 ×N」悬停改人话**（`item-pane.js`）：`title` 改为「库里可能有 N 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇」，不再暴露 `itemID` 与内部术语。
- **#13 总览/重排按钮改名，消歧义**（`locale/*.ftl`、`content/graph.xhtml`、`graph.js`）：总览「重新统计」→「重算覆盖」（EN Recompute coverage），全局「重新布局」→「重排」（状态栏「已重排 · …」，`R` 与帮助文案、预算提示同步）；`resetBtn` 补 `title`「按当前布局重新排布节点并解除固定（R）」。
- **#14 时间轴关键标注贴年份柱竖落 + 24 字放宽**（`modules/layout-modes.js`、`graph.js`、`style.css`）：`tlKeyChars` 18→24；`_timelineCalloutSlots()` 改为按年份升序放入——每条标注只放在自己年份柱正上方（贴边年份为不出绘图区向里收），与本行已放标签不重叠（间距 ≥ `tlKeyGap`）就留在第 0 行，放不下才逐行往上叠（同年/相邻年份挤在一处时是竖排，**不做横向扇形搬位**）；标题按词边界收尾，词边界早于 `70%` 长度时按字符硬截（避免「Stability and…」）；绘制层每条标注加 `.zg-tl-label-bg` 纸底色块，`.zg-tl-leaders` 整层压在 `.zg-tl-labels` 之下，竖直引线穿过上方叠排标签时被纸底遮住；导出 SVG 同步刻度/轴注 12px 规则。
- **#15 总览重要提醒改为常驻行，不再只靠 6 秒 toast**（`content/graph.xhtml`、`graph.js#updateCoverage`、`style.css`、FTL、测试）：头部 `.zg-top` 工具栏下方新增 `#overviewWarn`（`⚠ 已截断 N 篇 · 身份冲突 M 条`，`--zg-warn-bg`，行尾「查看统计详情」按钮展开 `#overviewDetail`），无警示整行 `hidden` 不占高度，切出总览自动收起；完整句子仍留档 `#overviewDetailLines`；`updateCoverage` 不再弹 `overview-*` toast（toast 仅剩力导向预算 `force-budget`）。新增 FTL 键 `zg-overview-warn-{truncated,conflicts,no-center,more}`。
- **#16 小字档统一抬到 12px 起**（`style.css`、`item-pane.js`）：`--zg-fs-xs` 11.5→12px（徽标、元信息、图例、帮助、缩放读数、覆盖详情等），时间轴刻度与轴注 11→12px，条目面板内联样式元信息/徽标/图例/页脚/链接按钮/行尾「↗ 打开」全部 12px；缩略图 SVG 内节点标签保留 10.5/11.5px（几何按 1:1 实测标定，不动）。
- **测试**：`overview-force-budget` 重写覆盖警示行用例并补 DOM/入口守护；`layout-modes` 补同年标注贴柱叠行（行号 0..3、x 都等于年份柱、行距 = 行高）与早空格标题不砍短、标注中心 = 夹取后年份柱；`item-pane-truncation` 改按子节点聚合文本并补页脚拆分/跳设置用例；`conflict-visible` 改人话 tooltip 断言；`npm test` **310/310**。
- **真机（Zotero 10.0.6）**：总览警示行显示「已截断 3619 篇 · 身份冲突 37 条」、无 `overview-*` toast、点「查看统计详情」展开明细；按钮文案「重算覆盖」「重排」；时间轴 12 条标注（6 行，右端 2018–2024 的 6 条叠成一列、其余贴各自年份柱）标签框重叠 0 对、最长 24 字（如 `Stability and transpare…`）、刻度/轴注 12px；条目面板页脚两行、点链接打开 `chrome://zotero/content/preferences/preferences.xhtml`、徽标 tooltip 为人话、各小字档实测 12px；截图 `build/verify/p2-overview-warn.png`、`p2-timeline-callouts.png`、`p2-item-pane-foot.png`（改回贴柱排布后另存 `p2-timeline-anchored.png`）。
- **文档同步**：`docs/api/graph-ui.md`、`docs/api/item-pane.md`、`docs/specs/library-overview.md`、`docs/specs/visual-language.md`、`docs/specs/graph-canvas.md`、`docs/specs/graph-performance.md`、`docs/specs/layout-modes.md`、`docs/specs/item-pane-sections.md`、`docs/configuration.md`、`docs/api/layout-modes.md`、`AGENTS.md`。
- **#14 改回原因**：初版把同年标注在同行向两侧扇形摊开（最远挪 300+px），12 条里 6 条被搬到离自己年份柱很远的位置，引线斜穿整张图、互相交叉，真机看图反而比旧版更乱（用户反馈「时间轴视图更乱了」）。改为贴柱竖落：标注带从 3 行涨到 6 行（右端 2018–2024 的 6 条同列叠放），但每条标注都在自己年份正上方、引线竖直不交叉；`fitView` 受宽度约束（`k = min(1, 800/1136, 600/626) = 0.704`），布局变高不会让画布缩小。

### 修复（2026-12-25）：设置页空白（首选项面板打不开）

- **现象**：设置 → Zotero Graph Links 左侧目录项在，右侧整页空白。
- **根因**：`content/preferences.xhtml` 首行带 `<?xml version="1.0"?>`。Zotero 的 `Zotero.PreferencePanes.register()` 固定按 `defaultXUL: true` 加载，`MozXULElement.parseXULToFragment()` 会把整段片段包进 `<box>…</box>` 再按 XML 解析；XML 声明只能出现在文档最开头，包进元素内部直接 parsererror，`_loadPane()` 中断，面板一个节点都插不进去。
- **修复**：去掉 XML 声明；面板改为 4 个 `groupbox` 分组（数据源 / 图谱范围 / 连线与共被引 / 缓存与记录），每行 `hbox + html:label + 控件`，下拉改 XUL `menulist`（`native="true"`），说明文字用 `description`；保留全部 10 个 `preference` 键，上限项仍写「每侧保存记录上限：引用 / 被引」。顺手把 `prefs.js` 注释里的「施引」改「被引」。
- **测试**：`tests/xhtml-wellformed.test.mjs` 新增 3 条守护——面板片段不得含处理指令（`<?…?>`）、`preference` 键必须在 `prefs.js` 有默认值、`for/control` 指向存在的 id 且 id 不重复；`npm test` **306/306**。
- **真机（Zotero 10.0.6）**：4 组全部渲染，默认值正确绑定（OpenAlex / 当前文献库 / 400 / 300 / 2 / 240 / 20 / 14 / 300）；缓存有效期改 21 落盘为整数、改回 14 生效；数据源切 Semantic Scholar 落盘为字符串、切回 OpenAlex 生效。

### 修复（2026-12-24）：体验走查 P1 七项

- **Tab 归还焦点遍历**：`content/graph.js#onGraphKeyDown` 不再拦截 `Tab`，焦点落在 `input/select/textarea/button/a/summary` 或可编辑元素上时全部快捷键让给控件；新增 `N` / `P`（`cycleSelectedNode(dir)`）按布局节点顺序循环选中并居中，替代原先 Tab 的轮选。帮助面板快捷键行改为「N / P 切换节点 · R 重新布局并解除固定 · Tab 在控件间移动焦点」。
- **术语统一为「引用 / 被引」**：条目面板分组头「本文引用的文献（→ 引用）」「被引文献（← 被引）」、行方向标题「本文引用了这篇文献 / 这篇文献引用了本文」、缩略图谱图例「蓝 引用 · 紫 被引 · 灰 邻居互引」、进度/空态/摘要「引用 N · 被引 M」、`locale/*/zotero-graph.ftl` 的 `zg-detail-records` 均改同一套说法，不再出现「施引」「本文引用它」「它引用本文」；`tests/fixtures/item-pane-svg.json` 重生成。
- **总览阈值与时间轴纵轴有解释**：种子视图滑块标签「关联度 ≥」、总览改「连线强度 ≥」（`filterThresholdMeta(overview)` 按视图切 `#minSimName` 文案与 `title` 提示，种子解释关联度定义，总览说明引用/共被引/文献耦合三类记录算出的连线强度且库内引用恒 100%）；时间轴布局新增 `timeline.caption` 坐标，`paintTimelineChart` 在年份刻度下方画一行 `.zg-tl-axis-note`「纵轴：同一年从下往上堆，每点 1 篇，堆得越高该年文献越多」，未知年份面板随之下移（`tlAxisNoteGap/tlAxisNoteH`）。
- **设置页中文化 + 名称对齐**：`content/preferences.xhtml` 全部 12 项说明、分组与控件文案改为中文（偏好键不变），上限项改「每侧保存记录上限：引用 / 被引」，与条目面板底栏提示同名。
- **报错与详情去技术细节**：`reportError(message, technical)` 界面只写用户能照做的中文（`message || '界面出了点小故障，关掉这个窗口重新打开即可'`），模块名、DOM id、异常原文一律 `Zotero.debug` 留日志；新增 `friendlyErrorText(error, fallback)` 过滤 `undefined/null/Cannot see/类型异常/文件路径` 类原文；`buildDetailMore` 移除「节点半径」「节点透明度」绘制参数；总览状态栏去掉毫秒（`zg-overview-status` 不再带 `$ms`），力导向预算提示 toast 也去掉 `ms` 与「毫秒级」；`applyLabels` 缺文案时不再把 locale 路径写进状态栏。
- **布局参数默认收起**：工具栏「布局参数」按钮（`#forcesToggle`，`aria-expanded`，展开后变「收起布局参数」）控制 `#forcePanel`；三个滑块标签改为效果说明「节点斥力（数值越大节点越分散）」「连线引力（数值越大相连文献越靠拢）」「连线理想长度（数值越大相连文献离得越远）」，值紧跟标签显示；与筛选同处 `.zg-top`，不再占独立网格行；确定性布局下按钮与面板一起隐藏。
- **README 重写**：按 0.6.0 现状说明四个入口（含全库总览）、三种布局、显示规则（边数阈值与提示条、标签预算）、术语表（引用/被引/关联度/连线强度/覆盖状态）、数据来源与本地存储、设置入口（指向 `prefs.js` 与设置页，不再罗列过期默认值）、安装与限制；删去「当前版本 0.1.0」与过期测试条数。
- 测试：`graph-helpers` 补 `onGraphKeyDown`（Tab 不拦截、N/P 轮选居中、控件内不抢键）、`filterThresholdMeta`、`friendlyErrorText`、`applyForcePanelUi`；`layout-modes` 补时间轴 caption 坐标与未知年份面板下移；条目面板相关断言改新术语并重生成 SVG 基线；`npm test` **303/303**。文档同步：`docs/specs/graph-canvas.md`、`docs/specs/visual-language.md`、`docs/specs/layout-modes.md`、`docs/specs/item-pane-sections.md`、`docs/specs/library-overview.md`、`docs/specs/item-context-menu.md`、`docs/specs/acceptance-checklist.md`、`docs/api/graph-ui.md`、`docs/api/item-pane.md`、`docs/configuration.md`。

### 修复（2026-12-24）：体验走查三个 P0

- **首次出图无连线却报「399 条边」**：边数超阈值时在画布顶部显示提示条「连线已隐藏：共 N 条，超过阈值 M 条」+「显示连线」按钮（`#edgeNotice` / `updateEdgeNotice()` / `edgeNoticeFor()`，仅非时间轴、有边且被阈值隐藏时出现；错误横幅出现时让位）；状态栏统一走 `graphSummary()`，隐藏连线时追加「（连线已隐藏）」。新增 FTL 键 `zg-edges-hidden-notice` / `zg-edges-show-action`。
- **标签 20 字硬截断、全量绘制、无避让**：`shortLabel()` 放宽到 28 字并按词边界截断（中文无空格硬截）；节点标签补纸底描边（`paint-order: stroke` + `--zg-stroke-scale` 反向缩放）；新增 `labelBudget()` / `pickLabeledNodes()` / `refreshLabelVisibility()`，按缩放档位限量显示（种子视图 30/14/8/4，总览 40/16/8/4），种子/中心置顶、总览按度数排序、孤立点不占名额，选中与悬停节点始终显示；`applyLabelScale` / `selectNode` / 节点悬停 / 渲染收尾四处刷新。导出 SVG 同步内联标签描边与隐藏类。
- **总览大图缩略标签噪点**：复用同一套预算机制，600 节点 22% 视图常显 4 条；悬停任意节点临时显示标签（`state.labelHoverId`；用冒泡的 `mouseover`/`mouseout` 监听，SVG `<g>` 上的 `mouseenter` 在真机不触发）。
- **真机复核补两处**：`.zg-node text` 去掉 CSS 里写死的 `font-size: 11px`（样式表规则盖过 SVG 属性，低缩放时 11/k 字号失效、标签缩成 3px 看不见）；导出 SVG 同步补标签纸底描边与隐藏类。
- 测试：`tests/graph-helpers.test.mjs` 补 5 条（`shortLabel` / `nodeLabel` / `labelBudget` / `pickLabeledNodes` / `graphSummary`），`tests/edge-threshold.test.mjs` 补 1 条（`edgeNoticeFor`）；`npm test` **298/298**。
- 文档同步：`docs/specs/graph-canvas.md`、`docs/specs/visual-language.md`。

数据持久化与去重加固：按 P0（导入查重、索引冲突）→ P1（relations v2、cache 并发、截断可见）落地。
无界面重构，原有功能与视觉风格不变。

### 重构（2026-12-24）

按 Fowler 方法论做行为不变的 A+B 级重构（`node --check` + `npm test` 292/292 每步通过后单独提交）：

- **低风险清理（阶段 A）**：删除未使用的 `ZoteroGraphSimMin/SimMax` 常量与 `overview.build` 重复 JSDoc；`item-pane.createRecord` 直接复用 `Identity.paperFromRecord` 去掉重复元数据拼装；`graph.js` 提取 `webUrlOf()` 统一节点网页地址拼接。
- **长函数拆分（阶段 B）**：`layout-modes` 的 `radial()`/`timeline()` 拆为排序、螺旋铺点、孤立环、年份轴几何、标注错行、已知/未知年份落点（重构前后布局 JSON 逐字节一致）；`item-pane` 的 `renderRow()`/`createRecord()`/`buildMiniGraphSvg()` 拆为状态徽标、创建按钮、行激活、导入、补丁、落盘提交、度数统计、边层、节点层；`graph.js` 的 `init()`/`build()`/`render()`/`buildEdgeLayers()` 拆为工具栏绑定、自动生成调度、数据源选择、多种子/单种子解析、元数据回填、本地匹配、`finishRender()`、`createEdgeLayers()`、`buildPreviewEdges()`；`identity.importPaper()` 拆出 `createItem()`/`paperUrl()`/`creatorsFromAuthors()`；`overview._similarityEdges()` 拆出 `_similarityViews()`/`_pairSimilarity()`/`_trimSimilarityEdges()`。
- 文档同步：`docs/api/graph-ui.md`、`docs/api/item-pane.md`、`docs/api/identity.md`、`docs/api/layout-modes.md`、`docs/api/overview.md`。

### 功能（2026-12-24）

- **条目面板未收录文献一键「创建条目」**（`modules/item-pane.js`、`modules/identity.js`、`modules/relations.js`、`tests/`）：
  - 「引用与施引」列表里仅 `未收录`（`localLevel=missing`）行在徽标旁显示「创建条目」按钮；`库内` / `疑似库内` 行不显示（点行即可打开已有条目）。
  - 点击后按记录的标题/作者/年份/期刊/DOI/URL 在当前条目所在库创建 `journalArticle`：`Identity.paperFromRecord` 把扁平记录转成 paper 形状，`Identity.importPaper(paper, win, { silent: true, libraryID })` 静默创建、不弹确认框；库内已有精确命中（DOI/标题）时直接复用已有条目，不新建重复条目。新建条目打 `zotero-graph-import` 标签。
  - 创建成功后原地把该行与同 `paperId` 的另一侧行更新为绿色 `库内` 徽标、隐藏按钮，记录 `localLevel/localItemID/localLibraryID/localReason` 同步更新，`Relations.markMatched` 落盘并通知关系图谱栏刷新；失效本地索引缓存；之后整行点击直接打开新建条目。失败时按钮变「创建失败，重试」并保留未收录状态。
  - 测试：新增 `tests/pane-create-record.test.mjs`（3 条：仅未收录行有按钮、点击静默创建并双行更新+落盘+行点击打开新条目、失败可重试）；`tests/identity-dedup.test.mjs` 补 3 条（`paperFromRecord` 转换、silent 创建尊重 libraryID 且不弹框、silent 复用已有条目不弹框不切换选中）；`tests/relations-persist.test.mjs` 补 1 条（`markMatched` 同时更新引用/施引记录并落盘）；`npm test` **292/292**。文档同步 `docs/api/item-pane.md`、`docs/api/identity.md`、`docs/api/relations.md`、`docs/specs/item-pane-sections.md`、`AGENTS.md`。

### 功能（2026-12-22）

- **属性边数阈值：边多时默认隐藏全部连线，边少时默认显示，可配置**（`content/graph.js`、`content/graph.xhtml`、`prefs.js`、`content/preferences.xhtml`、`locale/`）：
  - 新增首选项 `extensions.zotero-graph.edgeCountThreshold`（默认 **240**，设置面板可改，每次 `render` 实时读取）：图里边数 ≤ 阈值默认显示全部连线，> 阈值默认隐藏全部连线。默认值依据 Gecko 软件光栅实测：2937 边约 130ms/帧（≈6fps），≤240 边预览约 31ms/帧（贴空 rAF 上限 33.6fps），240 与现有 `ZoteroGraphEdgeLodMax` 同档；可在 100–500+ 按硬件调整（见 `docs/configuration.md` §7、`docs/specs/graph-performance.md` §19）。
  - 工具栏新增「显示连线」复选框（`#showEdgesToggle`）：手动强制显示/隐藏全部连线；只原地重写已有边层 path 的 `d`（`setEdgesVisible`），不调用 `render()`、不重排、不动视图/选中、不打断力循环；筛选/换布局保持手动选择，新建图/重新统计回到阈值默认；时间轴（不画边）与 0 边图禁用；`title` 提示当前边数与阈值，切换后状态栏回显条数。
  - 隐藏态保留既有交互：总览悬停/选中仍显示焦点邻边，种子图选中仍显示路径高亮；大种子图连续手势的抽样预览边在隐藏态写空，不会重新冒出；`paintEdges()` 在总览显示时写全部三类边，隐藏时仍走焦点邻边。
  - 测试新增 `tests/edge-threshold.test.mjs`（6 条：边界/手动优先/非法阈值/时间轴/无边/图层隐藏显示/预览边清空/切换不 render 不动布局选中）；`npm test` **285/285**。文档同步 `docs/configuration.md`、`docs/specs/graph-performance.md` §19、`docs/specs/library-overview.md`、`docs/api/graph-ui.md`、`AGENTS.md`。

### 修复（2026-12-22）

- **总览提醒移出工具栏改为自动消失 toast；连续调参不再误报力导向未收敛**（`content/graph.js`、`content/graph.xhtml`、`content/style.css`、`locale/`）：
  - 现场：调过力参数后顶部仍常驻一条「力导向跑了 3016ms（882 轮）还没收敛…」与身份冲突提醒，压在工具栏里占一整行。
  - 根因：`reheat()` 只在循环停下（`state.timer == null`）时重置 `layoutBudgetStart`；拖滑块时 `input` 连续调用 `reheat(0.9)` 把 alpha 反复托高，但定时器一直在跑，预算却从旧起点照扣，3s 到点即判「跑了 882 轮没收敛」。另外 `#overviewLines` 警示行放在 `.zg-toolbar` 内，通知与操作栏混在一起。
  - 修复：`reheat()` 每次调用都重置 `state.layoutBudgetStart` 与本轮迭代基线 `state.layoutBudgetIterStart`（循环运行中也重置），停止调参后从最后一次调参重新计 3s；截停提示只报本轮轮数。删除工具栏 `#overviewLines`，新增右下角 `#toastHost` 与 `showToast` / `dismissToast` / `clearToasts`：截断、身份冲突、无骨架和预算截停都变为 toast，默认 6s 自动消失、可点 × 立即关闭，同 key 原地更新不堆叠；统计详情 `#overviewDetailLines` 保留同文留档；`render` 重排前收起旧的 `force-budget` toast。文案同步（`zg-toast-close`、预算提示改为可点「重新布局」/调力参数继续）。
  - 测试：`tests/overview-force-budget.test.mjs` 扩到 6 条（新增循环运行中连续 reheat 重置起点、toast 6s 自动消失/关闭按钮、`updateCoverage` 走 toast 并留档详情、按前缀清理不误伤预算提示），`npm test` **279/279**。文档：`docs/specs/library-overview.md`、`docs/specs/graph-performance.md`、`docs/api/graph-ui.md`、`AGENTS.md`。
  - 现场：覆盖面板堆了 20 多条「力导向跑了 5836ms (86 轮) 还没收敛…」到 14000ms (124 轮)，ms 逐条递增。
  - 根因：`startForceLoop` 把 `cutByBudget` 声明在 tick 闭包外，一旦超预算置为 `true` 就永久为真；之后 `wakeNodeDrag`/`reheat` 重新拉起同一个 tick 时仍判为已截停，一帧即停并再追加一行提示。且 `startedAt` 只在首次 `startForceLoop` 时取，续算立刻满足 `Date.now() - startedAt > budgetMs`。`appendOverviewLine` 只追加不去重，提示越拖越多（拖动中每次指针移动唤醒一次，就追加一行）。
  - 修复：`cutByBudget` 改为每帧按 `state.layoutBudgetStart` 现算的局部常量；新增 `state.layoutBudgetStart`，`reheat`/`wakeNodeDrag`/`finishNodeDrag` 在循环停下后重新拉起 rAF 时重置起点（`finishNodeDrag` 松手即重置，拖动时长不计入冷却预算）；`appendOverviewLine(text, className, key)` 支持按 `[data-overview-line="key"]` 就地更新，预算提示传 `'force-budget'` 只留一行，无 key 保持追加语义。
  - 测试：新增 `tests/overview-force-budget.test.mjs` 3 条（截停后调参续算重置计时并继续推进、同 key 只更新一行；拖拽期间不截停且松手获新预算；`appendOverviewLine` 去重与追加语义），`npm test` **276/276**。文档：`docs/api/graph-ui.md`、`docs/specs/graph-performance.md`、`AGENTS.md`。
- **总览在「整个范围都无记录」时不再只留一块空画布**（`content/graph.js`、`content/graph.xhtml`、`content/style.css`、`locale/`）：
  - 现场：分类「control」79 篇条目在 `zotero-graph-relations.json` 中一条记录都没有，默认 `hideUnfetched` 把 79 个无记录节点全隐藏 → 画布全黑，覆盖栏显示 `显示 0 / 79 篇 · 有记录 0 · 已隐藏无记录 79`（部署与缓存均正常：profile 里的 xpi 与 `build/zotero-graph-0.6.0.xpi` 哈希一致、版本 0.6.0，关系文件 662 条有记录条目）。
  - 画布空态：新增纯判断 `overviewEmptyKind(graph)`（`'unfetched'` / `'filtered'` / `null`）与 `drawOverviewEmpty(graph)`；全范围无记录时画布中央写「当前范围 N 篇都没有引用记录，无记录节点已隐藏 H 个」+ 下一步（先生成一次文献图谱 / 勾选显示无记录 / 切到整个库）；筛选筛空写「当前筛选条件下没有可显示的节点」，不再误报成全无记录。
  - 工具栏新增「显示无记录」复选框（`#overviewShowUnfetched`，状态 `state.showUnfetched`，默认不勾）：勾上后 `buildOverview` 传 `hideUnfetched: false`，无记录条目按空心点线圆画出来，覆盖栏恢复「有记录 / 无记录」计数；切换即重建，不必关窗。
  - 测试：`tests/overview.test.mjs` 新增「全隐藏返回空图、计数如实报出 + 勾选显示后恢复」（1 条）；`tests/graph-helpers.test.mjs` 新增 `overviewEmptyKind`（1 条）；`npm test` **273/273**。文档：`docs/specs/library-overview.md`、`docs/api/graph-ui.md`、`AGENTS.md`。

### 重构（2026-12-21）

重构部分不改变行为（每步 `node --check` + `npm test` 通过后单独提交），`npm test` **265 → 270/270**；真机事件回归中另发现并修复一处拖拽缺陷，测试增至 **271/271**：

- **修：放射状布局拖节点把坐标写成 NaN**（`content/graph.js#moveNode`）：`moveNode` 直接读 `layout.config.marginX/marginY`，而放射状等确定性布局的 `config` 只有 `alphaMin/quietRounds`，`undefined + 占位` 得 `NaN`，拖动后节点圆点与标签整个消失。改为先把 `layout.config` 并到 `ZoteroGraphForce.DEFAULTS` 再取几何参数；`tests/graph-node-style.test.mjs` 新增回归用例（`npm test` **271/271**）。

- **图谱窗口 `content/graph.js`**：偏好键统一走 `ZoteroGraphPrefPrefix` 常量、年份上限哨兵 `ZoteroGraphYearMax`；新增纯方法 `seedSimilarityMap(graph)` / `nodeTooltip(node, sim, {isOverview, chartMode})` / `makeNodeCircle(radius, style, opacity, level, dashArray)` / `filterGraph(source, opts)`；`render` 拆为 `buildEdgeLayers` / `buildNodeElements` / `startForceLoop`；`bindGraphEvents` 拆为 `beginCanvasDrag` / `onCanvasPointerMove` / `onCanvasPointerUp` / `onCanvasWheel` / `onGraphKeyDown` 五个处理器；`showDetail` 拆出 `buildDetailBadges` / `buildDetailStats` / `buildDetailMore`。
- **共用样式模块 `modules/graph-style.js`**：抽出 `ZoteroGraphStyle`（`NODE_RADIUS=10`、`OPACITY_FLOOR=0.25`、`SIM_MIN=0.35`、`SIM_MAX=0.85`、`nodeRadius()`、`opacityFromSim(sim)`），图谱窗口与 `offline/{graph-template,demo}.html` 共用同一份半径/透明度公式；`bootstrap.js` 加载并发布、`core-registry.js` 登记为窗口必需模块（`style`）。
- **数据与布局模块**：`overview.build` 拆为 `_collectNodes` / `_buildCiteEdges` / `_similarityEdges` / `_truncateGraph` / `_hideUnfetched`；`layout-modes.timeline` 拆出 `_timelineBuckets` / `_timelineKeys` / `_timelineNode` / `_timelineTicks`；`identity._matchUncached` 拆为精确 ID 匹配（`_matchByExternalId`）与标题匹配（`_matchByTitleIndexed` / `_matchByTitleScan`）；`item-pane.buildNetworkSvg` 拆出 `_networkNodeGroup` / `_networkSeedGroup`。
- **测试与文档**：新增 `tests/graph-style.test.mjs`（2 条）与 `tests/graph-helpers.test.mjs`（4 条，`seedSimilarityMap` / `nodeTooltip` / `filterGraph`）；相关 vm 测试按依赖顺序补加载 `graph-style.js`，`tests/module-registry.test.mjs` 补 `style` 桩；新增 `docs/api/graph-style.md`，同步 `AGENTS.md` 与 `docs/api/{README,graph-ui,overview,layout-modes,identity,item-pane}.md`。真机冒烟（Zotero 10.0.6，`build/probe-refactor-smoke.js`）：窗口与插件作用域共享同一 `ZoteroGraphStyle` 实例、方法齐全、半径 10、`filterGraph` 与筛选前一致、详情面板 `.zg-detail-more` 正常产出。

### 修复（2026-12-20）

- **大种子图不再贴边 + 缩放 LOD 不再出现“幽灵边”**（`modules/force-layout.js`、`content/graph.js`）：
  - 新增 `ZoteroGraphForce.LARGE_DEFAULTS = { gravity: 0.01, chargeFactor: 0.002 }` 与 `LARGE_MIN_NODES = 100`：种子图节点数 ≥100 时 `makeLayout` 覆盖 `spec.config`，默认 60 节点档与黄金轨迹不变；新增 `centerPositions(positions, width, height)`，从放射状/时间轴切回力导向时把续算坐标平移到力场中心（只平移不缩放）。真实 221 节点种子图（DOI `10.1016/j.jmsy.2023.05.026`）：新开贴边 6 → **0**，时间轴/放射状续算 61 → **0**，团 863×819（占框 56%/71%）。
  - `.zg-edge-preview` 的 `d` 不再在 `render` 时烘焙（当时节点还是螺旋初值，收敛后停在旧坐标）：`render` 只存 `painter.previewEdges`，`setEdgeLod(true)` 与 `edgeLod` 开启期间的 `paintLayout` 调 `paintPreviewEdges()` 按节点当前坐标重算。真机滚轮缩放后 224 段预览边 448 个端点全部落在节点当前坐标上（最大偏差 0.007 模型 px，越出模型框 0 个）。
  - 新增 `tests/graph-edge-lod.test.mjs`（4 条）与 `tests/force-layout.test.mjs` 2 条（大种子图 0 贴边与居中的团幅断言、`centerPositions`）；`npm test` **265/265**。
- **节点统一为圆点、文献图谱用透明度表示关联度、拖拽松手解除固定**（`content/graph.js`、`content/style.css`、`modules/layout-modes.js`、`content/graph.xhtml`、`locale/`、`offline/`）：
  - **尺寸统一**：库总览与文献图谱（力导向/放射状/时间轴）所有节点统一半径 `ZoteroGraphNodeRadius = 10`，`nodeRadius()` 恒返回 10（移除 `state.maxDegree` 统计与按 degree / 关联度映射半径）；时间轴 `markRadius = dotR`，关键点不再 `+1.4`，只保留描边与上方标注。
  - **关联度透明度**：文献图谱 `nodeOpacity()` 把与种子关联度映射到 `[0.25, 1]`（`t = clamp((sim-0.35)/0.50, 0, 1)`，`0.25 + 0.75t`，多种子取最大 `sim`）；只写 `<circle opacity>`（`<1` 才写属性），种子与总览恒 1，标签不淡出；选中态 CSS/导出强制 `opacity: 1`。
  - **拖拽固定 BUG**：松手（或 `Shift`+方向键移动后）调用 `releaseNodePin()` 清 `pinned/fx/fy` 并 `reheat(0.25)`，拖过的节点继续参与力布局；拖拽中 `moveNode()` 仍临时固定跟随指针，`unpinAll()` 保留作滑块调参保险。
  - 图例/详情/离线页同步：种子图例改为「节点大小统一 · 透明度表示与种子关联度（越不透明越相关）」，移除总览「节点大小按连线数」图例；详情「更多信息」显示统一半径与当前透明度。新增 `tests/graph-node-style.test.mjs`（3 条）与时间轴统一半径回归（1 条）；`npm test` **259/259**。
- **全库总览力导向不再贴成矩形边框：专用受力档 + 方形模型框 + 孤立节点不钉死**（`modules/force-layout.js`、`content/graph.js`、`modules/overview.js`）：
  - `ZoteroGraphForce.OVERVIEW_DEFAULTS = { gravity: 0.02, chargeFactor: 0.0015 }`：总览（仅 `scope === 'overview'`）覆盖向心与斥力，种子视图默认档与 60 节点黄金轨迹不变。
  - 总览模型框改为正方形（`width = height = worldSize(N).width`，`scale` 不变），避免 4:3 竖边先撞墙；孤立节点不再用 `isolatedRing` 钉在框内散点，跟同一套力自然落到外围。
  - 真实整库 441 节点 / 2100 边：旧实现（默认档 + 4:3 框 + 孤立散点钉死）405 个自由节点里 139 个贴边；新档 2169×2169 框 **0 处贴边**，团 1571×1605（占边长 72%/74%）、重心 (1099, 1044) 近框中心 (1084, 1084)，四象限 106/98/124/113，36 个孤立节点自然散在外围 x 313–1836 / y 325–1847。
  - 移除 `overview.isolatedRing`/`hashText`/`halton` 与其 2 条用例，新增 1 条力导向回归测试（对照组默认档必须贴边、总览档 0 贴边且团幅/重心/四象限正常）；`npm test` **255/255**。
- **力导向边界计入半径/描边/标签 + 总览孤立节点改确定性散点**（`modules/force-layout.js`、`modules/overview.js`、`content/graph.js`）：
  - **边界按内容占位内缩**：新增 `nodeExtents/labelWidth/labelText`（截 20 字符、种子加 ` [种子]`、11px 粗估宽、`strokePad=2`、标签下伸 `r+14+3`），`create` 缓存在 `sim._extents`；`step` 按每个节点的 `half/top/bottom` 夹取并清越界方向速度，`moveNode` 拖拽落点同步按占位夹取。圆、描边、标签不再伸出模型框。
  - **孤立节点不再钉正圆**：`isolatedRing` 从 `(R,R)` 等角正圆改为按模型框有效区（扣掉最大占位）的 `Halton(2,3)` 低差异散点 + 节点 id 散列 ±3% 抖动，逐点再按自身占位夹取；不再缩在左上象限，也不再形成一圈。
  - 黄金轨迹因边界语义变化重录（`tests/fixtures/force-60-t277.json`）；`npm test` **256/256**（总览孤立节点用例重写，力导向新增 2 条占位夹取回归）。真机验证：越出模型框 0 处；孤立 39 点 x 134–1959 / y 75–1513、重心 (1047,794) 近框中心；详见 `docs/specs/graph-performance.md` §16。

### 性能（2026-12-20）

- **全库总览：默认隐藏无记录节点，连线改为悬停/选中才显示邻边**（`modules/overview.js`、`content/graph.js`、`content/graph.xhtml`、`locale/`）：
  - **隐藏无记录节点**（`hideUnfetched`）：在 `maxNodes` 截断后剔除 `fetched === false` 的节点（不回填名额），按最终子图重算 degree / isolated / 边数构成 / kept，隐藏数写入 `coverage.hiddenUnfetched`，覆盖面板标题改显「已隐藏无记录 N」；覆盖状态筛选与图例移除「无记录」。真机整库 600→**438 节点**，隐藏 162 个空点。
  - **默认不画边**：总览 `paintEdges` 只写焦点节点（`hoverId || selectedId`）的邻边，按 cite / cocitation / coupling 分到对应图层；节点 `mouseenter/mouseleave` 切换悬停焦点，选中时保留邻边 + 绿色路径高亮 + 方向箭头；无焦点时 5 个边层全空（2,937 → **0** 段），总览不再建抽样预览边/LOD（种子视图不变）。
  - 真机：连续缩放 **31.0 → 20.3ms/帧（49.3fps）**，滚轮 20 连发 **2.7 → 0.55ms**；悬停/选中/孤立/切换焦点交互逐项验证通过（`docs/specs/graph-performance.md` §15）。
  - 验收：`npm test` **253/253**（新增 2 条 `hideUnfetched` 单测）。

### 性能（2026-12-18）

- **图谱缩放/平移卡顿：合帧 + 标签节流 + 描边变量 + 边 LOD**（`content/graph.js`、`content/style.css`）：
  - **视图提交 rAF 合帧**（`scheduleView`）：`setView` 只更新 `state.view` 并调度一帧一次 `applyView`，滚轮洪泛/拖拽 mousemove 不再逐事件同步写 DOM；滚轮 20 连发同步耗时真机 **283.1ms → 2.7ms**。
  - **标签与描边按 k 节流**（`applyLabelScale`）：k 不变（平移、选中）不重写 600 个 `<text>`（真机平移属性写入 0 次）；连续缩放期间最多每 120ms 落一次，停手 160ms 后补最终值（10 次滚轮事件：单个标签属性写入 20 次 → 6 次，600 个标签合计 12,000 → 3,600 次）。
  - **节点圆描边改 CSS 变量**：去掉 600 个 `circle` 的 `vector-effect: non-scaling-stroke`，改由 `--zg-stroke-scale = 1/k` 乘各档描边宽度/虚线（`calc(2px * var(--zg-stroke-scale, 1))`），屏幕像素宽度不变；导出件 CSS 保持原样。
  - **大图边 LOD**（`setEdgeLod`，`ZoteroGraphEdgeLodMax = 240`）：边数超过 240 的图在 render 时预建抽样预览边（静态模型坐标、零每帧几何计算）；滚轮缩放、拖拽平移/拖节点（位移 >3px 才切）期间隐藏全量边层、只画预览边，停手/松手切回全量边。真机 600 节点 / 2937 边连续缩放 **178.7ms/帧（5.6fps）→ 31.0ms/帧（32.3fps，空 rAF 上限 33.6fps）**。
  - 验收：`npm test` **251/251**；真机 Zotero 10.0.6 验证见 `docs/specs/graph-performance.md` §14。

### 性能（2026-12-17）

- **总览 `Overview.build` 热路径优化**（`modules/overview.js`、`modules/similarity.js`、`modules/identity.js`）：
  - 每条记录只归一化一次（`refsByKey` 复用 `recordRef` 结果），解析内核 `_resolveRef` 不再重复转换，每节点共用 `resolveCtx`；
  - 耦合/共被引候选对改走 `weightView`（扁平数组 `[id, weight, …]`）+ `weightedJaccardView`，省去每对逐元素查权重表，浮点结果与 `weightedJaccard` 逐位一致；similarity 缺新方法时自动退回 `pairSimilarity`；
  - `normalizeDOI` 对干净小写 `10.…` DOI 走快路径，跳过三次正则替换；
  - 同进程 A/B（真实库快照 4403 条目 + 真实 relations 16.5MB，指纹命中暖路径）：`Overview.build` 中位 **398.7ms → 258.7ms（1.54×）**，coverage、全部边（含 `sim` 浮点）、节点度数、中心逐字段一致；`npm test` **251/251**。

### 修复（P0）

- **导入未收录条目前先查重**（`modules/identity.js`）：新增 `findExisting(paper, libraryID)`，
  `importPaper()` 导入前先在目标库匹配；命中已有条目（`matched`）时确认后 `selectItem` 打开已有条目并返回它（`lastImport.reused = true`），不再新建重复条目；疑似（`ambiguous`）时在确认框附加警告，用户可取消；取消匹配分支返回 `null`。
- **索引冲突不再随机覆盖**（`modules/identity.js`）：`buildIndex()` 的 `_put()` 把同一 DOI / Semantic Scholar / OpenAlex / PMID / arXiv 键的多条条目记入 `index.conflicts`，Map 主选固定为 itemID 最小者；`match(paper, index, opts?)` 支持 `opts.libraryID` **同库优先**并返回 `conflicts` 候选清单，`matchCache` 键带 `libraryID` 防止跨库串结果。
- 调用点传入库偏好：`content/graph.js`（总览、种子节点匹配、`persistRelations` 按种子条目所在库）、`modules/item-pane.js#fetchRelations`（当前条目所在库）、`modules/overview.js#resolveRecord`（按记录所属节点库）。`importSelected` 复用已有条目时状态栏提示「库内已存在，已打开」。

### 改变（P1）

- **`relations.json` 磁盘格式 v2（内嵌元数据去重）**（`modules/relations.js`）：
  - 磁盘改为 `{ version: 2, papers: { <paperId>: 元数据 }, items: { key: entry }, removed }`；
    同一篇被引文献的 `title/year/authors/venue/doi/citationCount/url` 只存一份（多条记录冲突取 `updatedAt` 最新），
    `items[key].records` 只存 `type/relation/direction/label/paperId/mutual/localLevel/localItemID/localLibraryID/localReason`。
  - 内存视图始终展开回旧形状（`_expand` / `_compact`），总览、条目面板、图谱消费方零改动。
  - **自动迁移**：读到 v1 文件照常读取；首次写盘覆盖前把原始文件备份到 `<ProfD>/zotero-graph-relations.json.v1.bak`，备份失败则中止写入；合并/删除/跨副本广播语义保持不变。
  - `toRecord()` 新增 `localLibraryID`，记录命中条目所在库。
- **截断不再静默**：单侧上限改由偏好 `extensions.zotero-graph.maxRecordsPerType` 控制（默认 300，范围 1–5000，设置面板新增「Max records saved per side」）；
  `saveForItem()` 写入 `totals`（数据源返回总数）与 `truncated`（每侧丢弃数、总数、上限），条目面板底栏显示「数据源返回 引用 X · 施引 Y，每侧上限 N 条，已截断 M 条」。
- **缓存并发安全**（`modules/cache.js`）：`save()` 接入挂在 `Zotero.__zoteroGraphCacheSync` 的跨副本共享写队列；
  写前读盘按 `ts` 合并、写盘时清理过期条目；`get()` 取内存/磁盘较新一份避免误删；读盘非「文件缺失」错误中止写入；`wrap()` 以 `_pending` 对同 key 并发调用做在途去重，失败后清除可重试。

### 测试与文档

- 新增 `tests/identity-dedup.test.mjs`（9 条：冲突记录/主选稳定/同库优先/缓存隔离/findExisting/importPaper 复用·取消·新建·疑似警告）、
  `tests/cache-concurrency.test.mjs`（7 条：双实例合并写/ts 合并/过期清理/优先读新/wrap 去重/失败重试/读盘异常不覆盖）、
  `tests/item-pane-truncation.test.mjs`（2 条：面板底栏截断提示与未截断不提示）；`tests/relations-persist.test.mjs` 追加 6 条（v2 落盘展开、元数据去重取最新、空 paperId 保留、v1 备份迁移、截断 totals/truncated、localLibraryID）。
- `npm test` **221/221** 通过。
- 文档同步：`docs/api/identity.md`、`docs/api/relations.md`、`docs/api/cache.md`、`docs/api/overview.md`、
  `docs/specs/library-overview.md`、`docs/configuration.md`、`docs/adr/0003-relations-json-storage.md`（v2 增补）、`AGENTS.md`（命令/目录/测试计数）、`docs/INDEX.md`。
- 真机验证（Zotero 10.0.8 / 真实库 4207 篇）：`sh scripts/deploy.sh` + `-purgecaches` 完全重启；
  11 个模块加载 `missing=[]`，`relations.VERSION=2`；真实 v1 文件自动迁移为 v2
  （263,077 → 252,413 bytes，papers=481 / items=12 / records=538，`.v1.bak` 保留，
  日志 `save ok items=12 papers=481`）；全库总览 154 节点 / 52 边 / 孤立 120，
  条目面板选中种子渲染 46 行并显示「已保存到本地」。证据见
  [`docs/assets/verification/persist-session.txt`](docs/assets/verification/persist-session.txt)
  与 `persist-v2-overview.png`。

### 加固（P2，2026-12-17）

- **快照校验**（`modules/overview.js`）：复用 `localItemID` 前先过 `snapshotStillValid(record, item)`——`localLibraryID` 必须与条目所在库一致；记录与条目都带 DOI 时归一化后必须相等；旧记录缺字段跳过对应校验。失配则放弃快照、走活索引 `match()` 重算（仍命中记 `revalidated`，找不到记 `recordsUnresolved` 而非 `broken`），不再拿过期快照错画边。
- **占位 DOI 过滤**（`modules/identity.js#normalizeDOI`）：`undefined/null/none/n/a/nan` 等占位串归一化为空，不进入 `byDOI` 索引；真实主库 4 条 `DOI='undefined'` 不再互相命中。
- **冲突可见**：`relations.toRecord()` 增 `localConflicts`（命中时的重复候选数，>1 才显示；关系 v2 局部字段落盘/展开保留）；总览 `coverage.conflictRecords` 在警示行显示「身份冲突：N 条记录命中重复的本地条目…」；条目面板行内追加「重复候选 ×N」警告徽标（悬停说明同库优先、itemID 最小者取主选）。
- 测试追加：`tests/overview.test.mjs` 6 条（快照库归属/DOI 两种失配、旧记录兼容、冲突计数）、`tests/identity-dedup.test.mjs` 1 条（占位 DOI）、`tests/relations-persist.test.mjs` 1 条（`localConflicts` 落盘/展开）、新增 `tests/conflict-visible.test.mjs` 2 条（面板徽标与不误报）；`npm test` **231/231** 通过。
- 文档同步：`docs/api/{identity,relations,overview,item-pane}.md`、`docs/specs/{library-overview,item-pane-sections}.md`、`docs/adr/0009-overview-identity-and-staleness.md`、`docs/INDEX.md`、`AGENTS.md`。
- 真机验证（Zotero 10.0.8 / 真实库 4207 篇）：`sh scripts/deploy.sh` 部署 0.6.0 xpi（150,990 bytes，SHA-256 `e299df96…`）后 `-purgecaches` 完全重启；11 模块登记、`relations.VERSION=2`、`maxPerType()=300`。真实库 4 条 `DOI='undefined'` 归一为空、索引无 `undefined`/`nan` 键；索引 32 个冲突键、538 条记录中 44 条快照候选校验后 42 沿用 / 2 条 DOI 失配走活索引（1 条 `revalidated` 命中、1 条 `missing`），`recordsUnresolved` 494→495、`broken=0`；总览 154 节点 / 52 边且警示行只显示截断（`conflictRecords=0`）。冲突警示行与「重复候选 ×2」徽标以内存注入 `localConflicts=2` 演练截图（磁盘 relations.json 哈希前后一致、审计无 save）。证据见 [`docs/assets/verification/p2-session.txt`](docs/assets/verification/p2-session.txt) 与同目录 `p2-*.png`。

### 新增：全库扫描与批量引用挖掘脚本（2026-12-17）

- 新增 `scripts/mine_citations.py`（Python 标准库，只读 `zotero.sqlite`，不写 Zotero 条目）：
  - `scan`：按类型白名单识别学术文献与书籍（`journalArticle/preprint/conferencePaper/thesis/book/bookSection`），
    排除研报 `report`、专利 `patent`、网页、文档/白皮书、独立附件等；输出 `build/library-scan.json` 与逐条 CSV 分类清单。
  - `mine`：对学术条目批量解析 OpenAlex（DOI 批量 50/次；无 DOI 时从 URL/extra 提取 DOI 或由 arXiv 链接推导
    `10.48550/arxiv.<id>`，再回退到严格的标题检索），抓取参考文献（`openalex_id` 元数据批量 100/次）与施引文献
    （`cites:` 分页），按 `modules/identity.js` 同一套规则计算 `localLevel/localItemID/localLibraryID/localConflicts/localReason`，
    以 v2 schema 合并写入 `<ProfD>/zotero-graph-relations.json`（按 `paperId` 去重 `papers`，写前合并磁盘变更、
    首次备份 `.mine.bak`、原子替换、追加审计日志）。
  - 请求缓存/断点续跑：`build/mine-cache/cache.sqlite` 缓存 DOI 解析、work 元数据、施引列表、标题检索与条目状态；
    读取 OpenAlex `X-RateLimit-*` 响应头，每日预算耗尽时干净停止并输出 `build/mine-report.json`
    （已写/无法解析/待继续、未解析原因 Top、请求数与剩余预算）；支持 `--api-key` / `OPENALEX_API_KEY`、`--max-requests`、
    `--resolve-only`、`--dry-run`、`--refresh`、`--retry-unresolved`、`--only-doi`、`--limit`、`--keys`、
    `--max-refs`（默认 200）、`--max-citations`（默认 20）、`--workers`、`--batch-size`。
- 条目面板截断提示支持 `truncated.limits = {references, citations}`：批量挖掘两侧上限不同时底栏分别显示
  「上限 引用 200 条 · 施引 20 条」；无该字段的旧条目继续显示「每侧上限 N 条」。`relations.js` 的 `_expand/_compact`
  随 `truncated` 原样透传。新增 `tests/item-pane-truncation.test.mjs` 1 条。
- **修复批量数据引发的总览构图性能回归**（`modules/identity.js`）：写入 3.8 万条库外记录后，
  真实机上打开「全库总览」主线程卡约 58 秒（每条未收录记录都对全库 4 千条目做标题正则归一化 + Dice）。
  `buildIndex()` 新增按年份与首作者的标题倒排表 `titleByYear/titleByAuthor` 与排序 bigram 码表
  （`_bigramCodes/_sortedDice`），`match()` 只扫「年份 ±1 ∪ 同首作者」桶并内联数值化 Dice；
  候选集合、长度剪枝、0.88/0.97 阈值、平分取舍顺序与旧全表扫描逐字段等价。真实数据抽样 3197 条
  记录差分 **0 处差异**，基准耗时 57.7s → 约 3.7s（Node 同域）。新增
  `tests/identity-index-match.test.mjs` 5 条（建表、与旧扫描差分、随机标题差分、分数同口径、桶外不参与）。
- 真机验证（Zotero 10.0.8 / 真实库 4403 顶层条目）：首轮挖掘写入 **651** 条新条目（存储共 663 条）、
  **38,336** 条记录、去重文献元数据 **27,111** 篇；原有 12 条记录校验完好；待办池 3866 中已写 652、
  无法解析 222（221 `DOI not in OpenAlex`、1 `author mismatch`）、待继续 2992（当日无 key 预算用尽）。
  部署新 xpi（含面板 `limits` 与匹配快速路径）后在总览与条目面板复验新数据可读，证据见
  [`docs/assets/verification/mine-session.txt`](docs/assets/verification/mine-session.txt)。
- `npm test` **237/237** 通过。
- 文档：新增 [`docs/mine-citations.md`](docs/mine-citations.md)，同步 `docs/INDEX.md`、`README.md`、`AGENTS.md`、
  `docs/api/relations.md`、`docs/api/item-pane.md`、`docs/api/identity.md`。

### 性能：总览匹配缓存与 relations 读盘短路（2026-12-17）

挖掘写入 3.8 万条记录后，全库总览真机从 742ms 涨到 5,840ms：拆账发现 87% 耗在
`match()`（26,206 条唯一论文 × 年份±1 桶约 136 次 Dice = 368 万次双指针），另约 0.5s 耗在
每次打开重读 16.5MB `relations.json` 并 `_expand` 展开 3.9 万条记录。两处一起改：

- **跨会话匹配缓存（索引指纹）**（`modules/identity.js`）：`buildIndex()` 末尾计算 `index.fingerprint`
  （覆盖 titleEntries 顺序与条目 id/归一化标题/年份/首作者，以及五张精确 ID 表的键与主选）；
  `loadMatchCache(index)` 读 `<ProfD>/zotero-graph-match-cache.json`，版本与指纹都一致才启用，
  `match()` 命中时按 `itemID` 从当前索引还原条目对象、不再调用 `_matchUncached`；新结论收集进
  `index.diskCache`，`saveMatchCache(index)` 仅在 dirty 时覆盖写。指纹变化（库内增删条目或改
  标题/年份/作者/DOI/extra）、缓存损坏、版本不符、条目不在索引里一律按 miss 重算，P2
  「活索引重算」语义不变。匹配键同时补上归一化 DOI，避免同 paperId/title/year 但 DOI 不同的输入串结果。
  缓存上限 `MATCH_CACHE_MAX_ENTRIES = 120000`。
- **`relations.reload()` 读盘短路**（`modules/relations.js`）：记录文件指纹 `mtime:size` 与同进程共享
  写代数 `generation`（挂在 `Zotero.__zoteroGraphRelationsSync`）；`loaded` 且文件指纹、写代数都未变
  时直接复用内存 data，跳过读盘 + JSON.parse + `_expand`。外部改写由 mtime/size 捕获，同进程另一副本
  写入由写代数捕获；宿主拿不到 `Zotero.File.pathToFile` 时退回无条件重读。
- **实测**（Node 22 同域，真实库 4403 条目 + 真实 relations 16.5MB / 38,897 记录，`build/bench-overview-cache.mjs`）：
  - 冷启动 11,733ms（读+解析+展开 507 / 索引 133 / 构图 11,017 其中 match 10,1xx / 写缓存 73）；
  - 二次打开（指纹命中 + 读盘短路）**1,035ms**（索引 94 + 读缓存 85 + 构图 857），`_matchUncached` 0 次、
    `diskHits=26,206`，coverage / 节点 600 / 边 2,934 与冷启动逐字段一致；
  - 库新增 1 条 → 指纹失效 → 10,536ms 全量重算并重写缓存，再打开 941ms。
  - 缓存文件 4,325,141 bytes。
- 新增 `tests/identity-match-cache.test.mjs`（7 条：指纹稳定/变化、命中不重算且逐字段一致、
  matched/ambiguous/missing/conflicts 还原、指纹变化重算、损坏/版本/指纹不符降级、itemID 失效重算、键含 DOI）
  与 `tests/relations-reload-stamp.test.mjs`（5 条：未变不重读、外部改写重读、同进程写代数强制重读、
  自己写后不重读、无 pathToFile 退回重读）；`npm test` **249/249** 通过。
- 文档同步：`docs/api/identity.md`、`docs/api/relations.md`、`docs/specs/graph-performance.md` §12、
  `AGENTS.md`、`docs/INDEX.md`。

## [0.6.0] - 2026-12-16

时间轴模式重新设计为**年表散点图**（`dot-timeline`，采用 [ADR-0011](docs/adr/0011-timeline-dot-chart.md)），
并收录同期的界面视觉重做（「书房纸感」，规则见 [`docs/specs/visual-language.md`](docs/specs/visual-language.md)）
与界面信息架构收拢。构图算法、导出列格式与数据口径不变。

### 改变（时间轴：年表散点图）

- **图型**：`modules/layout-modes.js#timeline()` 从「按年份分列的节点列图」改为
  **横向连续年份轴 + 年度点阵 + 关键节点错行标注 + 未知年份附录**；不画边（`edges: []`）。
  旧版在真实库上因绝大多数条目无年份而压成最左一列（适应视图 8%，`overview-library-timeline-dark.png`），
  列宽又被节点直径与标签挤占，看不出空档与年际距离。
- **年份轴**：每年等宽（`yearW = plotW / span`，空档年份保留，`plotW` 夹在 520–1600），
  `ticks` 每年一条刻度，年份标签按 52px 步长阈值（步长 1/2/5/10/20/25/50/100/200/250/500）与 34px 最小间隔挑选，首年必标；仅带标签的刻度画网格线。
- **点阵**：同年节点在年份槽里按 `slotCols`（≤4，随槽宽）自底向上堆叠，点半径
  `clamp(yearW×0.16, 3.2, 4.6)`、关键点 +1.4；保留原语义色（种子加粗描边、疑似虚线 `2 2`、选中焦点色），
  **不再给每个点画标题文字**（完整标题在悬停提示、详情与 CSV）。槽内顺序：种子/中心 → 关键 → 其余，
  再按 tier → 关联度/连线数 → 被引数 → 输入索引。
- **关键节点**：种子视图 = 种子 + 强关联（`sim ≥ 0.60`）；总览（无种子）= `spec.center` + `degree > 0`；
  排序后最多 12 个（种子/中心优先 → 关联度或连线数降序 → 被引数降序 → 索引）。标注按年份升序贪心错行
  （同行间距 ≥8px、标签夹在绘图区内），标题截到 18 字，引线从标注下方连到点顶上方；字宽用确定性估算
  （CJK 1em / 其余 0.56em），不读 DOM。
- **未知年份**：`yearOf` 为空的节点不进年份轴，放轴下方圆角面板（`--zg-surface` + `--zg-border`），
  标题「年份未知（N 篇）」（`zg-timeline-unknown-count`），点阵按行优先横排（≤36 列）——
  不再压成一根竖列或堆成高柱；无缺年份节点时不画空面板。
- **布局对象**：新增 `layout.timeline = {type:'dot-timeline', plot, axisY, yearW, dotRadius, rowStep,
  range, years, ticks, callouts, unknown}`；节点新增 `markRadius / key / yearUnknown / column / row /
  columnYear / slotCol`，`x/y` 仍为点中心、`r` 语义半径不动（CSV「节点半径」不变）；删除
  `columns / rows / colW / rowH` 与 `.zg-column-*` 样式。
- **绘制与交互**（`content/graph.js`）：新增 `paintTimelineChart(layout)` 绘制轴/网格/刻度/未知面板/标注；
  `mode === 'timeline'` 时不建边层与箭头层（`state.painter = null`），`paintLayout` 改为只判断 `layout`
  是否存在（修掉无 painter 时节点不写 `transform` 的隐患）；时间轴下**拖拽即平移**（不命中节点、
  `moveNode` 直接返回、`Shift+方向` 跳过），单击选中同步高亮同 id 标注，缩放不反向缩放图表文字；
  图例在时间轴下隐藏「种子」项、显示 `zg-legend-timeline`；导出 SVG 时仅在时间轴模式内联 `.zg-tl-*` 规则
  （其余模式导出件不变）；`exportStyleSheet()` 回退色对齐纸感令牌。
- **文案**：两份 FTL 新增 `zg-timeline-unknown-count`、`zg-legend-timeline`，更新
  `zg-layout-status-timeline`；操作说明补充「时间轴图中拖拽为平移」。
- **测试**：`tests/layout-modes.test.mjs` 替换为年表散点图 6 条用例（轴等距与空档、槽内堆叠、
  缺年份附录、不堆高柱、关键标注有限/不越界/不重叠、总览关键口径），保留确定性/空图/单种子/500 节点边界；
  `npm test` 197/197。`bench/harness.js`、`bench/run-modes.mjs`、`bench/edge-cases.html` 同步 `layout.timeline`
  与日志口径；新增 `bench/results/modes-tl.json`（300 档：时间轴切换 9.8ms、世界 926×390、缩放 86%、
  全图在视口内）与 `modes-tl-sizes.json`（60/150/300/500：时间轴 3.1/3.1/4.5/10.4ms）；重出
  `bench/shots/modes-300-timeline-{light,dark}.png` 与 `modes-300-{timeline,radial}.svg`。

### 改变（视觉重做）

- `content/style.css`：整套配色从默认灰白/亮蓝换成暖纸 + 墨色 + 单一赭红信号色，
  浅色/深色/首帧兜底三套令牌同步；新增字号、间距、圆角、控件高度令牌，控件统一 30px 高 / 6px 圆角。
- 主操作 `#buildBtn` 用赭红实底，其余按钮为纸感次按钮（hover/active/disabled 三态清晰）；
  输入框焦点改边框 + 光圈，所有交互元素补 `:focus-visible`。
- 下拉框自绘箭头（CSS 渐变，无图片）；滑块用 Gecko 伪元素重画轨道/进度/拇指；
  缩放条改为分段式控件；图例加分隔线并统一色块尺寸；详情面板标签退为次要色。
- 「从未抓取」节点去掉斜体，改为次要色文字 + 点线圆环（斜体只留给书名/强调）。
- `modules/item-pane.js`：条目面板内联样式与图谱窗口同源（6/8px 圆角、药丸徽章、hover 与焦点环）。
- `content/graph.js`：`themeVar` 回退色与 `exportStyleSheet()` 字体族/未抓取文字色同步新令牌；
  `bench/page.html`、`bench/edge-cases.html` 的 CSS 回退色一并对齐。
- 动效只用于颜色与 `transform`，并遵守 `prefers-reduced-motion`。

### 改变（界面信息架构第一批）

- **总览说明分层**：`#overviewCoverage` 只留一行「显示 X / Y 篇 · 有记录 · 无记录 · 孤立」，
  截断/无骨架警示常显在 `#overviewLines`；边的证据构成、截断规则、记录侧异常、身份重算、
  只读口径收进默认折叠的「统计详情」(`#overviewDetail`)，按钮带 `aria-expanded`。
  原 `zg-overview-truncated` 拆成短警示 + `zg-overview-truncated-rule` 两条。
- **非力导向隐藏力参数行**：`.zg-app` 改用命名网格区域；放射状/时间轴下 `#forcePanel`
  直接 `hidden` 并把网格换成 4 行，画布收回整行高度（不再压暗占位）；切回力导向恢复。
- **筛选即时生效**：删除「应用筛选」按钮；`statusFilter` / `coverageFilter` 改 `change` 即筛，
  搜索框与年份输入 180ms 防抖、回车立即筛，`minSim` 滑块 160ms 防抖（读数仍即时）。
  `clearFilterBtn` 无筛选条件时禁用；筛选结果只写状态栏，不再重复弹画布横幅。
- **操作按钮状态与语义**：`openBtn` / `importBtn` / `csvBtn` / `svgBtn` 初始禁用，由
  `updateActionButtons()` 按选中节点驱动——库内条目显示「在 Zotero 中打开」并隐藏「导入 Zotero」；
  未收录可定位网页的显示「打开网页」+「导入 Zotero」；都没法做的禁用并写明原因。
  筛选后无节点时清空选中、详情栏显示空态，按钮同步回禁用。
- 两份 FTL 同步新增 `zg-overview-details*`、`zg-overview-truncated-rule`、`zg-action-*` 文案；
  新增 `tests/locale-parity.test.mjs`（3 条）守住中英 FTL 键集一致、无重复键、XHTML 引用齐全。

### 改变（界面信息架构第二批）

- **头部合成一块**：新增 `.zg-top` 包住主操作行与筛选行，`.zg-app` 网格改为
  `top / forces / main side / status`（确定性布局去掉 `forces` 行）；总览栏与布局选择同行。
- **视图按钮只留一处**：删除工具栏重复的「重置视图」「适应视图」，缩放条改为
  `+ − 适应 ⟲` 分段控件；「重新生成布局」改名「重新布局」。
- **侧栏固定操作区**：`.zg-side` 改为纵向弹性布局，详情区独立滚动，操作按钮与
  「图例」入口固定在底部，长详情不再把按钮滚出视野。
- **图例与操作说明默认折叠**：新增 `#legendToggle` / `#helpToggle`（`aria-expanded`，
  文案走 FTL `zg-legend-toggle*` / `zg-help-toggle*`），展开后的图例在侧栏内滚动、
  操作说明为画布左下浮层。
- **横幅只报错误**：`setStatus()` 不再同步画布中央横幅，常规状态只写底部状态栏；
  画布中央横幅仅由 `setBannerError()` 触发。
- 精简重复文案：「种子文献（DOI 或标题）」+ 占位符改为「种子文献」+「DOI 或论文标题」；
  筛选搜索框去掉与占位符重复的「标题」标签（补 `aria-label`），「最小连线关联度」改为
  「关联度 ≥」。

### 改变（界面信息架构第三批：条目侧栏与筛选口径）

- **条目侧栏行内去重**：方向只在组头与行首 `→/←` 出现，行内徽标只留真正起区分的
  互引、库内/疑似库内/未收录；不再逐行重复「本文引用它 / 它引用本文」，也不再贴无区分度的 `DOI` 徽标。
- **条目侧栏键盘可用**：行与组头都设 `role="button"` / `tabindex="0"`，Enter/空格打开或折叠；
  行尾加 `↗ 打开` 提示可点；组头带 `aria-expanded`。
- **排障入口降级**：「重新读取本地数据」由主按钮改为文字链接（`.zgp-linkbtn`），
  不占空态主按钮位；页脚「已保存到本地（zotero-graph-relations.json）」简化为「已保存到本地」。
- **缩略图图注合并**：`线：蓝 本文引用 · 紫 引用本文 · 灰 邻居互引　点：绿 库内 / 金 疑似 / 灰 未收录`。
- **总览不自动选中**：总览默认不预选节点，详情栏显示引导语（不再随机选中构图数组的第一篇）。
- **年份筛选口径明确**：年份条件生效时未知年份节点不参与筛选（不再被放行），两框为空时照常显示。

### 改变（界面信息架构第四批：详情面板字段主次拆分）

- **主信息常显**：标题、`作者 · 年份 · 期刊/会议` 一行、状态徽标（已收录/疑似已收录/未收录，
  总览另有「有记录/从未抓取」「孤立」）、关键数字一行（`被引 N`，种子视图加 `与种子关联度`，
  总览加 `连线 N`）。
- **诊断字段折叠**：节点半径、连线构成、抓取状态详情、孤立原因、记录保存于、本地条目、DOI、
  匹配依据收进默认折叠的 `<details>`「更多信息」；换选节点时保留开合状态（`state.detailMoreOpen`）。
- 去掉每个节点都重复的「口径：总览只读已保存的记录，不联网补抓」——同一条已在总览
  「统计详情」里说过一次，两份 FTL 同步删除 `zg-detail-scope` / `zg-detail-scope-note`。
- 详情面板标签由每行 `标签：值` 段落改为：元信息行用次要色、徽标用胶囊描边、数字用
  `tabular-nums`；样式见 `content/style.css` 详情面板段。

### 改变（界面信息架构第五批：术语统一与重新布局保留筛选）

- **术语统一**（词表见 `docs/specs/visual-language.md` §6）：
  - 库内匹配三档统一为 `库内 / 疑似库内 / 未收录`（筛选下拉、图例、详情徽标、条目面板图注），
    筛选维度改名「库内状态」（原「收录状态」）。
  - 总览记录状态统一为 `有记录 / 无记录`：详情徽标、图例、节点悬停提示、总览状态栏都不再写
    「从未抓取 / 已抓取」；详情折叠区标签「抓取状态」改「记录状态」。
  - 总览节点度数统一写作 `连线数`（详情关键数字行、悬停提示）；详情折叠区的构成行改名「连线构成」，
    值只留 `被引 X · 引用 Y`，不再与关键数字行重复总数。
  - 搜索框占位与 `aria-label` 从「过滤标题」改「筛选标题」；总览放射状状态文案不再说「种子居中」，
    改为「中心取连线数最多的条目」（新增 `zg-layout-status-radial-overview`）。
- **重新布局保留筛选**：`#resetBtn` 与 `R` 键改走新增的 `relayout()`——按当前筛选后的图重排并清空
  固定节点，不再回读 `rawGraph` 丢掉筛选；状态栏带「（已筛选）」提示。切布局已有的保留筛选行为不变。

### 未改

- 构图算法与力导向/放射状布局算法、数据口径、CSV/SVG 导出列数与文件格式、单种子视图行为不变
  （时间轴排法见上方 0.6.0 条目；`layout` 的公共字段与节点 `x/y/id` 不变）。
- `content/preferences.xhtml` 沿用 Zotero 原生首选项外观。

## [0.5.0] - 2026-12-15

力导向布局引擎迁移到 **d3-force@3.0.1**（采用 [ADR-0010](docs/adr/0010-d3-force-engine.md)）。对外接口、布局对象形状、绘制/导出/交互入口保持不变。

### 新增 / 变更

- 新增 `modules/d3-force.bundle.js`（esbuild 经典 IIFE，18,704 bytes，全局 `ZoteroGraphD3Force`，banner 内嵌 `d3-force`/`d3-quadtree`/`d3-dispatch`/`d3-timer` 四包 ISC 许可）与 `modules/d3-force.LICENSE.txt`（3,201 bytes）；`bootstrap.js` 在 `force-layout.js` 之前加载，xpi 体积 128,042 → **138,898 bytes**。
- 新增 `scripts/vendor-d3.mjs` 与 `npm run vendor:d3`（`devDependencies`: `d3-force@3.0.1`、`esbuild@0.25.5`）；产物提交在仓库，测试/打包不依赖 `node_modules`，运行期无网络请求。
- `modules/force-layout.js` 重写为适配层：斥力（1/r 长程 `forceManyBody`，`chargeFactor=0.005` 重新标定）、连线（`forceLink`）、向心（`forceX/forceY`）、碰撞（`forceCollide`，半径 + 6px 间隙、强度 0.5）、alpha 演化（`alphaDecay=0.9772`，约 170 轮）全部交给 d3；保留初始坐标/钉死/边界夹取/按规模标定/手动 tick 调度/拖拽 alpha 控制；旧 exact/四叉树实现整体移除，`algorithm` 仅接受 `auto|d3|d3-force` 并统一为 `d3-force`，缺引擎时抛错并在窗口显示可见横幅（不静默降级）。
- `content/graph.js`：每帧 `ZoteroGraphForce.tick(layout, iterationsPerFrame(layout), layoutFrameBudgetMs=8)`（新增 pref `extensions.zotero-graph.layoutFrameBudgetMs`，默认 8ms）；拖拽改为低档 alpha 脉冲 + 按住衰减，松手 target 归零（不再 `reheat(0.55)`）；节点拖拽时提层 + 抓取态样式（`content/style.css`）；`makeLayout`/`render` 失败写到窗口横幅。
- `main.js#resolveCollection` 改用 Zotero 10 的 `getSelectedCollections()`，避免已移除的 `getSelectedCollection()` 在控制台产生宿主报错。
- `tests/force-layout.test.mjs` 重写为 15 条（黄金样本逐位、同输入两次一致、钉死不动、参数按引用实时生效、边端点缺失不崩、拖拽 alpha 稳态与松手归零、碰撞最小间隙、规模标定等）；`tests/fixtures/force-60-t277.json` 按新引擎重录（用例保留，不删）；`tests/layout-modes.test.mjs` 仅补 vm 桩与 bundle 加载，放射状/时间轴逐点结果不变。`npm test` 194/194。
- `bench/`：`dump-golden.mjs` 改为加载 bundle + 新引擎；`run-browser.mjs --diag` 改为包住 `ZoteroGraphForce.tick`；`harness.js#toClient` 修正为经 `.zg-viewport` CTM（真实拖中节点）；新增 `bench/drag-test.mjs`（按住/绕圈/松手三态 + 四项数字）；新增 `bench/shots/pre-*` 与 `d3-*` 四档浅深截图、`bench/results/d3.json`、`drag-{60,150,300,500}.json`。

### 性能 / 真机（详见 `docs/specs/graph-performance.md` §10 与 `bench/COMPARISON.md`）

- 收敛（3 次中位，60/150/300/500）：1930/1633/1231/1566ms → **1150/934/1051/2260ms**；300 档布局中拖拽 56.4fps（≥45）；旧 `overview.json` 300 档力导向 2701.7 → 1174.3ms、500 档 11774.7 → 2356.7ms。
- 拖拽专项四档全过：按住 0.5s 残余位移 0、松手→静默 198–367ms、邻居单帧屏幕位移 ≤7.17px、拖拽 fps 50.5–60.5。
- 真机（Zotero 10.0.8，真实库 4202 篇）：总览 154 节点 52 边，切力导向 168 轮/0.96s 收敛，真鼠标拖拽 pinned=true，切时间轴/放射状/切回续算，导出 CSV 154 行×12 列、SVG 58,172 bytes 浏览器可开；无报错横幅，控制台无本插件报错（`docs/assets/verification/d3-force-session.txt`）。

## [0.4.0] - 2026-12-14

新增**全库 / 全分类总览图谱**：不指定起点，直接对「当前选中的分类」或「整个库」出图，
用来一眼看出骨架、孤岛和空的年份段。入口在 Zotero「查看」菜单 →「全库总览图谱…」。

总览**不联网、不写盘**，只读已落盘的引用记录 + 本地活索引。代价是这张图只反映抓过的部分，
所以覆盖率、截断与「哪些边有证据」全部写在窗口里（见 [`docs/specs/library-overview.md`](docs/specs/library-overview.md)）。

### 新增

- `modules/overview.js`（`ZoteroGraphOverview`）：零 DOM、零网络的总览构图。节点身份 = `libraryID-itemKey`；
  三类边各有证据口径（库内引用 / 文献耦合 / 共被引）；覆盖率、截断、孤立配额、中心规则、孤立环带都在这里。
- `content/graph.js` 增加 `scope='overview'` 分支：`buildOverview / updateCoverage / applyScopeUi /
  collectOverviewItems / appendOverviewLine / paintArrows`，边层拆成 `cite / coupling / cocitation` 三层，
  「从未抓取」节点画空心虚线圆，详情面板换成连线数/抓取状态/孤立原因/记录保存时间。
  **单种子路径、条目面板、右键菜单、筛选、导出、主题一个行为都没改。**
- `main.js`：菜单项「全库总览图谱…」+ `resolveCollection()`（多选时 try/catch 兜住）+ `openOverview()`，
  打开窗口时把 `scope` 与捕获到的分类上下文交进去。
- 两份 FTL 各新增 31 条消息（中英齐备），含覆盖面板、四种筛选、五个总览图例、详情面板六行。
- `content/style.css`：两个主题各加 `--zg-edge-cite` / `--zg-edge-co` / `--zg-warn-bg`，总览专用样式块。
- `prefs.js`：`overviewMaxNodes`（默认 600，与单种子的 300 分开）、`overviewForceBudgetMs`（默认 3000）。
- `modules/layout-modes.js`：`radial` 接受两个**可选**参数 `minArc`、`spread:'even'`（只在总览传），
  节点少到整圈放得下时整圈均分；不传时逐点结果与 0.3.1 完全一致（有单测守着）。
- `tests/overview.test.mjs`（11 条）+ `tests/layout-modes.test.mjs` 追加 4 条；`tests/module-registry.test.mjs`
  补一条「overview 缺失不算窗口必需项」。全量 **186/186**。
- `bench/run-overview.mjs`：总览构图 + 三种布局的耗时装置，结果落 `bench/results/overview.json`。
- `scripts/move.py`（按标题摆窗口，截图用）、`scripts/drive_overview.py`（用「执行 JavaScript」驱动真机验证）。

### 性能

口径：「出图」= 构图 + 默认布局（放射状，闭式解），不含 DOM 绘制。

| 规模 | 构图（中位/最大） | **出图（中位/最大）** | 力导向收敛 | 力导向 3s 预算内 |
|---:|---:|---:|---:|---:|
| 300 篇 | 143.4 / 148.2ms | **148.6 / 154.1ms** | 2701.7ms（280 轮，收敛） | 2726.8ms（收敛） |
| 500 篇 | 225.3 / 254.4ms | **231.1 / 260.5ms** | 11774.7ms（280 轮） | 3052.6ms（80 轮，**截停**） |

真机：4 篇的分类 503ms；4184 条目的整库（纳入 136、已抓取 5、孤立 120）742ms。

500 篇的降级点写在窗口里：总览默认走放射状（6ms），力导向变成可选并按墙钟预算截停，
截停时面板明写「跑了 X ms 还没收敛，画面停在这里」。

### 变更

- 版本号 0.3.1 → 0.4.0（`manifest.json`、`package.json`、`update.json`）。
- `modules/core-registry.js` 与 `bootstrap.js` 登记 `overview`，但**不放进 `WINDOW_REQUIRED`**：
  它只服务总览口径，缺了不该让整窗打不开。

## [0.3.1] - 2026-12-13

点「全图」弹出的图谱窗口会在两秒后「未响应」并被关掉。这不是绘制慢——`init`/`buildIndex`/`buildGraph`/`render` 每段都是毫秒级，卡的是 `build/persistRelations`：**17.8 秒**一个阶段，而 Windows 判「未响应」的门槛是 5 秒无消息响应。

### 修复

- **`ZoteroGraphIdentity.match()` 不再全库线性扫描**。DOI / Semantic Scholar / OpenAlex / PMID / arXiv 全不命中时，旧实现退回"遍历库内每个条目、现取标题、现算 Dice"，一条种子一百来条引用 × 上千条目 = 十万级同步读库，全在主线程。现在：
  - `buildIndex()` 里一次算好归一化标题、长度、年份、首作者，存 `index.titleEntries`，匹配阶段只做字符串比较；
  - 两重**精确**剪枝（`dice ≤ 2·min(la,lb)/(la+lb)` 的长度比下限 44%、年份差 ≤1 或首作者相同），都是必要条件，不改变任何结果；
  - `match()` 加 `matchCache`（同一条候选一次构图里会被问两遍：图节点定级 + 写引用/施引记录），省一半扫描。
- `index.titleEntries` 缺失时退回逐条现取，单测手工构造的 index 行为不变。

### 性能

| 阶段 | 修复前 | 修复后 |
|---|---:|---:|
| `build/persistRelations` | **17824ms** | **63ms** |
| 构建到首帧 | ≈18.0s | ≈0.4s |
| `build/buildIndex` | 67ms | 115–126ms（预计算搬到这里，一次换几百次） |

真实入口复测：条目面板「全图」246ms、右键「生成文献关联图谱…」252ms，`IsHungAppWindow` 40 次采样全程 `hung=no`，进程 CPU 增量 ≈1.5s。

### 测试

- 新增 `tests/identity-match.test.mjs`（4 条）：预计算索引与逐条现取给出**逐条相同**的 `level/reason/item/score`；2000 条目 × 200 候选时匹配阶段**零额外读字段**；同一候选问两遍只算一次；模糊命中没有被剪枝漏掉。全量 **170/170** 全绿。
- 回归比对：修复前后同一入口导出的 114 行 CSV，`status` 分布（4 已收录 / 110 未收录）与 `localItemKey` 4 条**逐行零差异**。

取证（修复前后分阶段耗时原始日志、两个入口的 `hung` 采样、CSV 比对输出）见 [`docs/assets/verification/perf-full-graph.txt`](docs/assets/verification/perf-full-graph.txt)；口径与判据补进 [`docs/specs/graph-performance.md`](docs/specs/graph-performance.md) §3.8 / §4.1 / §8。

### 变更

- 版本号 0.3.0 → 0.3.1（`manifest.json`、`package.json`、`update.json`）。

## [0.3.0] - 2026-12-12

图谱窗口从"只有一种力导向"变成**三种布局**：力导向（默认，不变）、放射状（种子居中，按与种子的距离分环）、时间轴（按年份成列）。两种新布局是**确定性**的——同一份数据、同样的参数，两次排布逐点一致（容差 `1e-9`）。排法规则见 [`docs/specs/layout-modes.md`](docs/specs/layout-modes.md)，"为什么确定性布局不走力引擎"见 [ADR-0008](docs/adr/0008-deterministic-layout-modes.md)。

### 新增

- **`modules/layout-modes.js`（`ZoteroGraphLayoutModes`）**：放射状与时间轴的坐标计算，零 DOM 零 Zotero，闭式规则、无随机、无迭代。放射状用多源 BFS 跳数 + 关联度三档复合半径，沿阿基米德螺旋铺开（弧长间距恒 46px，换档抬圈 64px），孤立节点单独落在最外环带；时间轴按年份升序成列，**缺年份的节点统一进最左列，绝不丢弃**，列宽/行高按列数与最大列密度自适应（56–148 / 64–72），列头年份由 `layout.columns` 驱动。接口见 [`docs/api/layout-modes.md`](docs/api/layout-modes.md)。
- 图谱窗口工具栏加「布局」下拉框（`force` / `radial` / `timeline`），默认仍是力导向——升级后打开窗口不会发现图变了个样。文案走插件自带 FTL，中英各 9 条，无硬编码。
- 时间轴列头与列刻度；放射状孤立节点的虚线描边 + 按需出现的图例项。导出 SVG 同步补了 `.zg-node.isolated`、`.zg-column-label`、`.zg-column-tick` 三条样式，否则脱离 `style.css` 打开会丢。
- `tests/layout-modes.test.mjs`（18 条）与 `tests/xhtml-wellformed.test.mjs`（6 条）。前者除了两种新布局各有"同输入两次逐点一致"，还把力导向的确定性边界钉住：固定迭代次数时两次结果一致、迭代次数一变坐标就变——屏幕上两次形状不同来自帧预算，不是随机量，这正是新布局不借力引擎的理由。后者是因为本轮踩到"裸布尔属性让整窗白屏"（`<span hidden>` 必须写成 `hidden="hidden"`）——这类错误在 Zotero 里是白屏，不是小瑕疵。

### 变更

- **切布局不清状态**：选中节点、筛选条件、详情面板、主题、缩放全部保留；确定性布局不进 rAF（`render()` 只 `paintLayout(true)` + `fitView()`），切换耗时 300 节点 9.7ms / 7.2ms。
- **切回力导向从当前坐标续算**：不重置成螺旋初值，形状连续演化过去；只有用户主动点「重新生成布局」才重排。
- **力参数滑块在确定性模式下禁用并给理由**（"没有物理过程"）：不做"能拖却没反应"。切回力导向时滑块值原样恢复。
- `setView` 缩放下限 0.25 → 0.05，`fitView` 对确定性布局用 `layout.contentBox`：宁可字小，也不能让用户切完布局自己去找图。
- 布局模式只存在窗口状态里，**不写偏好**：这是"这次换个角度看看"的临时视图，不是设置。

### 测试

- 全量 **166/166** 全绿；`node --check` 覆盖 `modules/layout-modes.js`、`content/graph.js`、`bench/harness.js`、`bench/run-modes.mjs`、`bootstrap.js`、`modules/core-registry.js`。
- 耗时（`bench/COMPARISON.md` 同一份报告）：300 节点 放射状 9.7ms / 时间轴 7.2ms，判据是 <200ms；500 节点 13.6 / 12.3ms，四档全部 `全图在视口内`。
- 真机（Zotero 10.0.6 / Win11 / 本机库 108 节点 399 边）：三布局 × 浅深两套截图、七项交互逐项确认、六份导出件框内自检与浏览器打开核对，见 [`docs/assets/verification/`](docs/assets/verification/README.md) 与其中的 `layout-session.txt`。

## [0.2.0] - 2026-12-12

图谱窗口撑到 300 节点：300 节点收敛 26.4s → 1.2s，布局仍在跑时拖节点 15.8 → 56.1fps。数字与口径见 `bench/COMPARISON.md`，方案与否决理由见 `docs/specs/graph-performance.md`。

### 性能

- **布局与绘制拆成两层**：新增 `modules/force-layout.js`（`ZoteroGraphForce`，零 DOM 零 Zotero），只回答「坐标算成什么」；`content/graph.js` 只回答「坐标怎么画」。60 节点档与改造前逐位一致（黄金样本 `tests/fixtures/force-60-t277.json` 守着）。同时为将来的放射状/时间轴视图留了口子：`create(spec)` 接受 `positions` 钉死初始坐标。
- **边批量绘制**：同类边合并成 3 条 `<path>`（普通 / 种子 / 选中路径），一帧只写 2–3 个 `d`；节点只在位移 ≥0.05px 时写 `transform`。300 节点 SVG 元素 2360 → 1204。
- **收敛判据加「连续 3 轮几乎不动」**：改造前必须硬跑满 277 帧（alpha 1 → 0.02），现在 alpha 到底或图不动就停；每帧迭代数按规模上调（≤90 两轮 … >380 五轮），不是靠砍精度换的。
- **世界尺寸与受力按 `sqrt(N/60)` 标定**：300 个节点挤在 800×600 里必然糊成一团，这不是布局算法能救的。斥力 `×scale²`、弦长 `×scale`、向心引力 `/scale`，滑块值仍是「60 节点下的手感」。
- **构图改倒排索引 + IDF 预算**：相似边配对先按共现次数剪枝，300 候选构图 3043ms → 265ms；输出与原实现逐位一致（5 组黄金样本）。
- 收敛时打一行日志：`layout converged in …ms, frames=…, iterations=…, nodes=…, algorithm=…`，真机排障按这行对账。

### 变更

- 节点上限默认 60 → **300**（`maxNodes`，设置面板范围 10–800）；候选池默认 60 → **400**（`maxCandidates`，范围 20–1000）。想回到轻量档把两个值调回去即可，行为与旧版一致。
- `resetView()` 改为把**整个模型空间**装进画布。原来固定写 `(0,0,1)`，大图有一半节点在屏幕外，且 `fitView` 的最小缩放 0.25 也兜不住放大后的模型空间。
- 布局收敛后自动 `fitView` 一次；用户一动视图（拖拽/滚轮/方向键/缩放按钮/`0`/`F`）就取消，不再抢视图。
- 导出 SVG 自补样式与背景：非缩放描边、标签颜色（跟随主题）、选中环、画布底色。之前导出件脱离 `style.css` 打开会丢这些，深色主题下表现为白底浅字。
- **导出改为直接落盘**（`<Zotero 数据目录>/export/`，重名自动加序号，路径回显在状态栏）。原来的 `<a download>` 在 Zotero 的 chrome 窗口里被吞——点击不报错、也没有文件；`nsIFilePicker` 在本机桌面会话里 `show()` 永远不 resolve（Zotero 自带的「导出文献库」同样弹不出）。真机实测 108 节点导出 SVG 49496 字节，浏览器打开与屏幕一致。见 [`troubleshooting.md` §M](docs/troubleshooting.md)。

### 测试

- 新增 `tests/force-layout.test.mjs`（10 条）、`tests/similarity-build.test.mjs`（7 条）；模块登记与黄金样本同步更新。全量 **142/142**。
- 新增 `bench/`（固定数据集 60/150/300/500、无头浏览器测量、`COMPARISON.md` 生成器），基线数据入库可复跑。

## [0.1.3] - 2026-12-12

### 修复

- **模块双实例（0.1.2 的根因，不是症状）**：图谱窗口的 boot 脚本曾把 `cache`/`identity`/`relations`/`similarity`/`openalex`/`semantic-scholar` 又 `loadSubScript` 一遍到自己的 `window`，同进程存在两份带状态的模块，界面表现是「面板抓了 A、窗口抓了 B、关窗后 A 的数据没了」。
  现在共享模块只由 `bootstrap.js` 加载一次，引用登记在 `Zotero.__zoteroGraph`（新增 `modules/core-registry.js`）；窗口用 `content/graph-boot.js` 把同一批引用挂到 `window`，再只加载视图控制器 `content/graph.js`。**不再有任何窗口级模块加载路径**。
- 窗口启动失败不再静默：缺核心、缺模块、旧版槽位、`graph.js` 加载失败，都会把具体原因写到 `#bootStatus`（例如「模块缺失：cache…」「插件核心未登记…请完全重启 Zotero」），且**不回退**到逐个加载——回退会把双实例重新引进来。
- `semantic-scholar.js` 改由插件作用域预加载，窗口不再自备一份；`shutdown` 先关图谱窗口再清槽位，禁用再启用拿到新对象。
- `cache.init()` 改为读盘一次 + 并发合流：单例后两个入口都会调它，重复读盘会用旧快照覆盖 `disk`，把另一侧刚写入、`save()` 还在飞的 key 抹掉。`tests/cache-init.test.mjs` 守住。

### 保留

- `relations.js` 的读盘合并、共享写队列、`Services.obs` 变更广播**保留**：不再是主防线，作为「将来有人又加载第二份时仍不丢数据」的护栏；`tests/relations-persist.test.mjs` 继续跑。

### 测试

- 新增 `tests/module-registry.test.mjs`、`tests/graph-boot.test.mjs`（20 条）：跨作用域同一引用、一侧写入另一侧零延迟可见、缺失可读报错、启动器只加载视图控制器。
- 全量 125/125。

## [0.1.2] - 2026-12-11

### 修复

- **引用/施引数据在重读或重启后丢失**：`modules/relations.js` 被加载进两个互不相干的全局（插件作用域 + 每个图谱弹窗），两份各自只读一次盘、写的时候整文件覆盖，后写的一方会把另一方保存的条目抹掉。现在写盘改为「读盘 → 合并 → 原子写」（同 key 取 `updatedAt` 更新者），写队列挂在 `Zotero` 单例上供所有副本共用，删除用 `removed` 时间戳防止旧副本复活。
- 并发 `init()` 互相冲掉结果：合并为单个 in-flight promise；读盘失败时不再清空内存里可用的条目。
- 保存结果不再"假装成功"：`saveForItem()` 写完回读校验，返回值带不可枚举的 `persisted`，失败时界面显示"写入本地存储失败，重启后会丢失"。
- 条目缺少 `libraryID`/`key` 时 `saveForItem()` 明确抛错（原来静默返回 `null`，界面仍显示已保存）。

### 新增

- 写完通过 `Services.obs` 广播 `zotero-graph:relations-changed`，其它副本自动失效重读，弹窗与面板不再各看各的。
- 图谱空态的「重新读取本地数据」现在会带上文件里现有多少篇文献的记录，便于区分"没读到"和"本来就没有"。
- 极简审计日志 `<profile>/zotero-graph-relations.log`：每次读盘/写盘各一行（Windows 上 Zotero 的 `-ZoteroDebugText` 不落文件，这是唯一能事后确认"到底读了几条、写成功没有"的途径）。
- 启动时预读一次关系数据，栏目首次挂载不用等读盘。

## [0.1.1] - 2026-12-11

### 修复

- 「引用与施引」抓取成功、下方「关系图谱」仍显示"暂无关系数据"：两栏各自只在挂载时读一次本地记录，抓取后只重绘列表栏。现在落盘成功会主动刷新图谱栏（走宿主 `onInit` 下发的 `refresh`，拿不到时 DOM 兜底重挂）。
- 图谱栏空态只给"去另一栏点击获取"的引导，在数据其实存在时是误导：改为区分状态，并加「重新读取本地数据」（`Relations.reload()` 强制重读磁盘，不联网）。

### 新增

- 两栏折叠摘要统一显示 `引用 N · 施引 M`，数字不一致就说明有一栏读的是旧数据。
- `ZoteroGraph.refreshSection(paneID)` / `trackSectionRefresh()`：按 section 实例登记刷新入口，已销毁实例自动跳过并剔除。

## [0.1.0] - 2026-12-11

首个可用版本，在 Zotero 10.0.6（Windows 11）真机验证。

### 新增

- 条目列表右键菜单"生成文献关联图谱…"：选中 1 条或多条即可触发，开窗后自动开始生成；未选中/只选笔记时隐藏并禁用。
- 条目窗口两个栏目："引用与施引"（分类列表、方向/库内徽标、按需抓取）、"关系图谱"（种子轮毂 + 左右两列 SVG）。
- 引用/施引持久化：`<ProfD>/zotero-graph-relations.json`，按 `<libraryID>-<itemKey>` 分桶，每条记录标注 `type/relation/direction/label` 与本地匹配结果。
- 独立图谱窗口：多种子构图、力导向布局、最短路径高亮、关键字与库内状态筛选、CSV/SVG 导出、条目导入。
- 双数据源：OpenAlex（默认，免 key）+ Semantic Scholar（可选，需 key），主源失败自动回退。
- 图谱窗口自带 `--zg-*` 主题令牌，跟随 Zotero 外观偏好（深色/浅色/跟随系统）实时切换。

### 修复

- 条目面板有数据、右键生成图谱却报"没有可用的参考文献/施引文献"：`normalize()` 改为幂等，候选池改走 `candidatesFromRaw()`，并新增本地兜底构图。
- 图谱窗口空白：`registerChrome` 注册根改为 `rootURI + 'content/'`，弹窗内二次 `loadSubScript` 并显示可见错误条。
- 点击"生成图谱"无可见变化：网络层改用 `Zotero.HTTP.request`，进度与错误写入画布中央横幅。
- 暗色主题下文字不可读：弃用 Zotero 7 已移除的设计令牌。
- 拖拽过的节点不响应力参数：力参数变化时 `unpinAll()`。
- 栏目正文空白：FTL header 改为只写属性形式。
- 离线 `demo.html` 有节点无连线：数据补 `id` 字段。

### 已知限制

- 共引为邻域近似（抽样 `maxCitingPapers` 篇施引文献），非全库共引。
- 记录不同步到其他设备；"疑似"匹配不自动合并。
- 未实现摘要 embedding 与 PNG 导出。
