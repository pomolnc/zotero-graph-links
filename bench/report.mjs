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
lines.push('## 怎么复跑');
lines.push('');
lines.push('```sh');
lines.push(`node bench/run-browser.mjs --label=${beforeLabel}   # 需要旧代码：git checkout <改造前 commit> -- content modules`);
lines.push(`node bench/run-browser.mjs --label=${afterLabel}`);
lines.push('node bench/report.mjs');
lines.push('```');

const out = path.join(here, 'COMPARISON.md');
fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
console.log('\n写入 ' + path.relative(path.resolve(here, '..'), out));
