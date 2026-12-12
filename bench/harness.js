/**
 * 浏览器侧测量夹具：只调用 ZoteroGraphUI 的公开路径（render / 鼠标事件 / 视图变换），
 * 不碰内部字段以外的实现细节 —— 这样改造前后跑的是同一份测量代码。
 *
 * 口径（写进报告，别含糊）：
 * - 收敛时间：从 render() 调用到 rAF 停止再调度（layout.alpha<=0.02 且 timer==null）的墙钟。
 * - 帧率：5s 内 rAF 回调计数 / 实际秒数；同期每帧派发一次 mousemove，走真实的拖拽路径
 *   （pan = 空白处拖拽，node = 拖动一个节点，会持续 reheat 让力循环一直跑）。
 * - 内存：performance.memory.usedJSHeapSize 峰值（需 --enable-precise-memory-info）。
 */
window.ZoteroGraphBenchHarness = {
  median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  },

  p95(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
  },

  countElements() {
    const svg = document.getElementById('graph');
    return {
      total: svg.getElementsByTagName('*').length,
      lines: svg.getElementsByTagName('line').length,
      paths: svg.getElementsByTagName('path').length,
      groups: svg.getElementsByTagName('g').length,
      circles: svg.getElementsByTagName('circle').length,
      texts: svg.getElementsByTagName('text').length
    };
  },

  /** 模型坐标 → 客户端坐标（MouseEvent 用的是客户端坐标） */
  toClient(x, y) {
    const svg = document.getElementById('graph');
    const p = svg.createSVGPoint();
    p.x = x; p.y = y;
    const ctm = svg.getScreenCTM();
    const q = p.matrixTransform(ctm);
    return { x: q.x, y: q.y };
  },

  /** 找一块没有节点的空白（平移拖拽必须落在空白处，否则会变成拖节点） */
  blankPoint(layout) {
    const svg = document.getElementById('graph');
    let best = { x: 40, y: 40, score: -1 };
    for (let gx = 40; gx <= 760; gx += 40) {
      for (let gy = 40; gy <= 560; gy += 40) {
        let min = Infinity;
        for (const n of layout.nodes) min = Math.min(min, Math.hypot(n.x - gx, n.y - gy));
        if (min > best.score) best = { x: gx, y: gy, score: min };
      }
    }
    const c = this.toClient(best.x, best.y);
    return { model: { x: best.x, y: best.y }, client: c, clearance: best.score, svg };
  },

  /** 挑一个中等大小的节点拖：太小不好抓，太大压在中心 */
  dragNode(layout) {
    const sorted = layout.nodes.slice().sort((a, b) => (a.r || 10) - (b.r || 10));
    const node = sorted[Math.floor(sorted.length / 2)];
    return { node, client: this.toClient(node.x, node.y) };
  },

  async measureConverge(graph) {
    const UI = window.ZoteroGraphUI;
    UI.state.rawGraph = graph;
    UI.state.drag = null;
    const t0 = performance.now();
    UI.render(graph);
    const started = performance.now();
    let frames = 0;
    // 收敛判据以布局模块为准（alpha 到底 或 连续几轮几乎不动），改造前后都靠这一句
    const stopped = layout => {
      if (UI.state.timer != null) return false;
      if (!layout) return true;
      if (window.ZoteroGraphForce && window.ZoteroGraphForce.shouldStop) {
        return window.ZoteroGraphForce.shouldStop(layout);
      }
      return layout.alpha <= 0.02;
    };
    await new Promise(resolve => {
      const poll = () => {
        frames++;
        const layout = UI.state.layout;
        if (stopped(layout)) return resolve();
        if (performance.now() - t0 > 120000) return resolve();
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });
    const done = performance.now();
    return {
      wallMs: done - t0,
      renderMs: started - t0,
      frames,
      iterations: UI.state.layout ? UI.state.layout.iterations || frames : frames,
      alpha: UI.state.layout ? UI.state.layout.alpha : null,
      elements: this.countElements()
    };
  },

  async measureFps(kind, durationMs) {
    const UI = window.ZoteroGraphUI;
    const layout = UI.state.layout;
    const svg = document.getElementById('graph');
    const started = performance.now();
    let frames = 0;
    let memMax = 0;
    const intervals = [];
    let last = started;
    let point;

    UI.state.drag = null;
    if (kind === 'pan') {
      point = this.blankPoint(layout);
      svg.dispatchEvent(new MouseEvent('mousedown',
        { clientX: point.client.x, clientY: point.client.y, button: 0, bubbles: true }));
    }
    else {
      point = this.dragNode(layout);
      svg.dispatchEvent(new MouseEvent('mousedown',
        { clientX: point.client.x, clientY: point.client.y, button: 0, bubbles: true }));
    }

    await new Promise(resolve => {
      const step = () => {
        const t = performance.now();
        const elapsed = t - started;
        const angle = elapsed / 320;
        const radius = kind === 'pan' ? 60 : 45;
        const at = this.toClient(point.node ? point.node.x : point.model.x,
          point.node ? point.node.y : point.model.y);
        window.dispatchEvent(new MouseEvent('mousemove', {
          clientX: at.x + Math.cos(angle) * radius,
          clientY: at.y + Math.sin(angle) * radius,
          bubbles: true
        }));
        frames++;
        intervals.push(t - last);
        last = t;
        if (performance.memory) {
          memMax = Math.max(memMax, performance.memory.usedJSHeapSize);
        }
        if (elapsed >= durationMs) return resolve();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });

    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    const wall = performance.now() - started;
    const steady = intervals.slice(5);
    return {
      fps: frames / (wall / 1000),
      frames,
      wallMs: wall,
      p95Interval: this.p95(steady),
      meanInterval: steady.reduce((a, b) => a + b, 0) / Math.max(1, steady.length),
      memPeakMB: memMax ? memMax / (1024 * 1024) : null
    };
  },

  /** 与生产代码同一条路径：克隆当前 DOM 再序列化 */
  /** 与窗口「导出 SVG」同一条路径：走 UI.exportSvgString（旧代码没有它，退回裸克隆） */
  serializeSvg() {
    const UI = window.ZoteroGraphUI;
    if (UI && typeof UI.exportSvgString === 'function') {
      const text = UI.exportSvgString();
      if (text) return text;
    }
    const svg = document.getElementById('graph');
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    return new XMLSerializer().serializeToString(clone);
  },

  async setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  },

  /**
   * 布局还在跑的时候拖节点 —— 这才是用户说的"发涩"。
   * 静止后再拖，帧间位移极小，瓦片能复用，量出来的帧率会骗人。
   *
   * 先让布局跑完（顺带完成"自动适应视图"），再把 alpha 重新加热到 1 并拖 5s：
   * 这样视图是用户真正看到的取景（整张图可见），布局是热的 —— 两个条件都成立，
   * 而且不会因为节点跑到屏幕外被浏览器省掉绘制而虚高。
   */
  async measureFpsHot(graph) {
    const UI = window.ZoteroGraphUI;
    UI.state.rawGraph = graph;
    UI.state.drag = null;
    UI.render(graph);
    await new Promise(done => {
      const poll = () => {
        const layout = UI.state.layout;
        const stopped = UI.state.timer == null && (!layout
          || (window.ZoteroGraphForce && window.ZoteroGraphForce.shouldStop(layout)
            ? window.ZoteroGraphForce.shouldStop(layout) : layout.alpha <= 0.02));
        if (stopped) return done();
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });
    UI.state.layout.alpha = 1;
    UI.state.layout.quiet = 0;
    if (UI.state.layoutTick && UI.state.timer == null) {
      UI.state.timer = requestAnimationFrame(UI.state.layoutTick);
    }
    const hot = await this.measureFps('node', 5000);
    hot.layoutStillRunning = UI.state.layout.alpha > 0.02;
    hot.alphaEnd = Number(UI.state.layout.alpha.toFixed(4));
    return hot;
  },

  /** 强制 GC 后的驻留堆：排除新生代垃圾，用于"真占了多少" */
  steadyHeapMB() {
    if (typeof window.gc === 'function') window.gc();
    if (!performance.memory) return null;
    return performance.memory.usedJSHeapSize / (1024 * 1024);
  },

  async measureAll(size) {
    const graph = window.ZoteroGraphBenchData.makeGraph(size);
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await this.measureConverge(graph));
    const converged = runs[runs.length - 1];
    const svgText = this.serializeSvg();
    const steadyMB = this.steadyHeapMB();
    const pan = await this.measureFps('pan', 5000);
    const node = await this.measureFps('node', 5000);
    const hot = await this.measureFpsHot(graph);
    return {
      size,
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      converge: {
        medianWallMs: this.median(runs.map(r => r.wallMs)),
        runs: runs.map(r => Math.round(r.wallMs)),
        medianRenderMs: this.median(runs.map(r => r.renderMs)),
        frames: converged.frames,
        iterations: converged.iterations,
        elements: converged.elements
      },
      pan,
      nodeDrag: node,
      hotDrag: hot,
      memPeakMB: Math.max(pan.memPeakMB || 0, node.memPeakMB || 0, hot.memPeakMB || 0) || null,
      memSteadyMB: steadyMB,
      svgLength: svgText.length,
      svgCounts: {
        line: (svgText.match(/<line /g) || []).length,
        path: (svgText.match(/<path /g) || []).length,
        text: (svgText.match(/<text /g) || []).length,
        circle: (svgText.match(/<circle /g) || []).length
      }
    };
  }
};
