/**
 * 确定性布局：放射状与时间轴。只算坐标，不碰 DOM、不碰 Zotero。
 *
 * 与 force-layout.js 同一分层意图，返回**同形的布局对象**，绘制层不用改一行：
 * 区分点只有 `mode` / `deterministic` 两个字段，`content/graph.js` 据此决定要不要起
 * rAF 循环。
 *
 * 为什么不做成力导向的一个特例：力导向的形状是物理收敛出来的，初值、alpha 衰减、
 * 阻尼任何一项变化都会让「同一份数据两次排布不同」。这两种视图的全部价值就是
 * 可复现（用户要对比「上周这几篇在哪」），所以走闭式解 —— 见 ADR-0008。
 *
 * 确定性手段：无随机数、无时间依赖、无对象键遍历顺序依赖；所有排序都以输入索引
 * 升序作为最终 tie-break；角度只由 Math.cos/sin 与索引算术得出。
 */
var ZoteroGraphLayoutModes = {
  MODES: ['force', 'radial', 'timeline'],

  CONST: {
    // 弧长间距（模型 px）：节点直径最多 50，留出相邻间隙。半径不足时靠加圈解决，
    // 绝不给节点压缩间距 —— 压缩的结果在 300 节点时就是一团糊。
    minArc: 46,
    // 螺旋绕一圈的半径增量。取 64 而不是 46：环间要放得下节点下方的标签（约 25px）
    ringStep: 64,
    // 种子到第一跳层的径向余量：种子半径 25 + 标签高度，再留一档
    seedGap: 140,
    // 多种子时种子所在圆的半径；8 个种子时相邻弧长 56，刚好不压住 50px 的种子节点
    seedSpread: 72,
    // 关联度分档边界。真实数据种子边 sim 在 0.35–0.85、中位 0.45，
    // 这样切出来大约是 2:3:5 的三档，正好把「强/中/弱」拉开
    tierStrong: 0.60,
    tierMid: 0.45,
    // 时间轴列宽/行高（模型 px）。列宽必须自适应：固定 148 时 29 个年份列会把世界
    // 拉到 4400px 宽，适应视图后缩放只剩 0.18，节点糊成一个像素点。
    // 下限 56 是节点直径（最大 50）不能互相压住的红线，上限 148 是少列时别拉得太空。
    colWMin: 56,
    colWMax: 148,
    rowHMin: 64,
    rowHMax: 72,
    // 列宽/行高自适应用的参考画布：按这个宽度分列，适应视图后缩放在可用区间
    colBudget: 900,
    rowBudget: 560,
    margin: 60,
    // 年份合理区间：之外的（null / '' / 0 / 明显错录）都算缺年份
    yearMin: 1000,
    yearMax: 2200
  },

  isDeterministic(layout) {
    return !!(layout && layout.deterministic);
  },

  isKnownMode(mode) {
    return this.MODES.indexOf(mode) >= 0;
  },

  /** 统一入口：mode 取 'radial' | 'timeline'；'force' 由 ZoteroGraphForce 自己处理 */
  create(mode, spec) {
    if (mode === 'radial') return this.radial(spec);
    if (mode === 'timeline') return this.timeline(spec);
    throw new Error('未知的确定性布局模式：' + mode);
  },

  // ---- 公共输入处理 ----

  /**
   * 把原图摊成布局模块要用的形态：节点下标记、边端点下标、邻接表、到种子的关联度。
   * 边一律按输入顺序处理，邻接表里的邻接顺序因此也是确定的（BFS 顺序靠它）。
   */
  prepare(spec) {
    const srcNodes = spec.nodes || [];
    const srcEdges = spec.edges || [];
    const count = srcNodes.length;
    const indexOf = new Map();
    for (let i = 0; i < count; i++) indexOf.set(srcNodes[i].id, i);

    const seeds = [];
    for (let i = 0; i < count; i++) {
      if (srcNodes[i].relation === 'seed') seeds.push(i);
    }
    // 全库总览没有种子，中心由调用方按规则算好后用 spec.center 传进来（度数最大，
    // 并列取 localKey 字典序，规则在 modules/overview.js#pickCenter 里且有单测）。
    // 这里刻意不接受「不传就取第一个」——那会让图中心随条目顺序漂移。
    let centerRule = null;
    let seedFallback = false;
    if (!seeds.length && spec.center != null && indexOf.has(spec.center)) {
      seedFallback = true;
      centerRule = 'explicit';
      seeds.push(indexOf.get(spec.center));
    }
    // 没有显式中心（外来数据、筛选后的残图）才退化成「度数最大的节点」，
    // 并按输入索引取最小的那个，保证兜底路径也是确定的。
    else if (!seeds.length && count) {
      seedFallback = true;
      centerRule = 'degree';
      const degree = new Array(count).fill(0);
      for (const edge of srcEdges) {
        const a = indexOf.get(edge.source);
        const b = indexOf.get(edge.target);
        if (a == null || b == null || a === b) continue;
        degree[a]++;
        degree[b]++;
      }
      let best = 0;
      for (let i = 1; i < count; i++) if (degree[i] > degree[best]) best = i;
      seeds.push(best);
    }
    const seedSet = new Set(seeds.map(i => srcNodes[i].id));

    // 到「任一」种子的最大关联度：多种子时取最大值，与 UI 的 simToSeed 同口径
    const simOf = new Map();
    for (const edge of srcEdges) {
      const sim = Number(edge.sim) || 0;
      if (seedSet.has(edge.source)) {
        simOf.set(edge.target, Math.max(simOf.get(edge.target) || 0, sim));
      }
      if (seedSet.has(edge.target)) {
        simOf.set(edge.source, Math.max(simOf.get(edge.source) || 0, sim));
      }
    }

    const adjacency = [];
    for (let i = 0; i < count; i++) adjacency.push([]);
    for (const edge of srcEdges) {
      const a = indexOf.get(edge.source);
      const b = indexOf.get(edge.target);
      if (a == null || b == null || a === b) continue;
      adjacency[a].push(b);
      adjacency[b].push(a);
    }

    return { srcNodes, srcEdges, count, indexOf, seeds, seedSet, simOf, adjacency, seedFallback, centerRule };
  },

  /** 关联度分档：0 强 / 1 中 / 2 弱。种子恒为 0 */
  tierOf(sim) {
    if (sim >= this.CONST.tierStrong) return 0;
    if (sim >= this.CONST.tierMid) return 1;
    return 2;
  },

  /** 多源 BFS：跳数 0 是全部种子，-1 是没有任何边连通到种子的孤立节点 */
  hops(prep) {
    const { count, seeds, adjacency } = prep;
    const hop = new Array(count).fill(-1);
    const queue = [];
    for (const seed of seeds) {
      hop[seed] = 0;
      queue.push(seed);
    }
    let head = 0;
    while (head < queue.length) {
      const v = queue[head++];
      const next = hop[v] + 1;
      for (const w of adjacency[v]) {
        if (hop[w] >= 0) continue;
        hop[w] = next;
        queue.push(w);
      }
    }
    return { hop, order: queue };
  },

  /**
   * 布局对象的外壳，字段与 ZoteroGraphForce.create 对齐。
   * alpha 给 0、config 给收敛阈值：万一有人对确定性布局调 shouldStop/tick，
   * 判定是「已收敛」，不会凭空跑一遍物理把坐标弄乱。
   */
  shell(spec, prep, extra) {
    const byID = new Map();
    for (const node of extra.nodes) byID.set(node.id, node);
    const edges = [];
    for (const edge of prep.srcEdges) {
      const a = byID.get(edge.source);
      const b = byID.get(edge.target);
      if (!a || !b) continue;
      edges.push(Object.assign({}, edge, { original: edge, a, b }));
    }
    return Object.assign({
      edges,
      scale: 1,
      params: spec.params || { repulsion: 2600, attraction: 0.025, linkDistance: 200 },
      config: { alphaMin: 0.02, quietRounds: 3 },
      alpha: 0,
      quiet: 0,
      iterations: 0,
      dragging: false,
      lastMoved: 0,
      deterministic: true,
      warnings: prep.seedFallback ? ['未找到种子节点，已按度数最大规则选中心'] : [],
      centerRule: prep.centerRule
    }, extra, { algorithm: extra.mode });
  },

  /**
   * 放射状：同心环，半径 = (跳数, 关联度档) 二级排序后沿螺旋铺开。
   *
   * 为什么用螺旋而不是「每层一个正圆」：真实构图会给每个候选补一条种子边，
   * 于是几百个候选全是 hop 1，一个正圆根本放不下（周长 = n × 弧长间距），
   * 硬放就是把半径推到几千像素、适应视图后糊成一条线。螺旋保证任意一层的节点
   * 弧长间距恒定、半径只随 sqrt(n) 量级增长，同层多圈的半径差又刚好让视觉上
   * 读成「同心环 + 每环均布」。
   */
  radial(spec) {
    const prep = this.prepare(spec);
    // 弧长间距允许按口径放宽（总览的节点更大，46 会压住 50px 的圆）。不传就是原值，
    // 种子视图一个像素都不会变。
    const cfg = Number.isFinite(spec.minArc)
      ? Object.assign({}, this.CONST, { minArc: spec.minArc })
      : this.CONST;
    const { srcNodes, count, seeds, simOf } = prep;
    const { hop } = this.hops(prep);

    // 排序键：跳数升序 → 关联度档升序 → 输入索引升序（最后一项保证确定性）
    const seedIndexSet = new Set(seeds);
    const rank = new Array(count);
    for (let i = 0; i < count; i++) {
      const hi = hop[i];
      rank[i] = {
        i,
        hop: hi < 0 ? Infinity : hi,
        // 种子恒为最强档：它是原图里唯一「距离为零」的点，
        // 若跟着种子间的边权走，单种子时会被算成最弱档排到最外圈
        tier: seedIndexSet.has(i) ? 0 : this.tierOf(simOf.get(srcNodes[i].id) || 0),
        isolated: hi < 0
      };
    }
    const sorted = rank.slice().sort((a, b) => {
      if (a.hop !== b.hop) return a.hop < b.hop ? -1 : 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.i - b.i;
    });

    const nodeByIndex = new Array(count);
    const radiusOf = new Array(count).fill(0);
    const ringOf = new Array(count).fill(0);
    const angleOf = new Array(count).fill(0);

    // 种子：单种子就在原点；多种子按输入顺序在同一圆上均分，起点正上方
    const seedList = seeds.slice().sort((a, b) => a - b);
    const seedRing = seedList.length > 1 ? cfg.seedSpread : 0;
    for (let k = 0; k < seedList.length; k++) {
      const index = seedList[k];
      const angle = seedList.length > 1
        ? -Math.PI / 2 + (2 * Math.PI * k) / seedList.length
        : -Math.PI / 2;
      radiusOf[index] = seedRing;
      angleOf[index] = angle;
      ringOf[index] = 0;
    }

    // 非种子按排序顺序沿螺旋铺：每走满一个 minArc 的弧长就前进一个角度，
    // 绕满一圈就抬一个 ringStep。这样弧长间距恒定，半径别无谓地放大。
    let radius = seedRing > 0 ? seedRing + cfg.seedGap : cfg.seedGap;
    let angle = -Math.PI / 2;
    let ring = 1;
    const identity = -Math.PI / 2 + 2 * Math.PI;
    const placed = [];

    // 总览的小图（分类里三五篇）按螺旋铺会全挤在一条弧上：3 个点占 1 弧度，
    // 旁边一大片空白，看上去像没排开。节点数少到整圈放得下时改成整圈均分——
    // 排序口径不变，只把角度按个数等分。放不下就退回螺旋，绝不压缩弧长间距。
    const plain = sorted.filter(item => !item.isolated && hop[item.i] !== 0);
    const evenCapacity = Math.floor((2 * Math.PI * radius) / cfg.minArc);
    const evenSpread = spec.spread === 'even' && plain.length > 1 && plain.length <= evenCapacity;
    if (evenSpread) {
      const step = (2 * Math.PI) / plain.length;
      plain.forEach((item, k) => {
        radiusOf[item.i] = radius;
        angleOf[item.i] = -Math.PI / 2 + step * k;
        ringOf[item.i] = 1;
      });
    }

    for (const item of evenSpread ? [] : sorted) {
      if (item.isolated) continue;
      if (hop[item.i] === 0) continue;
      // 跳数或关联度档一变就抬一层新圈：这样「跳数小、关联强」的节点一定落在内圈，
      // 半径本身就带上了两级语义。只在档内绕圈时半径不变，弧长间距才稳得住。
      // 角度不重置：半径只增不减，角度连续走，小图才是一条舒展的螺旋而不是一根竖线。
      const last = placed.length ? placed[placed.length - 1] : null;
      if (last && (last.hop !== item.hop || last.tier !== item.tier)) {
        radius += cfg.ringStep;
        ring++;
      }
      radiusOf[item.i] = radius;
      angleOf[item.i] = angle;
      ringOf[item.i] = ring;
      placed.push(item);
      angle += cfg.minArc / Math.max(1, radius);
      while (angle >= identity) {
        angle -= 2 * Math.PI;
        radius += cfg.ringStep;
        ring++;
      }
    }

    // 孤立节点：单独的环带，从所有正常节点之外起。不丢、不叠原点、不扔出画布。
    const isolated = sorted.filter(item => item.isolated);
    if (isolated.length) {
      // 用实际最外半径而不是循环结束时的游标：游标在最后绕圈时已经预抬过一格，
      // 直接拿它会把孤立环推得过远
      let normalMax = 0;
      for (const item of placed) normalMax = Math.max(normalMax, radiusOf[item.i]);
      // 整圈均分时 placed 是空的，最外半径就是那一圈；不补这一句孤立环会落在正常节点里面
      if (evenSpread) normalMax = radius;
      let islandRadius = normalMax + cfg.ringStep * 2;
      let islandAngle = -Math.PI / 2;
      let islandRing = ring + 1;
      for (const item of isolated) {
        radiusOf[item.i] = islandRadius;
        angleOf[item.i] = islandAngle;
        ringOf[item.i] = islandRing;
        islandAngle += cfg.minArc / Math.max(1, islandRadius);
        while (islandAngle >= identity) {
          islandAngle -= 2 * Math.PI;
          islandRadius += cfg.ringStep;
          islandRing++;
        }
      }
    }

    let maxRadius = 0;
    for (let i = 0; i < count; i++) {
      nodeByIndex[i] = Object.assign({}, srcNodes[i], {
        source: srcNodes[i],
        id: srcNodes[i].id,
        x: radiusOf[i] * Math.cos(angleOf[i]),
        y: radiusOf[i] * Math.sin(angleOf[i]),
        vx: 0,
        vy: 0,
        pinned: false,
        fx: null,
        fy: null,
        hop: hop[i],
        tier: rank[i].tier,
        ring: ringOf[i],
        isolated: hop[i] < 0,
        // 极径（到中心的距离）。刻意不叫 radius：绘制层的 r 是节点视觉半径，两者不能混
        ringRadius: radiusOf[i],
        angle: angleOf[i]
      });
      if (radiusOf[i] > maxRadius) maxRadius = radiusOf[i];
    }

    // 平移到正坐标：绘制层与 fitView 都按 [0,width]×[0,height] 思考，
    // 负坐标能用但会让「重置视图」的换算多一处特例
    const span = 2 * (maxRadius + cfg.margin);
    const shift = span / 2;
    for (const node of nodeByIndex) {
      if (!node) continue;
      node.x += shift;
      node.y += shift;
    }

    // 环半径序：测试与文档都要一个可断言的单调序列。按输入索引收集会得到乱序
    // （节点沿螺旋分布，半径不随索引单调），所以这里显式去重后排序。
    const ringRadii = Array.from(new Set(radiusOf)).sort((a, b) => a - b);
    const rings = ringRadii.map(value => ({ radius: value }));

    return this.shell(spec, prep, {
      nodes: nodeByIndex,
      width: span,
      height: span,
      mode: 'radial',
      rings,
      seedCount: seeds.length,
      // 完整内容范围：绘制层据此算「适应视图」，不再自己猜圆心与环外沿
      contentBox: { minX: 0, minY: 0, maxX: span, maxY: span }
    });
  },

  /**
   * 时间轴：按年份成列，从旧到新。缺年份的节点统一进最左一列，绝不丢弃。
   *
   * 时间轴不表达连接关系，所以孤立节点在这里不特殊处理：有年份进对应列，
   * 无年份进「年份未知」列。孤立与否在这个视图里不是观察维度。
   */
  timeline(spec) {
    const prep = this.prepare(spec);
    const cfg = this.CONST;
    const { srcNodes, count, simOf } = prep;

    const buckets = new Map();
    const unknown = [];
    for (let i = 0; i < count; i++) {
      const year = this.yearOf(srcNodes[i]);
      if (year == null) { unknown.push(i); continue; }
      if (!buckets.has(year)) buckets.set(year, []);
      buckets.get(year).push(i);
    }

    const years = Array.from(buckets.keys()).sort((a, b) => a - b);
    const columns = [];
    if (unknown.length) columns.push({ year: null, unknown: true, indexes: unknown });
    for (const year of years) columns.push({ year, unknown: false, indexes: buckets.get(year) });

    // 列内顺序：关联度档升序（强的靠上）→ 输入索引升序
    for (const column of columns) {
      column.indexes.sort((a, b) => {
        const ta = this.tierOf(simOf.get(srcNodes[a].id) || 0);
        const tb = this.tierOf(simOf.get(srcNodes[b].id) || 0);
        if (ta !== tb) return ta - tb;
        return a - b;
      });
    }

    let maxRows = 0;
    for (const column of columns) maxRows = Math.max(maxRows, column.indexes.length);

    // 列宽/行高按「列数、最大列密度」在预算宽度里分摊，再夹到不重叠的下限。
    // 年份跨度小的图不会被拉得稀稀拉拉，跨度大的图也不会一进来就糊。
    const colW = Math.max(cfg.colWMin,
      Math.min(cfg.colWMax, cfg.colBudget / Math.max(1, columns.length)));
    const rowH = Math.max(cfg.rowHMin,
      Math.min(cfg.rowHMax, cfg.rowBudget / Math.max(1, maxRows)));

    const width = cfg.margin * 2 + columns.length * colW;
    const height = cfg.margin * 2 + Math.max(1, maxRows) * rowH;

    const nodeByIndex = new Array(count);
    const meta = [];
    for (let c = 0; c < columns.length; c++) {
      const column = columns[c];
      const x = cfg.margin + (c + 0.5) * colW;
      meta.push({
        year: column.year,
        unknown: column.unknown,
        x,
        count: column.indexes.length,
        left: cfg.margin + c * colW,
        top: cfg.margin
      });
      for (let r = 0; r < column.indexes.length; r++) {
        const i = column.indexes[r];
        nodeByIndex[i] = Object.assign({}, srcNodes[i], {
          source: srcNodes[i],
          id: srcNodes[i].id,
          x,
          y: cfg.margin + (r + 0.5) * rowH,
          vx: 0,
          vy: 0,
          pinned: false,
          fx: null,
          fy: null,
          hop: null,
          tier: this.tierOf(simOf.get(srcNodes[i].id) || 0),
          column: c,
          row: r,
          columnYear: column.year,
          isolated: false,
          ringRadius: 0,
          angle: 0
        });
      }
    }

    return this.shell(spec, prep, {
      nodes: nodeByIndex,
      width,
      height,
      mode: 'timeline',
      columns: meta,
      rows: maxRows,
      // 列宽/行高交给绘制层画列头与分隔线，绘制层不自己算尺寸
      colW,
      rowH,
      // 列头画在 margin 里（y 从 margin 往上），必须算进内容范围，否则适应视图会把它裁掉
      contentBox: { minX: 0, minY: 0, maxX: width, maxY: height }
    });
  },

  /** 年份判定：区间外的全算未知，返回 null；否则返回整数年份 */
  yearOf(node) {
    const raw = Number(node && node.year);
    if (!Number.isFinite(raw)) return null;
    const year = Math.trunc(raw);
    if (year < this.CONST.yearMin || year > this.CONST.yearMax) return null;
    return year;
  }
};
