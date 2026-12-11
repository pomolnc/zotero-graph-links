# `modules/similarity.js` — `ZoteroGraphSimilarity`

零依赖纯函数模块（不触碰 Zotero API），是单测覆盖的主战场。算法选型见 [ADR-0005](../adr/0005-idf-weighted-jaccard.md)。

## 接口

| 方法 | 参数 | 返回 |
|---|---|---|
| `buildDF(papers)` | 候选数组 | `Map<refId, 出现次数>` 文档频率 |
| `idf(df, total, id)` | DF 表、总数、ID | `log((total+1)/(df+1)) + 1` |
| `weightedJaccard(a, b, df, total)` | 两个 paper | IDF 加权 Jaccard ∈ [0,1] |
| `pairSimilarity(a, b, stats)` | 两个 paper、`buildDF` 结果 | `{ref, cite, sharedRef, sharedCite}` |
| `seedSimilarity(paper, seedRefs)` | paper、种子参考文献集合 | 标量；基于共享引用比例 |
| `buildGraph(raw, seedIdOrIds, options)` | 邻域 + 种子 ID（单个或数组）+ 参数 | `{nodes, edges}` |
| `shortestPath(graph, from, to)` | 图、起止节点 ID | 节点 ID 数组（Dijkstra，边权 `1 - sim`） |

## `buildGraph` 行为

参数：`maxNodes`（默认 60）、`minShared`（2）、`maxEdgesPerNode`（6）。

1. 节点 = 种子（`relation='seed'`）+ 候选（去重、排除与种子 ID 相同者），按与种子相似度排序取前 `maxNodes`。
2. 相似边：候选两两算 `pairSimilarity`，`sharedRef < minShared && sharedCite < minShared` 丢弃；分数 = 有共引时 `0.5*ref + 0.5*cite`，否则 `ref`；每节点保留最强 `maxEdgesPerNode` 条。
3. **种子边无条件保留**（`kind:'seed'`），不参与 top-k 裁剪——否则种子边 `sim≈0.35–0.85` 会挤掉 `sim≈0.10` 的相似边，图退化成星形。
4. 多种子：候选只连回"把它带进图"的种子（`paper._seedIds`），不跨种子乱连。种子 ID 去重保序。

## 节点 / 边形状

```js
node = { id, paperId, title, year, authors, venue, doi, url, citationCount,
         similarity, relation: 'seed'|'reference'|'citation'|'candidate', localLevel? }
edge = { source, target, sim, sharedRef, sharedCite, kind: 'seed'|'similarity' }
```

`edge.sim` 是**边权阈值**（图谱窗口 `minSim` 滑块）唯一作用的字段，节点不因阈值消失。详见 [`../configuration.md#min-sim`](../configuration.md#min-sim)。

## 单测锚点

| 用例 | 保护的行为 |
|---|---|
| `weighted Jaccard counts shared references` | 权重口径 |
| `buildGraph includes seed and keeps strong edges` | 种子 + 强边 |
| `shortest path walks similarity edges` | Dijkstra |
| `multi-seed graph keeps every seed and wires candidates to their own seed` | 多种子归属 |
