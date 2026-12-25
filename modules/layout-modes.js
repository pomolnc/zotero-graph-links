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
// 排名数组逐位比较（数值升序）：确定性布局的全部排序都以输入索引收尾，不依赖惰性键序
function compareRank(a, b) {
  for (let k = 0; k < a.length; k++) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  return 0;
}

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
    // 时间轴图（年表散点图）几何（模型 px）。详见 docs/specs/layout-modes.md §3。
    // 横向是连续年份轴：每个年份占同等宽度（含空年份），不把年份压缩成只放有数据的列。
    tlPlotBudget: 1080,
    tlPlotMinW: 520,
    tlPlotMaxW: 1600,
    tlYearWMin: 12,
    tlYearWMax: 30,
    tlDotRMin: 3.2,
    tlDotRMax: 4.6,
    tlPlotMinH: 170,
    tlBaselineGap: 12,
    tlAxisLabelGap: 16,
    // 纵轴说明固定占一行：年份刻度下方、未知年份区上方，不压点也不压刻度
    tlAxisNoteGap: 18,
    tlAxisNoteH: 16,
    tlRowPad: 3,
    tlTickGapPx: 52,
    tlTickLabelGapPx: 34,
    // 关键节点标注：最多 12 个，标题按词边界截到 24 字符，行高 22，同排标签至少留 8px；
    // 标注贴在各自年份柱正上方，与邻柱挤在同一行放不下时才逐行往上叠
    tlKeyMax: 12,
    tlKeyChars: 24,
    tlKeyFontSize: 12,
    tlKeyRowH: 22,
    tlKeyGap: 8,
    tlKeyPad: 10,
    // 未知年份附录：独立区块，最多 36 列点阵，行距与主区一致
    tlUnknownPad: 12,
    tlUnknownTitleH: 18,
    tlUnknownTitleGap: 16,
    tlUnknownMaxCols: 36,
    tlUnknownGap: 34,
    tlMarginX: 28,
    tlMarginTop: 16,
    tlMarginBottom: 18,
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
    const cfg = this.radialConfig(spec);
    const { srcNodes, count, seeds, simOf } = prep;
    const { hop } = this.hops(prep);
    const rank = this.radialRank(prep, hop, simOf);
    const sorted = this.radialSort(rank);
    const { radiusOf, angleOf, ringOf } = this.radialSlots(sorted, hop, seeds, cfg, spec);

    const nodeByIndex = new Array(count);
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

  /** 放射状的间距配置：允许调用方按口径放宽 minArc（总览节点更大），其余沿用常量 */
  radialConfig(spec) {
    return Number.isFinite(spec.minArc)
      ? Object.assign({}, this.CONST, { minArc: spec.minArc })
      : this.CONST;
  },

  /** 每个节点的排序键：跳数升序 → 关联度档升序 → 输入索引升序（最后一项保证确定性） */
  radialRank(prep, hop, simOf) {
    const { srcNodes, count, seeds } = prep;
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
    return rank;
  },

  radialSort(rank) {
    return rank.slice().sort((a, b) => {
      if (a.hop !== b.hop) return a.hop < b.hop ? -1 : 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.i - b.i;
    });
  },

  /**
   * 给每个节点定极径与角度：种子占原点/种子圈，非种子沿螺旋铺，孤立节点单独一圈。
   * 返回按输入索引对齐的 radiusOf / angleOf / ringOf 三个数组。
   */
  radialSlots(sorted, hop, seeds, cfg, spec) {
    const count = sorted.length;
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

    return { radiusOf, angleOf, ringOf };
  },

  /**
   * 时间轴：改成一张真正的年表散点图，不再把节点画成 graph。
   *
   * 为什么换图型：时间轴要回答的是「先后顺序 / 哪年密集 / 哪几篇关键」，不是「谁连着谁」。
   * 旧版把节点圆放在年份列里，列宽被节点直径和标签撑开，29 个年份把世界拉到上千像素，
   * 缺年份的几十上百个节点又全堆在一列，适应视图后只剩 8% 的细线；而「圆点 + 列」
   * 本身也看不出空档年份与年际距离。
   *
   * 新图型：
   * - 连续年份轴：每个年份占同等宽度（空年份保留），横向距离就是时间距离；
   * - 点阵：一年内的节点在年份槽里自底向上堆叠（槽够宽就分 2–4 个子列），点大小/颜色
   *   沿用原节点的语义色，点只表达「这一篇 + 状态」；
   * - 关键节点：种子/中心 + 强关联（tier 0）或高连线，最多 tlKeyMax 个，在图上方用
   *   错行排布的标注 + 引线指出；标注只标关键节点，避免几百个标题叠成糊；
   * - 缺年份：不进年份轴，放到轴下方的独立附录区块，按紧凑点阵横排，不丢弃也不撑高。
   *
   * 坐标仍是闭式纯算术（无随机、无迭代、无键序依赖），所以同一输入两次逐点一致。
   * 返回的 layout.nodes 仍带 x/y（点中心）与 markRadius，供选中/提示/导出复用；
   * 布局对象额外带 layout.timeline 供绘制层画坐标轴、标注与未知区。
   */
  timeline(spec) {
    const prep = this.prepare(spec);
    const cfg = this.CONST;
    const { srcNodes, count, seedSet } = prep;

    // ---- 1. 分桶：已知年份进连续时间轴；缺年份进独立附录 ----
    const { buckets, unknownIdx, dataYears, minYear, maxYear, span } =
      this._timelineBuckets(srcNodes, count);

    const seedMode = srcNodes.some(n => n && n.relation === 'seed');
    const centerIndex = spec.center != null && prep.indexOf.has(spec.center)
      ? prep.indexOf.get(spec.center) : -1;
    const isSeedIndex = i => seedSet.has(srcNodes[i].id);
    const isCenterIndex = i => i === centerIndex;
    const simOfIndex = i => prep.simOf.get(srcNodes[i].id) || 0;
    const degreeOfIndex = i => Number(srcNodes[i].degree) || 0;
    const citeOfIndex = i => Number(srcNodes[i].citationCount) || 0;

    // ---- 2. 关键节点：种子/中心 + 强关联（种子视图）或高连线（总览），最多 tlKeyMax ----
    const { keyList, keySet } = this._timelineKeys(count, {
      seedMode, keyMax: cfg.tlKeyMax,
      isSeedIndex, isCenterIndex, simOfIndex, degreeOfIndex, citeOfIndex
    });

    // ---- 3. 年内/未知区内的堆叠顺序：关键在前（贴近轴线），其后按关联度/度数、被引、输入索引 ----
    this._timelineOrder(buckets, unknownIdx, count, {
      seedMode, isSeedIndex, isCenterIndex, keySet,
      simOfIndex, degreeOfIndex, citeOfIndex
    });

    // ---- 4. 几何：连续年份轴 + 每年槽内堆叠 ----
    const frame = this._timelineFrame(dataYears, buckets, span, minYear, cfg);

    // ---- 5. 关键节点标注：先按年份排序，再贪心错行（同一行标签区间不能相交） ----
    const { pendingCallouts, calloutRows } =
      this._timelineCalloutSlots(keyList, srcNodes, frame, cfg);

    // ---- 6. 纵向：标注带 → 绘图区 → 年份刻度 → 未知年份附录 ----
    const plotTop = cfg.tlMarginTop
      + (calloutRows ? (calloutRows - 1) * cfg.tlKeyRowH + 24 : 8);
    const axisY = plotTop + frame.plotH;
    const tickLabelY = axisY + cfg.tlAxisLabelGap;
    const captionY = tickLabelY + cfg.tlAxisNoteGap;

    const nodeByIndex = new Array(count);
    const metaYears = [];
    this._placeTimelineKnown(nodeByIndex, metaYears, dataYears, buckets, frame, axisY, srcNodes, {
      seedMode, isSeedIndex, simOfIndex, keySet
    });

    // 未知年份附录：横排紧凑点阵，宽度跟绘图区一致，不参与年份轴比例；
    // 整块下移一行，给纵轴说明留位
    const unknown = this._placeTimelineUnknown(nodeByIndex, unknownIdx, axisY, frame, srcNodes, {
      simOfIndex, keySet
    }, cfg.tlAxisNoteH);

    // ---- 7. 刻度：每个年份都有刻度线；有数据/间隔够的位置加年份数字与网格线 ----
    const ticks = this._timelineTicks(dataYears, minYear, maxYear, frame.yearX, frame.yearW);

    // ---- 8. 标注几何：基线在绘图区上方按行错开，引线指到点的中心上方 ----
    const callouts = this._timelineCallouts(pendingCallouts, nodeByIndex, plotTop, cfg);

    const width = frame.plotLeft + frame.plotW + cfg.tlMarginX;
    const height = unknown
      ? unknown.y + unknown.height + cfg.tlMarginBottom
      : captionY + 8 + cfg.tlMarginBottom;

    return this.shell(spec, prep, {
      nodes: nodeByIndex,
      edges: [],
      width,
      height,
      mode: 'timeline',
      timeline: {
        type: 'dot-timeline',
        plot: {
          left: frame.plotLeft, top: plotTop, right: frame.plotRight,
          bottom: axisY, width: frame.plotW, height: frame.plotH
        },
        axisY,
        caption: { x: frame.plotLeft, y: captionY },
        yearW: frame.yearW,
        dotRadius: frame.dotR,
        rowStep: frame.rowStep,
        range: dataYears.length ? { minYear, maxYear, span } : null,
        years: metaYears,
        ticks,
        callouts,
        unknown
      },
      contentBox: { minX: 0, minY: 0, maxX: width, maxY: height }
    });
  },

  /** 堆叠顺序：关键节点在前（贴近轴线），其后按关联度/度数、被引、输入索引升序 */
  _timelineOrder(buckets, unknownIdx, count, ctx) {
    const { seedMode, isSeedIndex, isCenterIndex, keySet,
      simOfIndex, degreeOfIndex, citeOfIndex } = ctx;
    const orderRank = new Map();
    for (let i = 0; i < count; i++) {
      const primary = (seedMode ? isSeedIndex(i) : isCenterIndex(i)) ? 0
        : (keySet.has(i) ? 1 : 2);
      const tier = seedMode && isSeedIndex(i) ? 0 : this.tierOf(simOfIndex(i));
      orderRank.set(i, [primary, tier,
        -(seedMode ? simOfIndex(i) : degreeOfIndex(i)), -citeOfIndex(i), i]);
    }
    const cmpOrder = (a, b) => compareRank(orderRank.get(a), orderRank.get(b));
    for (const bucket of buckets.values()) bucket.sort(cmpOrder);
    unknownIdx.sort(cmpOrder);
  },

  /** 年份轴几何：连续年份等宽（空年份保留），每年槽内按点径算列数与行高 */
  _timelineFrame(dataYears, buckets, span, minYear, cfg) {
    const yearW0 = span
      ? Math.max(cfg.tlYearWMin, Math.min(cfg.tlYearWMax, cfg.tlPlotBudget / span))
      : cfg.tlYearWMax;
    let plotW = dataYears.length ? Math.max(cfg.tlPlotMinW, span * yearW0) : cfg.tlPlotMinW;
    if (plotW > cfg.tlPlotMaxW) plotW = cfg.tlPlotMaxW;
    const yearW = span ? plotW / span : yearW0;
    const plotLeft = cfg.tlMarginX;
    const plotRight = plotLeft + plotW;
    const yearX = year => plotLeft + ((year - minYear) + 0.5) * yearW;
    // 所有点统一同尺寸（不再给关键点加半径）：关键性由图上方标注 + 更粗描边表达
    const dotR = Math.max(cfg.tlDotRMin, Math.min(cfg.tlDotRMax, yearW * 0.16));
    const slotColGap = 2 * dotR + cfg.tlRowPad;
    const rowStep = 2 * dotR + cfg.tlRowPad;
    const slotCols = Math.max(1, Math.min(4, Math.floor((yearW - 2) / slotColGap)));

    let maxRows = 0;
    for (const year of dataYears) {
      maxRows = Math.max(maxRows, Math.ceil(buckets.get(year).length / slotCols));
    }
    const plotH = Math.max(cfg.tlPlotMinH,
      cfg.tlBaselineGap + Math.max(0, maxRows - 1) * rowStep + dotR + 16);
    return { yearW, plotLeft, plotRight, plotW, yearX, dotR, slotColGap, rowStep, slotCols, plotH };
  },

  /**
   * 关键节点标注错行：按年份升序，每条标注只放在自己年份柱正上方（最左/最右几年
   * 为不出画布向里收），同一行放不下就往上开一行，同行标签之间至少留 tlKeyGap。
   *
   * 不横向「扇形摊开」：那样虽能把 12 条压成 3 行，但标注被挪到离自己年份几百 px
   * 之外，引线全成斜穿整张图的对角线、彼此交叉（截图里像一团蜘蛛网）。贴柱竖落
   * 之后同年/相邻年份挤在一起时逐行往上叠，读起来就是「这几列年份的关键文献」的
   * 竖排；跨行引线由绘制层压在标签纸底之下，不会从别的标注文字上划过去。
   */
  _timelineCalloutSlots(keyList, srcNodes, frame, cfg) {
    const keyKnown = keyList.filter(i => this.yearOf(srcNodes[i]) != null)
      .sort((a, b) => (this.yearOf(srcNodes[a]) - this.yearOf(srcNodes[b])) || (a - b));
    const rowIntervals = [];
    const pendingCallouts = [];
    for (const i of keyKnown) {
      const label = this.timelineLabel(srcNodes[i]);
      const width = this.textWidth(label, cfg.tlKeyFontSize) + cfg.tlKeyPad;
      const markX = frame.yearX(this.yearOf(srcNodes[i]));
      const minCx = frame.plotLeft + width / 2;
      const maxCx = frame.plotRight - width / 2;
      // 年份柱正上方；只有贴着左右边的年份才为了让标签留在绘图区内向里挪半个标签宽
      const cx = maxCx >= minCx
        ? Math.max(minCx, Math.min(maxCx, markX))
        : (frame.plotLeft + frame.plotRight) / 2;
      const fits = row => {
        for (const [l, rr] of rowIntervals[row] || []) {
          if (cx - width / 2 < rr + cfg.tlKeyGap && cx + width / 2 > l - cfg.tlKeyGap) return false;
        }
        return true;
      };
      let row = 0;
      while (row < rowIntervals.length && !fits(row)) row++;
      if (row === rowIntervals.length) rowIntervals.push([]);
      rowIntervals[row].push([cx - width / 2, cx + width / 2]);
      pendingCallouts.push({ id: srcNodes[i].id, index: i, label, x: cx, width, row });
    }
    return { pendingCallouts, calloutRows: rowIntervals.length };
  },

  /** 已知年份节点：落在对应年份槽内，自底向上按行、槽内按列居中排开 */
  _placeTimelineKnown(nodeByIndex, metaYears, dataYears, buckets, frame, axisY, srcNodes, ctx) {
    const cfg = this.CONST;
    const { seedMode, isSeedIndex, simOfIndex, keySet } = ctx;
    for (let yi = 0; yi < dataYears.length; yi++) {
      const year = dataYears[yi];
      const bucket = buckets.get(year);
      const cx = frame.yearX(year);
      metaYears.push({
        year,
        x: cx,
        left: cx - frame.yearW / 2,
        right: cx + frame.yearW / 2,
        count: bucket.length
      });
      for (let k = 0; k < bucket.length; k++) {
        const i = bucket[k];
        const row = Math.floor(k / frame.slotCols);
        const rowStart = row * frame.slotCols;
        const rowCount = Math.min(frame.slotCols, bucket.length - rowStart);
        const col = k - rowStart;
        const x = cx + (col - (rowCount - 1) / 2) * frame.slotColGap;
        const y = axisY - cfg.tlBaselineGap - row * frame.rowStep;
        nodeByIndex[i] = this._timelineNode(srcNodes, i, x, y, {
          tier: seedMode && isSeedIndex(i) ? 0 : this.tierOf(simOfIndex(i)),
          column: yi,
          row,
          columnYear: year,
          yearUnknown: false,
          slotCol: col,
          key: keySet.has(i),
          markRadius: frame.dotR
        });
      }
    }
  },

  /** 未知年份附录：横排紧凑点阵，宽度跟绘图区一致，不参与年份轴比例 */
  _placeTimelineUnknown(nodeByIndex, unknownIdx, axisY, frame, srcNodes, ctx, offset) {
    if (!unknownIdx.length) return null;
    const cfg = this.CONST;
    const { simOfIndex, keySet } = ctx;
    const panelPad = cfg.tlUnknownPad;
    const cols = Math.max(1, Math.min(cfg.tlUnknownMaxCols,
      Math.floor((frame.plotW - panelPad * 2) / frame.slotColGap)));
    const rows = Math.ceil(unknownIdx.length / cols);
    const panelY = axisY + cfg.tlUnknownGap + (offset || 0);
    const titleY = panelY + panelPad + 10;
    const titleX = frame.plotLeft + panelPad;
    const gridTop = panelY + panelPad + cfg.tlUnknownTitleH;
    const firstRowY = gridTop + frame.dotR + 2;
    const panelH = (firstRowY + (rows - 1) * frame.rowStep + frame.dotR + panelPad) - panelY;
    for (let k = 0; k < unknownIdx.length; k++) {
      const i = unknownIdx[k];
      const col = k % cols;
      const row = Math.floor(k / cols);
      const x = frame.plotLeft + panelPad + frame.dotR + col * frame.slotColGap;
      const y = firstRowY + row * frame.rowStep;
      nodeByIndex[i] = this._timelineNode(srcNodes, i, x, y, {
        tier: this.tierOf(simOfIndex(i)),
        column: null,
        row,
        columnYear: null,
        yearUnknown: true,
        slotCol: col,
        key: keySet.has(i),
        markRadius: frame.dotR
      });
    }
    return {
      x: frame.plotLeft,
      y: panelY,
      width: frame.plotW,
      height: panelH,
      cols,
      rows,
      count: unknownIdx.length,
      titleX,
      titleY,
      firstRowY,
      cell: frame.slotColGap
    };
  },

  /** 标注几何：基线在绘图区上方按行错开，引线从标注底部竖直落向点的中心上方 */
  _timelineCallouts(pendingCallouts, nodeByIndex, plotTop, cfg) {
    return pendingCallouts.map(item => {
      const node = nodeByIndex[item.index];
      const baselineY = plotTop - 12 - item.row * cfg.tlKeyRowH;
      return {
        id: item.id,
        label: item.label,
        x: item.x,
        y: baselineY,
        width: item.width,
        row: item.row,
        leader: {
          x1: item.x,
          y1: baselineY + 4,
          x2: node.x,
          y2: node.y - node.markRadius - 1
        }
      };
    });
  },

  /** 时间轴分桶：已知年份按年分组，缺年份的保留输入索引进独立附录 */
  _timelineBuckets(srcNodes, count) {
    const buckets = new Map();
    const unknownIdx = [];
    for (let i = 0; i < count; i++) {
      const year = this.yearOf(srcNodes[i]);
      if (year == null) { unknownIdx.push(i); continue; }
      if (!buckets.has(year)) buckets.set(year, []);
      buckets.get(year).push(i);
    }
    const dataYears = Array.from(buckets.keys()).sort((a, b) => a - b);
    const minYear = dataYears.length ? dataYears[0] : null;
    const maxYear = dataYears.length ? dataYears[dataYears.length - 1] : null;
    const span = dataYears.length ? (maxYear - minYear + 1) : 0;
    return { buckets, unknownIdx, dataYears, minYear, maxYear, span };
  },

  /** 关键节点：种子/中心 + 强关联（种子视图）或高连线（总览），按排名取前 tlKeyMax 个 */
  _timelineKeys(count, ctx) {
    const { seedMode, keyMax, isSeedIndex, isCenterIndex,
      simOfIndex, degreeOfIndex, citeOfIndex } = ctx;
    const candidateRank = new Map();
    const candidates = [];
    for (let i = 0; i < count; i++) {
      const seed = isSeedIndex(i);
      const center = isCenterIndex(i);
      let qualified;
      let rank;
      if (seedMode) {
        const sim = simOfIndex(i);
        qualified = seed || this.tierOf(sim) === 0;
        rank = [seed ? 0 : 1, -sim, -citeOfIndex(i), i];
      }
      else {
        const degree = degreeOfIndex(i);
        qualified = center || degree > 0;
        rank = [center ? 0 : 1, -degree, -citeOfIndex(i), i];
      }
      if (!qualified) continue;
      candidateRank.set(i, rank);
      candidates.push(i);
    }
    candidates.sort((a, b) => compareRank(candidateRank.get(a), candidateRank.get(b)));
    const keyList = candidates.slice(0, keyMax);
    return { keyList, keySet: new Set(keyList) };
  },

  /** 时间轴节点：已知年份与未知附录共用同一结构，只差 column/yearUnknown 等元信息 */
  _timelineNode(srcNodes, i, x, y, extra) {
    const src = srcNodes[i];
    return Object.assign({}, src, {
      source: src,
      id: src.id,
      x,
      y,
      vx: 0,
      vy: 0,
      pinned: false,
      fx: null,
      fy: null,
      hop: null,
      tier: extra.tier,
      column: extra.column,
      row: extra.row,
      columnYear: extra.columnYear,
      yearUnknown: extra.yearUnknown,
      slotCol: extra.slotCol,
      key: extra.key,
      markRadius: extra.markRadius,
      isolated: false,
      ringRadius: 0,
      angle: 0
    });
  },

  /**
   * 年份刻度：每个年份都有刻度线；年份数字与网格线按步长挑（步长×年宽 ≥ 间隔像素），
   * 首尾年份必标，且相邻标签间距不足时丢弃后者，避免年份数字叠在一起。
   */
  _timelineTicks(dataYears, minYear, maxYear, yearX, yearW) {
    const ticks = [];
    if (!dataYears.length) return ticks;
    const cfg = this.CONST;
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
    let step = steps[steps.length - 1];
    for (const candidate of steps) {
      if (candidate * yearW >= cfg.tlTickGapPx) { step = candidate; break; }
    }
    const labelSet = new Set();
    let lastLabelX = -Infinity;
    const consider = year => {
      const x = yearX(year);
      if (x - lastLabelX >= cfg.tlTickLabelGapPx) {
        labelSet.add(year);
        lastLabelX = x;
      }
    };
    consider(minYear);
    const start = Math.ceil(minYear / step) * step;
    for (let y = start; y <= maxYear; y += step) consider(y);
    consider(maxYear);
    for (let y = minYear; y <= maxYear; y++) {
      ticks.push({ year: y, x: yearX(y), labeled: labelSet.has(y) });
    }
    return ticks;
  },

  /**
   * 关键节点标签用的短标题：截断但不改数据（完整标题仍在 node.title 与悬停提示里）。
   * 英文按词边界收尾，不把最后一个词切成半截（旧版固定砍在第 17 个字符，
   * 一串 "A review of recen…" 前缀全一样，分不出谁是谁）；中文无空格直接按字数截。
   */
  timelineLabel(node) {
    const max = this.CONST.tlKeyChars;
    const raw = (String((node && node.title) || '').replace(/\s+/g, ' ').trim()) || 'untitled';
    const chars = Array.from(raw);
    if (chars.length <= max) return raw;
    const head = chars.slice(0, max - 1).join('');
    const cut = head.lastIndexOf(' ');
    // 词边界太靠前（比如第 3 个词后面就是长词）时，为凑整词把标签砍到 10 来字并不划算：
    // 标签短到分不出谁是谁，比单词被切一半更糟。保留 ≥70% 长度才按词边界收，否则按字符硬截。
    if (cut >= Math.ceil((max - 1) * 0.7)) {
      const trimmed = head.slice(0, cut).trim();
      if (trimmed) return trimmed + '…';
    }
    return head + '…';
  },

  /** 确定性字宽估算（只用于标签错行，不读 DOM）：CJK/全角按 1em，其余按 0.56em */
  textWidth(text, fontSize) {
    let width = 0;
    for (const ch of String(text || '')) {
      width += ch.codePointAt(0) >= 0x2e80 ? fontSize : fontSize * 0.56;
    }
    return width;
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
