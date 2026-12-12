# `modules/layout-modes.js` — `ZoteroGraphLayoutModes`

放射状与时间轴这两种**确定性布局**的纯计算部分：输入节点/边，按闭式规则算出坐标。
零 DOM、零 Zotero API，因此能在 `node --test` 里直接跑，也能被 `bench/` 在裸页面里加载。

力导向不在这里（它是 `modules/force-layout.js` 的 `ZoteroGraphForce`，迭代式、有物理过程）。
两者对外产出同一个"布局对象"形状，绘制层只在"要不要进 rAF"这一处按 `layout.deterministic` 分岔。
为什么单开一个模块而不是塞进力引擎，见 [ADR-0008](../adr/0008-deterministic-layout-modes.md)；
环怎么排、列怎么排、孤立点和缺年份放哪，见 [`specs/layout-modes.md`](../specs/layout-modes.md)。

## 1. 分层约定

```
ZoteroGraphLayoutModes.create(mode, spec)  →  layout{nodes, edges, width, height, contentBox, deterministic: true, …}
        ↓  （没有 tick、没有 alpha、没有 rAF）
ZoteroGraphUI.paintLayout()                →  一次写进 SVG
```

`create()` 返回即终态：同样的 `spec` 调两次，两次坐标逐点相等（差 < 1e-9）。
这个性质由 `tests/layout-modes.test.mjs` 逐点守着，容差写在测试文件顶部。

## 2. 对外方法

| 方法 | 说明 |
|---|---|
| `create(mode, spec)` | 统一入口：`'radial'` → `radial()`，`'timeline'` → `timeline()`，其它抛错（`'force'` 归 `ZoteroGraphForce`） |
| `radial(spec)` | 放射状布局，返回布局对象（多带 `rings` / `seedCount` / `mode:'radial'`） |
| `timeline(spec)` | 时间轴布局，返回布局对象（多带 `columns` / `rows` / `colW` / `rowH`） |
| `prepare(spec)` | 公共输入处理：下标、邻接表、种子集、到种子的最大关联度；无种子时退化为度数最大节点并置 `seedFallback` |
| `hops(prep)` | 多源 BFS，返回 `{hop, order}`；`hop = -1` 表示与任何种子都不连通（孤立节点） |
| `tierOf(sim)` | 关联度分档：`≥0.60` 强 / `0.45–0.60` 中 / `<0.45` 弱，返回 `0/1/2` |
| `shell(spec, prep, extra)` | 套布局对象外壳（字段与 `ZoteroGraphForce.create` 对齐） |
| `yearOf(node)` | 年份判定：`1000–2200` 之外、非有限数一律算缺年份，返回 `null` |
| `isDeterministic(layout)` / `isKnownMode(mode)` | 判定工具 |
| `MODES` | `['force', 'radial', 'timeline']` |
| `CONST` | 布局常数（见下） |

### `create(mode, spec)`

| 字段 | 说明 |
|---|---|
| `spec.nodes` | 原图节点，**只读**；布局节点是复制品，原对象挂在 `node.source` 上 |
| `spec.edges` | 原图边，**只读**；`edge.a`/`edge.b` 指向布局节点，`edge.original` 指回原边 |
| `spec.params` | 力参数，仅原样带在布局对象上（确定性布局不读它，滑块在这两种模式下禁用） |

节点按 `relation === 'seed'` 认种子；一条种子都没有时退化成度数最大的节点（索引最小者），
并在 `layout.warnings` 里写一行，界面会把它显示在状态栏。

### 返回的布局对象

与力导向同名的公共字段：`nodes[]`（`{id, x, y, vx, vy, pinned, source, …}`）、`edges[]`、
`width`、`height`、`alpha = 0`、`config`、`params`、`scale`、`warnings`、`algorithm`（取值即 mode）。

两种布局都多带：

| 字段 | 类型 | 用途 |
|---|---|---|
| `deterministic` | `true` | 绘制层据此不进 rAF、`reheat()` 直接返回 |
| `contentBox` | `{minX,minY,maxX,maxY}` | 完整内容范围（含放射状外沿余量与时间轴列头留白），`fitView()` 用它算缩放，不再自己猜 |

节点上额外的只读标记：

| 字段 | 放射状 | 时间轴 |
|---|---|---|
| `hop` | 到最近种子的跳数，`-1` 为孤立 | `null` |
| `tier` | 关联度档 `0/1/2`（种子恒为 0） | 同上 |
| `ring` | 所在的环序号（螺旋抬圈次数） | `null` |
| `ringRadius` | 极径（到中心的距离，模型 px）。刻意不叫 `radius`——绘制层的 `r` 是视觉半径，两者不能混 | `0` |
| `angle` | 极角（弧度） | `0` |
| `isolated` | `hop < 0`，绘制层加 `.zg-node.isolated` 虚线 | 恒 `false` |
| `column` / `row` | — | 列下标 / 列内行下标 |
| `columnYear` | — | 该列的年份，缺年份列为 `null` |

放射状还带 `rings: [{radius}]`（去重升序，供断言与图例），时间轴还带
`columns: [{year, unknown, x, count, left, top}]`、`rows`（最大列节点数）、`colW`、`rowH`。
列头文字与列头的坐标都由 `columns` 推出来，绘制层不自己算尺寸。

## 3. 常数（`CONST`）

| 常数 | 值 | 口径 |
|---|---:|---|
| `minArc` | 46 | 相邻节点的最小弧长间距（模型 px）。节点直径最大 50，留出间隙；间距不够时靠加圈，不压间距 |
| `ringStep` | 64 | 螺旋绕一圈的半径增量，要容下节点下方约 25px 的标签 |
| `seedGap` | 140 | 种子到第一跳层的径向余量 |
| `seedSpread` | 72 | 多种子时种子所在圆的半径（8 个种子相邻弧长约 56，刚好不压住 50px 的种子） |
| `tierStrong` / `tierMid` | 0.60 / 0.45 | 关联度分档边界，真实数据大致切出 2:3:5 |
| `colWMin` / `colWMax` | 56 / 148 | 时间轴列宽区间（下限是节点直径红线，上限是少列时别拉太空） |
| `rowHMin` / `rowHMax` | 64 / 72 | 行高区间（下限要大于种子直径 50） |
| `colBudget` / `rowBudget` | 900 / 560 | 列宽/行高自适应的参考画布尺寸 |
| `margin` | 60 | 内容四周留白（列头就画在这段里） |
| `yearMin` / `yearMax` | 1000 / 2200 | 合理年份区间，之外算缺年份 |

## 4. 确定性的来源

三条，缺一条都不成立：

1. **无随机**：没有 `Math.random()`、没有时间戳、没有 `Set`/`Map` 的遍历顺序依赖。
2. **无迭代**：不存在"跑多少轮"的输入，坐标一次算完；因此不受机器快慢与帧预算影响。
3. **排序键以输入索引收尾**：跳数 → 关联度档 → **输入索引**。前两级相同的节点谁在前，
   由原图给出的顺序决定，不靠引擎的稳定排序实现。

## 5. 改动提示

- 新增一种确定性布局：在这里加一个纯函数 + 一组单测，返回同样的布局对象形状并带上 `contentBox`；
  绘制层不用改（列头这类只属于时间轴的 DOM，由 `paintColumnHeaders()` 按 `layout.columns` 存在与否决定）。
- **不要**为了让某种布局"更松"去改 `CONST` 里的间距：间距一改，`specs/layout-modes.md` 里的
  环序/列序断言与真机截图就全得重来。宁可加圈、加列宽上限。
- 不要让这个模块碰 `document` / `Zotero` / `window`：`tests/layout-modes.test.mjs` 在 Node 里裸跑，
  碰了就红，bench 也就量不到同一份代码。
