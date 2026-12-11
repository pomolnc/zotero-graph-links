# `modules/relations.js` — `ZoteroGraphRelations`

引用/施引的**长期持久化**（用户数据，不随缓存 TTL 删除）。与 `cache.js` 的分工见文末。

## 存储

- 文件：`<ProfD>/zotero-graph-relations.json`
- 键：`"<libraryID>-<itemKey>"`（同一 key 在不同库不串数据；缺 `libraryID` 或 `key` 时返回 `''`）
- 结构：`{ version: 1, items: { "<lib>-<key>": entry } }`
- `entry`：`{ seed, updatedAt, provider, counts, records[] }`
- 单侧上限 `MAX_RECORDS_PER_TYPE = 300`

## 接口

| 方法 | 说明 |
|---|---|
| `init()` | 读盘（幂等，`loaded` 后直接返回）；文件缺失/损坏时从空结构开始，不抛错 |
| `reload()` | **强制**重读磁盘（清 `loaded` 后重新 `init`，先等排队中的写入落盘）；用于另一窗口刚写过、或界面读早了 |
| `itemKey(item)` | `"<libraryID>-<key>"`，无效返回 `''` |
| `get(item)` | 返回 entry 或 `null`（不联网） |
| `has(item)` | 是否已有记录 |
| `stats(entry)` | `{ references, citations, total }` |
| `ageDays(entry)` | 距 `updatedAt` 的天数，用于"数据陈旧"提示 |
| `toRecord(paper, type, matchFn?)` | 生成单条记录（含方向/标签/本地匹配结果） |
| `saveForItem(item, payload)` | 写 entry 并按 `MAX_RECORDS_PER_TYPE` 截断，串行落盘 |
| `removeForItem(item)` | 删 entry |
| `save()` | 串行写盘（内部 `_queue`，避免并发写坏文件） |
| `findByPaperId(paperId)` | 跨条目反查：哪些条目存过这篇文献 |

## 记录形状

```json
{
  "type": "reference",        // reference | citation
  "relation": "cites",        // cites | citedBy
  "direction": "out",         // out | in
  "label": "本文引用",         // 界面直接可用的中文标签
  "paperId": "W2246023205",
  "title": "...", "year": 1983, "authors": ["..."], "venue": "...",
  "doi": "...", "citationCount": 5502, "url": "...",
  "localLevel": "matched",    // matched | ambiguous | missing
  "localItemID": 1910,
  "localReason": "title+author/year",
  "mutual": false
}
```

方向映射是**固定**的，不要在两个入口各写一份：

| 类型 | `relation` | `direction` | `label` |
|---|---|---|---|
| `reference` | `cites` | `out` | 本文引用 |
| `citation` | `citedBy` | `in` | 引用本文 |

同一篇文献同时出现在两侧时置 `mutual = true`（图例"互引"）。

## 与 `cache.js` 的分工

| | `relations.js` | `cache.js` |
|---|---|---|
| 生命周期 | 永久，直到用户清除 | 按 `cacheDays` TTL 失效 |
| 用途 | 条目面板直接展示、图谱本地兜底 | 省 API 配额 |
| 写入者 | 用户点"获取引用数据"、图谱生成成功后 | `wrap()` 命未中时 |
| 数据形态 | 扁平记录（含本地匹配结果） | 原始/归一化邻域（含 `Set`） |

**不要**把两者合并：缓存过期是设计行为，用户数据过期是 bug。
