/**
 * 图谱的几何与样式计算。
 *
 * 这里只允许出现纯算术：不碰 DOM、不碰 Zotero、不读缓存。
 * 之所以单独拆出来，是因为 item-pane 里那套坐标/截断/配额的逻辑以前只能靠截图判断，
 * 改一次截断算法要渲三遍图。搬到这里之后 `tests/graph-layout.test.mjs` 可以裸跑验证。
 *
 * 约定：本文件的常量与算术顺序是**被基线快照钉住的**（tests/fixtures/item-pane-svg.json）。
 * 调参数不是不行，但必须重生成基线并 review diff，否则等于悄悄改了用户看到的东西。
 */
var ZoteroGraphLayout = {
  // 全角字符：CJK、全角标点、箭头、省略号。在 10.5px 字号下按整字宽估算。
  WIDE_CHAR: /[\u1100-\u11ff\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u2190-\u21ff\u2026]/,

  isWideChar(ch) {
    return this.WIDE_CHAR.test(ch || '');
  },

  /**
   * 按显示宽度截断，不按字数。
   *
   * 5.6px/字只对拉丁文字成立；中文全角约 10.5px，箭头和省略号在中文字体里也是整字宽。
   * 按字数截会让中文标题顶出画布右缘，而 SVG 根节点会直接裁掉——连省略号都看不见。
   * 先量总宽，装得下就原样返回，装不下才留出「…」的位置。
   *
   * 注意：总宽按码点累加，逐字判断用 UTF-16 下标，和旧实现一致（emoji 等代理对不会被拆开截断）。
   */
  fitText(text, maxPx, opts) {
    const wide = (opts && opts.wide) || 11;
    const narrow = (opts && opts.narrow) || 5.6;
    const widthOf = ch => (this.isWideChar(ch) ? wide : narrow);

    const str = String(text == null ? '' : text);
    let total = 0;
    for (const ch of str) total += widthOf(ch);
    if (total <= maxPx) return str;

    let used = 0;
    let i = 0;
    // 截到「再加一个省略号仍不超宽」为止
    while (i < str.length && used + widthOf(str[i]) + wide <= maxPx) {
      used += widthOf(str[i]);
      i++;
    }
    return str.slice(0, i) + '…';
  },

  /**
   * 引用/施引两侧的行数配额。
   *
   * 规则：总数超预算才截；施引侧非空就给它留 minSide 行，装不满的空位最后还给引用侧。
   * 这最后一步是为了「1 篇引用 + 40 篇施引」这种极端情况不出现一半空行。
   */
  quotaFor(refTotal, citTotal, maxRows, minSide) {
    let refCount = refTotal;
    let citCount = citTotal;
    if (refCount + citCount > maxRows) {
      const reserve = citCount > 0 ? minSide : 0;
      refCount = Math.min(refCount, maxRows - reserve);
      citCount = Math.min(citCount, maxRows - refCount);
      refCount = Math.min(refTotal, maxRows - citCount);
    }
    return { refCount, citCount };
  },

  /**
   * 单列清单的几何。画布宽度必须等于面板实测宽度：1 个用户单位 = 1 个 CSS 像素，
   * 字号才不会被整体缩放吃掉（曾钳到 320，面板 300 → 10.5px 渲染成 9.8px）。
   */
  listGeometry(panelWidth, rowCount) {
    const rowHeight = 26;
    const seedR = 6.5;
    const seedY = 14;
    const trunkX = 12;
    const dotX = 30;
    const dotR = 4;
    const labelX = dotX + dotR + 7;
    const top = seedY + seedR + 18; // 38.5：种子的直径 + 与首行的呼吸空间
    const width = Math.max(240, Math.round(panelWidth || 300));
    const rows = Math.max(rowCount || 0, 1);

    return {
      width,
      height: Math.max(96, Math.round(top + (rows - 1) * rowHeight + 14)),
      rowHeight,
      seedR,
      seedY,
      trunkX,
      dotX,
      dotR,
      labelX,
      seedX: trunkX + seedR + 7,
      labelPx: width - labelX - 6,
      seedPx: width - (trunkX + seedR + 7) - 6,
      rowY: i => top + i * rowHeight
    };
  },

  /** 缩略图的内框：左 17 / 右 width-17 / 上 22（给「全图」按钮让位）/ 下 height-12 */
  miniBox(width, height) {
    return { left: 17, right: width - 17, top: 22, bottom: height - 12 };
  },

  /** 一条边该用什么颜色和粗细。种子边按邻居方向分色，相似边按强度分档。 */
  miniEdgeStyle(edge, targetNode) {
    if (edge && edge.kind === 'seed') {
      return {
        stroke: targetNode && targetNode.relation === 'citation'
          ? 'var(--tag-purple, #9a5fd0)'
          : 'var(--accent-blue, #4072e5)',
        width: '1.2',
        opacity: '0.5'
      };
    }
    const sim = (edge && edge.sim) || 0;
    return {
      stroke: 'var(--fill-tertiary, #9a9a9a)',
      width: (0.6 + sim * 1.4).toFixed(2),
      opacity: (0.16 + sim * 0.45).toFixed(2)
    };
  },

  /** 节点半径按度数增长但封顶 5.2；种子固定 8 并加一圈底色描边。 */
  miniNodeStyle(node, opts) {
    const isSeed = Boolean(opts && opts.isSeed);
    const degree = (opts && opts.degree) || 0;
    const level = opts && opts.level;
    const fill = level === 'matched'
      ? 'var(--accent-green, #2a9a4b)'
      : (level === 'ambiguous' ? 'var(--accent-gold, #9a6b00)' : 'var(--fill-tertiary, #9a9a9a)');

    return {
      r: isSeed ? 8 : 3.2 + Math.min(2, degree * 0.4),
      fill,
      fillOpacity: isSeed ? '1' : '0.95',
      // 种子是整个邻域的枢纽，又被自己的边包住，不描边认不出来
      stroke: isSeed ? 'var(--color-background, #fff)' : null,
      strokeWidth: isSeed ? '2' : null
    };
  },

  /** 图注里的三个数。拆出来是为了不用 DOM 就能断言统计口径。 */
  miniGraphStats(graph) {
    const nodes = (graph && graph.nodes) || [];
    const edges = (graph && graph.edges) || [];
    return {
      nodes: nodes.length,
      simEdges: edges.filter(e => e.kind !== 'seed').length,
      liEdges: edges.filter(e => e.kind === 'seed').length
    };
  },

  /**
   * 一次算完的松弛布局（Fruchterman-Reingold 的简版），不跑 rAF。
   *
   * 面板每次切条目都会重建栏目，跑动画循环既费电又会让用户看到没收敛的半成品；
   * 这里固定 120 次迭代 + 温度退火，结果只跟节点顺序有关，是确定性的。
   * 最后加几轮「最小间距推开」，保证圆点不叠在一起。
   *
   * 返回值是**按输入顺序排列的坐标数组**，不改写传入的节点：调用方自己决定写回哪里。
   * 这既让本函数可测，也避免了「渲染前节点已被改过」这种隐藏状态。
   */
  layoutMiniGraph(nodes, edges, box) {
    const n = nodes.length;
    if (!n) return [];

    const points = nodes.map(() => ({ x: 0, y: 0, dx: 0, dy: 0 }));
    const indexById = new Map();
    nodes.forEach((node, i) => indexById.set(node.id, i));

    const cx = (box.left + box.right) / 2;
    const cy = (box.top + box.bottom) / 2;
    const w = Math.max(1, box.right - box.left);
    const h = Math.max(1, box.bottom - box.top);
    const k = Math.sqrt((w * h) / n) * 1.05;
    const clamp = p => {
      p.x = Math.min(box.right, Math.max(box.left, p.x));
      p.y = Math.min(box.bottom, Math.max(box.top, p.y));
    };

    // 初值：种子居中，其余按黄金角撒在同心圆上（确定性，不用随机数）
    nodes.forEach((node, i) => {
      const p = points[i];
      if (node.relation === 'seed') { p.x = cx; p.y = cy; return; }
      const angle = i * 2.399963;
      const radius = Math.min(w, h) * (0.26 + (i % 4) * 0.07);
      p.x = cx + Math.cos(angle) * radius;
      p.y = cy + Math.sin(angle) * radius;
    });

    let temp = Math.min(w, h) / 5;
    for (let iter = 0; iter < 120; iter++) {
      for (const p of points) { p.dx = 0; p.dy = 0; }

      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = points[i];
          const b = points[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 0.01) { dx = (i - j) * 0.3 + 0.1; dy = 0.3; dist = 0.4; }
          const force = (k * k) / dist / 2;
          const ux = dx / dist;
          const uy = dy / dist;
          a.dx += ux * force; a.dy += uy * force;
          b.dx -= ux * force; b.dy -= uy * force;
        }
      }

      for (const edge of edges) {
        const ai = indexById.get(edge.source);
        const bi = indexById.get(edge.target);
        if (ai === undefined || bi === undefined) continue;
        const a = points[ai];
        const b = points[bi];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(0.4, Math.sqrt(dx * dx + dy * dy));
        // 种子边更硬：邻域骨架要拉住，否则节点会被斥力甩到角落
        const force = ((dist * dist) / k) * (edge.kind === 'seed' ? 1.5 : 1);
        const ux = dx / dist;
        const uy = dy / dist;
        a.dx += ux * force; a.dy += uy * force;
        b.dx -= ux * force; b.dy -= uy * force;
      }

      for (const p of points) {
        p.dx += (cx - p.x) * 0.06;
        p.dy += (cy - p.y) * 0.06;
        const len = Math.sqrt(p.dx * p.dx + p.dy * p.dy);
        if (len < 0.001) continue;
        const step = Math.min(len, temp);
        p.x += (p.dx / len) * step;
        p.y += (p.dy / len) * step;
        clamp(p);
      }
      temp *= 0.965;
    }

    for (let pass = 0; pass < 6; pass++) {
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const a = points[i];
          const b = points[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          const minDist = 15;
          if (dist >= minDist) continue;
          if (dist < 0.01) { dx = 0.5; dy = 0.5; dist = 0.7; }
          const push = (minDist - dist) / 2;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push; a.y -= uy * push;
          b.x += ux * push; b.y += uy * push;
        }
      }
      for (const p of points) clamp(p);
    }

    return points.map(p => ({ x: p.x, y: p.y }));
  }
};
