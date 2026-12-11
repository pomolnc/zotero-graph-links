// 黄金样本生成器。只在刻意更新布局基线时才手动跑：
//   node tests/fixtures/make-item-pane-svg.mjs
// 平时测试只读 item-pane-svg.json；改了布局就要重跑并 review JSON 的 diff，
// 否则等于把回归网自己剪断。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadItemPane, createDocument, serialize, renderMini } from '../helpers/pane-harness.mjs';
import { listCases, miniFixture } from '../helpers/pane-fixtures.mjs';

const Pane = loadItemPane();

const lists = {};
for (const item of listCases()) {
  const doc = createDocument();
  lists[item.name] = serialize(
    Pane.buildNetworkSvg(doc, item.seed, item.refs, item.cits, item.width));
}

const doc = createDocument();
const tree = { lists, mini: serialize(renderMini(Pane, doc, miniFixture())) };

const out = fileURLToPath(new URL('./item-pane-svg.json', import.meta.url));
fs.writeFileSync(out, JSON.stringify(tree, null, 1) + '\n');
console.log('wrote', out, fs.statSync(out).size, 'bytes');
