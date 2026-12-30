/**
 * 交互式缩略图谱视图（条目面板「关系图谱」栏的 SVG 画布）。
 *
 * 从 item-pane.js 抽出的独立组件：几何/样式来自 ZoteroGraphLayout（纯函数），
 * 受力由可选的 ZoteroGraphForce 提供，本模块只负责「建 DOM + 交互 + 动画调度」，
 * 不读 Zotero 单例、不碰 item-pane 的状态。条目面板通过 buildMiniGraphView 薄委托调用。
 *
 * 对外只有 createView(doc, graph, levels, width, height, opts) 一个入口，
 * 返回的控制器契约见 createView 上方的注释。
 */
var ZoteroGraphMiniGraph = {
  SVGNS: 'http://www.w3.org/2000/svg',
  /** 画布最小尺寸（传入更小的值会被夹到这两个下限） */
  MIN_WIDTH: 220,
  MIN_HEIGHT: 160,
  /** 调用方没传高度时的默认画布高（与条目面板 MINI_HEIGHT 一致） */
  DEFAULT_HEIGHT: 250,
  /** 缩放范围：滚轮 / 按钮都夹在这个区间内 */
  MIN_K: 0.5,
  MAX_K: 4,
  /** 力导向边界：顶部 22px 留给「全图」按钮与说明条，左右各 14px */
  MARGIN_X: 14,
  MARGIN_Y: 22,
  /** 指针位移超过这个像素数才算拖拽（否则按点击处理） */
  DRAG_THRESHOLD_PX: 3,
  /** 拖拽松手后多久内的 click 不能误当成点选 */
  CLICK_SUPPRESS_MS: 80,

  /** 各节点度数（给 miniNodeStyle 定大小用）：id → 度数 */
  degrees(nodes, edges) {
    const degree = new Map((nodes || []).map(node => [node.id, 0]));
    for (const edge of edges || []) {
      if (degree.has(edge.source)) degree.set(edge.source, degree.get(edge.source) + 1);
      if (degree.has(edge.target)) degree.set(edge.target, degree.get(edge.target) + 1);
    }
    return degree;
  },

  /**
   * 交互式缩略图谱：SVG 渲染 + 力导向动态布局 + 拖拽/平移/缩放/点选。
   *
   * 与旧静态图的差别：
   *  - 视图变换放在独立 <g class="zgp-viewport"> 上（平移/缩放只改这一个 transform），
   *    节点组用 translate(x,y) 定位，边随节点坐标重写两端；
   *  - 初始坐标仍先用 layoutMiniGraph 摆一版确定性的，再用 ZoteroGraphForce 同步预收敛
   *    （不跑入场动画，避免切条目时闪半成品）；用户拖拽节点时才起 rAF 让邻居实时响应；
   *  - 单击节点只选中（回调 onSelect，由调用方在下方展开详情），双击/详情按钮才打开；
   *  - 拖空白平移、滚轮以指针为中心缩放，缩放/平移不触发重绘节点；
   *  - 没有 ZoteroGraphForce（桩 DOM / 测试 / 引擎缺失）时自动退化为确定性坐标，
   *    拖拽只移动节点本身，其余交互不变。
   *
   * opts: { canvas, onSelect(node, rec), onClear(), onOpen(node, rec) }；传函数等价于 { onOpen }。
   * 返回控制器：{ svg, viewport, width, height, nodes, edges, select, clearSelection,
   *   getSelected, openNode, zoomAt, resetView, moveNodeTo, destroy, getView, getSimulation }。
   */
  createView(doc, graph, levels, width, height, opts) {
    const SVGNS = this.SVGNS;
    const options = typeof opts === 'function' ? { onOpen: opts } : (opts || {});
    const L = (typeof ZoteroGraphLayout !== 'undefined' && ZoteroGraphLayout) ? ZoteroGraphLayout : null;
    if (!L) {
      Zotero.debug('Zotero Graph ItemPane: modules/graph-layout.js not loaded');
      throw new Error('图形布局没能加载，请重新打开条目后再试');
    }
    const F = (typeof ZoteroGraphForce !== 'undefined' && ZoteroGraphForce) ? ZoteroGraphForce : null;
    const W = Math.max(this.MIN_WIDTH, Math.round(width || 300));
    const H = Math.max(this.MIN_HEIGHT, Math.round(height || this.DEFAULT_HEIGHT));
    const rawNodes = (graph && graph.nodes) || [];
    const edges = (graph && graph.edges) || [];
    const levelMap = levels || new Map();
    const getRec = id => (levelMap && typeof levelMap.get === 'function'
      ? (levelMap.get(id) || levelMap.get(String(id)) || null) : null);
    const degree = this.degrees(rawNodes, edges);

    const nodes = rawNodes.map(raw => {
      const isSeed = raw.relation === 'seed';
      const rec = getRec(raw.id);
      const level = rec && rec.localLevel ? rec.localLevel : (isSeed ? 'matched' : 'missing');
      const style = L.miniNodeStyle(raw, {
        isSeed, degree: degree.get(raw.id) || 0, level
      });
      return Object.assign({}, raw, {
        label: '',
        r: style.r,
        __style: style,
        __isSeed: isSeed,
        __level: level
      });
    });

    // 确定性初值：种子居中、同输入同结果；随后交给力导向预收敛
    const box = L.miniBox(W, H);
    const initial = L.layoutMiniGraph(nodes, edges, box);
    nodes.forEach((node, i) => {
      const p = initial[i];
      node.x = p ? p.x : W / 2;
      node.y = p ? p.y : H / 2;
      node.vx = 0;
      node.vy = 0;
    });

    let sim = null;
    if (F && typeof F.create === 'function' && typeof F.tick === 'function' && nodes.length > 1) {
      try {
        const radii = new Map(nodes.map(node => [node.id, node.r]));
        sim = F.create({
          nodes: nodes.map(node => Object.assign({}, node)),
          edges,
          width: W,
          height: H,
          radii,
          config: {
            marginX: this.MARGIN_X,
            marginY: this.MARGIN_Y,
            collideGap: 6,
            // 缩略图不画节点标签，节点外接占位只按圆半径算，别给不存在的标签留位置
            labelOffset: 0,
            labelDescender: 0
          }
        });
        let guard = 0;
        while (sim.alpha > sim.config.alphaMin && guard < 320) {
          F.tick(sim, 1, 0);
          guard++;
        }
      }
      catch (e) {
        Zotero.debug('Zotero Graph ItemPane: mini force layout failed: ' + e);
        sim = null;
      }
    }
    const renderNodes = sim ? sim.nodes : nodes;
    const nodeById = new Map(renderNodes.map(node => [String(node.id), node]));

    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'zgp-svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('width', '100%');
    const viewport = doc.createElementNS(SVGNS, 'g');
    viewport.setAttribute('class', 'zgp-viewport');
    viewport.setAttribute('transform', 'translate(0.00,0.00) scale(1.0000)');
    const edgeLayer = doc.createElementNS(SVGNS, 'g');
    edgeLayer.setAttribute('class', 'zgp-edge-layer');
    const nodeLayer = doc.createElementNS(SVGNS, 'g');
    nodeLayer.setAttribute('class', 'zgp-node-layer');
    viewport.appendChild(edgeLayer);
    viewport.appendChild(nodeLayer);
    svg.appendChild(viewport);

    const state = {
      drag: null,
      selectedId: null,
      draggingId: null,
      view: { x: 0, y: 0, k: 1 },
      raf: 0,
      destroyed: false,
      suppressClickUntil: 0,
      lastPointerEvt: null
    };
    const win = (doc && doc.defaultView) || null;
    const BASE_NODE_CLASS = 'zgp-node';
    const BASE_EDGE_CLASS = 'zgp-edge';
    const DRAG_THRESHOLD_PX = this.DRAG_THRESHOLD_PX;
    const CLICK_SUPPRESS_MS = this.CLICK_SUPPRESS_MS;
    const MIN_K = this.MIN_K;
    const MAX_K = this.MAX_K;

    // 边图层：颜色/透明度按边类型与强度逐条给
    const edgeEls = [];
    for (const edge of edges) {
      const a = nodeById.get(String(edge.source));
      const b = nodeById.get(String(edge.target));
      if (!a || !b) continue;
      const style = L.miniEdgeStyle(edge, edge.kind === 'seed' ? b : null);
      const line = doc.createElementNS(SVGNS, 'line');
      line.setAttribute('x1', a.x.toFixed(1));
      line.setAttribute('y1', a.y.toFixed(1));
      line.setAttribute('x2', b.x.toFixed(1));
      line.setAttribute('y2', b.y.toFixed(1));
      line.setAttribute('stroke', style.stroke);
      line.setAttribute('stroke-width', style.width);
      line.setAttribute('stroke-opacity', style.opacity);
      line.setAttribute('class', BASE_EDGE_CLASS);
      edgeLayer.appendChild(line);
      edgeEls.push({ edge, el: line, a, b });
    }

    // 节点图层：<g> 承担定位与交互，子元素是 circle（视觉）+ 透明命中区
    const nodeEls = new Map();
    for (const node of renderNodes) {
      const style = node.__style || L.miniNodeStyle(node, {
        isSeed: node.relation === 'seed',
        degree: degree.get(node.id) || 0,
        level: node.__level
      });
      const isSeed = node.relation === 'seed';
      const g = doc.createElementNS(SVGNS, 'g');
      g.setAttribute('class', BASE_NODE_CLASS);
      g.setAttribute('data-node-id', String(node.id));
      g.setAttribute('transform', 'translate(' + node.x.toFixed(2) + ',' + node.y.toFixed(2) + ')');
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', String(node.title || '(untitled)')
        + (isSeed ? '，种子文献' : (node.relation === 'citation' ? '，被引文献' : '，引用文献')));
      const tip = doc.createElementNS(SVGNS, 'title');
      tip.textContent = (node.title || '(untitled)')
        + (node.year ? ' (' + node.year + ')' : '')
        + (isSeed ? ' · 种子文献' : (node.relation === 'citation' ? ' · 被引' : ' · 引用'))
        + ' · 单击查看详情，双击打开';
      g.appendChild(tip);
      const circle = doc.createElementNS(SVGNS, 'circle');
      circle.setAttribute('cx', '0');
      circle.setAttribute('cy', '0');
      circle.setAttribute('r', style.r.toFixed(1));
      circle.setAttribute('fill', style.fill);
      circle.setAttribute('fill-opacity', style.fillOpacity);
      // 种子加一圈底色描边：它是整个邻域的枢纽，又被自己的边包住，不描边认不出来
      if (style.stroke) {
        circle.setAttribute('stroke', style.stroke);
        circle.setAttribute('stroke-width', style.strokeWidth);
      }
      g.appendChild(circle);
      // 命中区放大点击/拖拽目标：叶子节点圆半径只有 3.2px，直接点很难中
      const hitSize = Math.max(20, (style.r + 6) * 2);
      const hit = doc.createElementNS(SVGNS, 'rect');
      hit.setAttribute('class', 'zgp-hit');
      hit.setAttribute('x', (-hitSize / 2).toFixed(1));
      hit.setAttribute('y', (-hitSize / 2).toFixed(1));
      hit.setAttribute('width', hitSize.toFixed(1));
      hit.setAttribute('height', hitSize.toFixed(1));
      hit.setAttribute('rx', '4');
      g.appendChild(hit);
      nodeEls.set(String(node.id), g);
      nodeLayer.appendChild(g);
    }

    function applyView() {
      viewport.setAttribute('transform',
        'translate(' + state.view.x.toFixed(2) + ',' + state.view.y.toFixed(2)
        + ') scale(' + state.view.k.toFixed(4) + ')');
    }

    function paintPositions() {
      for (const node of renderNodes) {
        const g = nodeEls.get(String(node.id));
        if (g) {
          g.setAttribute('transform',
            'translate(' + node.x.toFixed(2) + ',' + node.y.toFixed(2) + ')');
        }
      }
      for (const item of edgeEls) {
        item.el.setAttribute('x1', item.a.x.toFixed(1));
        item.el.setAttribute('y1', item.a.y.toFixed(1));
        item.el.setAttribute('x2', item.b.x.toFixed(1));
        item.el.setAttribute('y2', item.b.y.toFixed(1));
      }
    }

    function applySelection() {
      const selected = state.selectedId;
      for (const [id, g] of nodeEls) {
        let cls = BASE_NODE_CLASS;
        if (selected != null) cls += (id === selected ? ' is-selected' : ' is-dimmed');
        if (state.draggingId != null && id === state.draggingId) cls += ' is-dragging';
        g.setAttribute('class', cls);
      }
      for (const item of edgeEls) {
        let cls = BASE_EDGE_CLASS;
        if (selected != null) {
          const hit = String(item.edge.source) === selected || String(item.edge.target) === selected;
          cls += hit ? ' is-focus' : ' is-dim';
        }
        item.el.setAttribute('class', cls);
      }
    }

    function clientToSvg(evt) {
      try {
        if (typeof svg.getScreenCTM === 'function' && typeof svg.createSVGPoint === 'function') {
          const pt = svg.createSVGPoint();
          pt.x = Number(evt.clientX) || 0;
          pt.y = Number(evt.clientY) || 0;
          const ctm = svg.getScreenCTM();
          if (ctm) {
            const q = pt.matrixTransform(ctm.inverse());
            return { x: q.x, y: q.y };
          }
        }
      }
      catch (e) {}
      try {
        if (typeof svg.getBoundingClientRect === 'function') {
          const rect = svg.getBoundingClientRect();
          if (rect && rect.width > 0 && rect.height > 0) {
            return {
              x: ((Number(evt.clientX) || 0) - rect.left) * (W / rect.width),
              y: ((Number(evt.clientY) || 0) - rect.top) * (H / rect.height)
            };
          }
        }
      }
      catch (e) {}
      return { x: Number(evt.clientX) || 0, y: Number(evt.clientY) || 0 };
    }

    function findNodeId(target) {
      let el = target || null;
      let guard = 0;
      while (el && el !== svg && guard < 16) {
        if (typeof el.getAttribute === 'function') {
          const id = el.getAttribute('data-node-id');
          if (id != null && id !== '') return String(id);
        }
        el = el.parentNode || null;
        guard++;
      }
      return null;
    }

    function scheduleTick() {
      if (state.destroyed || !sim || !F) return;
      if (state.raf) return;
      if (!(sim.alpha > sim.config.alphaMin)) return;
      const raf = win && typeof win.requestAnimationFrame === 'function'
        ? win.requestAnimationFrame.bind(win) : null;
      if (!raf) {
        // 桩 DOM / 无 rAF 环境：同步收敛到最后，行为等价于浏览器里跑完动画
        state.raf = 1;
        tickOnce();
        return;
      }
      state.raf = raf(tickOnce);
    }

    function tickOnce() {
      state.raf = 0;
      if (state.destroyed || !sim || !F) return;
      const canvas = options.canvas;
      if (canvas && canvas.isConnected === false) { view.destroy(); return; }
      try {
        F.tick(sim, 1, 12);
      }
      catch (e) {
        Zotero.debug('Zotero Graph ItemPane: mini force tick failed: ' + e);
        sim = null;
        return;
      }
      paintPositions();
      scheduleTick();
    }

    function zoomAt(factor, sx, sy) {
      const v = state.view;
      const k2 = Math.max(MIN_K, Math.min(MAX_K, v.k * factor));
      if (!Number.isFinite(k2) || k2 === v.k) return;
      const f = k2 / v.k;
      v.x = sx - (sx - v.x) * f;
      v.y = sy - (sy - v.y) * f;
      v.k = k2;
      applyView();
    }

    function resetView() {
      state.view.x = 0;
      state.view.y = 0;
      state.view.k = 1;
      applyView();
    }

    function select(id) {
      if (state.destroyed) return;
      const key = String(id);
      const node = nodeById.get(key);
      if (!node) return;
      state.selectedId = key;
      applySelection();
      if (typeof options.onSelect === 'function') {
        try { options.onSelect(node, getRec(node.id)); }
        catch (e) { Zotero.debug('Zotero Graph ItemPane: onSelect failed: ' + e); }
      }
    }

    function clearSelection() {
      if (state.destroyed || state.selectedId == null) return;
      state.selectedId = null;
      applySelection();
      if (typeof options.onClear === 'function') {
        try { options.onClear(); }
        catch (e) { Zotero.debug('Zotero Graph ItemPane: onClear failed: ' + e); }
      }
    }

    function openNode(id, rec) {
      if (state.destroyed) return;
      const node = nodeById.get(String(id));
      if (!node) return;
      const record = rec !== undefined ? rec : getRec(node.id);
      if (typeof options.onOpen === 'function') {
        try { options.onOpen(node, record); }
        catch (e) { Zotero.debug('Zotero Graph ItemPane: onOpen failed: ' + e); }
      }
    }

    function moveNodeTo(id, mx, my) {
      const node = nodeById.get(String(id));
      if (!node) return;
      node.x = Math.max(10, Math.min(W - 10, mx));
      node.y = Math.max(10, Math.min(H - 10, my));
      if (sim) {
        node.fx = node.x;
        node.fy = node.y;
        node.pinned = true;
        node.vx = 0;
        node.vy = 0;
        if (typeof F.wakeDrag === 'function') F.wakeDrag(sim);
      }
      paintPositions();
      if (sim) scheduleTick();
    }

    function beginNodeDrag(drag) {
      state.draggingId = drag.id;
      if (sim) sim.dragging = true;
      applySelection();
    }

    function endNodeDrag(drag) {
      state.draggingId = null;
      applySelection();
      if (!sim) return;
      const node = nodeById.get(String(drag.id));
      if (node) {
        node.pinned = false;
        node.fx = null;
        node.fy = null;
        node.vx = 0;
        node.vy = 0;
      }
      sim.dragging = false;
      sim.alpha = Math.max(sim.alpha || 0, 0.2);
      sim.quiet = 0;
      scheduleTick();
    }

    function destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      state.drag = null;
      if (state.raf && win && typeof win.cancelAnimationFrame === 'function') {
        try { win.cancelAnimationFrame(state.raf); } catch (e) {}
      }
      state.raf = 0;
      sim = null;
      if (win && typeof win.removeEventListener === 'function') {
        try {
          win.removeEventListener('pointermove', onPointerMove);
          win.removeEventListener('pointerup', onPointerUp);
          win.removeEventListener('pointercancel', onPointerCancel);
        }
        catch (e) {}
      }
    }

    const view = {
      svg,
      viewport,
      width: W,
      height: H,
      nodes: renderNodes,
      edges,
      select,
      clearSelection,
      getSelected: () => state.selectedId,
      openNode,
      zoomAt,
      resetView,
      moveNodeTo,
      destroy,
      getView: () => ({ x: state.view.x, y: state.view.y, k: state.view.k }),
      getSimulation: () => sim
    };

    function onPointerDown(evt) {
      if (!evt) return;
      if (evt.button != null && evt.button !== 0) return;
      const id = findNodeId(evt.target);
      state.drag = {
        type: id != null ? 'node' : 'pan',
        id,
        last: clientToSvg(evt),
        startClient: { x: Number(evt.clientX) || 0, y: Number(evt.clientY) || 0 },
        moved: false
      };
      state.lastPointerEvt = null;
      if (id == null) svg.setAttribute('class', 'zgp-svg is-panning');
      // 刻意不在 pointerdown 抓指针：setPointerCapture 会把随后的 click / dblclick
      // 改派到 svg（抓取元素），节点组上的 click 监听收不到——表现就是点节点没反应、不出详情。
      // 只有真的拖动起来（位移越过阈值）才在 pointermove 里接管指针。
    }

    function onPointerMove(evt) {
      const drag = state.drag;
      if (!drag || !evt) return;
      // svg 与 window 都挂了同一条监听（拖出窗口仍跟手），同一个事件对象只处理一次
      if (evt === state.lastPointerEvt) return;
      state.lastPointerEvt = evt;
      const cx = Number(evt.clientX) || 0;
      const cy = Number(evt.clientY) || 0;
      if (!drag.moved) {
        const dist = Math.hypot(cx - drag.startClient.x, cy - drag.startClient.y);
        if (dist < DRAG_THRESHOLD_PX) return;
        drag.moved = true;
        // 确认是拖拽后才抓指针；这时的尾随 click 由 suppressClickUntil 抑制，不影响点选
        if (evt.pointerId != null && typeof svg.setPointerCapture === 'function') {
          try { svg.setPointerCapture(evt.pointerId); drag.captured = true; } catch (e) {}
        }
        if (drag.type === 'node') beginNodeDrag(drag);
      }
      if (typeof evt.preventDefault === 'function') evt.preventDefault();
      const p = clientToSvg(evt);
      if (drag.type === 'pan') {
        const v = state.view;
        v.x += p.x - drag.last.x;
        v.y += p.y - drag.last.y;
        drag.last = p;
        applyView();
      }
      else {
        const v = state.view;
        moveNodeTo(drag.id, (p.x - v.x) / v.k, (p.y - v.y) / v.k);
      }
    }

    function finishDrag(drag, cancelled) {
      if (!drag) return;
      if (drag.type === 'pan') {
        svg.setAttribute('class', 'zgp-svg');
        if (!drag.moved && !cancelled) clearSelection();
      }
      else if (drag.moved) {
        // 拖完紧接着的 click 不能误当成点选
        state.suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
        endNodeDrag(drag);
      }
      else {
        endNodeDrag(drag);
      }
    }

    function onPointerUp(evt) {
      const drag = state.drag;
      state.drag = null;
      try {
        if (drag && drag.captured && evt && evt.pointerId != null
          && typeof svg.releasePointerCapture === 'function') {
          svg.releasePointerCapture(evt.pointerId);
        }
      }
      catch (e) {}
      finishDrag(drag, false);
    }

    function onPointerCancel() {
      const drag = state.drag;
      state.drag = null;
      finishDrag(drag, true);
    }

    function onWheel(evt) {
      if (!evt) return;
      if (typeof evt.preventDefault === 'function') evt.preventDefault();
      const dy = Number(evt.deltaY) || 0;
      if (!dy) return;
      const p = clientToSvg(evt);
      zoomAt(dy < 0 ? 1.12 : 1 / 1.12, p.x, p.y);
    }

    svg.addEventListener('pointerdown', onPointerDown);
    svg.addEventListener('pointermove', onPointerMove);
    svg.addEventListener('pointerup', onPointerUp);
    svg.addEventListener('pointercancel', onPointerCancel);
    svg.addEventListener('wheel', onWheel, { passive: false });
    // 拖出画布/窗口时仍能收到 move/up（同一个事件对象在 onPointerMove 里去重）
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('pointermove', onPointerMove);
      win.addEventListener('pointerup', onPointerUp);
      win.addEventListener('pointercancel', onPointerCancel);
    }

    for (const [id, g] of nodeEls) {
      g.addEventListener('click', () => {
        if (Date.now() < state.suppressClickUntil) return;
        view.select(id);
      });
      g.addEventListener('dblclick', evt => {
        if (Date.now() < state.suppressClickUntil) return;
        if (evt && typeof evt.preventDefault === 'function') evt.preventDefault();
        view.openNode(id);
      });
      g.addEventListener('keydown', evt => {
        if (evt && (evt.key === 'Enter' || evt.key === ' ')) {
          if (typeof evt.preventDefault === 'function') evt.preventDefault();
          view.select(id);
        }
      });
    }

    return view;
  },
};
