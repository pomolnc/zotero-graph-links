# 真机验证截图

Zotero 10.0.6 / Windows 11，示例条目为公开文献（Attentional networks / Attention Is All You Need 等），不含个人库敏感内容。

| 文件 | 对应验证点 |
|---|---|
| `menu-zoom.png` | 条目列表右键菜单出现分隔线 + "生成文献关联图谱…" |
| `graph-dialog.png` | 右键点击后图谱窗口自动开跑并出图（55 节点 / 220 边） |
| `pane-refs2-crop.png` | 条目窗口"引用与施引"栏目：两组折叠、方向与库内徽标、`引用 N 条 · 施引 M 条` |
| `pane-net5-crop.png` | 条目窗口"关系图谱"栏目：种子轮毂 + 左蓝（引用）右紫（施引）两列，无标签重叠 |
| `final-verify-pane.png` | 两栏目并存时的条目面板整体布局 |
| `theme-dark.png` | 深色主题下图谱窗口配色（`data-theme=dark`，无 `[库内]/[疑似]/[未]` 后缀） |
| `singleton-graph-window.png` | 0.1.3 模块单例：第二次 boot 的图谱窗口正常出图（55 节点 / 220 边），无「插件核心未登记」横幅 |
| `singleton-pane-after-window.png` | 0.1.3 关窗后回到面板：A 的引用列表与缩略图谱仍在（窗口对 B 抓取没有冲掉面板数据） |
| `singleton-pane-shared-timestamp.png` | 0.1.3 跨作用域同一对象：面板里该条目页脚显示「更新于 2026-12-12 12:31」，正是图谱窗口最后一次保存的时间；面板进程 12:23 启动后没有再读盘，说明两边读的是同一份 `relations.data`，而不是各自的副本 |
| `singleton-session.txt` | 0.1.3 日志摘录：`core registry published, modules=8`、3 次 boot 全部 `modules bound`、本会话 `init` 仅 1 行、`save` 递增；附修复前 4 次 `init` 对照 |
| `perf-real-108-nodes.png` | 0.2.0 性能版：完全重启后真实库出图，108 节点 / 399 边，自动适应视图 74%，种子居中带蓝环、主题簇可辨 |
| `perf-real-zoom.png` | 0.2.0 滚轮缩放 74% → 85%：标签变清楚、连线随缩放变细（`non-scaling-stroke` 仍生效） |
| `perf-real-drag.png` | 0.2.0 拖拽种子节点到左下：节点跟随指针，连线实时跟随不断裂，其余节点按力参数重排 |
| `perf-real-export-status.png` | 0.2.0 导出落盘：状态栏回显 `已导出：D:\Zotero\export\zotero-graph.svg`（不再依赖系统对话框） |
| `perf-real-svg-in-browser.png` | 0.2.0 导出件用浏览器单独打开：矢量、连线可见、深色底浅字、与屏幕一致 |
| `perf-session.txt` | 0.2.0 真机会话摘录：抓取审计日志 `init/save ok items=4`、图谱统计、导出文件大小与 SVG 元素计数、环境限制说明 |
| `layout-radial-light.png` | 0.3.0 放射状（浅色）：种子居中 58%，同心环完整在框内，力参数四控件灰掉并有提示，状态栏回显「放射状布局（种子居中，按跳数与关联度分环）」 |
| `layout-radial-light-zoom-pan.png` | 0.3.0 放射状浅色下滚轮 58% → 81% + 空白处拖拽平移：环心随指针位移，标签不糊 |
| `layout-timeline-light.png` | 0.3.0 时间轴（浅色）：49%，列头 1993/2005/2010/2015/2020/2025/2026，状态栏「时间轴布局（按年份成列，未知年份在最左）」 |
| `layout-force-light.png` | 0.3.0 切回力导向（浅色）：滑块恢复可用、状态栏「力导向布局（从当前坐标续算）」，形状接在离开时的坐标上继续收敛 |
| `layout-radial-dark.png` | 0.3.0 放射状（深色）：切换后选中态与详情面板不掉（面板仍是切之前那条文献） |
| `layout-timeline-dark.png` | 0.3.0 时间轴（深色）：Tab 选节点后按 F 适应视图，整张图落在视口内 |
| `layout-force-dark.png` | 0.3.0 力导向（深色）：三个布局来回切完再回来，滑块提示文案换回「拖动滑块即时重算并解除已固定节点」 |
| `layout-radial-dark-zoom-pan.png` | 0.3.0 深色下缩放 + 平移：同心环偏心位移，证明平移不是重排 |
| `layout-dblclick-opens-item.png` | 0.3.0 放射状下双击种子节点：Zotero 主窗前置并定位到该条目（双击打开在三布局下走同一条命中逻辑） |
| `layout-export-light-radial-in-browser.png` | 0.3.0 浅色放射状导出件用浏览器单独打开：#ffffff 底、深字、同心环与屏幕一致、无裁切 |
| `layout-export-dark-radial-in-browser.png` | 0.3.0 深色放射状导出件同上（深底浅字，`background` 由 `exportSvgString` 补的 `<rect>` 提供） |
| `layout-export-dark-timeline-in-browser.png` | 0.3.0 深色时间轴导出件：列头年份在最外环外侧仍可读，`zg-column-label` 样式随导出件内联 |
| `layout-export-light-status.png` / `layout-export-dark-status.png` | 0.3.0 导出落盘回显（`已导出：D:\Zotero\export\zotero-graph-N.svg`），浅深各一条 |
| `layout-edge-timeline-unknown-years.png` | 0.3.0 缺年份边界（合成数据 33 节点，`bench/edge-cases.html`，与窗口同一份 `paintLayout`/`style.css`）：抹掉 6 个节点的年份后，列序为 `["未知",1998,…,2023]` 共 16 列，33 个节点一个不少，最左列头 `year unknown` |
| `layout-edge-radial-isolated.png` | 0.3.0 孤立点边界（同上合成数据）：追加 3 个零边节点，结果为 `孤立 3`，三者落在最外环带（明显在正常环之外）且虚线描边，图例出现「孤立（与图中其他文献无连线）」，没有一个被丢或叠在原点 |
| `bench/shots/modes-300-radial-{light,dark}.png`、`modes-300-timeline-{light,dark}.png` | 0.3.0 判据 ③ 里「至少一张 200 节点以上」的那份证据：300 节点合成数据，两种新布局 × 浅深各一张，走 `bench/run-modes.mjs` 与窗口同一个 `paintLayout` 渲染。**本机真实库只有 108 节点，凑不出 300**，所以这四张是 bench 产物，不是真机窗口 |
| `perf-full-graph.txt` | 0.3.1「全图」卡死修复取证：修复前分阶段耗时（`persistRelations +17824ms`，其余毫秒级）、修复后同种子同清单 `+63ms`、两个真实入口 246/252ms 且 `IsHungAppWindow` 40 次采样全 `hung=no`、114 行 CSV 分类结果零差异的比对输出、打点清理说明 |
| `perf-full-graph-real.png` | 0.3.1 清理打点后重新部署的真机复跑：右键「生成文献关联图谱…」出图 108 节点 / 399 边，状态栏「完成：108 个节点，399 条边」，窗口可交互（悬停出 tooltip），无「未响应」 |
| `perf-full-graph-raw.log` | 0.3.1 原始审计日志（`ProfD/zotero-graph-relations.log`）：修复前后两段 `[perf]` 逐行原始记录，不加工 |
| `layout-session.txt` | 0.3.0 真机会话摘录：外观浅/深切换与还原（`browser.theme.toolbar-theme`）、三布局状态栏回显逐条核对、七项交互逐项结果、六份导出件的框内自检（k 与节点包围盒）、浏览器打开核对、两条需要说明的口径 |

| `overview-collection-radial-dark.png` | 0.4.0 总览·当前分类（4 篇）放射状：`纳入 4 / 4 · 已抓取 4 · 无记录 0 · 孤立 0`，`边的证据：库内引用 5（双向互引 2 · 单向 3）· 文献耦合 5 · 共被引 0`；三个外层节点 120° 均分，不再挤在一条弧上 |
| `overview-collection-timeline-dark.png` | 0.4.0 同上切时间轴：列头 2005 / 2025（每 5 年标一次，2007 列按规则不标），状态栏「时间轴布局（按年份成列，未知年份在最左）· 4 个节点, 10 条边」 |
| `overview-collection-force-dark.png` | 0.4.0 同上切力导向（重排后）：4 篇 268ms 收敛，选中节点的引用边带箭头（方向只在选中时画） |
| `overview-collection-radial-light.png` / `-timeline-light.png` / `-force-light.png` | 0.4.0 三种布局的浅色主题：主窗切浅色后总览窗口立即跟随（同一 `browser.theme.toolbar-theme` 观察者），配色与种子视图一致 |
| `overview-library-radial-dark.png` | 0.4.0 总览·整个库（4184 条目）：`纳入 136 / 4184 篇 · 已抓取 5 · 无记录 4179 · 孤立 120`，橙色行 `已截断：共 4048 篇未显示（其中有记录 0 · 无记录 4048）· 保留 136 篇，按连线数从多到少取，孤立条目另有配额`，`记录侧：… 未能识别 327 条` |
| `overview-isolated-detail-dark.png` | 0.4.0 判据「孤立点单独归置 + 可点选」：点零边节点后详情面板为 `连线数 0`、`抓取状态：从未抓取（没有保存过它的引用记录）`、`孤立原因：与图中其他条目没有任何已保存的引用关系…`；节点落在最外环带 |
| `overview-filter-isolated-dark.png` | 0.4.0 覆盖状态筛选：选「孤立」后状态栏 `筛选后：120 个节点, 0 条边` |
| `overview-library-timeline-dark.png` | 0.4.0 已知限制取证：4184 条目绝大多数无可解析年份，时间轴全部压进最左「未知」列，适应视图后 8%，退化成一根竖列（规格 §6 已写明，不作缺陷） |
| `overview-session.txt` | 0.4.0 真机会话摘录：覆盖面板逐字数字、三种布局与筛选/缩放（68→81→58→68%）/导出（CSV 12 列 120 行、SVG 43.9KB）/打开条目的逐项结果，以及「taskkill 后首次启动静默退出」的坑 |

| `d3-force-real-library-force.png` | 0.5.0 引擎迁移真机：Zotero 10.0.8 真实库（4202 篇）全库总览 154 节点/52 边，默认放射状切到力导向后 168 轮/alpha 0.0208/quiet 5 收敛，rAF 已停，无横幅；状态栏「力导向布局（从当前坐标续算）· 154 个节点，52 条边」 |
| `d3-force-real-library-drag.png` | 0.5.0 同上：真鼠标拖拽节点 1-KMNFR8RY（屏幕 735,919 → 1010,1050），松手后 pinned=true、fx=1261.67/fy=941.25、alpha=0.0134、timer=false、无 `.zg-node-dragging` 残留；被拖节点停在右侧，连线跟随 |
| `d3-force-real-library-timeline.png` | 0.5.0 同上切时间轴：154 节点/52 边一次算完不进 rAF；已知限制同 0.4.0（多数条目无年份压在最左列，适应视图 8%） |
| `d3-force-real-library-radial.png` | 0.5.0 同上切放射状：中心取连线数最多的条目，其余按跳数分环，42% 适应视图，无横幅 |
| `d3-force-real-library-force-back.png` | 0.5.0 同上切回力导向：167 轮/alpha 0.0212/quiet 4 收敛，连通节点从放射状落点续算（1 轮位移 1.8–2.9 模型 px），总览孤立环带按既有规则钉回；无横幅 |
| `d3-force-real-library-export-svg.png` | 0.5.0 真机导出 `zotero-graph-14.svg`（58,172 bytes）用 Edge headless 单独打开：深色底、154 个节点、孤立环带与屏幕一致 |
| `d3-force-real-library-export.csv` / `d3-force-real-library-export.svg` | 0.5.0 真机导出的原件：CSV 154 行 × 12 列（含 degree/inDegree/outDegree/fetched），SVG 为导出时刻力导向画面 |
| `d3-force-session.txt` | 0.5.0 真机会话摘录：部署 SHA-256、模块登记（`modules=11, missing=[]`, `ENGINE=d3-force@3.0.1`, `available()=true`）、构图/拖拽/切布局/续算/导出逐项数字、`converged in 960ms, frames=56, iterations=168` 调试日志、控制台过滤结果与本插件无关错误的说明 |

| `timeline-real-library-light.png` | 0.6.0 时间轴年表散点图真机（浅色，选中态）：总览 154 / 4207 篇（有记录 12 · 孤立 120 · 889ms），1987–2026 年份轴等宽 40 格、24 个有数据年份、20 个年份刻度数字与网格线，154 个点按年堆叠，12 条关键标注错行排在绘图区上方并带引线；选中「On the computatio…」后标注与点转焦点色，详情栏显示完整标题与 `被引 0 / 连线数 2` |
| `timeline-real-library-dark.png` | 0.6.0 同上深色主题（导出前画面）：深底纸感令牌下轴/点/标注/选中态可读，无节点标题糊团 |
| `timeline-real-library-export.svg` / `timeline-real-library-export.csv` | 0.6.0 真机导出原件：SVG 52,365 bytes（154 圆点、12 标注（1 选中）、32 文本、73 线、深底），内联 `.zg-tl-*` 且无 `.zg-column-*`；CSV 24,821 bytes = 155 行 × 12 列（与 0.5.0 同表头/同列数） |
| `timeline-session.txt` | 0.6.0 真机会话摘录：部署 SHA-256、11 模块 missing=[]、d3-force@3.0.1、时间轴 `layout.timeline` 数字（years 24 / range 1987–2026 / ticks 40 / labeled 20 / callouts 12 / unknown null）、DOM 核对（154 mark、12 callout、0 边、transform 已写）、缩放不改图表字号（11px/12px）、真鼠标拖拽 = 平移（view ±42.8/21.4，节点坐标不变、无 pinned）、导出件结构、环境备注 |
| `persist-v2-overview.png` | P0/P1 持久化加固真机：部署重启后全库总览 154 / 4207 篇（有记录 12 · 无记录 4195 · 孤立 120 · 1097ms），52 条边成簇、120 个孤立点在外环，已截断 4053 条有横幅明示；读取的是迁移后的 relations v2 |
| `persist-session.txt` | P0/P1 真机会话摘录：xpi SHA-256 与部署一致、11 模块 missing=[]、`relations.VERSION=2`、`findExisting`/`buildIndex`/`_sync` 可用、v1→v2 迁移（263,077 → 252,413 bytes，papers=481/items=12/records=538，`.v1.bak` 原样保留，审计 `save ok items=12 papers=481`）、总览 JS 口径数字、条目面板 46 行与页脚、临时文件清理 |
| `p2-overview-revalidated.png` | P2 持久化加固真机：全库总览 154 节点 / 52 边，回归数字与 P1 一致；展开统计详情显示「身份重算：本次认出 0 条当年未收录的记录、1 条重新确认，42 条沿用快照（条目仍在库）」与 495 条未能识别；警示行只有截断一条（`conflictRecords=0`，旧记录不误报） |
| `p2-overview-conflict-warning.png` | P2 冲突可见（内存注入演练，不改磁盘）：同一份真实库总览临时标记 1 条记录 `localConflicts=2` 后，警示行多出金色「身份冲突：1 条记录命中重复的本地条目（同一 DOI 或外部 ID 对应多个条目），已按同库优先、itemID 最小者取主选」 |
| `p2-pane-conflict-badge.png` | P2 面板徽标（同上内存注入演练）：选中条目 129（Pseudo-admittance…），引用列表第 9 行「Haptic Virtual Fixtures for Robot-Assisted Manipulation」显示「库内」+ 金色「重复候选 ×2」；其余未收录行不显示，旧记录不误报 |
| `p2-session.txt` | P2 真机会话摘录：0.6.0 xpi SHA-256 与部署一致、11 模块、relations.VERSION=2、maxPerType=300；占位 DOI 6 串→空串与真实库 4 条 `DOI='undefined'` 不再入索引；32 个冲突键；44 条快照候选校验（42 沿用 / 2 条 DOI 失配：1 条重算命中记 revalidated、1 条记 missing，unresolved 494→495）；`toRecord` 重复簇返回 `localConflicts=2`；冲突警示行/徽标注入演练与还原；relations.json 前后哈希一致且无 save 日志；临时文件清理 |
| `bench/shots/modes-300-timeline-{light,dark}.png`、`bench/results/modes-300-timeline.svg` | 0.6.0 重出：300 节点合成数据时间轴年表图（世界 926×390、缩放 86%、元素 999、全图在视口内、12 条标注） |

| `mine-overview.png` | 全库扫描/批量引用挖掘后真机：新 xpi（含匹配快速路径）打开全库总览 5840ms，`显示 600 / 4207 篇 · 有记录 660 · 无记录 3547 · 孤立 123`，截断行 `另有 3607 篇未显示（有记录 222 · 无记录 3385）`，冲突行 `37 条记录命中重复的本地条目`，600 节点稠密引用网 |
| `mine-item-pane-list.png` | 同上：选中挖掘写入的条目「Perfect static balancing using Cardan-gear spring mechanisms」（1-L6LA8AEU），「引用与施引」头部 `本文引用的文献 — 引用 (50 条)`，行内「库内」/「未收录」徽标与打开按钮 |
| `mine-item-pane-footer.png` | 同上：该条目底栏显示新 `truncated.limits` 文案「数据源返回 引用 50 · 施引 26，上限 引用 200 条 · 施引 20 条，已截断 6 条」，关系图谱 16 节点 / 32 条邻居关联边 / 15 条引用被引边 |
| `mine-session.txt` | 批量挖掘真机会话摘录：0.6.0 xpi SHA-256 9506fe2b… 与部署一致、重启日志 `init items=663`、relations.json 17,578,959 bytes（items 663 / papers 27111 / records 38874）、总览与面板逐项数字、237/237 测试 |
| `cloud-sync-spike/real-machine-probe.json` | 云端同步可行性验证主探针（2026-12-27，Zotero 10.0.8）：专用分类 + 3 条笔记（含 100,000 字符分片）创建/入库重读逐字符一致/自动同步 1.91s/修改升版 87980→87981/Notifier 事件（含 skipAutoSync）/笔记与同步分类不被当作常规条目/回收站与清空同步无错误/无残留 |
| `cloud-sync-spike/real-machine-bignote.json` | 100,307 字符单条笔记经 Web API `GET /users/3561009/items/<key>` 回读与发送逐字符一致（`exact=true`, `serverVersion=87989`），清理后偏好已恢复 |
| `cloud-sync-spike/format-report.json` | 真实 relations.json（667 条目 / 39,015 记录）同步投影体检：695 条笔记（639 单分片 + 28 两分片）、最大单片 HTML 100,312 字符、往返 667/667、与 node:crypto/Buffer 逐条一致、合并判定 9 场景全过 |
| `cloud-sync-phase2/format-report.json` | 阶段 2 生产模块（`modules/sync-format.js` + `modules/sync-merge.js`，vm 裸上下文零宿主）真实数据复检：投影 695 条笔记（17,438,104 JSON 字符，含补上的 `totals/truncated`）、往返 667/667、无 `local*` 漏进载荷、自回声 667/667 零改写、模拟远端更新 667/667（保留本地匹配字段 38,352 个、新记录置 missing、重投影逐字符一致）、墓碑新删旧忽略各 667/667 |
| `cloud-sync-phase3/stage3-prefs-disabled.png` | 阶段 3 真机（Zotero 10.0.8）：设置页「云端同步（实验性）」分组未启用态——勾选框未选中、「立即同步」禁用、进度/提示隐藏、状态行「未启用。本地已保存 667 条引用记录…」 |
| `cloud-sync-phase3/stage3-prefs-enabled.png` | 阶段 3 真机：开启后状态「已开启 · 空闲 · 本地 3 条 · 已上传 3 条」、上次同步时间、同步分类名、「立即同步」可用与提示行（3 条最小数据验证，避免全量写入真实文库） |
| `cloud-sync-phase3/stage3-graph-badge.png` | 阶段 3 真机：图谱窗口工具栏药丸徽标「云端同步：已上传 2 / 2 条」（远端拉取与本地删除各发生一次后的中间态），`title` 带专用分类与设置入口说明 |
| `cloud-sync-phase3/stage3-item-pane.png` | 阶段 3 真机：条目面板「引用与被引」section 页脚只读行「云端同步：此条已上传」，列表为远端合并进来的 2 条记录 |
| `cloud-sync-phase3/zg-stage3-{status,prefs}.json` | 阶段 3 真机：模块加载（`syncFormat/syncMerge/syncStore/sync`）、偏好默认 `syncEnabled=false`/`syncDebounceMs=1500`、667 条本地记录、设置页控件 id/文本/禁用/隐藏初值 |
| `cloud-sync-phase3/zg-stage3-{enable,modify,delete,recover}.json` | 阶段 3 真机：首次全量 3 条笔记；`saveForItem` 后 `pendingUpload=1` 防抖上传新修订并退旧笔记；`removeForItem` 写墓碑并退旧笔记；同步笔记进回收站后 `syncNow()` 按 `missing-notes` 补写（`uploaded=1`） |
| `cloud-sync-phase3/zg-stage3-{pull,rtomb,notes-diag,echo-diag}.json` | 阶段 3 真机：模拟远端设备写入更新笔记后 `Notifier` 拉取 794ms 内合并（本地 2 条记录、状态采纳远端 rev/sha/deviceId、旧笔记退回收站）；模拟远端墓碑 877ms 内删本地条目并写 `removed`；全部同步笔记修订流转诊断（含非规范载荷触发的一次补写收敛） |
| `cloud-sync-phase3/zg-stage3-{toggle,ui,cleanup}.json` | 阶段 3 真机：设置页复选框点击「停用→再启用→停用」（停用不删笔记、再启用复用分类与墓碑）；图谱徽标与面板页脚 DOM 文本；清理后剩余同步笔记 0 / 分类 0 / 状态文件已删；真实 `relations.json` 已恢复（items 667 / papers 27184 / removed 0） |
| `cloud-sync-phase4/stage4-prefs-dual-final.png` | 阶段 4 双设备实测（Zotero 10.0.8）：7 轮结束后设置页状态行「已开启 · 空闲 · 本地 1 条 · 已上传 1 条 · 已移除 2 条」、上次同步时间与同步分类名；对应 3 条 fixture 最终收敛为 1 条活条目 + 2 条墓碑 |
| `cloud-sync-phase4/zg-phase4-dual.json` | 阶段 4 真机双设备主探针（设备 A = 真实插件，设备 B = 模拟设备 `zg-stage4-device-b`，共用真实分类与笔记；生产 `sync-format/sync-merge/sync-store` 参与扫描/创建/回收/合并/墓碑）：7 轮 57 项检查全过——r1 A 首次全量 3 条、r2 B 首次拉取物化、r3 A 改 `4XZZSJ3T` → B 合并保留本地匹配 `9101/stage4-B`、r4 B 改 `DL3YNRYV` → A 经 Notifier 905ms 自动拉取并保留本地匹配 `5003`、r5 并发改 `S5YYDC3L` 按 `updatedAt` 新者胜并收敛到 B 修订、r6 双向墓碑（A 删 K2 / B 删 K3 均写 `removed`）、r7 A 离线期间 B 更新 → 重新启用后合并收敛；最终 `localEntries 1 / syncedEntries 1 / tombstoneEntries 2`、无 pending、双端投影一致 |
| `cloud-sync-phase4/zg-stage4-device-b.json` | 阶段 4 真机：模拟设备 B 的持久化状态（`deviceId=zg-stage4-device-b`、`items/removed/entries/tombstones`），与 A 的状态文件对照可复现双端投影一致的核验 |
| `cloud-sync-phase4/zg-phase4-cleanup.json` | 阶段 4 真机清理：停用后移除 10 条同步笔记（含回收站旧修订）与专用分类、删除状态文件、`relations.json` 恢复并与备份逐字节一致（items 667 / papers 27184 / removed 0）、`prefs.js` 无 `syncEnabled` 残留 |
| `cloud-sync-phase5/real-machine-phase5-faults.json` | 阶段 5 真机故障注入（Zotero 10.0.8，3 条真实条目 fixture，5 轮 48 项检查全过）：r1 首次上传 3 条；r2 篡改 K1 同步笔记正文 → `corruptCount=1` + 校验失败 warning、本地条目未变、坏笔记不删不改；r3 注入未知 `kind`/未知载荷 `v=99`/普通笔记 → `unknownNotes=2`、`corruptCount=2`、三类笔记原样保留；r4 专用分类 279 移入回收站 → 重建分类 280（`229D4CYP`）并全量补写 3 条、旧笔记全部回收；r5 monkeypatch `store.createNotes` 前两次失败 → `error/retryAttempt=1/2`、实测退避间隔 5066ms / 10046ms、第 3 次成功恢复 `idle/error=null/retryAttempt=0/pendingUpload=0`、K2 唯一有效修订含新记录且本地匹配 6002 保留 |
| `cloud-sync-phase5/real-machine-phase5-cleanup.json` | 阶段 5 真机清理：停用同步后回收并擦除 9 条同步笔记（含 r2 损坏笔记与回收站旧修订）+ 1 条临时普通笔记、2 个专用分类（279/280）、删除状态文件；`syncEnabled` 无残留；真实 `relations.json` 由备份恢复并逐字节一致（17,632,191 bytes、sha256 `4a582e4a6fa7b4f6…`、items 667 / papers 27184）、退出后无 `parent.lock` |
| `cloud-sync-phase5/perf-667-and-2001.json` | 阶段 5 性能基准（`scripts/spikes/cloud-sync/perf.mjs`，本地编排 + 纯 JS 编解码 + 内存 Zotero API 桩，不含 SQLite 写盘与服务器上传）：A 真实 667 条 / 695 笔记首传 3,719.9ms、空轮扫描 1,534ms；B 2,001 条真实体量 / 2,085 笔记首传 11,806ms、空轮 4,755.3ms、单条防抖写入含扫描 4,730.3ms；C 1,000 个 Notifier 事件排期 3.8ms、合批 1 轮拉取 |
| `cloud-sync-phase5/perf-2000-synthetic-after-codec-opt.json` | 阶段 5 性能基准对照：2,000 条合成小条目（每条 1 笔记）在 `sync-format` 编解码优化后首传 2,355.7ms、空轮 365.1ms、单条防抖写入开销 378.6ms；同轮 667 条真实数据首次全量 3,740ms / 空轮 1,635.5ms |
| `cloud-sync-phase5/real-machine-resync-upload.json` | 2026-12-28 旧机（Zotero 10.0.8，userID 3561009）重新开启插件云端同步：真实 667 条 / 695 条同步笔记全量写入本地文库（`localEntries=667`、`syncedEntries=667`、`pendingUpload=0`、`state=idle`、`liveEntries=695`、`trashed=2`）；真实 SQLite 写盘耗时约 245.9s（`uploadWaitMs`）；文件同步（WebDAV）临时关闭后恢复 |
| `cloud-sync-phase5/real-machine-resync-upload2.json` | 同日服务端回执（Web API 读回）：专用分类 `HNE4LZ6S`（collection 279，version 88184）存在且名称一致，分类内条目 `Total-Results=695`；`unsynced` 由 18 项变为 `[]`；插件复查 `warning=null`、`corruptCount=0`、`unknownNotes=0`；`storage.enabled` 恢复后 prefs 无残留，`syncEnabled=true` 保留供新电脑拉取（两段探针：`scripts/spikes/cloud-sync/real-machine-resync-upload{,2}.js`） |

`layout-edge-*` 两张用 `bench/edge-cases.html` 在 Edge headless 下渲染（`?mode=timeline` / `?mode=radial`），数据是合成的 33 节点，为的是构造本机库里没有的缺年份与零边节点；其余截图都是真机窗口实拍。

采集脚本见 `scripts/move.py`（按标题摆窗口，把窗口收进屏幕可见区）、`scripts/drive_overview.py`（用「工具 → 开发者 → 执行 JavaScript」驱动总览窗口切布局/范围/筛选/导出，再截图）、`scripts/grab_main.py`（PrintWindow 抓主窗）、`scripts/grab_screen.py`（整屏，抓弹窗/菜单）、`scripts/dt.py`（前台/点击/滚轮/按键/截屏，图谱窗口交互用）、`scripts/raise.py`（把窗口强行顶到最前）。新增截图请沿用"验证点"命名并在上表登记。
