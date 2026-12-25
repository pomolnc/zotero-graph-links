/**
 * XHTML 窗口文档的良构检查。
 *
 * 为什么要有这一条：这两个文件是 **严格 XML**，不是 HTML。裸写布尔属性
 * （`<span hidden>`）或漏掉自闭合（`<input>`）会让整个窗口打不开——真机上只看到
 * 一张 "XML Parsing Error: not well-formed" 的错误页，插件日志里什么都没有。
 * 0.3.0 加图例时就是这么踩的：`hidden` 没写值，图谱窗口直接白屏报错。
 *
 * Node 没有内置 XML 解析器，所以这里只查最容易犯、后果最重的那几类写法。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILES = ['content/graph.xhtml', 'content/preferences.xhtml']
  .map(rel => ({ rel, abs: fileURLToPath(new URL('../' + rel, import.meta.url)) }));

// XML 里布尔属性必须带值（hidden="hidden"），否则解析器直接拒绝整个文档
const BARE_BOOLEAN = /(?:^|\s)(hidden|disabled|checked|selected|required|readonly|autofocus|multiple)(?=[\s/>])/g;
// 空元素必须自闭合
const VOID_ELEMENT = /<(input|br|img|hr|link|meta|col|area|base|source|track|wbr)\b[^>]*?(?<!\/)>/g;

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** 去掉 XML 注释，避免注释里的示例文字被当成真代码 */
function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, ' '));
}

/**
 * 只在「标签内部、引号之外」找裸布尔属性。
 * 全文档扫会被正文里的英文单词命中（`from the selected Zotero item`），
 * 扫整个标签也会被属性值命中（`label="Current library / selected libraries"`）。
 */
function findBareBoolean(text) {
  const hits = [];
  const tagRe = /<[a-zA-Z][^>]*>/g;
  let tag;
  while ((tag = tagRe.exec(text))) {
    const masked = tag[0].replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
    BARE_BOOLEAN.lastIndex = 0;
    let hit;
    while ((hit = BARE_BOOLEAN.exec(masked))) {
      hits.push({ index: tag.index + hit.index, name: hit[1] });
    }
  }
  return hits;
}

for (const file of FILES) {
  test(`${file.rel} 没有裸布尔属性（XML 会整窗解析失败）`, () => {
    const text = stripComments(fs.readFileSync(file.abs, 'utf8'));
    const hits = findBareBoolean(text);
    assert.equal(hits.length, 0, '裸布尔属性会让窗口打不开：'
      + hits.map(h => '第 ' + lineOf(text, h.index) + ' 行 ' + h.name).join('、'));
  });

  test(`${file.rel} 的空元素都自闭合（XML 不接受 <input>）`, () => {
    const text = stripComments(fs.readFileSync(file.abs, 'utf8'));
    const hits = [];
    let match;
    VOID_ELEMENT.lastIndex = 0;
    while ((match = VOID_ELEMENT.exec(text))) {
      hits.push('第 ' + lineOf(text, match.index) + ' 行 <' + match[1] + '>');
    }
    assert.equal(hits.length, 0, '空元素必须写成 <x .../>：' + hits.join('、'));
  });

  test(`${file.rel} 的标签基本配平（成对标签数量一致）`, () => {
    const text = stripComments(fs.readFileSync(file.abs, 'utf8'));
    for (const tag of ['div', 'span', 'label', 'select', 'option', 'button', 'svg', 'g', 'text', 'input']) {
      const open = (text.match(new RegExp('<' + tag + '(?=[\\s/>])', 'g')) || []).length;
      const selfClosed = (text.match(new RegExp('<' + tag + '\\b[^>]*?/>', 'g')) || []).length;
      const close = (text.match(new RegExp('</' + tag + '>', 'g')) || []).length;
      assert.equal(open - selfClosed, close,
        '<' + tag + '> 开合不一致：开 ' + (open - selfClosed) + ' 个，闭 ' + close + ' 个');
    }
  });
}

// ---------------------------------------------------------------------------
// 首选项面板（content/preferences.xhtml）额外守护
//
// 为什么单独查：Zotero 的 PreferencePanes.register() 固定用 defaultXUL=true 加载插件面板，
// 内部走 MozXULElement.parseXULToFragment()——它把整段文本塞进 <box>…</box> 里按 XML 解析。
// 文件开头若带 `<?xml version="1.0"?>`，解析器会报 "XML declaration allowed only at the
// start of the document"（parsererror），_loadPane() 直接抛错，面板内容一个节点都插不进去，
// 设置页只剩左侧目录项、右侧全空。0.6.0 真机就是这么白屏的。
// ---------------------------------------------------------------------------
const PREF_PANE = fileURLToPath(new URL('../content/preferences.xhtml', import.meta.url));
const PREFS_DEFAULTS = fileURLToPath(new URL('../prefs.js', import.meta.url));

test('preferences.xhtml 不带 XML 声明/处理指令（会被 Zotero 包进 <box> 导致整页解析失败）', () => {
  const text = stripComments(fs.readFileSync(PREF_PANE, 'utf8'));
  const hits = text.match(/<\?[\s\S]*?\?>/g) || [];
  assert.deepEqual(hits, [], '片段里出现处理指令会让面板加载抛 parsererror：' + hits.join(' '));
});

test('preferences.xhtml 的 preference 属性都能在 prefs.js 里找到默认值', () => {
  const pane = stripComments(fs.readFileSync(PREF_PANE, 'utf8'));
  const defaults = fs.readFileSync(PREFS_DEFAULTS, 'utf8');
  const keys = new Set();
  for (const m of defaults.matchAll(/pref\("([^"]+)"/g)) {
    keys.add(m[1]);
  }
  const used = [...pane.matchAll(/preference="([^"]+)"/g)].map(m => m[1]);
  assert.ok(used.length > 0, '设置页至少应绑定一个 preference');
  const missing = used.filter(k => !keys.has(k));
  assert.deepEqual(missing, [], '这些 preference 键在 prefs.js 里没有默认值：' + missing.join('、'));
});

test('preferences.xhtml 的标签 for/control 都指向存在的控件，id 不重复', () => {
  const pane = stripComments(fs.readFileSync(PREF_PANE, 'utf8'));
  const ids = [...pane.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(dup, [], '重复 id：' + dup.join('、'));
  const idSet = new Set(ids);
  const refs = [
    ...[...pane.matchAll(/<html:label\b[^>]*\bfor="([^"]+)"/g)].map(m => m[1]),
    ...[...pane.matchAll(/<label\b[^>]*\bcontrol="([^"]+)"/g)].map(m => m[1]),
  ];
  const dangling = refs.filter(r => !idSet.has(r));
  assert.deepEqual(dangling, [], '标签指向了不存在的控件：' + dangling.join('、'));
});
