/**
 * 量「放射状 / 时间轴」两种确定性布局在固定数据集上的切换耗时，并出三布局截图。
 *
 * 为什么不塞进 run-browser.mjs：那份脚本量的是力导向的收敛/帧率/堆，口径写进了
 * specs/graph-performance.md，改它的主流程会让已发布的前后对比表失去可比性。
 * 这里共用同一套 page.html / datasets.js / harness，只多一个模式维度。
 *
 * 用法：
 *   node bench/run-modes.mjs --sizes=300 --label=modes
 *   node bench/run-modes.mjs --sizes=60,150,300,500 --no-shots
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
const label = opt('label') || 'modes';
const sizes = (opt('sizes') || '300').split(',').map(Number);
const withShots = !argv.includes('--no-shots');
const MODES = ['radial', 'timeline'];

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

  send(method, params) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 超时：' + method));
        }
      }, 180000);
    });
  }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error('页面异常：' + (r.exceptionDetails.exception
        ? r.exceptionDetails.exception.description : r.exceptionDetails.text));
    }
    return r.result.value;
  }

  waitEvent(method) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = () => {
        const hit = this.events.find(e => e.method === method);
        if (hit) return resolve(hit);
        if (Date.now() - started > 30000) return reject(new Error('等不到事件 ' + method));
        setTimeout(poll, 50);
      };
      poll();
    });
  }
}

async function waitForDebugger(port) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    }
    catch (e) { /* 还没起来 */ }
    await sleep(200);
  }
  throw new Error('Edge 调试端口一直没起来（' + port + '）');
}

async function main() {
  const port = 9600 + (process.pid % 300);
  const userDataDir = path.join(os.tmpdir(), 'zgraph-modes-' + Date.now());
  const proc = spawn(EDGE, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--enable-precise-memory-info',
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

    const probe = await cdp.evaluate(`(async () => {
      let frames = 0;
      const t0 = performance.now();
      await new Promise(done => {
        const step = () => {
          frames++;
          if (performance.now() - t0 > 1000) return done();
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      return {
        fps: frames / ((performance.now() - t0) / 1000),
        harness: typeof window.ZoteroGraphBenchHarness,
        modes: typeof window.ZoteroGraphLayoutModes
      };
    })()`);
    if (probe.harness !== 'object') throw new Error('测量夹具没加载');
    if (probe.modes !== 'object') throw new Error('布局模式模块没加载');
    console.log('引擎：' + version['Browser'] + ' · 空跑 rAF ' + probe.fps.toFixed(1) + 'fps');

    const rows = [];
    for (const size of sizes) {
      for (const mode of MODES) {
        const r = await cdp.evaluate(
          `window.ZoteroGraphBenchHarness.measureMode(
             window.ZoteroGraphBenchData.makeGraph(${size}), '${mode}', 3)`);
        rows.push(r);
        console.log(`n=${size} ${mode.padEnd(8)} 切换 ${r.medianMs.toFixed(1)}ms`
          + ` (${r.runs.join('/')}ms) · 世界 ${r.world.width.toFixed(0)}×${r.world.height.toFixed(0)}`
          + ` · 缩放 ${(r.zoom * 100).toFixed(0)}% · 元素 ${r.elements.total}`
          + ' · 全图在视口内=' + r.fitsViewport);
      }
    }

    const shots = [];
    if (withShots) {
      for (const size of sizes) {
        for (const mode of MODES) {
          for (const theme of ['light', 'dark']) {
            const shot = await cdp.evaluate(
              `window.ZoteroGraphBenchHarness.shootMode(
                 window.ZoteroGraphBenchData.makeGraph(${size}), '${mode}', '${theme}')`);
            const png = await cdp.send('Page.captureScreenshot', {
              format: 'png',
              clip: { x: shot.rect.x, y: shot.rect.y, width: shot.rect.width,
                height: shot.rect.height, scale: 1 },
              captureBeyondViewport: false
            });
            const file = path.join(shotDir, `modes-${size}-${mode}-${theme}.png`);
            fs.writeFileSync(file, Buffer.from(png.data, 'base64'));
            shots.push(path.relative(root, file));
            if (theme === 'light') {
              const svgFile = path.join(outDir, `modes-${size}-${mode}.svg`);
              fs.writeFileSync(svgFile, shot.svg, 'utf8');
              shots.push(path.relative(root, svgFile));
            }
            const tl = shot.timeline;
            console.log(`  出图 ${size}-${mode}-${theme}：`
              + (tl
                ? `年表图 年份列 ${tl.years} · 关键标注 ${tl.callouts} · 未知 ${tl.unknown}（${tl.unknownRows} 行）`
                : `列 ${shot.columns} · 孤立 ${shot.isolated}`)
              + ` · 缩放 ${(shot.zoom * 100).toFixed(0)}%`);
          }
        }
      }
    }

    const file = path.join(outDir, label + '.json');
    fs.writeFileSync(file, JSON.stringify({
      label,
      engine: version['Browser'],
      ranAt: new Date().toISOString(),
      ceilingFps: probe.fps,
      shots,
      modes: rows
    }, null, 2), 'utf8');
    console.log('\n写入 ' + path.relative(root, file));
    if (shots.length) console.log('留证 ' + shots.length + ' 个文件');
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
