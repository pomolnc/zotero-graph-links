# `modules/layout-modes.js` — `ZoteroGraphLayoutModes`

放射状与时间轴这两种**确定性布局**的纯计算部分：输入节点/边，按闭式规则算出坐标。
零 DOM、零 Zotero API，因此能在 `node --test` 里直接跑，也能被 `bench/` 在裸页面里加载。

力导向不在这里（它是 `modules/force-layout.js` 的 `ZoteroGraphForce`，迭代式、有物理过程）。
两者对外产出同一个"布局对象"形状，绘制层只在"要不要进 rAF"这一处按 `layout.deterministic` 分岔。
为什么单开一个模块而不是塞进力引擎，见 [ADR-0008](../adr/0008-deterministic-layout-modes.md)；
环怎么排、年表怎么排、孤立点和缺年份放哪，见 [`specs/layout-modes.md`](../specs/layout-modes.md)。

## 1. 分层约定

```
ZoteroGraphLayoutModes.create(mode, spec)  →  layout{nodes, edges, width, height, contentBox, deterministic: true, …}
        ↓  （没有 tick、没有 alpha、没有 rAF）
ZoteroGraphUI.paintLayout()                →  一次写进 SVG
```

`create()` 返回即终态：同样的 `spec` 调两次，两次坐标逐点相等（差 < 1e-9）。
这个性质由 `tests/layout-modes.test.mjs` 逐点守着，容差写在测试文件顶部。

## 2. 对外方法

| 方法 | 说明 |
|---|---|
| `create(mode, spec)` | 统一入口：`'radial'` → `radial()`，`'timeline'` → `timeline()`，其它抛错（`'force'` 归 `ZoteroGraphForce`） |
| `radial(spec)` | 放射状布局，返回布局对象（多带 `rings` / `seedCount` / `mode:'radial'`） |
| `timeline(spec)` | 时间轴（年表散点图）布局，返回布局对象（多带 `mode:'timeline'` 与 `timeline{type, plot, axisY, yearW, dotRadius, rowStep, range, years, ticks, callouts, unknown}`，`edges: []`） |
| `radialConfig(spec)` / `radialRank(prep, hop, simOf)` / `radialSort(rank)` / `radialSlots(sorted, hop, seeds, cfg, spec)` | `radial()` 内部拆分：间距配置（可放宽 `minArc`）、排序键（跳数→关联度档→输入索引）、排序、按输入索引对齐的极径/角度/环号（种子/螺旋/整圈均分/孤立环） |
| `_timelineBuckets(srcNodes, count)` / `_timelineKeys(count, ctx)` / `_timelineOrder(buckets, unknownIdx, count, ctx)` / `_timelineFrame(dataYears, buckets, span, minYear, cfg)` / `_timelineCalloutSlots(keyList, srcNodes, frame, cfg)` / `_placeTimelineKnown(...)` / `_placeTimelineUnknown(...)` / `_timelineCallouts(pendingCallouts, nodeByIndex, plotTop, cfg)` / `_timelineNode(srcNodes, i, x, y, extra)` / `_timelineTicks(dataYears, minYear, maxYear, yearX, yearW)` | `timeline()` 内部拆分：分桶与缺年份索引、关键节点排名、堆叠顺序、年份轴几何、标注错行、已知年份落点、未知年份附录、标注几何、节点对象、年份刻度；纯算术 |
| `timelineLabel(node)` | 关键节点标注用的短标题：trim 后截到 `tlKeyChars`（24）字，超出保留 23 字 + `…`；优先在词边界收尾（词边界早于 `ceil(23 × 0.7)` 时按字符硬截），不改数据 |
| `textWidth(text, fontSize)` | 确定性字宽估算（码点 ≥ `0x2E80` 按 1em，其余 0.56em），只用于标注错行；不读 DOM |
| `prepare(spec)` | 公共输入处理：下标、邻接表、种子集、到种子的最大关联度；无种子时退化为度数最大节点并置 `seedFallback` |
| `hops(prep)` | 多源 BFS，返回 `{hop, order}`；`hop = -1` 表示与任何种子都不连通（孤立节点） |
| `tierOf(sim)` | 关联度分档：`≥0.60` 强 / `0.45–0.60` 中 / `<0.45` 弱，返回 `0/1/2` |
| `shell(spec, prep, extra)` | 套布局对象外壳（字段与 `ZoteroGraphForce.create` 对齐） |
| `yearOf(node)` | 年份判定：`1000–2200` 之外、非有限数一律算缺年份，返回 `null` |
| `isDeterministic(layout)` / `isKnownMode(mode)` | 判定工具 |
| `MODES` | `['force', 'radial', 'timeline']` |
| `CONST` | 布局常数（见下） |

### `create(mode, spec)`

| 字段 | 说明 |
|---|---|
| `spec.nodes` | 原图节点，**只读**；布局节点是复制品，原对象挂在 `node.source` 上 |
| `spec.edges` | 原图边，**只读**；`edge.a`/`edge.b` 指向布局节点，`edge.original` 指回原边 |
| `spec.params` | 力参数，仅原样带在布局对象上（确定性布局不读它，滑块在这两种模式下禁用） |

节点按 `relation === 'seed'` 认种子；一条种子都没有时退化成度数最大的节点（索引最小者），
并在 `layout.warnings` 里写一行，界面会把它显示在状态栏。

### 返回的布局对象

与力导向同名的公共字段：`nodes[]`（`{id, x, y, vx, vy, pinned, source, …}`）、`edges[]`、
`width`、`height`、`alpha = 0`、`config`、`params`、`scale`、`warnings`、`algorithm`（取值即 mode）。

两种布局都多带：

| 字段 | 类型 | 用途 |
|---|---|---|
| `deterministic` | `true` | 绘制层据此不进 rAF、`reheat()` 直接返回 |
| `contentBox` | `{minX,minY,maxX,maxY}` | 完整内容范围（含放射状外沿余量与时间轴标注带/未知年份附录），`fitView()` 用它算缩放，不再自己猜 |

节点上额外的只读标记：

| 字段 | 放射状 | 时间轴 |
|---|---|---|
| `hop` | 到最近种子的跳数，`-1` 为孤立 | `null` |
| `tier` | 关联度档 `0/1/2`（种子恒为 0） | 关联度档 `0/1/2`（种子视图下种子恒为 0） |
| `ring` | 所在的环序号（螺旋抬圈次数） | `null` |
| `ringRadius` | 极径（到中心的距离，模型 px）。刻意不叫 `radius`——绘制层的 `r` 是视觉半径，两者不能混 | `0` |
| `angle` | 极角（弧度） | `0` |
| `isolated` | `hop < 0`，绘制层加 `.zg-node.isolated` 虚线 | 恒 `false`（不画边，不表达孤立） |
| `column` / `row` | — | 年份槽下标（`years[]` 索引，缺年份 `null`）/ 槽内或附录内行号（0 = 贴轴线 / 最上一行） |
| `columnYear` | — | 该槽年份，缺年份为 `null` |
| `markRadius` | — | 点绘制半径：所有点统一 `dotRadius`（关键点不再放大）；`r` 语义半径不变 |
| `key` | — | 是否入选关键节点（≤ `tlKeyMax`） |
| `yearUnknown` | — | 是否在未知年份附录 |
| `slotCol` | — | 槽内/附录内子列号 |

放射状还带 `rings: [{radius}]`（去重升序，供断言与图例）。时间轴的坐标轴/点阵/标注/附录
全部由 `layout.timeline` 描述，绘制层（`paintTimelineChart()`）只按字段画，不做布局计算：

| `timeline` 字段 | 说明 |
|---|---|
| `type` | `'dot-timeline'` |
| `plot` | `{left, top, right, bottom, width, height}`，`bottom === axisY` |
| `axisY` / `yearW` / `dotRadius` / `rowStep` | 年份轴线 y、每年宽度、普通点半径、行距 |
| `range` | `{minYear, maxYear, span} | null`（含空档年份；无有年份节点时 `null`） |
| `years` | `[{year, x, left, right, count}]`，只列有数据的年份，升序 |
| `ticks` | `[{year, x, labeled}]`，**每年一条**；`labeled` 为带数字与网格线的（首年必标，步长取 1/2/5/10/20/25/50/100/200/250/500） |
| `callouts` | `[{id, label, x, y, width, row, leader{x1,y1,x2,y2}}]`，最多 `tlKeyMax`，按年份升序；`x` 贴在各自年份柱正上方（只受绘图区左右边界夹取），同行放不下时向上叠行 |
| `unknown` | `{x, y, width, height, cols, rows, count, titleX, titleY, firstRowY, cell} | null` |

## 3. 常数（`CONST`）

| 常数 | 值 | 口径 |
|---|---:|---|
| `minArc` | 46 | 相邻节点的最小弧长间距（模型 px）。节点直径最大 50，留出间隙；间距不够时靠加圈，不压间距 |
| `ringStep` | 64 | 螺旋绕一圈的半径增量，要容下节点下方约 25px 的标签 |
| `seedGap` | 140 | 种子到第一跳层的径向余量 |
| `seedSpread` | 72 | 多种子时种子所在圆的半径（8 个种子相邻弧长约 56，刚好不压住 50px 的种子） |
| `tierStrong` / `tierMid` | 0.60 / 0.45 | 关联度分档边界，真实数据大致切出 2:3:5 |
| `margin` | 60 | 放射状内容四周留白 |
| `yearMin` / `yearMax` | 1000 / 2200 | 合理年份区间，之外算缺年份 |
| `tlPlotBudget` / `tlPlotMinW` / `tlPlotMaxW` | 1080 / 520 / 1600 | 时间轴绘图区宽：每年基础宽度 = clamp(1080/span, 12, 30)，总宽夹在 520–1600 |
| `tlYearWMin` / `tlYearWMax` | 12 / 30 | 每年宽度上下限（无有年份节点时取 30） |
| `tlDotRMin` / `tlDotRMax` | 3.2 / 4.6 | 点半径 = clamp(yearW × 0.16, 3.2, 4.6)，关键点同尺寸 |
| `tlPlotMinH` | 170 | 绘图区最小高度（节点少时不塌成细线） |
| `tlBaselineGap` / `tlRowPad` | 12 / 3 | 第 0 行点中心离轴线的高度 / 子列与行间的额外间隙（`slotColGap = rowStep = 2·dotR + 3`） |
| `tlTickGapPx` / `tlTickLabelGapPx` | 52 / 34 | 年份标签步长阈值 / 相邻标签最小 x 间距 |
| `tlAxisLabelGap` | 16 | 轴标签基线相对 `axisY` 的下移 |
| `tlKeyMax` / `tlKeyChars` | 12 / 24 | 关键节点上限 / 标注标题最大字符数 |
| `tlKeyFontSize` / `tlKeyRowH` / `tlKeyGap` / `tlKeyPad` | 12 / 22 / 8 / 10 | 标注字号 / 行高 / 同行最小间距 / 宽度余量 |
| `tlUnknownPad` / `tlUnknownTitleH` | 12 / 18 | 未知年份面板内边距 / 标题高（点阵首行 `firstRowY = panelY + pad + 18 + dotR + 2`）；`tlUnknownTitleGap = 16` 为预留常数，当前未使用 |
| `tlUnknownGap` / `tlUnknownMaxCols` | 34 / 36 | 面板顶离轴线 / 横排最多列数（槽宽另由 `slotColGap` 决定） |
| `tlMarginX` / `tlMarginTop` / `tlMarginBottom` | 28 / 16 / 18 | 时间轴左/右留白、顶留白（标注带另加）、底留白 |

## 4. 确定性的来源

三条，缺一条都不成立：

1. **无随机**：没有 `Math.random()`、没有时间戳、没有 `Set`/`Map` 的遍历顺序依赖。
2. **无迭代**：不存在"跑多少轮"的输入，坐标一次算完；因此不受机器快慢与帧预算影响。
   时间轴的标注错行与字宽估算也是纯算术（`textWidth` + 贪心行表），不量 DOM。
3. **排序键以输入索引收尾**：跳数 → 关联度档 → **输入索引**；时间轴为
   种子/中心 → 关键 → 其余 → 档 → 关联度/度数 → 被引 → **输入索引**。

## 5. 改动提示

- 新增一种确定性布局：在这里加一个纯函数 + 一组单测，返回同样的布局对象形状并带上 `contentBox`；
  绘制层不用改（时间轴专属的轴/标注/附录 DOM，由 `content/graph.js` 的 `paintTimelineChart()`
  按 `layout.timeline` 存在与否决定，只在 `layout.mode === 'timeline'` 时建）。
- **不要**为了让某种布局"更松"去改 `CONST` 里的间距：间距一改，`specs/layout-modes.md` 里的
  环序/年表断言与真机截图就全得重来。宁可加圈、加年份轴上限。
- 时间轴新增/调整字段时同步三处：本文件字段表、`specs/layout-modes.md` §3、
  `content/graph.js#paintTimelineChart` 与 `exportStyleSheet`（导出件内联样式）。
- 不要让这个模块碰 `document` / `Zotero` / `window`：`tests/layout-modes.test.mjs` 在 Node 里裸跑，
  碰了就红，bench 也就量不到同一份代码。
