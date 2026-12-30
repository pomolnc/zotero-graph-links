# `ZoteroGraphLayout` — 图谱几何与样式（纯函数）

`modules/graph-layout.js`。**零 Zotero 依赖、零 DOM**，可直接 `node --test`。
条目面板的列表布局、缩略图布局、边与节点样式都由这里算，`item-pane.js` 只负责建 SVG 元素。

## 为什么单独拆出来

这些算术原本内联在 `item-pane.buildNetworkSvg` / `buildMiniGraphSvg` 里，验证方式是「改完渲染一张 PNG 用眼看」。上一轮修中文截断改了三次才对。拆出来之后：

- 宽度预算、配额、布局稳定性都有可判定断言（`tests/graph-layout.test.mjs`）；
- 输出仍由 `tests/fixtures/item-pane-svg.json` 逐属性冻结，搬移不改行为。

## 接口

| 函数 | 返回 | 说明 |
|---|---|---|
| `isWideChar(ch)` | `boolean` | 全角判定：CJK、全角标点、箭头、省略号 |
| `fitText(text, maxPx, opts?)` | `string` | 按显示宽度截断，`opts = {wide=11, narrow=5.6}`；装得下原样返回，装不下留 `…` 的位置 |
| `quotaFor(refTotal, citTotal, maxRows, minSide)` | `{refCount, citCount}` | 单列行数配额：超预算才截；施引侧非空时预留 `minSide`，装不满的空位还给引用侧 |
| `listGeometry(panelWidth, rowCount)` | `{width, height, rowHeight, seedR, seedY, trunkX, dotX, dotR, labelX, seedX, labelPx, seedPx, rowY(i)}` | 单列清单的全部坐标；`width` 等于面板实测宽度，下限 240、缺省 300 |
| `miniBox(width, height)` | `{left, right, top, bottom}` | 缩略图内框，顶部 22px 给「全图」按钮让位 |
| `miniEdgeStyle(edge, targetNode)` | `{stroke, width, opacity}` | 种子边按邻居方向分色（引用蓝 / 施引紫），相似边按 `sim` 编码线宽与透明度 |
| `miniNodeStyle(node, {isSeed, degree, level})` | `{r, fill, fillOpacity, stroke, strokeWidth}` | 半径随度数增长并封顶 5.2，种子固定 8 加底色描边；`level` 决定绿/金/灰 |
| `miniGraphStats(graph)` | `{nodes, simEdges, liEdges}` | 历史图注的三个数（面板已不展示图注；接口保留供兼容与测试），`null` 安全 |
| `layoutMiniGraph(nodes, edges, box)` | `[{x, y}]`（按输入顺序） | 确定性 FR 松弛：120 次迭代 + 温度退火 + 6 轮最小间距 15px；**不改写入参** |

## 两个不能改回去的常量

1. **`listGeometry.width` 必须等于面板实测宽度**。曾把宽度钳到 320（面板实际 300），整图缩 6.25%，10.5px 字渲染成 9.84px、1px 线变 0.94px，暗色下糊成一片。也不要给 `svg` 写 `height` 属性，否则缩放比被钉死。
2. **截断按显示宽度，不按字数**。5.6px/字只对拉丁文字成立，中文全角约 11px，箭头与省略号在中文里也是整字宽。按字数截会让中文标题顶出画布右缘，被 SVG 根节点直接裁掉。

## 改这里必须先改基线

`tests/fixtures/item-pane-svg.json` 是面板 SVG 的逐属性快照。动任何常量或算术顺序：

```bash
node tests/fixtures/make-item-pane-svg.mjs   # 重生成
npm test                                     # 确认只有预期的用例变化
```

然后 review 这份 JSON 的 diff —— 它涨了什么、掉了什么，就是用户会看到的视觉变化。
只改代码不重生成，冻结测试会红；重生成却不看 diff，等于把回归网剪断。

## 边界

- 不读 `Zotero`、`Services`、`document`；不许出现网络或文件访问。
- 不认识的输入不抛错：`null` 图返回全零统计，空节点数组返回空坐标数组，悬空边被忽略，重合点走固定偏移（不出 `NaN`）。
- 视觉常量（颜色令牌、字号）只在这里出现一次，`item-pane.js` 不再重复写 `#9a5fd0` 这类字面量。
