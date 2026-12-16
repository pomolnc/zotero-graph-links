# 改造前后对比（同一数据集、同一台机器）

- 改造前：`bench/results/before-long.json` · 2026-12-12T07:45:54.031Z · Edg/158.0.4370.61
- 改造后：`bench/results/after.json` · 2026-12-12T07:52:29.759Z · Edg/158.0.4370.61
- 数据集：`bench/datasets.js`（固定种子；边/节点比例照真实构图 4 边/节点；含中心种子与主题簇）
- 引擎是 Chromium/Edge，不是 Zotero 的 Gecko：**看差值，不看绝对值**；真机走验收第 6 条。

## 口径

| 指标 | 怎么量 |
|---|---|
| 收敛时间 | `render()` 返回到 alpha 停住（改造前 `alpha<=0.02`；改造后 `alpha<=0.02` 或连续 3 轮最大位移 <0.25px），每档重复 3 次取中位 |
| 热拖拽 fps | 先等收敛 → `fitView` → 把 alpha 拉回 1 → 持续拖节点 5s，采样 rAF 帧间隔。模拟"刚调完力参数就拖"的最坏情况 |
| pan / 静止拖拽 fps | 布局停住后分别平移 5s / 拖节点 5s |
| 峰值堆 | 拖拽期间每次 rAF 读 `performance.memory.usedJSHeapSize` 的最大值，**含尚未回收的中间字符串**；驻留值（强制 gc 后）在结果 JSON 的 `memSteadyMB` |
| 元素数 | 一次构图后的 SVG 元素总数（`line` + `path` + `circle` + `text` + `g`） |

无头浏览器 rAF 上限约 56fps（本机实测空跑 56.5），所以"每帧 17.8ms"表示**已经撞到天花板**，真实单帧成本低于这个数；看 150/300/500 三行才有区分度。

## 收敛时间（render → alpha 停住，3 次中位）

| 节点 | 边 | 改造前 | 改造后 | 变化 | 改造前帧数 | 改造后帧数 | 改造前每帧 | 改造后每帧 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 60 | 250 | 4938ms | 1930ms | -61% | 277 | 108 | 17.8ms | 17.9ms |
| 150 | 605 | 9797ms | 1633ms | -83% | 277 | 92 | 35.4ms | 17.7ms |
| 300 | 1159 | 26399ms | 1231ms | -95% | 277 | 69 | 95.3ms | 17.8ms |
| 500 | 1935 | 52181ms | 1566ms | -97% | 277 | 55 | 188.4ms | 28.5ms |

## 布局仍在跑时拖节点（5s 帧数/秒，验收看这一行）

| 节点 | 改造前 | 改造后 | 变化 |
|---:|---:|---:|---:|
| 60 | 56.2fps | 56.4fps | +0% |
| 150 | 30.1fps | 56.4fps | +87% |
| 300 | 15.8fps | 56.6fps | +259% |
| 500 | 5.6fps | 50.1fps | +802% |

## 其他口径

| 节点 | pan 前/后 | 静止拖拽前/后 | 峰值堆 前/后 | 元素数 前/后 | `<line>` 前/后 | `<path>` 后 |
|---:|---|---|---|---|---|---:|
| 60 | 56.2 / 56.3fps | 56.2 / 56.3fps | 2.4 / 2.0MB | 491 / 244 | 250 / 0 | 3 |
| 150 | 56.0 / 56.3fps | 56.2 / 56.2fps | 2.9 / 2.3MB | 1206 / 604 | 605 / 0 | 3 |
| 300 | 55.4 / 56.4fps | 56.2 / 56.2fps | 3.5 / 3.5MB | 2360 / 1204 | 1159 / 0 | 3 |
| 500 | 53.3 / 56.6fps | 56.1 / 56.1fps | 4.6 / 18.1MB | 3936 / 2004 | 1935 / 0 | 3 |

## 确定性布局切换耗时（0.3.0 新增：放射状 / 时间轴）

- 运行：`node bench/run-modes.mjs --sizes=60,150,300,500 --label=modes4 --no-shots` · 2026-12-12 · Edg/158.0.4370.61 · 空跑 rAF 35.5fps
- 口径：一次「切布局」= `ZoteroGraphLayoutModes.create()` + 算坐标 + 写一遍 DOM + `fitView()`，`performance.now()` 前后包住，每档重复 3 次取中位。
- 和上面的力导向表**不是一回事**：确定性布局不起 tick、不进 rAF（`layout.deterministic === true` 时 `render()` 只 `paintLayout()` 一次），所以耗时是纯计算加一次绘制，与收敛时间无关。

| 节点 | 边 | 放射状 中位 | 时间轴 中位 | 世界尺寸（放射/时间轴） | 切换后缩放 | 全图在视口内 |
|---:|---:|---:|---:|---|---|---|
| 60 | 250 | 3.3ms | 2.6ms | 912×912 / 1520×480 | 66% / 53% | ✓ / ✓ |
| 150 | 605 | 5.8ms | 4.7ms | 1168×1168 / 1744×680 | 51% / 46% | ✓ / ✓ |
| 300 | 1159 | 9.7ms | 7.2ms | 1424×1424 / 1744×1336 | 42% / 45% | ✓ / ✓ |
| 500 | 1935 | 13.6ms | 12.3ms | 1680×1680 / 1744×2040 | 36% / 29% | ✓ / ✓ |

判据是 300 节点 <200ms：实测 9.7ms / 7.2ms，余量约 20 倍。同一份数据集早一次单独跑（`results/modes.json`）得 6.9ms，机器负载差异在这个量级，都远低于判据。

三布局的截图与 SVG 在同一份报告里对齐（300 节点 / 1159 边）：

- `bench/shots/modes-300-radial-light.png`、`modes-300-radial-dark.png`
- `bench/shots/modes-300-timeline-light.png`、`modes-300-timeline-dark.png`
- 导出件：`bench/results/modes-300-radial.svg`、`modes-300-timeline.svg`

## 结论

- 300 节点：收敛 26.4s → 1.2s，布局中拖拽 15.8 → 56.6fps（元素 2360 → 1204），达标线是 <2s / ≥45fps。
- 60 节点也快了（4.9s → 1.9s）：改造前是"277 帧被帧率绑架"，现在按每帧迭代数推进并提前认收敛，不是靠砍质量换的。
- 500 节点：收敛 52.2s → 1.6s、热拖拽 5.6 → 50.1fps，不崩；峰值堆 4.6 → 18.1MB 是批量 path 的字符串垃圾（驻留堆同为 2.1MB），见"遗留风险"。
- 无头浏览器 rAF 上限约 56fps，"56fps"就是天花板；真实余量看 500 节点那行（此时已用上四叉树近似）。
- 确定性布局（0.3.0）不吃帧率：300 节点切换 9.7ms / 7.2ms，500 节点也只要 13.6ms / 12.3ms，四档都 `全图在视口内`。它快不是因为优化，而是因为压根没有迭代过程。

## 怎么复跑

```sh
node bench/run-browser.mjs --label=before-long   # 需要旧代码：git checkout <改造前 commit> -- content modules
node bench/run-browser.mjs --label=after
node bench/report.mjs
```

确定性布局另有一套装置（同一个 `page.html` / `datasets.js` / `harness.js`，只多一个模式维度）：

```sh
node bench/run-modes.mjs --sizes=300 --label=modes   # 带截图，出 light/dark 两张 PNG + 一份 SVG
node bench/run-modes.mjs --sizes=60,150,300,500 --label=modes4 --no-shots   # 只量耗时
```

改造前那一档要在旧代码上跑。用工作树最省事，别在主目录 `git checkout` 旧文件（容易忘记切回）：

```sh
git worktree add ../zgraph-base 6ed8794
cp bench/harness.js bench/page.html bench/run-browser.mjs ../zgraph-base/bench/   # 用同一套测量脚本
cd ../zgraph-base && node bench/run-browser.mjs --label=before-long
```

## 遗留风险

- **500 节点峰值堆上涨**：批量 path 每帧生成一整条 `d` 字符串（约 58KB），`setAttribute` 后旧串变成垃圾；GC 跟不上时采样峰值到 18.1MB。驻留堆前后都是 2.1MB，不是泄漏。若要压低：复用节点坐标字符串（每帧每节点算一次，而不是每条边算两次）、或只重画端点有变化的图层。
- 无头浏览器与 Zotero 的 Gecko 在 SVG 属性写入路径上实现不同，fps 的**绝对值**不能直接搬到真机；判据是同一引擎下的前后对比 + 真机操作手感。
- 四叉树（>400 节点）只做近似，单测守着均值误差 <10%、最大 <60%；视觉上 500 节点档未做逐点比对。

---

# 0.5.0：力导向引擎迁移到 d3-force@3.0.1

- 改造前（本段对比基线）：`bench/results/after.json`（0.4.0 手写力导向 + Barnes-Hut）
- 改造后：`bench/results/d3.json` · 2026-12-15 · Edg/159.0.4402.55 · 空跑 rAF 59.9fps
- 配置：`modules/force-layout.js` 的 `DEFAULTS`（repulsion 2600 / attraction 0.025 /
  linkDistance 200 / damping 0.84 / gravity 0.0015 / alphaDecay 0.9772 / alphaMin 0.02 /
  collideGap 6 / collideStrength 0.5 / collideIterations 1 / distanceMax = linkDistance×4，
  电荷 `charge = -repulsion × scale × 0.005`）。完整推导见 `docs/specs/graph-performance.md` §10.2。

## 收敛与帧率（同口径 3 次中位）

| 节点 | 边 | 0.4.0 收敛 | d3-force 收敛 | 0.4.0 热拖拽 | d3-force 热拖拽 | 0.4.0 峰值堆 | d3-force 峰值堆 | d3-force 残留堆 | d3 轮数 / 帧数 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 60 | 250 | 1930ms | 1150ms | 56.4fps | 60.0fps | 2.0MB | 5.9MB | 1.6MB | 140 / 69 |
| 150 | 605 | 1633ms | 934ms | 56.4fps | 60.0fps | 2.3MB | 17.8MB | 2.4MB | 171 / 56 |
| 300 | 1159 | 1231ms | 1051ms | 56.6fps | 56.4fps | 3.5MB | 44.1MB | 3.1MB | 171 / 61 |
| 500 | 1935 | 1566ms | 2260ms | 50.1fps | 41.1fps | 18.1MB | 35.9MB | 3.6MB | 170 / 114 |

- 60 档判据（不慢于改造后 1930ms）：1150ms；300 档收敛 <2s、热拖拽 ≥45fps：1051ms / 56.4fps；
  500 档能出图不崩：2260ms 收敛、41.1fps。
- 150/300 与 0.4.0 接近；500 档从 1566ms 退到 2260ms，原因不是单轮变慢多少，而是
  **连边力 + 碰撞 + 电荷都在 d3 的逐轮 `tick` 里全量算**（0.4.0 的斥力在低 alpha 阶段
  提前降精度，且碰撞是后处理近似）。`--diag` 拆账：500 档力循环 10.43ms/帧（3.78ms/轮），
  非力循环 7.6ms/帧，单帧 18.0ms（p95 24.5ms）；300 档 8.26ms/帧（2.02ms/轮）+ 8.4ms，
  单帧 16.6ms（p95 18.8ms）。`layoutFrameBudgetMs` 默认 8ms 在超预算时只把迭代拆到后续帧，
  不丢轮数，因此收敛墙钟对负载敏感（500 档三次 1785/2260/2600ms）。
- 峰值堆上涨与 0.4.0 同一来源（批量 path 每帧重建 `d` 字符串的临时垃圾）：残留堆 1.6–3.6MB，
  无不收敛/泄漏。d3-force 每轮的力计算是纯数值 + 四叉树临时对象，不产生随轮数累积的常驻数据。

## 拖拽专项（`node bench/drag-test.mjs --size=N`，CDP 真鼠标事件）

按住 0.5s → 绕圈 2s → 松手，浅色主题，`bench/shots/drag-<n>-{hold,moving,released}.png`：

| 节点 | 按住 0.5s 残余位移 | 松手到静默 | 拖拽 fps | 邻居单帧最大位移（模型/屏幕 px） | 跟随误差（屏幕 px） | 拖拽 alpha 稳态 |
|---:|---:|---:|---:|---:|---:|---|
| 60 | 0（末 100ms） | 367ms | 60.5 | 6.17 / 7.17 | 0.84 | 0.060 ± 0.000 |
| 150 | 0 | 267ms | 59.5 | 5.79 / 3.67 | 1.63 | 0.060 ± 0.000 |
| 300 | 0 | 198ms | 58.5 | 8.25 / 3.60 | 2.38 | 0.060 ± 0.000 |
| 500 | 0 | 367ms | 50.5 | 13.24 / 4.49 | 2.92 | 0.060 ± 0.000 |

四项判据全部满足：按住静止末 100ms 位移为 0；松手 <0.6s 静默（`alpha<=alphaMin`、rAF 停）；
邻居单帧屏幕位移 ≤12px（500 档最大 4.49px）；拖拽 ≥45fps（最低 50.5fps）。
拖拽态验证：`zg-dragging-node` / `zg-node-dragging` 类存在、节点被提到最上层、
`alphaTarget=0`、松手后类与 `dragging` 清除、节点保持 `pinned=true`（沿用 0.4.0 行为）。

## 总览构图（`node bench/run-overview.mjs`，真实构图 300/500 节点）

| 节点 | 边 | 0.4.0 力导向 | d3-force 力导向 | 0.4.0 轮数 | d3 轮数 | 预算 3000ms 内收敛 |
|---:|---:|---:|---:|---:|---:|---|
| 300 | 3757 | 2701.7ms | 1174.3ms | 280 | 172 | ✓（0.4.0 亦在预算内） |
| 500 | 6183 | 11774.7ms（预算版 3052.6ms 截停在 80 轮未收敛） | 2356.7ms | 280 | 170 | ✓（0.4.0 被截停） |

`bench/results/overview.json` 已用 0.5.0 数值覆盖（旧值见 git 历史），
`docs/specs/graph-performance.md` §10.6 记录了真机总览 154 节点 168 轮 / 1174ms 预算内收敛。

## 放射状 / 时间轴（逐点不变）

`node bench/run-modes.mjs --sizes=60,150,300,500 --label=modes-d3 --no-shots`：
放射状 4.2 / 6.7 / 9.9 / 14.6ms，时间轴 4.4 / 7.2 / 10.9 / 16.2ms，
世界尺寸与 0.4.0 完全一致（`modules/layout-modes.js` 未改动，`layout-modes` 单测原样通过）。

## 黄金坐标重录（`tests/fixtures/force-60-t277.json`）

- 重录理由：引擎从手写力导向换成 d3-force@3.0.1，力函数积分步进（d3 的
  `alpha += (alphaTarget-alpha)*alphaDecay`、`velocityDecay` 与每轮 `fx/fy` 回写）
  与旧实现不同，旧坐标不可能保持；新 fixture 的 `engine` 字段为 `d3-force@3.0.1`，
  `note` 写明重录日期与配置。
- 采样口径不变：marks `[0,1,10,50,120,277]`，60 节点固定数据集。
- 重录用例由 `bench/dump-golden.mjs` 生成；单测还校验 `Force.ENGINE === golden.engine`，
  引擎版本或常数一变就会红，防止静默漂移。
- 未删用例：`tests/force-layout.test.mjs` 15 条（新增 8 条），`layout-modes` 原用例一字未改。

## 怎么复跑 0.5.0

```sh
node bench/run-browser.mjs --label=d3                    # 收敛/帧率/内存/截图/导出 SVG
node bench/run-browser.mjs --label=diag-d3 --diag       # 力循环 vs 绘制拆账
node bench/drag-test.mjs --size=300                     # 拖拽专项（60/150/300/500）
node bench/run-modes.mjs --sizes=60,150,300,500 --label=modes-d3 --no-shots
node bench/run-overview.mjs                              # 真实构图 300/500 总览
node bench/dump-golden.mjs                               # 重录黄金坐标
```

旧基线（0.4.0）重跑需在旧提交工作树进行，命令沿用上一节，页面同样要引 `modules/d3-force.bundle.js`
之前的分支（0.4.0 的 `page.html` 没有 bundle 标签，直接跑旧工作树自己的版本即可）。

## 0.5.0 遗留风险

- 500 节点热拖拽 41.1fps，低于 45fps 线但这一档验收只要求「能出图不崩」；若要拉到 45fps，
  可把 500 档 `iterationsPerFrame` 从 5 降到 4 或把 `layoutFrameBudgetMs` 默认降到 6ms
  （代价是收敛时间变长，需重录基线与 diag）。
- 电荷 `-repulsion×scale×0.005` 是按 1/r 长程力与目标团簇半径反推的经验映射，
  不是从旧 Barnes-Hut 公式逐项推导；视觉与 4 档基准已对齐，改 `repulsion` 时要一并观察
  300/500 档成团尺度（`docs/configuration.md` §3.1）。
- 无头 Edge 与 Zotero Gecko 的 SVG 属性写入成本不同，fps 绝对值不可横移；真机数字见
  `docs/assets/verification/d3-force-session.txt`。
- d3-force 的 `forceCollide` 不乘 alpha，静态时仍每帧执行；当前由 `quietRounds` 与
  `alphaMin` 提前止停，未出现空转。

## 0.6.0 时间轴重设计（年表散点图，ADR-0011）

`layout-modes.js#timeline()` 从「按年份成列」改为横向年份轴 + 年度点阵 + 关键标注 + 未知年份附录；
放射状与力导向未改。判据不变：300 节点切换 < 200ms。

复跑：

```sh
node bench/run-modes.mjs --sizes=300 --label=modes-tl                        # 带浅深截图 + SVG + modes-tl.json
node bench/run-modes.mjs --sizes=60,150,300,500 --label=modes-tl-sizes --no-shots
```

| n | 模式 | 切换中位（3 次） | 世界尺寸 | 适应视图缩放 | 元素数 | 全图在视口内 |
|---:|---|---:|---|---:|---:|---|
| 60 | timeline | 3.1ms | 926×324 | 86% | 279 | ✓ |
| 150 | timeline | 3.1ms | 926×346 | 86% | 549 | ✓ |
| 300 | timeline | **4.5ms**（带截图那次 9.8ms） | 926×390 | **86%** | 999 | ✓ |
| 500 | timeline | 10.4ms | 926×401 | 86% | 1599 | ✓ |
| 300 | radial（对照） | 6.1ms（带截图那次 13.5ms） | 1424×1424 | 42% | 1205 | ✓ |

- 旧版时间轴（0.5.0 及以前，`bench/results/modes-d3.json`）：60 档世界 1520×480 / 缩放 53%，
  300 档 **1744×1336 / 缩放到 45%**，500 档 **1744×2040 / 缩放 29%**——世界宽高都随年份列与节点行数
  持续增长。真实库总览更因绝大多数节点无年份压成最左侧一根竖线、缩放 8%。
- 新版世界尺寸**基本不随节点数增长**（60→500 行高 324→401，宽度恒 926）：节点多只抬高年份槽内堆叠行数，
  节省出的空间直接体现为缩放 86%（旧版 500 档 29%）。
- 图内文字只保留年份刻度（11px，按间距跳标）与最多 12 条关键标注（12px，错行），
  不再有几百条节点标题叠字；缩放不反向缩放这些文字（屏幕恒定字号）。
- 导出 SVG：`bench/results/modes-300-timeline.svg` 内联 `.zg-tl-*` 规则（仅时间轴模式追加），
  放射状导出件 `modes-300-radial.svg` 与 0.5.0 一致（本次同时修正了 `exportStyleSheet()` 的纸感回退色，
  radial 的 bench 出图/导出色值随之对齐真实令牌）。
- 真机验证（Zotero 10.0.8 真实库 4202 篇，总览 154 节点/52 边）见
  `docs/assets/verification/timeline-real-library-*.png` 与 `timeline-session.txt`。
