/**
 * 图谱窗口的节点标签与标签预算（纯规则，不碰 DOM / Zotero 单例）。
 *
 * 2026-12-29 从 content/graph.js 抽出：标题截断、节点标签（种子后缀）、缩放档位常显标签数、
 * 按 labelRank 取预算内节点。ZoteroGraphUI 保留同名薄委托（shortLabel / nodeLabel /
 * labelBudget / pickLabeledNodes），窗口侧的调用点与单测入口不变。
 */
var ZoteroGraphLabels = {
  /** 标签默认截断长度（含省略号） */
  DEFAULT_MAX: 28,
  /** 种子节点标签后缀 */
  SEED_SUFFIX: ' [种子]',

  /** 标签截断：按词边界保留区分尾部（中文无空格则硬截），避免多条标签截成同一句 */
  shortLabel(title, max) {
    const limit = max === undefined ? this.DEFAULT_MAX : max;
    const s = String(title || 'untitled').trim();
    if (s.length <= limit) return s;
    const cut = s.slice(0, limit - 1);
    const sp = cut.lastIndexOf(' ');
    const head = sp >= limit * 0.6 ? cut.slice(0, sp) : cut;
    return head.replace(/[\s,;:.\-]+$/, '') + '…';
  },

  /** 节点标签：库内/疑似/未收录已用节点颜色区分，标签里只截断标题并给种子加后缀 */
  nodeLabel(node) {
    return this.shortLabel(node.title, this.DEFAULT_MAX)
      + (node.relation === 'seed' ? this.SEED_SUFFIX : '');
  },

  /** 缩放档位 → 常显标签数：缩得越小越少，避免大图缩略时满屏文字噪点 */
  labelBudget(k, overview) {
    const tiers = overview
      ? [[0.9, 40], [0.6, 16], [0.35, 8], [0, 4]]
      : [[0.9, 30], [0.6, 14], [0.35, 8], [0, 4]];
    const zoom = Number(k) || 1;
    for (const [min, n] of tiers) if (zoom >= min) return n;
    return 4;
  },

  /** 按 labelRank 取预算内的节点 id（选中/悬停始终在内；孤立点不占名额） */
  pickLabeledNodes(nodes, { budget, alwaysIds } = {}) {
    const keep = new Set(alwaysIds || []);
    const limit = Math.max(0, Math.floor(Number(budget) || 0));
    const rankOf = n => (Number.isFinite(n.labelRank) ? n.labelRank : Infinity);
    const ranked = (nodes || []).slice().sort((a, b) => {
      const ra = rankOf(a), rb = rankOf(b);
      if (ra === rb) return 0;
      return ra < rb ? -1 : 1;
    });
    for (const n of ranked) {
      if (keep.size >= limit) break;
      if (!Number.isFinite(n.labelRank)) continue;
      keep.add(n.id);
    }
    return keep;
  }
};
