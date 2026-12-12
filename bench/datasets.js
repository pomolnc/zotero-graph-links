/**
 * 图谱性能基线用的固定数据集。
 *
 * 为什么要造数据集而不是抓真库：性能对比必须可重跑、可复现，而真库内容会变。
 * 这里的比例照真实构图结果来（实测 55 节点 / 220 边 ≈ 4 边/节点：种子边 1 条/节点
 * + 相似边 3 条/节点），节点相似度分布在 0.35–0.85（种子边），相似边均值约 0.10，
 * 与 specs/graph-canvas.md 记录的实测口径一致。
 *
 * 唯一随机源是固定种子的 mulberry32：同一 n 每次生成的图完全相同（含边集与
 * 遍历顺序），这样"改造前 / 改造后"跑的是同一份输入。
 */
var ZoteroGraphBenchData = {
  SIZES: [60, 150, 300, 500],

  // 主题标签：真库里的标题是这种混合中英文的长文本，顺便压一压标签截断与字体测量
  CLUSTERS: [
    'Transformer 注意力机制', '目标检测与分割', '图神经网络', '强化学习与规划',
    '语音识别与合成', '推荐系统召回', '联邦学习隐私', '知识图谱推理',
    '姿态估计与动作识别', '多模态预训练', '扩散生成模型', '时序预测',
    '机器人操作学习', '文本检索与排序', '医学影像分析', '对比学习表征',
    '自动机器学习', '代码生成'
  ],

  rng(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  },

  /**
   * @param {number} n 节点总数（含 1 个种子）
   * @returns {{nodes: Array, edges: Array}} 与 buildGraph 输出同构
   */
  makeGraph(n) {
    const rnd = this.rng(7919 * n + 13);
    const clusterCount = Math.max(2, Math.round(n / 30));
    const nodes = [];
    const edges = [];

    nodes.push({
      id: 'W-seed',
      paperId: 'W-seed',
      title: '种子文献：Attention Is All You Need',
      authors: [{ name: 'Vaswani' }],
      year: 2017,
      venue: 'NeurIPS',
      citationCount: 128000,
      externalIds: { DOI: '10.48550/arXiv.1706.03762' },
      relation: 'seed',
      local: { level: 'matched', reason: 'seed item', score: 1, item: null }
    });

    for (let i = 1; i < n; i++) {
      const cluster = i % clusterCount;
      const sim = 0.35 + rnd() * 0.5;
      const roll = rnd();
      const level = roll < 0.25 ? 'matched' : roll < 0.33 ? 'ambiguous' : 'missing';
      const node = {
        id: 'W' + (10000 + i),
        paperId: 'W' + (10000 + i),
        title: this.CLUSTERS[cluster % this.CLUSTERS.length] + '：第 ' + i
          + ' 篇代表性工作与后续扩展研究',
        authors: [{ name: 'Author ' + i }],
        year: 1998 + Math.floor(rnd() * 29),
        venue: 'Venue ' + (i % 17),
        citationCount: Math.floor(Math.exp(rnd() * 9)),
        externalIds: { DOI: '10.1000/bench.' + i },
        relation: 'reference',
        local: { level, reason: level === 'missing' ? '' : 'title match', score: 0.9, item: null }
      };
      nodes.push(node);
      edges.push({
        source: 'W-seed',
        target: node.id,
        sim,
        sharedRef: 0,
        sharedCite: 0,
        kind: 'seed'
      });
    }

    // 相似边：簇内密、簇间稀。总量按 3 条/节点配平，与真实构图 4 边/节点对齐。
    const clusterSize = (n - 1) / clusterCount;
    const intraPairs = clusterCount * (clusterSize * (clusterSize - 1) / 2);
    const targetSimilarityEdges = 3 * (n - 1);
    const pIntra = Math.min(0.95, targetSimilarityEdges * 0.9 / Math.max(1, intraPairs));
    const pInter = Math.min(0.5, targetSimilarityEdges * 0.1 / Math.max(1, (n - 1) * (n - 2) / 2 - intraPairs));

    for (let i = 1; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const same = (i % clusterCount) === (j % clusterCount);
        if (rnd() >= (same ? pIntra : pInter)) continue;
        edges.push({
          source: nodes[i].id,
          target: nodes[j].id,
          sim: 0.02 + rnd() * 0.22,
          sharedRef: 2,
          sharedCite: 0,
          kind: 'similarity'
        });
      }
    }

    return { nodes, edges };
  }
};

if (typeof module !== 'undefined' && module.exports) module.exports = ZoteroGraphBenchData;
