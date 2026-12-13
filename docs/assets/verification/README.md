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

`layout-edge-*` 两张用 `bench/edge-cases.html` 在 Edge headless 下渲染（`?mode=timeline` / `?mode=radial`），数据是合成的 33 节点，为的是构造本机库里没有的缺年份与零边节点；其余截图都是真机窗口实拍。

采集脚本见 `scripts/grab_main.py`（PrintWindow 抓主窗）、`scripts/grab_screen.py`（整屏，抓弹窗/菜单）、`scripts/dt.py`（前台/点击/滚轮/按键/截屏，图谱窗口交互用）、`scripts/raise.py`（把窗口强行顶到最前）。新增截图请沿用"验证点"命名并在上表登记。
