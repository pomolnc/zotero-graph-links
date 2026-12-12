# `modules/cache.js` — `ZoteroGraphCache`

性能用 TTL 缓存，存 API 响应与归一化邻域。

## 接口

| 方法 | 说明 |
|---|---|
| `init()` | 读 `cacheDays` pref 算 `ttlMs`（默认 14 天），从 `<ProfD>/zotero-graph-cache.json` 载入。**读盘只发生一次**（并发调用合流）：单例之后面板与窗口都会调它，重复读盘会用旧快照覆盖 `disk`，把另一侧刚写入、`save()` 还在飞的 key 弄丢 |
| `get(key)` | 命中返回 `value`；过期则从内存与磁盘同时删除并返回 `null` |
| `set(key, value)` | 写内存 + 磁盘，异步落盘（不阻塞） |
| `save()` | `Zotero.File.putContentsAsync`，失败只记日志 |
| `wrap(key, fn)` | 命中直接返回；未命中执行 `fn()` 并 `set` 结果 |

## key 约定

| key | 写入方 | 内容 |
|---|---|---|
| `oa:seed:doi:<doi>` | `openalex.resolveSeed` | 归一化种子 |
| `oa:seed:title:<lowercase title>` | 同上 | 归一化种子（含 `alternatives`） |
| `oa:raw:v2:<seedId>` | `openalex.loadRaw` | `{seedId, seedPaper, seedRefs, refPapers, citePapers}` |
| S2 邻域 key | `semantic-scholar.loadNeighborhood` | 序列化邻域 |

规则：

1. **key 必须带数据源前缀**（`oa:` / `s2:`），两个源的 ID 体系不同，混用会命中错误缓存。
2. **结构变更升版本号**（`v2` → `v3`）。`get()` 只按 TTL 判失效，不会识别旧结构，读到旧结构会在下游崩。
3. 缓存值是 JSON 化的：`Set` 必须序列化成数组，读取时由各模块 `deserialize*()` 还原。

## 边界

- 只缓存**可重建**的数据。用户数据（引用/施引记录）走 `relations.js`，不受 TTL 影响。
- `init()` 的幂等性是单例的前提之一，由 `tests/cache-init.test.mjs` 守着；不要改回"每次 init 都重读"。
- 不做 LRU / 容量上限；`cacheDays` 调小是最直接的清理手段。
- 清缓存 = 删除 `<ProfD>/zotero-graph-cache.json`，不影响 Zotero 库与 `zotero-graph-relations.json`。
