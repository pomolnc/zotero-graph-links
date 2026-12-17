# `modules/similarity.js` — `ZoteroGraphSimilarity`

零依赖纯函数模块（不触碰 Zotero API），是单测覆盖的主战场。算法选型见 [ADR-0005](../adr/0005-idf-weighted-jaccard.md)。

## 接口

| 方法 | 参数 | 返回 |
|---|---|---|
| `buildDF(papers)` | 候选数组 | `Map<refId, 出现次数>` 文档频率 |
| `idf(df, total, id)` | DF 表、总数、ID | `log((total+1)/(df+1)) + 1` |
| `idfMap(df, total)` | DF 表、总数 | `Map<id, idf>`，构图前一次性算好 |
| `weightedJaccard(a, b, df, total, weights)` | 两个 paper、可选预算好的权重 | IDF 加权 Jaccard ∈ [0,1] |
| `weightView(set, weights)` | id 集合、`idfMap` 权重表 | 扁平数组 `[id0, w0, id1, w1, …]`（保持集合迭代顺序） |
| `weightedJaccardView(setA, viewA, setB, viewB)` | 集合 + 对应 `weightView` | 与 `weightedJaccard` **逐位相同**的 `{score, shared}`，省去每对的 `weights.get` |
| `sharedPairs(candidates, minShared)` | 候选数组、最小共现数 | `[[i,j], …]`，按 `i*n+j` 升序 |
| `pairSimilarity(a, b, stats, weights)` | 两个 paper、`buildDF` 结果、可选权重 | `{ref, cite, sharedRef, sharedCite}` |
| `seedSimilarity(paper, seedRefs)` | paper、种子参考文献集合 | 标量；基于共享引用比例 |
| `buildGraph(raw, seedIdOrIds, options)` | 邻域 + 种子 ID（单个或数组）+ 参数 | `{nodes, edges}` |
| `shortestPath(graph, from, to)` | 图、起止节点 ID | 节点 ID 数组（Dijkstra，边权 `1 - sim`） |

## 构图剪枝（`sharedPairs`）

改造前是候选两两全对遍历（300 候选 = 4.5 万对，600 候选 = 18 万对），实测 300 候选构图 3043ms。现在先用 `_refs`/`_citedBy` 建倒排链统计共现次数，只对**共现数达到 `minShared`** 的配对算 Jaccard：

```
postingList: refId → [paperIndex, …]
for each paper i:  for each ref r in paper._refs:
                     for each j in postingList[r] where j > i: count[key(i,j)]++
```

结果与暴力解完全一致（单测用 5 组黄金样本逐位比对），300 候选降到 **265ms**。两个细节决定"输出逐位相同"：

- 配对按 `i*n+j` 升序遍历，保持改造前边产生的顺序；
- `weightedJaccard` 改成"按 A 的顺序累加 + 补 B 独有元素"，去掉每对新建 `Set` 的开销，但浮点累加顺序不变。

`idfMap` 也是同一动机：IDF 只依赖全局 DF 表，没必要在每对里 `Math.log` 一遍。

总览构图（`overview.js`）候选对上千，每对都要对两个集合逐元素查权重；`weightView` 把
「id → 权重」先摊平成数组，`weightedJaccardView` 按同一累加顺序（先 A 再补 B 独有）读数组，
实测 `pairSimilarity` 段从 74ms 降到 29ms，结果与 `weightedJaccard` 浮点逐位一致
（`tests/similarity-build.test.mjs` 的 40×40 随机集合逐对 `strictEqual` 守住）。

## `buildGraph` 行为

参数：`maxNodes`（默认 300）、`minShared`（2）、`maxEdgesPerNode`（6）。

1. 节点 = 种子（`relation='seed'`）+ 候选（去重、排除与种子 ID 相同者），按与种子相似度排序取前 `maxNodes`。
2. 相似边：先 `sharedPairs` 剪枝出候选配对，再算 `pairSimilarity`，`sharedRef < minShared && sharedCite < minShared` 丢弃；分数 = 有共引时 `0.5*ref + 0.5*cite`，否则 `ref`；每节点保留最强 `maxEdgesPerNode` 条。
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
| `buildGraph matches the pre-optimization golden output`（5 组） | 剪枝后输出**逐位不变**（单种子/多种子/`minShared` 1 与 2/空引用/长倒排链） |
| `sharedPairs matches brute force` | 剪枝不漏配对 |
| `pairSimilarity call count stays below the full pair count` | 剪枝真的生效（<4485 次） |
