# `modules/semantic-scholar.js` — `ZoteroGraphS2`

备用数据源。需 API key（`extensions.zotero-graph.apiKey`），无 key 时匿名配额极低、实测持续 429。

## 接口（与 `openalex.js` 同形）

| 方法 | 说明 |
|---|---|
| `request(path, options)` | `Zotero.HTTP.request` 调 `https://api.semanticscholar.org/graph/v1/`；带 `x-api-key`（有 key 时）；429/5xx 指数退避，最多重试若干次 |
| `apiKey()` | 读 pref，空串表示匿名 |
| `resolveSeed(query)` | DOI 走 `paper/DOI:<doi>`；否则 `paper/search?query=`。返回归一化 paper，`relation='seed'` |
| `fetchPaged(path, fields, max)` | 分页拉 `references` / `citations`，按 `max` 截断 |
| `mapLimit(items, limit, fn)` | 并发上限控制，避免瞬时打爆配额 |
| `loadNeighborhood(seedId)` | 返回 `{seedId, seedPaper, seedRefs, candidates[]}`，形状对齐 OpenAlex |
| `serializeNeighborhood(raw)` / `deserializeNeighborhood(raw)` | 缓存序列化（`Set` ↔ 数组） |

## 字段

`FIELDS_BASIC`：`paperId,externalIds,title,abstract,year,venue,authors,citationCount,referenceCount,url`
`FIELDS_MIN`：`paperId,externalIds,title,year,authors,citationCount`

`externalIds` 里可能出现 `DOI`、`ArXiv`、`PubMed`、`CorpusId`，`identity.js` 会依次拿来做精确匹配。

## 与 OpenAlex 的差异

| 项 | OpenAlex | Semantic Scholar |
|---|---|---|
| key | 不需要 | 强烈建议（否则 429） |
| 引用网络 | `referenced_works`（ID 列表）+ `cites:` | `references` / `citations` 端点自带元数据 |
| 候选池 | `candidatesFromRaw()` 本地算 `_citedBy` | 拉取时直接带 `_refs`/`_citedBy` |
| ID | `W…` | 40 位 hex `paperId` |

两边 `paperId` 体系不同，**不要混用缓存 key**。图谱节点的 `id` 始终等于当前数据源的 `paperId`，切换数据源后旧图不可复用是预期行为。

## 坑

- 匿名请求返回 429 时错误文案要明确提示"填写 API Key"，不要让用户以为是网络坏了。
- `abstract` 字段体积大且当前没用到，`FIELDS_MIN` 已剔除；不要在图谱链路里请求它。
