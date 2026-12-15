/**
 * 拖拽专项验证（验收第 3 条）：按住静止 → 绕圈拖 2 秒 → 松手。
 *
 * 四项数字：
 *   1. 按住静止 0.5s 内残余位移接近 0（看最后 100ms 最大单帧位移与末帧位移）
 *   2. 松手到静默 < 0.6s（UI 停止调度且引擎 shouldStop 为真）
 *   3. 邻居不被弹飞：拖拽期间非拖拽节点的单帧最大位移（上限见 MAX_NEIGHBOR_STEP）
 *   4. 拖拽期间 ≥ 45fps
 * 另证：节点跟随指针（换算缩放/平移）、拖拽档 alpha 稳定在低档、拖拽节点提到最上层并带抓取态、
 * 松手后恢复 DOM 顺序、节点保持 pinned（沿用原行为）。
 *
 * 用法：node bench/drag-test.mjs [--size=300] [--label=drag]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const argv = process.argv.slice(2);
const opt = name => {
  const hit = argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : null;
};
const size = Number(opt('size') || 300);
const label = opt('label') || 'drag';
// 邻居单帧位移上限（屏幕 px）：约 0.7 个中等节点直径，超过就属于"被弹飞"
const MAX_NEIGHBOR_STEP_SCREEN = 12;
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
        return;
      }
      this.events.push(msg);
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async waitEvent(method, timeout = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const idx = this.events.findIndex(e => e.method === method);
      if (idx >= 0) return this.events.splice(idx, 1)[0];
      await sleep(40);
    }
    throw new Error('等待事件超时：' + method);
  }
  async evaluate(expression, timeout = 300000) {
    const timer = new Promise((_, reject) => setTimeout(
      () => reject(new Error('页面求值超时：' + expression.slice(0, 60))), timeout));
    const call = this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true
    }).then(res => {
      if (res.exceptionDetails) {
        throw new Error('页面异常：' + (res.exceptionDetails.exception && res.exceptionDetails.exception.description || res.exceptionDetails.text));
      }
      return res.result.value;
    });
    return Promise.race([call, timer]);
  }
}

async function main() {
  const port = 9600 + (process.pid % 300);
  const userDataDir = path.join(os.tmpdir(), 'zgraph-drag-' + Date.now());
  const proc = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    '--enable-precise-memory-info', '--js-flags=--expose-gc', '--allow-file-access-from-files',
    '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--force-device-scale-factor=1', '--window-size=1400,1000', 'about:blank'
  ], { stdio: 'ignore' });
  let cdp = null;
  try {
    let version = null;
    for (let i = 0; i < 200 && !version; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) version = await r.json(); } catch (e) {}
      if (!version) await sleep(100);
    }
    if (!version) throw new Error('Edge 调试端口没起来');
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('CDP 连接失败')), { once: true }); });
    cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: pathToFileURL(path.join(here, 'page.html')).href });
    await cdp.waitEvent('Page.loadEventFired');
    console.error('[drag] loaded');

    console.error('[drag] setup start');
    const setup = await cdp.evaluate(`(async () => {
      const UI = window.ZoteroGraphUI;
      const F = window.ZoteroGraphForce;
      // 与 run-browser 的浅色截图保持同一主题
      document.documentElement.setAttribute('data-theme', 'light');
      // bench 页只画图不跑 init()；真实窗口的事件绑定入口单独调一下，
      // 这样鼠标事件走的才是插件同一份 bindGraphEvents / moveNode / 点击命中逻辑
      if (!UI.state.eventsBound) UI.bindGraphEvents();
      const g = window.ZoteroGraphBenchData.makeGraph(${size});
      UI.state.rawGraph = g;
      UI.state.drag = null;
      UI.render(g);
      const layout = UI.state.layout;
      await new Promise(done => {
        const poll = () => {
          if (UI.state.timer == null && F.shouldStop(UI.state.layout)) return done();
          requestAnimationFrame(poll);
        };
        requestAnimationFrame(poll);
      });
      const svg = document.getElementById('graph');
      // 模型坐标 → 屏幕坐标：必须经 .zg-viewport（缩放/平移都在它上面），
      // 直接用根 svg 的 CTM 漏掉视图变换，点不中节点。
      const viewport = svg.querySelector('g.zg-viewport') || svg;
      const toClient = (x, y) => {
        const p = svg.createSVGPoint(); p.x = x; p.y = y;
        const q = p.matrixTransform(viewport.getScreenCTM());
        return { x: q.x, y: q.y };
      };
      // 选一个邻居最多的非种子节点（拖它最能看出邻居响应），度数相同时取半径中位
      const deg = new Map();
      for (const e of layout.edges) {
        deg.set(e.source, (deg.get(e.source) || 0) + 1);
        deg.set(e.target, (deg.get(e.target) || 0) + 1);
      }
      const candidates = layout.nodes.filter(n => n.relation !== 'seed');
      candidates.sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0));
      const node = candidates[0];
      const nodeEl = node.element;
      const parent = nodeEl.parentNode;
      const domIndexBefore = Array.prototype.indexOf.call(parent.children, nodeEl);
      const view = { k: UI.state.view.k, x: UI.state.view.x, y: UI.state.view.y };

      const d = window.__dt = {
        UI, F, node, layout, svg, toClient, parent, nodeEl, domIndexBefore, view,
        phase: 'idle', circle: null, hold: null, releaseResult: null
      };

      d.startPointer = () => {
        const c = toClient(node.x, node.y);
        svg.dispatchEvent(new MouseEvent('mousedown', { clientX: c.x, clientY: c.y, button: 0, bubbles: true }));
      };

      d.hold = async () => {
        d.startPointer();
        // 先挪 4 个屏幕像素把物理叫醒（moveNode → wakeNodeDrag），然后按住不动 0.5s
        const c = toClient(node.x, node.y);
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: c.x + 4, clientY: c.y, bubbles: true }));
        const t0 = performance.now();
        let last = performance.now();
        let prev = layout.nodes.map(n => ({ x: n.x, y: n.y }));
        const gaps = [];
        let maxStepAll = 0, maxStepNeighbor = 0, last100Max = 0, lastFrameMax = 0;
        let alphaMin = Infinity, alphaMax = -Infinity;
        await new Promise(done => {
          const step = () => {
            const now = performance.now();
            gaps.push(now - last);
            const elapsed = now - t0;
            let stepMax = 0, neighMax = 0;
            for (const n of layout.nodes) {
              const p = prev[n.index];
              const dist = Math.hypot(n.x - p.x, n.y - p.y);
              if (dist > stepMax) stepMax = dist;
              if (n !== node && dist > neighMax) neighMax = dist;
              p.x = n.x; p.y = n.y;
            }
            if (stepMax > maxStepAll) maxStepAll = stepMax;
            if (neighMax > maxStepNeighbor) maxStepNeighbor = neighMax;
            if (elapsed >= 400) last100Max = Math.max(last100Max, stepMax);
            lastFrameMax = stepMax;
            alphaMin = Math.min(alphaMin, layout.alpha);
            alphaMax = Math.max(alphaMax, layout.alpha);
            last = now;
            if (elapsed >= 500) return done();
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
        d.hold = {
          wallMs: performance.now() - t0,
          maxStepAll, maxStepNeighbor, last100Max, lastFrameMax,
          alphaMin, alphaMax,
          quiet: layout.quiet,
          timerNull: UI.state.timer == null,
          stopped: F.shouldStop(layout),
          grabbedClass: nodeEl.classList.contains('zg-node-dragging'),
          onTop: parent.lastChild === nodeEl,
          svgGrabbing: svg.classList.contains('zg-dragging-node')
        };
        return d.hold;
      };

      d.measureRelease = async () => {
        const t0 = performance.now();
        const alphaBefore = layout.alpha;
        const prev = layout.nodes.map(n => ({ x: n.x, y: n.y }));
        let maxStepAfterRelease = 0;
        let lastFrame = 0;
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        let releaseMs = null;
        await new Promise(done => {
          const poll = () => {
            const now = performance.now();
            let stepMax = 0;
            for (const n of layout.nodes) {
              const p = prev[n.index];
              const dist = Math.hypot(n.x - p.x, n.y - p.y);
              if (dist > stepMax) stepMax = dist;
              p.x = n.x; p.y = n.y;
            }
            if (stepMax > maxStepAfterRelease) maxStepAfterRelease = stepMax;
            lastFrame = stepMax;
            if (releaseMs == null && UI.state.timer == null && F.shouldStop(layout)) {
              releaseMs = now - t0;
            }
            if (releaseMs != null && now - t0 > releaseMs + 150) return done();
            if (now - t0 > 3000) { if (releaseMs == null) releaseMs = now - t0; return done(); }
            requestAnimationFrame(poll);
          };
          requestAnimationFrame(poll);
        });
        d.releaseResult = {
          releaseMs,
          alphaBefore,
          alphaEnd: layout.alpha,
          alphaTarget: layout.alphaTarget,
          stopped: F.shouldStop(layout),
          timerNull: UI.state.timer == null,
          maxStepAfterRelease,
          lastFrame,
          pinned: !!node.pinned,
          domRestored: Array.prototype.indexOf.call(parent.children, nodeEl) === domIndexBefore,
          grabbedClassRemoved: !nodeEl.classList.contains('zg-node-dragging'),
          svgGrabbingRemoved: !svg.classList.contains('zg-dragging-node'),
          dragCleared: UI.state.drag == null
        };
        return d.releaseResult;
      };
      d.release = () => d.measureRelease();

      d.startCircle = (ms, radiusModel) => {
        const cx = node.x, cy = node.y;
        const centerClient = toClient(cx, cy);
        const start = performance.now();
        let resolveDone;
        d.circleDone = new Promise(res => { resolveDone = res; });
        let last = start;
        const prev = layout.nodes.map(n => ({ x: n.x, y: n.y }));
        const m = d.circle = {
          ms, radiusModel, frames: 0, intervals: [],
          maxStepNeighbor: 0, p95Samples: [], maxStepAny: 0,
          maxFollowErr: 0, alphaMin: Infinity, alphaMax: -Infinity,
          topDuring: false, grabbedDuring: false, done: false
        };
        const loop = () => {
          const now = performance.now();
          const elapsed = now - start;
          if (elapsed >= ms) {
            // 绕圈结束时同一次 rAF 回调里立刻松手，量「松手→静默」的真实冷却时间
            m.done = true;
            d.measureRelease().then(() => resolveDone(d.releaseResult));
            return;
          }
          m.frames++;
          m.intervals.push(now - last); last = now;
          // 采样上一帧物理结果（不含本轮 moveNode）
          let stepMax = 0, neighMax = 0;
          for (const n of layout.nodes) {
            const p = prev[n.index];
            const dist = Math.hypot(n.x - p.x, n.y - p.y);
            if (dist > stepMax) stepMax = dist;
            if (n !== node && dist > neighMax) neighMax = dist;
            p.x = n.x; p.y = n.y;
          }
          if (stepMax > m.maxStepAny) m.maxStepAny = stepMax;
          if (neighMax > m.maxStepNeighbor) m.maxStepNeighbor = neighMax;

          const angle = (elapsed / ms) * Math.PI * 2;
          // 指针绕模型空间里的固定圆心转圈；屏幕坐标经当前 view（缩放/平移）换算
          // 半径前 300ms 从 0 平滑展开，避免第一帧把节点瞬移 90px 撞进邻居（测试假象）
          const radius = radiusModel * Math.min(1, elapsed / 300);
          const targetModelX = cx + Math.cos(angle) * radius;
          const targetModelY = cy + Math.sin(angle) * radius;
          const client = toClient(targetModelX, targetModelY);
          window.dispatchEvent(new MouseEvent('mousemove', {
            clientX: client.x, clientY: client.y, bubbles: true
          }));
          // 节点应贴在指针的模型坐标上（被 moveNode 夹在 20..width-20 / height-20 内）
          const expectX = Math.max(20, Math.min(layout.width - 20, targetModelX));
          const expectY = Math.max(20, Math.min(layout.height - 20, targetModelY));
          const err = Math.hypot(node.x - expectX, node.y - expectY);
          if (err > m.maxFollowErr) m.maxFollowErr = err;
          m.alphaMin = Math.min(m.alphaMin, layout.alpha);
          m.alphaMax = Math.max(m.alphaMax, layout.alpha);
          m.topDuring = m.topDuring || parent.lastChild === nodeEl;
          m.grabbedDuring = m.grabbedDuring || nodeEl.classList.contains('zg-node-dragging');
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
        return { started: true, centerModel: { x: cx, y: cy }, centerClient };
      };

      d.finishCircle = () => {
        const m = d.circle;
        const gaps = m.intervals.slice(3).sort((a, b) => a - b);
        const p95 = gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.95))] || 0;
        return {
          frames: m.frames,
          done: m.done,
          maxStepNeighbor: m.maxStepNeighbor,
          maxStepAny: m.maxStepAny,
          maxFollowErr: m.maxFollowErr,
          alphaMin: m.alphaMin,
          alphaMax: m.alphaMax,
          topDuring: m.topDuring,
          grabbedDuring: m.grabbedDuring,
          p95Interval: p95,
          stillGrabbed: nodeEl.classList.contains('zg-node-dragging'),
          stillOnTop: parent.lastChild === nodeEl
        };
      };

      d.release = async () => {
        const t0 = performance.now();
        const alphaBefore = layout.alpha;
        const prev = layout.nodes.map(n => ({ x: n.x, y: n.y }));
        let maxStepAfterRelease = 0;
        let lastFrame = 0;
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        let releaseMs = null;
        await new Promise(done => {
          const poll = () => {
            const now = performance.now();
            let stepMax = 0;
            for (const n of layout.nodes) {
              const p = prev[n.index];
              const dist = Math.hypot(n.x - p.x, n.y - p.y);
              if (dist > stepMax) stepMax = dist;
              p.x = n.x; p.y = n.y;
            }
            if (stepMax > maxStepAfterRelease) maxStepAfterRelease = stepMax;
            lastFrame = stepMax;
            if (releaseMs == null && UI.state.timer == null && F.shouldStop(layout)) {
              releaseMs = now - t0;
            }
            if (releaseMs != null && now - t0 > releaseMs + 150) return done();
            if (now - t0 > 3000) { if (releaseMs == null) releaseMs = now - t0; return done(); }
            requestAnimationFrame(poll);
          };
          requestAnimationFrame(poll);
        });
        d.releaseResult = {
          releaseMs,
          alphaBefore,
          alphaEnd: layout.alpha,
          alphaTarget: layout.alphaTarget,
          stopped: F.shouldStop(layout),
          timerNull: UI.state.timer == null,
          maxStepAfterRelease,
          lastFrame,
          pinned: !!node.pinned,
          domRestored: Array.prototype.indexOf.call(parent.children, nodeEl) === domIndexBefore,
          grabbedClassRemoved: !nodeEl.classList.contains('zg-node-dragging'),
          svgGrabbingRemoved: !svg.classList.contains('zg-dragging-node'),
          dragCleared: UI.state.drag == null
        };
        return d.releaseResult;
      };

      d.summary = () => ({
        size: ${size},
        view,
        node: { id: node.id, r: node.r, x: node.x, y: node.y },
        hold: d.hold,
        circle: d.finishCircle(),
        release: d.releaseResult,
        floor: F.DEFAULTS.dragAlphaFloor,
        alphaMin: F.DEFAULTS.alphaMin
      });
      return { ready: true, size: ${size}, view, node: { id: node.id, r: node.r } };
    })()`);

    console.error('[drag] setup done', JSON.stringify(setup));
    const rect = await cdp.evaluate(`(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    const shotDir = path.join(here, 'shots');
    fs.mkdirSync(shotDir, { recursive: true });
    const shoot = async name => {
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 },
        captureBeyondViewport: false
      });
      const file = path.join(shotDir, name);
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      return path.relative(root, file);
    };

    console.error('[drag] hold start');
    const hold = await cdp.evaluate('window.__dt.hold()');
    console.error('[drag] hold done', JSON.stringify(hold));
    const holdShot = await shoot(`${label}-${size}-hold.png`);

    console.error('[drag] circle start');
    await cdp.evaluate('window.__dt.startCircle(2000, 90)');
    await sleep(1050);
    const movingShot = await shoot(`${label}-${size}-moving.png`);
    await sleep(1050);
    console.error('[drag] waiting release');
    await cdp.evaluate('window.__dt.circleDone.then(() => true)');
    const circle = await cdp.evaluate('Object.assign({}, window.__dt.finishCircle(), { done: window.__dt.circle.done })');
    const release = await cdp.evaluate('window.__dt.releaseResult');
    console.error('[drag] circle done', JSON.stringify(circle));
    console.error('[drag] release done', JSON.stringify(release));
    const releasedShot = await shoot(`${label}-${size}-released.png`);
    const summary = await cdp.evaluate('window.__dt.summary()');

    const fps = circle.frames / 2.0;
    const stats = {
      label, size, engine: version.Browser,
      ranAt: new Date().toISOString(),
      view: setup.view,
      node: setup.node,
      hold: {
        wallMs: Math.round(hold.wallMs),
        maxStepAll: Number(hold.maxStepAll.toFixed(2)),
        last100msMaxStep: Number(hold.last100Max.toFixed(2)),
        lastFrameStep: Number(hold.lastFrameMax.toFixed(2)),
        alphaRange: [Number(hold.alphaMin.toFixed(4)), Number(hold.alphaMax.toFixed(4))],
        quiet: hold.quiet,
        timerNull: hold.timerNull,
        stopped: hold.stopped,
        grabbedClass: hold.grabbedClass,
        onTop: hold.onTop,
        svgGrabbing: hold.svgGrabbing
      },
      drag: {
        seconds: 2,
        frames: circle.frames,
        fps: Number(fps.toFixed(1)),
        p95IntervalMs: Number(circle.p95Interval.toFixed(1)),
        maxNeighborStepPx: Number(circle.maxStepNeighbor.toFixed(2)),
        maxNeighborStepScreenPx: Number((circle.maxStepNeighbor * setup.view.k).toFixed(2)),
        maxAnyStepPx: Number(circle.maxStepAny.toFixed(2)),
        maxFollowErrPx: Number(circle.maxFollowErr.toFixed(3)),
        alphaRange: [Number(circle.alphaMin.toFixed(4)), Number(circle.alphaMax.toFixed(4))],
        topDuring: circle.topDuring,
        grabbedDuring: circle.grabbedDuring
      },
      release: {
        releaseMs: Number(release.releaseMs.toFixed(0)),
        alphaBefore: Number(release.alphaBefore.toFixed(4)),
        alphaEnd: Number(release.alphaEnd.toFixed(4)),
        alphaTarget: release.alphaTarget,
        stopped: release.stopped,
        timerNull: release.timerNull,
        maxStepAfterRelease: Number(release.maxStepAfterRelease.toFixed(2)),
        lastFrameStep: Number(release.lastFrame.toFixed(3)),
        pinned: release.pinned,
        domRestored: release.domRestored,
        grabbedClassRemoved: release.grabbedClassRemoved,
        svgGrabbingRemoved: release.svgGrabbingRemoved,
        dragCleared: release.dragCleared
      },
      shots: [holdShot, movingShot, releasedShot],
      checks: {
        holdResidualNearZero: hold.last100Max < 0.5 && hold.stopped === true,
        releaseUnder600ms: release.releaseMs < 600 && release.stopped === true,
        neighborStepBounded: circle.maxStepNeighbor * setup.view.k <= MAX_NEIGHBOR_STEP_SCREEN,
        dragFpsAtLeast45: fps >= 45,
        alphaLowDuringDrag: circle.alphaMax <= summary.floor + 1e-3,
        followPointer: circle.maxFollowErr * setup.view.k < 1.5,
        grabbedAndTop: hold.grabbedClass && hold.onTop && hold.svgGrabbing && circle.topDuring && circle.grabbedDuring,
        releaseClean: release.pinned && release.domRestored && release.grabbedClassRemoved
          && release.svgGrabbingRemoved && release.dragCleared && release.alphaTarget === 0
      }
    };
    const outDir = path.join(here, 'results');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, label + '-' + size + '.json'), JSON.stringify(stats, null, 2), 'utf8');
    console.log(JSON.stringify(stats, null, 2));
    const failed = Object.entries(stats.checks).filter(([, v]) => !v).map(([k]) => k);
    if (failed.length) {
      console.error('未通过：' + failed.join(', '));
      process.exitCode = 1;
    } else {
      console.log('拖拽专项全部通过');
    }
  }
  finally {
    try { if (cdp) cdp.ws.close(); } catch (e) {}
    try { proc.kill(); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) {}
  }
}

main().then(() => process.exit(process.exitCode || 0)).catch(e => { console.error('失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
