# `modules/pane-style.js` — `ZoteroGraphPaneStyle`

条目面板两个栏目的全部 `.zgp-*` CSS 规则。2026-12-29 从 `modules/item-pane.js` 的 `ensureStyle` 字符串字面量原样抽出（约 170 行），模块本身**只放常量**，不碰 DOM、不读 Zotero。

## 接口

| 字段 | 说明 |
|---|---|
| `CSS_ID` | `'zotero-graph-pane-style'`，注入的 `<style>` 元素 id；与 `ZoteroGraphItemPane.CSS_ID` 相同，`ensureStyle` 用它做「已注入」幂等守卫 |
| `css` | 整段样式字符串。由 `item-pane.ensureStyle(doc)` 写入 `<style type="text/css">` 的 `textContent` |

## 注入

```js
// modules/item-pane.js
ensureStyle(doc) {
  if (!doc || doc.getElementById(this.CSS_ID)) return;
  if (typeof ZoteroGraphPaneStyle === 'undefined' || !ZoteroGraphPaneStyle /* ... */) {
    Zotero.debug('Zotero Graph ItemPane: modules/pane-style.js not loaded');
    return; // 不注入空 style，避免先占住 id 让后续修复永远补不上样式
  }
  const style = doc.createElementNS(this.XHTML, 'style');
  style.id = this.CSS_ID;
  style.setAttribute('type', 'text/css');
  style.textContent = ZoteroGraphPaneStyle.css;
  (doc.head || doc.documentElement).appendChild(style);
}
```

调用点：`main.js` 注册栏目时对 `body.ownerDocument` 调一次；`mountReferences` / `mountNetwork` 也会各调一次（幂等）。

## 两条不可回退的约束

空白面板事故（选中图谱节点后详情卡把 `item-details` 撑到 1000px+，整块面板看起来空白）的前提条件，注释与测试都钉死：

1. `.zgp-root` 必须 `contain: inline-size; min-width: 0`——两栏是 `item-details`（grid，子项 `min-width:auto`）的孩子，任何不换行的长文本都会把 `min-content` 撑满整行。
2. `.zgp-detail-meta` 不能写 `white-space: nowrap`——单行省略用 `-webkit-box + -webkit-line-clamp: 1 + overflow: hidden`，文字照常折行，最小内容宽度只剩最长单词。

## 其它约定

- 只用 Zotero 10 真实存在的设计令牌：`--fill-primary / --fill-secondary / --fill-quinary / --fill-tertiary / --material-border-quinary / --accent-blue / --accent-green / --accent-gold / --accent-red / --tag-purple / --color-background`。`--material-foreground / --muted-foreground / --accent-purple / --status-success` 在 Zotero 里不存在，用它们会让暗色主题下 SVG 文字落到近黑色。
- 列表项之间不加分割线（`.zgp-item` 无 `border-top`）；字号：根 12px，次级 11px，空态/错误 11.5px，详情标题 12px，SVG 内标签 10.5px/11.5px。
- 排序条 `.zgp-sortbar[hidden]`、提示行 `.zgp-stat[hidden]`、展开区 `.zgp-item-body[hidden]` 都显式 `display: none`（XHTML 里 `hidden` 属性不总是生效）。

## 测试

`tests/pane-style.test.mjs`：独立模块含 CSS_ID 与整段规则、两条硬约束在位、`ensureStyle` 与模块共用 id 且幂等、`item-pane.js` 不再内嵌 `.zgp-root {` 字面量、模块缺失时不注入空 style 也不抛。空白回归的原始断言仍在 `tests/item-pane-graph.test.mjs`（`pane stylesheet cannot inflate the item pane width`）与 `tests/pane-sort.test.mjs`（字号/去分割线）。
