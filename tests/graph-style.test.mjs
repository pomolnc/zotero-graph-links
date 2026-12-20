/**
 * 共用节点样式模块（modules/graph-style.js）：图谱窗口与离线查看器同一份公式。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const styleFile = fileURLToPath(new URL('../modules/graph-style.js', import.meta.url));

function load() {
  const context = { Math, Number };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(styleFile, 'utf8'), context, { filename: styleFile });
  return context.ZoteroGraphStyle;
}

const Style = load();

test('节点半径统一为 10，与视图/关联度无关', () => {
  assert.equal(Style.NODE_RADIUS, 10);
  assert.equal(Style.nodeRadius(), 10);
});

test('关联度 → 透明度：低关联落到下限、高关联为 1、中间线性单调', () => {
  assert.equal(Style.opacityFromSim(0), Style.OPACITY_FLOOR);
  assert.equal(Style.opacityFromSim(Style.SIM_MIN), Style.OPACITY_FLOOR);
  assert.equal(Style.opacityFromSim(Style.SIM_MAX), 1);
  assert.equal(Style.opacityFromSim(1), 1);
  assert.equal(Style.opacityFromSim(NaN), Style.OPACITY_FLOOR);
  const mid = Style.opacityFromSim((Style.SIM_MIN + Style.SIM_MAX) / 2);
  assert.ok(mid > Style.OPACITY_FLOOR && mid < 1);
  assert.ok(Style.opacityFromSim(0.4) < Style.opacityFromSim(0.5));
  assert.ok(Style.opacityFromSim(0.6) < Style.opacityFromSim(0.8));
});
