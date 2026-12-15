/**
 * 用 Edge/Chromium 跑 bench/page.html，把三类数字量出来：
 * 收敛墙钟、拖拽/平移帧率、峰值 JS 堆。走 CDP，不装任何 npm 依赖。
 *
 * 用法：
 *   node bench/run-browser.mjs --label=baseline
 *   node bench/run-browser.mjs --label=after --sizes=60,150,300,500 --no-shots
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const EDGE = process.env.EDGE_PATH
  || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const argv = process.argv.slice(2);
const opt = name => {
  const hit = argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : null;
};
const label = opt('label') || 'run';
const sizes = (opt('sizes') || '60,150,300,500').split(',').map(Number);
const withShots = !argv.includes('--no-shots');
const shotsOnly = argv.includes('--shots-only');
// 实验用：覆盖单个力参数，看同一批数据的画面差异（不写进结果 JSON 的对比表）
const forceOverride = {
  repulsion: opt('repulsion') ? Number(opt('repulsion')) : null,
  attraction: opt('attraction') ? Number(opt('attraction')) : null,
  linkDistance: opt('link') ? Number(opt('link')) : null
};
const outDir = path.join(here, 'results');
const shotDir = path.join(here, 'shots');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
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
    const timer = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('页面求值超时：' + expression.slice(0, 60))), timeout);
    });
    const call = this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      allowUnsafeEvalBlockedByCSP: true
    }).then(res => {
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        throw new Error('页面异常：' + (d.exception && d.exception.description || d.text));
      }
      return res.result.value;
    });
    return Promise.race([call, timer]);
  }
}

async function waitForDebugger(port) {
  const url = `http://127.0.0.1:${port}/json/version`;
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    }
    catch (e) { /* 还没起来 */ }
    await sleep(120);
  }
  throw new Error('Edge 调试端口没起来：' + url);
}

async function main() {
  const port = 9400 + (process.pid % 400);
  const userDataDir = path.join(os.tmpdir(), 'zgraph-bench-' + Date.now());
  const proc = spawn(EDGE, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--enable-precise-memory-info',
    '--js-flags=--expose-gc',
    '--allow-file-access-from-files',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--force-device-scale-factor=1',
    '--window-size=1400,1000',
    'about:blank'
  ], { stdio: 'ignore' });

  let cdp = null;
  try {
    const version = await waitForDebugger(port);
    const target = await (await fetch(
      `http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    cdp = new Cdp(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: pathToFileURL(path.join(here, 'page.html')).href });
    await cdp.waitEvent('Page.loadEventFired');

    // 预检：headless=new 必须真的在跑 rAF，否则量出来的"帧率"是假的
    const probe = await cdp.evaluate(`(async () => {
      let frames = 0;
      const gaps = [];
      let last = performance.now();
      const t0 = last;
      await new Promise(done => {
        const step = () => {
          const now = performance.now();
          frames++;
          gaps.push(now - last);
          last = now;
          if (now - t0 > 2000) return done();
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      const wall = performance.now() - t0;
      return { frames, wall, fps: frames / (wall / 1000),
        gaps: gaps.slice(3).sort((a, b) => a - b),
        harness: typeof window.ZoteroGraphBenchHarness,
        hasPerf: !!performance.memory, gc: typeof window.gc };
    })()`);
    if (probe.harness !== 'object') throw new Error('测量夹具没加载');
    const gapMedian = probe.gaps[Math.floor(probe.gaps.length / 2)] || 0;
    console.log('引擎：' + version['Browser'] + ' · 空跑 rAF ' + probe.fps.toFixed(1)
      + 'fps（帧间隔中位 ' + gapMedian.toFixed(1) + 'ms）· performance.memory='
      + probe.hasPerf + ' · gc=' + probe.gc);
    // 空跑都到不了 30fps，说明这个宿主在节流，量出来的帧率没有意义
    if (probe.fps < 30) {
      throw new Error('空跑 rAF 只有 ' + probe.fps.toFixed(1) + 'fps，宿主在节流，帧率不可信');
    }

    const results = [];
    if (shotsOnly) { /* 只出图，不跑测量 */ }
    else if (argv.includes('--diag')) {
      // 拆账：一帧里多少时间在力循环（layout.tick），多少在 DOM 写入与绘制
      for (const size of sizes) {
        const r = await cdp.evaluate(`(async () => {
          const UI = window.ZoteroGraphUI;
          const g = window.ZoteroGraphBenchData.makeGraph(${size});
          UI.state.rawGraph = g;
          UI.state.drag = null;
          UI.render(g);
          const layout = UI.state.layout;
          const F = window.ZoteroGraphForce;
          const origTick = F.tick;
          let simMs = 0;
          let simCalls = 0;
          // 包住引擎的 tick()（UI 每帧调用它），拆出力循环耗时与其余绘制/DOM 耗时
          F.tick = function (sim, iters, budget) {
            const t = performance.now();
            const r = origTick.call(F, sim, iters, budget);
            simMs += performance.now() - t;
            simCalls++;
            return r;
          };
          const gaps = [];
          let last = performance.now();
          const t0 = last;
          await new Promise(done => {
            const step = () => {
              const now = performance.now();
              gaps.push(now - last);
              last = now;
              if (F.shouldStop(layout) && UI.state.timer == null) return done();
              if (now - t0 > 120000) return done();
              requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          });
          F.tick = origTick;
          const wall = performance.now() - t0;
          const frames = gaps.length;
          gaps.sort((a, b) => a - b);
          return {
            size: ${size}, frames, wallMs: wall,
            iterations: layout.iterations,
            simMs, simCalls,
            simPerFrame: simMs / Math.max(1, simCalls),
            simPerIteration: simMs / Math.max(1, layout.iterations),
            domMs: wall - simMs,
            domPerFrame: (wall - simMs) / Math.max(1, frames),
            frameMs: wall / Math.max(1, frames),
            gapP50: gaps[Math.floor(gaps.length / 2)],
            gapP95: gaps[Math.floor(gaps.length * 0.95)]
          };
        })()`);
        console.log('n=' + r.size + ' 帧数 ' + r.frames + ' · 力循环 ' + r.simMs.toFixed(0)
          + 'ms（' + r.simPerFrame.toFixed(2) + 'ms/帧, ' + r.simPerIteration.toFixed(2)
          + 'ms/轮）· 非力循环 ' + r.domPerFrame.toFixed(1)
          + 'ms/帧 · 单帧 ' + r.frameMs.toFixed(1) + 'ms · 帧间隔 p50 '
          + r.gapP50.toFixed(1) + ' p95 ' + r.gapP95.toFixed(1) + ' · 轮数 ' + r.iterations);
      }
      return;
    }
    for (const size of shotsOnly ? [] : sizes) {
      const t0 = Date.now();
      const r = await cdp.evaluate(
        `window.ZoteroGraphBenchHarness.measureAll(${size})`);
      r.wallSeconds = (Date.now() - t0) / 1000;
      results.push(r);
      console.log(`n=${size} 收敛 ${Math.round(r.converge.medianWallMs)}ms`
        + ` (${r.converge.runs.map(v => Math.round(v)).join('/')}ms)`
        + ` · pan ${r.pan.fps.toFixed(1)}fps · node ${r.nodeDrag.fps.toFixed(1)}fps`
        + ` · 元素 ${r.converge.elements.total} · 堆 ${r.memPeakMB ? r.memPeakMB.toFixed(1) + 'MB' : '—'}`);
    }

    const shots = [];
    const forceJs = [
      forceOverride.repulsion != null ? 'force.repulsion = ' + forceOverride.repulsion + ';' : '',
      forceOverride.attraction != null ? 'force.attraction = ' + forceOverride.attraction + ';' : '',
      forceOverride.linkDistance != null ? 'force.linkDistance = ' + forceOverride.linkDistance + ';' : ''
    ].join(' ');

    if (withShots) {
      const shotSpecs = [];
      for (const size of [60, 150, 300, 500]) {
        for (const theme of ['light', 'dark']) shotSpecs.push({ size, theme });
      }
      for (const spec of shotSpecs) {
        const rect = await cdp.evaluate(`(async () => {
          const H = window.ZoteroGraphBenchHarness;
          await H.setTheme('${spec.theme}');
          const force = window.ZoteroGraphUI.state.force;
          ${forceJs}
          const g = window.ZoteroGraphBenchData.makeGraph(${spec.size});
          window.ZoteroGraphUI.state.rawGraph = g;
          window.ZoteroGraphUI.render(g);
          await new Promise(done => {
            const t0 = performance.now();
            const poll = () => {
              const UI = window.ZoteroGraphUI;
              const l = UI.state.layout;
              const stopped = UI.state.timer == null && (!l
                || (window.ZoteroGraphForce && window.ZoteroGraphForce.shouldStop
                  ? window.ZoteroGraphForce.shouldStop(l) : l.alpha <= 0.02));
              if (stopped || performance.now() - t0 > 20000) return done();
              requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          });
          const r = document.getElementById('stage').getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        })()`);
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 },
          captureBeyondViewport: false
        });
        const file = path.join(shotDir, `${label}-${spec.size}-${spec.theme}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        shots.push(path.relative(root, file));

        if (spec.theme === 'light' && (spec.size === 300 || spec.size === 500)) {
          const svgText = await cdp.evaluate('window.ZoteroGraphBenchHarness.serializeSvg()');
          const svgFile = path.join(outDir, `${label}-${spec.size}.svg`);
          fs.writeFileSync(svgFile, svgText, 'utf8');
          shots.push(path.relative(root, svgFile));
        }
      }
    }

    const payload = {
      label,
      forceOverride,
      engine: version['Browser'],
      userAgent: await cdp.evaluate('navigator.userAgent'),
      ceilingFps: gapMedian ? 1000 / gapMedian : null,
      ranAt: new Date().toISOString(),
      shots,
      sizes: results
    };
    const file = path.join(outDir, label + '.json');
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    console.log('\n写入 ' + path.relative(root, file));
    if (shots.length) console.log('留证 ' + shots.join(', '));
  }
  finally {
    try { if (cdp) await cdp.send('Browser.close'); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

main().then(() => process.exit(0)).catch(e => {
  console.error('失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});
