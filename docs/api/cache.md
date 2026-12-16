# `modules/cache.js` — `ZoteroGraphCache`

性能用 TTL 缓存，存 API 响应与归一化邻域。

## 接口

| 方法 | 说明 |
|---|---|
| `init()` | 读 `cacheDays` pref 算 `ttlMs`（默认 14 天），从 `<ProfD>/zotero-graph-cache.json` 载入。**读盘只发生一次**（并发调用合流）：单例之后面板与窗口都会调它，重复读盘会用旧快照覆盖 `disk`，把另一侧刚写入、`save()` 还在飞的 key 弄丢 |
| `get(key)` | 命中返回 `value`；内存与磁盘取 `ts` 较新的一份判断，过期则从内存与磁盘同时删除并返回 `null` |
| `set(key, value)` | 写内存 + 磁盘并异步入队落盘（不阻塞） |
| `save()` | 串行写盘：在同进程共享写队列里执行「读盘 → `_merge(disk, local)` → 清过期 → 写盘」；失败只记日志不影响调用方 |
| `wrap(key, fn)` | 命中直接返回；未命中执行 `fn()` 并 `set` 结果；**同一 key 的并发调用共享一个在途 Promise**，失败后清掉在途记录可重试 |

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

## 并发安全（P1）

本模块可能被多个入口各持一份引用（条目面板 / 图谱窗口），`set()` 还是 fire-and-forget：

- **共享写队列**：`_sync()` 把队列挂在 `Zotero.__zoteroGraphCacheSync` 上，跨作用域可见；所有副本的写盘串行执行。
- **写前读盘合并**：`_write()` 先读当前磁盘文件，与本地 `this.disk` 按条目 `ts` 取较新者合并，再整文件写回，旧快照不会抹掉另一侧刚写的 key。
- **写盘时清过期**：合并后按 `ttlMs` 删除过期条目，不必等 `get()` 碰到才清理；`get()` 同时比较内存/磁盘的 `ts`，不会因内存里的旧条目误删磁盘上的新条目。
- **读盘异常保护**：只有「文件不存在」才当作空缓存继续写；其他读取错误（如权限/IO）直接中止本次写入，避免拿局部快照覆盖磁盘。
- **`wrap()` 在途去重**：`_pending` 按 key 保存进行中的 Promise，同一 key 并发请求只执行一次 `fn()`；完成后写入缓存，失败则清掉 `_pending` 以便重试。

典型场景：

```js
// 同一窗口/两个窗口同时请求同一邻域：只发一次网络请求
const [a, b] = await Promise.all([
  ZoteroGraphCache.wrap(key, () => fetchNeighborhood(key)),
  ZoteroGraphCache.wrap(key, () => fetchNeighborhood(key))
]);
```

## 边界

- 只缓存**可重建**的数据。用户数据（引用/施引记录）走 `relations.js`，不受 TTL 影响。
- `init()` 的幂等性是单例的前提之一，由 `tests/cache-init.test.mjs` 守着；并发写入/合并/清理/去重由 `tests/cache-concurrency.test.mjs` 守着；不要改回"每次 init 都重读"或"直接整文件覆盖"。
- 不做 LRU / 容量上限；`cacheDays` 调小是最直接的清理手段，写盘时也会自动剪掉过期条目。
- 清缓存 = 删除 `<ProfD>/zotero-graph-cache.json`，不影响 Zotero 库与 `zotero-graph-relations.json`。
