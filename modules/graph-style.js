/**
 * 图谱节点样式常量与映射（图谱窗口与离线查看器共用）：只算数值，不碰 DOM/Zotero。
 *
 * 为什么要单独成模块：节点半径与「关联度 → 透明度」的映射同时在 content/graph.js 与
 * offline/graph-template.html 里用。以前各写一份，每次调样式都要两处同步；
 * 收拢到这里后两边只引用同一份公式。本文件零依赖，两边都能直接加载。
 */
var ZoteroGraphStyle = {
  // 节点统一半径（模型 px）：库总览与文献图谱都用同一种小圆点，不再按连线数/关联度分大小
  NODE_RADIUS: 10,
  // 关联度 → 透明度：低于 SIM_MIN 落到 FLOOR（更淡也是同一档），高于 SIM_MAX 完全不透明，
  // 中间线性；区间按实测种子边 0.35–0.85 取
  OPACITY_FLOOR: 0.25,
  SIM_MIN: 0.35,
  SIM_MAX: 0.85,

  /** 节点圆点半径：所有视图统一 */
  nodeRadius() {
    return this.NODE_RADIUS;
  },

  /** 关联度 → 圆点透明度：关联度越高越不透明（越明显） */
  opacityFromSim(sim) {
    const value = Number(sim) || 0;
    const t = Math.max(0, Math.min(1,
      (value - this.SIM_MIN) / (this.SIM_MAX - this.SIM_MIN)));
    return this.OPACITY_FLOOR + (1 - this.OPACITY_FLOOR) * t;
  }
};
