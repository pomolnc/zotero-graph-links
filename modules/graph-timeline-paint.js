/**
 * 时间轴（年表散点图）的 SVG 构建（从 content/graph.js 的 paintTimelineChart 抽出）。
 *
 * 几何全部来自 layout.timeline，本模块只负责建 DOM：
 * - 背景层（轴、刻度、年份文字、纵轴说明、未知年份面板）插到所有点之前；
 * - 标注层（引线在下、标签纸底与文字在上）追加到末尾，返回 id → 标注组映射给选中态同步。
 * 文案由调用方注入 text/textf，取不到时用中文兜底。值为 null 的 tl/viewport 直接返回 null。
 */
var ZoteroGraphTimelinePaint = {
  SVGNS: 'http://www.w3.org/2000/svg',
  AXIS_NOTE_FALLBACK: '纵轴：同一年从下往上堆，每点 1 篇，堆得越高该年文献越多',
  UNKNOWN_FALLBACK: '年份未知',

  /** 建一个 SVG 元素并写属性 */
  el(doc, name, attrs) {
    const el = doc.createElementNS(this.SVGNS, name);
    for (const key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) el.setAttribute(key, attrs[key]);
    }
    return el;
  },

  /**
   * 把时间轴画进 viewport。opts: { text(key), textf(key, args) }
   * 返回 { chart, callouts }：chart 是插入点层之前的 g.zg-tl-chart，callouts 是 id → g.zg-tl-callout。
   */
  paint(doc, viewport, tl, opts) {
    if (!tl || !viewport) return null;
    const o = opts || {};
    const text = typeof o.text === 'function' ? o.text : () => '';
    const textf = typeof o.textf === 'function' ? o.textf : () => '';
    const chart = this.el(doc, 'g', { class: 'zg-tl-chart' });

    for (const tick of tl.ticks) {
      if (tick.labeled) {
        chart.appendChild(this.el(doc, 'line', {
          class: 'zg-tl-grid',
          x1: tick.x.toFixed(2), y1: tl.plot.top.toFixed(2),
          x2: tick.x.toFixed(2), y2: tl.axisY.toFixed(2)
        }));
      }
      chart.appendChild(this.el(doc, 'line', {
        class: 'zg-tl-tick' + (tick.labeled ? ' major' : ''),
        x1: tick.x.toFixed(2), y1: tl.axisY.toFixed(2),
        x2: tick.x.toFixed(2), y2: (tl.axisY + (tick.labeled ? 5 : 3)).toFixed(2)
      }));
      if (tick.labeled) {
        const label = this.el(doc, 'text', {
          class: 'zg-tl-tick-label',
          x: tick.x.toFixed(2), y: (tl.axisY + 17).toFixed(2),
          'text-anchor': 'middle'
        });
        label.textContent = String(tick.year);
        chart.appendChild(label);
      }
    }
    // 轴线盖在网格线之上，收住网格底端
    chart.appendChild(this.el(doc, 'line', {
      class: 'zg-tl-axis',
      x1: tl.plot.left.toFixed(2), y1: tl.axisY.toFixed(2),
      x2: tl.plot.right.toFixed(2), y2: tl.axisY.toFixed(2)
    }));
    // 纵轴说明：同一年从下往上堆，点数即该年文献数（没有数值刻度，只能靠一句话说明）
    if (tl.caption) {
      const note = this.el(doc, 'text', {
        class: 'zg-tl-axis-note',
        x: tl.caption.x.toFixed(2), y: tl.caption.y.toFixed(2)
      });
      note.textContent = text('zg-timeline-axis-note') || this.AXIS_NOTE_FALLBACK;
      chart.appendChild(note);
    }

    if (tl.unknown) {
      const u = tl.unknown;
      chart.appendChild(this.el(doc, 'rect', {
        class: 'zg-tl-unknown-panel',
        x: u.x.toFixed(2), y: u.y.toFixed(2),
        width: u.width.toFixed(2), height: u.height.toFixed(2), rx: '8'
      }));
      const title = this.el(doc, 'text', {
        class: 'zg-tl-unknown-title',
        x: u.titleX.toFixed(2), y: u.titleY.toFixed(2)
      });
      title.textContent = textf('zg-timeline-unknown-count', { count: u.count })
        || ((text('zg-timeline-unknown') || this.UNKNOWN_FALLBACK) + ' · ' + u.count);
      chart.appendChild(title);
    }
    viewport.insertBefore(chart, viewport.firstChild);

    // 引线与标签分层画：所有引线在下、标签（带纸底）在上。
    // 旧版逐个 callout 画「引线 + 标签」，后面那组的引线会从前面标签的文字上划过去；
    // 分层后跨行引线最多伸到标签纸底边缘就被遮住，不再切字。
    const callouts = this.el(doc, 'g', { class: 'zg-tl-callouts' });
    const leaderLayer = this.el(doc, 'g', { class: 'zg-tl-leaders' });
    const labelLayer = this.el(doc, 'g', { class: 'zg-tl-labels' });
    const map = new Map();
    for (const callout of (tl.callouts || [])) {
      leaderLayer.appendChild(this.el(doc, 'line', {
        class: 'zg-tl-leader',
        x1: callout.leader.x1.toFixed(2), y1: callout.leader.y1.toFixed(2),
        x2: callout.leader.x2.toFixed(2), y2: callout.leader.y2.toFixed(2)
      }));
      const group = this.el(doc, 'g', { class: 'zg-tl-callout' });
      // 纸底色块垫在文字下：压住穿过的网格线与引线，深浅主题都取 --zg-bg
      group.appendChild(this.el(doc, 'rect', {
        class: 'zg-tl-label-bg',
        x: (callout.x - callout.width / 2 + 2).toFixed(2),
        y: (callout.y - 13).toFixed(2),
        width: Math.max(0, callout.width - 4).toFixed(2),
        height: '17',
        rx: '3'
      }));
      const label = this.el(doc, 'text', {
        class: 'zg-tl-label',
        x: callout.x.toFixed(2), y: callout.y.toFixed(2),
        'text-anchor': 'middle'
      });
      label.textContent = callout.label;
      group.appendChild(label);
      labelLayer.appendChild(group);
      map.set(callout.id, group);
    }
    callouts.appendChild(leaderLayer);
    callouts.appendChild(labelLayer);
    viewport.appendChild(callouts);
    return { chart, callouts: map };
  }
};
