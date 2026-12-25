# 规格：布局模式（力导向 / 放射状 / 时间轴）

覆盖独立图谱窗口（`content/graph.js`）的排法选择。画布交互、尺寸映射、力参数另有规格，见
[`graph-canvas.md`](graph-canvas.md)；坐标计算所在的模块接口见 [`api/layout-modes.md`](../api/layout-modes.md)。

## 1. 三种模式

| 模式 | 值 | 坐标来源 | 默认 |
|---|---|---|---|
| 力导向 | `force` | `ZoteroGraphForce` 物理收敛，可续算 | ✅ |
| 放射状 | `radial` | `ZoteroGraphLayoutModes.radial()`，闭式解 | — |
| 时间轴 | `timeline` | `ZoteroGraphLayoutModes.timeline()`，闭式解 | — |

默认必须是 `force`：升级后打开窗口不能发现图变了个样。模式只存在窗口实例的
`state.layoutMode` 里，不写偏好——这是「这次看着换个角度」的临时视图，不是设置。

## 2. 放射状：同心环，半径 = 二级排序键

### 2.1 每个节点落在哪个环

半径由两个键复合决定，**先跳数、后关联度档**：

```
ring 顺序 = (hop 升序, tier 升序)

hop  : 从全部种子出发的多源 BFS 跳数（0 = 种子本身，-1 = 孤立）
tier : 该节点与种子的关联度分档
       tier 0 → sim >= 0.60      强关联
       tier 1 → 0.45 <= sim < 0.60   中等
       tier 2 → sim < 0.45       弱关联
       种子恒为 tier 0
```

`sim` 取该节点到**任一**种子边的最大 `edge.sim`；没有种子边（被最小关联度滑块
过滤掉了）时按 0 处理，落到 tier 2。

为什么加 `tier` 这一维：构图会给每个候选补一条种子边，因此真实数据里
「所有候选都是 hop 1」，只看跳数会退化成一个大圆圈，「离核心远近」这条信息就没了。
把关联度折进半径，同一跳层内部也能看出强弱。跳数和关联度**都**是「与种子的距离」，
只是量纲不同，所以分两级用而不是相加——相加会让一个高关联度的远节点跑到低关联度的
近节点内侧，读图时无法归因。

### 2.2 半径怎么长：沿螺旋铺，弧长间距恒定

排序后的节点**依次沿一条阿基米德螺旋铺开**，不是"一层一个正圆"：

```
θ += minArc / r                    每前进 minArc 的弧长，角度前进这么多
r += ringStep                      累计 θ 满一圈（2π）就抬一圈，θ 不重置
```

| 常数 | 值 | 口径 |
|---|---:|---|
| `minArc` | 46 | 相邻节点的弧长间距；节点直径最大 50，还要留间隙 |
| `ringStep` | 64 | 绕满一圈的半径增量，要放得下节点下方约 25px 的标签 |
| `seedGap` | 140 | 种子到第一跳层的径向余量（历史按种子半径 25 标定；节点统一 10px 后保留该余量） |
| `seedSpread` | 72 | 多种子时种子所在圆的半径（8 个种子相邻弧长约 56，不压住 50px 的种子） |

**为什么不是"每层一个正圆"**（初版设计，实现时推翻）：真实构图会给每个候选都补一条种子边，
于是几百个节点全是 `hop = 1`。正圆的周长是 `n × minArc`，300 个节点要把半径推到约 2200px，
`适应视图` 后缩到 0.36 以下，标签糊成一片；螺旋让半径只按 `sqrt(n)` 量级增长，
同样的节点数半径能小一半以上。规格里的"同环超容就拆子环"因此改成"超一圈就自然落到下一圈"，
**结论没变**（不压间距、不丢节点、谁更近看半径），只是实现从"分段均分整圈"换成"连续铺螺旋"。

换档（`hop` 或 `tier` 变化）时**也抬一圈**（`ringStep`），但角度**不重置**——
重置角度会让节点少的小图排成一根竖线（实现时踩过）。

螺旋结束后整体平移，把坐标搬进正区间（`[0, span] × [0, span]`），
绘制层与 `fitView()` 都按正坐标思考。

### 2.3 多种子怎么摆

种子数 `m > 1` 时，种子不都在原点：以 `seedSpread = 72` 为半径排一圈，
角度按种子在输入里的顺序均分，起点 `-π/2`（正上方）。单种子时半径 0，就是原点。
种子的 `tier` 恒为 `0`：它是唯一"距离为零"的点，若跟着种子间的边权走，
单种子时会被算成最弱档排到最外圈（实现时踩过）。

### 2.4 同一层节点太多

不需要特判：一圈铺满就自动抬圈，`node.ring` 记录抬圈次数，`layout.rings`
给出全部半径（去重后升序，供单测断言与图例）。同层跨多圈是常态。

不额外画环线标注——那会在环间制造更多视觉噪音。判断"谁更近"靠半径本身。

### 2.5 环内角度

角度由**累计弧长**推进（`Δθ = minArc / r`），不是"每圈均分整圈"。
好处是同层节点首尾相接、间距恒定，不会出现"外圈节点稀、内圈挤"。

固定起点（`-π/2`，正上方）+ 固定排序（`hop` 升序 → `tier` 升序 → 输入索引升序）+
无随机量 = 同一批数据两次排布逐点一致，可以横向对比"上周这几篇在哪"。

### 2.6 孤立节点

`hop = -1` 的节点（没有任何边连通到种子）单独处理：

- 排在所有连通节点之后，铺在**最外环带**：起始半径 `normalMax + 2 × ringStep`，
  而不是接着螺旋游标往下排——接着排会让孤立点紧贴最外圈，看起来像同一层的成员；
- 孤立点内部也按输入顺序沿螺旋铺，超过容量自动抬圈；
- 绘制层给 `.zg-node.isolated` 类（虚线描边），图例在存在孤立点时才出现一项「孤立（与图中其他文献无连线）」；
- 本库 108 节点 / 399 边里没有孤立点，所以真机截图上这条图例不显示；孤立点的环、虚线、不叠原点由单测断言。

不丢、不叠原点、不扔到画布外。


## 3. 时间轴：年表散点图（dot-timeline）

时间轴不画连接（`edges: []`），回答的是**先后顺序、哪几年密集、哪几篇是关键**。
输入与其余布局相同（`timeline(spec)` 仍只读 `spec.nodes`），表达方式在 0.6.0
从「按年份成列的点列图」改为**横向年份轴 + 年度点阵 + 关键节点标注 + 未知年份附录**，
决策与否决项见 [ADR-0011](../adr/0011-timeline-dot-chart.md)。

### 3.1 为什么换图型

旧版（0.4.0–0.5.0）把节点圆按年份分列，列宽 56–148、行高 64–72，节点仍按关联度取
半径 6–25 并各带一条 11px 标题。真实库上两个问题同时出现：

- **绝大多数条目没有年份**（真实总览 136 节点里绝大多数进「年份未知」列，
  见 `docs/assets/verification/overview-library-timeline-dark.png`），整张图压成一列竖线，
  适应视图后缩放约 8%，不可读；
- 即使都有年份，几百个圆的标题也必然叠成一团——列图里「一个节点」占的横向空间由
  最大节点直径 + 标签宽度决定，不由时间决定，年份之间的空档与远近都看不出来。

年表散点图把「时间」交给**轴**（等宽年份、空档保留），把「一篇文献」缩成**一个点**
（小圆点 + 原语义色，不再带节点标题），把文字只留给最多 12 个**关键节点**，缺年份另起
附录区块——不再依赖「大部分条目有年份」这个在真实库里不成立的假设。

### 3.2 连续年份轴与刻度

```
span   = maxYear - minYear + 1                  // 含空档年份
yearW0 = clamp(tlPlotBudget / span, 12, 30)     // 每年基础宽度
plotW  = clamp(max(tlPlotMinW, span × yearW0), 520, 1600)
yearW  = plotW / span                           // 每年等宽
yearX(y) = plotLeft + (y - minYear + 0.5) × yearW
```

- 每个年份占**同等宽度**，没有数据的年份也留在轴上（空档可见 = 年际距离真实）；
- 轴范围由 `range: {minYear, maxYear, span}` 给出（无有年份节点时 `null`）；
  `years: [{year, x, left, right, count}]` 只列有数据的年份（升序），`count` 是该年节点数；
- `ticks: [{year, x, labeled}]` **每年一条刻度线**（带标签的加 `.major`，另画一道竖向网格线
  `.zg-tl-grid` 从 `plot.top` 到 `axisY`）；
- 年份标签步长取 `[1,2,5,10,20,25,50,100,200,250,500]` 里第一个满足
  `step × yearW ≥ tlTickGapPx(52)` 的值；候选 = 首年、`step` 倍数、末年，按顺序
  「与上一个已标标签的 `x` 差 ≥ `tlTickLabelGapPx(34)`」才标——首年必标，末年若挤在
  上一个标签旁会被跳过；密集年份只有刻度与网格，不堆数字。

### 3.3 年内点阵（同一年自底向上堆叠）

```
dotR       = clamp(yearW × 0.16, 3.2, 4.6)              // 所有点统一半径（关键点不再放大）
slotColGap = 2 × dotR + tlRowPad(3)                      // 子列间距
rowStep    = 2 × dotR + tlRowPad(3)                      // 行距
slotCols   = clamp(floor((yearW - 2) / slotColGap), 1, 4) // 一年最多 4 个子列
x = yearX(year) + (col - (rowCount - 1) / 2) × slotColGap
y = axisY - tlBaselineGap(12) - row × rowStep
```

- 同一年节点按行优先填子列：第 0 行贴轴线自底向上，超过 `slotCols` 抬一行；
  槽够宽（年份少）时最多 4 列摊平，槽窄（年份多）时单列向上垒——不把一个年份压成一根线；
- 槽内/附录内顺序（`orderRank`）：种子/中心（0）→ 关键（1）→ 其余（2），再按
  `tier` 升序 → 关联度（种子视图 `sim`，总览 `degree`，降序）→ `citationCount` 降序 → 输入索引；
  即关键点贴轴线，强关联/高连线靠内；
- 点保留原节点语义色（`nodeStyle(level)`：库内/疑似/未收录），种子加粗描边、疑似
  （`ambiguous`）虚线 `2 2`；点**不再带节点标题文字**，完整标题在悬停 `<title>`、详情栏与 CSV；
- 绘图区高度 `plotH = max(170, tlBaselineGap + (maxRows - 1) × rowStep + dotR + 16)`，
  `maxRows = max_y ceil(该年节点数 / slotCols)`；节点少的图不塌成细线。

### 3.4 关键节点标注

「关键」按当前视图定，最多 `tlKeyMax = 12` 个：

| 视图 | 关键资格 | 排序（取前 12） |
|---|---|---|
| 种子视图（存在 `relation === 'seed'` 节点） | 种子，或 `tier 0`（`sim ≥ tierStrong=0.60`） | 种子优先 → `sim` 降序 → `citationCount` 降序 → 输入索引 |
| 总览（无种子） | `spec.center`（中心），或 `degree > 0` | 中心优先 → `degree` 降序 → `citationCount` 降序 → 输入索引 |

- 只有**有年份**的关键节点进 `callouts`；关键点不再放大 `markRadius`，只保留关键描边/标注，缺年份的关键点不拉引线；
- 文案 = `timelineLabel(node)`：标题 trim 后截到 `tlKeyChars = 24` 字（超出保留 23 字 + `…`；
  优先在词边界收尾，词边界早于 `ceil(23 × 0.7)` 时不凑整词、按字符硬截，避免「Stability and…」
  这种砍到 13 字的标签；中文无空格直接按字数硬截），不改数据，完整标题仍在 `node.title`；
- 宽度 = `textWidth(label, 12) + tlKeyPad(10)`；`textWidth` 是确定性估算（码点 ≥ `0x2E80`
  按 1em，其余按 0.56em），不读 DOM，保证同输入逐点一致；
- 水平位置 `cx`：`yearX(year)` 夹进 `[plotLeft + width/2, plotRight - width/2]`，**只在自己的
  年份柱正上方**（贴左右边的年份为不出绘图区向里收半个标签宽），不横向搬到空位去；
- **同行放不下就往上叠行**：按年份升序（同年按输入索引）逐条放入——从第 0 行（最靠近点阵）
  起找第一个与本行已有标签都不重叠（区间间距 ≥ `tlKeyGap = 8`）的行，找不到才新开更高一行；
  基线 `y = plotTop - 12 - row × tlKeyRowH(22)`。
  早先版本为压低行数把标签在同行左右扇形摊到空位（最远挪出 300 多 px），引线全成斜穿整张图的
  对角线、彼此交叉，反而更难读；现在引线一律从标注底部竖直落下，同年或相邻年份的标注挤在
  同一处时自下而上叠成竖排（6 条互相重叠的标签会被区间贪心分到 6 行——这是不挪位的必然结果，
  也是可读性最好的排法）；
- 引线 `leader{x1,y1,x2,y2}`：`x1 = cx`，从标注下方 4px 连到点顶上方 1px
  （`y2 = node.y - markRadius - 1`；点在同年的子列里左右偏移时引线随之略斜）；
- 纵向：`plotTop = tlMarginTop(16) + (calloutRows - 1) × tlKeyRowH + 24`（无标注时 `16 + 8`），
  标注带整体在绘图区上方，不压点阵与轴线；`callouts` 按年份升序输出；
- 绘制层给每条标注 `g.zg-tl-callout`（`.zg-tl-label-bg` 纸底色块 + 文字 `.zg-tl-label`），
  引线层 `.zg-tl-leaders` 整层画在标注层 `.zg-tl-labels` 之下：竖直引线穿过上方叠排的标签时
  被纸底色块遮住，不会划在别行文字上；
  按 `id` 存进 `state.timelineCallouts`，选中节点时同 id 的标注加 `.selected`。

### 3.5 未知年份附录

`yearOf(node)` 为 `null`（`Number(node.year)` 在 `1000–2200` 之外或非有限数，含 `null/''/0`）
的节点**不进年份轴**，放到轴下方的圆角面板：

- `unknown = {x, y, width, height, cols, rows, count, titleX, titleY, firstRowY, cell} | null`；
  没有缺年份节点时为 `null`，不凭空画空面板；
- 面板宽 = `plotW`，顶在 `axisY + tlUnknownGap(34)`；标题走 FTL
  `zg-timeline-unknown-count`「年份未知（N 篇）」（回退 `zg-timeline-unknown` + 数量），
  样式 `.zg-tl-unknown-title`，面板 `.zg-tl-unknown-panel`（表面底色 + 边框）；
- 点阵行优先横排：`cols = clamp(floor((plotW - 2×tlUnknownPad) / slotColGap), 1, tlUnknownMaxCols=36)`，
  `x = plotLeft + tlUnknownPad(12) + dotR + col × slotColGap`，`y = firstRowY + row × rowStep`，
  `firstRowY = panelY + tlUnknownPad + tlUnknownTitleH(18) + dotR + 2`；
  几十上百个缺年份节点只占几行，不再垒成一根高柱；
- 点大小/颜色/关键描边与轴内一致；节点 `yearUnknown: true`、`column: null`、`columnYear: null`，
  `column` 在轴内为 `years[]` 下标、`row` 为槽内/附录行号、`slotCol` 为子列号。

### 3.6 布局对象与节点字段

布局对象在公共字段外多带 `mode: 'timeline'`、`edges: []`（不画边）与：

```js
timeline: {
  type: 'dot-timeline',
  plot: { left, top, right, bottom, width, height },   // bottom === axisY
  axisY, yearW, dotRadius, rowStep,
  range: { minYear, maxYear, span } | null,
  years: [{ year, x, left, right, count }],
  ticks: [{ year, x, labeled }],
  callouts: [{ id, label, x, y, width, row, leader {x1,y1,x2,y2} }],
  unknown: { x, y, width, height, cols, rows, count, titleX, titleY, firstRowY, cell } | null
}
```

尺寸：`width = plotLeft + plotW + tlMarginX(28)`；`height = unknown ? unknown.y + unknown.height + tlMarginBottom(18) : axisLabelY + 14 + tlMarginBottom`，
其中轴标签基线 `axisY + tlAxisLabelGap(16)`。`contentBox` 为 `{0, 0, width, height}`（标注带已在 `plotTop` 里留出）。
节点仍带 `id/x/y/source` 等公共字段（`x/y` 是点中心，供命中、选中、导出复用），另带：

| 字段 | 说明 |
|---|---|
| `markRadius` | 绘制半径：所有点统一 `dotRadius`（关键点不再 +1.4）；`node.r` 语义半径不动（CSV/详情「节点半径」为统一 10） |
| `key` | 是否入选关键节点（≤12） |
| `yearUnknown` | 是否属于未知年份附录 |
| `column` | 所在年份槽下标（`years[]` 索引）；缺年份为 `null` |
| `row` | 槽内/附录内行号（0 = 最靠轴线 / 最上一行） |
| `columnYear` | 该槽年份；缺年份为 `null` |
| `slotCol` | 槽内/附录内子列号 |
| `tier` | 关联度档 `0/1/2`（种子视图下种子恒为 0） |

`hop: null`、`ringRadius: 0`、`angle: 0`、`isolated: false`：时间轴不表达连接关系，
「孤立」在此视图不是观察维度。

### 3.7 交互差异

- **不画边、不画箭头**：`edges: []`；`render()` 在 `mode === 'timeline'` 时不建边层/箭头层，
  改为 `paintTimelineChart(layout)` 画轴、网格、刻度数字、未知区与全部标注（chart 插在节点层之下，
  callouts 追加在最上层）；
- **不拖节点，拖拽即平移**：按住任意位置拖都是平移画布；`moveNode()` 在时间轴下直接返回，
  `Shift+方向` 不移动节点（点阵按年归位，拖离年份槽就毁掉了唯一的读图依据）；
  单击选中、双击打开、`N`/`P` 循环选中、方向键平移、`+/-/滚轮` 缩放、`0/F`、`R` 照常（`Tab` 始终是焦点遍历）；
- **缩放不反向缩放图表文字**：轴刻度、未知区标题、标注都是屏幕恒定字号（不再按 `1/k` 反向缩放），
  高亮/标签描边靠纸底 `paint-order: stroke` 保证叠在点上仍可读；
- **选中**：选中点 `.zg-tl-mark.selected` 描边换 `--zg-focus`（2.6px），同 id 标注
  `.zg-tl-callout.selected` 文字变焦点色加粗；无路径高亮（不画边）；
- **图例**：隐藏 `.zg-legend-seed`（无种子边可解释），显示 `.zg-legend-timeline`
  「点 = 1 篇文献；关键文献在图上方标注…未知年份在下方单独列出」；孤立项不显示。

## 4. 坐标确定性

判据：同一份输入、同一套参数，两次调用返回的坐标**逐点一致**，比较容差 `1e-9`。

保证手段：无随机数、无时间依赖、无 `Math.random`、无对象键遍历顺序依赖；所有排序都带
「输入索引升序」作为最终 tie-break；角度只由 `Math.cos/Math.sin` 与索引算术得出。

`1e-9` 的容差只用于浮点比较留余量（同引擎下实际逐位相同）。测试里每个模式都有
「同输入两次坐标逐点一致」的用例，容差写成显式常量而不是藏在断言里。

## 5. 力参数在确定性模式下的处理

三个滑块（节点斥力 / 连线引力 / 连线理想长度）和「重置力参数」收在工具栏「布局参数」
按钮（`#forcesToggle`）后，默认收起；`radial` / `timeline` 下按钮与滑块组一起隐藏
（`applyForcePanelUi()`）：这两种模式没有物理过程，不摆无效控件。

切回 `force` 时恢复可用，保留上次的展开状态与滑块值。

## 6. 切换语义

- **切到确定性模式**：用当前图（含筛选结果）重排，坐标完全按规则重算，不继承拖拽位置。
- **从确定性模式切回 force**：把当前坐标（含用户在放射状下拖过的位置）作为
  初始坐标传入力导向，`alpha` 从默认值开始收敛。不重置成螺旋初值，也不跳到陌生形状。
  只有用户主动点「重排」（或按 `R`）才回到无初始坐标的重新生成。
- **切换不清状态**：选中节点、筛选条件、详情面板内容、当前主题、视图缩放全部保留。
  选中节点在新布局下重新高亮（路径高亮按新坐标重绘；时间轴下只高亮点与标注，不画边）。
- 拖拽：放射状下节点可拖（钉在拖到的位置，不触发热重算）；**时间轴下不拖节点，
  拖拽即平移画布**（见 §3.7）。节点位置都不改变排法本身。

## 7. 已知视觉限制

力导向与放射状的节点标签宽度约 120 屏幕 px 且按 `1/k` 反向缩放，屏幕宽度恒定。因此
**任何在一屏内放入几百个带标签节点的排法，标签都会重叠**——这是 0.2.0 力导向就存在
的事实（见 [`graph-performance.md`](graph-performance.md) 遗留风险），不是本次引入的。

时间轴（0.6.0 起）不再给每个点带标题：全图只标最多 12 个关键节点并错行排布，
其余节点靠悬停 `<title>`、单击详情与筛选查找，所以时间轴不存在「标签糊团」；
它的限制换成：点半径只有 3.2–4.6px，300 节点档整体缩放 86% 时单点很小、需放大后
逐点辨认；关键标注只给种子/强关联（或总览的高连线/中心），不是「每篇都标」。

放射状的取值在于**结构可辨**：同心环与种子中心适应视图后仍然看得出，放大后单节点可读。
文档与交付报告如实写明这一点，不声称「标签不重叠」。

## 8. 验收判据对照

| 判据 | 落在哪 |
|---|---|
| 三模式两次坐标逐点一致 | `tests/layout-modes.test.mjs`：放射状、时间轴各一条（容差 `1e-9`）；力导向那条限定"固定迭代次数"，并另有一条断言"迭代次数一变坐标就变"——屏幕上两次形状不同来自帧预算，不是随机量，见 [ADR-0008](../adr/0008-deterministic-layout-modes.md) |
| 放射状环序可测 | 该测试断言 `hop` 与 `ringRadius` 的单调关系，以及同跳层内关联度越强越靠内 |
| 时间轴年份轴等距与空档保留 | `tests/layout-modes.test.mjs`：`时间轴：横向年份轴按年份升序、等距，空档年份保留在轴上`（`ticks` 逐年、相邻 `x` 差 = `yearW`、空档年份占位、节点落在对应槽内）；`时间轴：同年节点在年份槽内自底向上堆叠，x 在槽范围内` |
| 关键节点有限标注、错行不重叠 | 同文件：`关键节点有限标注，标注不越界且同行不重叠`（≤ `tlKeyMax`、含种子不含弱关联、截断 ≤ `tlKeyChars`、`x±width/2` 在绘图区内、`y < plot.top`、同行间距 ≥ `tlKeyGap`、标注中心 = 夹取后的年份柱、引线从标注底部落出且端点对齐）；`总览无种子口径按连线数选关键节点，中心必标` |
| 同年标注贴柱叠行、不横向扇开 | 同文件：`同一年份的关键标注贴着年份柱逐行上叠，不横向扇到别的年份上空`（4 条同年全保留、`x` 都等于年份柱、行号 0..3、行距 = `tlKeyRowH`、最上一行不出画布） |
| 缺年份进独立附录、不堆高柱 | 同文件：`缺年份节点进独立附录区，一个不少`（`unknown.count`、节点在面板矩形内、`column/columnYear = null`）、`全部有年份时不凭空生成未知年份区`（`unknown === null`）、`未知年份节点按点阵横排，不堆成一根高柱`（60 个未知 → `cols > 1`、`rows ≤ 3`） |
| 时间轴真实库可读性 | 真机总览（136 节点、绝大多数缺年份）切时间轴出图：浅/深截图见 `docs/assets/verification/timeline-real-library-*.png`；30 节点边界页见 `bench/edge-cases.html?mode=timeline` |
| 无 DOM 可跑 | 测试用 `vm` 裸跑模块，不提供 `document`/`window` |
| 300 节点 < 200ms | `bench/results/modes-tl.json`（300 档切换 9.8ms，世界 926×390、缩放 86%、全图在视口内）+ `bench/results/modes-tl-sizes.json`（60/150/300/500）+ `bench/COMPARISON.md` 0.6.0 段 |
| 交互回归 × 3 布局 | `docs/assets/verification/` 下浅深两套截图 + `layout-session.txt` 逐项结果（时间轴含拖拽=平移、选中高亮） |
| 导出 SVG 与屏幕一致 | 三布局各导一次，框内自检 + 浏览器打开核对（截图见 `docs/assets/verification/`；时间轴导出件带 `.zg-tl-*` 样式） |
