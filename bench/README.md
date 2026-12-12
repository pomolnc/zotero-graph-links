# 性能基线装置

量图谱窗口在 60/150/300/500 节点下的三件事：收敛墙钟、拖拽/平移帧率、峰值 JS 堆。
不联网、不装依赖、不碰 Zotero 数据，用的是窗口自己的渲染代码（`content/graph.js`）。

## 为什么这么搭

- **用真实的渲染代码**：`bench/page.html` 直接 `<script>` 引 `content/graph.js` 与
  `modules/similarity.js`，只补了 `Zotero` / `Services` 两个桩。任何"偷偷依赖 Zotero"
  的代码会在页面里直接报错，而不是悄悄给出假数字。
- **数据集固定**：`bench/datasets.js` 用固定种子的 mulberry32，同一个 n 每次生成的
  节点、边、遍历顺序完全相同 —— 这是"改造前后可比"的前提。
- **总时长免算**：一份 Chromium 里跑完四档，同一台机器、同一次负载。

## 命令

```sh
node bench/run-browser.mjs --label=baseline        # 全量：收敛/帧率/内存 + 截图 + 导出 SVG
node bench/run-browser.mjs --label=after --no-shots
node bench/run-browser.mjs --label=diag --diag     # 只拆账：力循环 vs 绘制
node bench/run-build.mjs                           # buildGraph 构图耗时随候选数
node bench/report.mjs                              # 生成 COMPARISON.md
```

Edge 路径默认取 `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`，
可用 `EDGE_PATH` 覆盖。跑完写 `bench/results/<label>.json`、`bench/shots/`、
`bench/results/<label>-<n>.svg`（导出用的同一段克隆+序列化代码）。

## 口径（读数字前先看这一段）

| 指标 | 定义 | 陷阱 |
|---|---|---|
| 收敛 | `render()` 起到 `layout.alpha<=0.02` 且 rAF 不再调度 | 恒定 277 帧是 alpha 衰减决定的，不是算法收敛快慢 |
| pan 帧率 | 空白处拖拽 5s 的 rAF 帧数/秒 | 只改一个 `transform`，不代表拖节点 |
| 静止拖拽 | 图已收敛后拖节点 5s | **会骗人**：帧间位移极小，浏览器瓦片复用，56fps 掩盖了真问题 |
| 布局中拖拽 | 刚 `render()` 就拖节点 5s | 这才对应用户说的"发涩"，验收看这个 |
| 峰值堆 | `performance.memory.usedJSHeapSize` 峰值 | 需 `--enable-precise-memory-info`；是 JS 堆，不含 SVG 光栅位图 |

引擎是 Chromium/Edge，不是 Zotero 的 Gecko。绝对帧率不能直接搬到 Zotero 上，
**改造前后的差值**才是结论；真机数字用验收第 6 条另取。
