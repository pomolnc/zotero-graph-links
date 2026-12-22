# 规格：全库 / 全分类总览图谱

> 目标：不指定起点，直接把「当前选中的分类」或「整个库」画成一张图，用来一眼判断
> 哪些是骨架、哪些是孤岛、哪些年份是空的。**代价是这张图只反映抓过的部分**，
> 所以「覆盖了多少、少了什么、为什么少」必须写在同一屏上。

## 1. 一条硬规矩：不许制造「图是完整的」假象

总览只读两样东西：

1. `<ProfD>/zotero-graph-relations.json` 里已经落盘的引用/施引记录（单种子视图抓取时存下的）；
2. 本地库的**活索引**（`ZoteroGraphIdentity.buildIndex`）。

它**不联网、不写盘**。因此：

- 条目从没被抓过 → 库里在册但没有任何已保存记录（`fetched:false`，空心虚线圆），也没有边；
  **界面总览默认在截断后隐藏这些无记录节点**（`hideUnfetched: true`，不回填名额），
  隐藏数 `coverage.hiddenUnfetched` 由覆盖面板当场报出；
  工具栏「显示无记录」复选框（`#overviewShowUnfetched`，默认不勾）可把无记录条目按空心点线圆画回来；
  若整个范围一条记录都没有、隐藏后一个节点不剩，**画布中央直接写原因与下一步**（范围 N 篇都没有引用记录，
  可先生成一次文献图谱 / 勾选显示无记录 / 切到整个库），不允许只留一块空画布让人以为坏了；
- 记录指向的目标不在本次口径内 → 不画边，只计入「指向库外」；
- 记录里的身份对不上任何条目 → 不画边，只计入「未能识别」。

这三句对应的数字都印在覆盖面板里，**不是**写在文档里就完事。

**连线默认隐藏**：总览不画全量边（`paintEdges` 在 overview 口径下只写焦点节点的邻边），
只有在鼠标悬停到某个节点上、或选中某个节点时，才显示与该节点直接相连的边
（按类型落到引用/耦合/共被引各自图层；悬停优先，离开后回到选中节点；拖拽/平移中不抢焦点）。
种子视图的连线和 LOD 行为不变。

## 2. 边的三类证据

| 边 | 什么时候成立 | 证据强度 | 画法 |
|---|---|---|---|
| `cite` 库内引用 | A 的已保存记录（`reference` 类）解析到库内条目 B | 强：一条实打实的记录 | 暖色实线 `--zg-edge-cite`，选中节点时画箭头 |
| `coupling` 文献耦合 | A、B 的参考文献集合交集 ≥ `minShared`（默认 2），且双方都抓过 | 中：共享参考文献数经 IDF 加权 | 沿用原有相似边图层（中性灰） |
| `cocitation` 共被引 | A、B 被同一批施引文献引用 ≥ `minShared`，且双方都抓过 | 中：抽样施引（`maxCitingPapers`） | 紫色虚线 `--zg-edge-co` |

**哪些边没有证据（明确不画）**：

- 只有一侧记录、另一侧没抓过 → 不能算耦合/共被引（共享集合不完整），只保留能确认的 `cite`；
- 记录里的标题与库内条目「疑似」匹配（`level='ambiguous'`）→ 不计边，计入 `recordsAmbiguous`；
- 指向库外、或指向的快照条目已被删除 → 不计边，分别计入 `recordsOutside` / `broken`；
- 自引（A 的记录解析回 A）→ 跳过，不计边也不计错。

`cite` 的方向：`reference` 记录是「本文引用别人」，箭头 A→B；`citation` 记录是「别人引用本文」，箭头 B→A。
两者同时存在时标 `mutual`（双向互引），只有一侧时标 `oneSided` —— 这两个计数写在「边的证据」一行里，
因为**单向不等于关系弱，只是对面没抓**。

## 3. 覆盖率口径

一次总览跑完，覆盖面板按这个次序报数（都能在 `result.coverage` 里取到）：

| 字段 | 含义 | 用户看到的文案 |
|---|---|---|
| `items` / `truncated.total` | 本次口径内的条目总数（分类口径按 `getChildItems(true)` 展开） | 显示 X / Y 篇 |
| `fetched` | 有已保存记录的条目数（全库口径） | 有记录 N |
| `unfetched` | 一条记录都没有的条目数（全库口径） | 无记录 M |
| `hiddenUnfetched` | `hideUnfetched` 生效时在截断后剔除、默认不显示的节点数 | 已隐藏无记录 H |
| `isolated` | 最终图上零边的节点数（按剔除后的节点与边重算） | 孤立 K |
| `truncated.dropped` / `droppedFetched` / `droppedUnfetched` | 被节点上限截掉的条目数及其中有无记录 | 已截断：另有 D 篇未显示（有记录 a · 无记录 b） |
| `truncated.rule`（文案固定） | 截断规则 | 保留 X 篇，有连线的按连线数从多到少取，孤立条目另有配额 |
| `edges.cite` / `mutual` / `oneSided` | 库内引用边的三种计数 | 库内引用 N（双向互引 a · 单向 b） |
| `edges.coupling` / `edges.cocitation` | 两类相似边 | 文献耦合 N · 共被引 M |
| `recordsOutside` / `recordsAmbiguous` / `broken` / `recordsUnresolved` | 记录侧没变成边的四种原因 | 指向库外 / 只匹配到疑似库内 / 快照指向已删条目 / 未能识别 |
| `conflictRecords` | 命中重复本地条目（同一 DOI/外部 ID 对应多条）的记录数 | toast `overview-conflicts`：身份冲突 N 条记录命中重复的本地条目，已按同库优先、itemID 最小者取主选（统计详情留档） |
| `snapshotReused` / `revalidated` / `recovered` | 身份复用与重算的三种情形 | 快照直接复用 / 重新校验 / 补回 |

统计面板分两层展示（同一屏，不跨窗口记忆展开状态）：

1. **标题行** `#overviewCoverage`：显示 / 有记录 / 无记录 / 孤立，留在工具栏上，**始终可见**；
2. **统计详情** `#overviewDetail`：边的证据构成、截断规则、记录侧异常、身份重算、只读口径，
   以及截断 / 身份冲突 / 无骨架结论文案，默认折叠，点工具栏的「统计详情」在当前屏展开。

截断、身份冲突、无骨架、力导向预算截停这些提醒**不占工具栏/菜单栏**：以窗口右下角的
临时 toast（`#toastHost .zg-toast`）弹出，默认 6s 后自动消失，可点 × 立即关闭；同一 key
（`overview-truncated` / `overview-conflicts` / `overview-no-center` / `force-budget`）
原地更新不堆叠。统计详情里保留同文留档，toast 消失后仍可展开查。

覆盖率不是单一百分比：**「抓过几篇」和「有多少条记录能落成边」是两件事**，分开报，不合并成一个唬人的数字。

## 4. 节点上限与截断

- 上限独立于单种子视图：`extensions.zotero-graph.overviewMaxNodes`，默认 **600**（单种子是 `maxNodes` 300）。
- 截断只发生一次，规则写在面板上：
  1. 有边的节点（connected）按 `degree desc → fetched desc → year desc → id asc` 取；
  2. 孤立节点单独配额 `max(20, 20% × maxNodes)`（默认 120），按 `fetched desc → year desc → id asc` 取；
  3. 先取 connected，再取孤立配额，合计不超过 `maxNodes`。
- 截断后**按保留的边重算 degree**，所以「连线数」永远是这张图上真实的连线数，不是被截之前的。
- 孤立配额的意义：孤立条目往往是「没抓过」的大多数，给它们固定一份名额，避免被 hub 全挤掉而整片消失。
- 之后若有 `hideUnfetched`（界面默认）：再把保留集里 `fetched === false` 的节点剔除，**不拿名额回填**
  被截断的条目；再按最终图重算一次 degree / isolated / 边数构成 / `kept`，剔除数记入
  `coverage.hiddenUnfetched`，覆盖面板标题行改显「已隐藏无记录 H」。

## 5. 身份：一篇文献只能有一个点

- 节点 id = `<libraryID>-<itemKey>`（活索引的键），同一篇文献在图里不可能出现两次。
- 记录侧有三套 ID（快照 `localItemID`、`DOI`、`paperId`/S2/OpenAlex/arXiv），全部归并到上面那个键：
  1. 快照 `localItemID` 命中活索引，且 `snapshotStillValid` 通过（`localLibraryID` 与条目所在库一致；记录与条目都带 DOI 时归一化后一致；旧记录缺字段跳过该维）→ 直接复用（`snapshot`）；
  2. 否则用当前索引重算一次匹配（`ZoteroGraphIdentity.match`）→ 快照原先未匹配而今匹配上的记 `recovered`，其余记 `revalidated`；
  3. 快照 ID 已不存在（条目被删）→ `broken`，不画边；
  4. 只匹配到疑似 → `ambiguous`，不画边。
- 快照校验失配（条目 DOI 被改写、条目被替换、库归属不符）一律放弃旧匹配，走活索引重算；重算仍找不到时记 `recordsUnresolved`，不拿失效快照错画边。
- 冲突可见：记录命中重复本地条目时（`match` 返回 `conflicts` 或快照带 `localConflicts > 1`），总览 toast 显示「身份冲突 N 条记录命中重复的本地条目…」（统计详情留档），条目面板对应行显示「重复候选 ×N」徽标（悬停说明同库优先、itemID 最小者取主选）。
- 陈旧匹配**不做「读到就用」**：每次打开总览都重算一次（成本 100ms 级，见 `specs/graph-performance.md` §9），
  口径与理由见 [ADR-0009](../adr/0009-overview-identity-and-staleness.md)。
- 冲突 DOI / 外部 ID：重算调用 `match(paper, { libraryID: 记录所属节点所在库 })`，同一 ID 在个人库与群组库重复时优先归并到同库条目；主选规则见 [`api/identity.md`](../api/identity.md#冲突键与同库优先p0)。
- 导入未收录条目时先查重：目标库已有匹配条目（`matched`）则确认后打开已有条目，不新建重复条目。
- 总览**不回写** `relations.json`：只读是它敢在几百篇上随手打开的前提。

## 6. 布局

| 布局 | 总览下的行为 |
|---|---|
| 放射状（**默认**） | 中心 = 度数最大的节点（并列取 `localKey` 字典序最小）；节点少到整圈放得下时整圈均分，否则螺旋排；弧长间距保留 62（总览节点多、标签宽；节点半径已统一为 10） |
| 时间轴 | 年表散点图（0.6.0 起）：横向年份轴 + 年度点阵 + 关键节点（中心 + 高连线）错行标注 + 缺年份独立附录（「年份未知（N 篇）」面板，点阵横排）；不画边、拖拽即平移。旧版「按年份成列、缺年份进最左列」在库内大量条目无年份时压成一根竖线（适应视图 8%），已由 [ADR-0011](../adr/0011-timeline-dot-chart.md) 替换 |
| 力导向 | 可选。按墙钟预算 `overviewForceBudgetMs`（默认 3000ms）截停，**没收敛就在面板上写「没收敛」**。用总览专用受力档（`ZoteroGraphForce.OVERVIEW_DEFAULTS`：向心 0.02、chargeFactor 0.0015）+ 正方形模型框，图在框内自平衡成有机团、不贴矩形边；孤立节点不再钉死，和其他节点一起受力自然散到外围（见 `specs/graph-performance.md` §17） |

总览所有节点统一 10px 圆点（不按连线数区分大小，见 [`graph-canvas.md`](graph-canvas.md) §1）。

中心规则由 `modules/overview.js#pickCenter` 算好后作为显式 `center` 传给布局模块；
全图零边时状态栏说明「中心只是排版基准」，不假装有骨架（`centerIsFallback`）。

## 7. 入口与交互

- 入口：Zotero 主窗「查看」菜单 →「全库总览图谱…」。**不在**右键菜单（右键依赖当前选中条目，
  而总览恰恰是「不指定起点」的视图；分类/整库的切换放在窗口内，避免开窗选错上下文）。
- 范围下拉：`整个库` / `当前分类`。开窗时若捕获到分类上下文，默认当前分类；捕获不到则该选项禁用。
- 覆盖状态筛选（`全部 / 有记录 / 孤立`；无记录节点默认已隐藏，勾「显示无记录」后按普通节点参与筛选）替代种子视图的「库内状态」筛选；「关联度 ≥」阈值与年份筛选沿用
  （年份条件生效时未知年份节点不参与筛选，见 [`graph-canvas.md`](graph-canvas.md) §3）。
  （视觉重做第一批起，筛选全部即时生效：下拉 change 即筛，文本/滑块防抖后筛，不再需要「应用筛选」按钮。）
- **总览不自动选中节点**：没有起点时按数组顺序选第一个等于随机选中一篇，详情栏改为显示引导语，
  打开/导入按钮随之禁用（导出只依赖图上有没有节点）。用户点选后才显示详情与高亮路径。
- **总览默认不画连线**：全量边不写进 SVG；鼠标悬停节点时显示与它直接相连的边（按类型分图层），
  离开后收起；选中节点时保持显示其邻边并加路径高亮与方向箭头。悬停优先，键盘切选中会清掉悬停焦点。
- 复用且**不改动**的交互：点选、双击打开（`openSelected`）、拖拽节点/平移、滚轮缩放、适应视图、导出 CSV/SVG、主题跟随。
- 总览默认放射状，确定性布局下力参数行隐藏（先切到力导向才出现），把整行高度还给画布。
- 导出 CSV 的列在原有 8 列之后追加 `degree,inDegree,outDegree,fetched`，**前 8 列语义不变**（老脚本继续能读）。

## 8. 明确不做

- **不在总览里补抓**：无记录节点不给「开始抓取」按钮。批量补抓要处理网络、限流、进度、中断、覆盖旧记录，
  属于另一件事；补抓仍走原来的单种子入口（右键「生成文献关联图谱…」），抓完再开总览就多出边。
- 不做全库共引矩阵、不做社区发现、不做聚类着色。

## 9. 验收对照

见 [`docs/assets/verification/overview-session.txt`](../assets/verification/overview-session.txt) 与
[`README.md`](../assets/verification/README.md) 里的 `overview-*` 截图；性能数字见
[`graph-performance.md`](graph-performance.md) §9。
