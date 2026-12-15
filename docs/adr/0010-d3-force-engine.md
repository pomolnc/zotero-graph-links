# ADR-0010：力导向引擎迁移到 d3-force v3（随包分发经典脚本）

- 状态：已采纳（2026-12-15）
- 相关：`modules/force-layout.js`、`modules/d3-force.bundle.js`、`modules/d3-force.LICENSE.txt`、`scripts/vendor-d3.mjs`、`bootstrap.js`、`content/graph.js`、`prefs.js`、`bench/COMPARISON.md`、`specs/graph-performance.md`

## 背景

0.2.0 起力导向（斥力 / 连线 / 向心 / alpha 演化）是自写实现：斥力做 exact 与四叉树近似，连线与向心各几行。
0.5.0 要求把受力、连线牵引、向心、碰撞、alpha 演化整体交给 **d3-force v3**，并补齐节点碰撞、拖拽档低稳态 alpha、
每帧时间预算与调度收口；对外接口、布局对象形状、放射状/时间轴逐点结果都不能变。

约束比"引一个库"要苛刻：

- 运行时是 Zotero bootstrapped 插件，`bootstrap.js` 用 `loadSubScript` 逐个加载经典脚本，**没有模块系统、没有打包器**；
- 离线可用，新增运行时依赖必须随安装包分发，**不能运行时联网**；
- d3-force v3 只发布纯 ESM（依赖 `d3-quadtree` / `d3-dispatch` / `d3-timer`），`loadSubScript` 不能直接吃；
- 许可证是 ISC，要求随包保留版权与许可声明；
- 仓库里产物要可提交，使 `npm test` / `npm run build` 不需要 `node_modules` 或网络。

## 决策

**引入 d3-force@3.0.1 作为唯一力引擎；用 esbuild 把它和三个运行期依赖打成经典 IIFE `modules/d3-force.bundle.js`（全局 `ZoteroGraphD3Force`），产物与许可证文本一并提交进仓库。**

```text
scripts/vendor-d3.mjs（npm run vendor:d3，开发机才跑，需要 node_modules）
        ↓  esbuild format=iife globalName=ZoteroGraphD3Force minify
modules/d3-force.bundle.js  （约 18.7KB，bundle 顶部 banner 内嵌四包 ISC 许可）
modules/d3-force.LICENSE.txt（四包完整 LICENSE 文本）
        ↓  scripts/build.py 的 modules 目录整体进 xpi
bootstrap.js 先 loadSubScript('modules/d3-force.bundle.js')，再 loadSubScript('modules/force-layout.js')
        ↓  core-registry 把同一个 ZoteroGraphForce 引用发布到 Zotero.__zoteroGraph
modules/force-layout.js 适配层：requireEngine() → d3；对外 API / 布局对象形状保持原样
```

- `package.json` 增加 `devDependencies`（`d3-force@3.0.1`、`esbuild@0.25.5`）与 `vendor:d3` 脚本；`node_modules` 只在升级依赖或重建产物时需要，测试/打包都不依赖。
- `modules/force-layout.js` 只保留**适配层**职责：初始坐标与钉死、模型边界夹取、按规模标定参数、`syncParams`/`syncPins`、手动 `tick` 调度（构造完立即 `simulation.stop()`，不启动 d3 自带 timer）、拖拽档 alpha 控制、边界与静默判据。
- 旧实现的 exact / 四叉树 / 自写积分与 `exact`、`barnes-hut` 算法名整体删除，不再保留可切换的旧路径；`algorithms` 仅接受 `auto` / `d3` / `d3-force`，统一落到 `d3-force`，未知算法明确抛错。
- 单测、bench、图谱窗口对引擎的调用仍走 `ZoteroGraphForce` 原接口（`create/tick/shouldStop/wakeDrag/...`），但 `create(spec)` 的 `algorithm` 与布局对象字段 `algorithm` 改为 `'d3-force'`，黄金样本按新引擎重录（见 `bench/COMPARISON.md`）。
- 测试/脚本加载时，Node `vm` 上下文里给 `d3-force` 构造所需的 `setTimeout/clearTimeout/setInterval/clearInterval/performance` 补桩，并先加载 bundle 再加载适配层（与 `bootstrap.js` 顺序一致）。

## 否决的方案

| 方案 | 否决理由 |
|---|---|
| 运行时从 CDN/网络加载 d3-force | 违反离线可用硬约束；企业内网/断网直接白屏 |
| 手写一个小的 ESM→全局 fan-out（复制/改写 d3 源文件） | 需要长期手维护上游补丁，且三份许可证散落；esbuild 产物可一键重建、许可证可整体随附 |
| 直接引 `d3-force` 的 UMD 包 | d3-force v3 不发布 UMD；v4/v5 旧版行为与 v3 有差异且会引入 `d3-selection` 等无关依赖 |
| 自己实现碰撞与 d3 并列（"两套物理同时生效"） | 违反硬约束；碰撞必须与连线/斥力在同一个速度积分器里 |
| 保留旧引擎并在配置里切换 | 留下两套物理、黄金样本和排障口径都要双份；外面对接仍是一个接口，无实际收益 |
| 把 d3 源码直接塞进 `force-layout.js` | 单一文件无谓膨胀、许可证混杂、`node --test` 无法替换/定位上游 |
| 升级 d3-force 到最新版 | 本次只迁移 v3（API 稳定、与旧行为映射清晰）；升级作为独立变更并重录基线 |

## 后果

- **分发与加载**：xpi 从 128,042 bytes（0.4.0）变为 138,898 bytes（+10.9KB 左右：bundle 18.7KB + LICENSE 3.2KB − 旧 force-layout 精简）；`bootstrap.js` 模块加载从 13 个变 14 个，vm 冷加载实测 0.58ms → 0.96ms（单次，含 vm 建上下文）。
- **失败可见**：缺 bundle 时 `available()` 为 false、`create()` 抛「力导向引擎未加载：缺少 modules/d3-force.bundle.js（请重装插件或检查打包清单）」，`content/graph.js#render` 用可见横幅展示并清空画布，不静默降级。
- **物理语义变化**：d3 `forceManyBody` 是 1/r 长程力，不能照搬旧 `1/r²` 的 `repulsion·scale²`；令特征间距上的量级相等得到 `|charge| = repulsion·scale·chargeFactor`（见 `docs/api/force-layout.md`）。alpha 衰减从旧 0.986（277 轮）改为 0.9772（约 170 轮到 `alphaMin=0.02`）；新增 `forceCollide`（半径 + 6px 间隙）；拖拽使用低档 `dragAlphaFloor=0.06` 与 `dragIdleDecay=0.8`。
- **确定性**：`simulation.randomSource` 固定为 LCG（seed=1），初始坐标只由输入与索引决定；固定 tick 次数两次逐位一致，黄金样本重录。
- **绘图与导出不受影响**：布局对象字段保持不变，SVG 导出仍是序列化屏幕 DOM，因此在浅/深主题、筛选、选中下自动正确；放射状/时间轴模块未动，逐点用例保持通过。
- **文档与维护**：后续升级 d3-force 需在开发机 `npm install && npm run vendor:d3`，同步重录 `tests/fixtures/force-60-t277.json` 与 bench 基线，并保留 LICENSE 文本。
- **遗留风险**：d3 `forceCollide` 不乘 alpha，拖拽强度 0.5 时邻居单帧位移受控但仍比旧“无碰撞”版略大（300 档实测 8.25 模型 px / 3.6 屏幕 px）；500 节点无头 bench 的帧率受测量口径修正与机器负载影响，从 50.1fps 降为 41.1fps（`bench/COMPARISON.md` 有说明），真机 154 节点拖拽与收敛正常。
