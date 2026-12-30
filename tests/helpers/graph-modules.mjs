/**
 * 图谱窗口控制器（content/graph.js）依赖的展示/导出辅助模块加载器。
 *
 * 真实运行环境由 bootstrap.js 在插件作用域加载、经 ZoteroGraphCore 绑定到窗口；
 * 测试照抄同样的前置顺序（都在 content/graph.js 之前），避免每个测试各写一遍文件列表。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const GRAPH_UI_MODULE_FILES = [
  'graph-labels.js',
  'graph-detail.js',
  'graph-toast.js',
  'graph-export.js',
  'graph-timeline-paint.js'
].map(name => fileURLToPath(new URL('../../modules/' + name, import.meta.url)));

/** 把五个辅助模块按 bootstrap 的顺序加载进已创建的 vm context */
export function loadGraphUiModules(context) {
  for (const file of GRAPH_UI_MODULE_FILES) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
}
