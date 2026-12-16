# ADR-0003：引用/施引落盘为 profile 下的单个 JSON，不写条目字段

- 状态：已采纳（2026-12）
- 相关：`modules/relations.js`、`modules/item-pane.js#fillReferences`

## 背景

条目窗口需要"零联网"浏览某条目的引用/施引数据，并要求每条记录标注类型（引用/施引）与关联关系；同一份数据还要给图谱窗口做本地兜底。

## 选项

| 选项 | 优点 | 缺点 |
|---|---|---|
| 写进条目字段（`extra` / 自定义字段） | 随条目同步、走 Zotero 同步 | 字段容量与格式限制；污染用户元数据；同步体积随引用数膨胀（单条最多 300+300 记录） |
| 自建 sqlite 表 | 查询灵活 | 需迁移与并发管理；Zotero 升级有破坏风险 |
| profile 下单个 JSON（`zotero-graph-relations.json`） | 实现最轻；可离线读；易备份/清理；与 Zotero 库解耦 | 不随 Zotero 同步；多设备不同步；整文件读写在极大库下有成本 |

## 决策

选 JSON 文件，`<ProfD>/zotero-graph-relations.json`，按 `"<libraryID>-<itemKey>"` 分桶，单侧上限 300 条，写盘串行化。

## 关键细节

- 键必须带 `libraryID`：同一 `itemKey` 可能存在于个人库与群组库。
- `records[]` 每条冗余存 `type/relation/direction/label`，界面不再自己推导方向——两个入口（面板/图谱）读同一字段，避免口径分叉。
- 写盘用 `_queue` 串行化：并发 `save()` 会互相截断文件。
- 读取失败（首次运行、文件损坏）从空结构开始，不抛错阻断 UI。
- 图谱窗口的本地兜底**只读不写**：防止网络失败时用空结果覆盖已有记录。

## 后果

- 多设备场景数据不共享；接受（当前定位单机工具）。
- 文件可能增长到几百 KB～数 MB，全量读写可接受；若未来上万条需改按条目分文件。
- 清数据 = 删该文件，不影响 Zotero 库，也不会误删缓存。

## 2026-12 增补：磁盘升级 v2（元数据去重）

- 背景：同一篇被引文献常出现在多个条目的引用/施引记录里，v1 每条记录都内嵌完整标题/作者/期刊/URL，大量重复；且超过单侧上限时静默截断，用户无从得知。
- 决策：磁盘格式升为 `version: 2`：新增 `papers` 表按 `paperId` 存一份元数据（多份冲突取 `updatedAt` 最新），`items[key].records` 只存局部字段（`type/relation/direction/label/paperId/mutual` 与本地匹配结果，含 `localLibraryID`、`localConflicts`）。内存视图仍展开为旧形状，消费方零改动。
- 迁移：读到 v1 文件照常读取；首次写盘覆盖前把原始文本备份到 `zotero-graph-relations.json.v1.bak`，备份失败则中止写入；合并/删除/多副本广播的语义不变。
- 截断：单侧上限可由 `extensions.zotero-graph.maxRecordsPerType` 配置（默认 300），条目记录 `totals`（返回总数）与 `truncated`（每侧丢弃数/上限），条目面板底栏显式提示。
- 兼容性：不支持旧版插件直接无缝降级读取 v2 文件；需要回退时用 `.v1.bak` 覆盖还原。
