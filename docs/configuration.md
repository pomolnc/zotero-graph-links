# 配置与调参

首选项前缀：`extensions.zotero-graph.`。设置入口：Zotero → 设置 → Zotero Graph Links；默认值在 `prefs.js`。

## 1. 首选项

| 键 | 默认 | 说明 |
|---|---|---|
| `provider` | `openalex` | `openalex`（无需 key，默认）或 `semanticScholar`（需 `apiKey`，否则自动回落 OpenAlex） |
| `apiKey` | 空 | Semantic Scholar API key；强烈建议填写以提高限流阈值 |
| `scope` | `currentLibrary` | `currentLibrary` 或 `allLibraries`；决定"已收录"的判定范围 |
| `maxCandidates` | 400 | 种子邻域候选池大小 |
| `maxCitingPapers` | 20 | 抽样多少篇施引文献用于近似共引 |
| `maxNodes` | 300 | 图谱最大节点数 |
| `minShared` | 2 | 建立相似度边所需的最少共享引用/施引数 |
| `maxEdgesPerNode` | 6 | 每节点保留的最强边数 |
| `cacheDays` | 14 | 邻域缓存有效期（天） |
| `maxRecordsPerType` | 300 | 每个条目单侧（引用 / 被引）最多保存的记录数，范围 1–5000；设置页显示为「每侧保存记录上限：引用 / 被引」；超出部分不写入磁盘，条目面板底栏会显示返回数、上限与截断条数 |
| `overviewMaxNodes` | 600 | **总览图**节点上限，与单种子视图的 `maxNodes` 分开（见 §6） |
| `overviewForceBudgetMs` | 3000 | 总览力导向的墙钟预算（毫秒），0 表示不设预算跑到收敛（见 §6） |
| `layoutFrameBudgetMs` | 8 | 每帧力导向步进的时间预算（毫秒）。每帧迭代轮数另有 2–5 上限；超预算只把本帧拆成多帧，总步进序列不变，收敛结果仍是确定的（见 `specs/graph-performance.md` 0.5.0） |
| `edgeCountThreshold` | 240 | **连线数阈值**：图里边数 ≤ 阈值默认显示全部连线，> 阈值默认隐藏全部连线（工具栏「显示连线」可临时强制显示；见 §7） |
| `syncEnabled` | `false` | 云端同步总开关（设置 → Zotero Graph Links →「云端同步（实验性）」）；开启后会在个人文库建专用分类并上传同步笔记，关闭只停写不删除已有笔记 |
| `syncDebounceMs` | 1500 | 本地记录写入成功后延迟多久推送同步修订（毫秒，夹在 0–60000，非法/缺省回落 1500），用于合并短时间内的连续保存 |
| `autoFetchOnNewItem` | `false` | **新建条目时自动生成引用和被引用数据**（设置 → Zotero Graph Links →「自动获取」分组）。开启后新建普通文献条目（笔记/附件/批注除外）会在约 1.2 秒后自动向 OpenAlex 拉取并保存引用/被引数据，成功后刷新打开着的两个面板栏目；同批或 5 秒内新增超过 5 条（批量导入）整批跳过；空条目补全标题保存后再抓；已有记录的条目不重抓。详见 `api/auto-fetch.md` |

云端同步的自动重试**不是偏好项**，而是 `modules/sync.js` 的常量：`RETRY_BASE_MS=5000`、`RETRY_MAX_MS=60000`、`RETRY_MAX_ATTEMPTS=5`；第 N 次重试延迟 `min(60000, round(5000 × 2^(N-1)))` 毫秒，连续失败最多自动重试 5 次后停在出错状态，等手动「立即同步」或下一次改动触发；停用/退出/重新启用/成功一轮都会清零重试计数（状态快照里的 `retryAttempt/nextRetryAt` 只读展示）。

另有非 pref 的运行时参数：图谱窗口的连线阈值滑块（种子视图「关联度」/ 总览「连线强度」）与三个力参数（见 §2、§3），只影响当前窗口显示，不写盘。

<a id="min-sim"></a>
## 2. 连线阈值（关联度 / 连线强度）：只过滤边，不过滤节点

滑块 `minSim` 是**边权阈值**，只决定是否绘制一条连线，**不决定是否显示文献节点**。种子视图标签写「关联度 ≥」，总览写「连线强度 ≥」（总览的边来自引用、共被引、文献耦合三类记录，悬停提示有说明）。

| 实现 | 阈值对象 | 节点是否受影响 |
|---|---|---|
| 修复前 | 节点到种子的相似度 `simToSeed` | 是（低于阈值直接隐藏节点，表现为"只有 0% 才有文献"） |
| 当前 | 每条边的 `edge.sim` | 否（节点始终保留，只隐藏弱连线） |

种子边权重基线 `0.35`（施引文献）或 `0.45`（参考文献），最高 `0.85`；节点间相似边来自 IDF 加权 Jaccard，实测均值约 `0.10`。因此阈值设到 `0.4` 在旧逻辑下会隐藏一半节点——那是刻度与数据分布不匹配，不是数据丢失。

滑块只是显示过滤，**不重新构图**；构图参数在首选项里，改完需重新生成。

## 3. 力参数（实时生效，无需"应用"）

| 参数 | 范围 | 默认 | 0.5.0 起的实际作用（d3-force） |
|---|---:|---:|---|
| 排斥力 | 200–8000 | 2600 | `forceManyBody().strength(-repulsion × scale × 0.005)`（1/r 斥力，带 0.7 theta 四叉树近似与 `distanceMax=4×linkDistance×scale` 截断） |
| 吸引力 | 0.002–0.120 | 0.025 | `forceLink().strength(attraction)`（弹簧强度） |
| 连线目标长度 | 60–360 | 200 | `forceLink().distance(linkDistance × scale × (1 - 0.6 × similarity))` |

滑块 `input` 事件即时更新 `state.force` 并 `reheat(0.9)`；拖拽节点在松手时已用 `releaseNodePin()` 解除固定，滑块每次变化仍调用 `unpinAll()` 作为手工固定残留的保险（正在拖拽的节点除外）。适配层按 `params` 引用在下一轮 `syncParams` 把新值写进 d3 力对象（不重建 simulation、不重置坐标），详见 [`specs/graph-canvas.md`](specs/graph-canvas.md)。碰撞不是滑块：`forceCollide` 半径固定为「节点半径 + 6px 间隙」的一半补偿（中心距目标 `r1+r2+6`），强度 0.5、迭代 1。

**这三个滑块只影响力导向布局**，默认收在工具栏「布局参数」按钮后面（点开才显示滑块与"重置力参数"）。
布局下拉框切到「放射状」或「时间轴」时，按钮与整组滑块一起隐藏（这两种模式没有物理过程）；
切回「力导向」时滑块值、展开状态与图一起原样恢复，并从当前坐标继续收敛。布局本身没有新增偏好项
（三种模式只活在窗口状态里，不落盘），规则见 [`specs/layout-modes.md`](specs/layout-modes.md)。

### 3.1 滑块值是"60 节点下的手感"，不随节点数变含义

节点数上去后世界尺寸与受力按 `scale = sqrt(N / 60)` 标定（`force-layout.js#effectiveParams`）：

```
charge       = -repulsion × scale × 0.005
               d3 是 1/r 长程力，旧的 1/r² 不能照搬：令特征间距 linkDistance×scale
               上两者同量级，得 |charge| = repulsion × scale × 0.005
               （60 档约 13、300 档约 29、500 档约 37.5；effectiveParams 里也写成
               -repulsion×scale²×0.005/scale，等价）
linkDistance × scale       // 连线目标长度按线性放大
gravity      / scale       // 回中力（forceX/forceY）减弱，否则大图被压成一团
attraction   不变           // forceLink 强度不随规模变
collide      半径 + 6px    // 不随规模变；节点半径已统一为 10（不按度数/关联度区分）
```

所以用户把"连线目标长度"从 200 调到 450 时，60 节点图与 300 节点图的**相对松紧**是一致的；不需要按 `maxNodes` 分档记忆不同数值。世界尺寸 `800×600×scale` 也随之放大，`适应视图` 会将整个模型空间装进画布。

## 4. 调参速查

| 症状 | 先调 | 说明 |
|---|---|---|
| 连线太少 / 只剩星形 | `maxEdgesPerNode` 6→8~12 | 种子边已无条件保留，不再挤占 top-k 名额 |
| 图太稀、孤立点多 | `minShared` 2→1 | 噪音上升，强关联场景保持 2~3 |
| 节点太密看不清 | `maxCandidates` / `maxNodes` 调低 | 减少请求量，图更聚焦 |
| 邻域覆盖不足（重要文献没出现） | `maxCandidates` 调高 | API 请求数与耗时同步上升 |
| 共引边太弱 | `maxCitingPapers` 20→40~60 | 代价是更多请求 |
| 弱边糊成一片 | `minSim` 滑块 0→10~20% | 只影响显示，不改构图 |
| 打开图谱要等很久 | `cacheDays` 调大、`maxCandidates` 调低 | 缓存命中可省掉重复请求 |
| Semantic Scholar 频繁 429 | 填 `apiKey`，或把 `provider` 切回 `openalex` | 无 key 时匿名配额极低 |

## 5. 数据落在哪

| 文件 | 位置 | 内容 |
|---|---|---|
| `zotero-graph-relations.json` | `<ProfD>/` | 引用/施引记录（v2：`papers` 元数据表按 `paperId` 去重 + `items` 按 `"<libraryID>-<itemKey>"` 分桶只存局部记录字段），超限条目不落盘并在条目记录 `totals`/`truncated` |
| `zotero-graph-relations.json.v1.bak` | `<ProfD>/` | 首次从 v1 迁移写盘前自动生成的原始文件备份；确认迁移无误后可删除 |
| `zotero-graph-relations.log` | `<ProfD>/` | 关系文件读写审计日志（最近 32KB） |
| `zotero-graph-cache.json` | `<ProfD>/` | 邻域缓存 JSON，`oa:raw:v2:<seedId>` 等 key，按 `cacheDays` 失效；写盘时自动清理过期条目 |
| `zotero-graph-sync-state.json` | `<ProfD>/` | 云端同步本机状态：`deviceId`、`userID/libraryID`、专用分类 id/key、每条记录的已上传修订（`rev/sha/deviceId/total/noteIDs/noteKeys/updatedAt/writtenAt`）、墓碑记录、`lastSyncAt/lastScanAt/lastError`；随同步首次初始化生成（未启用时仅默认空状态），文件损坏时自动回退默认并写回 |

启用云端同步后，个人文库会多出一个专用分类「Zotero Graph Links · 同步数据（请勿删除）」，里面是 `ZGL 同步数据 · …` 开头的独立笔记，通过 Zotero 官方数据同步在设备间传递；不要手工编辑或删除这些笔记。关闭开关只停止写入，已有笔记与分类保留；彻底移除可停用后删除该分类与 `zotero-graph-sync-state.json`。同步状态以同步分类里的笔记与状态文件为准（不要以 Zotero 全局同步图标为唯一判据）；开关打不开、一直待上传、校验失败提示、WebDAV 文件同步卡住等排查见 [`troubleshooting.md` §O](troubleshooting.md#o)，设计与取舍见 [ADR-0012](adr/0012-cloud-sync-via-notes.md)。

`<ProfD>` 是 Zotero profile 目录（本机为 `C:\Users\<user>\AppData\Roaming\Zotero\Zotero\Profiles\<id>.default`）。删除关系库与缓存文件等同于"清空已抓取数据"，不影响 Zotero 库本身。

`maxRecordsPerType` 的配置入口：Zotero 设置 → Zotero Graph Links → 「每侧保存记录上限：引用 / 被引」。修改后对之后新抓取的条目生效；已有记录保持原样，重新点「获取引用数据」会按新上限重写。若某条记录显示截断数量 `N`，说明数据源返回总数大于每侧上限，可按需调大后重新获取。

示例：希望保存单侧最多 500 条引用/施引记录，可在设置面板把该值改为 `500`（或 `about:config` 设置 `extensions.zotero-graph.maxRecordsPerType = 500`）。

## 6. 总览图的两个专用参数

总览（查看菜单 →「全库总览图谱…」）和单种子视图共用窗口，但上限与布局预算**分开**设，原因是两者的规模不同：
一个 300 篇的分类塞进单种子那套 300 节点上限会被截掉一大半，而单种子视图的力导向也不该被总览的预算拖慢。

| 键 | 默认 | 影响 | 调大 | 调小 |
|---|---|---|---|---|
| `overviewMaxNodes` | 600 | 图里最多多少个节点 | 看到更多孤立条目，构图与绘制变慢 | 更聚焦，被截掉的条目数会写进覆盖面板 |
| `overviewForceBudgetMs` | 3000 | 总览力导向跑到多久停（毫秒） | 大图更接近收敛，可能要等更久 | 更早停住，面板会写「没收敛」 |

两个数都在覆盖面板上以「纳入 X / Y 篇」「已截断 D 篇」和「力导向跑了 N ms 还没收敛」的形式回显，
**不会静默生效**。总览默认布局是放射状（闭式解，几百节点毫秒级），力导向是需要用户主动选的可选路径。

调参速查：

| 症状 | 先调 | 说明 |
|---|---|---|
| 总览里几乎全是孤岛 | 别调参数，先抓取 | 孤岛多说明这批条目没抓过，`minShared` 调低不会变出边来 |
| 骨架节点看不到 | `overviewMaxNodes` 调大 | 骨架节点按连线数优先保留，先被截掉的是孤立条目 |
| 孤立条目太少 | `overviewMaxNodes` 调大 | 孤立名额是 `max(20, 20% × 上限)`，跟着上限走 |
| 选了力导向但一直在抖 | `overviewForceBudgetMs` 调小 | 0.5.0 起 300 节点约 1.1s、500 节点约 2.3s 收敛（bench），默认 3s 已能收完；预算只是慢机兜底，截停时面板会提示 |

## 7. 边数阈值：默认显隐与性能建议

图谱窗口按当前图（筛选后的实际边数）套一条统一规则，窗口与总览都适用：

- **边数 ≤ `edgeCountThreshold`**：默认显示全部连线；
- **边数 > `edgeCountThreshold`**：默认隐藏全部连线（`paintEdges` 把基础边层清空，不生成 path `d`）。
  总览在隐藏态仍保留悬停/选中节点时显示其邻边（原有交互），种子图选中时仍显示路径高亮；
- 工具栏「显示连线」复选框可随时手动强制显示/隐藏；手动选择只影响本次窗口，
  新建图/重算覆盖（换了一批数据）会回到按阈值判定，筛选、换布局、重排不丢手动选择；
- 阈值在每次 `render` 时读取，改首选项后重新打开/重排/筛选即可生效，不需重启；
  时间轴不画连线，勾选框禁用。

### 7.1 默认值 240 的依据（「不能卡顿」）

沿用实测的边渲染成本账（`specs/graph-performance.md` §14）：

| 图 | 边数 | 连续缩放帧耗时（Gecko 软件光栅） | 结论 |
|---|---:|---|---|
| 600 节点总览 | 2937 | ~165ms/帧（≈6fps；边光栅占 ~130ms） | 全量边每帧重画必卡 |
| 同上抽样预览 | ≤240 | ~31ms/帧（该环境空 rAF 上限 33.6fps） | 几乎贴着空载上限 |
| 438 节点总览（无基础边） | 0（悬停焦点 34） | ~20ms/帧（≈49fps） | 空载水平 |

按「边数吃掉帧预算就会卡」这条线，单帧留给边的增量约 1–10ms；240 条边的批量 path
已接近该环境上限，再往上（300 节点种子图 1159 边、整库总览 2000+ 边）就会明显掉帧。
因此默认取 **240**，与现有连续手势预览上限 `ZoteroGraphEdgeLodMax` 同档；GPU 加速光栅的
桌面环境可尝试调大（例如 500 起步），旧机器/大库可调小到 100–200。显隐切换只原地重写 5 个
path 层（或清空）的 `d`，不重新 `render()`、不动布局/视图/选中，也不中断力循环。

> 注：阈值只影响**默认**是否画连线，不改变构图、CSV 导出或节点数；覆盖/截断口径不变。
> 图例与统计面板也不因隐藏而少报边数。
