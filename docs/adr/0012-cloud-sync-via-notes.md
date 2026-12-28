# ADR-0012：云端同步借道 Zotero 官方数据同步的独立笔记

- 状态：已采纳（2026-12-27，分支 `spike/cloud-sync-feasibility`；2026-12-28 已合入 `main`）
- 相关：`modules/sync-format.js`、`modules/sync-merge.js`、`modules/sync-store.js`、`modules/sync.js`、`docs/specs/cloud-sync.md`

## 背景

引用/施引关系保存在 `<ProfD>/zotero-graph-relations.json`（[ADR-0003](0003-relations-json-storage.md)），不随 Zotero 同步，多设备各存各的。希望引用记录能在同一 Zotero 账号的多台设备间同步，且：

- 数据留在用户自己的 Zotero 账号里，**不引入第三方后端**；
- 不污染条目的 `extra`/自定义字段，不写 `zotero.sqlite`；
- 不弹 Zotero 对象级冲突对话框，不因文件同步（WebDAV）故障阻断；
- 插件未启用/旧版本设备不会因新数据出错，已有 `relations.json` 无需迁移。

## 选项

| 选项 | 优点 | 缺点 |
|---|---|---|
| **Zotero 官方数据同步的独立笔记（选中）**：专用分类 + `zgl-sync/1` 分片笔记 + 墓碑 + 只增不改修订 | 完全复用现有账号登录与数据同步；无需新服务/密钥；离线可读、随 Zotero 账号走；不碰条目字段与 sqlite | 文库内多一个分类和数百条笔记（须提示勿删改）；受 Zotero 笔记正文 250k 字符上限；冲突语义只能自行设计（只增不改 + 时间戳/设备 ID 决胜） |
| Web API 直传（用 API Key 读写库内额外对象或外部对象存储） | 不占分类 | 要管理凭据与限流；往个人库写额外对象仍需落成 Zotero 对象；走库外等于自建同步服务；对只读本地浏览不友好 |
| 把数据存成附件文件 | 可超过笔记长度限制；附件可随文件同步 | 依赖文件同步通道（WebDAV/Zotero Storage），本机已见 WebDAV 文件同步卡住；附件会出现在条目下污染界面；附件版本冲突与清理更复杂 |
| WorkBuddy 云服务 / 自建后端 | 格式与并发完全可控 | 引入账号体系、后端部署、隐私与运维；数据离开 Zotero 账号；违背"不引入第三方后端"约束 |
| 原地修改已有同步笔记（不增修订） | 笔记条数少 | 两台设备同时修改同一条笔记会触发 Zotero 对象级冲突/覆盖；需要额外锁或合并协议；修坏后没有旧版本可回退 |
| 写进条目字段（`extra` 等） | 天然随条目同步 | 字段体积与格式受限，污染用户元数据，同条目多记录会膨胀（[ADR-0003](0003-relations-json-storage.md) 已否决） |

## 决策

在个人文库建专用分类 **「Zotero Graph Links · 同步数据（请勿删除）」**，把每条关系记录投影成 `zgl-sync/1` 格式的独立笔记交给 Zotero 官方数据同步：

- **笔记**：首行 `<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="u:<userID>:<itemKey>" data-zgl-rev="<updatedAt>" data-zgl-device="…" data-zgl-sha="<sha256>" data-zgl-part="i/n">ZGL 同步数据 · <key> · i/n</div>` + 次行 `<pre data-zgl-part="i">BASE64</pre>`；base64 只含 `[A-Za-z0-9+/=]`，放进 `<pre>` 不会被 HTML 解析器改写。单片 100,000 字符（`CHUNK`），单条笔记预算 < 250,000 上限（`NOTE_LIMIT`），超长自动分片。
- **载荷**：`projectEntry` 固定字段顺序 `{v, updatedAt, provider, seed, counts, [totals], [truncated], records, papers}`；记录剥离所有 `local*` 字段与文献元数据，元数据统一进 `papers` 表（`PAPER_FIELDS` 固定顺序），两端 JSON 逐字符一致，`sha256` 才可跨设备比较与判回声。`totals/truncated` 可选透传，避免另一台设备丢失截断提示。
- **墓碑**：条目删除写 `data-zgl-kind="tomb"` 的单行笔记（带 `rev`/`device`），用来压住旧数据复活。
- **修订只增不改**：每次更新先建新修订笔记，再把旧修订/旧墓碑移入回收站；任何时刻远端至少有一版可用，且不触发对象级冲突弹窗。
- **胜负判定**：`updatedAt` 大者胜 → 同刻墓碑胜活条目 → 同刻 `deviceId` 字典序大者胜 → 同刻同设备按 `sha` 字典序。两台设备各自以本地为 `local`、对方为 `remote` 调用，必选同一赢家。
- **合并**：本地 `local*` 匹配状态（`localLevel/localItemID/localLibraryID/localConflicts/localReason`）只在本地有效，不跨设备传输；合并时按 `(type, paperId)` 对齐保留本地匹配字段，新记录置 `localLevel='missing'`，文献元数据按「远端 `papers` > 本地记录 > 本地 `papers` 表 > 默认值」回退；远端记录里的 `local*` 一律不认。
- **本机状态**：`<ProfD>/zotero-graph-sync-state.json` 记录 `deviceId`、账号/文库、同步分类 id/key、各条目已上传修订（`rev/sha/deviceId/total/noteIDs/noteKeys`）、墓碑、同步时间；状态文件损坏回退默认并写回。
- **触发**：写盘成功后 `relations.js` 调 `sync.onLocalChange`，防抖（默认 1500ms，`syncDebounceMs` 0–60000）后跑一轮；`Zotero.Notifier` 只响应同步分类内笔记的 `add/modify/trash/delete`，防抖 800ms 后拉取合并；手动「立即同步」与启动时也走同一串行队列。
- **不等待全局同步**：**不调用 `Zotero.Sync.Runner.sync()`**。本机验证见文件同步（WebDAV）故障会卡住 Runner 串行队列，而数据同步实际已完成；写路径只保存对象，交给 Zotero 保存后的自动同步。同步状态看条目/状态文件/扫描结果，而不是全局同步图标（见 `docs/troubleshooting.md` §O）。
- **边界**：v1 默认关闭，只同步个人文库（`u:<userID>:<itemKey>`，`libraryID === userLibraryID`），群组库条目跳过；登录缺失、无个人文库或账号更换（`state.userID !== 当前 userID`）时拒绝开启/同步并回滚偏好；未知格式/校验失败的笔记不动不删，只在界面记 warning；总览与身份索引跳过同步分类笔记（`getSyncCollectionID`）。
- **界面**：设置页「云端同步（实验性）」分组为主（开关、立即同步、状态、首次全量进度、提示）；图谱窗口工具栏药丸徽标与条目面板页脚只做只读一行状态。

## 后果

- 多设备数据只经 Zotero 官方数据同步，无自有后端、无新增账号。
- 文库里可见同步分类与数百条笔记；关开关只停写不删数据，彻底移除 = 停用后删同步分类与 `zotero-graph-sync-state.json`，本地 `relations.json` 全程不受影响。
- 只增不改会让被替换的旧修订留在回收站，体积由 Zotero 回收站策略回收；单条记录若超过分片预算只会横向扩片，不改格式。
- 首次启用需把已有条目全量写入（真实库 667 条约 695 条笔记），分批每批 30 条并让出主线程；后续只增量。
- 已知观察：手工构造的非规范远端载荷（缺元数据字段、带 `local*` 等）合并后重投影 `sha` 会不同于远端，本机会补写一次规范修订并退旧远端笔记再收敛；两台正式插件互传的规范载荷不会。
- 验证：自动化单测 `tests/sync-{format,merge,store,orchestrator,exclusion,dual-device,retry,fault-injection}.test.mjs`（377/377）；真机单设备链路见 `docs/assets/verification/cloud-sync-phase3/`；真机双设备实测（设备 A 插件本体 + 设备 B 用生产模块模拟，共用同一同步分类）见 `docs/assets/verification/cloud-sync-phase4/`；真机故障注入（篡改笔记/未知笔记/分类进回收站/临时写入失败 5s、10s 退避重试，5 轮 48 项检查）与性能基准见 `docs/assets/verification/cloud-sync-phase5/`（§4.7）。
- 未覆盖：两台真实机器经 Zotero 服务器同步的实测（本机无法登录第二个同账号 profile）、跨设备同时刻同毫秒的真实网络时序；真实 SQLite 写盘与服务器上传耗时未计入性能基准（基准为本地编排 + 纯 JS 编解码 + 内存桩）。
