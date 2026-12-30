/**
 * 条目面板样式模块（modules/pane-style.js）：从 item-pane.js 抽出的整段 .zgp-* CSS。
 *
 * 契约：
 *   - ZoteroGraphPaneStyle 暴露 css 字符串与 style 元素 id，可独立加载（零 Zotero 依赖）；
 *   - item-pane.ensureStyle 只负责注入：从模块取 CSS、保留「已有同 id 的 style 就不重复注」的守卫；
 *   - 样式模块缺失时不注入空 style（避免先占住 id 让后续修复永远补不上样式）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const STYLE_FILE = fileURLToPath(new URL('../modules/pane-style.js', import.meta.url));
const PANE_FILE = fileURLToPath(new URL('../modules/item-pane.js', import.meta.url));
const LAYOUT_FILE = fileURLToPath(new URL('../modules/graph-layout.js', import.meta.url));

function loadStyle() {
  const context = { console, Zotero: { debug() {} } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(STYLE_FILE, 'utf8'), context, { filename: STYLE_FILE });
  return context.ZoteroGraphPaneStyle;
}

function loadPane(withStyle = true) {
  const context = { console, Zotero: { debug() {} } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(LAYOUT_FILE, 'utf8'), context, { filename: LAYOUT_FILE });
  if (withStyle) {
    vm.runInContext(fs.readFileSync(STYLE_FILE, 'utf8'), context, { filename: STYLE_FILE });
  }
  vm.runInContext(fs.readFileSync(PANE_FILE, 'utf8'), context, { filename: PANE_FILE });
  return context.ZoteroGraphItemPane;
}

function makeStyleDoc(existingId) {
  const appended = [];
  const doc = {
    getElementById(id) { return id === existingId ? { id } : null; },
    createElementNS(ns, tag) {
      return { tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } };
    },
    head: { appendChild(el) { appended.push(el); } }
  };
  return { doc, appended };
}

test('pane-style 独立模块：暴露 CSS_ID 与整段规则，空白回归的两条硬约束都在其中', () => {
  const Style = loadStyle();
  assert.equal(typeof Style.css, 'string');
  assert.ok(Style.CSS_ID, '必须有 style 元素 id');
  const css = Style.css;
  const rule = sel => {
    const i = css.indexOf(sel + ' {');
    assert.ok(i >= 0, 'missing rule ' + sel);
    return css.slice(i, css.indexOf('}', i));
  };
  assert.match(rule('.zgp-root'), /contain:\s*inline-size/);
  assert.match(rule('.zgp-root'), /min-width:\s*0/);
  const meta = rule('.zgp-detail-meta');
  assert.ok(!/white-space:\s*nowrap/.test(meta));
  assert.match(meta, /-webkit-line-clamp:\s*1/);
  assert.ok(!/\.zgp-item\s*\{[^}]*border-top/.test(css), '列表项之间不能有分割线');
  assert.ok(css.includes('.zgp-sort-btn.is-active'));
  assert.ok(css.includes('.zgp-stat[hidden]'));
});

test('ensureStyle 从样式模块注入、与模块共用同一个 id，已有同 id 时不重复注入', () => {
  const Style = loadStyle();
  const Pane = loadPane();
  assert.equal(Pane.CSS_ID, Style.CSS_ID);

  const first = makeStyleDoc(null);
  Pane.ensureStyle(first.doc);
  assert.equal(first.appended.length, 1);
  assert.equal(first.appended[0].tag, 'style');
  assert.equal(first.appended[0].id, Pane.CSS_ID);
  assert.equal(first.appended[0].attrs.type, 'text/css');
  assert.equal(first.appended[0].textContent, Style.css);

  const second = makeStyleDoc(Pane.CSS_ID);
  Pane.ensureStyle(second.doc);
  assert.equal(second.appended.length, 0, '已注入过就不能再追加');
});

test('item-pane.js 不再内嵌样式字符串；样式模块缺失时不注入空 style 也不抛', () => {
  const src = fs.readFileSync(PANE_FILE, 'utf8');
  assert.ok(!/\.zgp-root\s*\{/.test(src), 'CSS 规则应整体归 pane-style 模块');

  const Pane = loadPane(false);
  const { doc, appended } = makeStyleDoc(null);
  assert.doesNotThrow(() => Pane.ensureStyle(doc));
  assert.equal(appended.length, 0, '拿不到 CSS 时不能先占住 style id');
});
