/**
 * 力导向布局：只算坐标，不碰 DOM、不碰 Zotero。
 *
 * 引擎是随包分发的 d3-force v3（modules/d3-force.bundle.js，挂全局 ZoteroGraphD3Force）。
 * 本文件是适配层：保留改造前 ZoteroGraphForce 的对外接口与布局对象形状，内部把
 * 斥力 / 连线 / 向心 / 碰撞交给 d3-force 的力与速度积分器，自己只管：
 *   - 初始坐标与钉死状态（positions > node.x/y > 确定性螺旋）
 *   - 模型边界夹取
 *   - 按规模标定后的力参数（params 按引用持有，滑块改动下一轮生效）
 *   - 手动 tick 调度（不启动 d3 内置 timer，收敛后不空转）
 *   - 拖拽档 alpha 稳态与松手归零
 *
 * 确定性：d3 的 jiggle 随机源固定为自带的 LCG，初始坐标只由索引与输入决定，
 * 同输入 + 固定 tick 次数两次结果逐位一致（tests/fixtures/force-60-t277.json）。
 */
var ZoteroGraphForce = {
  ENGINE: 'd3-force@3.0.1',

  DEFAULTS: {
    // 力参数默认值与设置面板、规格文档保持一致
    repulsion: 2600,
    attraction: 0.025,
    linkDistance: 200,
    // 速度阻尼：沿用改造前每轮 vx *= 0.84；映射到 d3 的 velocityDecay 要取 1 - damping
    damping: 0.84,
    gravity: 0.0015,
    // alpha 每 tick 乘这个系数。旧实现 0.986 要 277 轮才到 alphaMin；d3 默认约 300 轮
    // 从 1 到 0.001，这里取 0.9772（约 170 轮到 alphaMin=0.02），收敛墙钟落在 <2s 判据内，
    // 同时保留足够多轮让 d3 的碰撞与连线把图排开。
    alphaDecay: 0.9772,
    alphaMin: 0.02,
    alphaStart: 1,
    // 拖拽时把 alpha 托在这个低档：邻居持续响应，但不会每次移动都把 alpha 拉回接近满值
    dragAlphaFloor: 0.06,
    // 按住不动（这一帧没有 wakeDrag 脉冲）时每 tick 额外乘这个系数：约 5 轮就从低档
    // 落到 alphaMin 并停住调度；指针一动会立刻重新唤醒到 dragAlphaFloor。
    dragIdleDecay: 0.8,
    // 节点内容与模型框的最小间距（圆心还会再按节点半径/标签占位内缩，见 nodeExtents）
    marginX: 40,
    marginY: 30,
    // 边界夹取把节点半径、描边和标签占位也算进去（只夹圆心会让圆/文字伸出模型框）。
    // 标签尺寸按 content/graph.js#nodeLabel 的显示口径估算（截 20 字符、11px、居中写在圆下方）；
    // 布局模块不读 DOM，估算宁可略宽，不漏出边界。
    labelMaxChars: 20,
    labelAsciiWidth: 6.2,
    labelWideWidth: 11,
    labelOffset: 14,
    labelDescender: 3,
    strokePad: 2,
    // 连续几轮最大位移小于亚像素阈值就认为收敛
    quietMove: 0.25,
    quietRounds: 3,
    // d3 forceManyBody 的力是 1/r 长程力，旧的精确斥力是 1/r² 短程力，量纲不能直接照搬。
    // 令 d3 在特征间距 linkDistance·scale 上的斥力与旧式 repulsion/d² 同量级：
    //   |charge| / (linkDistance·scale) = repulsion / (linkDistance·scale)²
    // 得 |charge| = repulsion · scale · chargeFactor（60 档 13，300 档 29，500 档 37.5）。
    // 若跟着旧的 repulsion·scale² 走，1/r 长程力会让大图被整体推到模型边界堆成方框。
    chargeFactor: 0.005,
    // 四叉树近似精度；d3 默认 0.9，这里沿用旧实现的 0.7（近似更保守）
    theta: 0.7,
    // 远距截断：4 × 标定后的连线目标长度（60 档 800px、300 档约 1790px）。
    // 超出该距离的节点不互相施加斥力，避免远端组件被无限拉扯，也顺手降复杂度。
    distanceMaxFactor: 4,
    // 碰撞：节点半径 + 固定间隙（按中心距计为两边半径之和 + 间隙）；标签不是碰撞体。
    // d3 的碰撞力直接修正速度、不乘 alpha；强度 0.5 一轮迭代在四档数据集上实测仍不重叠
    // （60/150/300/500 最近间隙仍有 ~5.6px），拖拽时靠阻尼逐帧推开，邻居不会被一下弹出去。
    collideGap: 6,
    collideStrength: 0.5,
    collideIterations: 1,
    // 节点没有显式半径时的兜底（引擎单测直接传裸节点；UI 会传真实半径）
    defaultRadius: 10,
    // 每帧时间预算由调用方按帧传入；0 表示不限（单测与离线脚本按固定步数跑）
    frameBudgetMs: 0,
    // 参考尺寸：60 节点恰好铺满 800×600，其它规模按面积等比例放大
    baseWidth: 800,
    baseHeight: 600,
    baseNodes: 60
  },

  /**
   * 全库总览专用受力档（种子视图仍用 DEFAULTS，滑块与黄金轨迹不动）。
   *
   * 总览节点多、没有种子边牵引：默认档的 1/r 长程斥力远强于向心引力，图会一路膨胀到
   * 模型框边界，被硬夹取后沿四条边堆成一圈矩形边框（441 节点实测 143 处贴边）。
   * 向心加强、斥力减弱后，图在框内自平衡成「中心密、外围疏」的有机团；孤立节点不再
   * 钉死，交给同一套力自然落到外围稀疏处。配合正方形模型框（见 content/graph.js#makeLayout），
   * 不再出现矩形外轮廓。改这两个数会改总览的布局形状，改完要在真库总览复验。
   */
  OVERVIEW_DEFAULTS: {
    gravity: 0.02,
    chargeFactor: 0.0015
  },

  /**
   * 大种子图（节点数 ≥ LARGE_MIN_NODES）专用受力档。
   *
   * 默认档是 60 节点手感：节点上百后 1/r 斥力随节点数累加，平衡尺寸很快撑满模型框，
   * 被边界夹取后沿上下边堆成直线（221 节点真实种子图 6 处贴边、300 节点 25 处）。
   * 向心略加强、斥力减到 2/5，团落在框内约五到七成，不碰边界也不缩成一点。
   * 小图（尤其 60 节点黄金轨迹）仍走 DEFAULTS，滑块手感与既有形状不变。
   */
  LARGE_MIN_NODES: 100,
  LARGE_DEFAULTS: {
    gravity: 0.01,
    chargeFactor: 0.002
  },

  algorithms: ['auto', 'd3', 'd3-force'],

  /** 引擎依赖是否完整；缺 bundle 时 create 会明确抛错，由 UI 写到可见横幅 */
  available() {
    const d3 = typeof ZoteroGraphD3Force !== 'undefined' ? ZoteroGraphD3Force : null;
    if (!d3) return false;
    return ['forceSimulation', 'forceLink', 'forceManyBody', 'forceCollide', 'forceX', 'forceY']
      .every(name => typeof d3[name] === 'function');
  },

  requireEngine() {
    if (!this.available()) {
      throw new Error('力导向引擎未加载：缺少 modules/d3-force.bundle.js（请重装插件或检查打包清单）');
    }
    return ZoteroGraphD3Force;
  },

  /**
   * 模型空间：800×600 只当视图比例。节点多了必须给它更大的地方，
   * 否则 300 个节点全挤在固定框里，画出来就是一团糊。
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
   * @param {Map|object} [spec.radii] 可选节点半径表（id → r），不写回原节点
   * @param {string} [spec.algorithm] 'auto' | 'd3' | 'd3-force'
   */
  create(spec) {
    const d3 = this.requireEngine();
    const cfg = Object.assign({}, this.DEFAULTS, spec.config || {});
    const count = (spec.nodes || []).length;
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

    const algorithmInput = spec.algorithm || 'auto';
    if (this.algorithms.indexOf(algorithmInput) < 0) {
      throw new Error('未知布局算法：' + algorithmInput);
    }
    const algorithm = 'd3-force';

    const nodes = (spec.nodes || []).map((node, index) => {
      const fixed = positions.get(node.id);
      // 初始坐标优先级：positions 里显式钉死 > 节点自带的 x/y（复用上一版布局）> 阿基米德螺旋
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
        r: this.radiusFor(node, spec.radii, cfg),
        // 钉死节点用 fx/fy 锁住；自由节点显式置 null，避免旧字段把节点意外钉住
        fx: pinned ? x : null,
        fy: pinned ? y : null
      });
    });
    const byID = new Map(nodes.map(node => [node.id, node]));
    const edges = [];
    // 每个节点的边界占位只算一次（标签/半径不随物理步进变化）
    const extents = nodes.map(node => this.nodeExtents(node, cfg));
    const links = [];
    for (const edge of (spec.edges || [])) {
      const a = byID.get(edge.source);
      const b = byID.get(edge.target);
      // 缺失端点的边忽略，不能让整图崩
      if (!a || !b) continue;
      edges.push(Object.assign({}, edge, { original: edge, a, b }));
      // d3 forceLink 初始化时会把 link.source / link.target 改写成节点对象；
      // 边副本的 source/target 必须保持字符串 ID（选中、导出、方向箭头都靠它），
      // 所以给 d3 单独一份 link 对象。
      links.push({ source: a, target: b, sim: edge.sim || 0 });
    }

    const simulation = d3.forceSimulation(nodes);
    // 立刻停掉 d3 自带的 timer：调度权归调用方，避免后台空转与双时钟
    simulation.stop();
    simulation.randomSource(this.makeRandom(1));
    simulation.alpha(cfg.alphaStart);
    simulation.alphaMin(cfg.alphaMin);
    // d3 的 alphaDecay 是「每 tick 损失比例」，旧配置是保留系数
    simulation.alphaDecay(1 - cfg.alphaDecay);
    simulation.alphaTarget(0);
    // d3 内部保存的是 velocityDecay = 1 - 入参（乘在速度上的保留系数是入参的补）
    simulation.velocityDecay(1 - cfg.damping);

    const layout = {
      nodes,
      edges,
      width,
      height,
      scale,
      params,
      config: cfg,
      _extents: extents,
      algorithm,
      quiet: 0,
      iterations: 0,
      dragging: false,
      lastMoved: 0,
      _wasDragging: false,
      _dragPulse: false,
      _prevX: new Float64Array(nodes.length),
      _prevY: new Float64Array(nodes.length)
    };

    const effective = this.effectiveParams(layout);
    const charge = d3.forceManyBody()
      .strength(effective.charge)
      .theta(cfg.theta)
      .distanceMin(1)
      .distanceMax(effective.distanceMax);
    const link = d3.forceLink(links)
      .id(link => link.id)
      .distance(item => effective.linkDistance * (1 - 0.6 * (item.sim || 0)))
      .strength(effective.attraction);
    const collide = d3.forceCollide()
      .radius(node => {
        const radius = Number.isFinite(node.r) ? node.r : cfg.defaultRadius;
        return radius + cfg.collideGap / 2;
      })
      .strength(cfg.collideStrength)
      .iterations(cfg.collideIterations);
    const fx = d3.forceX(width / 2).strength(effective.gravity);
    const fy = d3.forceY(height / 2).strength(effective.gravity);

    simulation
      .force('charge', charge)
      .force('link', link)
      .force('x', fx)
      .force('y', fy)
      .force('collide', collide);

    layout._d3 = { simulation, charge, link, collide, fx, fy };
    layout._paramSig = this.paramSignature(effective);

    // 对外仍以 layout.alpha / layout.alphaTarget 读写，背后直通 d3 simulation
    Object.defineProperty(layout, 'alpha', {
      enumerable: true,
      configurable: true,
      get() { return simulation.alpha(); },
      set(value) { simulation.alpha(Number(value)); }
    });
    Object.defineProperty(layout, 'alphaTarget', {
      enumerable: true,
      configurable: true,
      get() { return simulation.alphaTarget(); },
      set(value) { simulation.alphaTarget(Number(value)); }
    });
    return layout;
  },

  /** 节点半径：优先节点自带 r，其次 spec.radii，最后兜底默认值 */
  radiusFor(node, radii, cfg) {
    if (Number.isFinite(node.r) && node.r > 0) return node.r;
    if (radii) {
      const value = typeof radii.get === 'function' ? radii.get(node.id) : radii[node.id];
      if (Number.isFinite(value) && value > 0) return value;
    }
    return cfg.defaultRadius;
  },

  /** 与界面 nodeLabel 同口径的显示文本（布局不读 DOM，只按同一截断规则估宽） */
  labelText(node, config) {
    const cfg = config || this.DEFAULTS;
    const title = String(node && node.title != null ? node.title : 'untitled');
    const max = cfg.labelMaxChars;
    const short = title.length > max ? title.slice(0, max - 1) + '…' : title;
    return short + (node && node.relation === 'seed' ? ' [种子]' : '');
  },

  /** 估算 11px 居中标签的像素宽度：CJK/全角按 1em，其余按窄字符 */
  labelWidth(text, config) {
    const cfg = config || this.DEFAULTS;
    let width = 0;
    for (const ch of String(text || '')) {
      width += ch.codePointAt(0) > 0x2e80 ? cfg.labelWideWidth : cfg.labelAsciiWidth;
    }
    return width;
  },

  /**
   * 节点在模型坐标里的外接占位（相对圆心）：half 为左右各占多少，top/bottom 为上下。
   * 圆半径+描边兜底，标签在圆下方居中（基线 r+14，再留 3px 下伸部）。
   */
  nodeExtents(node, config) {
    const cfg = config ? Object.assign({}, this.DEFAULTS, config) : this.DEFAULTS;
    const rawRadius = Number.isFinite(node && node.r) && node.r > 0 ? node.r : cfg.defaultRadius;
    const r = rawRadius + cfg.strokePad;
    const text = node && node.label != null ? String(node.label) : this.labelText(node, cfg);
    const half = Math.max(r, this.labelWidth(text, cfg) / 2);
    const top = r;
    const bottom = Math.max(r, rawRadius + cfg.labelOffset + cfg.labelDescender);
    return { half, top, bottom };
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
   * 把一批外部坐标平移到目标模型框中心（保持相对布局不变）。
   *
   * 放射状/时间轴有自己的模型尺寸与原点，切回力导向时直接照抄坐标会把整团偏到框的
   * 一侧；弱向心拉不回来，随后扩展开来就顶到某两条边堆成直线（221 节点实测 61 处贴边）。
   * 只做平移不做缩放：相对排布仍连续，只是把外包框中心对齐到力场中心，让各向同性
   * 斥力从中心向四周均匀展开。
   */
  centerPositions(raw, width, height) {
    const map = this.normalizePositions(raw);
    if (!map.size) return [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of map.values()) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const dx = (Number.isFinite(width) ? width / 2 : 0) - (minX + maxX) / 2;
    const dy = (Number.isFinite(height) ? height / 2 : 0) - (minY + maxY) / 2;
    const out = [];
    for (const [id, p] of map) {
      out.push({ id, x: p.x + dx, y: p.y + dy, pinned: p.pinned });
    }
    return out;
  },

  /** 固定 LCG：d3 的 jiggle 在节点重合/零向量时取它，避免引入 Math.random 抖动 */
  makeRandom(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  },

  /**
   * 按规模标定后的实际受力参数。
   *
   * 保持改造前的标定口径：连线目标长度 ∝ 边长、排斥力 ∝ 边长²、向心引力 ∝ 1/边长。
   * 界面滑块上的数字仍是「60 节点参考档」下的手感。
   */
  effectiveParams(sim) {
    const scale = sim.scale || 1;
    const params = sim.params;
    const cfg = sim.config || this.DEFAULTS;
    const repulsion = params.repulsion * scale * scale;
    const linkDistance = params.linkDistance * scale;
    return {
      repulsion,
      attraction: params.attraction,
      linkDistance,
      gravity: cfg.gravity / scale,
      // d3 实际接到的电荷强度（负号=斥力）；单独给出便于单测与文档核对。
      // 随 scale 线性增长（而不是 repulsion 的 scale²），理由见 DEFAULTS.chargeFactor。
      charge: -repulsion * cfg.chargeFactor / scale,
      distanceMax: linkDistance * cfg.distanceMaxFactor
    };
  },

  paramSignature(effective) {
    return [effective.repulsion, effective.attraction, effective.linkDistance,
      effective.gravity, effective.charge, effective.distanceMax].join('|');
  },

  /** 参数按引用生效：只在数值变化时同步 d3 force，不重建 simulation、不重置坐标 */
  syncParams(sim) {
    const effective = this.effectiveParams(sim);
    const sig = this.paramSignature(effective);
    if (sig === sim._paramSig) return;
    sim._paramSig = sig;
    const cfg = sim.config;
    const d3Forces = sim._d3;
    d3Forces.charge.strength(effective.charge);
    d3Forces.charge.distanceMax(effective.distanceMax);
    // distance/strength 的 setter 会重算内部数组，不改变节点坐标与速度
    d3Forces.link.distance(item => effective.linkDistance * (1 - 0.6 * (item.sim || 0)));
    d3Forces.link.strength(effective.attraction);
    d3Forces.fx.strength(effective.gravity);
    d3Forces.fy.strength(effective.gravity);
  },

  /** 把 pinned 同步成 d3 认的 fx/fy；pinned 是唯一真相，避免旧 fx 残留钉住节点 */
  syncPins(sim) {
    for (const node of sim.nodes) {
      if (node.pinned) {
        if (node.fx == null) node.fx = node.x;
        if (node.fy == null) node.fy = node.y;
      }
      else {
        node.fx = null;
        node.fy = null;
      }
    }
  },

  nowMs() {
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  },

  /**
   * 指针移动时唤醒拖拽：把 alpha 托到低档并打一个「这一帧在动」的脉冲。
   * 只托到 dragAlphaFloor（不拉满）；不重建布局、不重置坐标。
   */
  wakeDrag(sim) {
    if (!sim) return;
    const cfg = sim.config || this.DEFAULTS;
    sim.alpha = Math.max(sim.alpha, cfg.dragAlphaFloor);
    sim.quiet = 0;
    sim._dragPulse = true;
  },

  /** 跑 iterations 轮物理步进；budgetMs 仅供 UI 限制单帧耗时，不影响步进序列 */
  tick(sim, iterations, budgetMs) {
    if (!sim) return { iterations: 0, moved: 0 };
    const cfg = sim.config;
    const count = Math.max(1, Math.round(iterations || 1));
    const budget = Number.isFinite(budgetMs) ? budgetMs : (cfg.frameBudgetMs || 0);
    const started = budget > 0 ? this.nowMs() : 0;
    // 脉冲按「帧」（一次 tick 调用）消费：这一帧内所有步进都保持拖拽低档
    const pulse = !!sim._dragPulse;
    sim._dragPulse = false;
    this.syncPins(sim);
    this.syncParams(sim);
    let moved = 0;
    let ran = 0;
    for (let i = 0; i < count; i++) {
      moved = this.step(sim, pulse);
      sim.iterations++;
      ran++;
      if (moved < cfg.quietMove) sim.quiet++;
      else sim.quiet = 0;
      if (budget > 0 && i < count - 1 && (this.nowMs() - started) >= budget) break;
    }
    sim.lastMoved = moved;
    return { iterations: ran, moved };
  },

  /** 单步：d3 力与积分 → 边界夹取 → 量最大位移 */
  step(sim, dragPulse) {
    const cfg = sim.config;
    const nodes = sim.nodes;
    const d3 = sim._d3;
    const simulation = d3.simulation;
    const prevX = sim._prevX;
    const prevY = sim._prevY;
    for (let i = 0; i < nodes.length; i++) {
      prevX[i] = nodes[i].x;
      prevY[i] = nodes[i].y;
    }

    if (sim.dragging) {
      // 脉冲帧：把 alpha 托在低档（每步重置，整帧稳定在 dragAlphaFloor）；
      // 没脉冲（按住不动）：加速衰减，几轮就到 alphaMin 并靠 shouldStop 停住调度。
      if (dragPulse || !sim._wasDragging) {
        simulation.alpha(cfg.dragAlphaFloor);
      }
      else {
        simulation.alpha(simulation.alpha() * cfg.dragIdleDecay);
      }
    }
    simulation.alphaTarget(0);
    simulation.tick(1);

    const extents = sim._extents;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.pinned) {
        // 钉死节点全程不动（调用方负责把它们摆进模型框，如总览孤立节点椭圆带）
        node.x = node.fx;
        node.y = node.fy;
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      // 边界按「节点外接占位」内缩：圆半径+描边、标签半宽/下伸都算进去，
      // 否则夹住圆心后圆和文字仍会伸出模型框
      const b = extents ? extents[i] : null;
      const half = b ? b.half : 0;
      const top = b ? b.top : 0;
      const bottom = b ? b.bottom : 0;
      const minX = cfg.marginX + half;
      const maxX = sim.width - cfg.marginX - half;
      if (minX > maxX) node.x = sim.width / 2;
      else if (node.x < minX) { node.x = minX; if (node.vx < 0) node.vx = 0; }
      else if (node.x > maxX) { node.x = maxX; if (node.vx > 0) node.vx = 0; }
      const minY = cfg.marginY + top;
      const maxY = sim.height - cfg.marginY - bottom;
      if (minY > maxY) node.y = sim.height / 2;
      else if (node.y < minY) { node.y = minY; if (node.vy < 0) node.vy = 0; }
      else if (node.y > maxY) { node.y = maxY; if (node.vy > 0) node.vy = 0; }
    }
    sim._wasDragging = !!sim.dragging;

    let moved = 0;
    for (let i = 0; i < nodes.length; i++) {
      const dx = nodes[i].x - prevX[i];
      const dy = nodes[i].y - prevY[i];
      const delta = Math.abs(dx) + Math.abs(dy);
      if (delta > moved) moved = delta;
    }
    return moved;
  },

  /** 收敛判据：alpha 到底，或连续若干轮几乎不动（拖拽静止时也能靠它停住调度） */
  shouldStop(sim) {
    if (!sim) return true;
    if (sim.alpha <= sim.config.alphaMin) return true;
    return sim.quiet >= sim.config.quietRounds;
  }
};
