/**
 * 力导向布局：只算坐标，不碰 DOM、不碰 Zotero。
 *
 * 分层意图：这个模块回答「怎么排」，`content/graph.js` 回答「怎么画」。
 * 以后要加放射状、时间轴这类确定性视图，只要按同一形状交出 { nodes, edges } 坐标，
 * 绘制层不用改；反过来，绘制层换实现也不影响这里。
 *
 * 两种算法：
 * - exact：所有节点两两算斥力，跟改造前逐位一致（60 节点档靠单测黄金样本守着）
 * - barnes-hut：四叉树近似，O(N log N)，节点数超过阈值时自动接管
 *
 * 全部确定性：同样的输入两次跑出同样的坐标（无随机数、无时间依赖、遍历顺序固定）。
 */
var ZoteroGraphForce = {
  DEFAULTS: {
    // 力参数默认值与设置面板、规格文档保持一致
    repulsion: 2600,
    attraction: 0.025,
    linkDistance: 200,
    // 速度阻尼、向心引力、alpha 衰减：改造前 makeLayout 里的常数，改了就不是同一套物理
    damping: 0.84,
    gravity: 0.0015,
    alphaDecay: 0.986,
    alphaMin: 0.02,
    alphaStart: 1,
    // 拖拽节点时把 alpha 托在 0.08：邻居要跟着动，但不能满功率乱飞
    dragAlphaFloor: 0.08,
    // 节点与模型框的最小间距
    marginX: 40,
    marginY: 30,
    // 连续几轮"几乎没动"就认为收敛（0.25px 是亚像素，看不出来）
    quietMove: 0.25,
    quietRounds: 3,
    // 超过这个规模改用四叉树近似：exact 在 400 节点约 8 万对/轮
    barnesHutAbove: 400,
    theta: 0.7,
    // 参考尺寸：60 节点恰好铺满 800×600，其它规模按面积等比例放大
    baseWidth: 800,
    baseHeight: 600,
    baseNodes: 60
  },

  /** 同一批数据必须每次排出同样的结果；这是单测断言的前提 */
  algorithms: ['exact', 'barnes-hut'],

  /**
   * 模型空间：800×600 只当视图比例。节点多了必须给它更大的地方，
   * 否则 300 个节点全挤在固定框里，画出来就是一团糊 —— 这不是布局算法能救的。
   */
  worldSize(nodeCount, opts) {
    const cfg = Object.assign({}, this.DEFAULTS, opts || {});
    const scale = Math.max(1, Math.sqrt(Math.max(1, nodeCount) / cfg.baseNodes));
    return {
      scale,
      width: cfg.baseWidth * scale,
      height: cfg.baseHeight * scale
    };
  },

  /**
   * @param {object} spec
   * @param {Array} spec.nodes  原图节点（只读，会被复制成布局节点）
   * @param {Array} spec.edges  原图边（只读，会被复制成布局边）
   * @param {object} [spec.params] 力参数对象，**按引用持有**：界面滑块改它即可实时生效
   * @param {object|Array} [spec.positions] 钉死的初始坐标 { id: {x,y} } 或 [{id,x,y}]
   * @param {string} [spec.algorithm] 'exact' | 'barnes-hut' | 'auto'
   */
  create(spec) {
    const cfg = Object.assign({}, this.DEFAULTS, spec.config || {});
    const count = (spec.nodes || []).length;
    // 世界尺寸只有两个来源：调用方显式给（放射状/时间轴视图会自己定框），
    // 或者按节点数算。只给 width 时高度沿用参考比例。
    const world = spec.width
      ? {
        width: spec.width,
        height: spec.height || cfg.baseHeight,
        scale: spec.width / cfg.baseWidth
      }
      : this.worldSize(count, cfg);
    const width = world.width;
    const height = world.height;
    const scale = world.scale;
    const params = spec.params || {
      repulsion: cfg.repulsion,
      attraction: cfg.attraction,
      linkDistance: cfg.linkDistance
    };
    const positions = this.normalizePositions(spec.positions);

    const nodes = (spec.nodes || []).map((node, index) => {
      const fixed = positions.get(node.id);
      // 初始坐标优先级：positions 里显式钉死的 > 节点自带的 x/y（复用上一版布局）> 阿基米德螺旋
      const hasOwn = Number.isFinite(node.x) && Number.isFinite(node.y);
      const x = fixed ? fixed.x : (hasOwn ? node.x : width / 2 + Math.cos(index * 2.399) * (120 + index * 4) * scale);
      const y = fixed ? fixed.y : (hasOwn ? node.y : height / 2 + Math.sin(index * 2.399) * (90 + index * 3) * scale);
      const pinned = fixed ? !!fixed.pinned : !!node.pinned;
      return Object.assign({}, node, {
        source: node,
        id: node.id,
        x,
        y,
        vx: 0,
        vy: 0,
        pinned,
        // 钉死节点每一轮都被写回 fx/fy，没给值就会变成 undefined
        fx: pinned ? x : node.fx,
        fy: pinned ? y : node.fy
      });
    });
    const byID = new Map(nodes.map(node => [node.id, node]));
    const edges = (spec.edges || []).map(edge => Object.assign({}, edge, {
      original: edge,
      a: byID.get(edge.source),
      b: byID.get(edge.target)
    })).filter(edge => edge.a && edge.b);

    let algorithm = spec.algorithm || 'auto';
    if (algorithm === 'auto') {
      algorithm = nodes.length > cfg.barnesHutAbove ? 'barnes-hut' : 'exact';
    }
    if (this.algorithms.indexOf(algorithm) < 0) {
      throw new Error('未知布局算法：' + algorithm);
    }

    return {
      nodes,
      edges,
      width,
      height,
      scale,
      params,
      config: cfg,
      algorithm,
      alpha: cfg.alphaStart,
      quiet: 0,
      iterations: 0,
      dragging: false,
      // 统计用：最近一轮最大位移与最后一次 tick 的耗时由调用方填
      lastMoved: 0
    };
  },

  normalizePositions(raw) {
    const map = new Map();
    if (!raw) return map;
    const list = Array.isArray(raw) ? raw : Object.keys(raw).map(id => Object.assign({ id }, raw[id]));
    for (const item of list) {
      if (!item || item.id == null) continue;
      if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
      map.set(item.id, { x: item.x, y: item.y, pinned: item.pinned });
    }
    return map;
  },

  /**
   * 规模标定后的实际受力参数。
   *
   * 为什么需要：连线目标长度是绝对像素值。60 个节点围着种子排一圈，弦长够用；
   * 300 个节点用同一段弦长就挤成球（实测截图见 bench/shots/exp-link200-300-light.png）。
   * 所以把「连线长度 ∝ 边长、排斥力 ∝ 边长²、向心引力 ∝ 1/边长」按同一个系数放大，
   * 平衡态的形状不变、尺度跟着世界走。60 节点档系数为 1，行为与改造前完全一致。
   *
   * 界面滑块上的数字仍是「60 节点参考档」下的力，不是放大后的实际值。
   */
  effectiveParams(sim) {
    const scale = sim.scale || 1;
    const params = sim.params;
    return {
      repulsion: params.repulsion * scale * scale,
      attraction: params.attraction,
      linkDistance: params.linkDistance * scale,
      gravity: sim.config.gravity / scale
    };
  },

  /** 跑 iterations 轮物理积分；返回这一批里的迭代数与最大位移 */
  tick(sim, iterations) {
    const count = Math.max(1, Math.round(iterations || 1));
    let moved = 0;
    for (let i = 0; i < count; i++) {
      moved = this.step(sim);
      sim.iterations++;
      if (moved < sim.config.quietMove) sim.quiet++;
      else sim.quiet = 0;
    }
    sim.lastMoved = moved;
    return { iterations: count, moved };
  },

  /** 单轮：斥力 → 引力 → 积分（顺序与改造前一致，浮点结果才能逐位相同） */
  step(sim) {
    const alpha = sim.alpha;
    const params = this.effectiveParams(sim);
    if (sim.algorithm === 'barnes-hut') {
      this.repulsionBarnesHut(sim, alpha, params.repulsion);
    }
    else {
      this.repulsionExact(sim, alpha, params.repulsion);
    }
    this.attraction(sim, alpha, params);
    const moved = this.integrate(sim, alpha, params.gravity);
    sim.alpha *= sim.config.alphaDecay;
    if (sim.dragging) sim.alpha = Math.max(sim.alpha, sim.config.dragAlphaFloor);
    return moved;
  },

  repulsionExact(sim, alpha, repulsion) {
    const nodes = sim.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 1) { dist2 = 1; dx = 0.1; dy = 0.1; }
        const force = (repulsion * alpha) / dist2;
        const dist = Math.sqrt(dist2);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx += fx; a.vy += fy;
        b.vx -= fx; b.vy -= fy;
      }
    }
  },

  /**
   * 四叉树近似：远处一簇节点当成一个质心，省掉逐对求和的 O(N²)。
   * 只对 squarish 的单元做聚合（size/dist < theta），近处的仍然递归到叶子，
   * 这样相邻节点的斥力精度不受影响 —— 视觉上跟 exact 没有区别。
   */
  repulsionBarnesHut(sim, alpha, repulsion) {
    const nodes = sim.nodes;
    const root = this.buildTree(nodes);
    const theta2 = sim.config.theta * sim.config.theta;
    for (let i = 0; i < nodes.length; i++) {
      this.applyTree(root, nodes, i, repulsion * alpha, theta2);
    }
  },

  buildTree(nodes) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      if (node.x < minX) minX = node.x;
      if (node.x > maxX) maxX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.y > maxY) maxY = node.y;
    }
    if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 1; maxY = 1; }
    const size = Math.max(maxX - minX, maxY - minY, 1) * 1.02;
    const root = {
      x: (minX + maxX) / 2 - size / 2,
      y: (minY + maxY) / 2 - size / 2,
      size,
      mass: 0,
      cx: 0,
      cy: 0,
      leaf: -1,
      kids: null
    };
    for (let i = 0; i < nodes.length; i++) this.insert(root, i, nodes, 0);
    this.summarize(root, nodes);
    return root;
  },

  insert(cell, index, nodes, depth) {
    if (cell.leaf === -1 && !cell.kids) {
      cell.leaf = index;
      return;
    }
    if (cell.leaf !== -1) {
      // 已经占位的叶子要裂开，把旧节点挪进子单元
      const existing = cell.leaf;
      cell.leaf = -1;
      if (!cell.kids) cell.kids = this.split(cell);
      this.place(cell, existing, nodes, depth + 1);
    }
    this.place(cell, index, nodes, depth + 1);
  },

  split(cell) {
    const half = cell.size / 2;
    const kids = [];
    for (let k = 0; k < 4; k++) {
      kids.push({
        x: cell.x + (k & 1 ? half : 0),
        y: cell.y + (k & 2 ? half : 0),
        size: half,
        mass: 0,
        cx: 0,
        cy: 0,
        leaf: -1,
        kids: null
      });
    }
    cell.cx = cell.x + cell.size / 2;
    cell.cy = cell.y + cell.size / 2;
    return kids;
  },

  place(cell, index, nodes, depth) {
    if (!cell.kids) cell.kids = this.split(cell);
    const node = nodes[index];
    const quad = (node.x >= cell.cx ? 1 : 0) + (node.y >= cell.cy ? 2 : 0);
    const kid = cell.kids[quad];
    // 坐标几乎重合时不再细分，退化成一个多点叶子
    if (depth > 30 && kid.leaf !== -1) {
      kid.extra = kid.extra || [];
      kid.extra.push(index);
      return;
    }
    this.insert(kid, index, nodes, depth + 1);
  },

  summarize(cell, nodes) {
    if (cell.leaf !== -1) {
      const node = nodes[cell.leaf];
      let mass = 1;
      let sx = node.x;
      let sy = node.y;
      for (const extra of cell.extra || []) {
        const other = nodes[extra];
        mass++;
        sx += other.x;
        sy += other.y;
      }
      cell.mass = mass;
      cell.cx = sx / mass;
      cell.cy = sy / mass;
      return;
    }
    if (!cell.kids) { cell.mass = 0; return; }
    let mass = 0;
    let sx = 0;
    let sy = 0;
    for (const kid of cell.kids) {
      this.summarize(kid, nodes);
      if (!kid.mass) continue;
      mass += kid.mass;
      sx += kid.cx * kid.mass;
      sy += kid.cy * kid.mass;
    }
    cell.mass = mass;
    if (mass) {
      cell.cx = sx / mass;
      cell.cy = sy / mass;
    }
  },

  applyTree(cell, nodes, index, repulsionAlpha, theta2) {
    if (!cell.mass) return;
    const node = nodes[index];
    if (cell.leaf !== -1) {
      if (cell.leaf === index) return;
      this.applyPair(node, cell.cx, cell.cy, 1, repulsionAlpha);
      for (const extra of cell.extra || []) {
        if (extra === index) continue;
        this.applyPair(node, nodes[extra].x, nodes[extra].y, 1, repulsionAlpha);
      }
      return;
    }
    const dx = cell.cx - node.x;
    const dy = cell.cy - node.y;
    const dist2 = dx * dx + dy * dy;
    // 自己所在的那个单元必须继续往下走，否则会把自己算进质心里
    const contains = node.x >= cell.x && node.x <= cell.x + cell.size
      && node.y >= cell.y && node.y <= cell.y + cell.size;
    if (!contains && cell.size * cell.size < theta2 * Math.max(dist2, 1e-9)) {
      this.applyPair(node, cell.cx, cell.cy, cell.mass, repulsionAlpha);
      return;
    }
    for (const kid of cell.kids) this.applyTree(kid, nodes, index, repulsionAlpha, theta2);
  },

  applyPair(node, x, y, mass, repulsionAlpha) {
    let dx = node.x - x;
    let dy = node.y - y;
    let dist2 = dx * dx + dy * dy;
    if (dist2 < 1) { dist2 = 1; dx = 0.1; dy = 0.1; }
    const force = (repulsionAlpha * mass) / dist2;
    const dist = Math.sqrt(dist2);
    node.vx += (dx / dist) * force;
    node.vy += (dy / dist) * force;
  },

  attraction(sim, alpha, params) {
    for (const edge of sim.edges) {
      const a = edge.a;
      const b = edge.b;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      // 相似度越高，目标连线越短：强关联的文献自然靠得近
      const target = params.linkDistance * (1 - 0.6 * (edge.sim || 0));
      const force = ((dist - target) / dist) * params.attraction * alpha;
      const fx = dx * force;
      const fy = dy * force;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }
  },

  integrate(sim, alpha, gravity) {
    const cfg = sim.config;
    const width = sim.width;
    const height = sim.height;
    const g = gravity == null ? cfg.gravity : gravity;
    let moved = 0;
    for (const node of sim.nodes) {
      if (node.pinned) {
        node.x = node.fx;
        node.y = node.fy;
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx += (width / 2 - node.x) * g * alpha;
      node.vy += (height / 2 - node.y) * g * alpha;
      node.vx *= cfg.damping;
      node.vy *= cfg.damping;
      node.x = Math.max(cfg.marginX, Math.min(width - cfg.marginX, node.x + node.vx));
      node.y = Math.max(cfg.marginY, Math.min(height - cfg.marginY, node.y + node.vy));
      const step = Math.abs(node.vx) + Math.abs(node.vy);
      if (step > moved) moved = step;
    }
    return moved;
  },

  /** 收敛判据：alpha 到底，或连续若干轮几乎不动（数值还在动但看不出来） */
  shouldStop(sim) {
    if (!sim) return true;
    if (sim.alpha <= sim.config.alphaMin) return true;
    return sim.quiet >= sim.config.quietRounds;
  }
};
