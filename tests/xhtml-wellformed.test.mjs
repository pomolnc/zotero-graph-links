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
