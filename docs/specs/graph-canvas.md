# 规格：图谱画布交互与渲染

覆盖独立图谱窗口（`content/graph.js`）的画布行为。条目面板的关系图是另一套（见 [`item-pane-sections.md`](item-pane-sections.md)）。

## 1. 节点样式：统一圆点 + 关联度透明度

- **尺寸统一**：库总览与文献图谱（力导向/放射状/时间轴）的所有节点都用同一半径 `10px`（模型坐标，`content/graph.js#ZoteroGraphNodeRadius`），不再按连线数或与种子的关联度区分大小。`nodeRadius(node)` 恒返回该常数；节点 `r`、布局碰撞半径、命中范围、CSV `radius` 列都按它取几何（绘制参数不上界面）。
- **透明度编码关联度（仅文献图谱）**：`nodeOpacity(node)` 把与中心（种子）文献的关联度映射到点圆透明度——关联度越高越不透明（越明显），越低越透明：

```
t = clamp((similarity - 0.35) / 0.50, 0, 1)
opacity = 0.25 + 0.75 * t      // 0.35 及以下（含没有种子边）为 0.25，0.85 及以上为 1
```

  种子节点恒为 1；总览没有「与种子关联度」口径，所有节点恒为 1；多种子取到任一种子的最大 `edge.sim`（与 `simToSeed` 同口径）。透明度写在节点 `<circle opacity>` 上，标签保持可读不淡出；选中节点由 `.zg-node.selected circle { opacity: 1 }` 临时拉满以便看清焦点，导出 SVG 同步内联该规则。
- 时间轴散点图同样统一尺寸：`markRadius = dotR`（不再有 `dotRKey = dotR + 1.4`），关键性只靠上方标注与更粗描边表达；透明度口径一致。
- CSV 导出仍含 `radius` 列（现为统一值）；详情面板「更多信息」只留连线构成、记录来源与匹配依据，节点半径/透明度等绘制参数不上界面。

## 2. 鼠标与键盘

| 操作 | 鼠标 | 键盘 |
|---|---|---|
| 平移画布 | 空白处拖拽 | 方向键 |
| 缩放 | 滚轮（以指针为中心） | `+` / `-` |
| 重置视图 | 缩放条 ⟲ 按钮 | `0` |
| 适应视图 | 缩放条「适应」按钮 | `F` |
| 移动节点 | 拖拽节点（拖拽中临时固定跟随指针，松手解除固定回到力布局） | `Shift` + 方向键 |
| 选中节点 | 单击 | `N` / `P`（按布局顺序下一个 / 上一个） |
| 焦点在控件间移动 | — | `Tab` / `Shift+Tab`（画布不拦截） |
| 打开/下载 | 双击 | — |
| 重排 | 工具栏「重排」按钮 | `R` |

缩放范围 `0.25×–6×`；离线页额外支持 `?` 显示快捷键提示。

上表七项操作在**三种布局下都成立**（力导向 / 放射状 / 时间轴），确定性布局下有两处差别要说清：

- **时间轴（0.6.0 起年表散点图）不移动节点**：点在年份槽里的位置就是时间编码，所以
  「移动节点」这一项在时间轴下变为**平移画布**——按住任意位置拖都是平移（mousedown 不算命中节点），
  `Shift` + 方向键不移动节点；单选、双击打开、`N`/`P`、方向键平移、缩放、`0`/`F`、`R` 照常。
  具体规则见 [`layout-modes.md`](layout-modes.md) §3.7。
- `N` / `P` 按布局节点顺序循环选中，并把视图以该节点为中心。`Tab` / `Shift+Tab` 始终归还焦点遍历：焦点在画布上时照常走向下一个控件，焦点落在输入框/下拉/按钮/链接/summary/可编辑元素上时所有快捷键不抢键。确定性布局里图是整张排好的，所以紧接着按 `F`（适应视图）就能回到整图；`R` 在确定性布局下等于"按当前数据重排一次"，不跑物理。
- 三种布局共用的几何口径（尺寸映射、线宽、适应视图）见本文 §5、§6；环序/年表/未知年份这些**属于布局本身**的规则不在这里，见 [`layout-modes.md`](layout-modes.md)。

实现要点：

- 节点与边都挂在同一个 `viewport` `<g>` 下，变换只改该层 `translate(x,y) scale(k)`，不会错位。
- 力导向/放射状：节点半径统一 `nodeRadius(node)`（或覆盖的 `r`，恒 10），圆点 `opacity` 在文献图谱按关联度取值（种子/总览恒 1）；标签字号按 `1/k` 反向缩放（屏幕可读），`y` 按半径 + 字号补偿。时间轴：点半径取 `layout` 的 `markRadius`（同图统一 `dotR`，3.2–4.6），
  **不建节点文字标签**，改为 `paintTimelineChart()` 画轴/网格/刻度/未知区/关键标注（12px 恒定字号，
  纸底 `paint-order: stroke` 描边），`chart` 插在 `viewport` 最前、`callouts` 追加在最后，
  按 id 存 `state.timelineCallouts` 供 `selectNode` 加 `.selected`；`mode === 'timeline'` 时不建边层/箭头层、
  `state.painter = null`。
- `paintLayout(moved)` 只检查 `layout` 是否存在，不再因 `painter` 为空提前返回——时间轴图没有边层，
  但节点 `transform` 仍必须写（否则所有点叠在原点）。
- 边与描边用 `vector-effect="non-scaling-stroke"`，写入值即屏幕像素。
- 拖节点期间写 `fx/fy` + `pinned`，d3 只在 `fx/fy != null` 时锁节点、跳过该节点的位置更新；`mouseup` 标记 `moved` 配合 `suppressClick`，避免拖拽结束误选中。松手（或 `Shift`+方向键移动后）调 `releaseNodePin(node)` 清 `pinned/fx/fy` 并 `reheat(0.25)`，节点回到力布局继续受力，不再永久固定。
- 拖拽时节点元素被 `appendChild` 提到最上层并加 `.zg-node-dragging`（svg 加 `.zg-dragging-node`），松手恢复原 DOM 顺序与类（`beginNodeDrag/endNodeDrag`）。
- 拖拽期间每帧 `moveNode` 调 `ZoteroGraphForce.wakeDrag(layout)`：把 alpha 托在低档 0.06（不拉回接近满值），指针按住不动时按 0.8/tick 衰减约 5 轮后停住 rAF；松手 `finishNodeDrag()` 把 `dragging=false`、`alphaTarget=0`，实测 <0.4s 静默。
- 碰撞用 d3 `forceCollide`：碰撞体半径 = 节点半径 + 3px（中心距目标 `r1+r2+6`），强度 0.5、迭代 1；标签不是碰撞体、标签绘制方式不变。
- `R` 清空固定状态，恢复自由力导向（当前筛选后的图，清 `state.layoutResume`）。

## 3. 关联度阈值：只过滤边

滑块 `minSim` 是边权阈值，**不决定节点是否显示**。

| 实现 | 阈值对象 | 节点受影响 |
|---|---|---|
| 旧 | 节点到种子的 `simToSeed` | 是（低于阈值隐藏节点 → "只有 0% 才有文献"） |
| 当前 | 每条边的 `edge.sim` | 否（只隐藏弱连线） |

数据背景：种子边 `0.35/0.45–0.85`，相似边均值约 `0.10`。旧逻辑下阈值 `0.4` 会隐藏一半节点——是刻度不匹配，不是数据丢失。

阈值只影响显示，**不重新构图**；构图参数在首选项（见 [`../configuration.md`](../configuration.md)）。

筛选控件全部即时生效：状态下拉 `change` 即筛；搜索与年份输入防抖 180ms（搜索框回车立即筛）；
`minSim` 滑块拖完 160ms 防抖（百分比读数仍随 `input` 即时更新）；「清除」只在有条件可清时可用。
结果只写底部状态栏，不弹画布中央横幅。

年份条件（`从` 或 `到` 任一有值）生效时，**年份未知的节点不参与筛选**（不显示），避免
「筛了 2020–2024 仍看到年份 —」被当成漏洞；两个框都为空时未知年份照常显示。种子节点不受筛选影响。

「重排」（按钮 / `R`）对**当前筛选后的图**重排并清空固定节点，不回头读原始图——
筛选条件在重排后仍然生效，状态栏带「（已筛选）」提示。

## 4. 力参数（实时生效）

| 参数 | 范围 | 默认 | 0.5.0 起的实际作用（d3-force） |
|---|---:|---:|---|
| 排斥力 | 200–8000 | 2600 | `forceManyBody().strength(-repulsion × scale × 0.005)`（1/r 斥力，`theta(0.7)`，`distanceMax = 4×linkDistance×scale`） |
| 吸引力 | 0.002–0.120 | 0.025 | `forceLink().strength(attraction)` |
| 连线目标长度 | 60–360 | 200 | `forceLink().distance(linkDistance × scale × (1 - 0.6 × similarity))` |

- 滑块 `input` 即时更新 `state.force` 并 `reheat(0.9)`，无需"应用"，不重建节点/边；适配层按 `params` 引用在下一轮 `syncParams` 把新值写进 d3 力对象（`paramSignature` 变化才写）。
- 每帧统一 `paintLayout()`：节点 `transform` 与边路径 `d` 同步，连线不滞后。
- "重置力参数"恢复默认并重新加热。
- 碰撞参数不是滑块（固定 `collideGap=6`、`collideStrength=0.5`、`collideIterations=1`）；标签不参与碰撞。

滑块值的含义按 60 节点标定；节点数上去后世界尺寸与连线目标长度按 `sqrt(N/60)` 放大、电荷强度按 `scale` 线性放大（旧 1/r² 的 `repulsion×scale²` 不能直接映射），相对松紧不变（公式见 [`../configuration.md#31`](../configuration.md)）。

这三个滑块**只对力导向有效**，默认收在工具栏「布局参数」按钮（`#forcesToggle`）后面：`forcePanel` 与筛选同处 `.zg-top`，初始 `hidden`；`bindForceToggle()` 切换 `state.forcesOpen`，`applyForcePanelUi()` 同步面板显隐、按钮文案（`zg-force-toggle` / `zg-force-toggle-collapse`）与 `aria-expanded`。切到放射状/时间轴时按钮与滑块组（含"重置力参数"）一起隐藏（`applyLayoutModeUi()` 仍同步写 `#forceHint` 文案）。切回力导向时保留上次展开状态与滑块值，图从离开时的坐标继续收敛（不重新洗牌）。提示文案：拖动滑块立刻重排；之前拖住的节点会解除固定，重新参与布局。

### 4.1 拖拽后的节点固定状态（2026-12-20 再修）

`tick()` 对 `pinned` 节点直接 `continue`，跳过积分；所以固定只能作为拖拽期间的临时状态。

- 旧行为：`moveNode` 写 `fx/fy` + `pinned=true`，`mouseup` 只把 `layout.dragging` 归零，没有解除该节点的 `pinned`——拖过一次后节点永久停在落点，之后拖别的节点它也不动，直到调力参数或按 `R`。
- 现行为：
  - `moveNode` 仍在拖拽中临时固定节点跟随指针；`mouseup`（确实拖动过）调 `releaseNodePin(drag.node)` 清 `pinned/fx/fy/vx/vy`，再 `finishNodeDrag()`（`dragging=false`、`alphaTarget=0`）并 `reheat(0.25)`，让节点重新参与布局；
  - `Shift`+方向键移动节点后同样立即 `releaseNodePin` + `reheat(0.25)`，不会因键盘移动被永久钉住；
  - 三个滑块 `input` 与「重置力参数」仍保留 `unpinAll()`（正在拖拽的节点除外）作为保险，`reheat(0.9)` 立即重算；
  - 点击（未拖动）不写 `pinned`，不影响布局。
- `snapshotPositions()` 仍携带 `pinned`，用于切布局续算；正常松手后不会有遗留的固定节点。

### 4.2 大种子图受力档与续算居中（2026-12-20 补）

- 种子图节点数 ≥ `ZoteroGraphForce.LARGE_MIN_NODES`（100）时，`makeLayout` 传 `config = LARGE_DEFAULTS { gravity: 0.01, chargeFactor: 0.002 }`；小图仍走 `DEFAULTS`，60 节点黄金轨迹与滑块手感不变。默认 60 节点档在 200+ 节点时平衡尺寸撑满模型框，节点被夹取到上下/左右边成直线；实测 221 节点（DOI 10.1016/j.jmsy.2023.05.026）贴边从 6 处降为 0，团 863×819（占模型框 56%/71%）。
- 从放射状/时间轴切回力导向时，`state.layoutResume` 坐标先经 `ZoteroGraphForce.centerPositions(positions, width, height)` 平移到力场中心（只平移不缩放，保持相对排布连续）；否则确定性布局的原点/尺寸与力场不同，整团偏到一侧后被斥力推到墙边（221 节点实测续算 61 处贴边）。真机时间轴/放射状续算均 0 处贴边。

## 5. 连线宽度随缩放自适应

固定 `stroke-width` 在小比例下会让密集边糊成一片。`refreshEdgeStyles()` 由 `applyView()` 在每次视图变化时按缩放系数 `k` 重算：

```
widthFactor   = clamp(k^0.45, 0.45, 1.5)
opacityFactor = clamp(0.55 + 0.45*k, 0.55, 1)
strokeWidth   = baseWidth  * widthFactor
opacity       = baseOpacity * opacityFactor     // path 边保持 opacity 1
```

`non-scaling-stroke` 保留，写入值即屏幕像素。实测：

| 缩放 k | 普通边 | 种子边 | 路径高亮边 |
|---:|---|---|---|
| 0.25 | 0.86 px / 0.48 | 1.18 px | 1.71 px |
| 0.5 | 1.17 px / 0.56 | 1.61 px | 2.34 px |
| 1 | 1.60 px / 0.72 | 2.20 px | 3.20 px |
| 2 | 2.19 px / 0.72 | 3.01 px | 4.37 px |
| ≥4 | 2.40 px / 0.72 | 3.30 px | 4.80 px |

选中节点后 `isPath` 同步到布局边并按当前 `k` 立即重算，任意缩放下高亮都清晰。

## 6. 大规模节点（300+）：批量绘制与视图

节点与边都在一个 `viewport` 里，元素数上去后瓶颈是**属性写入次数**，不是力计算（[`graph-performance.md`](graph-performance.md) 实测一帧 93.8ms 中力循环 0.45ms）。

| 做法 | 细节 |
|---|---|
| 边合并成 3 条 path | 普通边 / 种子边 / 路径高亮边各一个 `<path>`，`d` 由 `M x1 y1 L x2 y2 …` 串联；样式走 CSS 类，`refreshEdgeStyles()` 只写 3 个图层的 `stroke-width`/`stroke-opacity` |
| 节点按需写 transform | 只在位移 ≥`0.05px` 时写，`toFixed(2)`；静止节点零写入 |
| 收敛后自动适应 | `state.pendingFit` → 收敛那一帧调一次 `fitView()` |
| 用户接管视图 | 拖拽平移 / 滚轮 / 方向键 / 缩放按钮 / `0` / `F` 一律先 `cancelAutoFit()`，之后不再自动改视图 |
| 重置视图 | 把整个模型空间装进画布（`k = min(1, 800/width, 600/height)`），不再固定 `0,0,1` |
| 迭代数随规模上调 | 每帧 2（≤90）/ 3（≤220）/ 4（≤380）/ 5 轮，叠加 `layoutFrameBudgetMs=8` 的单帧时间预算（超预算只拆帧、总步进序列不变）；d3-force 的 alpha 每 tick ×0.9772，约 170 轮到 `alphaMin=0.02`（旧实现 0.986 / 277 轮） |
| 调度收口 | 收敛后 `shouldStop` 为真即不排 rAF；d3 自带 timer 在 `create()` 里 `stop()`，不会后台空转 |

默认显隐由 `edgeCountThreshold`（默认 240，见 [`configuration.md` §7](../configuration.md#7-边数阈值默认显隐与性能建议)）统一决定：边数 ≤ 阈值默认显示全部边，> 阈值默认隐藏（基础层 `d=''`）；工具栏「显示连线」可手动静默切换，不重排、不动视图/选中。被阈值隐藏时画布顶部显示 `#edgeNotice` 提示条（`updateEdgeNotice()`），状态栏由 `graphSummary()` 追加「（连线已隐藏）」。

节点标签按缩放档位限量显示：`labelBudget(k, overview)` 在种子视图按 30/14/8/4（k ≥ 0.9 / 0.6 / 0.35 / 更低）、总览按 40/16/8/4 给预算，`pickLabeledNodes()` 按 `labelRank` 取前 N（种子/总览中心置顶、总览按度数、孤立点不占名额），选中与悬停节点始终显示；标签标题由 `shortLabel()` 按 28 字 + 词边界截断，样式带纸底描边（`paint-order: stroke`）。

边数 > `ZoteroGraphEdgeLodMax`（240）的种子图另建 `.zg-edge-preview` 抽样预览层，连续缩放/平移/拖节点期间替换全量边层。**预览边的 `d` 不在 `render` 时烘焙**：那时节点还在螺旋初值上，物理收敛后烘焙路径会停在旧坐标，缩放时就在画布角上出现一簇与任何节点都不相连的“幽灵边”。`render` 只存 `painter.previewEdges` 抽样表，`setEdgeLod(true)` 时调 `paintPreviewEdges()` 按节点当前坐标重算，`paintLayout` 在 `state.edgeLod` 开启时随布局推进同步刷新。真机 221 节点图开启 LOD 后 224 段预览边 448 个端点全部落在节点当前坐标上（最大偏差 0.007 模型 px，越出模型框 0 个）。

导出 SVG 仍为矢量：三层 `<path>` 原样序列化，浏览器可直接打开，视觉与屏幕一致；不生成位图，也不静默丢标签或边。导出件内联样式与背景（非缩放描边 / 标签颜色 / 选中环 / 底色），脱离 `style.css` 也成立。
时间轴导出件额外内联 `.zg-tl-*`（轴、网格、刻度文字、未知区面板与标题、点描边/疑似虚线/关键加粗/选中、
标注文字与纸底描边、引线），且这些规则只在 `state.layout.mode === 'timeline'` 时追加——
放射状/力导向的导出件不多背无用的选择器。`.zg-tl-mark` 的 `stroke-width`/选中色覆盖 `.zg-node` 的默认 2px。

导出不弹对话框：直接写 `<Zotero 数据目录>/export/zotero-graph.{svg,csv}`，重名加 `-2`、`-3`，成功后状态栏回显完整路径。原因见 [`../troubleshooting.md` §M](../troubleshooting.md)：`<a download>` 会被 chrome 窗口吞掉，`nsIFilePicker` 在部分桌面会话里永远不 resolve。

## 7. 验收步骤

1. 打开 `offline/demo.html`：所有节点统一尺寸，文献图谱的节点透明度随与种子关联度升高而降低（越相关越明显）。
2. 空白拖拽平移；滚轮缩放时指针位置基本不动，放大后标签仍可读、线宽不变粗。
3. 拖节点 A 松手后再拖节点 B：**A 应随受力重新活动**，不再停在落点；拖"排斥力"滑块时所有节点立即响应。
4. 调"吸引力"/"目标长度"同样立即响应；"重置力参数"恢复默认；`R` 重排（并解除任何临时固定）。
5. 缩到 25%：连线变细变淡但标签可读；放大到 200%+：线宽增加但封顶。
6. 单击节点：高亮最短路径 + 详情更新；拖拽后不误选中；`N` / `P` 循环选中并居中；`Tab` 能在工具栏、画布与侧栏控件间正常移动焦点。
7. 筛选"仅未收录"后只剩未收录节点；筛选下拉/输入/滑块/年份改动后自动重画（无「应用筛选」按钮），筛选结果不弹中央横幅；筛选生效时点「重排」或按 `R`，筛选条件保留；CSV/SVG 导出可打开。
8. 默认看不到力参数：点工具栏「布局参数」才展开滑块，再点收起；切到放射状或时间轴时按钮与参数组一起隐藏，切回力导向恢复。时间轴下按住点阵拖动是平移画布（节点Year槽不变），单击点仍选中并高亮同 id 标注，缩放不把刻度/标注字放大缩小。选中库内节点时侧栏只有「在 Zotero 中打开」+ 导出，选中未收录节点时出现「打开网页」+「导入 Zotero」；没选中节点时打开/导入禁用。
8. 拉到 300 节点：出图后自动适应视图、拖拽跟手（≥45fps 口径见 `bench/`）、能看出分组与种子中心；导出 SVG 用浏览器打开与屏幕一致。
