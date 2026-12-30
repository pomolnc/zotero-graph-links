# `modules/graph-timeline-paint.js` — `ZoteroGraphTimelinePaint`

时间轴（年表散点图）的 SVG 构建。2026-12-29 从 `content/graph.js` 的 `paintTimelineChart` 抽出。几何全部来自 `layout.timeline`，本模块只建 DOM：

- 背景层（轴、刻度、年份文字、纵轴说明、未知年份面板）插到所有点之前；
- 标注层（引线在下、标签纸底与文字在上）追加到末尾，返回 `id → 标注组` 映射给选中态同步。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `SVGNS` | `'http://www.w3.org/2000/svg'` | SVG 命名空间 |
| `AXIS_NOTE_FALLBACK` | `'纵轴：同一年从下往上堆，每点 1 篇，堆得越高该年文献越多'` | 缺 FTL 文案时纵轴说明兜底 |
| `UNKNOWN_FALLBACK` | `'年份未知'` | 未知年份面板标题兜底词 |

## 接口

| 方法 | 说明 |
|---|---|
| `el(doc, name, attrs)` | `createElementNS(SVGNS, name)` 并逐属性 `setAttribute` |
| `paint(doc, viewport, tl, opts)` | `tl` 或 `viewport` 为空返回 `null`；否则返回 `{ chart, callouts }`。`opts = { text(key), textf(key, args) }`，取不到文案用常量兜底 |

`paint` 建的 DOM：

- `g.zg-tl-chart`（`insertBefore(viewport.firstChild)`，插在点层之下）：每个刻度 `tick` 建 `line.zg-tl-grid`（仅 `labeled`，从 `tl.plot.top` 到 `tl.axisY`）、`line.zg-tl-tick`（`labeled` 加 `major`，长 5 / 短 3）、年份文字 `text.zg-tl-tick-label`（`y = axisY + 17`，`text-anchor: middle`）；之后轴线 `line.zg-tl-axis`（`plot.left → plot.right`，盖住网格底端）；有 `tl.caption` 时纵轴说明 `text.zg-tl-axis-note`（文案 `zg-timeline-axis-note`）；有 `tl.unknown` 时面板 `rect.zg-tl-unknown-panel`（`rx 8`）与标题 `text.zg-tl-unknown-title`（`textf('zg-timeline-unknown-count', {count})`，回退 `zg-timeline-unknown` 兜底词 + ` · count`）。
- `g.zg-tl-callouts`（`appendChild` 到 `viewport` 末尾，在点之上）：`g.zg-tl-leaders` 先画所有 `line.zg-tl-leader`，`g.zg-tl-labels` 再放每组 `g.zg-tl-callout`（`rect.zg-tl-label-bg` 纸底 + `text.zg-tl-label`，`text-anchor: middle`，坐标取 callout）。分层是为了跨行引线伸到标签纸底就被遮住、不切字。`callouts` 映射为 `Map(id → g.zg-tl-callout)`。

## 与 `graph.js` 的边界

`ZoteroGraphUI.paintTimelineChart(layout)` 建好 `viewport` 后调 `ZoteroGraphTimelinePaint.paint(document, viewport, layout.timeline, { text, textf })`，把返回的 `callouts` 写入 `state.timelineCallouts`（选中态同步用）；`layout.timeline` 为空时静默返回。

## 测试

`tests/graph-timeline-paint.test.mjs`（4 条）：返回 `{ chart, callouts }` 与图层插入位置/子节点顺序/属性、缺文案中文兜底、空 `tl`/`viewport` 返回 `null`，以及 UI `paintTimelineChart` 委托并回写 `state.timelineCallouts`。
