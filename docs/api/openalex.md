# `modules/openalex.js` — `ZoteroGraphOpenAlex`

默认数据源。免 key、无限流阈值（共享 IP 配额）。

## 接口

| 方法 | 参数 | 返回 / 行为 |
|---|---|---|
| `request(path, options)` | `path` 相对 `https://api.openalex.org/` | 解析后的 JSON；`Zotero.HTTP.request` + `successCodes:false`，429/5xx 指数退避，字符串响应兜底 `JSON.parse` |
| `shortId(value)` | URL / 裸 ID | `'https://openalex.org/W123'` → `'W123'` |
| `normalize(paper, relation)` | 原始响应 **或** 已归一化 paper | 统一 paper 对象；**幂等**（入参含 `paperId`/`externalIds` 时直接拷贝并保留 `_refs`） |
| `resolveSeed(query)` | DOI 或标题 | 单个 paper；DOI 走 `works?filter=doi:<doi>`（不整体 encode，保留 `/`、`-`）；标题走 `works?search=`，多命中时置 `needsConfirm` + `alternatives` |
| `slim(paper)` | 归一化 paper | 去 `Set` 字段，供落盘与面板展示 |
| `loadRaw(seedId)` | OpenAlex ID | `{seedId, seedPaper, seedRefs:Set, refPapers[], citePapers[]}`；缓存 key `oa:raw:v2:<seedId>` |
| `loadRelations(seedId)` | 同上 | 条目面板用：`{seed, references[], citations[]}`（`slim` 后的记录） |
| `candidatesFromRaw(raw, maxCandidates)` | `loadRaw` 结果 | 候选池：拷贝 + 打 `relation` + 算 `_refs/_citedBy`，**不归一化** |
| `loadNeighborhood(seedId)` | 同上 | `{seedId, seedPaper, seedRefs, candidates[]}`，直接喂 `Similarity.buildGraph` |

## 端点

| 用途 | 端点 |
|---|---|
| DOI 解析 | `works?filter=doi:<doi>` |
| 标题检索 | `works?search=<title>&per-page=5` |
| 种子详情（含 `referenced_works`） | `works/<id>` |
| 施引文献 | `works?filter=cites:<id>&per-page=<n>` |
| 批量按 ID 取元数据 | `works?filter=openalex_id:A\|B\|…`（单次上限 50） |

> OpenAlex 明确禁止 `select=` 参数，用了返回 400。批量取回后在本地裁字段。

## 归一化后的 paper 形状

```js
{
  paperId: 'W2626778328',                 // 短 ID，节点主键
  externalIds: { DOI, OpenAlexID },
  title, year, venue, url, citationCount,
  authors: [{ name }],                     // 最多 8 位
  relation: 'reference' | 'citation' | 'seed' | 'candidate',
  _refs: Set<string>,                      // 该文献引用了谁（用于共引/耦合）
  _citedBy: Set<string>,                   // 谁引用了它（由 candidatesFromRaw 补）
  _seedIds?: string[]                      // 多种子时标记"被哪个种子带进来"
}
```

`_refs`/`_citedBy` 是 `Set`，落盘前必须 `slim()` 或转数组；缓存反序列化时用 `deserializeRaw()` 还原成 `Set`。

## 坑

1. **`normalize` 必须幂等**。`loadRaw` 写进缓存的对象已是归一化形状，`loadNeighborhood` 再归一化一次会把 `paperId` 清空、候选全丢。所以候选池走 `candidatesFromRaw()`，不再 `normalize()`。
2. **DOI 不要整体 `encodeURIComponent`**：Zotero 网络栈对 `%2F` 不稳定，只转义空格/`&`/`#`。
3. **`works/doi:` 对带斜杠的 DOI 易 400/404**，统一用 `filter=doi:`。
4. 缓存 key 带版本号（`v2`），改缓存结构时**必须升版本**，否则读到旧结构直接崩。
