# `modules/relations.js` — `ZoteroGraphRelations`

引用/施引的**长期持久化**（用户数据，不随缓存 TTL 删除）。与 `cache.js` 的分工见文末。

## 存储（v2：元数据去重 + 记录局部化）

- 文件：`<ProfD>/zotero-graph-relations.json`
- 审计：`<ProfD>/zotero-graph-relations.log`，每次读盘/写盘各一行（超 32KB 截掉前半段）
- 键：`"<libraryID>-<itemKey>"`（同一 key 在不同库不串数据；缺 `libraryID` 或 `key` 时 `saveForItem` 直接抛错，不再静默丢弃）
- 内存视图与磁盘视图分开：**内存始终是旧形状**（`data.items[key].records` 带完整 `title/authors/year/...`），消费方（总览、条目面板、图谱）无需改动；磁盘 v2 只存一份元数据。

磁盘结构：

```json
{
  "version": 2,
  "papers": {
    "W2246023205": {
      "title": "...", "year": 1983, "authors": ["..."], "venue": "...",
      "doi": "...", "citationCount": 5502, "url": "..."
    }
  },
  "items": {
    "1-ABCD1234": {
      "updatedAt": 1760000000000,
      "provider": "openalex",
      "seed": { "paperId": "...", "title": "...", "doi": "...", "year": 2020 },
      "counts": { "references": 2, "citations": 1 },
      "totals": { "references": 4, "citations": 3 },
      "truncated": { "references": 2, "citations": 2, "total": 4, "limit": 2, "limits": { "references": 2, "citations": 2 } },
      "records": [
        {
          "type": "reference", "relation": "cites", "direction": "out", "label": "本文引用",
          "paperId": "W2246023205",
          "localLevel": "matched", "localItemID": 1910, "localLibraryID": 1, "localConflicts": 0, "localReason": "DOI"
        }
      ]
    }
  },
  "removed": { "1-OLDKEY00": 1760000000000 }
}
```

- `papers`：按 `paperId` 去重；同一篇被引文献被多个条目的记录引用时只存一份。多条记录元数据不一致时取 `updatedAt` 最新条目里的那一份。没有 `paperId` 的记录无法进表，整条保留元数据（兼容旧/异常数据）。
- `items[key].records`：只存 `RECORD_FIELDS = ['type','relation','direction','label','paperId','mutual','localLevel','localItemID','localLibraryID','localConflicts','localReason']`，不再重复存标题/作者/期刊/URL。
- 读取时 `_expand(parsed)` 用 `papers[record.paperId]` 把记录补回完整旧形状；写入时 `_compact(merged)` 反向压缩，`save()` 仍按 `updatedAt` 合并、`removed` 删除时间戳语义不变。
- **v1 迁移**：读到 `version: 1`（或没有 `papers` 的旧文件）时完整保留旧记录；首次写盘覆盖前自动把原始 v1 文本备份到 `zotero-graph-relations.json.v1.bak`（备份失败则中止写入、不覆盖旧文件）。迁移后旧记录仍可按原字段读取。
- 单侧上限：`maxPerType()` 读取偏好 `extensions.zotero-graph.maxRecordsPerType`（默认 **300**，允许 1–5000，非数字/非法值回落默认）；`saveForItem` 截断时写入 `counts`（实际保存数）、`totals`（数据源返回总数）、`truncated`（每侧丢弃数与 `limit`），不再静默截断。
- 可选 `truncated.limits = { references, citations }`：批量挖掘脚本可分别设置两侧上限（默认 200/20），条目面板优先按 `limits` 分别显示；旧条目只有 `limit` 时沿用「每侧上限 N 条」。该字段随 `truncated` 原样透传 `_expand`/`_compact`。

## 接口

| 方法 | 说明 |
|---|---|
| `init()` | 读盘（幂等，`loaded` 后直接返回；并发调用合流）；读到的内容与内存**合并**，文件缺失/损坏时保留内存里已有条目 |
| `reload()` | 重读磁盘（等排队写入落盘 → 文件指纹 `mtime:size` 与同进程共享写代数 `generation` 都没变且 `loaded` 时**短路**直接复用内存 data；否则清 `loaded` → `init` 合并）。用于另一个副本刚写过、或界面读早了；宿主无 `Zotero.File.pathToFile` 时退回无条件重读 |
| `itemKey(item)` | `"<libraryID>-<key>"`，无效返回 `''` |
| `get(item)` | 返回 entry 或 `null`（不联网） |
| `has(item)` | 是否已有记录 |
| `stats(entry)` | `{ references, citations, total }` |
| `ageDays(entry)` | 距 `updatedAt` 的天数，用于"数据陈旧"提示 |
| `maxPerType()` | 当前单侧记录上限（pref `extensions.zotero-graph.maxRecordsPerType`，默认 300） |
| `toRecord(paper, type, matchFn?)` | 生成单条记录（含方向/标签/本地匹配结果；`localLibraryID` 记录命中条目所在库，`localConflicts` 记录命中时的重复候选数，>1 表示身份冲突） |
| `saveForItem(item, payload)` | 写 entry 并按 `maxPerType()` 截断，写入 `totals`/`truncated` 并合并落盘；返回值带 `persisted`（见下） |
| `removeForItem(item)` | 删 entry 并写入 `removed` 时间戳（防止旧副本复活） |
| `markMatched(seedItem, paperId, localItem, patch?)` | 把该条目下同 `paperId` 的记录（引用/施引两侧）标为 `localLevel='matched'`、`localItemID/localLibraryID` 指向新建条目、`localConflicts=0`、`localReason`（默认 `created`），严格递增 `updatedAt` 后走 `save()` 合并落盘；条目不存在或未命中返回 `false` |
| `save()` | 合并写盘（读盘 → `_merge` → `_compact`），返回 `Promise<boolean>`；失败原因在 `lastError` |
| `lastError` | 最近一次写盘/校验失败的原因，成功后置 `null` |
| `findByPaperId(paperId)` | 跨条目反查：哪些条目存过这篇文献 |

`saveForItem`、`markMatched`、`removeForItem` 在 `save()` 写盘成功后还会调 `_notifySync(key, deleted)`：若 `ZoteroGraphSync` 已加载则转给 `onLocalChange(key, deleted)` 排期上传同步修订/墓碑；未加载或同步关闭时静默跳过，不影响原有落盘语义。

`saveForItem` 返回值上的 `persisted` 是**不可枚举**属性（不会写进 JSON）：写完回读文件确认该 key 真的在盘上才为 `true`。界面据此决定显示"已保存到本地"还是"写入本地存储失败，重启后会丢失"。

### 典型使用示例

```js
// 1) 生成记录：按条目所在库偏好解析冲突 DOI
const opts = { libraryID: item.libraryID };
const matchFn = paper => ZoteroGraphIdentity.match(paper, index, opts);
const references = rawRefs.map(p => ZoteroGraphRelations.toRecord(p, 'reference', matchFn));
const citations = rawCits.map(p => ZoteroGraphRelations.toRecord(p, 'citation', matchFn));

// 2) 保存：超限自动截断并可在返回值中检查
const entry = await ZoteroGraphRelations.saveForItem(item, {
  provider: 'openalex', seed, references, citations
});
if (entry.persisted === false) console.warn(ZoteroGraphRelations.lastError);
if (entry.truncated && entry.truncated.total > 0) {
  // 例如：数据源返回 引用 420 · 被引 30，每侧上限 300，已截断 120 条
  console.log(entry.totals, entry.truncated);
}
```

配置方式：设置 → Zotero Graph Links →「每侧保存记录上限：引用 / 被引」；或直接改偏好 `extensions.zotero-graph.maxRecordsPerType`（默认 300，范围 1–5000）。调大后需要重新「获取引用数据」才会保存更多记录。条目面板底栏会在 `truncated.total > 0` 时显示「数据源返回 引用 X · 被引 Y，每侧上限 N 条，已截断 M 条」；带 `truncated.limits` 时显示「上限 引用 A 条 · 被引 B 条」。

## 多副本：为什么写入必须合并

本文件会被加载两次——`bootstrap.js` 进插件作用域（条目面板），`content/graph.xhtml` 又 `loadSubScript(..., window)` 给每个弹窗一份。两份各有 `data`，早期整文件覆盖写会互相抹数据（见 [`../troubleshooting.md#k`](../troubleshooting.md#k)）。

现在的约束：

- **写入永远先读盘再合并**：`_merge(base, incoming)` 同 key 取 `updatedAt` 更新者；`removed` 时间戳不早于条目 `updatedAt` 时条目剔除；
- **同进程共用一个写队列**：`_sync()` 把队列挂在 `Zotero` 单例上，跨作用域可见；
- **写完广播**：`Services.obs` 主题 `zotero-graph:relations-changed`，其它副本失效后重读；
- **`init()` 合并而非替换**：读盘失败也不清空内存里可用的条目。


## 记录形状

内存中（`get(item)` / `data.items[key].records`）是展开后的完整形状，与旧版兼容并多一个 `localLibraryID`：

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
  "localLibraryID": 1,        // 命中条目所在库，供快照校验库归属
  "localConflicts": 2,        // 命中时的重复候选数，>1 时条目面板显示「重复候选 ×N」
  "localReason": "title+author/year",
  "mutual": false
}
```

磁盘上仅保留 `type/relation/direction/label/paperId/mutual/localLevel/localItemID/localLibraryID/localConflicts/localReason`，其余元数据从 `papers[paperId]` 展开。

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
