# `modules/sync-merge.js` — `ZoteroGraphSyncMerge`

把已解码的**远端同步载荷合入本地 relations 条目**（纯函数，零 Zotero / 零 DOM / 零宿主依赖；单测 `tests/sync-merge.test.mjs`，vm 裸上下文加载 `sync-format.js` + 本文件）。

分工：`sync-format.js` 负责「笔记 ↔ 载荷」与胜负判定；本文件负责「远端赢了之后怎么改写本地」；写盘、广播、回声抑制、旧笔记清理由 [`sync.js`](sync.md) 编排。

相关：[ADR-0012](../adr/0012-cloud-sync-via-notes.md)、[`sync-format.md`](sync-format.md)。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `LOCAL_DEFAULTS` | `{ localLevel:'missing', localItemID:null, localLibraryID:null, localConflicts:0, localReason:'' }` | 本地没有匹配结果的记录（远端新增或本地从未匹配）的默认 `local*` 字段 |

## 接口

### `mergeRemoteEntry(localEntry, remoteDecoded, localPapers, opts)`

参数：

- `localEntry`：本地条目（`relations.data.items[localKey]`，内存展开形状或磁盘紧凑形状皆可）；没有传 `null`。
- `remoteDecoded`：`ZoteroGraphSyncFormat.decodeEntry()` 的返回值，**必须 `ok === true` 且 `payload` 为对象**，否则抛错 `远端条目未通过校验（decodeEntry 未返回 ok），不能合并`。
- `localPapers`：本地 `papers` 表或子集（`paperId → 元数据`），可省略（`null`）。
- `opts`：`{ localDeviceId, localSha }`——本地副本的修订信息（来自同步状态：上次上传/采纳的修订；本地未上传过可省略，按空串处理），用于同刻决胜与回声/内容一致判定。

判定顺序：

1. 本地存在时，用 `ZoteroGraphSyncFormat.mergeDecision(localRev, remoteRev)` 比胜负（`localRev = { updatedAt: localEntry.updatedAt || 0, deviceId: opts.localDeviceId || '', sha: opts.localSha || '', tombstone: false }`；`remoteRev = { updatedAt: payload.updatedAt || 0, deviceId: decoded.deviceId || '', sha: decoded.sha || '', tombstone: false }`）。本地胜 → `ignore`。
2. 远端胜但**内容实际一致**（把本地用同一个 `projectEntry` 投影成 JSON 原文，与 `payload` 的 `JSON.stringify` 逐字符比较相等）→ `noop`（兜住「本地还没记下上次同步的 sha/device」的重复写，避免无意义写盘、广播与来回回荡）。
3. 否则 `write`。

返回：

```js
{
  changed,   // 本地是否需要改写
  winner,    // 'local' | 'remote' | 'none'
  action,    // 'ignore'（本地胜）| 'noop'（远端胜但内容一致）| 'write'（写入 entry）
  entry,     // action='write' 时为合并后的新条目；否则为原 localEntry
  papers,    // 合并后该条目引用到的元数据（paperId → 元数据）；action≠'write' 时为空对象 {}
  stats      // { recordsTotal, recordsAdded, recordsKeptLocal, recordsDropped }；action≠'write' 时为 null
}
```

`write` 时的合并规则：

- **记录对齐**：按 `(type, paperId)` 作为键（同一键多次出现时按出现顺序加序号 `\0#2`…）；远端记录顺序决定输出顺序。
- **本地匹配字段保留**：同键本地记录存在的 `local*` 字段原样带到合并记录；本地没有则填 `LOCAL_DEFAULTS`（`localLevel='missing'`）。**远端记录里的 `local*` 一律不认**（防注入/防把别的设备的库内 ID 带进来）。
- **文献元数据**：每条记录展开成 relations 内存形状（`title/year/authors/venue/doi/citationCount/url`），逐字段回退链：**远端 `papers[paperId]` > 本地同键记录 > 本地 `papers` 表 > 默认值**（`title:'(untitled)'`、`year:null`、`authors:[]`、`venue:''`、`doi:''`、`citationCount:0`、`url:''`）。没有 `paperId` 的记录用远端记录自身内联元数据回退。
- **新记录**：本地没有对应键 → 加入，`local*` 用默认值（`localLevel='missing'`）。
- **远端删掉的记录**：远端是胜者，本地对应记录随条目一起消失（`stats.recordsDropped` 计数）。
- **字段顺序**：新条目键序与 `relations.saveForItem` 落盘形状一致：`updatedAt, provider, seed, counts, [totals], [truncated], records`（`totals/truncated` 仅远端载荷有时带上）。`papers` 返回值按合并后记录第一次出现的 `paperId` 收集每条记录的 `PAPER_FIELDS`。
- **未知字段透传**：远端记录里本模块不认识的额外非 `local*` 字段原样保留（前向兼容）；未知顶层字段不保留（只取上述固定字段）。
- **纯函数**：不修改入参（返回值均为新对象/深拷贝），重复合并幂等（二次合并返回 `ignore` 或 `noop`，重投影逐字符还原远端载荷）。

### `applyTombstone(localEntry, tombUpdatedAt)`

把远端墓碑合入本地条目。

- `tombUpdatedAt` 必须是非负有限数，否则抛错 `墓碑时间戳非法：…`。
- 本地没有该条目 → `{ changed:false, winner:'none', action:'ignore', removed:false, removedAt:null }`（没有可删的东西，不制造 `removed` 记录）。
- 本地存在时，用 `mergeDecision` 比较本地活条目（`{ updatedAt: localEntry.updatedAt || 0, deviceId:'', sha:'', tombstone:false }`）与墓碑（`{ updatedAt: tombUpdatedAt, deviceId:'', sha:'', tombstone:true }`）：本地条目更新 → `ignore`；否则（含同刻）→ `{ changed:true, winner:'remote', action:'delete', removed:true, removedAt: tombUpdatedAt }`。
- 调用方职责（编排层）：`action === 'delete'` 时删除本地条目、把 `relations.data.removed[localKey]` 置为 `max(removed, removedAt, localEntry.updatedAt)`（保证其它副本再写盘不会把旧条目搬回来）、记录同步状态里的墓碑并清理旧笔记。

## 依赖与报错

- 依赖 `ZoteroGraphSyncFormat`：缺失时 `mergeDecision` / `projectEntry` 调用前抛 `ZoteroGraphSyncFormat 未加载，无法判断合并胜者`（`_format()`）。
- `mergeRemoteEntry` 对未通过校验的远端解码结果直接拒绝，不做部分合并。

## 相关测试

`tests/sync-merge.test.mjs`（15 条）覆盖：无本地条目物化（`missing` 默认值 + 远端元数据）、远端更新保留本地 `local*`、旧远端忽略、同刻 `deviceId` 决胜与同修订判 `local`、内容一致 `noop`、`(type, paperId)` 对齐与重复键、旧记录缺字段默认、元数据回退链、远端 `local*` 防注入、未知字段透传、入参不变、二次合并幂等且重投影逐字符还原远端载荷、双端收敛、墓碑新删旧忽略、坏解码入参拒绝、缺依赖报错。
