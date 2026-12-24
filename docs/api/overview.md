# 模块接口：`modules/overview.js`

零 DOM、零 `Zotero.*`、零网络。只吃「条目数组 + 记录表 + 匹配函数 + 相似度模块」，
吐一张 `{ nodes, edges, coverage, centerId }`。单测在 `tests/overview.test.mjs`（`vm` 沙箱裸加载）。

依赖：`modules/similarity.js`（`buildDF / idfMap / sharedPairs / pairSimilarity`；
若还提供 `weightView / weightedJaccardView` 则走预计算快路径，缺任一个自动退回 `pairSimilarity`），
必须排在它之后加载（见 `bootstrap.js` 的模块清单）。

## 常量

| 键 | 值 | 说明 |
|---|---|---|
| `VERSION` | `1` | 返回值形态的版本，字段不兼容时递增 |
| `DEFAULTS.maxNodes` | `600` | 与单种子视图的 300 分开（pref `overviewMaxNodes`） |
| `DEFAULTS.maxEdgesPerNode` | `8` | 耦合/共被引每节点保留数 |
| `DEFAULTS.minShared` | `2` | 成边的共享参考文献/施引数下限 |
| `DEFAULTS.hideUnfetched` | `false` | 是否在截断后剔除「无记录」条目（`fetched === false`）；界面总览传 `true` |
| `ISOLATED_QUOTA_MIN` / `ISOLATED_QUOTA_RATIO` | `20` / `0.2` | 孤立名额 = `max(20, 20% × maxNodes)` |

## `build(input)`

```js
ZoteroGraphOverview.build({
  items,        // 口径内条目（isRegularItem 已过滤）
  relations,    // { items: { '<lib>-<key>': { records: [...] } } } 或 relations.data
  itemByID,     // Map<itemID, item>，用来把快照 localItemID 翻成条目
  match,        // (paper, opts?) => { level, item, reason, score, conflicts? }，一般为 identity.match
                // 调用时按记录所属节点的 libraryID 传入 opts.libraryID 做冲突同库优先
  similarity,   // ZoteroGraphSimilarity
  options: { maxNodes, maxEdgesPerNode, minShared, hideUnfetched }
})
```

实现上 `build` 只做编排，拆成 5 个私有方法：`_collectNodes`（建节点 + 归一化记录进 `refsByKey`）、`_buildCiteEdges`（解析库内引用边与覆盖分桶）、`_similarityEdges`（编排 `_similarityViews` 预计算视图 → `_pairSimilarity` 成对相似度 → `_trimSimilarityEdges` 每节点同类边截断）、`_truncateGraph`（超 `maxNodes` 的保留与重算）、`_hideUnfetched`（截断后剔除无记录条目）；度数/边类构成/孤立统一由 `_recount` 重算。

返回：

| 字段 | 类型 | 说明 |
|---|---|---|
| `nodes` | Array | 见下「节点字段」 |
| `edges` | Array | `{ source, target, kind: 'cite'|'coupling'|'cocitation', relation, direction, weight/sim, mutual? }` |
| `coverage` | Object | 见 [`specs/library-overview.md`](../specs/library-overview.md) §3 |
| `centerId` | string\|null | `pickCenter` 的结果，作为显式中心传给布局模块 |
| `scope` | `'overview'` | 绘制层据此切换边层与图例 |

节点字段：

```
id, localKey, item, local{level,item,reason}, title, year, authors, venue,
externalIds{DOI,...}, fetched, observedAt,
records{references, citations}, degree, inDegree, outDegree, isolated,
_refs, _citedBy            // 内部去重用的 id 集合，绘制层不用
```

`fetched === false` 表示「库里有点、但一条引用记录都没有」——默认口径下它仍然出点（空心虚线圆）；
`hideUnfetched: true` 时在**截断之后**剔除这些节点（不回填名额），并按保留子图重算节点的
`degree/inDegree/outDegree/isolated`、`edges` 与 `coverage`（`kept`/`isolated`/`edges`/`mutual`/`oneSided`），
被剔除的数量写在 `coverage.hiddenUnfetched`。

## `resolveRecord(record, ctx)`

单条记录 → `{ item, evidence, conflicts? }`，`evidence ∈ snapshot | revalidated | recovered | broken | ambiguous | missing`。
纯函数（只读 `ctx.itemByID`、`ctx.match`、可选的 `ctx.libraryID`），是「陈旧快照怎么算」的唯一实现点（ADR-0009）。
`ctx.match(paper, { libraryID: ctx.libraryID })` 在冲突 DOI 场景下优先返回同一库的条目。

快照只有通过 `snapshotStillValid(record, item)` 才复用：

- `record.localLibraryID` 与 `item.libraryID` 都已知时必须一致（旧记录缺字段则跳过该维校验）；
- 记录与条目都带 DOI 时，`normalizeDOI` 后必须相等（`undefined/null/none/n/a` 等占位串视为空）；
- 任一维失配即不复用快照，继续落到活索引 `match()` 重算。快照复用与活索引两条路径都会把命中的重复候选数带回为 `conflicts`（`>1` 表示同一 DOI/外部 ID 对应多个本地条目），`build()` 汇总到 `coverage.conflictRecords`。

`recordRef(record)` 归一化字段：`paperId/doi/title/year/isCitation/localLevel/localItemID/localLibraryID/localConflicts`。

`build()` 里每条记录只归一化一次（`refsByKey` 局部 Map），「统计 records/_refs/_citedBy」与
「解析库内引用边」两趟循环共用同一份 ref，解析内核 `_resolveRef(ref, ctx)` 不再重复 `recordRef`；
`resolveRecord(record, ctx)` 保留为公开入口（先归一化再调 `_resolveRef`）。每个节点共用一个
`resolveCtx`（`matchOpts` 只建一次），且 `resolveCtx`/refs 不挂到返回的 node 上。

## `pickCenter(nodes, edges)`

度数最大者；并列取 `localKey` 字典序最小。全图零边时仍返回字典序最小的节点，由
`centerIsFallback()` 让 UI 说明「这只是排版基准」。

## `centerIsFallback(result)`

```js
ZoteroGraphOverview.centerIsFallback(result) // 中心节点的 degree === 0 时为 true
```

## 不做什么

- 不读 `Zotero.Items`、不查 `relations.json`、不写盘 —— 这些都在 `content/graph.js`。
- 不决定坐标、不碰 SVG —— 布局交给 `layout-modes.js` / `force-layout.js`，绘制留在窗口层。
