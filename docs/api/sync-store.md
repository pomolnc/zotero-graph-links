# `modules/sync-store.js` — `ZoteroGraphSyncStore`

云端同步的**存储层**：把同步载荷落到 Zotero 对象模型（专用分类、同步笔记）与 `<ProfD>` 状态文件，并把分类里的笔记扫描回结构化结果。只做 Zotero 读写与扫描，不做合并决策、不调度上传、**不调用 `Zotero.Sync.Runner`**。

相关：[ADR-0012](../adr/0012-cloud-sync-via-notes.md)、[`docs/specs/cloud-sync.md`](../specs/cloud-sync.md)、[`sync-format.md`](sync-format.md)、[`sync.md`](sync.md)、单测 `tests/sync-store.test.mjs`。

## 常量与模块状态

| 名称 | 值 | 说明 |
|---|---|---|
| `STATE_VERSION` | `1` | 状态文件 `version` |
| `STATE_FILE` | `'zotero-graph-sync-state.json'` | 位于 `<ProfD>/` 下 |
| `COLLECTION_NAME` | `'Zotero Graph Links · 同步数据（请勿删除）'` | 个人文库里的专用分类名（用户可见，勿改文案） |
| `state` | `null` 或状态对象 | `loadState()` 后缓存的状态；编排层直接读写 `state.entries / state.tombstones` |
| `_writeQueue` | `Promise` | 状态文件串行写队列 |

状态文件结构：

```json
{
  "version": 1,
  "deviceId": "zg-m5z7wtd-p5wd2zso",
  "userID": 3561009,
  "libraryID": 1,
  "collectionID": 279,
  "collectionKey": "S5ATPFEH",
  "entries": {
    "u:3561009:ABCD2345": {
      "rev": 1760000000000, "sha": "<64hex>", "deviceId": "zg-…", "total": 1,
      "noteIDs": [11229], "noteKeys": ["ABCD1234"],
      "updatedAt": 1760000000000, "writtenAt": 1760000001000
    }
  },
  "tombstones": {
    "u:3561009:OLDKEY00": {
      "rev": 1760000005000, "deviceId": "zg-…",
      "noteIDs": [11236], "noteKeys": ["EFGH5678"],
      "updatedAt": 1760000005000, "writtenAt": 1760000006000
    }
  },
  "lastSyncAt": 0, "lastScanAt": 0, "lastError": null
}
```

## 接口

### 本机定位

| 方法 | 说明 |
|---|---|
| `getLibraryID()` | `Zotero.Libraries.userLibraryID`；拿不到返回 `0` |
| `getUserID()` | `Zotero.Users.getCurrentUserID()`；未登录/无 API 返回 `null` |
| `statePath()` | `<ProfD>/zotero-graph-sync-state.json` 的绝对路径 |
| `makeDeviceId()` | 生成 `zg-<36进制时间戳>-<随机>`，符合 `sync-format` 的 `DEVICE_PATTERN` |
| `defaultState()` | 新状态：`version/deviceId` + `userID/libraryID/collectionID/collectionKey=null` + 空 `entries/tombstones` + `lastSyncAt/lastScanAt=0,lastError=null` |

### 状态文件

| 方法 | 说明 |
|---|---|
| `loadState()` | 读状态文件（并发调用共享缓存；`this.state` 已存在直接返回）。文件不存在/损坏/字段非法逐项回退 `defaultState()`：`deviceId` 非法则重新生成、`userID/libraryID/collectionID` 非正整数忽略、`collectionKey` 非空串才保留、`entries/tombstones` 须为普通对象、时间戳转数字、`lastError` 转字符串否则 `null`。**仅在文件不存在/解析失败时把新状态写回**（否则每次只读打开都落盘）；读取/解析失败不抛错。 |
| `saveState()` | 串行写状态文件（`version` 强制为 `STATE_VERSION`），返回 `Promise<boolean>`；序列化/写入失败返回 `false` 不抛错，失败原因写 `lastError`（由编排层提示）。 |

### 专用分类

| 方法 | 说明 |
|---|---|
| `ensureCollection()` | 确保个人文库的同步分类存在并同步到状态：① 按 `state.collectionKey` 查（用户改名也能找回）；② 按 `COLLECTION_NAME` 找存活分类；③ 都没有则 `new Zotero.Collection()` 设 `libraryID`/`name` 后 `saveTx()`。更新 `state.libraryID/collectionID/collectionKey` 并在变化时落盘。返回 `{ collection, created, recreated }`；`recreated = hadKnown && !foundByKey`（状态里原本记着分类但现在 key 找不到 → 被删/被清后重建，编排层据此全量重写）。无个人文库抛错 `无法定位 Zotero 个人文库，同步未启动`。 |
| `collectionID()` | 同步分类 id：优先 `state.collectionID`，否则按名字查存活分类；找不到返回 `null`（供总览/身份索引排除）。 |

### 分类笔记读取与扫描

| 方法 | 说明 |
|---|---|
| `listCollectionNotes(colID)` | 列出同步分类里的**存活**笔记（`deleted` 过滤、`isNote()` 过滤）。优先 `Zotero.DB.columnQueryAsync('SELECT itemID FROM collectionItems WHERE collectionID=?', [colID])` 再 `Zotero.Items.getAsync(ids)`（不依赖集合数据加载）；DB 不可用时退回 `col.reload(['childItems'])` + `getChildItems(true, false)`。无 `colID` 返回 `[]`。 |
| `scanCollection(colID)` | 扫描分类并分组。返回 `{ totalNotes, entries, tombstones, unknown, corrupt }`：<br>• `totalNotes`：扫描到的存活笔记数；<br>• `entries[key] = { key, revisions: [{ updatedAt, deviceId, sha, total, noteIDs, noteKeys, decoded }] }`——条目分片按 `sha\|deviceId\|updatedAt\|total` 归为一次修订，`decodeEntry` 逐修订校验；`noteIDs/noteKeys` 按 `part` 排序；**校验失败的修订仍留在 `revisions` 里**（`decoded.ok=false`）；<br>• `tombstones[key] = [{ noteID, noteKey, updatedAt, deviceId }]`，按 `(updatedAt, deviceId)` 升序；<br>• `unknown`：`parseNote` 返回 `null` 的存活笔记数（普通笔记/未知格式，**不改不删**）；<br>• `corrupt`：`[{ key, noteIDs, noteKeys, errors }]`，每次校验失败修订一项（编排层据此清理旧笔记时避开这些 id）。<br>重复 `note.key` 只算一次；`getNote()` 读失败的单条跳过。 |

### 笔记写入

| 方法 | 说明 |
|---|---|
| `createNote(html, colID)` | 新建一条 note 条目：`libraryID = 个人文库`，`setNote(html)`，`setCollections([colID])`，`saveTx()`，返回 `Zotero.Item`。只新建不修改旧笔记。保存后**不调用 `Runner.sync()`**（交给 Zotero 保存后的自动同步）。无个人文库抛错。 |
| `createNotes(htmls, colID)` | 依次 `createNote`；中途失败把已创建的笔记 `trashNotes` 回滚后**重新抛错**（不留半截修订）。返回创建的 `Zotero.Item[]`。 |
| `trashNotes(ids)` | 把若干笔记移入回收站：先过滤不存在的/已删除的/重复的 id；优先 `Zotero.Items.trashTx(alive)`，否则逐个 `deleted = true; saveTx()`。返回实际移入数量；失败记 debug 后抛错。 |
| `noteRefs(notes)` | 轻量引用 `[{ id, key }]`（不把 `Zotero.Item` 存进状态或返回给界面）。 |

## 设计约束

- **只增不改**：写路径只有 `createNote/createNotes` 与 `trashNotes`，不存在原地修改已有笔记的方法（避免两台设备同时改同一条笔记触发 Zotero 对象级冲突）。
- **只支持个人文库**：`createNote` / 状态文件都写 `Zotero.Libraries.userLibraryID`；群组库条目不进入同步。
- **不依赖全局同步状态**：不读 `Zotero.Sync`、不调用 `Runner.sync()`；是否已上传由同步状态文件与扫描结果判断（见 `docs/troubleshooting.md` §O）。
- **调用时取宿主**：所有 `Zotero.*` / `Services.*` 都在方法体内访问，模块加载阶段不触碰宿主（可在 `node:vm` 桩上下文测试；桩见 `tests/helpers/sync-harness.mjs`）。
- 依赖 `ZoteroGraphSyncFormat`（`parseNote/decodeEntry/isValidDeviceId`），缺失时抛 `ZoteroGraphSyncFormat 未加载，同步存储无法编码笔记`。

## 相关测试

`tests/sync-store.test.mjs`（7 条）：`deviceId` 持久化、状态文件损坏回退默认、`ensureCollection` 首次创建/按 key 复用/被删后重建/按名字复用、`scanCollection` 修订与分片归组/未知与校验失败/回收站过滤、墓碑归组、状态文件写入。
