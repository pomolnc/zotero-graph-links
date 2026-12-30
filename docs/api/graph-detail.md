# `modules/graph-detail.js` — `ZoteroGraphDetail`

图谱窗口右侧详情栏的 DOM 构建。2026-12-29 从 `content/graph.js` 的 `showDetail` / `showEmptyDetail` / `buildDetailBadges` / `buildDetailStats` / `buildDetailMore` 抽出。模块只负责「按给定节点数据拼 DOM」，不持有状态：文案由调用方注入 `text` / `textf`，折叠态与 toggle 回写由调用方通过 `opts.open` / `opts.onMoreToggle` 负责。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `EMPTY_TITLE` | `'文献详情'` | 空态标题 |
| `EMPTY_HINT` | `'点击节点查看关联路径与库内状态。'` | 空态默认提示语 |

## 接口

| 方法 | 说明 |
|---|---|
| `levelBadge(level)` | 收录状态映射：`matched → { label:'库内', kind:'ok' }`、`ambiguous → { label:'疑似库内', kind:'warn' }`、其余 → `{ label:'未收录', kind:'miss' }`（与条目面板徽标同表） |
| `empty(doc, box, message)` | 清空 `box`，写 `h3` 标题（`EMPTY_TITLE`）与 `p` 提示（`message \|\| EMPTY_HINT`）；`box` 为空直接返回 |
| `badges(doc, node, overview, degree)` | `div.zg-detail-badges`：收录徽标（`title` 取 `node.local.reason`）；总览再追加「有记录/无记录」（`node.fetched === false` → 无记录 `miss`）与 `degree === 0` 时的「孤立」 |
| `stats(doc, node, overview, degree, sim)` | `div.zg-detail-stats`：被引数；总览追加「连线数」，种子视图在 `sim !== null` 时追加「与种子关联度」（`(sim*100).toFixed(1)+'%'`） |
| `more(doc, node, overview, degree, opts)` | `<details class="zg-detail-more">`「更多信息」，`opts = { text, textf, open, onToggle }`。总览行序：连线构成（`zg-detail-degree` + `zg-detail-degree-value {inCount,outCount}`）→ 抓取（`zg-detail-fetched` + 从未抓取/`zg-detail-records {references,citations}`）→ `degree === 0` 时「孤立原因」（`zg-detail-island` / `zg-detail-island-why`）→ 有 `observedAt` 时「观测时间」；之后固定三行：本地条目（`node.local.item.getField('title')` 或 `—`）、DOI（`externalIds.DOI` 或 `—`）、有 `reason` 时「匹配依据」。`text(key)` 取不到文案时标签退到去掉 `zg-` 前缀的 key。节点半径与透明度等绘制参数不上界面 |
| `populate(doc, box, node, opts)` | 完整详情：清空 → 标题 `h3`（`node.title \|\| '(untitled)'`）→ `p.zg-detail-meta` 作者·年份·期刊（全缺则跳过）→ `badges` → `stats` → `more`。`opts = { overview, degree, sim, moreOpen, text, textf, onMoreToggle }`；`degree` 缺省 0、`sim` 缺省 `null` |

## 与 `graph.js` 的边界

`ZoteroGraphUI.showDetail(node, graph)` 先算 `similarityToSeed`，再把 `overview / degree / sim / moreOpen: state.detailMoreOpen / onMoreToggle: open => { this.state.detailMoreOpen = open; }` 传进来；`showEmptyDetail(message)` 委托 `empty`。模块缺失时 `core-registry.bind` 会先报缺少必需模块，不会走到这里。

## 测试

`tests/graph-detail.test.mjs`（7 条）：空态/徽标映射/徽标与关键数字/「更多信息」总览行序与 toggle/缺文案回落/`populate` 子节点顺序与缺元数据不留空行，以及 UI 的 `showDetail` / `showEmptyDetail` 委托与 `state.detailMoreOpen` 回写。
