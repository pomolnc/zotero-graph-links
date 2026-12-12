# `modules/force-layout.js` — `ZoteroGraphForce`

力导向布局的**纯计算**部分：输入节点/边，输出坐标。零 DOM、零 Zotero API，因此能脱离窗口跑 `node --test`（黄金样本逐位回归）和 `bench/`（无头浏览器测帧率）。

调用方只有两个：`content/graph.js`（生产）与 `bench/harness.js`（测量）。绘制、交互、导出都不在这里。

## 1. 分层约定

```
ZoteroGraphForce.create(spec)   →  sim{nodes, edges, width, height, alpha, ...}
        ↓ tick(sim, n)          →  只改 sim 里各节点的 x/y/vx/vy
ZoteroGraphUI.paintLayout()     →  把 x/y 写成 SVG transform / path d
```

这条线不能穿：布局不知道 SVG 存在，绘制不改坐标。改布局时不用考虑元素怎么写，改绘制时不用重算物理——`specs/graph-performance.md` 里"一帧 93.8ms 中力循环 0.45ms"这个账，正是靠这条线才量得出来。

`create(spec)` 还接受 `spec.positions` 钉死初始坐标，为将来的放射状/时间轴视图留口：那时布局变成"按规则算坐标"，绘制层一行不用改。

## 2. 对外方法

| 方法 | 说明 |
|---|---|
| `create(spec)` | 复制节点/边、定世界尺寸、定初始坐标、选算法；返回 `sim` |
| `tick(sim, iterations)` | 跑 `iterations` 轮物理积分，返回 `{ iterations, moved }` |
| `step(sim)` | 单轮：斥力 → 引力 → 积分 → `alpha *= alphaDecay`（顺序与改造前一致，浮点逐位相同） |
| `shouldStop(sim)` | `alpha <= alphaMin` 或连续 `quietRounds` 轮最大位移 `< quietMove` |
| `effectiveParams(sim)` | 按规模标定后的实际受力（滑块原值不变） |
| `worldSize(nodeCount, opts)` | `scale = sqrt(N / baseNodes)`，返回 `{ scale, width, height }` |
| `repulsionExact` / `repulsionBarnesHut` | 两种斥力实现 |
| `buildTree` / `insert` / `split` / `place` / `summarize` / `applyTree` / `applyPair` | 四叉树内部实现（导出仅为单测可断言） |

### `create(spec)`

| 字段 | 说明 |
|---|---|
| `spec.nodes` | 原图节点，**只读**；内部复制成布局节点，原对象挂在 `node.source` 上 |
| `spec.edges` | 原图边，**只读**；`edge.a`/`edge.b` 指向布局节点，`edge.original` 指回原边 |
| `spec.params` | 力参数，**按引用持有**：界面滑块改它，下一轮立刻生效，不需要重建 `sim` |
| `spec.positions` | `{ id: {x,y,pinned} }` 或 `[{id,x,y,pinned}]`，钉死初始坐标 |
| `spec.width` / `spec.height` | 显式模型尺寸；不给则按节点数算 |
| `spec.algorithm` | `exact` \| `barnes-hut` \| `auto`（默认；>400 节点切四叉树） |
| `spec.config` | 覆盖 `DEFAULTS` 里任意常数，测试用 |

初始坐标优先级：`positions` 钉死 > 节点自带 `x/y`（复用上一版布局）> 阿基米德螺旋（`index * 2.399` 弧度即黄金角，避免初始重叠）。

返回的 `sim` 里，`width/height/scale/params/config/algorithm/alpha/quiet/iterations/dragging/lastMoved` 都是后续绘制与日志要用的。

### `tick(sim, iterations)`

`moved` 是本批迭代里**单轮最大位移**，绘制层据此判断"这一帧要不要写属性"（0 位移就整帧跳过）。`sim.dragging` 为真时 `alpha` 不会被压到 `dragAlphaFloor` 以下，保证拖拽时邻居持续跟随。

`shouldStop` 里 `quiet` 判据是为了省掉"alpha 已经很小但图早就不动"的尾巴帧——300 节点改造前要硬跑满 277 帧。

## 3. 物理常数（`DEFAULTS`）

| 常数 | 值 | 为什么是它 |
|---|---:|---|
| `repulsion` | 2600 | `F = repulsion × alpha / d²`；与滑块默认一致 |
| `attraction` | 0.025 | `F = attraction × (d - target)` |
| `linkDistance` | 200 | `target = linkDistance × (1 - 0.6 × similarity)` |
| `damping` | 0.84 | 速度衰减；改动会改变视觉手感，属于"同一套物理"的边界 |
| `gravity` | 0.0015 | 向心引力，防飘散 |
| `alphaDecay` | 0.986 | 1 → 0.02 恒 277 轮 |
| `alphaMin` | 0.02 | 收敛阈值（与改造前一致） |
| `dragAlphaFloor` | 0.08 | 拖拽时 alpha 下限 |
| `quietMove` / `quietRounds` | 0.25 px / 3 轮 | 亚像素位移视为不动 |
| `barnesHutAbove` | 400 | exact 在 400 节点约 8 万对/轮，再往上不划算 |
| `theta` | 0.7 | 四叉树近似精度；单测守着均值误差 <10%、最大 <60% |
| `baseWidth/baseHeight/baseNodes` | 800 / 600 / 60 | 世界尺寸参考：60 节点恰好铺满 800×600 |

## 4. 按规模标定（`effectiveParams`）

```
repulsion   × scale²         // 斥力 ∝ 1/d²，间距放大 s 倍，力要放大 s² 倍才是同一手感
linkDistance × scale         // 目标弦长线性放大
gravity      / scale         // 大图回中力必须减弱，否则压成一团
attraction   不变             // 弹簧以位移为系数，放大后自然更强
```

`scale = sqrt(N / 60)`。滑块值因此始终是"60 节点下的手感"，不需要按 `maxNodes` 分档记不同数字（见 [`../configuration.md`](../configuration.md)）。

## 5. 单测

`tests/force-layout.test.mjs`（10 条）：

- 60 节点 277 轮逐节点 `x/y/vx/vy` 与改造前黄金样本**逐位一致**（`tests/fixtures/force-60-t277.json`）
- 同输入跑两次结果完全相同（确定性）
- `positions` 钉死坐标不被力推动
- `worldSize` 标定比例、算法自动切换阈值
- 四叉树近似精度（均值/最大误差）与"节点不会对自己施加斥力"
- `quiet` 收敛判据、`params` 按引用生效、`effectiveParams` 标定

## 6. 坑

- `sim.params` 是**引用**，不要 `Object.assign` 拷贝后再传——滑块改了不会生效。
- 四叉树 `split()` 里象限中心是 `cell.x + cell.size / 2`，写成半边长的一半会让所有节点落进错误子单元，表现为"斥力方向反了、节点堆在角落"（真实踩过）。
- `pinned` 节点每轮都会回写 `fx/fy`，`create` 必须给初值，否则变成 `undefined` 后坐标变成 `NaN`。
- 改 `alphaDecay` / `damping` / `gravity` 会让黄金样本失效——那不是"优化"，是换了另一套物理，得同步重录基线并在规格文档里说明。
