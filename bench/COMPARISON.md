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
