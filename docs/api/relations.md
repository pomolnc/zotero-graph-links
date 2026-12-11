# `modules/relations.js` — `ZoteroGraphRelations`

引用/施引的**长期持久化**（用户数据，不随缓存 TTL 删除）。与 `cache.js` 的分工见文末。

## 存储

- 文件：`<ProfD>/zotero-graph-relations.json`
- 审计：`<ProfD>/zotero-graph-relations.log`，每次读盘/写盘各一行（超 32KB 截掉前半段）
- 键：`"<libraryID>-<itemKey>"`（同一 key 在不同库不串数据；缺 `libraryID` 或 `key` 时 `saveForItem` 直接抛错，不再静默丢弃）
- 结构：`{ version: 1, items: { "<lib>-<key>": entry }, removed: { "<lib>-<key>": 删除时间戳 } }`
- `entry`：`{ seed, updatedAt, provider, counts, records[] }`
- 单侧上限 `MAX_RECORDS_PER_TYPE = 300`

## 接口

| 方法 | 说明 |
|---|---|
| `init()` | 读盘（幂等，`loaded` 后直接返回；并发调用合流）；读到的内容与内存**合并**，文件缺失/损坏时保留内存里已有条目 |
| `reload()` | **强制**重读磁盘（等排队写入落盘 → 清 `loaded` → `init` 合并）；用于另一个副本刚写过、或界面读早了 |
| `itemKey(item)` | `"<libraryID>-<key>"`，无效返回 `''` |
| `get(item)` | 返回 entry 或 `null`（不联网） |
| `has(item)` | 是否已有记录 |
| `stats(entry)` | `{ references, citations, total }` |
| `ageDays(entry)` | 距 `updatedAt` 的天数，用于"数据陈旧"提示 |
| `toRecord(paper, type, matchFn?)` | 生成单条记录（含方向/标签/本地匹配结果） |
| `saveForItem(item, payload)` | 写 entry 并按 `MAX_RECORDS_PER_TYPE` 截断，合并落盘；返回值带 `persisted`（见下） |
| `removeForItem(item)` | 删 entry 并写入 `removed` 时间戳（防止旧副本复活） |
| `save()` | 合并写盘，返回 `Promise<boolean>`；失败原因在 `lastError` |
| `lastError` | 最近一次写盘/校验失败的原因，成功后置 `null` |
| `findByPaperId(paperId)` | 跨条目反查：哪些条目存过这篇文献 |

`saveForItem` 返回值上的 `persisted` 是**不可枚举**属性（不会写进 JSON）：写完回读文件确认该 key 真的在盘上才为 `true`。界面据此决定显示"已保存到本地"还是"写入本地存储失败，重启后会丢失"。

## 多副本：为什么写入必须合并

本文件会被加载两次——`bootstrap.js` 进插件作用域（条目面板），`content/graph.xhtml` 又 `loadSubScript(..., window)` 给每个弹窗一份。两份各有 `data`，早期整文件覆盖写会互相抹数据（见 [`../troubleshooting.md#k`](../troubleshooting.md#k)）。

现在的约束：

- **写入永远先读盘再合并**：`_merge(base, incoming)` 同 key 取 `updatedAt` 更新者；`removed` 时间戳不早于条目 `updatedAt` 时条目剔除；
- **同进程共用一个写队列**：`_sync()` 把队列挂在 `Zotero` 单例上，跨作用域可见；
- **写完广播**：`Services.obs` 主题 `zotero-graph:relations-changed`，其它副本失效后重读；
- **`init()` 合并而非替换**：读盘失败也不清空内存里可用的条目。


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
