# `modules/force-layout.js` — `ZoteroGraphForce`

力导向布局的**纯计算适配层**：输入节点/边，输出坐标。零 DOM、零 Zotero API，因此能脱离窗口跑 `node --test`（黄金样本逐位回归）和 `bench/`（无头浏览器测帧率）。

0.5.0 起，受力 / 连线牵引 / 向心 / 碰撞 / alpha 演化全部由随包分发的 **d3-force@3.0.1** 承担（`modules/d3-force.bundle.js`，全局 `ZoteroGraphD3Force`）；本文件负责初始坐标、钉死、边界、按规模标定、手动调度与拖拽 alpha。选型与否决项见 [`../adr/0010-d3-force-engine.md`](../adr/0010-d3-force-engine.md)。

调用方只有两个：`content/graph.js`（生产）与 `bench/harness.js`（测量）。绘制、交互、导出都不在这里。

## 0. 引擎的加载与分发

| 文件 | 作用 |
|---|---|
| `modules/d3-force.bundle.js` | esbuild 打出的经典 IIFE（globalName `ZoteroGraphD3Force`），导出 `forceSimulation / forceLink / forceManyBody / forceCollide / forceX / forceY`；顶部 banner 内嵌 `d3-force`、`d3-quadtree`、`d3-dispatch`、`d3-timer` 的 ISC 许可与版权（Copyright Mike Bostock） |
| `modules/d3-force.LICENSE.txt` | 上述四包的完整 LICENSE 文本（随 xpi 分发，满足 ISC 署名要求） |
| `scripts/vendor-d3.mjs` | 产物重建脚本（`npm run vendor:d3`，开发机按 `package.json` 的 `devDependencies` 安装后运行；日常测试/打包不需要 `node_modules`） |

加载顺序由 `bootstrap.js` 保证：`modules/d3-force.bundle.js` 在 `modules/force-layout.js` **之前** `loadSubScript`，再经 `core-registry` 以同一引用发布给图谱窗口。测试与 bench 的 `vm` 上下文模拟相同顺序，并给 d3 构造函数所需的 `setTimeout / clearTimeout / setInterval / clearInterval / performance` 补桩。

依赖缺失时**不静默降级**：`available()` 返回 `false`，`requireEngine()` / `create()` 抛出

```
力导向引擎未加载：缺少 modules/d3-force.bundle.js（请重装插件或检查打包清单）
```

`content/graph.js#render` 捕获后在窗口顶部显示可见横幅「布局初始化失败：…」并清空画布。

## 1. 分层约定

```
ZoteroGraphD3Force（bundle）      →  d3 力与速度积分
ZoteroGraphForce.create(spec)     →  sim{nodes, edges, width, height, alpha, ...}
        ↓ tick(sim, n, budgetMs)  →  只改 sim 里各节点的 x/y/vx/vy
ZoteroGraphUI.paintLayout()       →  把 x/y 写成 SVG transform / path d
```

这条线不能穿：布局不知道 SVG 存在，绘制不改坐标。

## 2. 对外方法

| 方法 | 说明 |
|---|---|
| `ENGINE` | `'d3-force@3.0.1'`（黄金样本与报告用） |
| `DEFAULTS` | 所有物理/几何常数（见 §3），小种子视图用 |
| `OVERVIEW_DEFAULTS` | 全库总览的受力覆盖档 `{ gravity: 0.02, chargeFactor: 0.0015 }`（见 §3.1） |
| `LARGE_MIN_NODES` / `LARGE_DEFAULTS` | 大种子图（节点数 ≥ 100）的受力覆盖档 `{ gravity: 0.01, chargeFactor: 0.002 }`（见 §3.2） |
| `centerPositions(positions, width, height)` | 把一组 `{id,x,y,pinned?}` 整体平移到 `width×height` 模型框中心（只平移不缩放，保留相对位置） |
| `algorithms` | `['auto', 'd3', 'd3-force']`，全部落到 `d3-force`；未知值抛「未知布局算法：…」 |
| `available()` | 检查全局 `ZoteroGraphD3Force` 六个力函数是否齐全 |
| `requireEngine()` | 返回引擎对象，缺失抛上节错误 |
| `worldSize(nodeCount, opts)` | `scale = max(1, sqrt(N / baseNodes))`，返回 `{ scale, width, height }` |
| `create(spec)` | 复制节点/边、定世界尺寸与初始坐标、建 d3 simulation 与六个力；返回 `sim` |
| `tick(sim, iterations, budgetMs)` | 手动跑至多 `iterations` 轮 d3 tick（`budgetMs > 0` 时到预算提前收手），返回 `{ iterations, moved }` |
| `step(sim, dragPulse)` | 单轮：处理拖拽 alpha → `simulation.tick(1)` → 边界夹取/钉死回写 → 量最大位移 |
| `shouldStop(sim)` | `alpha <= alphaMin` 或连续 `quietRounds` 轮最大位移 `< quietMove` |
| `wakeDrag(sim)` | 指针移动时由 UI 调用：`alpha = max(alpha, dragAlphaFloor)`、清 `quiet`、置 `_dragPulse` |
| `effectiveParams(sim)` | 按规模标定后的实际受力（`repulsion/attraction/linkDistance/gravity/charge/distanceMax`） |
| `syncParams(sim)` | 签名（`paramSignature`）变化才把新参数写进 d3 的 charge/link/fx/fy |
| `syncPins(sim)` | 把 `node.pinned` 同步成 d3 认的 `fx/fy`（pinned 是唯一真相） |
| `nodeExtents(node, config)` | 节点在模型坐标里的外接占位 `{ half, top, bottom }`（相对圆心）：`half = max(r + strokePad, 标签估算半宽)`、`top = r + strokePad`、`bottom = max(r + strokePad, r + labelOffset + labelDescender)` |
| `labelText(node, config)` / `labelWidth(text, config)` | 标签显示文本与像素宽度估算（与界面 `nodeLabel` 同口径：截 20 字符、种子追加 ` [种子]`、CJK/全角按 11px、其余按 6.2px） |
| `normalizePositions` / `radiusFor` / `paramSignature` / `makeRandom` / `nowMs` | 辅助函数（导出供单测） |

### `create(spec)`

| 字段 | 说明 |
|---|---|
| `spec.nodes` | 原图节点，**只读**；内部 `Object.assign({}, node, {...})` 复制，原对象挂在 `node.source` 上，不写回原图 |
| `spec.edges` | 原图边，**只读**；布局边 `{...edge, original, a, b}` 仍保留字符串 `source/target`；给 d3 另建 `{source:a, target:b, sim}` 链接对象（d3 会把 link 端点改写成节点引用）。缺失端点的边被跳过，不崩 |
| `spec.params` | 力参数，**按引用持有**：滑块改它，下一轮 `syncParams` 立刻生效，不需要重建 `sim` |
| `spec.positions` | `{ id: {x,y,pinned} }` 或 `[{id,x,y,pinned}]`，优先于节点自带 `x/y`，钉死节点全程不动 |
| `spec.radii` | 半径表（`Map` 或 `id→r` 对象）；优先节点自带正数 `r`，否则表，否则 `defaultRadius` |
| `spec.width` / `spec.height` | 显式模型尺寸；不给按 `worldSize(nodes.length)` 算 |
| `spec.algorithm` | `auto` / `d3` / `d3-force`，统一落到 `d3-force` |
| `spec.config` | 覆盖 `DEFAULTS` 任意常数（测试用） |

初始坐标优先级：`positions`（钉死状态取 `fixed.pinned`）> 节点自带 `x/y`（复用上一版布局）> 阿基米德螺旋（`index*2.399` 弧度 + 半径随索引缓增，`r = (120 + index*4)*scale`）。`pinned` 节点 `fx=x, fy=y`，否则 `fx=fy=null`，避免旧字段意外钉住。

返回的 `sim`：`nodes, edges, width, height, scale, params, config, algorithm:'d3-force', quiet, iterations, dragging, lastMoved, _wasDragging, _dragPulse, _prevX, _prevY, _d3{simulation, charge, link, collide, fx, fy}, _paramSig`；`alpha` / `alphaTarget` 用 `Object.defineProperty` 直通 `simulation`。

### 调度与拖拽语义

- `create()` 后立刻 `simulation.stop()`：**调度权归调用方**（窗口 rAF / 单测固定步数），d3 自带 timer 不跑，不会后台空转或双时钟。
- 调用方每帧 `tick(layout, iterationsPerFrame, layoutFrameBudgetMs=8)`；每帧轮数 2–5（按节点数），超预算只把本帧拆成多帧、总步进序列不变。
- 拖拽：`sim.dragging=true` 时，`step` 在 `dragPulse`（本帧调用过 `wakeDrag`）或刚进入拖拽时把 `alpha` 重置为 `dragAlphaFloor`（0.06）；按住不动的帧按 `alpha *= dragIdleDecay`（0.8）衰减，约 5 轮落到 `alphaMin` 并靠 `shouldStop` 停住 rAF。松手 `dragging=false`、`alphaTarget=0`，实测 <0.4s 静默。
- 收敛后 `shouldStop` 为真，`content/graph.js` 不再排 rAF；`alpha<=alphaMin` 与 `quiet` 双判据。
- 边界：每轮后非 pinned 节点按**节点外接占位**夹取，清越界方向速度。圆心范围
  `x ∈ [marginX + half, width - marginX - half]`、`y ∈ [marginY + top, height - marginY - bottom]`，
  `half/top/bottom` 由 `nodeExtents` 在 `create` 时算好并缓存在 `sim._extents`（圆半径+`strokePad`、标签半宽与下伸都算进去）；
  框太小放不下占位时退回框中心。pinned 节点回写 `fx/fy`、速度清零、跳过夹取（例如总览切回力导向时沿用 `state.layoutResume`）。总览的孤立节点**不再钉死**：它们和其他节点一起参与受力，自然落到外围稀疏处（2026-12-20 起删除 `overview.isolatedRing` 散点钉死）。

## 3. 物理常数（`DEFAULTS`，0.5.0 最终值）

| 常数 | 值 | 为什么是它 |
|---|---:|---|
| `repulsion` | 2600 | 滑块默认值；经 §4 映射成 d3 charge |
| `attraction` | 0.025 | 连线弹簧强度（`forceLink().strength(attraction)`），不随 scale 变 |
| `linkDistance` | 200 | 连线目标长度基准（`200 × (1 - 0.6×similarity) × scale`） |
| `damping` | 0.84 | 速度保留系数；映射 d3 `velocityDecay(1 - 0.84 = 0.16)` |
| `gravity` | 0.0015 | 向心引力（`forceX/forceY`），按 `1/scale` 衰减 |
| `alphaDecay` | 0.9772 | 每 tick 保留系数（d3 `alphaDecay(1 - 0.9772)`），1→0.02 约 170 轮；旧 0.986 需 277 轮 |
| `alphaMin` | 0.02 | 收敛阈值（与旧实现一致） |
| `alphaStart` | 1 | 初始 alpha |
| `dragAlphaFloor` | 0.06 | 拖拽脉冲帧的 alpha 低档（旧版 0.08；0.06 实测邻居跟随且不被弹飞） |
| `dragIdleDecay` | 0.8 | 按住不动时每 tick 额外衰减，约 5 轮降到 alphaMin |
| `quietMove` / `quietRounds` | 0.25 模型 px / 3 轮 | 连续静默判据 |
| `chargeFactor` | 0.005 | 1/r 斥力与旧 1/r² 的手感换算（见 §4） |
| `theta` | 0.7 | `forceManyBody().theta(0.7)`（d3 默认 0.9，沿用旧实现更保守的近似） |
| `distanceMaxFactor` | 4 | `forceManyBody().distanceMax(linkDistance × scale × 4)`：远距截断，60 档 800px、300 档约 1790px |
| `collideGap` | 6 | 碰撞间隙：两节点中心距目标 = `r1 + r2 + 6`（`forceCollide().radius(r + gap/2)`） |
| `collideStrength` | 0.5 | 碰撞强度；0.7+ 拖拽时邻居单帧位移超限，0.5 实测四档 0 重叠、最近间隙 ~5.6px |
| `collideIterations` | 1 | 碰撞每轮迭代次数 |
| `defaultRadius` | 10 | 无半径信息时的兜底（UI 总会传真实半径；标签不是碰撞体） |
| `marginX` / `marginY` | 40 / 30 | 模型边界到节点内容外沿的最小内缩（圆心再按 `nodeExtents` 内缩） |
| `labelMaxChars` | 20 | 标签截断字符数（与 `content/graph.js#nodeLabel` 一致） |
| `labelAsciiWidth` / `labelWideWidth` | 6.2 / 11 | 11px 标签按字符估算的宽度：半角 / CJK 与全角 |
| `labelOffset` / `labelDescender` | 14 / 3 | 标签基线在圆心下 `r + 14`，再留 3px 下伸部 |
| `strokePad` | 2 | 圆描边在半径外的占位余量 |
| `frameBudgetMs` | 0 | 默认不限（由调用方传入，pref `layoutFrameBudgetMs=8`） |
| `baseWidth` / `baseHeight` / `baseNodes` | 800 / 600 / 60 | 世界尺寸参考 |

### 3.1 总览受力档（`OVERVIEW_DEFAULTS`）

总览（`content/graph.js#makeLayout` 的 `overview` 分支）不走 `DEFAULTS`，而是 `spec.config = { ...OVERVIEW_DEFAULTS }`，模型框改成正方形（`width = height = worldSize(N).width`，`scale` 与 `worldSize` 口径一致、受力标定不变）：

| 常数 | 总览值 | 种子视图默认 | 作用 |
|---|---:|---:|---|
| `gravity` | 0.02 | 0.0015 | 向心加强约 13 倍，把团收在框内、不再靠硬墙兜住 |
| `chargeFactor` | 0.0015 | 0.005 | 1/r 长程斥力降到 30%，避免几百节点整体膨胀到边界 |

原因：种子视图 60 节点链路密、体量小，默认档已能自然舒展；总览 400–600 节点、无种子边牵引，默认档的斥力 × 节点数远大于向心，图会一路顶到 `marginX/marginY` 夹取线，沿四条边堆成一圈矩形边框（真实整库 441 节点：405 个自由节点里 139 个贴边，且 36 个孤立节点被钉在框内散点、把外轮廓撑成矩形）。换成总览档 + 2169×2169 方形模型框实测 0 处贴边，团 1571×1605 占边长 72%/74%，外轮廓是有机团（中心密、外围疏），孤立节点自然散在外围。滑块改 `state.force` 只影响 `params`（repulsion/attraction/linkDistance），不改这两项覆盖值；改这两个常数要同步更新本节、`specs/graph-performance.md` §17 与单测。

### 3.2 大种子图受力档（`LARGE_DEFAULTS`）

默认 60 节点档在节点上百后，1/r 斥力随节点数累加，平衡尺寸撑满 4:3 模型框：真实 221 节点种子图（DOI 10.1016/j.jmsy.2023.05.026）6 处贴边，合成 300 节点 25 处；时间轴/放射状切回力导向时若直接照抄原坐标，还会因整团偏心出现 61 处贴边。因此：

| 常数 | 大图档 | 默认档 | 作用 |
|---|---:|---:|---|
| `gravity` | 0.01 | 0.0015 | 向心加强约 6.7 倍 |
| `chargeFactor` | 0.002 | 0.005 | 1/r 长程斥力降到 40% |

- 仅 `content/graph.js#makeLayout` 的种子分支在 `graph.nodes.length >= LARGE_MIN_NODES`（100）时通过 `spec.config` 覆盖；小图（含 60 节点黄金轨迹）仍走 `DEFAULTS`，滑块手感不变。
- `centerPositions` 用于从确定性布局切回力导向的续算坐标：确定性与力导向模型框尺寸/原点不同，先把坐标外包框中心平移到力场中心（只平移不缩放，保持相对排布连续），让各向同性斥力从中心均匀展开。
- `OVERVIEW_DEFAULTS` 与 `LARGE_DEFAULTS` 只改向心/斥力两个系数，`DEFAULTS` 本身不变；改它们要同步更新本节、`specs/graph-performance.md` §18 与单测。

## 4. 按规模标定（`effectiveParams`）

```
scale        = max(1, sqrt(N / 60))          // 世界尺寸：800×600 × scale
linkDistance = linkDistance × scale          // 连线目标长度线性放大
charge       = -repulsion × chargeFactor / scale
gravity      = gravity / scale               // 向心随规模减弱，防压团
distanceMax  = linkDistance × distanceMaxFactor
```

d3 的 `forceManyBody` 是 **1/r 长程力**，旧实现是 `repulsion×scale² / d²`，量纲不能直接照搬：
令 d3 在特征间距 `linkDistance×scale` 上的力与旧式同量级，得
`|charge| / (linkDistance×scale) = repulsion / (linkDistance×scale)²` → `|charge| = repulsion×scale×chargeFactor`（即上式除以 scale 的形式；60 档约 13，300 档约 29，500 档约 37.5）。若沿用 `repulsion×scale²`，大图会被 1/r 长程力整体推到边界堆成方框（实测 500 档曾出现 230 对重叠）。

`attraction` 与 `linkDistance` 由 `forceLink` 承担：`forceLink(links).id(link => link.id).distance(item => linkDistance×(1 - 0.6×(item.sim||0))).strength(attraction)`；向心由 `forceX(width/2).strength(gravity)` 与 `forceY(height/2).strength(gravity)` 承担；碰撞由 `forceCollide().radius(r + collideGap/2).strength(collideStrength).iterations(collideIterations)` 承担。滑块值始终是"60 节点下的手感"，不需要按 `maxNodes` 分档记不同数字（见 [`../configuration.md`](../configuration.md)）。

## 5. 确定性

- d3 的 jiggle（重合节点/零向量时）取 `simulation.randomSource(makeRandom(1))`，`makeRandom` 是自写的 LCG（`Math.imul(1664525, s)+1013904223 >>> 0`），不依赖 `Math.random`。
- 初始坐标只由输入顺序与索引决定；`tick` 是纯步进（固定随机源、固定轮数）。同输入同轮数两次结果逐位一致。
- 黄金样本 `tests/fixtures/force-60-t277.json` 按 d3-force 引擎**重录**（保留 0..277 轮、marks `[0,1,10,50,120,277]`），理由：物理常数与力模型变更导致旧坐标必然不同；用例本身不删，只换基线。报告见 `bench/COMPARISON.md`。

## 6. 单测

`tests/force-layout.test.mjs`（15 条）：

- 60 节点 277 轮与重录黄金样本逐位一致（`Number(x.toFixed(4))` 归一化 `-0`；断言 `sim.algorithm==='d3-force'` 与 `ENGINE`）
- 同输入跑两次结果完全相同
- 优先采用调用方 `positions`、`pinned` 不动（`fx/fy` 保留）、边界外钉死节点也不动
- `worldSize` 标定、`auto/d3/d3-force` 别名与未知算法抛错
- `load(false)` / 缺引擎时 `available()===false` 且 `create` 抛含 `d3-force.bundle.js` 的错误
- 布局节点保留 `source` 引用、不写回原 graph、半径表、边副本保留字符串端点、缺失端点边被忽略、方向一致、坐标有限
- 碰撞后最小间隙 `dist-(r1+r2) >= collideGap-1`
- 参数按引用实时生效（`effectiveParams().charge` 随 `repulsion` 等比、`distanceMax` 随 scale 线性）
- 拖拽档 alpha 稳态（脉冲帧在 `[0.95*floor, floor]`、`alphaTarget=0`、停脉冲后 ≤10 轮静默、再 `wakeDrag` 立即回低档）、松手后 ≤60 轮静默、按住不动靠 quiet 停住
- 自由节点边界内

`tests/layout-modes.test.mjs` 的放射状/时间轴用例未改，仅加载上下文补了 `Float64Array`、定时器桩、`performance` 与 bundle；逐点结果保持通过。

## 7. 坑

- `create()` 里若用 `-repulsion * chargeFactor` 而不是 `effectiveParams().charge`，大图电荷会被放大 `scale` 倍，布局被推到边界堆方框——单测里 `effectiveParams` 与 `create` 都用同一表达式。
- `sim.params` 是**引用**，不要 `Object.assign` 拷贝后再传——滑块改了不会生效。
- d3 的 `forceLink` 初始化会把 `link.source/target` 改写成节点对象；边副本必须另建 link 对象，否则 SVG 绘制/导出会拿到对象而不是字符串 ID。
- `pinned` 节点每轮都回写 `fx/fy`，`create` 必须给初值，否则 `undefined` 会让坐标变 `NaN`；d3 只在 `fx/fy != null` 时锁节点，解除固定要显式置 `null`。
- 不要启动 d3 自带 timer（构造后立即 `simulation.stop()`），否则调度双时钟、关窗后仍空转。
- 改 `DEFAULTS` 的 `alphaDecay` / `damping` / `gravity` / `chargeFactor` / `collideStrength` 会让黄金样本和 bench 基线失效——那不是"优化"，是换了另一套物理，得同步重录并在规格文档里说明。`OVERVIEW_DEFAULTS` 只覆盖总览、`LARGE_DEFAULTS` 只覆盖 ≥100 节点的种子图，均不改 60 节点黄金样本；动它们要在真库对应视图复验贴边与形状。
- 总览模型框必须传正方形（`spec.width = spec.height = worldSize(N).width`）：不能反过来靠放大 `width` 调高度——`create()` 会用 `spec.width / baseWidth` 重算 `scale`，受力标定跟着漂。
