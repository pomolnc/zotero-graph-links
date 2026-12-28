# 云端同步规格（调研 · 可行性验证 · 实施计划）

> 状态：**阶段 1–5 已完成（2026-12-27，377/377）；剩余仅「两台真实机器经 Zotero 服务器互相同步」实测未覆盖**。本文件记录调研结论、真机与真实数据验证结果、分阶段实施计划；生产模块在 `modules/sync-format.js`、`modules/sync-merge.js`、`modules/sync-store.js`、`modules/sync.js`（单测 `tests/sync-{format,merge,store,orchestrator,exclusion,dual-device,retry,fault-injection}.test.mjs` + `tests/helpers/sync-harness.mjs`），已在 `bootstrap.js` 加载并接入设置页/图谱窗口/条目面板；文档见 [ADR-0012](../adr/0012-cloud-sync-via-notes.md) 与 `docs/api/{sync-format,sync-merge,sync-store,sync}.md`；原型与真机探针在 `scripts/spikes/cloud-sync/`。
> 分支：`spike/cloud-sync-feasibility`（2026-12-28 已合入 `main`）。验证环境：Zotero 10.0.8（Windows），账号 `pomolnc`（userID `3561009`），我的文库，667 条已保存关系。

## 1. 结论摘要

- 官方能用来同步**插件自定义数据**的通道只有一条：把数据塞进 Zotero 自己会同步的对象——**个人文库里的独立笔记**，交给 **Zotero 数据同步（Data Sync）** 上传/下发。没有插件 KV、没有自定义对象类型、插件也读不到 `ProfD` 下别的设备。
- 需要跨设备同步的只有 `zotero-graph-relations.json` 里的「条目 → 引用/被引记录 + 文献元数据」；本地字段（`local*`）、匹配缓存、TTL 缓存、偏好都不该跨设备。
- 推荐形态：个人文库下一个**专用分类**，每条关系对应 1~N 条**只增不改的修订笔记**（`zgl-sync/1` 载荷，base64 JSON + sha256 + 分片，单片 ≤100,000 字符），删除用墓碑笔记；拉取靠 `Zotero.Notifier` 监听条目事件；合并按条目 `updatedAt` 新者胜、同刻墓碑优先、再按 `deviceId`/`sha` 字典序决胜。
- 可行性验证全部通过：真机 3 条笔记（含 100,000 字符分片）创建→上传→修改→回收站→清空全链路无错误；100,307 字符笔记经 Web API GET 回读**逐字符一致**；真实 667 条投影成 695 条笔记（639 单分片 + 28 条两分片），往返 667/667，纯 JS 校验和与 `node:crypto` 667/667 一致。
- 环境发现：本机 WebDAV 文件同步不可达（NAS 返回 403）时启动同步会长期停在「正在同步文件」，数据同步阶段已完成但 `Runner.sync()` 会被排队堵住。**同步写路径不能等 `Runner.sync()`**，要靠 Zotero 自己的自动同步（保存后约 3 秒）与 `Notifier` 观察结果。

## 2. 调研：官方同步机制与限制

| 机制 | 能否承载插件数据 | 范围 | 关键限制 |
|---|---|---|---|
| 数据同步（Data Sync） | **可以**（借道独立笔记） | 个人库 + 群组库的条目、笔记、分类、标签、批注、附件元数据；免费不限量 | 只认 Zotero 对象模型，无插件自定义类型；同一对象两端同时改会弹对象级冲突窗口；单笔记字段硬上限 250,000 字符 |
| 文件同步（File Sync） | 不适合 | 附件文件本体（Zotero Storage 免费 300MB；WebDAV 仅个人库） | 只同步挂载在条目上的附件文件；本机 WebDAV 当前不可达；与数据同步是两条独立管线 |
| Web API v3 | 可作旁路（如服务端回执校验） | 用 API Key 读写库内对象；条件写 `If-Unmodified-Since-Version`，冲突返回 412/428 | 需要用户自己的 API Key；插件不能凭空拿到（本次验证用 `Zotero.Sync.Data.Local.getAPIKey()` 只做读回校验） |
| 本地 API（`localAPI`） | 否 | 本机 HTTP，仅本机；默认关闭 | 5000 端口跨设备不可达，只适合本机脚本 |
| WorkBuddy 云服务（数据库/对象存储） | 否 | 通用 BaaS | 需发布到 HTTPS 源、依赖登录态与 Origin 校验，`chrome://` 插件沙箱无法满足；且把用户文献数据放到第三方后端，与「用 Zotero 官方同步」诉求不符 |

数据范围结论：

- **要同步**：`relations.items`（`updatedAt/provider/seed/counts/records`）、记录引用到的 `papers` 元数据、`removed` 墓碑。
- **不同步**：`records[]` 的 `localLevel/localItemID/localLibraryID/localConflicts/localReason`（各设备各自匹配，当前数据共 194,001 个字段）；`zotero-graph-match-cache.json`（可由索引重建）；`zotero-graph-cache.json`（TTL 网络缓存）；`prefs.js`（含 API Key，绝不外传）；同步状态文件（本机）。
- **可移植键**：本地键 `<libraryID>-<itemKey>` → 同步键 `u:<userID>:<itemKey>`（个人库）。群组库条目 v1 暂不同步（需另定 `g:<groupID>:<itemKey>` 映射与验证）。

## 3. 推荐接入方式（设计）

```
relations.json (v2，本地真相)
   │  projectEntry：剥 local*，附带记录引用到的 papers 子集
   ▼
载荷 JSON ──utf8/base64──▶ 分片 ≤100,000 字符 ──▶ 每条一片一条独立笔记（zgl-sync/1）
   │  sha256(JSON)
   ▼
专用分类「Zotero Graph Links · 同步数据（请勿删除）」 ──▶ Zotero 数据同步（自动，上传/下发）
   ▲
   └── Notifier 监听 item 事件 + 扫描该分类笔记 ──▶ 校验/拼装/合并 ──▶ reMerge 回 relations.json ──▶ 广播 zotero-graph:relations-changed
```

- **笔记格式（v1）**：首行 `<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="u:…:KEY" data-zgl-rev="<updatedAt ms>" data-zgl-device="…" data-zgl-sha="<64hex>" data-zgl-part="i/n">ZGL 同步数据 · <key> · i/n</div>`，第二行 `<pre data-zgl-part="i">BASE64</pre>`；base64 只含 `[A-Za-z0-9+/=]`，放进 `<pre>` 不会被 HTML 改写（真机 100,307 字符逐字符一致）。首行文本即 Zotero 列表里显示的标题，用户可辨认。墓碑为 `data-zgl-kind="tomb"` 的单 div 笔记，无 `<pre>`。
- **载荷 JSON（投影形状）**：`{ v: 1, updatedAt, provider, seed, counts, [totals], [truncated], records, papers }`。`records` 只保留非 `local*` 的紧凑字段（`type/relation/direction/label/paperId/mutual/…`，文献元数据不留在记录里），`papers` 是该条目记录引用到的元数据（只取 `title/year/authors/venue/doi/citationCount/url`）。字段顺序固定；无论入参是 relations 磁盘紧凑形状还是内存展开形状，投影出的 JSON 逐字符一致（sha 才能跨设备比较、做回声判定）。`totals`/`truncated` 存在才写（可行性验证原型漏了这两个字段，合到另一台设备会丢「已截断 N 条」提示，生产模块已补，见 §4.4）。
- **只增不改的修订**：条目更新时新建一条（或 n 条）新修订笔记并删除旧修订，**不原地改旧笔记**。原因：两端同时改同一条笔记会触发 Zotero 对象级冲突弹窗（用户不该为内部数据做选择）；新建/删除是不同 key，不会冲突，应用层再按条目合并。真机已验证原地修改也能干净同步（版本 87980→87981），但产品采用只增不改。
- **合并**：按条目比较 `(updatedAt, tombstone, deviceId, sha)`——`updatedAt` 大者胜；同刻墓碑胜活条目；再按 `deviceId`、`sha` 字典序大者胜；对参数顺序对称，两台设备必选出同一赢家（原型已随机遍历验证）。远端载荷合入本地时：`records` 按 `(type, paperId)` 对齐，远端不带 `local*`，本地已有记录的 `local*` 保留、新记录先置 `missing` 等下次匹配；`papers` 以并集写入；`updatedAt` 取胜者。
- **写入路径**：relations 保存 / `markMatched` / 删除后标脏条目 → 防抖（约 1.5–2s）→ 事务内新建修订笔记 + 退旧修订 → 交给 Zotero 自动同步。**不调用 `Zotero.Sync.Runner.sync()`**；状态以条目的 `version/synced` 与 `Notifier` 事件为准。回写合并时用最近一次远端 `sha` 抑制回声（避免自己写的修订又被当远端改写）。
- **拉取路径**：`Zotero.Notifier.registerObserver(observer, ['item'])`，只处理属于同步分类的笔记（add/modify/delete/trash；远端写库/删除由同步引擎以 `skipAutoSync: true` 触发，真机已捕获到该标志）；防抖后扫描分类内笔记 → `parseNote` 分组 → `decodeEntry`（sha 校验）→ 合并 → 落盘 → 广播 `zotero-graph:relations-changed`。用户手工编辑同步笔记导致校验失败时忽略该条并提示，不覆盖用户文本。
- **首次启用**：本地 667 条 → 695 条笔记（约 23.8M 字符、≈22.7 MiB），分批创建并显示进度；之后增量。
- **兼容与回退**：`relations.json` 格式不变（仍 v2），同步层是纯投影；旧版插件/未启用设备看到的就是普通笔记；停用保留笔记不动，或删分类 + 状态文件即回退；未知 `v`/`kind` 的笔记一律不动。分类被误删时按本地 `relations` + `removed` 重建（会重新上传全量）。

## 4. 可行性验证（2026-12-27）

### 4.1 材料

| 材料 | 位置 | 用途 |
|---|---|---|
| 格式/分片/合并原型（存档） | `scripts/spikes/cloud-sync/proto.js` | 可行性验证期间的纯 JS 原型，已被 `modules/sync-format.js` 取代，留作验证存档 |
| 真实数据体检 | `scripts/spikes/cloud-sync/analyze.mjs` | 读真实 `zotero-graph-relations.json`（只读）；阶段 2 起在 `node:vm` 裸上下文加载生产模块并含合并/墓碑体检，报告落 `build/sync-phase2-report.json`（§4.4） |
| 真机探针 | `scripts/spikes/cloud-sync/real-machine-{env,probe,restore,bignote}.js` | 在 Zotero「执行 JavaScript」里跑；结果写 `<ProfD>/zg-sync-*.json`；探针自带清理与偏好恢复 |
| 单测（阶段 2） | `tests/sync-format.test.mjs`（15 条）、`tests/sync-merge.test.mjs`（15 条） | `node:vm` 裸上下文加载生产模块，`node:crypto`/`Buffer` 作对照组；原 `tests/cloud-sync-spike.test.mjs` 9 条已迁入并删除 |

### 4.2 结果

**真机链路（`real-machine-probe.js`，Zotero 10.0.8）**

| 检查 | 结果 |
|---|---|
| 环境 | userID `3561009`、我的文库可同步、凭证已配置、`sync.autoSync=true`、`crypto.subtle` 可用 |
| 专用分类 | 创建 `ZGL-SPIKE-同步可行性验证（临时）`，1.27s 上传（version 87977） |
| 创建与本地回读 | 3 条笔记 402ms：载荷 8,312 / 100,000 / 40,800 字符 base64（HTML 8,633 / 100,321 / 41,121 字符）；入库重读与写入**逐字符一致**；标题为 `ZGL 同步数据 · u:3561009:… · 1/1`、`1/2`、`2/2`；归入分类 279 |
| 上传 | 1.91s，3 条均 `version=87980, synced=true`，未同步列表清空、同步队列为空、无错误 |
| 修改（原地） | 改内容后事件 `modify`；同步 1.25s，版本 87980→87981；`skipAutoSync` 保存触发的 `modify` 事件带 `skipAutoSync=true`（模拟远端写库可被观察者区分） |
| 排除性 | 顶层条目 4,810 条，笔记 7 条；我们的笔记均 `isNote() && !isRegularItem()`，分类子项 3 条全是笔记 → 不会被总览/身份索引当种子（代码里本就只收 `isRegularItem()`） |
| 回收站 / 彻底删除 | 回收站 + 同步 2.71s → 笔记与分类均 `deleted=true, synced=true`（version 87985/87982）；清空 + 同步 1.55s → 本地无残留、未同步为空、队列空；全过程无同步错误 |

**100k 字符服务端回执（`real-machine-bignote.js`）**：创建 100,307 字符笔记 → 上传 2.26s（version 87989, synced）→ 用 `Zotero.Sync.Data.Local.getAPIKey()` 直接 `GET /users/3561009/items/<key>`：`status 200`，`serverLen=100307=sentLen`，`exact=true`，首尾标记完整。随后清理并恢复 `sync.storage.enabled` 偏好（`clear` 回到默认 true，prefs.js 无残留）。

**真实数据体检（667 条，`analyze.mjs`）**

| 指标 | 数值 |
|---|---|
| 源文件 | 17,632,191 字节；667 条目、27,184 篇 papers；39,015 条记录 |
| 同步投影 | JSON 17,338,512 字符 → base64 23,565,704 字符 → 笔记 HTML 23,782,544 字符；剥掉 `local*` 字段 194,001 个；附带 papers 38,977 篇次 |
| 分片 | **695 条笔记** = 639 条单分片 + 28 条两分片（4.2%）；最大单片 HTML **100,312 字符**（< 250,000 上限）；无三分片 |
| 往返 | 667/667 解码并逐字段相等；纯 JS sha256/base64 与 `node:crypto`/`Buffer` 667/667 一致 |
| 耗时 | 全量编码 12.8s（均摊 ≈19ms/条，最大条目 ≈80ms）；解析 695 条 12.9ms |
| 合并判定 | 9 个场景全过；200 组伪随机副本交换参数结论必相反；两台设备独立比较选出的赢家一致 |
| 单测 | 新增 9/9；`npm test` **319/319** |

### 4.3 验证中发现的环境问题（影响实现）

- 本机启动同步在**数据同步完成后**卡在「在 我的文库 中正在同步文件」（WebDAV `nas.home.xyz:5005` 返回 403），`syncInProgress` 持续 >5 分钟；`Runner.stop()` 调用后 40s 内仍未退出，只能重启进程。
- 处理：探针临时 `Zotero.Prefs.set('sync.storage.enabled', false)` 跳过文件同步，结束后 `Zotero.Prefs.clear` 恢复；恢复后 prefs.js 已无该键。
- 结论：**数据同步与文件同步是独立的两段**，文件同步故障不影响数据上传本身（关掉后每次数据同步 1.2–2.7s 完成）；但 `Runner.sync()` 走串行队列会被卡住的会话堵住，所以插件的写路径/状态展示不能依赖它，见 §3 与 §6。

### 4.4 阶段 2 复检（2026-12-27，生产模块）

`node scripts/spikes/cloud-sync/analyze.mjs` 改为在 `node:vm` 裸上下文里加载 `modules/sync-format.js` 与 `modules/sync-merge.js`（仍不给 btoa / TextEncoder / crypto / Zotero，证明生产模块零宿主依赖），对同一份真实数据复跑；报告归档 `docs/assets/verification/cloud-sync-phase2/format-report.json`。

| 检查 | 结果 |
|---|---|
| 投影 | 667 条目 / 39,015 记录 → 17,438,104 JSON 字符 → 23,698,488 base64 字符 → 23,915,328 笔记 HTML 字符；695 条笔记（639 单分片 + 28 两分片），最大单片 100,312 字符；剥掉 `local*` 194,001 个，漏进载荷 0 个 |
| 往返与对照 | 往返 667/667；纯 JS sha256/base64 与 `node:crypto`/`Buffer` 667/667 一致 |
| 耗时 | 编码（含每条的 decode 与 Node 对照）9.5s；解析 695 条 13.6ms；合并体检 10.0s |
| 自回声 | 667/667 条按本机 `device/sha` 判 `local`、零改写 |
| 模拟远端更新（`updatedAt+1000`、改首篇标题、删末尾一条、加一条新施引） | 667/667 写入成功且重投影与远端载荷逐字符一致：按 `(type, paperId)` 保留本地匹配字段 38,352 个、元数据刷新 664、新记录置 `missing` 667、被删记录消失 663（其余 4 条本就不足两条记录，无可删）、`totals/truncated` 保留 655、失败 0 |
| 墓碑 | 更新墓碑删除 667/667；更早墓碑忽略 667/667 |
| 合并判定 | 9 个场景 + 跨设备收敛全过 |

与 §4.2 的投影字符数差 99,592，来自补进的 `totals/truncated`（真实数据 655 条带这两个字段）；笔记条数、分片分布与最大单片不变。计时口径：解码与 Node 对照仍计在编码段里，合并体检单列。

### 4.5 阶段 3 真机验证（2026-12-27，Zotero 10.0.8，userID 3561009）

为避免把 667 条真实记录全量写进真实文库，真机验证先用 3 条真实条目的最小数据（`build/relations-stage3-backup.json` 备份原文件 → 替换为 3 条 fixture → 验证完恢复并逐字节比对），探针与截图归档 `docs/assets/verification/cloud-sync-phase3/`。

| 场景 | 结果 |
|---|---|
| 设置页 | 4 组原有设置 + 新增「云端同步（实验性）」分组正常渲染；未启用时勾选框未选中、「立即同步」禁用、进度/提示隐藏、状态行「未启用。本地已保存 667 条引用记录；开启后会全部上传到你的 Zotero 文库（首次约 667 条），之后只同步改动。」 |
| 首次全量 | 开启后建专用分类（`Zotero Graph Links · 同步数据（请勿删除）`）并上传 3 条笔记，标题 `ZGL 同步数据 · u:3561009:<key> · 1/1`，状态 `已开启 · 空闲 · 本地 3 条 · 已上传 3 条`，`lastSyncAt` 落盘 |
| 本地修改 → 自动上传 | `saveForItem` 后立即 `pendingUpload=1`；防抖（1.5s）后自动写入新修订笔记、旧修订进回收站、状态 `rev` 更新为新 `updatedAt`、笔记数保持 3 |
| 本地删除 → 墓碑 | `removeForItem` 自动写墓碑笔记（`ZGL 同步数据 · 已移除 · u:3561009:DL3YNRYV`），旧条目笔记进回收站，`syncedEntries=2` / `tombstoneEntries=1` |
| 同步笔记被删 → 补写 | 手动把一条同步笔记移入回收站后 `syncNow()` 返回 `uploaded=1`（`missing-notes`），新修订笔记生成、旧笔记留在回收站 |
| 模拟另一台设备更新 | 按格式直接往分类写入 `deviceId=zg-remote-probe`、`updatedAt` 更新的笔记；**仅靠 Notifier 拉取排期**（794ms 内）自动合并：本地 `relations` 记录变 2 条（新增远端施引）、`state` 采纳远端 `rev/sha/deviceId`、旧本机笔记退回收站、远端笔记得以保留 |
| 模拟另一台设备删除 | 写入更新的墓碑笔记，约 877ms 内自动删除本地条目、写 `relations.removed[localKey]`、条目笔记进回收站、`tombstones` 记下远端墓碑 |
| 设置页开关点击 | 取消勾选 → 偏好 `syncEnabled=false`、`nowBtn` 禁用、同步笔记与分类原样保留；再次勾选 → 复用既有分类与墓碑、增量同步回 `idle`；再取消 → 正常停用 |
| 图谱窗口徽标 | 工具栏显示药丸徽标「云端同步：已上传 2 / 2 条」，`title` 说明专用分类与设置入口 |
| 条目面板页脚 | 引用与被引 / 关系图谱两个 section 页脚均显示「云端同步：此条已上传」 |
| 清理 | 停用后移除本次 3 条 fixture 产生的全部同步笔记（含回收站旧修订）与专用分类、删除状态文件；恢复 `relations.json`（items 667 / papers 27184 / removed 0，与备份逐字节一致）；Zotero 退出后无 `parent.lock`、偏好无 `syncEnabled=true` 残留 |

**验证观察（非缺陷）**：手工构造的远端载荷如果不是本机投影器的规范形状（如 `papers` 缺 `citationCount/url`、`records` 带 `local*`），本机合并后重投影 `sha` 不同于远端 `sha`，会补写一次本机规范修订并退掉旧远端笔记，随后收敛。两台运行同一版本的设备互相上传的都是规范载荷，不会触发这次额外补写。

### 4.6 阶段 4 双设备实测（2026-12-27）

**自动化（`tests/sync-dual-device.test.mjs`，6 条）**：`tests/helpers/sync-harness.mjs` 扩展 `shared` 世界——两台设备共用同一份 `items/collections/counter`（云端笔记与专用分类），各自独立 `files/prefs/observers/profilePath`；用真实 `sync-format/sync-merge/sync-store/sync/relations` 模块显式驱动同步时机。覆盖：①A 首次全量上传，B 首次启用只拉取、不重写（`missing` 新记录）不重复上传（A 的 `local*` 保留）；②A 更新后 B 拉取合并（保留 B 本地匹配 `localItemID`、新记录 `missing`、旧修订退回收站）；③同时修改按 `updatedAt` 新者胜、败者内容丢弃、双端投影一致；④同毫秒修改按 `deviceId` 字典序决胜（`zg-device-b` 胜）并收敛；⑤双向删除墓碑并退旧笔记（`relations.removed` 写本地键 `1-<KEY>`）；⑥一端离线期间双方各自改动，恢复后拉取与补传收敛。`npm test` **368/368**。

**真机（Zotero 10.0.8，userID 3561009；`scripts/spikes/cloud-sync/real-machine-phase4-dual.js`，7 轮 57 项检查全过，证据归档 `docs/assets/verification/cloud-sync-phase4/`）**：设备 A = 真实插件（`ZoteroGraphSync`），设备 B = 探针内模拟设备（`deviceId=zg-stage4-device-b`，`B.items/removed/entries/tombstones` 落盘 `zg-stage4-device-b.json`），B 复用生产 `sync-format/sync-merge/sync-store` 的 `scanCollection/createNote/trashNotes/mergeRemoteEntry/applyTombstone`；fixture 为 3 条真实条目（`S5YYDC3L`/`4XZZSJ3T`/`DL3YNRYV`），A 的记录 `localLevel='matched'`、`localItemID=5001..5003`。

| 轮次 | 场景 | 结果 |
|---|---|---|
| r1 | A 首次启用 | 建同步分类，全量上传 3 条笔记（valid revision、载荷无 `local*`），状态 `idle`、`syncedEntries=3` |
| r2 | B 首次拉取 | 3 条全部物化（3 条记录均为新记录 `missing`）；给 `4XZZSJ3T`/`DL3YNRYV` 的首记录标 B 本地匹配（`9101`/`9102`，`stage4-B`） |
| r3 | A 改 `4XZZSJ3T`（加 `W4100000011`）防抖自动上传 → B 拉取 | B 合并新记录（`recordsAdded=1`）、保留本地匹配 `9101/stage4-B`、其余条目 `ignore`；A 新修订唯一存活、旧修订进回收站 |
| r4 | B 改 `DL3YNRYV`（加 `W4100000021`）`bUpload` → A 自动拉取 | 仅靠 `Notifier` 拉取，**905ms** 内合并：A 新增 B 记录（`missing`）、保留 A 本地匹配 `5003`、采纳 B 的 `rev/sha/deviceId`；K3 仅剩 B 修订 |
| r5 | A/B 并发改同一条目 `S5YYDC3L`（A 先上传 `TA`，B 较新 `TB=TA+5000`） | B `ignore` 旧 A 修订后上传 `TB`；A 自动拉取采纳 B 内容、丢弃己方败者记录、保留本地匹配 `5001`；K1 收敛到唯一 B 修订，双端投影逐字符一致 |
| r6 | 双向墓碑：A `removeForItem(4XZZSJ3T)`，B 删 `DL3YNRYV` 写墓碑 | A 写 `removed` → B 删 K2 记 `removed`；B 墓碑 → A 自动删 K3 并写 `removed`；两端各剩 1 条目 + K2 墓碑笔记 |
| r7 | A `disable()` 离线，双方各改 `S5YYDC3L`（B 较新） | A 离线期间不合并、不上传；B 上传 `TB7`；A 重新 `enable()` + `syncNow()` 采纳 B 内容、保留本地匹配 `5001`、收敛到 B 修订；最终 A/B 各 `localEntries 1 / syncedEntries 1 / tombstoneEntries 2`、无 pending、双端投影一致 |

**本阶段修正（同刻并发决胜）**：本地条目尚未上传（`stateEntry.rev !== localEntry.updatedAt`）时，`_pullScan` 的 `localOpts` 原先沿用状态里上次上传者的 `deviceId/sha`，会让「同毫秒并发、本机尚未上传」的那次比较用错身份；改为用本机 `state.deviceId` 与实际投影的 `localSha`（`_projectEntryForSync(localEntry).sha`），与 `_buildPlan` 的投影共用同一函数。只影响同毫秒并发的决胜，不影响常规路径（368/368 单测与 r5 真机均验证）。

**验证观察与清理**：真实 `relations.json` 备份为 `build/relations-phase4-backup.json` → 换 3 条 fixture → 验证结束 `sync.disable()` 后用 `probe-stage3-cleanup.js` 清掉全部 10 条同步笔记（含回收站旧修订）与专用分类、删除状态文件 → 恢复 `relations.json` 并与备份逐字节比对一致（items 667 / papers 27184 / removed 0）；`prefs.js` 无 `syncEnabled` 残留、无 `parent.lock`。真机 7 轮共 3 条活笔记（1 条目 + 2 墓碑）、`unknown/corrupt` 均为 0；最终设置页截图 `stage4-prefs-dual-final.png`。

### 4.7 阶段 5 故障注入与性能复测（2026-12-27）

**单测**：新增 `tests/sync-retry.test.mjs` 6 条（退避序列 `[5000,10000,20000,40000,60000,60000]`、失败两次自动重试恢复、重试耗尽停在 `error` 不再排期、手动同步成功重置、账号更换不可重试不排定时器、批量上传第 2 条失败只补剩余）与 `tests/sync-fault-injection.test.mjs` 3 条（专用分类进回收站重建并补写、未知 `kind`/未知载荷版本/普通笔记共存时忽略并计数、120 个 `Notifier` 事件防抖窗口合批为 1 轮拉取）；`npm test` **377/377**。实现见 `docs/api/sync.md`「失败重试与退避」：`RETRY_BASE_MS=5000`、`RETRY_MAX_MS=60000`、`RETRY_MAX_ATTEMPTS=5`，`_isRetryable` 排除账号/未登录/文库/未加载/未启用类错误；失败轮 `_pending` 只保留未完成条目；`getStatus()` 增 `retryAttempt/nextRetryAt`；设置页 `error` 态显示「同步出错，正在自动重试（第 N 次）」。

**真机故障注入**（Zotero 10.0.8，userID 3561009；`scripts/spikes/cloud-sync/real-machine-phase5-faults.js`，5 轮 **48 项检查全过**，证据 `docs/assets/verification/cloud-sync-phase5/real-machine-phase5-faults.json`）：fixture 仍为 3 条真实条目（`S5YYDC3L`/`4XZZSJ3T`/`DL3YNRYV`），探针写入固定合成载荷与本地匹配 `localItemID=6001..6003`。

| 轮次 | 场景 | 结果 |
|---|---|---|
| r1 | 首次启用并 `syncNow()` | 建专用分类（id 279 / key `HXZYDY3P`），上传 3 条有效笔记（scan `totalNotes=3`、`unknown=0`、`corrupt=0`），状态 `idle`、`syncedEntries=3` |
| r2 | 手工篡改 K1（`S5YYDC3L`）同步笔记正文（base64 首 8 字符替换）后 `syncNow()` | `ok=true`、`corruptCount=1`、warning「有 1 条同步笔记校验失败，已忽略（可能是同步笔记被手工编辑过）」、`syncedEntries=3 / pendingUpload=0 / idle`；本地条目 JSON 逐字段未变（`updatedAt=1798385012571`）；坏笔记未删且文本保留用户改写版本；`scan.corrupt` 命中 `u:3561009:S5YYDC3L` |
| r3 | 往分类写入未知 `kind="future-kind"` 笔记、未知载荷 `v=99`（sha 自洽）笔记、普通笔记各 1 条 | `unknownNotes=2`、`corruptCount=2`、warning 报 2 条校验失败、`syncedEntries=3 / pendingUpload=0 / idle`；三类笔记全部存活且文本逐字符不变；普通笔记验证后移入回收站 |
| r4 | 专用分类 279 移入回收站（`deleted=true; saveTx()`，记录 `trashVia="+saveTx"`）后 `syncNow()` | 重建新分类 id 280 / key `229D4CYP`（名字为专用名且存活），`uploaded=3`、新分类扫描 3 条有效笔记、新笔记 id 11235–11237 与旧 11229–11231 不同、旧笔记全部 `deleted=true`、状态 `idle` |
| r5 | monkeypatch `store.createNotes` 前两次抛 `simulated transient write failure (stage5)`，对 K2（`4XZZSJ3T`）追加记录触发防抖上传 | 第 1 次失败：`state='error'`、`retryAttempt=1`、`nextRetryAt` 约 5s 后、`pendingUpload=1`；第 2 次失败：`retryAttempt=2`；第 3 次成功（调用模式 F,F,OK），实测间隔 `gap1=5066ms`、`gap2=10046ms`；随后 `idle`、`error=null`、`retryAttempt=0`、`nextRetryAt=0`、`pendingUpload=0`、`syncedEntries=3`；K2 唯一有效修订 `updatedAt` 等于目标修订、含新记录 `W4100000099`、`records[0].localItemID=6002` 保留；最终 3 条目 / 3 活笔记、`unknown=0 / corrupt=0` |

**清理**（`real-machine-phase5-cleanup.js` → `docs/assets/verification/cloud-sync-phase5/real-machine-phase5-cleanup.json`）：停用同步后清理 9 条同步笔记（含 r2 损坏笔记与回收站旧修订）+ 1 条临时普通笔记、2 个专用分类（279 已删 / 280 存活），删除状态文件；`syncEnabled` 无残留；真实 `relations.json` 由 `build/relations-phase5-backup.json` 恢复并逐字节校验一致（17,632,191 bytes，sha256 `4a582e4a6fa7b4f6…`，items 667 / papers 27184 / version 2）；Zotero 退出后无 `parent.lock`、无 `zg-phase5-*` 残留。

**性能（`scripts/spikes/cloud-sync/perf.mjs`，Node v22.23.4，结果 `docs/assets/verification/cloud-sync-phase5/perf-667-and-2001.json`）**：口径为**本地编排 + 纯 JS 投影/编码 + 内存 Zotero API 桩**，**不含真实 SQLite 写盘与 Zotero 服务器上传**。

| 场景 | 规模 | 首次全量 | 空轮扫描（每轮 `syncNow` 的扫描/拉取/计划） | 备注 |
|---|---|---|---|---|
| A 真实 667 条 | 667 条目 → 695 条笔记 / 23,919,498 字符 / 最大单片 100,318 | **3,719.9ms**（5.6ms/条），状态落盘 667 条 `syncedEntries=667` | **1,534ms** | 内存 rss 168→328.2MB，heap 104.2→255MB；编解码热点优化前同数据首次全量 18,173ms、空轮 10,858ms |
| B 2,001 条真实体量（667×3 克隆） | 2,001 条目 → 2,085 条笔记 | **11,806ms**（5.9ms/条） | **4,755.3ms** | 单条 `onLocalChange` 防抖 10ms → 状态落新修订共 4,740.3ms（扣除 10ms 防抖后为全分类扫描+单条编码写入 4,730.3ms）；rss 428→693.7MB，heap 345.4→584MB |
| B′ 2,000 条合成小条目（编解码优化后） | 2,000 条目 → 2,000 条笔记 | 2,355.7ms | 365.1ms | 单条防抖写入开销 378.6ms |
| C `Notifier` 高频事件 | 1,000 个事件（50 个笔记 id，拉取防抖 50ms） | — | 排期总耗时 **3.8ms**（3.8µs/事件） | 防抖窗口内只触发 1 轮拉取、窗口后仍 1 轮（不补跑） |

**结论与边界**：667 条首次全量在真实 Zotero 里还需叠加 695 条笔记的 SQLite 写盘与服务器上传（本地纯 JS 开销已从 18.2s 降到 3.7s，靠优化 `sync-format` 的 utf8/base64/sha256 实现，输出与 `node:crypto`/`Buffer` 逐字节一致）；2,001 条大库单次改动约 4.7s（含全分类扫描），防抖窗口内连续改动合批，1,000 个 `Notifier` 事件 3.8ms 合批为 1 轮拉取。v1 每轮都全量扫描分类，>2,000 条时写入延迟感知明显；若以后要压到秒级，可加状态文件缓存/增量索引（未做，列为后续优化）。**真实两机经 Zotero 数据同步服务器互传仍未实测**（需第二台真实机器/第二 profile 同账号，本轮以真机模拟设备覆盖；见 §4.6）。

## 5. 实施计划（验证通过后的步骤）

### 阶段 2：纯逻辑模块 + 单测（零 Zotero 依赖）— ✅ 已完成（2026-12-27）

- 新增 `modules/sync-format.js`：从原型提升（`projectEntry` / `encodeEntry` / `encodeTombstone` / `parseNote` / `decodeEntry` / `mergeDecision` / 纯 JS 编解码与 sha256）；补 `tests/sync-format.test.mjs`（迁移现有 9 条）。
- 新增 `modules/sync-merge.js`：`mergeRemoteEntry(localEntry, remoteDecoded, localPapers, opts)` 与 `applyTombstone(localEntry, tombUpdatedAt)`——records 按 `(type, paperId)` 对齐保留本地 `local*`、papers 取并集、返回是否变化与胜者来源；补单测（远端更新覆盖、旧数据不覆盖、同刻决胜、墓碑删除、本地字段保留、幂等）。
- 验证：`npm test` 全绿；对真实数据复跑 `analyze.mjs` 类型体检（往返/合并）。
- **实际落地补充**：
  - `modules/sync-format.js`（`ZoteroGraphSyncFormat`）：常量（`FORMAT/PAYLOAD_VERSION/CHUNK/NOTE_LIMIT/…`）、可移植键 `makeKey/parseKey/toLocalKey/isValidKey/isValidDeviceId`、零宿主编码、`projectEntry`（紧凑/展开两种入参投影一致；记录里的 `local*` 与文献元数据都剥离；`totals/truncated` 可选透传）、`encodeEntry/encodeTombstone/parseNote/decodeEntry`（写入前校验 key/deviceId/载荷版本/updatedAt 与 250,000 字符上限；解码校验载荷版本与结构，未知 `kind` 笔记返回 `null` 不误判）、`mergeDecision`。
  - `modules/sync-merge.js`（`ZoteroGraphSyncMerge`）：`mergeRemoteEntry` 先按 `(updatedAt, deviceId, sha)` 判胜负；本地胜 `ignore`；远端胜但纯投影与远端载荷逐字符一致时 `noop`（兜住「本地还没记下已同步 sha」的重复写）；否则 `write`：`(type, paperId)`（重复键按出现顺序）对齐保留本地 `local*`、新记录置 `localLevel='missing'` 与默认值、元数据按「远端 papers > 本地记录 > 本地 papers 表 > 默认值」回退、远端记录里的 `local*` 一律不认、未知非本地字段透传、返回 `{ changed, winner, action, entry, papers, stats }`；`applyTombstone` 按同一条规则处理墓碑（更新/同刻墓碑删，旧墓碑忽略，无本地条目忽略）。纯函数，不改入参。
  - 单测：`tests/sync-format.test.mjs` 15 条、`tests/sync-merge.test.mjs` 15 条；删除 `tests/cloud-sync-spike.test.mjs`。`npm test` **340/340**。真实数据复检见 §4.4。

### 阶段 3：存储与编排（接 Zotero）— ✅ 已完成（2026-12-27）

- 新增 `modules/sync-store.js`：确保/定位专用分类（创建、重名/被删/在回收站处理）；写修订（事务内新建笔记 + 退旧笔记）；扫描分类笔记（含回收站过滤）并分组；同步状态文件 `<ProfD>/zotero-graph-sync-state.json`（`deviceId`、`userId`、各条目 `noteKeys/rev/sha`、待写队列、最后扫描时间）。
- 新增 `modules/sync.js`：生命周期（启用时初始化、停用时撤销）、脏标记（由 `relations.js` 在保存/`markMatched`/删除后调用或监听）、防抖写入、`Notifier` 拉取与回声抑制、合并落盘后广播 `zotero-graph:relations-changed`、状态查询（未启用/已同步条数/待上传）。
- 修改：`bootstrap.js`（加载并 `publish` 新模块——唯一加载点）、`modules/core-registry.js`（`NAMES` 增 `syncFormat/syncMerge/syncStore/sync`）、`prefs.js`（`extensions.zotero-graph.syncEnabled` 默认 `false`；可选 `syncDebounceMs`）、`content/preferences.xhtml|.js`（同步分组：开关、状态、说明「会在文库创建专用分类，请勿删除/编辑」、首次全量进度）、`locale/{zh-CN,en-US}/zotero-graph.ftl`（键集对齐）、`content/graph.js` 与 `modules/item-pane.js`（只读状态行/待同步提示，轻量）、`content/style.css`（状态样式）。
- 不改：`relations.js` 落盘格式（保持 v2），只在写入成功后通知同步层；`overview.js`/`identity.js` 维持现有 `isRegularItem()` 过滤，另加一条「跳过同步分类」的防御性检查与单测。
- 验证：`node --check`；`npm test`（格式/合并/存储桩/排除性/回声抑制）；`sh scripts/deploy.sh` + 重启，真机单设备：开开关→首次全量→改一条→自动上传→回收站/清空→停用回退。
- **实际落地补充**：
  - `modules/sync-store.js`（`ZoteroGraphSyncStore`）：状态文件 `<ProfD>/zotero-graph-sync-state.json`（`version/deviceId/userID/libraryID/collectionID/collectionKey/entries/tombstones/lastSyncAt/lastScanAt/lastError`；损坏回退默认、串行写盘）；`ensureCollection()` 按 `collectionKey` → 按名字找存活 → 新建，返回 `{collection, created, recreated}`；`scanCollection(colID)` 按 `sha|deviceId|updatedAt|total` 归组修订并 `decodeEntry`，同时归组墓碑、未知格式与校验失败（`corrupt` 带 `noteIDs/noteKeys`）；`createNote/createNotes`（失败回滚已建笔记）、`trashNotes`、`listCollectionNotes`（`DB.columnQueryAsync` 查 `collectionItems`，退回 `reload('childItems')`）。
  - `modules/sync.js`（`ZoteroGraphSync`）：`init/enable/disable/shutdown` 生命周期；`onLocalChange(localKey, deleted)` 由 `relations.js` 在 `saveForItem`/`markMatched`/`removeForItem` 写盘成功后调用；防抖上传（`syncDebounceMs` 默认 1500ms）；`Notifier` 只响应同步分类内笔记的 `add/modify/trash/delete`（拉取防抖 800ms）；`syncNow()` 串行队列，一轮 = `ensureCollection → scanCollection → _pullScan → _buildPlan → 分批上传（BATCH_SIZE 30，每批落盘+广播+让出主线程）`；回声抑制 = `_applyingRemote` 标记 + `_buildPlan` 用状态里的 `(rev, sha, noteKeys 仍存活)` 判 `same`；合并写 `rel.data` 后一次 `rel.save()` 并广播 `zotero-graph:relations-changed`；`getSyncCollectionID()` 供总览/身份索引排除；`getStatus()/getEntryStatus()` 供 UI；`subscribe()/zotero-graph:sync-status` 通知。
  - **分类被删/被清空的处理**：`scanCollection` 为空时 `_buildPlan` 把本地仍存在的条目全部重写（`missing-notes`/`new`），`ensureCollection` 若 `collectionKey` 查不到且按名找不到会新建并记 `recreated`；**校验失败笔记不动不删**（`_corruptNoteIDs` 从清理集合中排除，状态里 `warning`/`corruptCount` 提示）；未知格式笔记只计入 `unknownNotes`；**账号更换**（`state.userID !== 当前 userID`）在 `_validateAccount` 抛错并回滚开关。
  - UI：`content/preferences.xhtml|.js` 增加「云端同步（实验性）」分组（复选框开关不受 XUL `preference` 绑定驱动、脚本调 `sync.enable()/disable()`；「立即同步」调 `syncNow({trigger:'ui'})`；状态行/进度条/提示由 `sync.subscribe(render)` 驱动；脚本从 `Zotero.__zoteroGraph.modules.sync` 取单例）；`content/graph.xhtml|.js` 工具栏加 `#syncBadge` 药丸徽标（未启用隐藏；上传中/合并中/待上传/空闲/出错各有 FTL 文案与 `title` 说明）；`modules/item-pane.js` 两个 section 页脚加 `.zgp-foot-sync` 只读行（`已上传` / `待上传`）；`locale/{zh-CN,en-US}/zotero-graph.ftl` 新增 6 个 `zg-sync-badge-*` 键；`content/style.css` 加 `.zg-sync-badge`。
  - 修改：`bootstrap.js`（加载并 `publish` 4 个 sync 模块、`shutdown` 先调 `ZoteroGraph.shutdownSync()`）、`modules/core-registry.js`（`NAMES` 增 4 项，不在 `PANEL_REQUIRED`/`WINDOW_REQUIRED`）、`main.js`（`init` 末尾 `initSync()`、新增 `shutdownSync()`）、`prefs.js`（`syncEnabled=false`、`syncDebounceMs=1500`）、`modules/relations.js`（写盘成功后 `_notifySync`）、`modules/overview.js` 与 `modules/identity.js`（`isSyncExcluded` 跳过同步分类笔记）。
  - 测试：`tests/helpers/sync-harness.mjs`（内存文件系统 + Zotero 桩，vm 加载 5 个同步相关模块）、`tests/sync-store.test.mjs` 7 条、`tests/sync-orchestrator.test.mjs` 11 条、`tests/sync-exclusion.test.mjs` 4 条；`tests/module-registry.test.mjs` 补 4 个哑对象。`npm test` **362/362**。真机验证见 §4.5。

### 阶段 4：兼容、迁移与文档 — ✅ 已完成（2026-12-27）

- 首次启用引导：批处理（每批 ~30 条，`setTimeout` 让出主线程）+ 进度；已有 `relations.json` 无需迁移；旧版/未启用设备忽略笔记。
- 分类被删/改名/清空后的重建与墓碑策略（保留 `removed` 墓碑笔记，避免旧数据复活）；换账号（userID 变化）时停用并提示，不混写。
- 新 ADR `docs/adr/0012-cloud-sync-via-notes.md`（记录否决项：Web API 直传、附件文件、WorkBuddy 云服务、原地改笔记）；`docs/api/{sync-format,sync-merge,sync-store,sync}.md`；`docs/configuration.md`、`docs/troubleshooting.md`（WebDAV 文件同步卡住的现象与「同步状态看条目而非全局」）、`docs/architecture.md`、`docs/api/README.md`、`docs/api/bootstrap-main.md`。
- 验证：文档与实现逐条对照；`docs/INDEX.md` 状态更新；`npm test`；`git diff` 检查无调试残留。
- **实际落地补充**：
  - 文档：`docs/adr/0012-cloud-sync-via-notes.md`（已采纳；背景、选项表、决策细节、后果与未覆盖项）；`docs/api/sync-format.md`、`docs/api/sync-merge.md`、`docs/api/sync-store.md`、`docs/api/sync.md`（含 6 条硬规矩与接线表）；`docs/api/README.md`（全局对象表/依赖图/裸跑列表）；`docs/architecture.md`（同步层与 §2.3 数据流）；`docs/configuration.md`（`syncDebounceMs` 夹 0–60000、状态文件字段与损坏回退）；`docs/troubleshooting.md` §O（数据同步 vs 文件同步、自查顺序、症状表、彻底移除/重置、日志关键字）；`docs/api/graph-ui.md`（`initSyncBadge/renderSyncBadge`）、`docs/api/item-pane.md`（`.zgp-foot-sync`/`syncFootnote`）。
  - 批处理与进度、分类重建/墓碑保留、账号更换拒绝对齐均已在阶段 3 实现并记录（`BATCH_SIZE=30`、`ensureCollection` 返回 `recreated`、`_validateAccount` 回滚开关）。
  - 同刻并发决胜修正见 §4.6（`_pullScan` 的 `localOpts` 改用本机 `deviceId` 与实际投影 `sha`）。

### 阶段 5：跨设备与加固 — ✅ 已完成（2026-12-27；仅剩「两台真实机器经 Zotero 服务器互传」未覆盖）

- 双设备实测：设备 A 改条目、设备 B 拉取后合并并保留本地匹配状态；两端同时改同一条目→按 `updatedAt` 决胜、败者修订被清；删除→墓碑同步；离线→恢复后收敛。若只有一台机器，可用第二个 profile + 同一账号（或 Web API 直接写入/删除一条同步笔记模拟远端）验证。→ **已完成**：自动化 6 条（`tests/sync-dual-device.test.mjs`）+ 真机 A 插件 / B 模拟设备 7 轮 57 项检查（§4.6，证据 `docs/assets/verification/cloud-sync-phase4/`）。
- 故障注入：同步开关关闭、分类被删、笔记被用户编辑（校验失败忽略并提示）、未知 `v`/`kind` 跳过、网络失败重试与退避。→ **已完成**：单测 `tests/sync-retry.test.mjs`（6 条）+ `tests/sync-fault-injection.test.mjs`（3 条）+ 真机 5 轮 48 项检查（§4.7，证据 `docs/assets/verification/cloud-sync-phase5/`）；编码缺陷/临时写失败自动重试 5s→10s→20s→40s→60s、最多 5 次，账号类错误不重试，部分失败只补剩余，停用/成功清零。
- 性能：首次全量 695 条分片创建与上传耗时；大库（>2,000 条）防抖写入与扫描开销；`Notifier` 高频事件合批。→ **已完成**（本地编排/编解码口径，§4.7）：真实 667 条 / 695 笔记首次全量 **3,719.9ms**、空轮扫描 1,534ms；2,001 条真实体量首传 11,806ms、空轮 4,755.3ms、单条防抖写入开销 4,730.3ms；1,000 个 Notifier 事件排期 3.8ms、合批 1 轮拉取；并顺手优化 `sync-format` 编解码（首次全量 18.2s→3.7s）。**未含**真实 SQLite 写盘与服务器上传耗时（口径见 §4.7）。
- 验收清单写入 `docs/specs/acceptance-checklist.md`，截图/日志归档 `docs/assets/verification/`。→ **已完成**：`acceptance-checklist.md` 新增「云端同步（实验性）」条目；证据归档 `docs/assets/verification/cloud-sync-{spike,phase2,phase3,phase4,phase5}/`。
- **未覆盖（遗留）**：两台真实机器经 Zotero 数据同步服务器实测（需第二台机器/第二 profile 同账号；本轮以真机模拟设备 B + 生产模块覆盖协议与收敛，服务器传输本身由 Zotero 官方负责）。

## 6. 风险与回退

- **首启体量**：一次上传约 23.8M 字符 / 695 条笔记，弱网需数分钟 → 分批写入 + 进度；后续只增量。
- **库内可见物**：个人文库多一个分类与数百条笔记 → 分类名与笔记标题明确标注「同步数据」，设置页说明请勿删改；总览/匹配已排除。
- **对象冲突**：只增不改规避 Zotero 对象级冲突弹窗；残余竞态是旧修订被删而另一端尚未拉到——那端仍能拿到新修订，最坏只是短暂少一次中间态。
- **文件同步故障（本机已见）**：不影响数据上传；写路径不等 `Runner.sync()`，状态以 `item.version/synced` 与 `Notifier` 为准；`docs/troubleshooting.md` 记录用户侧自查。
- **单笔记上限**：单片 100,000 字符 + 片头 ≈100.3k，远低于 250,000；若未来单条超过 2 片自动扩展，无需改格式。
- **回退**：关闭 `syncEnabled` 即停写；删除同步分类 + `zotero-graph-sync-state.json` 即彻底移除；本地 `relations.json` 全程不受影响。

## 7. 待确认（进入阶段 2 前）

1. 接受「个人文库 + 专用分类 + 数百条独立笔记」作为官方同步的唯一落点（数据用 Zotero 账号端到端同步，不引入第三方后端）。
2. 同步默认关闭（用户手动开启），首次开启做一次全量上传——是否接受。
3. 群组库条目的关系 v1 暂不同步，是否接受。
4. 是否需要图谱窗口/条目面板上的同步状态提示，还是只在设置页展示。

> 进展（2026-12-27）：第 1–3 项按方案执行；第 4 项在阶段 3 已按「设置页为主 + 图谱徽标/面板页脚只读一行」落地；阶段 1–5 全部完成（**377/377**；真机链路 §4.5、双设备实测 §4.6、故障注入与性能 §4.7；ADR-0012 与 4 篇 API 文档已落地）。剩余仅「两台真实机器经 Zotero 服务器互传」实测未覆盖（已列为遗留项）。
