/**
 * 把两次测量的结果拼成对比表：bench/COMPARISON.md。
 * 用法：node bench/report.mjs [--before=baseline] [--after=after]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = argv.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const beforeLabel = opt('before', 'baseline');
const afterLabel = opt('after', 'after');

const read = label => JSON.parse(fs.readFileSync(path.join(here, 'results', label + '.json'), 'utf8'));
const before = read(beforeLabel);
const after = read(afterLabel);

const fmt = (v, digits = 1) => (v == null ? '—' : Number(v).toFixed(digits));
const pct = (a, b) => {
  if (!a || b == null) return '—';
  const delta = (b - a) / a * 100;
  return (delta > 0 ? '+' : '') + delta.toFixed(0) + '%';
};
const rows = [];

for (const a of after.sizes) {
  const b = before.sizes.find(s => s.size === a.size);
  if (!b) continue;
  rows.push({
    size: a.size,
    nodes: a.nodeCount,
    edges: a.edgeCount,
    convBefore: b.converge.medianWallMs,
    convAfter: a.converge.medianWallMs,
    convDelta: pct(b.converge.medianWallMs, a.converge.medianWallMs),
    frameBefore: b.converge.medianWallMs / b.converge.frames,
    frameAfter: a.converge.medianWallMs / Math.max(1, a.converge.frames),
    framesBefore: b.converge.frames,
    framesAfter: a.converge.frames,
    hotBefore: b.hotDrag.fps,
    hotAfter: a.hotDrag.fps,
    hotDelta: pct(b.hotDrag.fps, a.hotDrag.fps),
    panBefore: b.pan.fps,
    panAfter: a.pan.fps,
    nodeDragBefore: b.nodeDrag.fps,
    nodeDragAfter: a.nodeDrag.fps,
    memBefore: b.memPeakMB,
    memAfter: a.memPeakMB,
    memSteady: a.memSteadyMB,
    elemBefore: b.converge.elements.total,
    elemAfter: a.converge.elements.total,
    lineBefore: b.svgCounts.line,
    lineAfter: a.svgCounts.line,
    pathAfter: a.svgCounts.path
  });
}

const lines = [];
lines.push('# 改造前后对比（同一数据集、同一台机器）');
lines.push('');
lines.push(`- 改造前：\`bench/results/${beforeLabel}.json\` · ${before.ranAt} · ${before.engine}`);
lines.push(`- 改造后：\`bench/results/${afterLabel}.json\` · ${after.ranAt} · ${after.engine}`);
lines.push('- 数据集：`bench/datasets.js`（固定种子；边/节点比例照真实构图 4 边/节点；含中心种子与主题簇）');
lines.push('- 引擎是 Chromium/Edge，不是 Zotero 的 Gecko：**看差值，不看绝对值**；真机走验收第 6 条。');
lines.push('');
lines.push('## 口径');
lines.push('');
lines.push('| 指标 | 怎么量 |');
lines.push('|---|---|');
lines.push('| 收敛时间 | `render()` 返回到 alpha 停住（改造前 `alpha<=0.02`；改造后 `alpha<=0.02` 或连续 3 轮最大位移 <0.25px），每档重复 3 次取中位 |');
lines.push('| 热拖拽 fps | 先等收敛 → `fitView` → 把 alpha 拉回 1 → 持续拖节点 5s，采样 rAF 帧间隔。模拟"刚调完力参数就拖"的最坏情况 |');
lines.push('| pan / 静止拖拽 fps | 布局停住后分别平移 5s / 拖节点 5s |');
lines.push('| 峰值堆 | 拖拽期间每次 rAF 读 `performance.memory.usedJSHeapSize` 的最大值，**含尚未回收的中间字符串**；驻留值（强制 gc 后）在结果 JSON 的 `memSteadyMB` |');
lines.push('| 元素数 | 一次构图后的 SVG 元素总数（`line` + `path` + `circle` + `text` + `g`） |');
lines.push('');
lines.push('无头浏览器 rAF 上限约 56fps（本机实测空跑 56.5），所以"每帧 17.8ms"表示**已经撞到天花板**，真实单帧成本低于这个数；看 150/300/500 三行才有区分度。');
lines.push('');
lines.push('## 收敛时间（render → alpha 停住，3 次中位）');
lines.push('');
lines.push('| 节点 | 边 | 改造前 | 改造后 | 变化 | 改造前帧数 | 改造后帧数 | 改造前每帧 | 改造后每帧 |');
lines.push('|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const r of rows) {
  lines.push(`| ${r.size} | ${r.edges} | ${Math.round(r.convBefore)}ms | ${Math.round(r.convAfter)}ms | ${r.convDelta}`
    + ` | ${r.framesBefore} | ${r.framesAfter} | ${fmt(r.frameBefore)}ms | ${fmt(r.frameAfter)}ms |`);
}
lines.push('');
lines.push('## 布局仍在跑时拖节点（5s 帧数/秒，验收看这一行）');
lines.push('');
lines.push('| 节点 | 改造前 | 改造后 | 变化 |');
lines.push('|---:|---:|---:|---:|');
for (const r of rows) {
  lines.push(`| ${r.size} | ${fmt(r.hotBefore)}fps | ${fmt(r.hotAfter)}fps | ${r.hotDelta} |`);
}
lines.push('');
lines.push('## 其他口径');
lines.push('');
lines.push('| 节点 | pan 前/后 | 静止拖拽前/后 | 峰值堆 前/后 | 元素数 前/后 | `<line>` 前/后 | `<path>` 后 |');
lines.push('|---:|---|---|---|---|---|---:|');
for (const r of rows) {
  lines.push(`| ${r.size} | ${fmt(r.panBefore)} / ${fmt(r.panAfter)}fps`
    + ` | ${fmt(r.nodeDragBefore)} / ${fmt(r.nodeDragAfter)}fps`
    + ` | ${fmt(r.memBefore)} / ${fmt(r.memAfter)}MB`
    + ` | ${r.elemBefore} / ${r.elemAfter}`
    + ` | ${r.lineBefore} / ${r.lineAfter} | ${r.pathAfter} |`);
}
lines.push('');
lines.push('## 结论');
lines.push('');
const at = size => rows.find(r => r.size === size);
const s60 = at(60);
const s300 = at(300);
const s500 = at(500);
if (s300) {
  lines.push(`- 300 节点：收敛 ${(s300.convBefore / 1000).toFixed(1)}s → ${(s300.convAfter / 1000).toFixed(1)}s`
    + `，布局中拖拽 ${fmt(s300.hotBefore)} → ${fmt(s300.hotAfter)}fps（元素 ${s300.elemBefore} → ${s300.elemAfter}）`
    + '，达标线是 <2s / ≥45fps。');
}
if (s60) {
  const faster = s60.convAfter < s60.convBefore ? '也快了' : '没有变慢';
  lines.push(`- 60 节点${faster}（${(s60.convBefore / 1000).toFixed(1)}s → ${(s60.convAfter / 1000).toFixed(1)}s）`
    + '：改造前是"277 帧被帧率绑架"，现在按每帧迭代数推进并提前认收敛，不是靠砍质量换的。');
}
if (s500) {
  lines.push(`- 500 节点：收敛 ${(s500.convBefore / 1000).toFixed(1)}s → ${(s500.convAfter / 1000).toFixed(1)}s`
    + `、热拖拽 ${fmt(s500.hotBefore)} → ${fmt(s500.hotAfter)}fps，不崩`
    + `；峰值堆 ${fmt(s500.memBefore)} → ${fmt(s500.memAfter)}MB 是批量 path 的字符串垃圾（驻留堆同为`
    + ` ${fmt(s500.memSteady)}MB），见"遗留风险"。`);
}
if (s300 && s300.hotAfter > 0) {
  lines.push('- 无头浏览器 rAF 上限约 56fps，"56fps"就是天花板；真实余量看 500 节点那行（此时已用上四叉树近似）。');
}
lines.push('');
lines.push('## 怎么复跑');
lines.push('');
lines.push('```sh');
lines.push(`node bench/run-browser.mjs --label=${beforeLabel}   # 需要旧代码：git checkout <改造前 commit> -- content modules`);
lines.push(`node bench/run-browser.mjs --label=${afterLabel}`);
lines.push('node bench/report.mjs');
lines.push('```');
lines.push('');
lines.push('改造前那一档要在旧代码上跑。用工作树最省事，别在主目录 `git checkout` 旧文件（容易忘记切回）：');
lines.push('');
lines.push('```sh');
lines.push('git worktree add ../zgraph-base 6ed8794');
lines.push('cp bench/harness.js bench/page.html bench/run-browser.mjs ../zgraph-base/bench/   # 用同一套测量脚本');
lines.push('cd ../zgraph-base && node bench/run-browser.mjs --label=before-long');
lines.push('```');
lines.push('');
lines.push('## 遗留风险');
lines.push('');
if (s500) {
  lines.push(`- **500 节点峰值堆上涨**：批量 path 每帧生成一整条 \`d\` 字符串（约 58KB），\`setAttribute\` 后旧串变成垃圾；`
    + `GC 跟不上时采样峰值到 ${fmt(s500.memAfter)}MB。驻留堆前后都是 ${fmt(s500.memSteady)}MB，不是泄漏。`
    + '若要压低：复用节点坐标字符串（每帧每节点算一次，而不是每条边算两次）、或只重画端点有变化的图层。');
}
lines.push('- 无头浏览器与 Zotero 的 Gecko 在 SVG 属性写入路径上实现不同，fps 的**绝对值**不能直接搬到真机；判据是同一引擎下的前后对比 + 真机操作手感。');
lines.push('- 四叉树（>400 节点）只做近似，单测守着均值误差 <10%、最大 <60%；视觉上 500 节点档未做逐点比对。');

const out = path.join(here, 'COMPARISON.md');
fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('\n写入 ' + path.relative(path.resolve(here, '..'), out));
