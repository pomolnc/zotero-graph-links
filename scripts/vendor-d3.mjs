/**
 * 把 d3-force v3（纯 ESM）连同 d3-quadtree / d3-dispatch / d3-timer 打成一个
 * 经典脚本 modules/d3-force.bundle.js，挂到全局 ZoteroGraphD3Force。
 *
 * 为什么需要这一步：插件运行时是 loadSubScript 逐个加载经典脚本，没有模块系统，
 * 也禁止运行时联网；d3-force v3 只发布 ESM，不能直接 loadSubScript。
 * 产物提交进仓库，因此 npm test / npm run build 不依赖 node_modules 或网络；
 * 只有升级依赖或审计重建时才需要跑 `npm install && npm run vendor:d3`。
 *
 * 用法：npm run vendor:d3
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outFile = path.join(root, 'modules', 'd3-force.bundle.js');
const licenseFile = path.join(root, 'modules', 'd3-force.LICENSE.txt');
const packages = ['d3-force', 'd3-quadtree', 'd3-dispatch', 'd3-timer'];

const meta = packages.map(name => {
  const pkg = JSON.parse(fs.readFileSync(
    path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
  return {
    name,
    version: pkg.version,
    license: pkg.license,
    author: pkg.author && pkg.author.name ? pkg.author.name : 'Mike Bostock',
    text: fs.readFileSync(path.join(root, 'node_modules', name, 'LICENSE'), 'utf8').trim()
  };
});

const versionLine = meta.map(m => m.name + '@' + m.version).join(' + ');
const noticeLines = [
  '/*!',
  ' * Zotero Graph Links vendored force engine',
  ' * ' + versionLine,
  ' * Upstream: https://github.com/d3/d3-force',
  ' * Built as a classic script (IIFE) exposing global ZoteroGraphD3Force.',
  ' * Do not edit by hand; regenerate with `npm run vendor:d3` (scripts/vendor-d3.mjs).',
  ' *',
  ' * Third-party licenses (ISC):'
];
for (const m of meta) {
  noticeLines.push(' * ' + m.name + ' ' + m.version + ' — Copyright ' + m.author);
  for (const line of m.text.split(/\r?\n/)) noticeLines.push(' * ' + line);
}
const notice = noticeLines.join('\n') + '\n */\n';

const result = await build({
  stdin: {
    contents: [
      'export {',
      '  forceSimulation, forceLink, forceManyBody, forceCollide, forceX, forceY',
      "} from 'd3-force';"
    ].join('\n'),
    resolveDir: root,
    sourcefile: 'vendor-d3-entry.js',
    loader: 'js'
  },
  bundle: true,
  format: 'iife',
  globalName: 'ZoteroGraphD3Force',
  platform: 'neutral',
  target: ['es2018'],
  minify: true,
  legalComments: 'none',
  banner: { js: notice },
  outfile: outFile,
  write: false
});

const code = result.outputFiles[0].text;
fs.writeFileSync(outFile, code, 'utf8');

const license = [
  'Third-party licenses for modules/d3-force.bundle.js',
  '',
  'Bundled packages: ' + versionLine,
  '',
  ...meta.map(m => [
    '==== ' + m.name + ' ' + m.version + ' (' + m.license + ') ====',
    m.text,
    ''
  ].join('\n'))
].join('\n');
fs.writeFileSync(licenseFile, license, 'utf8');

console.log('写入 ' + path.relative(root, outFile) + ' (' + Buffer.byteLength(code, 'utf8') + ' bytes)');
console.log('写入 ' + path.relative(root, licenseFile));
