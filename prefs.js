pref("extensions.zotero-graph.provider", "openalex");
pref("extensions.zotero-graph.apiKey", "");
pref("extensions.zotero-graph.maxCandidates", 400);
pref("extensions.zotero-graph.maxCitingPapers", 20);
pref("extensions.zotero-graph.maxNodes", 300);
pref("extensions.zotero-graph.minShared", 2);
pref("extensions.zotero-graph.maxEdgesPerNode", 6);
pref("extensions.zotero-graph.cacheDays", 14);
// 单侧（引用 / 被引）最多保存多少条记录；超出部分不写入磁盘，并在条目面板明示截断数量
pref("extensions.zotero-graph.maxRecordsPerType", 300);
pref("extensions.zotero-graph.scope", "currentLibrary");
// 总览图的上限：与单种子视图的 maxNodes 分开，避免几百篇的分类被 300 截断
pref("extensions.zotero-graph.overviewMaxNodes", 600);
// 总览力导向的墙钟预算（毫秒）：0 表示不设预算、跑到收敛为止。
// d3-force 引擎下 300 节点约 1.1s、500 节点约 2.3s 收敛，默认 3s 留作慢机器上的兜底
// （真机 154 节点 0.96s 收敛）；超过预算会截停并在面板上明写未收敛
// （见 docs/specs/graph-performance.md 0.5.0 一节）
pref("extensions.zotero-graph.overviewForceBudgetMs", 3000);
// 每帧力导向步进的时间预算（毫秒）：每帧迭代轮数还有 2–5 的上限，这里再兜住
// 单帧墙钟，避免大图遇到慢机器时掉帧；超预算只把本帧拆成多帧，总步进序列不变。
pref("extensions.zotero-graph.layoutFrameBudgetMs", 8);
// 边数阈值：图里边数 <= 阈值默认显示全部连线，> 阈值默认隐藏全部连线（可在工具栏
// 「显示连线」临时强制显示）。默认 240 对应 Gecko 软件光栅实测的流畅上限：240 条边
// 以内一帧绘制增量约 1ms，2937 条边会到 ~130ms/帧（见 docs/specs/graph-performance.md §14/§19）
pref("extensions.zotero-graph.edgeCountThreshold", 240);
// 云端同步（借道 Zotero 官方数据同步的独立笔记通道）：默认关闭，由设置页手动开启。
// 开启后会在个人文库建专用分类「Zotero Graph Links · 同步数据（请勿删除）」并写入同步笔记。
pref("extensions.zotero-graph.syncEnabled", false);
// 本地写入后延迟多久推送（毫秒）：合并短时间内连续保存，避免一改一连串写修订
pref("extensions.zotero-graph.syncDebounceMs", 1500);
// 新建条目时自动生成引用和被引用数据：默认关闭（会联网请求 OpenAlex，批量导入需避免刷请求）；
// 设置页「自动获取」分组里可开启，开启后新建普通文献条目会自动拉取并保存引用/被引数据
pref("extensions.zotero-graph.autoFetchOnNewItem", false);
