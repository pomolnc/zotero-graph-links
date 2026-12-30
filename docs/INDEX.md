# 文档索引

> Agent 写文档前先查此文件，找到内容归属。找不到就先在这里登记一行，不要直接塞进 `README.md`。

## 文档地图

| 文档 | 一句话说明 | 什么时候更新 | 当前状态 |
|---|---|---|---|
| `../AGENTS.md` | agent 入口：命令、约定、禁忌、工作流 | 约定或禁忌变化时 | 已填 · 2026-12-29（测试 458/458） |
| `../README.md` | 对外门面：定位、三入口、快速开始、导航 | 仅入口/安装方式变化时 | 已填 · 2026-12-11 |
| `../CONTRIBUTING.md` | 协作流程：分支、提交、自查、PR、发布 | 团队流程变化时 | 已填 · 2026-12-11 |
| `../CHANGELOG.md` | 版本记录 | 每次发版 | 已填 · 2026-12-29（Unreleased：item-pane/graph.js 两轮 TDD 拆分、新建条目自动抓取开关、条目面板多轮界面调整、云端同步阶段 2–5 与故障注入/重试退避/性能加固） |
| `assets/verification/README.md` | 真机验证截图与对应验证点（含 0.2.0 性能改造、0.3.0 布局模式、0.4.0 总览、0.5.0 d3-force、0.6.0 时间轴年表散点图、P0/P1 持久化 v2 迁移、P2 快照重算与冲突提示/徽标真机、全库挖掘后总览与面板真机、云端同步可行性验证与阶段 2/3/4/5 复检、双设备实测、故障注入与性能基准） | 新增截图时 | 已填 · 2026-12-27 |
| `architecture.md` | 分层、数据流（离线链路 + 可选云端同步）、模块依赖、已知限制 | 模块边界或数据流变化时 | 已填 · 2026-12-27 |
| `configuration.md` | 首选项、阈值语义、力参数与调参速查、数据持久化配置与迁移说明（含云端同步偏好、重试退避常量与状态文件） | 新增 pref 或调参口径变化时 | 已填 · 2026-12-27 |
| `compatibility.md` | Zotero 10 API 适配矩阵、权限、发布约束 | Zotero 升级或踩到 API 差异时 | 已填 · 2026-12-15 |
| `onboarding.md` | 环境搭建、开发模式、调试、真机验证脚本 | 流程或依赖变化时 | 已填 · 2026-12-15 |
| `troubleshooting.md` | 症状索引 + 分层排障 + 日志关键字总表（§O 云端同步排障：自动重试/重试耗尽/部分失败） | 每遇到一个新坑 | 已填 · 2026-12-27 |
| `competitive-analysis.md` | 与 Zotero-Citation-Graph / Zotero-reference-graph 的功能、算法、优劣与改进方向对比 | 参照项目有新版本、或本项目补齐 P0 项时 | 已填 · 2026-12-11 |
| `api/README.md` | 模块接口总览、全局对象表、模块依赖（含 4 个同步模块与图谱窗口 5 个辅助模块） | 导出函数或模块增删时 | 已填 · 2026-12-29 |
| `api/auto-fetch.md` | 新建条目自动抓取（`modules/auto-fetch.js`）：开关偏好与默认值、Notifier 行为、批量/突发护栏、API 与测试 | 自动抓取行为或护栏变化时 | 已填 · 2026-12-29 |
| `api/core-registry.md` | 进程级模块登记表（`Zotero.__zoteroGraph`）：publish/bind/clear 语义 | 模块加载方式、槽位结构变化时 | 已填 · 2026-12-12 |
| `api/bootstrap-main.md` | 生命周期与入口层（`bootstrap.js` / `main.js`，含同步模块加载与 `initSync/shutdownSync`） | 菜单、栏目注册、窗口打开逻辑、同步接线变化时 | 已填 · 2026-12-27 |
| `api/openalex.md` | 默认数据源接口 | 端点、缓存 key、归一化字段变化时 | 已填 · 2026-12-11 |
| `api/semantic-scholar.md` | 备用数据源接口 | 同上 | 已填 · 2026-12-11 |
| `api/similarity.md` | 相似度与构图纯函数 | 算法或边权口径变化时 | 已填 · 2026-12-17 |
| `api/graph-layout.md` | 图谱几何/截断/样式纯函数（原内联在 item-pane） | 布局常量、截断口径、配额规则变化时 | 已填 · 2026-12-12 |
| `api/force-layout.md` | 力导向适配层（d3-force 引擎、手动调度、钉死/边界、拖拽 alpha、按规模标定） | 力常数、引擎版本、算法选择、世界尺寸口径变化时 | 已填 · 2026-12-15 |
| `api/layout-modes.md` | 确定性布局纯函数（放射状/时间轴年表散点图：闭式坐标、布局对象契约、常数表） | 布局常数、返回字段、新增确定性模式时 | 已填 · 2026-12-16 |
| `api/identity.md` | 本地库索引与匹配（冲突键/同库优先、导入查重与复用、占位 DOI 过滤、标题模糊匹配倒排快速路径、索引指纹与跨会话匹配缓存） | 匹配优先级或导入行为变化时 | 已填 · 2026-12-17 |
| `api/overview.md` | 全库/全分类总览构图模块（身份归并、边证据、覆盖率、截断、快照库归属/DOI 校验、冲突计数） | 导出函数、覆盖字段或截断规则变化时 | 已填 · 2026-12-17 |
| `api/relations.md` | 引用/施引落盘格式（v2 元数据去重、v1 迁移备份、截断统计、localConflicts、reload 读盘短路） | JSON 结构或字段变化时 | 已填 · 2026-12-17 |
| `api/sync-format.md` | 云端同步笔记格式（`zgl-sync/1`）、可移植键、纯 JS 编解码与 sha256（含阶段 5 编解码热点优化）、`projectEntry`/`encodeEntry`/`encodeTombstone`/`parseNote`/`decodeEntry`/`mergeDecision` | 笔记格式、载荷字段或合并判定变化时 | 已填 · 2026-12-27 |
| `api/sync-merge.md` | 远端载荷合入本地（`mergeRemoteEntry` 保留 `local*`/新记录 `missing`/元数据回退/`noop`、`applyTombstone`） | 合并规则或返回形状变化时 | 已填 · 2026-12-27 |
| `api/sync-store.md` | 同步状态文件、专用分类确保/重建、同步笔记创建/回收与分类扫描分组 | 状态文件字段或扫描/分类逻辑变化时 | 已填 · 2026-12-27 |
| `api/sync.md` | 同步编排（生命周期、防抖上传、Notifier 拉取、`syncNow` 计划/合并/回声抑制、失败重试与指数退避、状态查询与 UI 接线） | 编排流程、防抖、回声判定、重试策略或状态形状变化时 | 已填 · 2026-12-27 |
| `api/item-pane.md` | 条目窗口两栏目渲染（含截断底栏提示、重复候选徽标、徽标映射唯一来源、可折叠列表项、排序与分页加载更多；缩略图视图与样式已拆出） | 栏目 UI、徽标、SVG 布局变化时 | 已填 · 2026-12-29（拆分 mini-graph/pane-style） |
| `api/mini-graph.md` | 交互式缩略图谱视图（`modules/mini-graph.js`，原 `item-pane.buildMiniGraphView`）：常量、`createView` 控制器契约、指针/缩放/拖拽语义、与 item-pane 的边界 | 缩略图交互、视图控制器字段变化时 | 已填 · 2026-12-29 |
| `api/pane-style.md` | 条目面板样式常量（`modules/pane-style.js`）：`CSS_ID`/`css`、`ensureStyle` 注入与缺失兜底、空白回归两条硬约束、设计令牌清单 | 面板 CSS 规则或样式注入方式变化时 | 已填 · 2026-12-29 |
| `api/cache.md` | TTL 缓存（共享写队列、写前合并、过期清理、wrap 去重） | key 规则或失效策略变化时 | 已填 · 2026-12-16 |
| `api/graph-ui.md` | 图谱窗口控制器（`content/graph.js`，含工具栏同步徽标；标签/详情/toast/导出/时间轴绘制已薄委托给 5 个辅助模块） | 交互、筛选、操作按钮、导出、主题逻辑变化时 | 已填 · 2026-12-29（拆分 5 个辅助模块） |
| `api/graph-labels.md` | 图谱窗口节点标签与预算（`modules/graph-labels.js`）：`shortLabel`/`nodeLabel`/`labelBudget`/`pickLabeledNodes` | 截断口径、标签预算档位变化时 | 已填 · 2026-12-29 |
| `api/graph-detail.md` | 图谱窗口详情栏 DOM 构建（`modules/graph-detail.js`）：空态/徽标/关键数字/折叠「更多信息」/`populate` | 详情栏字段、徽标或折叠区行序变化时 | 已填 · 2026-12-29 |
| `api/graph-toast.md` | 图谱窗口右下角通知（`modules/graph-toast.js`）：`show`/`dismiss`/`clear`、定时器挂 `state.toastTimers` | 通知交互或默认时长变化时 | 已填 · 2026-12-29 |
| `api/graph-export.md` | 图谱窗口导出（`modules/graph-export.js`）：CSV 列、导出件样式表、SVG 序列化、落盘与下载回退 | CSV 列、样式规则或落盘路径变化时 | 已填 · 2026-12-29 |
| `api/graph-timeline-paint.md` | 时间轴年表散点图 SVG 构建（`modules/graph-timeline-paint.js`）：背景层 + 标注层、`id → 标注组` | 时间轴图形元素、层级或文案兜底变化时 | 已填 · 2026-12-29 |
| `mine-citations.md` | 全库扫描（学术文献/书籍 vs 研报/专利等）与批量引用挖掘脚本 `scripts/mine_citations.py`：分类口径、命令、缓存/断点/预算、上限与已知边界 | 脚本参数、分类类型或数据源变化时 | 已填 · 2026-12-17 |
| `adr/` | 架构决策记录（12 篇；0003 含 v2 持久化增补、0009 含 P2 快照校验增补） | 做选型或推翻旧决策时新建 | 0001–0012 |
| `specs/item-context-menu.md` | 条目右键菜单规格 | 菜单行为变化时 | 已填 · 2026-12-11 |
| `specs/item-pane-sections.md` | 条目窗口两栏目规格（列表徽标含重复候选、键盘入口、交互式缩略图与详情区） | 栏目内容变化时 | 已填 · 2026-12-28（交互式缩略图/详情区） |
| `specs/graph-canvas.md` | 图谱画布交互、尺寸映射、力参数、筛选即时生效、线宽、大规模批量绘制 | 交互或渲染规则变化时 | 已填 · 2026-12-16 |
| `specs/layout-modes.md` | 布局模式规格：三种模式、放射状环序与螺旋、时间轴年表散点图（年份轴/点阵/关键标注/未知年份附录）、确定性定义、切换语义 | 排法规则或布局常数变化时 | 已实现 · 2026-12-16 |
| `specs/graph-performance.md` | 性能规格：基线数字、拆账、方案、否决项、验收判据、0.5.0 d3-force 迁移对比、0.6.0 时间轴重设计、总览匹配缓存与读盘短路 | 性能口径或上限变化时 | 已填 · 2026-12-17 |
| `specs/library-overview.md` | 总览规格：三类边有没有证据、覆盖率怎么算与三层展示、上限与截断、身份与陈旧匹配、冲突同库优先与导入查重、快照校验与冲突可见 | 边的定义、覆盖口径或面板层级变化时 | 已填 · 2026-12-17 |
| `specs/visual-language.md` | 界面视觉语言：书房纸感方向、颜色/字号/圆角/间距令牌、组件状态规则、时间轴图样式、可收拢范围、界面术语表 | 加控件、改配色、改尺度、改结构或改文案时 | 已填 · 2026-12-16 |
| `specs/cloud-sync.md` | 云端同步规格：官方同步机制调研、借道独立笔记（专用分类 + `zgl-sync/1` 分片 + 墓碑 + 只增不改修订）、真实数据与真机可行性验证、阶段 2–5 生产模块（`modules/sync-{format,merge,store}.js`、`modules/sync.js`）与编排/UI 接入、双设备实测、故障注入与重试退避、性能基准、验收与遗留项 | 实现云端同步或调整同步载荷/合并规则时 | 已填 · 2026-12-28（阶段 1–5 完成并合入 main：377/377；双设备自动化 6 条 + 真机 7 轮 57 项；故障注入单测 9 条 + 真机 5 轮 48 项；性能基准 §4.7；旧机全量重传 695 条经 Zotero 服务器到新机已确认；插件侧新机合并复验待做） |
| `specs/acceptance-checklist.md` | 发布前验收清单（含云端同步（实验性）条目） | 每次发版前勾选并补充 | 已填 · 2026-12-27 |
| `specs/module-singleton.md` | P0-3 规格：模块双实例的根因、core 单例设计、验收判据 | 动模块加载方式时 | 已实现 · 2026-12-12 |
| `reviews/ux-review-2026-12-24.md` | 0.6.0 挑剔用户视角的体验评价：分维度评分、16 条问题清单、三档改进建议 | 大改界面或修复 P0/P1 后复审 | 已填 · 2026-12-24 |

## ADR 列表

| 编号 | 决策 |
|---|---|
| `adr/0001-openalex-as-default-provider.md` | 默认数据源选 OpenAlex，Semantic Scholar 作可选备用 |
| `adr/0002-http-via-zotero-http-request.md` | 外部请求统一走 `Zotero.HTTP.request`，不用 `fetch` |
| `adr/0003-relations-json-storage.md` | 引用/施引落盘为 profile 下单个 JSON，不写条目字段；2026-12 增补 v2 元数据去重与迁移 |
| `adr/0004-self-contained-theme-tokens.md` | 图谱窗口自带 `--zg-*` 令牌并读 Zotero 外观偏好 |
| `adr/0005-idf-weighted-jaccard.md` | 用 IDF 加权 Jaccard 近似共引/耦合，不做全库共引 |
| `adr/0006-module-loading-strategy.md` | `bootstrap.js` 预加载模块 + 弹窗内二次 `loadSubScript`（已被 0007 取代） |
| `adr/0007-single-instance-module-registry.md` | 模块只加载一次，窗口绑定 `Zotero.__zoteroGraph` 里的同一批引用 |
| `adr/0008-deterministic-layout-modes.md` | 确定性布局（放射状/时间轴）不走力引擎，单开零 DOM 的 `layout-modes` |
| `adr/0009-overview-identity-and-staleness.md` | 总览节点身份 = `libraryID-itemKey`；陈旧快照每次重算、只读不回写；2026-12 增补快照库归属/DOI 校验与冲突可见 |
| `adr/0010-d3-force-engine.md` | 力导向引擎迁到 d3-force v3，esbuild 打经典 IIFE 随包分发；适配层保留原接口 |
| `adr/0011-timeline-dot-chart.md` | 时间轴改为年表散点图（年份轴 + 点阵 + 关键标注 + 未知年份附录），弃列图/折线/热力/甘特/桑基 |
| `adr/0012-cloud-sync-via-notes.md` | 云端同步借道 Zotero 官方数据同步（个人文库专用分类 + 只增不改的独立笔记 + 墓碑），否决 Web API 直传/附件/WorkBuddy 云/原地改笔记 |

## 登记规则

1. 新文档先在上表加一行（说明 + 何时更新 + 状态）。
2. 状态用 `已填 / 占位 / 待补充 / 空`，并带最后更新日期。
3. 单文件超 300 行：拆子文件并在本表登记，不要留超长单文件。
