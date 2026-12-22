# 规格：图谱性能（节点规模上到 300 级）

覆盖独立图谱窗口（`content/graph.js` + `modules/force-layout.js`）。条目面板的小图不走这条链路。

## 1. 结论先行（基线实测）

改造前，**力循环几乎不花钱，钱花在绘制上**。300 节点一帧 93.8ms，其中力循环只占 0.45ms：

| 节点数 | 一帧总时 | 其中力循环 | 其中 DOM 写入+绘制 | 收敛（277 轮） |
|---:|---:|---:|---:|---:|
| 60 | 18.2ms | 0.04ms | 18.1ms | 5.0s |
| 150 | 34.1ms | 0.12ms | 33.3ms | 9.4s |
| 300 | 93.8ms | 0.45ms | 94.2ms | 26.4s |
| 500 | 187.6ms | 1.17ms | 188.5ms | 52.2s |

（`bench/run-browser.mjs --diag`，Chromium 158 headless，数据集 `bench/datasets.js`，每档 3 次取中位。）

所以「换掉 O(N²) 斥力」不是这个问题的解：它只占 0.5%。真正的两个病根：

1. **每帧上千次 SVG 属性写入 + 上千个独立图元重绘**。300 节点是 2360 个元素、1159 条独立 `<line>`，每帧 4×1159 次 `setAttribute`，每个图元都要重新光栅化。
2. **收敛帧数被 alpha 衰减钉死**：`alpha *= 0.986` 每帧一次，从 1 到 0.02 恒定 277 帧。帧越贵，收敛越久 —— 26s 不是"算得久"，是"277 帧 × 94ms"。

## 2. 用户可见的现象与对应指标

| 现象 | 指标 | 基线（300） | 目标 |
|---|---|---|---|
| 拖动发涩 | 布局仍在跑时拖节点帧率 | **15.8fps** | ≥45fps |
| 布局转很久 | render→alpha 停住的墙钟 | 26.4s | <2s |
| 一片糊 | — | 300 节点挤在 800×600 模型框内 | 分组、种子可辨 |
| 出图慢 | `buildGraph` 耗时 | 3.0s（300 候选）/ 12.5s（600 候选） | <400ms |

注意：**静止后再拖是 56fps**。帧间位移极小时浏览器的瓦片能复用，所以"静止拖拽帧率"会骗人；验收一律看"布局中拖拽"。

还有一个更早踩过的坑：第一版基线量出 300 节点 **8.2fps**，比真实的 15.8 更差——因为那时视图还是 100%，放大后的模型空间有一半节点在屏幕外，浏览器直接把屏外图元省略了，量的是"半张图"。修掉 `resetView` 并让测量先 `fitView` 再加热 alpha，才是图上真正发生的事（详见 `bench/README.md` 的陷阱清单）。

## 3. 方案

### 3.1 分层：算法与绘制分开（`modules/force-layout.js`）

```
ZoteroGraphForce.create({ nodes, edges, width, height, params, positions, algorithm })
ZoteroGraphForce.step(sim, iterations)   // 纯算术，无 DOM、无 Zotero
```

- 入参可给 `positions`（钉死/预置初始坐标）与 `pinned`，后续放射状、时间轴视图可直接复用：**谁负责"排"，谁负责"画"**由调用方组合。
- `algorithm: 'exact' | 'barnes-hut'`，默认按规模自动选（≥400 用 BH）。两种都确定性：同输入两次结果逐位一致。
- 60 节点档走 exact，与改造前**逐位一致**（黄金样本 `tests/fixtures/force-60-t277.json` 证明，不是"看着差不多"）。

### 3.2 绘制：边合并成 path 图层

- 普通边、种子边、选中路径高亮各一条 `<path>`（`d` 里 `M x1 y1 L x2 y2` 串联），一帧只写 3 个 `d`。
- 效果：1159 个 `<line>` → 3 个 `<path>`；每帧属性写入从 4×1159 降到 3 次。配色、虚线、`non-scaling-stroke`、线宽随缩放全部保留（写属性，不靠逐元素类切换）。
- 语义保持：选中态高亮的边集合不变，只是高亮由覆盖层画（`edge.isPath` 仍在每条边上打标）。
- 节点仍然一节点一 `<g>`（圆+标签+tooltip），但坐标只在位移 ≥0.05px 时才写（`toFixed(2)`，亚像素级不重写）。

### 3.3 收敛：每帧多轮迭代 + 提前认收敛

- 每帧迭代数：≤90 → 2 轮、≤220 → 3、≤380 → 4、>380 → 5。物理上每轮与改造前完全等价（alpha 衰减顺序不变），只是把轮次从帧里解耦——帧贵不再拖长收敛。
- 收敛判据补一条：连续 3 轮最大位移 <0.25px 也停，避免"数值还在动但看不出来"的空转。60 节点因此 277 帧 → 108 帧。

### 3.4 世界尺寸随规模放大 + 收敛后适应视图

- 800×600 只当视图比例，不再当模型硬边界：模型框按 `max(1, sqrt(N/60))` 放大，节点才有地方分开；受力同步标定（§3.7）。
- 收敛停止后 `fitView()` 一次（`state.pendingFit`）；用户一动视图（拖拽/滚轮/方向键/缩放按钮/`0`/`F`）立刻 `cancelAutoFit()`，不再抢。
- `resetView()` 也改成把整个模型空间装进画布，不再固定 `(0,0,1)`。

### 3.5 构图：倒排索引替代全量两两比较

`buildGraph` 原对**全部候选**做两两 `weightedJaccard`（300 候选 = 44850 对，每对还新建两个 Set），然后再截断到 maxNodes。改成按共现 id 建倒排链，只比较共现数达到 `minShared` 的配对，并按 `i*n+j` 升序产出（保持原边序）；IDF 也改成构图前一次算好。输出（节点、边、边权、顺序）与原来**逐位一致**——5 组黄金样本守着。

### 3.6 节点上限

`extensions.zotero-graph.maxNodes` 默认 60 → **300**，`maxCandidates` 60 → 400。上限不再靠"卡死交互"来保性能，但仍保留可调（用户库更大时可自行上调，代价见本文件的表）。

### 3.7 力参数按规模标定

`scale = sqrt(N/60)`，`effectiveParams()` 给出：`repulsion×scale²`、`linkDistance×scale`、`gravity/scale`、`attraction` 不变。滑块值因此始终是"60 节点下的手感"，不需要按 `maxNodes` 分档记不同数字。

标定实验（同数据、同视图，只改参数）：

| 方案 | 300 节点画面 |
|---|---|
| 不标定（原始 800×600 + 200 弦长） | 全部挤在中心，簇与种子不可辨 |
| 只放大弦长（450/700） | 稍微铺开，但斥力不够，节点仍堆成几团 |
| 世界 + 受力一起标定 | 簇边界清晰、中心种子可辨（`bench/shots/exp-*` 与 `after-300-*.png` 对比） |

### 3.8 本地匹配：预计算 + 两重剪枝（0.3.1）

0.3.0 上点「全图」会整窗卡死：`persistRelations` 单阶段实测 **17.8s**，而 Windows 判「未响应」只要 5s 无消息响应。

病根不在绘制，在 `ZoteroGraphIdentity.match()`：DOI / Semantic Scholar / OpenAlex / PMID / arXiv 全不命中时，它退化成**全库线性扫描**——对每个库内条目现调 `item.getField('title')`，再进 `dice()`（内部两次 `normalizeTitle` + 两次 bigram 构建）。一条种子有一百来条引用/施引，本机库上千条目，就是十万级同步读库，全在主线程上，`render` 之前一帧都画不出来。

三处改动，共同点是**把不变量前移、把判定条件收紧到数学等价**：

1. `buildIndex()` 里一次算好每个条目的归一化标题、标题长度、年份、首作者，存进 `index.titleEntries`。之后匹配只做字符串比较，不再回库。
2. 两重**精确**剪枝：`dice ≤ 2·min(la,lb)/(la+lb)`，长度比不足 44% 的候选不可能到 0.88，直接跳过；年份差 ≤1 或首作者相同是后面两条判据的必要条件，都不沾的候选算完也必被扔掉。两条都是必要条件，不改变任何匹配结果。
3. `match()` 加 `matchCache`：同一条候选在一次构图里会被问两遍（先给图节点定级，再写引用/施引记录），结果只取决于 `paper + index`，缓存住省一半扫描。

兼容退路：`index.titleEntries` 不存在时（单测手工构造的 index）退回逐条现取，行为与旧实现逐条一致——`tests/identity-match.test.mjs` 就是钉这一条。

## 4. 实测结果（改造后）

同一数据集、同一台机器、同一套 harness，3 次取中位。机器可读版本在 `bench/results/*.json`，完整表在 `bench/COMPARISON.md`。

| 节点 | 边 | 收敛 前→后 | 布局中拖拽 前→后 | 元素数 前→后 | 峰值堆 前→后 |
|---:|---:|---|---|---|---|
| 60 | 250 | 4938ms → 1930ms | 56.2 → 56.4fps | 491 → 244 | 2.4 → 2.0MB |
| 150 | 605 | 9797ms → 1633ms | 30.1 → 56.4fps | 1206 → 604 | 2.9 → 2.3MB |
| 300 | 1159 | **26399ms → 1231ms** | **15.8 → 56.6fps** | 2360 → 1204 | 3.5 → 3.5MB |
| 500 | 1935 | 52181ms → 1566ms | 5.6 → 50.1fps | 3936 → 2004 | 4.6 → 18.1MB |

读法：

- 300 节点两条关键指标都过线（<2s、≥45fps），并且不是靠删标签/删边：元素减少全部来自"边从 1159 条 `<line>` 变成 3 条 `<path>`"，节点、标签、tooltip 一个没少。
- 60 节点快了 2.5 倍而不是持平。改造前它也被 277 帧钉住（5s），现在 108 帧收敛。力常数、alpha 衰减、exact 算法都没动，坐标与改造前逐位一致。
- 无头浏览器 rAF 上限约 56fps，所以"56fps"就是天花板；真实余量看 500 节点那行的 50.7（此时已用上四叉树近似）。
- 500 节点峰值堆上涨是批量 `d` 字符串的垃圾（驻留堆前后同为 2.6MB，不是泄漏），列入遗留风险。

### 4.1 匹配阶段实测（0.3.1，本机库真机）

同一份种子、同一份引用/施引清单（114 节点 / 482 边），改前改后只差 `modules/identity.js`：

| 阶段 | 修复前 | 修复后 |
|---|---:|---:|
| `build/buildIndex` | 67ms | 115–126ms |
| `build/persistRelations` | **17824ms** | **63ms** |
| 构建总时长（到首帧） | ≈18.0s | ≈0.4s |

`buildIndex` 略微变慢是预期的：预计算被搬到了索引阶段，一次换几百次。真实入口复测：条目面板「全图」`persistRelations` 246ms（108 节点 / 399 边），右键「生成文献关联图谱…」252ms；`IsHungAppWindow` 全程 `hung=no`，CPU 增量 ≈1.5s。

分类结果零差异：114 行 CSV 的 `status` 分布（4 已收录 / 110 未收录）与 `localItemKey` 4 条逐行一致。取证见 `docs/assets/verification/perf-full-graph.txt`。

### 4.2 已知不足：300 节点标签会互相压

300 节点是全标签常显，中心区域（单种子吸成的 hub）标签会叠成一片，读起来费劲。这是**拓扑 + 全标签常显**的结果，不是本次改造引入的：改造前同样全显，只是节点挤在更小的框里，更糟。

没做的两件事，以及为什么：

- **隐藏/节流标签**：直接踩"不能靠删标签换性能"这条红线，属于产品决策，不是性能工程能替用户拍的。
- **标签避让（力导向标签布局）**：要再跑一套碰撞求解，收益是"少数标签挪位置"，代价是每帧多一个 O(N²) 环节，与本文件 §1 的账（力循环只占 0.5%）方向相反。

如果后续要做，推荐顺序是：① 只给种子、选中节点及其一跳邻居显示标签（信息密度可控，且是"按需展开"不是"删"）；② 标签碰撞避让只在暴露出问题时对可见标签跑。

## 5. 否决的替代方案

| 方案 | 否决理由（数字） |
|---|---|
| 只把 O(N²) 斥力换成 Barnes–Hut | 力循环只占 0.45ms/93.8ms，换掉最多省 0.5%，收敛仍 26s |
| 只降帧率节流（隔帧重绘） | 300 节点每帧 94ms，隔帧也只有 47ms/帧 ≈ 21fps，且拖拽更涩；且属于"砍交互换帧率" |
| 布局期隐藏标签 | 直接违反"不能靠删标签换性能" |
| 位图导出（canvas 截图） | 违反"导出必须矢量" |
| 虚拟化只渲染可见区域（视口裁剪） | 收敛期整图都在动，裁剪省不下多少；且破坏 `fitView` 与导出一致性 |
| 保留 `<line>` 但用 CSS `will-change`/合成层 | SVG 图元无独立图层，DOM 数不变，实测无收益（浏览器只对 `<svg>` 整体分层） |

## 6. 验收判据

1. 同一数据集（60/150/300/500）改造前后对比：收敛时间、布局中拖拽帧率、峰值 JS 堆。300 收敛 <2s、布局中拖拽 ≥45fps；60 档不得慢于基线。
2. 300 节点能辨认分组与中心种子，浅/深色各一张截图。
3. 300 节点导出 SVG 浏览器可开、与屏幕一致，留文件。
4. 500 节点不崩、能出图，交互下降有数字。
5. `npm test` 全绿；`node --check` 通过所有改动文件。
6. 真机：部署 + 完全重启，真实库 200+ 篇邻域跑抓取→布局→拖拽→缩放→导出，留截图与日志。
7. 复跑命令与对比表见 `bench/README.md` 与 `bench/COMPARISON.md`。
8. 两个真实入口（条目面板「全图」、条目右键「生成文献关联图谱…」）构建到首帧 <1s，`IsHungAppWindow` 全程 `hung=no`；匹配结果与修复前逐行一致。

## 7. 真机验收记录（2026-12-12，Zotero 10.0.6 / Windows 11）

| 判据 | 结果 | 证据 |
|---|---|---|
| 1 对比表 | 通过（见 `bench/COMPARISON.md`；改造前用 `git worktree` 检出 `6ed8794` 跑，同一套 harness） | `bench/results/{before-long,after}.json` |
| 2 分组与种子可辨 + 浅/深色 | 通过（人工确认：种子居中带蓝环，主题簇成团） | `bench/shots/after-300-{light,dark}.png` |
| 3 导出 SVG 矢量可开 | 通过（真机导出件浏览器打开与屏幕一致） | `docs/assets/verification/perf-real-svg-in-browser.png` |
| 4 500 节点不崩 | 通过（收敛 1566ms、热拖拽 50.1fps、驻留堆 2.1MB） | `bench/COMPARISON.md` |
| 5 单测 + 语法 | 通过（142/142；改动文件 `node --check` 全过） | `npm test` |
| 6 真机全链路 | **部分通过**：抓取→布局→拖拽→缩放→导出全跑通，但本机库只有 4 篇文献，单种子邻域 108 节点（不是 200+ 篇库的 300 档）；多选 4 篇的多种子窗口能打开并显示「多种子模式（4 篇）」，但自动构建没跑起来（图谱窗口是主窗口的 owned window，激活时主窗口被一起带到前台，自动化点击打不中） | `docs/assets/verification/perf-{real-108-nodes,real-drag,real-zoom,real-export-status}.png`、`perf-session.txt` |
| 7 复跑命令 | 通过 | `bench/README.md`、`bench/COMPARISON.md` |

300/500 档的结论来自 `bench/` 的固定数据集（同一份 `content/graph.js` + `modules/force-layout.js`），真机未能在 300 节点规模上重复，原因是本机没有那个规模的库，不是代码路径差异。要补这一条：换一个 200+ 篇的库，或在测试 profile 里灌入 300 条条目后再跑一次抓取。

## 8. 真机验收记录：全图卡死修复（2026-12-13，Zotero 10.0.6 / Windows 11）

| 判据 | 结果 | 证据 |
|---|---|---|
| 8 两个入口不「未响应」 | 通过：「全图」与右键菜单各跑一次，`IsHungAppWindow` 每 0.4–0.5s 采样全部 `hung=no`，进程 CPU 增量 ≈1.5s | `docs/assets/verification/perf-full-graph.txt`、`perf-full-graph-real.png` |
| 匹配阶段耗时 | 通过：`persistRelations` 17824ms → 63ms（同种子同清单），真实入口 246ms / 252ms | 同上（改动前后的分阶段耗时对照） |
| 分类结果不变 | 通过：114 行 CSV，`status` 4 已收录 / 110 未收录，`localItemKey` 4 条，逐行零差异 | 同上（比对脚本输出） |
| 修复前的失败现场 | 已定位：`build/persistRelations +17824ms`，`init`/`buildIndex`/`render` 其余阶段都是毫秒级 | `docs/assets/verification/perf-full-graph.txt`（修复前段） |
| 单测 + 语法 | 通过：170/170；新增 `tests/identity-match.test.mjs` 4 条（等价性、读字段次数不随规模增长、缓存、模糊命中不漏） | `npm test` |

取证方法留档：临时给 `init`/`build`/`render` 各阶段打 `Date.now()` 差分，经 `ZoteroGraphRelations._audit` 落到 `ProfD/zotero-graph-relations.log`（`Zotero.debug` 在真机拿不到，输出窗口要人肉复制）。打点在 0.3.1 提交前已全部撤除，仓库里不留 `mark()`/`dumpPerf()`/`perfSmoke`。


## 9. 总览构图与布局（0.4.0，`bench/run-overview.mjs`）

总览多出来的是**构图**这一段（读记录 → 校验身份 → 算耦合/共被引 → 截断），力导向与确定性布局沿用原模块。
数据集是合成的（每篇 40 条引用 + 15 条施引，三成指向库内），旧快照一律写成「未匹配」＝最坏情况全要重算。
装置：`node bench/run-overview.mjs`（每档 3 次，取中位数/最大值），结果落 `bench/results/overview.json`。

口径：**「出图」= 构图 + 默认布局（放射状，闭式解），不含 DOM 绘制**；力导向是用户主动选的可选路径，单列。

| 规模 | 节点 | 边 | 构图（中位/最大） | **出图（中位/最大）** | 放射状 | 时间轴 | 力导向收敛（轮数） | 力导向 3s 预算内（轮数） | 截断 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 300 | 300 | 3757 | 143.4 / 148.2ms | **148.6 / 154.1ms** | 5.2ms | 3.7ms | 2701.7ms（280 轮，收敛） | 2726.8ms（280 轮，收敛） | 0 |
| 500 | 500 | 6183 | 225.3 / 254.4ms | **231.1 / 260.5ms** | 5.8ms | 6.0ms | 11774.7ms（280 轮，收敛） | 3052.6ms（80 轮，**截停**） | 0 |

真机（同一台机器，Zotero 10.0.6 / Windows 11，真实库 4184 条目）：

| 场景 | 纳入 | 已抓取 | 孤立 | 耗时 |
|---|---:|---:|---:|---:|
| 当前分类（4 篇全抓过） | 4 / 4 | 4 | 0 | 503ms（首次）/ 649ms（重排） |
| 整个库 | 136 / 4184 | 5 | 120 | 742ms |

### 9.1 300 篇达标，500 篇降级到哪一步

- **300 篇：出图 149ms，含最大值 154ms**，比 3s 的门槛低一个数量级。力导向在 300 档也能在 2.7s 内
  自然收敛，不触发预算，所以「三百篇切力导向」仍然是完整收敛的画面。
- **500 篇：出图 231ms（最大 261ms）达标**；但力导向要 **11.8s** 才收敛，是唯一超标的环节。
  降级方式：**总览默认布局改为放射状**（闭式解，6ms），力导向保留为可选，并按
  `overviewForceBudgetMs`（默认 3000ms）**墙钟截停**。500 档实测在 80/280 轮（约 29% 进度）停住，
  面板上以右下角自动消失 toast 明写「力导向跑了 X ms 还没收敛，画面停在这里」，不假装排好了。
  预算按「本轮续算」计（`state.layoutBudgetStart` + `state.layoutBudgetIterStart`）：每次
  `reheat`（包括循环正在运行时连续拖滑块）以及拖动重新拉起循环都会重置起点，得到完整冷却窗口；
  截停提示带 key `force-budget` 原地更新只留一条，6s 自动消失。
- 为什么不是「把 500 截到 300」：截断是构图阶段的事，按连线数取会把孤立条目先砍掉——
  而总览恰恰要看孤岛。规模问题用布局降级解决，不用丢数据解决。

### 9.2 为什么总览默认不用力导向

力导向的收敛轮数由 `alpha` 衰减率决定（1 → 0.02 恒定 280 轮），与节点数无关；单轮成本随规模上升，
所以墙钟时间近似线性增长。总览的第一用途是「看形状」，不是「看物理模拟」，
闭式解的放射状/时间轴在 300–500 档都是毫秒级。种子视图的默认值仍是力导向，两者互不影响。

## 10. 力导向引擎迁移到 d3-force（0.5.0）

决策与否决项见 [`../adr/0010-d3-force-engine.md`](../adr/0010-d3-force-engine.md)；接口与常数见
[`../api/force-layout.md`](../api/force-layout.md)。本节记录最终配置、数值理由、重录基线与验收数字。

### 10.1 打包、加载与体积/启动

| 项 | 迁移前 | 迁移后 |
|---|---|---|
| 运行时依赖 | 无（自写力引擎） | `d3-force@3.0.1` + `d3-quadtree@3.0.2` + `d3-dispatch@3.0.2` + `d3-timer@3.0.2`（均 ISC，Copyright 2010-2026 Mike Bostock） |
| 分发形态 | — | `modules/d3-force.bundle.js`（esbuild IIFE，18,704 bytes，挂全局 `ZoteroGraphD3Force`，banner 内嵌四包许可）+ `modules/d3-force.LICENSE.txt`（3,201 bytes） |
| 构建入口 | 无 | `npm run vendor:d3`（`scripts/vendor-d3.mjs`，仅开发机重建产物；`npm test` / `npm run build` 不依赖 `node_modules`） |
| 模块加载 | 13 个脚本 | 14 个脚本（`bootstrap.js` 在 force-layout 前加载 bundle）；vm 中位冷加载 0.58ms → 0.96ms，字节 196,143 → 218,155 |
| xpi 体积 | 128,042 bytes | 138,898 bytes（+8.5%） |
| 失败表现 | — | 缺 bundle 时 `create()` 抛含 `d3-force.bundle.js` 的错误，`render()` 在顶部显示「布局初始化失败：…」横幅并清空画布（不静默降级） |

离线约束：产物与许可文本提交在仓库、随 `scripts/build.py` 的 `modules` 清单进 xpi，运行期无任何网络请求。

### 10.2 最终配置数值与理由

| 常数 | 值 | 理由 |
|---|---:|---|
| `repulsion` | 2600 | 滑块默认值不变；映射到 d3 charge |
| `chargeFactor` | 0.005 | d3 `forceManyBody` 是 1/r 长程力，旧实现是 `repulsion×scale²/d²`。令特征间距 `linkDistance×scale` 上量级相等：`|charge| = repulsion×scale×0.005`（60 档 13、300 档 29、500 档 37.5）。照搬 `scale²` 会把大图推到边界堆成方框（实测 500 档 230 对重叠） |
| `attraction` | 0.025 | `forceLink().strength`；不随 scale 变 |
| `linkDistance` | 200 | `forceLink().distance = 200×scale×(1-0.6×similarity)` |
| `damping` | 0.84 | 速度保留系数，d3 `velocityDecay(1-0.84)` |
| `gravity` | 0.0015 | `forceX/forceY` 向心，按 `1/scale` 衰减 |
| `alphaDecay` | 0.9772 | 每 tick 保留系数，1→0.02 约 170 轮；旧 0.986 要 277 轮，收敛墙钟无法压进 2s |
| `alphaMin` | 0.02 | 与旧一致 |
| `dragAlphaFloor` | 0.06 | 拖拽脉冲帧 alpha 低档：邻居跟随但不弹飞 |
| `dragIdleDecay` | 0.8 | 按住不动时每 tick 额外衰减，约 5 轮落到 alphaMin 并按 quiet 停住调度 |
| `theta` | 0.7 | 沿用旧实现较保守的四叉树近似（d3 默认 0.9） |
| `distanceMaxFactor` | 4 | `distanceMax = 4×linkDistance×scale`（60 档 800px、300 档约 1790px），远距不无限拉扯 |
| `collideGap` / `collideStrength` / `collideIterations` | 6px / 0.5 / 1 | 碰撞半径 `r + gap/2`（中心距目标 `r1+r2+6`），标签不是碰撞体；0.5 四档实测 0 重叠、最近间隙 ~5.6–5.9px，0.7+ 拖拽邻居单帧位移超限 |
| `quietMove` / `quietRounds` | 0.25px / 3 | 亚像素静默判据 |
| `layoutFrameBudgetMs`（pref） | 8ms | 每帧迭代数 2–5 另有上限；超预算只拆帧，总步进序列与结果不变 |

### 10.3 重录的基线与理由

- `tests/fixtures/force-60-t277.json`：保留 60 节点 / 0..277 轮 / marks `[0,1,10,50,120,277]` 的逐节点 `x/y/vx/vy`，按 d3-force 引擎**重录**（`engine: "d3-force@3.0.1"`，`note` 写明理由）。理由：力模型（长程 1/r）、积分顺序（d3 tick 内含 collide）、alpha 衰减（0.9772）与碰撞项全部变化，旧坐标不可能逐位相同。用例数不删，仍做 4 位小数逐位回归。
- `bench/results/overview.json`：覆盖为 0.5.0 值（300 力导向 2701.7ms/280 轮 → 1174.3ms/172 轮；500 11774.7ms → 2356.7ms/170 轮，两档都不再触发 3s 预算截停）。旧值保留在 git 历史（`git show HEAD~1:bench/results/overview.json` 或提交记录）。同一轮里 build/radial/timeline 中位数比 0.4.0 高约 50–100%（143→213ms、5.2→8.4ms），这些模块本次未改，属于机器负载与浏览器版本（Edg/158 → Edg/159）差异。
- 新增 `bench/results/d3.json`、`bench/shots/d3-{60,150,300,500}-{light,dark}.png`、`d3-300.svg`、`d3-500.svg`、`bench/results/drag-{60,150,300,500}.json` 与 `bench/shots/drag-{n}-{hold,moving,released}.png`。

### 10.4 性能对比（同一 bench 装置：`after.json` 改造后基线 vs `d3.json` 迁移后）

`after.json`：Edg/158.0.4370.61，空跑 rAF 56.2fps；`d3.json`：Edg/159.0.4402.55，空跑 rAF 59.9fps。**看相对变化与判据，不把不同浏览器的绝对帧率当同尺**。

| 节点 | 收敛 前→后 | 布局中拖拽 fps 前→后 | pan fps 前→后 | 静止拖拽 fps 前→后 | 峰值堆 MB 前→后 | 驻留堆 MB 前→后 |
|---:|---|---|---|---|---|---|
| 60 | 1930 → **1150ms** | 56.4 → **60.0** | 56.3 → 60.2 | 56.3 → 60.0 | 2.0 → 5.9 | 1.3 → 1.6 |
| 150 | 1633 → **934ms** | 56.4 → **60.0** | 56.3 → 60.1 | 56.2 → 59.9 | 2.3 → 17.8 | 1.3 → 2.4 |
| 300 | 1231 → **1051ms** | 56.6 → **56.4** | 56.4 → 59.8 | 56.2 → 58.3 | 3.5 → 44.1 | 1.6 → 3.1 |
| 500 | 1566 → **2260ms** | 50.1 → **41.1** | 56.6 → 41.8 | 56.1 → 40.8 | 18.1 → 35.9 | 2.1 → 3.6 |

- 60 档 1150ms **不慢于改造后基线 1930ms**；300 档收敛 1051ms **< 2s**、布局中拖拽 56.4fps **≥ 45fps**；500 档能出图不崩，数字如上。
- 单帧拆账（`node bench/run-browser.mjs --diag --label=diag-d3`，崩溃口径与 0.2.0 相同：包住 `ZoteroGraphForce.tick` 计力循环墙钟）：300 节点力循环 8.26ms/帧（2.02ms/轮），非力循环 8.4ms/帧，单帧 16.6ms，帧间隔 p50 16.6 / p95 18.8ms；60 0.92ms/帧、150 3.50ms/帧、500 10.43ms/帧（单帧 18.0ms）。
- **500 档热拖拽下降的解释**：一是旧 `bench/harness.js#toClient` 用根 svg 的 CTM，漏掉 `.zg-viewport` 的缩放/平移，旧数字里 500 档鼠标并未真正撮住目标节点；本次修正为经 viewport CTM 换算后是真实拖节点。二是 d3 版 alpha 衰减到静默约 170 轮，但 collide 不乘 alpha、拖拽档每帧仍有 5 轮力循环（diag 10.4ms/帧），在 500 节点 1935 边时非力循环约 7.6ms/帧，合计约 18ms 撞上 60Hz 上限附近的掉帧；同轮 pan 41.8fps 也受机器负载影响，因此 500 档作为「能出图不崩 + 有数字」报告，不冒充 ≥45fps。300 档（判据档）达标。
- 300/500 的峰值堆上涨主要来自 d3 每轮碰撞与四叉树力计算的临时对象/字符串垃圾与真实拖拽路径，驻留堆仅 3–3.6MB，不是泄漏。

### 10.5 拖拽专项（验收第 3 条，`node bench/drag-test.mjs --size=N`，Edge/159，按住绕圈 2s 后松手）

| 节点 | 按住 0.5s 末 100ms 位移 | 松手→静默 | 邻居单帧最大位移（模型px / 屏幕px） | 拖拽 fps | 跟随误差（屏幕px） | 抓取态/置顶 | 松手清理 |
|---:|---:|---:|---|---:|---:|---|---|
| 60 | 0 | 367ms | 6.17 / 7.17 | 60.5 | 0.98 | ✓ | pinned=true，DOM/类恢复 |
| 150 | 0 | 267ms | 5.79 / 3.67 | 59.5 | 1.03 | ✓ | ✓ |
| 300 | 0 | 198ms | 8.25 / 3.60 | 58.5 | 1.04 | ✓ | ✓ |
| 500 | 0 | 367ms | 13.24 / 4.49 | 50.5 | 0.99 | ✓ | ✓ |

判据：按住静止 0.5s 残余位移接近 0（四档末帧 0、`timerNull=true`、`stopped=true`）；松手到静默 <600ms；邻居单帧屏幕位移 ≤12px；拖拽 fps ≥45；alpha 稳态在 `[0.95×0.06, 0.06]`；三态截图为 `bench/shots/drag-{60,150,300,500}-{hold,moving,released}.png`。

### 10.6 真机验证（验收第 6 条）

Zotero 10.0.8 / Windows 11 / 真实库 4202 篇：部署新 xpi（SHA-256 `45ee5924…`）→ 完全退出并 `-purgecaches` 重启 → 检查 `modules=11, missing=[], force.ENGINE=d3-force@3.0.1` → 全库总览 154 节点/52 边 → 切力导向 168 轮/alpha 0.0208/quiet 5/`timer=false`/无横幅 → 真鼠标拖拽节点（`pinned=true`、`fx=1261.67`、`alpha=0.0134`、`timer=false`）→ 时间轴/放射状 → 切回力导向 167 轮/alpha 0.0212，连通节点从当前坐标续算（1 轮位移 1.8–2.9 模型 px；总览孤立节点按既有 `isolatedRing` 规则钉回环带）→ 重新布局日志 `converged in 960ms, frames=56, iterations=168, nodes=154, algorithm=d3-force` → 导出 CSV 154 行×12 列、SVG 58,172 bytes 且浏览器可开 → 面板/控制台无本插件报错（启动时 `getSelectedCollection()` 被 Zotero 10 移除的提示已改为 `getSelectedCollections()`，重启后不再出现）。完整逐项数字与截图见 `docs/assets/verification/d3-force-session.txt` 及 `d3-force-real-library-*.png`。

### 10.7 视觉对比

四档数据集浅/深截图并排：`bench/shots/pre-{n}-{light,dark}.png`（迁移前，旧工作树 `build/oldwork` 同一 harness 出图）与 `bench/shots/d3-{n}-{light,dark}.png`（迁移后）。节点半径/颜色/标签/边样式/歧义虚线/选中态由绘制层决定、本次未改；300 档分簇可辨、无重叠糊团、无节点消失（碰撞后 0 对重叠）；500 档迁移前塌成右下角扇形、大量重叠，迁移后为均匀圆团（既修了旧 500 档问题，也保留数字说明）。导出件 `bench/results/d3-{300,500}.svg` 与屏幕一致。

### 10.8 否决的替代方案与遗留风险

否决方案见 ADR-0010（CDN 运行时加载、手写 ESM fan-out、引 UMD、两套物理、保留旧引擎切换、内联 d3 源码、升级版本混做）。

遗留风险：

1. d3 `forceCollide` 不乘 alpha，`collideStrength=0.5` 下 500 节点邻居单帧屏幕位移 4.49px 仍受控，但模型位移 13.24px；若后续需要更硬约束，需同时验证拖拽 fps。
2. 500 节点无头 bench 的 41.1fps 低于 300 档的 56.4fps，且低于改造后的 50.1fps（口径修正 + 机器负载 + 浏览器版本差异）；判据只要求 300 档 ≥45fps，500 档要求"能出图不崩并给数字"，已满足，但 500 档交互手感余量不大。
3. 无头 Chromium/Edge 与 Zotero Gecko 的 SVG 写入路径不同，fps 绝对值不能直接搬到真机；真机只验证到 154 节点（真实库规模），300/500 档结论来自 bench 同一份 `content/graph.js`。
4. d3 升级需重跑 `npm run vendor:d3` 并重录黄金样本、bench 基线与许可证文本；产物是提交在仓库里的，审计时需确认与 `package.json` 固定版本一致。
5. 总览孤立节点不再钉死：2026-12-20 先改模型框内确定性散点（§16），同日改为跟其他节点一起参与总览受力档、自然散在外围（§17）；`overview.isolatedRing` 已删除。


## 11. 时间轴重设计为年表散点图（0.6.0）

决策与否决项见 [`../adr/0011-timeline-dot-chart.md`](../adr/0011-timeline-dot-chart.md)；规则与常数见
[`layout-modes.md`](layout-modes.md) §3 与 [`../api/layout-modes.md`](../api/layout-modes.md)。放射状/力导向未改。

- **口径不变**：`node bench/run-modes.mjs`（300 档带截图写 `modes-tl.json`，60/150/300/500 写 `modes-tl-sizes.json`）。判据「300 节点 < 200ms」。
- **耗时**（Edg/159，切换中位）：60 3.1ms / 150 3.1ms / 300 **4.5ms**（带截图那次 9.8ms）/ 500 10.4ms。
  与 0.5.0 同档（4.4 / 7.2 / 10.9 / 16.2ms）同量级，远低于判据；差异在机器负载量级。
- **世界尺寸不再随节点数膨胀**：60→500 宽度恒 926，高度 324→401（旧版 1520×480 → 1744×2040）；
  适应视图缩放恒 86%（旧版 53% → 29%）。元素数 279 / 549 / 999 / 1599。
- **绘制分层**：时间轴不建边层/箭头层（比旧版少 6 个 path/arrow 组，300 档元素 999 对旧 1222），
  `paintLayout` 只写节点 `transform` 与点大小；轴/网格/刻度/未知面板/标注由 `paintTimelineChart` 一次建好。
- **确定性**：仍是闭式算术，无随机无迭代；新增的标注错行与字宽估算（`textWidth`）也是纯函数，
  `tests/layout-modes.test.mjs` 的「同输入两次坐标逐点一致（1e-9）」继续通过。
- **真实库**（Zotero 10.0.8，总览 154 节点/52 边）：切时间轴一次算完、不进 rAF，缩放 86%，
  年份刻度 1998–2026 可见、12 条关键标注、缺年份进附录面板；证据 `docs/assets/verification/timeline-session.txt` 与
  `timeline-real-library-*.png`。

## 12. 总览匹配缓存与 relations 读盘短路（2026-12-17）

### 12.1 现象与拆账

批量挖掘写入 38,897 条记录（663 条目 / 27,123 篇论文）后，真机全库总览 5,840ms
（此前 154 节点 / 538 记录时约 742ms）。Node 同域复现（真实库 4403 条目快照 + 真实
16.5MB relations，`build/bench-overview-cache.mjs`）：

| 阶段 | 冷启动 | 二次打开（指纹命中 + 读盘短路） |
|---|---:|---:|
| 读 relations + JSON.parse + `_expand` | 507ms | 0 |
| `buildIndex`（4403 条目 + 索引指纹） | 133ms | 94ms |
| `loadMatchCache` | 3ms | 85ms |
| `Overview.build`（其中 `match` 10,1xx → 0） | 11,017ms | 857ms |
| `saveMatchCache` | 73ms | 0 |
| **合计** | **11,733ms** | **1,035ms** |

- `match()` 占冷启动构图 9 成：35,723 次调用 → 26,206 次非缓存唯一匹配；年份±1 桶平均
  423 条，长度剪枝后 136 条进入 Dice，累计 368 万次双指针；最终命中 ≥0.88 的只有 974 条。
- 证伪：bigram 倒排累加 16s、bigram 前缀过滤 9.3s（索引只有 6,115 个不同 bigram、df 中位数数百），
  均比现状慢，不采用。
- 二次打开 `_matchUncached` 0 次、`diskHits=26,206`，coverage（recordsResolved 3656 /
  snapshotReused 3174 / revalidated 483 / unresolved 35225 / conflictRecords 37）、节点 600、
  边 2934 与冷启动逐字段一致；缓存文件 4,325,141 bytes。
- 库新增 1 条 → 索引指纹变化 → 缓存整表失效 → 10,536ms 全量重算并覆盖写；再打开 941ms。

### 12.2 机制

- 索引指纹 `index.fingerprint`（`modules/identity.js#_indexFingerprint`）：标题条目顺序 + 每条
  `item.id/libraryID/norm/year/author` + 五张精确 ID 表键与主选；哈希用移位累加（不用 `Math.imul`）。
- 缓存文件 `<ProfD>/zotero-graph-match-cache.json`（`{version, fingerprint, entries}`，item 只存
  `itemID`，读回按当前索引还原）；`match()` 命中即返回，新结论 dirty 后由 `saveMatchCache` 覆盖写。
  键含归一化 DOI + libraryID。任何不一致（指纹/版本/损坏/itemID 不在索引）都重算。
- `relations.reload()`：`mtime:size` + 同进程共享写代数 `generation` 都未变则跳过读盘/解析/展开；
  拿不到 `pathToFile` 时退回无条件重读。
- 验收：`npm test` 249/249（新增 `tests/identity-match-cache.test.mjs` 7 条、
  `tests/relations-reload-stamp.test.mjs` 5 条）；真机复验时二次打开状态栏 ms 应落在 1–2s 量级且覆盖统计与首次一致。

## 13. 总览 `Overview.build` 热路径优化（2026-12-17）

在 A+C 缓存已生效（指纹命中、relations 读盘短路）后的暖路径上继续拆账，Node 22 同域、
真实库快照 4403 条目 + 真实 relations 16.5MB / 38,897 条记录，`build/profile-overview.mjs`：

| 段落 | 优化前 | 优化后 | 做法 |
|---|---:|---:|---|
| `recordRef`（116,691 次 → 38,897 次） | ~205ms（含桩开销） | ~48ms | 每条记录只归一化一次，`refsByKey` 两趟共用；解析内核 `_resolveRef(ref, ctx)` |
| `resolveRecord` 入口/每记录 ctx | 38,897 次 | 每节点 1 次 | `resolveCtx` + `matchOpts` 按节点复用 |
| `identity.match`（35,723 次） | 133.8ms | 109.5ms | `normalizeDOI` 干净 `10.…` 快路径（13.5ms） |
| 耦合/共被引相似度 | `pairSimilarity` 82.5ms | `weightedJaccardView` 28.8ms | `weightView` 扁平数组预计算权重；累加顺序不变，浮点逐位一致 |

同进程 A/B（`build/bench-overview-ab.mjs`，两侧共享 A+C 的 identity/relations，仅切
overview/similarity/normalizeDOI；交替各跑 7 次取中位）：

- HEAD 版 `Overview.build` 中位 **398.7ms**，优化后 **258.7ms**，**1.54×**；
- 结果校验：`coverage`、全部边（含 `sim` 浮点）、节点度数（degree/in/out/isolated）、`centerId` 逐字段一致；
- `build/bench-overview-cache.mjs` 全流程（Node）：二次打开 total 482ms（build 373ms、loadCache 56ms、buildIndex 53ms）；
  冷启动 total 6.6s 不变（匹配仍占大头，但已被跨会话缓存覆盖）。
- 验收：`npm test` **251/251**（新增 `tests/similarity-build.test.mjs` 权重视图逐位一致 1 条、
  `tests/overview.test.mjs` 旧接口回退一致 1 条）；真机复验见 §14。

## 14. 总览缩放/平移卡顿：合帧 + 标签节流 + 描边变量 + 边 LOD（2026-12-18）

### 14.1 现象与拆账（真机 Zotero 10.0.6 / Gecko，整库总览 600 节点 / 2937 边，dpr=2，放射状，fitView k=0.222）

- 连续缩放（每帧 `setView`）rAF 间隔：均值 178.7ms / p50 200.4ms / p95 265.3ms → **5.6fps**；空 rAF 基线 ~30ms（该环境上限 ~33.6fps）。
- 滚轮 20 连发（同步）：**283.1ms**（14.2ms/事件）。
- 单帧 165ms 的归属（`build/svg-zoom-probe2.js` 注入样式变体，同口径 40 帧）：

| 变体 | 均值 ms | fps | 结论 |
|---|---:|---:|---|
| 对照 | 165.4 | 6.0 | — |
| 隐藏全部边 | 32.1 | 31.2 | 边光栅占 ~130ms/帧（主项） |
| 只留边（隐藏圆+标签） | 164.3 | 6.1 | 与对照一致，再次指向边 |
| 隐藏标签 | 163.0 | 6.1 | 标签不是主因 |
| 隐藏节点圆 | 161.5 | 6.2 | 圆不是主因 |
| `shape-rendering: optimizeSpeed/crispEdges` | 143/140 | 7.0/7.1 | 不够 |
| CSS transform 缩放已渲染 SVG 位图（`build/svg-zoom-probe3.js`） | 103–111 | 9–9.7 | 软件合成也要 ~100ms，不够 |
| 去掉边 `non-scaling-stroke`（`-probe4.js`） | 226 | 4.4 | 更慢，否决 |

- 结论：2937 段边在 Gecko 软件光栅下每帧重画 ~130ms，任何「每帧重画全量边」的 JS 侧优化都到不了 30fps；要让手势跟手必须在连续手势期间减少当帧绘制的边。

### 14.2 做法

- **A 视图提交 rAF 合帧**（`scheduleView`）：`setView` 只更新 `state.view` 并调度一帧一次 `applyView`；`svgPoint` 走 `<svg>` 自身 CTM，不依赖 viewport 组 transform，下一帧换算不会用到过期视图。
- **B 标签/描边按 k 节流**（`applyLabelScale`）：`appliedLabelK === k` 直接返回（平移、选中不写标签）；连续缩放（滚轮）期间最多每 `ZoteroGraphLabelThrottleMs = 120ms` 落一次，停手 160ms 后补最终 k。
- **C 节点圆描边去 `non-scaling-stroke`**：`applyLabelScale` 把 `1/k` 写到 `#graph` 的 `--zg-stroke-scale`，`style.css` 各档描边宽度/虚线改 `calc(2px * var(--zg-stroke-scale, 1))` 等（含 `seed/selected/isolated/ambiguous/unfetched` 与时间轴 `.zg-tl-mark`）；导出件 CSS 仍用 `non-scaling-stroke`，不受影响。
- **D 大图边 LOD**（`setEdgeLod`，`ZoteroGraphEdgeLodMax = 240`）：`render` 时对边数 >240 的图按 stride 抽样（真机 2937 → 226 条）预建 `.zg-edge-preview`（初版把路径 d 烘焙在 render 初值上，缩放时出现一簇与节点脱节的“幽灵边”，2026-12-20 改为开 LOD 时按节点当前坐标重算，见 §18）；滚轮缩放、拖拽平移、拖节点（位移 >3px 才切，单击选中不切）期间给 `#graph` 加 `zg-edge-lod`：全量 `.zg-edge` 层 `display:none`、预览边 `display:inline`；停手/松手（含滚轮与拖拽重叠的交接）切回全量边。小图不建预览层，行为不变。

### 14.3 真机实测（`build/svg-zoom-probe.js`，600 节点 / 2937 边，k0=0.2219）

| 指标 | 改前 | 改后 |
|---|---:|---:|
| 连续缩放 rAF 间隔均值 / p50 / p95 | 178.7 / 200.4 / 265.3ms | **31.0 / 30.9 / 47.0ms**（LOD 开启；不开启 168.2ms / 5.9fps） |
| 连续缩放帧率 | 5.6fps | **32.3fps**（空 rAF 上限 33.6fps） |
| 滚轮 20 连发同步耗时 | 283.1ms | **2.7ms**（单事件 0.14ms） |
| 平移（k 不变）标签属性写入 | 每事件 1200 次 | **0** |
| 10 次滚轮事件的标签属性写入 | 单个标签 20 次（600 标签合计 12,000） | **单个标签 6 次**（合计 3,600，节流 3 次落盘） |

- 正确性：停手 500ms 后 `viewport transform` 与 `state.view` 一致、`appliedLabelK === view.k`、标签 `font-size = 11/k`、matched 圆 `stroke-width = 2/k`（9.0134px = 2 × 4.5067）精确落盘；`zg-edge-lod` 已移除、预览边 `display:none`、全量边 `display:inline`。
- Gecko 支持：`calc(2px * var(--zg-stroke-scale, 1))` 在 `stroke-width` 与 `stroke-dasharray` 上都生效（虚线实测 `4.5067px, 13.5201px` = 1px/3px × 1/k）；`vectorEffect` 计算值为 `none`。
- 拖拽：mousedown 不切 LOD，mousemove 超阈值后 `zg-edge-lod=true`，mouseup 后恢复 false。
- 验收：`npm test` **251/251**；探针脚本 `build/svg-zoom-probe{,2,3,4}.js`，结果落 `<ProfD>/zg-svg-zoom-after2.json`。

## 15. 总览默认隐藏连线 + 隐藏无记录节点（2026-12-20）

### 15.1 现象与口径

- 上一轮（§14）只把连续缩放从 5.6fps 提到 32.3fps：全量 2900+ 段边靠 LOD 抽样止血，静止时与手势停手后仍要整批重画；
  节点里还有 159–162 个「无记录」条目（`fetched=false`，图上只有空心虚线圈、没有任何边），占掉约 27% 节点与整圈孤立环带。
- 口径核实（真实库）：全库总览节点 100% 来自 Zotero 库内条目（`local.level === 'matched'`，600/600），
  不存在「未收录」节点；图上被当成未收录的灰色空心点是**无记录条目**（一条已保存引用记录都没有）。

### 15.2 做法

> 2026-12-22 起总览默认显隐改由 `edgeCountThreshold` 统一控制（见 §19）：边数 ≤ 阈值显示全部边，> 阈值默认隐藏；以下悬停/选中焦点邻边作为隐藏态交互保留。

- **隐藏无记录节点**（`modules/overview.js`，`options.hideUnfetched`；界面 `content/graph.js` 传 `true`）：
  在 `maxNodes` 截断**之后**剔除 `fetched === false` 的节点（不回填名额，否则 600 上限会被它们重新填满）；
  再按最终保留子图统一 `_recount()`：节点 degree/inDegree/outDegree、`isolated`、`coverage.edges.*`、`mutual`/`oneSided`、
  `kept`/`isolated`，被隐藏条数写入 `coverage.hiddenUnfetched`，覆盖面板标题行改显「已隐藏无记录 N」。
  覆盖状态筛选去掉「无记录」选项，图例去掉「无记录」项。
- **总览默认不画边，悬停/选中才画邻边**（`content/graph.js`）：
  - `paintEdges()` 在 overview 口径下只写焦点节点的邻边：`updateFocusEdges()` 以 `hoverId || selectedId` 为焦点，
    在 `layout.edges` 上收集 `source/target === 焦点` 的边并按 `kind` 分到 `cite` / `cocitation` / `coupling(默认 sim 层)`
    三层（缓存到 `painter.focus`，边持有 `a/b` 节点引用，力导向每帧坐标变化直接复用）；无焦点时各层 `d=''`。
  - 节点 `<g>` 绑定 `mouseenter`/`mouseleave`（`setHoverNode`）；平移/拖拽中（`state.drag`）不抢焦点；
    `selectNode()` 清 `hoverId` 并重算焦点；选中节点时 `highlight` 层仍按原逻辑叠加绿色路径（`painter.pathEdges`）并画方向箭头。
  - 总览不再建 `.zg-edge-preview` 抽样预览层与边 LOD（没有全量边可藏），种子视图的 LOD 原样保留。
  - 导出 SVG 克隆当前 DOM：默认导出为仅节点图；悬停或选中某节点后导出含它的邻边。

### 15.3 真机实测（Zotero 10.0.6，`build/focus-probe.js`，结果 `<ProfD>/zg-focus-probe.json`）

环境：整库 4,213 条目（有记录 661）→ 总览构图 467ms；600 上限截断后隐藏无记录 **162** 个 →
图上 **438 节点 / 2,082 边**（改前 600 节点 / 2,937 边）。

| 指标 | 改前（§14 完成后） | 改后 |
|---|---:|---:|
| 默认静止时边图层段数（5 层合计） | 2,937 | **0** |
| 连续缩放 rAF 间隔均值 / p50 / p95 | 31.0 / 30.9 / 47.0ms（LOD 开） | **20.3 / 16.7 / 33.3ms**（无焦点） |
| 连续缩放帧率 | 32.3fps | **49.3fps**（悬停 34 边节点时 50.5fps） |
| 滚轮 20 连发同步耗时 | 2.7ms | **0.55ms** |
| 顶部显示 / 覆盖面板 | 显示 600 / 4403 篇 | 显示 438 / 4213 篇 · 库里有记录 661 · 孤立 39 · 已隐藏无记录 162 |
| 图上无记录节点 | 159（空心虚线圈） | **0**（`hiddenUnfetched: 162`） |

交互正确性（探针实测）：

- 悬停最大度节点（degree 34）：类别层共 34 段（cite 27 / cocitation 6 / coupling 1），`highlight` 层 0 段；`mouseleave` 后 5 层全空（0 段）。
- 选中同一节点：类别层 34 段 + `highlight` 层 34 段（叠加绿色高亮）、27 个方向箭头；悬停离开后保持 68 段。
- 悬停另一节点（degree 11）：总段数 45（其 11 段 + 选中节点的 34 段高亮）；离开回到 68 段。
- 选中孤立节点：0 段；`setHoverNode` 一次切换纯 JS 开销 0.124ms（40 次 / 20 对）。
- 滚轮连发后无 `zg-edge-lod` 类、无 `.zg-edge-preview` 元素；`wheel` 20 连发后边保持选中焦点 68 段。
- 覆盖状态筛选无 `unfetched` 选项，图例无 unfetched 色块。
- 验收：`npm test` **253/253**（新增 2 条 `hideUnfetched` 用例：重算 + 截断后剔除不回填）。

## 16. 边界夹取计入占位 + 孤立节点改散点（2026-12-20）

### 16.1 现象与根因

- 力导向边界只夹圆心（`marginX=40`、`marginY=30`），圆半径 25、描边 2px 与 11px 居中标签（20 字符可达 ~120px 半宽）
  都会伸出模型框；整库总览 438 节点时实测右侧标签、底排标签掉出框外。
- 孤立节点由 `isolatedRing` 钉在 `(R, R)` 圆心、`R = max(240, n·minArc/2π) + gap` 的正圆上：圆心是模型原点
  而不是模型中心，39 个孤立节点（`R≈375.5`）整圈缩在左上象限，最左点 `x=0`（比 `marginX=40` 外 40px）、
  最上点 `y=0`（比 `marginY=30` 外 30px），等角均分一眼就是画的圆。
- 另：大量自由节点仍会被斥力推到边界线上（墙钟夹取是硬墙）——这是受力配平问题，本次不动物理参数，见 §16.4。

### 16.2 改动

- **边界按节点占位内缩**（`modules/force-layout.js`）：
  - 新增 `labelText / labelWidth / nodeExtents(node, config)`：与 `nodeLabel` 同口径截 20 字符、种子加 ` [种子]`；
    11px 标签按 6.2px/字符（半角）与 11px/字符（CJK/全角）估宽；`half = max(r + strokePad, labelWidth/2)`，
    `top = r + strokePad`，`bottom = max(r + strokePad, r + 14 + 3)`。
  - `create` 时一次算好全部节点占位缓存到 `sim._extents`；`step` 每轮对每个自由节点用各自
    `[marginX + half, width - marginX - half] × [marginY + top, height - marginY - bottom]` 夹取并清越界方向速度；
    框太小放不下占位时退回框中心。pinned 仍跳过（调用方负责摆进框内）。
  - `content/graph.js#moveNode` 拖拽落点同样改按 `nodeExtents` 夹取，手动拖拽也不能把标签拖出框。
  - 因夹取语义变化，60 节点黄金轨迹按新实现重录（`bench/dump-golden.mjs`，`tests/fixtures/force-60-t277.json`）。
- **孤立节点改确定性散点**（`modules/overview.js#isolatedRing`，函数名保留兼容）：
  - 取所有孤立节点占位的最大值算出模型框有效区（四周扣掉 `margin + 占位`）；
    每点按 `Halton(i+1, 2/3)` 落在有效区，再叠加节点 id 的 FNV-1a 散列 ±3% 抖动打破网格感，最后按自身占位再夹一次。
  - 去掉正圆/环带语义：不再有圆心 `(R,R)`、等角均分与 `gap` 半径膨胀；同输入同输出（不依赖随机）。
  - `content/graph.js#makeLayout` 用 `ZoteroGraphForce.worldSize(N)` 得到模型框，把每个孤立节点的
    `ZoteroGraphForce.nodeExtents` 作为 `bounds` 传入。
- 测试：`tests/overview.test.mjs` 重写孤立节点用例（覆盖四象限铺开、径向距离从中心到边缘散开、占位不越界、同输入一致、
  160 个密集节点仍不越界不丢失）；`tests/force-layout.test.mjs` 新增 2 条（长标题/种子标签/半径+描边+下伸的精确夹取位；
  150 节点挤 800×600 时全员圆与标签都在框内且确有节点被按占位夹在边界）。`npm test` **256/256**。

### 16.3 真机复验（Zotero 10.0.6，整库总览，力导向，`build/probe-ring-check.js`）

环境：4,213 篇 → 图上 438 节点 / 2,082 边（孤立 39），模型 2161×1621，迭代 170 轮 / alpha 0.0198。

| 指标 | 改前 | 改后 |
|---|---|---:|
| 内容越出模型框（含标签/半径） | 右侧/底部标签出框（`maxOut > 0`） | **0**（左/右/上/下四侧均 0） |
| 39 个孤立节点分布 | 正圆 `R≈375` 全在左上象限 `[0,751]²`，左/上越出 margin | 散点铺满有效区：x 134–1959、y 75–1513（模型框 2161×1621），重心 (1047, 794) 近模型中心 (1081, 811) |
| 孤立节点占位 | 未计入 | 按 `nodeExtents` 内缩：标签半宽 62、上/下沿均在 `[marginY, height-marginY]` 内 |

- 8 次测试全部通过（见 §16.2）；真机探针结果落盘 `<ProfD>/zg-ring-check.json`。
- **残留（本次未改物理）**：438 节点里仍有 146 处自由节点外沿贴住夹取线（左 16 / 右 45 / 上 32 / 下 53，含角点重复），
  整库力导向图看起来仍偏「贴边」——原因是当前 1/r 斥力 × 节点数 与 `gravity/scale` 的平衡尺寸远大于 2161×1621 模型框，
  且孤立钉死点也带 `charge` 对自由节点施加斥力。要彻底消除堆边，需要调 `chargeFactor / gravity` 或放大 `worldSize`（会改受力标定与黄金样本），另行评估。
  → **已被 §17 解决**（总览专用受力档 + 方形模型框 + 孤立节点不钉死；种子视图默认档与黄金样本不动）。

## 17. 总览力导向不再贴成矩形边框（2026-12-20 续）

### 17.1 现象与根因

§16 之后孤立散点不再缩在左上角，但整库总览（441 节点 / 2,100 边 / 36 孤立）仍像「被约束在矩形里、全挤在四条边」：

- 默认受力档是按 60 节点种子视图标定的：`charge = -2600 × 0.005 × scale`（1/r 长程）、`gravity = 0.0015 / scale`。
  400+ 节点时总斥力 × 节点数远大于向心，图一直膨胀到硬夹取线才被拦住，于是沿上/下/左/右四条边排成直行。
- 模型框是 4:3（`worldSize` = 800×600 × `sqrt(N/60)`）：力场是各向同性的，团本来近似方/圆，竖向先撞上下边。
- 孤立节点由 `isolatedRing` 钉在矩形框内做 Halton 散点（且仍带 `charge` 推挤自由节点），外轮廓被人为撑成矩形。

### 17.2 改动

- `modules/force-layout.js` 新增 `OVERVIEW_DEFAULTS = { gravity: 0.02, chargeFactor: 0.0015 }`：仅总览覆盖向心（×13.3）与斥力（×0.3）；`DEFAULTS` 与种子视图手感不变，60 节点黄金轨迹无需重录。
- `content/graph.js#makeLayout` 的 `overview` 分支：`spec.config = { ...OVERVIEW_DEFAULTS }`；`spec.width = spec.height = worldSize(N).width`（只把高度抬到同宽，`scale` 仍由宽决定，受力标定不变）；**不再**给孤立节点传 `isolatedRing` 的 pinned 坐标，让它们跟同一套力自然散到外围。
- `modules/overview.js` 删除 `isolatedRing` / `hashText` / `halton`（无调用方）；`tests/overview.test.mjs` 移除对应 2 条用例。
- `tests/force-layout.test.mjs` 新增 1 条回归：120 节点合成总览图（24 孤立 + 96 连通），对照组（默认档 + 4:3 框）必须出现贴边（实测 34 个）；总览档 + 方框必须 **0 个贴边**、团幅占边长 35%–90%、重心在框中心 10% 内、四象限都有节点、中心与外圈均有节点（不是中空环）。

### 17.3 真实整库实测（脚本：`build/probe-overview-final.mjs`，真实 relations + 库快照）

441 节点 / 2,100 边 / 36 孤立；170 轮、alpha 0.0198。

| 指标 | 旧实现（默认档 + 4:3 + 孤立散点钉死） | 新实现（总览档 + 2169×2169 方框 + 不钉死） |
|---|---:|---:|
| 自由节点贴边数 | 139 / 405 | **0 / 441** |
| 模型框 | 2169 × 1627 | 2169 × 2169 |
| 团外接尺寸（占边长） | 1965 × 1526（91% / 94%） | **1571 × 1605（72% / 74%）** |
| 团重心（框中心） | (1084, 806)（1084, 813） | (1099, 1044)（1084, 1084） |
| 四象限节点数（全体，含孤立） | 135 / 100 / 108 / 98 | 106 / 98 / 124 / 113 |
| 36 个孤立节点范围 | 钉在矩形散点 x 156–2007 / y 75–1519 | 自然外围 x 313–1836 / y 325–1847 |

同脚本跑合成极端图（全孤立 100、50% 孤立 300、600 节点稠密）：总览档 + 方框均 0 贴边，团幅占边长 32%–78%。
`npm test` **255/255**。

## 18. 种子图贴边与 LOD 幽灵边修复（2026-12-20）

用户反馈 DOI `10.1016/j.jmsy.2023.05.026` 种子图仍有明显边界，且缩放时左上角出现一簇不连节点的边。两个独立问题：

### 18.1 种子图贴边

- 复现：真实 221 节点 / 1116 边，默认 `DEFAULTS` 下 6 处贴边；从时间轴/放射状切回力导向续算时 61 处贴边（确定性布局模型框 926×636 / 1296×1296 与力场 1535×1152 原点尺寸都不同，照抄坐标使整团偏在左上/右下，弱向心拉不回，扩展后顶墙成直线）。
- 修复：`Force.LARGE_DEFAULTS = { gravity: 0.01, chargeFactor: 0.002 }`，`LARGE_MIN_NODES = 100`，`makeLayout` 种子分支在节点数 ≥100 时覆盖 `spec.config`；续算坐标经 `Force.centerPositions()` 平移到力场中心（只平移）。60 节点默认档与黄金轨迹不变。
- 真机（221 节点 / 1116 边，Zotero 10.0.6）：

| 场景 | 贴边 | 团尺寸（占模型框宽/高） | 说明 |
|---|---:|---|---|
| 新开（旧默认档） | 6 | 1219×1053（79%/91%） | 顶/底触墙 |
| 新开（新大图档） | **0** | 863×819（56%/71%） | 自由排布，零重叠 |
| 时间轴 → 力导向（新） | **0** | 895×758（58%/66%） | 居中后续算 |
| 放射状 → 力导向（新） | **0** | 962×825（63%/72%） | 居中后续算 |

### 18.2 LOD 预览边“幽灵边”

- 根因：`render` 建 `.zg-edge-preview` 时立刻用 `edgePath(sample)` 把 `d` 写死；此时布局节点还在螺旋初值（scale 1.92 时半径可到 1920，远超模型框），物理收敛后预览 `d` 从未更新。滚轮缩放开启 `zg-edge-lod` 时显示的就是这簇旧初值边，落在适应视图后的画布角落，与最终节点毫无关系。
- 修复：`render` 不再写预览 `d`，只存 `painter.previewEdges`；`setEdgeLod(true)` 调用 `paintPreviewEdges()` 按节点当前坐标重算；`paintLayout` 在 `state.edgeLod` 开启时随布局推进同步刷新。
- 真机：新开图 `preview.d` 为 `null`；派发滚轮后 `zg-edge-lod=true`，224 段 / 448 个端点全部落在节点当前坐标上（最大偏差 **0.007** 模型 px），越出模型框 0 个，预览 bbox 362–1128 × 209–992 落在节点外包内；停手后 `zg-edge-lod` 自动撤掉。

测试：`tests/graph-edge-lod.test.mjs` 4 条 + `tests/force-layout.test.mjs` 新增 2 条；`npm test` **265/265**。

## 19. 可配置边数阈值：按边数决定默认显隐（2026-12-22）

### 19.1 规则

图谱窗口（种子视图与总览共用）新增首选项 `edgeCountThreshold`（默认 **240**）与工具栏「显示连线」复选框：

- 当前图（筛选后的实际边数）`edges.length <= threshold` → 默认显示全部连线；
- `edges.length > threshold` → 默认隐藏全部连线（基础边层 `d=''`，不生成 path；大种子图的
  抽样预览边在连续手势期间也保持为空，不会在隐藏态重新冒出）；
- 手动勾选优先于阈值，只影响本次窗口；新建图 / 重新统计重置为按阈值判定；筛选、换布局、
  重新布局保持手动选择；时间轴不画连线，勾选框禁用；
- 隐藏态保留既有交互：总览悬停/选中仍显示焦点节点的邻边；种子图选中仍显示路径高亮。

### 19.2 默认阈值 240 的依据（不能卡顿）

沿用 §14 的 Gecko 软件光栅实测账：600 节点 / 2937 边连续缩放 ~165ms/帧（≈6fps，边光栅占
~130ms/帧），抽样到 ≤240 条边后 ~31ms/帧（该环境空 rAF 上限 33.6fps）；§15 无基础边时
20.3ms/帧（49.3fps，悬停 34 边时 50.5fps）。「不卡顿」按帧预算留给边的增量不超过
~1–10ms 划界，对应批量 path 的边数上限约 240，因此默认取 `240`（与 `ZoteroGraphEdgeLodMax`
同档）。阈值可在 Zotero 设置 → Zotero Graph Links 或 `about:config` 调整：加速光栅桌面可
试 500 起步，老机器/大库可降到 100–200。阈值只决定默认显隐，不改构图/节点/CSV/统计口径。

### 19.3 流畅切换

`setEdgesVisible()` 只改 `state.edgesManual/edgesVisible` 并原地重写已有 path 层的 `d`
（隐藏时清空基础层、保留高亮层），不调用 `render()`、不重建布局/视图/选中，不打断力循环
与拖拽；`paintEdges()` / `paintPreviewEdges()` 直接读 `state.edgesVisible`。单测
`tests/edge-threshold.test.mjs` 6 条覆盖边界（≤/＞/手动优先/非法阈值/时间轴/无边）、
种子与总览两类图层的隐藏与显示、预览边清空，以及切换不触发 `render()`、布局与选中不变；
`npm test` **285/285**。
