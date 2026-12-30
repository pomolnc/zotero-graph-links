# `modules/mini-graph.js` — `ZoteroGraphMiniGraph`

条目面板「关系图谱」栏里的**交互式缩略图谱视图**。2026-12-29 从 `modules/item-pane.js` 的 `buildMiniGraphView`（约 560 行）原样抽出：面板层只管「什么时候画、选中后详情区放什么」，本模块只管「把图建成 SVG + 拖拽/平移/缩放/点选 + 帧调度」。

零 Zotero 单例依赖：只读全局 `ZoteroGraphLayout`（纯几何/样式）与可选的 `ZoteroGraphForce`（预收敛与拖拽回弹）。`bootstrap.js` 在 `graph-layout.js` 之后、`item-pane.js` 之前加载它（未登记进 `ZoteroGraphCore.NAMES`：只有插件作用域的条目面板用得到，图谱窗口不加载）。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `MIN_WIDTH` / `MIN_HEIGHT` | 220 / 160 | 画布下限，传入更小的宽度/高度会被夹到这里 |
| `DEFAULT_HEIGHT` | 250 | 调用方不传高度时的默认画布高（与 `item-pane.MINI_HEIGHT` 一致） |
| `MIN_K` / `MAX_K` | 0.5 / 4 | 缩放范围（滚轮与按钮都夹在这个区间） |
| `MARGIN_X` / `MARGIN_Y` | 14 / 22 | 力导向边界留白：顶部 22px 给「全图」按钮与说明条，左右各 14px |
| `DRAG_THRESHOLD_PX` | 3 | 指针位移超过它才算拖拽，否则按点击处理 |
| `CLICK_SUPPRESS_MS` | 80 | 拖拽松手后这段时间内的 `click` 不当作点选 |

## 接口

| 方法 | 说明 |
|---|---|
| `createView(doc, graph, levels, width, height, opts)` | 建视图并返回控制器。`graph` 为 `{ nodes, edges }`；`levels` 是 `Map(nodeId → 记录)`（取 `localLevel`）；`opts` 字段见下（传函数等价于 `{ onOpen }`） |
| `degrees(nodes, edges)` | 节点度数表（`Map(id → 度数)`），给 `ZoteroGraphLayout.miniNodeStyle` 定圆点大小用 |

### `opts`

| 字段 | 回调签名 | 何时触发 |
|---|---|---|
| `canvas` | — | 提供容器节点；`canvas.isConnected === false` 时动画帧自毁（栏目已重建） |
| `onSelect` | `(node, rec)` | 单击节点/键盘 Enter/空格选中（只选中，不打开） |
| `onClear` | `()` | 点空白取消选中，或 `clearSelection()` 生效时 |
| `onOpen` | `(node, rec)` | 双击节点（详情区的「打开条目/网页」由调用方触发，不走这里） |

### 返回的控制器

`{ svg, viewport, width, height, nodes, edges, select(id), clearSelection(), getSelected(), openNode(id, rec?), zoomAt(factor, sx, sy), resetView(), moveNodeTo(id, x, y), destroy(), getView(), getSimulation() }`

- `svg > g.zgp-viewport > (g.zgp-edge-layer, g.zgp-node-layer)`；平移/缩放只改 `viewport` 的 `transform`。
- 节点 `<g data-node-id tabindex="0" role="button" aria-label>` 含 `<title>`（悬停提示）、圆点（视觉）、透明 `.zgp-hit` 命中区（放大点击/拖拽目标）；边为 `.zgp-edge`。
- 布局：先 `ZoteroGraphLayout.layoutMiniGraph` 得到确定性初值（种子居中、同输入同结果），有 `ZoteroGraphForce` 时同步预收敛（不跑入场动画，避免切条目闪半成品）；拖拽节点起 rAF 让邻居实时响应，无引擎时退化为确定性坐标、拖拽只移动节点本身。
- 选中态：选中节点加 `.is-selected`，其余节点 `.is-dimmed`，关联边 `.is-focus`，其余边 `.is-dim`。
- 指针：`pointerdown` 刻意不 `setPointerCapture`（否则浏览器把随后的 `click`/`dblclick` 改派到 `svg`，点节点无反应）；位移越过 `DRAG_THRESHOLD_PX` 才抓指针，抬起释放；`window` 上挂 `pointermove/up/cancel` 兜底拖出画布（同一事件对象去重），`destroy()` 摘除监听并取消 rAF。
- 拖节点：有引擎时写 `fx/fy/pinned` 并 `wakeDrag`，松手清钉住、`sim.dragging=false`、把 `alpha` 托到 0.2 再推进。

## 与 item-pane 的边界

- `item-pane.buildMiniGraphView(doc, graph, levels, width, height, opts)` 退化为薄委托：转调 `createView`，模块缺失时抛「图形视图没能加载，请重新打开条目后再试」。
- `item-pane.paintMiniGraph` 仍负责取数（`loadNeighborhood` → `buildGraph`，失败退回 `buildFallbackGraph` 星形图）、创建 `canvas`/`detail`、把 `onSelect/onClear/onOpen` 接到详情区与打开动作、追加右下角缩放按钮。
- 加载顺序：`bootstrap.js` 中 `graph-layout.js` → `mini-graph.js` → `pane-style.js` → `item-pane.js`；`tests/helpers/pane-harness.mjs` 同步这个顺序。

## 测试

- `tests/mini-graph.test.mjs`：独立加载（仅 `graph-layout.js`）即可建视图、节点/边数量对得上、单击选中+双击打开+点空白取消、缩放夹取与 `resetView`、缺 `graph-layout` 报可读错误、`item-pane.buildMiniGraphView` 委托且源码不再含指针实现、模块缺失抛可读错误。
- `tests/item-pane-graph.test.mjs`：行为冻结（SVG 属性逐项比对、拖拽/缩放/选中/无 rAF 收敛/有引擎预收敛），经 `buildMiniGraphView` 入口覆盖本模块。
