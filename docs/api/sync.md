# `modules/sync.js` — `ZoteroGraphSync`

云端同步的**编排层**：生命周期、本地改动防抖上传、`Zotero.Notifier` 拉取、`syncNow()` 串行主流程、远端合并落盘与广播、回声抑制、状态查询与订阅。依赖 `sync-format.js`、`sync-merge.js`、`sync-store.js`、`relations.js`（由 `bootstrap.js` 按序加载并 `publish` 到 `Zotero.__zoteroGraph.modules.sync`）。

相关：[ADR-0012](../adr/0012-cloud-sync-via-notes.md)、[`docs/specs/cloud-sync.md`](../specs/cloud-sync.md)、[`sync-format.md`](sync-format.md)、[`sync-merge.md`](sync-merge.md)、[`sync-store.md`](sync-store.md)。

## 常量与偏好

| 名称 | 默认/值 | 说明 |
|---|---|---|
| `PREF_ENABLED` | `extensions.zotero-graph.syncEnabled`（默认 `false`） | 同步总开关（`prefs.js`） |
| `PREF_DEBOUNCE` | `extensions.zotero-graph.syncDebounceMs`（默认 `1500`） | 本地写入后防抖毫秒数；`debounceMs()` 读取并夹在 0–60000，非法回落 `DEBOUNCE_MS` |
| `DEBOUNCE_MS` | `1500` | 本地写入防抖默认值 |
| `PULL_DEBOUNCE_MS` | `800` | `Notifier` 触发拉取的防抖 |
| `BATCH_SIZE` | `30` | 上传分批：每批落盘状态 + 广播 + 让出主线程 |
| `NOTIFY_TOPIC` | `'zotero-graph:sync-status'` | `Services.obs` 状态变更通知主题 |
| `STORE_ID` | `'zoterograph-sync'` | `Zotero.Notifier.registerObserver` 的 observer id |

## 生命周期

| 方法 | 说明 |
|---|---|
| `init(opts)` | 幂等（并发共享 `_initPromise`）。`_init`：`store.loadState()` → `relations.init()` → `_rememberNoteIDs()` → 读 `PREF_ENABLED`。关闭：`enabled=false,state='disabled'` 并广播；开启：`_startEnabled({ autoStart: !!opts.autoStart })`（校验账号、写 `userID/libraryID`、注册观察者、`ensureCollection`、保存状态、`state='idle'`、清 error、广播、后台 `_kickSync()` 跑一轮）。**不 reject**：失败写入 `state='error'` 与 `error` 文案，回滚开关偏好并返回状态。`opts.autoStart` 目前仅用于标记来源；开启后总会后台跑一轮。 |
| `enable()` | 打开开关。同步模块未加载抛错；尚未 init 时先 `init({autoStart:false})`；已启用直接返回状态。流程：`Prefs.set(syncEnabled,true)` → `_startEnabled` → 返回 `getStatus()`。失败回滚：`enabled=false`、清定时器/观察者/脏集合、偏好置回 `false`、`state='disabled'`、`error=message`、广播并**抛出原错误**（设置页直接展示 `message`）。常见错误：`未登录 Zotero 账号：请先在 Zotero 设置里登录并开启数据同步，再启用云端同步`、`无法定位 Zotero 个人文库，云端同步未启动`、`Zotero 账号已更换（原 …, 当前 …）…`。 |
| `disable()` | 关闭开关：停定时器、退订观察者、清脏集合与待处理计数、偏好置 `false`、`state='disabled'`、`error=null`、progress 归零、广播；**不删除专用分类与同步笔记**（回退不删数据）。返回状态。 |
| `shutdown()` | 插件卸载/退出时收尾：清定时器、退订观察者、`enabled=false`；**不改偏好**（下次启动仍按 `syncEnabled` 恢复）。`bootstrap.shutdown` → `ZoteroGraph.shutdownSync()` 调用。 |

`_validateAccount()`：`store.getUserID()` 为空抛未登录；`store.getLibraryID()` 为空抛无法定位个人文库；`state.userID` 已存在且不等于当前 userID 抛账号已更换（避免两个账号混写）。返回 `{ userID, libID, state }`。

## 触发与防抖

| 入口 | 行为 |
|---|---|
| `onLocalChange(localKey, deleted)` | 由 `relations.js` 在 `saveForItem` / `markMatched` / `removeForItem` **写盘成功后**调用（`_notifySync`，未加载/未启用静默）。仅当启用且不在 `_applyingRemote` 时生效；拆 `localKey` 为 `<libraryID>-<itemKey>`，**只处理个人文库**（`libraryID === store.getLibraryID()`）；用 `F.makeKey('u', userID, itemKey)` 入 `_dirtyKeys`，`pending.entries = max(pending.entries, dirty.size)`，广播，`_schedule(debounceMs(), 'upload')`。`deleted` 参数不参与分支——新增/修改/删除都由 `_buildPlan` 依据 `relations.data.items` 与 `removed` 统一判定；保留参数是为调用语义清晰。 |
| `_onNotify(event, type, ids, extraData)` | `Notifier` 观察者（只注册 `['item']`）。仅当启用、非 `_applyingRemote`、`type === 'item'`、事件为 `add/modify/trash/delete`、状态里有 `collectionID` 时处理：`trash/delete` 先看 id 是否在 `_knownNoteIDs`（上次记录的同步笔记 id 集合）；其余（或未命中时）取 `Zotero.Items.get(id)`，须是 note 且 `getCollections()` 含同步分类 id 才算命中。命中 → `_schedule(PULL_DEBOUNCE_MS, 'pull')`。普通笔记/别的分类事件不触发。 |
| `_schedule(ms, kind)` | 单一定时器：新触发会清掉旧定时器（上传与拉取共用，后到者重排），到点调用 `syncNow({ trigger: kind })`，失败 `_setError`。未启用直接返回。 |

## `syncNow(opts)` 主流程

关闭状态调用 → 立即 `{ ok:false, reason:'disabled', status }`。所有调用（防抖定时器、手动「立即同步」、启动、`enable` 后台）通过 `_queue` **串行排队**，不会交错写同一批笔记。成功返回 `{ ok:true, uploaded, tombstones, merged, status }`；失败不抛，`_setError` 后返回 `{ ok:false, error, status }`（同时写状态文件 `lastError`）。

`_syncNowRun(opts)` 步骤：

1. `_clearTimer()`；`_validateAccount()`；`await relations.init()`；`store.ensureCollection()`；`store.scanCollection(col.id)`；`_rememberNoteIDs()`。
2. `_pullScan(scan, { userID, colID })` 拉取合并（见下）。
3. `_buildPlan(scan, { userID, colID })` 基于拉取后的本地视图与状态计算上传计划。
4. `_pending = { entries: plan.entries.length, tombstones: plan.tombstones.length }`。计划为空 → 写 `lastSyncAt/lastScanAt=Date.now(), lastError=null` 落盘 → progress 归零、`state='idle'`、广播 → 返回 `{ ok:true, uploaded:0, tombstones:0, merged: merged.count, status }`。
5. 有任务 → `state='uploading'`、progress `{done:0,total}`、广播；先逐条 `_uploadEntry`（可带 `enabled` 中途被关闭则 `break`），再逐条 `_uploadTombstone`；每完成 `BATCH_SIZE` 条 flush 状态（`libraryID/userID/lastError=null/rememberNoteIDs/saveState`）、广播并 `_yield()`（`setTimeout 0` 让出主线程）。
6. `finally`：写 `libraryID/lastSyncAt/lastScanAt=Date.now()/lastError=null` 落盘；若启用且所有计划条目/墓碑都已处理则 `_pending` 清零；progress 归零；非 error 状态回到 `idle`；广播。

### `_buildPlan(scan, ctx)`（不写盘）

- 维护 `liveNoteKeys`：本次扫描所有条目修订与墓碑的 noteKeys；`liveValid(rec)` = 状态记录有非空 `noteKeys` 且**全部仍存活**。
- 条目：遍历 `relations.data.items` 的个人文库键 → `F.makeKey('u', userID, itemKey)` → `_projectEntryForSync(entry)` 得到 `{ payload, sha }`（`sha = sha256Hex(JSON.stringify(payload))`，与上传/合并同一口径）。若状态 `entries[pkey]` 的 `rev === payload.updatedAt`、`sha` 相等且 `liveValid` → 视为已同步；否则进计划：`reason = !st ? 'new' : (!liveValid(st) ? 'missing-notes' : 'changed')`（分类/笔记被删后自动补写）。
- 墓碑：遍历 `relations.data.removed` 个人文库键，`ts > 0`；若本地仍有同键条目且 `updatedAt >= ts` 跳过；状态 `tombstones[pkey]` 满足 `rev >= ts && liveValid` → 已覆盖，否则进计划 `{ key, localKey, removedAt }`。

### `_pullScan(scan, ctx)`（远端合并）

对扫描中出现的每个可移植键（仅 `u:<当前 userID>:<itemKey>`，群组键跳过），计算本地键 `<libraryID>-<itemKey>`、本地条目、`removed` 时间戳与状态记录：

- 选出最佳远端条目修订（`decoded.ok` 必须为 `true`）与最佳墓碑（各自用 `F.mergeDecision` 两两比较，`rev` 对象 `{updatedAt, deviceId, sha, tombstone}`）；条目与墓碑再按 `mergeDecision` 决胜（同刻墓碑胜）。
- **本地删除墓碑保护**：本地无条目但有 `removed`，且本地墓碑副本（`{updatedAt: removedAt, deviceId: stateTomb.deviceId}`）胜过远端 → 忽略远端（旧数据不复活）。
- **远端墓碑**：`M.applyTombstone(localEntry, bestTomb.updatedAt)`：`delete` → 删 `rel.data.items[localKey]`、`rel.data.removed[localKey] = max(removed, removedAt, localEntry.updatedAt)`、`state.tombstones[pkey] = {rev, deviceId, noteIDs, noteKeys, updatedAt, writtenAt}`、删 `state.entries[pkey]`、清理同键旧笔记（保留该墓碑笔记）；本地本来没有条目 → 采纳墓碑状态并清多余旧修订；本地条目更新 → 忽略（上传计划会写新条目修订退墓碑）。
- **远端条目**：`M.mergeRemoteEntry(localEntry, bestEntry.decoded, null, localOpts)`。`localOpts` 反映本地副本的真实修订：若本地条目与状态 `entries[pkey]` 是同一修订（`stateEntry.rev === localEntry.updatedAt && stateEntry.sha`）→ `{ localDeviceId: stateEntry.deviceId, localSha: stateEntry.sha }`；若本地还有未上传的新改动（`updatedAt` 与状态不一致）→ `{ localDeviceId: state.deviceId, localSha: _projectEntryForSync(localEntry).sha }`（**同刻决胜使用本机 deviceId 与实际内容 sha**，而不是上次上传者）。结果：
  - `write`：`rel.data.items[localKey] = res.entry`，清 `removed[key]`，采纳 `state.entries[pkey]`（`rev/sha/deviceId/total/noteIDs/noteKeys`），删 `state.tombstones[pkey]`，清旧笔记但保留保留的修订 `bestEntry.noteIDs`；
  - `noop`：内容一致，仅采纳状态并清同键旧笔记；
  - `ignore`：本地胜；若状态记录正对应本地条目（已上传过）则清掉远端旧修订/旧墓碑，否则留给上传计划处理。
- **损坏笔记保护**：本次 `scan.corrupt` 中的 `noteIDs` 全部跳过清理（不覆盖不删）；`_status.corruptCount = corrupt.length`、`unknownNotes = scan.unknown || 0`；有损坏时 `warning = '有 N 条同步笔记校验失败，已忽略（可能是同步笔记被手工改过）'`。
- 有变更时：置 `_applyingRemote = true` → `await relations.save()`（失败抛 `合并远端改动后写入本地失败：…`）→ `finally` 复位；随后 `store.trashNotes([...toTrash])`（失败记 debug 后抛）；更新 `state.lastScanAt` 并 `saveState()`；有变更则 `_notify()`。返回 `{ changed, count }`。

### 上传（`_uploadEntry` / `_uploadTombstone`）

| 方法 | 说明 |
|---|---|
| `_uploadEntry(item, scan, colID)` | `F.encodeEntry({ key, deviceId: state.deviceId, payload }, { chunk: F.CHUNK })` → 收集 stale（状态旧条目/旧墓碑的 noteIDs + 本次扫描同键所有修订/墓碑的 noteIDs，**跳过 corrupt**）→ `store.createNotes(enc.notes, colID)` **先建新修订** → 从 stale 去掉新建 id → `_setEntriesState(pkey, { rev, sha, deviceId, total, noteIDs, noteKeys, updatedAt, writtenAt })`（并删 `state.tombstones[pkey]`）→ `store.trashNotes(stale)`（失败只记 debug，下次扫描会再清）→ 从 `_dirtyKeys` 删除 pkey。返回状态记录。 |
| `_uploadTombstone(item, scan, colID)` | `F.encodeTombstone(pkey, removedAt, state.deviceId)` → `store.createNote(html, colID)` → 收集 stale（同上，跳过 corrupt）→ `state.tombstones[pkey] = { rev, deviceId, noteIDs, noteKeys, updatedAt, writtenAt }`、删 `state.entries[pkey]`、`_rememberNoteIDs()` → `trashNotes(stale)` → 删 dirty。返回状态记录。 |

先建后删保证远端任何时刻至少有一版可用；旧修订进入回收站由 Zotero 回收站策略回收。

## 状态查询与订阅

| 方法 | 说明 |
|---|---|
| `getStatus()` | 给界面用的便宜快照（只读缓存与状态文件，不重新投影全量）：`{ enabled, state, error, warning, userID, deviceId, collectionName, collectionID, collectionKey, localEntries, syncedEntries, tombstoneEntries, pendingUpload, pendingDelete, progress:{done,total}, corruptCount, unknownNotes, lastSyncAt, lastScanAt }`。`state` 当前实际取值：`disabled / idle / uploading / error`（上传阶段置 `uploading`，`error` 由 `_setError` 置；设置页已保留 `pulling` 文案分支，等未来拉取阶段单独标状态时使用）。`localEntries` 为个人文库关系条目数；`syncedEntries`/`tombstoneEntries` 为状态文件键数；`pendingUpload`/`pendingDelete` 为待处理数量。 |
| `getEntryStatus(localKey)` | 单条只读状态：`{ enabled, state, label }`（`synced`/`pending` 带 `rev`）。未启用 → `disabled`；非个人文库键 → `unsupported`；无本地条目或键非法 → `none`；状态 `entries[pkey]` 的 `rev === entry.updatedAt && sha` → `synced`，否则 `pending`。供条目面板页脚显示「云端同步：此条已上传 / 待上传」。 |
| `getSyncCollectionID()` | 同步分类 id：优先 `store.state.collectionID`，否则按 `COLLECTION_NAME` 在个人文库查存活分类；无则 `null`。`overview.js` / `identity.js` 用它做防御性排除。 |
| `subscribe(fn)` | 订阅状态变化，返回取消订阅函数；`unsubscribe(fn)` 移除；`_notify()` 依次调用监听器（传 `getStatus()`，监听器抛错被吞）并通过 `Services.obs.notifyObservers(null, 'zotero-graph:sync-status', '')` 广播。设置页、图谱徽标用它刷新。 |

## 与其它模块的接线

| 位置 | 接线 |
|---|---|
| `modules/relations.js` | `saveForItem` / `markMatched` / `removeForItem` 写盘成功后 `_notifySync(key, deleted)` → 若 `ZoteroGraphSync` 已加载则 `onLocalChange(key, deleted)`；未加载/关闭时静默。 |
| `bootstrap.js` | 加载 `sync-format / sync-merge / sync-store / sync` 并 `publish`；`shutdown` 先调 `ZoteroGraph.shutdownSync()`。 |
| `main.js` | `init` 末尾 `initSync()` → `ZoteroGraphSync.init({ autoStart: true }).then(log)`；`shutdownSync()` → `shutdown()`。 |
| `content/preferences.js` | 从 `Zotero.__zoteroGraph.modules.sync` 取单例：开关调 `enable()/disable()`、「立即同步」调 `syncNow({trigger:'ui'})`、`subscribe(render)` 刷新状态/进度/提示。 |
| `content/graph.js` | `initSyncBadge()` 订阅状态渲染工具栏 `#syncBadge`（未启用隐藏；空闲/待上传/上传中/合并中/出错文案）。 |
| `modules/item-pane.js` | `syncFootnote(item)` 调 `getEntryStatus(localKey)` 在栏目页脚只读显示已上传/待上传。 |
| `modules/overview.js` / `identity.js` | `isSyncExcluded(item)` 排除同步分类里的笔记，避免同步数据进入总览与身份索引。 |

## 硬规矩（改代码前必读）

1. **不调用 `Zotero.Sync.Runner.sync()`**：本机文件同步（WebDAV）故障会卡住 Runner 队列，写路径只保存对象，交给 Zotero 自动同步；同步结果看条目/扫描/状态文件（`docs/troubleshooting.md` §O）。
2. **只增不改**：更新先建新修订笔记再退旧；不原地改旧笔记。
3. **回声抑制**：合并落盘期间 `_applyingRemote` 阻止 `relations` 再触发上传；`_onNotify` 同样忽略；即使无标记，状态里的 `(rev, sha, deviceId, noteKeys)` 也会让自回声在 `_pullScan` 判 `ignore/noop`。
4. **未知/损坏笔记不动不删**：只记 `unknownNotes`/`corruptCount`/`warning`，所有 stale 清理跳过 `_corruptNoteIDs(scan)`。
5. **群组库 v1 不同步**：只处理 `u:<userID>:<itemKey>` 且 `libraryID === userLibraryID`；账号更换拒绝同步。
6. **默认关闭**：`syncEnabled=false`；开启失败必须回滚偏好。

## 相关测试

- `tests/sync-orchestrator.test.mjs`（11 条）：首次全量上传、自回声判 `noop`、远端更新合并保留 `local*`/新记录 `missing`/退旧修订、本地修改上传与删除墓碑、远端墓碑删本地/旧墓碑忽略、同步笔记被删后补写、校验失败笔记不覆盖不删除并记 warning、群组库不参与/停用、账号更换拒绝、Notifier 事件过滤与防抖拉取、防抖自动推送。
- `tests/sync-dual-device.test.mjs`（6 条）：两台设备（独立 profile/状态/Notifier、共享云端笔记仓库）的首次加入、远端更新合并、并发同条目 `updatedAt` 决胜、同毫秒 `deviceId` 字典序决胜、双向删除墓碑、离线恢复收敛。
- `tests/sync-exclusion.test.mjs`（4 条）：总览/身份索引排除、无同步模块不误伤、设置页默认与控件守护。
