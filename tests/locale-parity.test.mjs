/**
 * 文案体系守护：
 *  1) 中英 FTL 的顶层消息键必须一一对应——只加中文不加英文，英文界面就会露出 key；
 *  2) graph.xhtml 里 data-l10n-id 引用的每个键必须两份 FTL 都有；
 *  3) 同一文件里不允许重复键（Fluent 后者覆盖前者，表现为"改了没生效"）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const FTL_FILES = {
  'zh-CN': root + 'locale/zh-CN/zotero-graph.ftl',
  'en-US': root + 'locale/en-US/zotero-graph.ftl'
};
const XHTML = root + 'content/graph.xhtml';

// 顶层消息键在行首（属性以 . 开头且缩进，不会被这条正则命中）
function parseMessages(file) {
  const text = fs.readFileSync(file, 'utf8');
  const keys = [];
  const seen = new Map();
  const re = /^([A-Za-z][A-Za-z0-9_-]*)\s*=/gm;
  let hit;
  while ((hit = re.exec(text))) {
    const key = hit[1];
    keys.push(key);
    const line = text.slice(0, hit.index).split('\n').length;
    if (seen.has(key)) seen.set(key, seen.get(key).concat(line));
    else seen.set(key, [line]);
  }
  return { keys, seen };
}

const bundles = Object.fromEntries(
  Object.entries(FTL_FILES).map(([locale, file]) => [locale, parseMessages(file)])
);

test('zh-CN and en-US FTL define the same set of message keys', () => {
  const zh = new Set(bundles['zh-CN'].keys);
  const en = new Set(bundles['en-US'].keys);
  const onlyZh = [...zh].filter(key => !en.has(key));
  const onlyEn = [...en].filter(key => !zh.has(key));
  assert.deepEqual(onlyZh, [], '只在 zh-CN 里有的键：' + onlyZh.join(', '));
  assert.deepEqual(onlyEn, [], '只在 en-US 里有的键：' + onlyEn.join(', '));
});

test('no FTL file defines the same message key twice', () => {
  for (const [locale, parsed] of Object.entries(bundles)) {
    const duplicates = [...parsed.seen.entries()]
      .filter(([, lines]) => lines.length > 1)
      .map(([key, lines]) => key + ' @' + lines.join('/'));
    assert.deepEqual(duplicates, [], locale + ' 里有重复的 FTL 键：' + duplicates.join('; '));
  }
});

test('every data-l10n-id in graph.xhtml exists in both FTL bundles', () => {
  const xhtml = fs.readFileSync(XHTML, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const ids = [...xhtml.matchAll(/data-l10n-id="([^"]+)"/g)].map(m => m[1]);
  assert.ok(ids.length > 0, 'graph.xhtml 里至少应有一处 data-l10n-id');
  for (const [locale, parsed] of Object.entries(bundles)) {
    const set = new Set(parsed.keys);
    const missing = [...new Set(ids)].filter(id => !set.has(id));
    assert.deepEqual(missing, [], locale + ' FTL 缺少 graph.xhtml 引用的键：' + missing.join(', '));
  }
});
