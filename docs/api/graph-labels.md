# `modules/graph-labels.js` — `ZoteroGraphLabels`

图谱窗口的节点标签与标签预算（纯规则，不碰 DOM / Zotero 单例）。2026-12-29 从 `content/graph.js` 抽出：标题截断、节点标签（种子后缀）、缩放档位常显标签数、按 `labelRank` 取预算内节点。`ZoteroGraphUI` 保留同名薄委托（`shortLabel` / `nodeLabel` / `labelBudget` / `pickLabeledNodes`），窗口侧的调用点与单测入口不变。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `DEFAULT_MAX` | `28` | 标签默认截断长度（含省略号） |
| `SEED_SUFFIX` | `' [种子]'` | 种子节点标签后缀 |

## 接口

| 方法 | 说明 |
|---|---|
| `shortLabel(title, max)` | 标题截断：空/缺省回落 `'untitled'` 再 `trim()`；`max` 缺省用 `DEFAULT_MAX`；不超长原样返回。超长时取前 `limit - 1` 字符，若最后一个空格在 `limit * 0.6` 之后则按词边界截断，再去掉尾部 `[\s,;:.\-]` 后拼 `…`（中文无空格时硬截） |
| `nodeLabel(node)` | `shortLabel(node.title)` + `relation === 'seed'` 时加 `SEED_SUFFIX`（库内/疑似/未收录已用节点颜色区分，标签不再重复标状态） |
| `labelBudget(k, overview)` | 缩放档位 → 常显标签数。种子视图 `[0.9→30, 0.6→14, 0.35→8, 其余→4]`；总览 `[0.9→40, 0.6→16, 0.35→8, 其余→4]`。`k` 为 `0` / `NaN` / `undefined` 时按 `1` 处理 |
| `pickLabeledNodes(nodes, { budget, alwaysIds })` | 按 `labelRank` 升序取预算内的节点 id（`Set`）。`alwaysIds`（选中/悬停）先入集且占名额，预算为 0 也保留；`labelRank` 非有限值（孤立点）不占名额；不改入参顺序；预算缺省/非法按 0 |

## 测试

`tests/graph-labels.test.mjs`（5 条）：截断/词边界/中文硬截/尾部标点/空串、种子后缀、预算档位与 `k` 回落、`pickLabeledNodes` 的预算与 `alwaysIds`/Infinity 规则，以及 `ZoteroGraphUI` 同名委托。
