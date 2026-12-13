pref("extensions.zotero-graph.provider", "openalex");
pref("extensions.zotero-graph.apiKey", "");
pref("extensions.zotero-graph.maxCandidates", 400);
pref("extensions.zotero-graph.maxCitingPapers", 20);
pref("extensions.zotero-graph.maxNodes", 300);
pref("extensions.zotero-graph.minShared", 2);
pref("extensions.zotero-graph.maxEdgesPerNode", 6);
pref("extensions.zotero-graph.cacheDays", 14);
pref("extensions.zotero-graph.scope", "currentLibrary");
// 总览图的上限：与单种子视图的 maxNodes 分开，避免几百篇的分类被 300 截断
pref("extensions.zotero-graph.overviewMaxNodes", 600);
// 总览力导向的墙钟预算（毫秒）：0 表示不设预算、跑到收敛为止。
// 300 节点收敛约 2.7s、500 节点约 11s，默认 3s 让 300 档能收完、500 档截停在
// 明确告知的状态（见 docs/specs/graph-performance.md）
pref("extensions.zotero-graph.overviewForceBudgetMs", 3000);
