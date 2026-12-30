/**
 * 条目面板样式（.zgp-* 规则）：从 modules/item-pane.js 抽出的独立样式模块。
 *
 * 只放 CSS 字符串与 style 元素 id；注入时机与幂等守卫由 ZoteroGraphItemPane.ensureStyle 负责。
 * 约定：只用 Zotero 10 真实存在的设计令牌（--fill-primary / --fill-secondary / --fill-quinary /
 * --material-border-quinary / --accent-blue / --tag-purple 等）。曾用 --material-foreground /
 * --muted-foreground / --accent-purple / --status-success，这些变量在 Zotero 里都不存在，
 * 暗色主题下 SVG 文字会落到回退的近黑色 #1a1a1a，几乎看不见。
 *
 * 两条不可回退的约束（空白面板事故的前提条件，tests/pane-style.test.mjs 与
 * tests/item-pane-graph.test.mjs 都有断言）：
 *   1) .zgp-root 必须 contain: inline-size + min-width: 0；
 *   2) .zgp-detail-meta 不能写 white-space:nowrap，单行省略用 -webkit-line-clamp。
 */
var ZoteroGraphPaneStyle = {
  CSS_ID: 'zotero-graph-pane-style',
  css: `/* 条目面板的设计语言与图谱窗口同源：6px/8px 两级圆角、药丸形徽章、
   次要色只给元信息、当前可点的元素才有 hover，焦点环只在键盘操作时出现 */
/* contain: inline-size 不是装饰：两栏挂在 Zotero 的 item-details 里，它是 grid/flex 的子项
   （min-width:auto）。任何一条不换行的长文本都会把它的 min-content 撑成整行宽度，于是整块
   item-details 从面板宽（≈360px）被撑到 1000px+：引用栏每行从两行变一行、高度塌几千像素，
   滚到顶的图谱栏被顶出视口，scrollTop 还停在旧值，整块面板看起来一片空白。
   把内联尺寸贡献归零后，栏内任何内容都不可能再改变面板宽度。 */
.zgp-root { font-size: 12px; line-height: 1.5; padding: 2px 2px 10px; color: var(--fill-primary, inherit);
  min-width: 0; contain: inline-size; }
.zgp-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
/* 刷新按钮推到排序条同一行的最右；没有记录、排序条隐藏时仍单独靠右 */
.zgp-toolbar .zgp-refresh { margin-left: auto; }
/* 排序切换：时间 / 关联度 / 被引数，单选药丸按钮，当前项高亮；与刷新按钮同行 */
.zgp-sortbar { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.zgp-sortbar[hidden] { display: none; }
.zgp-sort-label { color: var(--fill-secondary, #6f695d); font-size: 11px; margin-right: 2px; }
.zgp-sort-btn { padding: 1px 8px; border-radius: 999px; border: 1px solid var(--material-border-quinary, #8884);
  background: transparent; color: var(--fill-secondary, #6f695d); font: inherit; font-size: 11px;
  line-height: 1.6; cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }
.zgp-sort-btn:hover { background: var(--fill-quinary, #8881); color: var(--fill-primary, inherit); }
.zgp-sort-btn.is-active { color: var(--accent-blue, #4072e5); border-color: var(--accent-blue, #4072e5); }
.zgp-sort-btn:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 1px; }
/* 进度/失败提示行：只在有话说时显示（计数已由下方分组头展示，这里不再重复） */
.zgp-stat { display: block; color: var(--fill-secondary, #6f695d); font-size: 11px; margin: -4px 0 8px; }
.zgp-stat[hidden] { display: none; }
.zgp-btn { padding: 3px 10px; border-radius: 6px;
  border: 1px solid var(--material-border-quinary, #8884);
  background: transparent; color: inherit; font: inherit; font-size: 11px; cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease; }
.zgp-btn:hover { background: var(--fill-quinary, #8881); }
.zgp-btn:active { background: var(--fill-quinary, #8882); }
.zgp-btn:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 1px; }
.zgp-btn[disabled] { opacity: 0.5; cursor: default; }
/* 排障入口用文字链接样式，不占空态主按钮位 */
.zgp-linkbtn { padding: 0; border: 0; background: transparent; color: var(--fill-secondary, #6f695d);
  font: inherit; font-size: 11px; cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
  transition: color 120ms ease; }
.zgp-linkbtn:hover { color: var(--fill-primary, inherit); }
.zgp-linkbtn:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 2px; }
.zgp-linkbtn[disabled] { opacity: 0.5; cursor: default; }
.zgp-group { border: 1px solid var(--material-border-quinary, #8884); border-radius: 8px;
  margin-bottom: 10px; overflow: hidden; }
.zgp-group-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px;
  background: var(--fill-quinary, #8881); cursor: pointer; font-weight: 600; }
.zgp-group-head:hover { background: var(--fill-quinary, #8882); }
.zgp-group-head:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: -2px; }
.zgp-group-head .zgp-caret { font-size: 11px; opacity: 0.65; width: 11px; }
.zgp-group-head .zgp-count { font-weight: 400; color: var(--fill-secondary, #6f695d); font-variant-numeric: tabular-nums; }
.zgp-rows { display: block; }
.zgp-rows[hidden] { display: none; }
/* 可折叠列表项：折叠只露标题，展开后给出方向/作者/年份/期刊/被引、状态徽标与动作。
   整块面板同一时刻最多展开一项（toggleItem 统一处理），列表不会被同时撑长。
   项与项之间不加分割线，靠行高与展开区留白区分 */
.zgp-item-head { display: flex; align-items: flex-start; gap: 6px; padding: 6px 10px; cursor: pointer;
  line-height: 1.45; }
.zgp-item-head:hover { background: var(--fill-quinary, #8881); }
.zgp-item-head:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: -2px; }
.zgp-item.is-open > .zgp-item-head { background: var(--fill-quinary, #8881); font-weight: 600; }
.zgp-item-caret { flex: none; width: 11px; font-size: 11px; font-weight: 400; opacity: 0.65; }
.zgp-item-title { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.zgp-item-body { padding: 0 10px 8px 27px; }
.zgp-item-body[hidden] { display: none; }
/* 方向只在组头和展开项的元信息行出现一次 */
.zgp-dir { flex: none; font-size: 11px; line-height: 1.45; margin-right: 4px; }
.zgp-dir.out { color: var(--accent-blue, #4072e5); }
.zgp-dir.in { color: var(--tag-purple, #9a5fd0); }
.zgp-meta { display: block; color: var(--fill-secondary, #6f695d); font-size: 11px; line-height: 1.5;
  overflow-wrap: anywhere; }
.zgp-tags { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
.zgp-item-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.zgp-item-foot .zgp-tags { flex: 1; min-width: 0; }
.zgp-item-open { flex: none; margin-left: auto; padding: 1px 8px; border-radius: 999px;
  font-size: 11px; line-height: 1.5; }
.zgp-badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px; line-height: 1.5;
  border: 1px solid var(--material-border-quinary, #8886); white-space: nowrap; }
/* 行内「创建条目」：和徽标同高，避免把行撑高；失败/创建中复用同一位置 */
.zgp-btn.zgp-create { padding: 1px 8px; border-radius: 999px; font-size: 11px; line-height: 1.5; }
.zgp-badge-out { color: var(--accent-blue, #4072e5); border-color: var(--accent-blue, #4072e5); }
.zgp-badge-in { color: var(--tag-purple, #9a5fd0); border-color: var(--tag-purple, #9a5fd0); }
.zgp-badge-ok { color: var(--accent-green, #2a9a4b); border-color: var(--accent-green, #2a9a4b); }
.zgp-badge-warn { color: var(--accent-gold, #9a6b00); border-color: var(--accent-gold, #9a6b00); }
.zgp-badge-miss { color: var(--fill-secondary, #6f695d); }
.zgp-empty { padding: 10px 4px; color: var(--fill-secondary, #6f695d); line-height: 1.6; font-size: 11.5px; }
.zgp-error { padding: 8px 10px; border-radius: 6px; color: var(--accent-red, #c62828);
  border: 1px solid var(--accent-red, #c62828); font-size: 11.5px; }
.zgp-more { padding: 6px 10px; text-align: center; }
.zgp-foot { color: var(--fill-secondary, #6f695d); font-size: 11px; margin-top: 6px; line-height: 1.55; }
.zgp-foot-trunc { display: block; }
.zgp-foot-trunc .zgp-linkbtn { margin-left: 4px; }
.zgp-legend { display: flex; gap: 6px 12px; flex-wrap: wrap; margin-top: 8px; padding-top: 8px;
  border-top: 1px solid var(--fill-quinary, #8883);
  color: var(--fill-secondary, #6f695d); font-size: 11px; }
.zgp-svg { display: block; width: 100%; }
.zgp-svg text { fill: currentColor; }
.zgp-svg .zgp-link { stroke: var(--fill-secondary, #999); stroke-width: 1; opacity: 0.5; }
.zgp-svg .zgp-link.out { stroke: var(--accent-blue, #4072e5); }
.zgp-svg .zgp-link.in { stroke: var(--tag-purple, #9a5fd0); }
.zgp-svg .zgp-node { cursor: pointer; }
.zgp-svg .zgp-node circle { stroke-width: 1.5; }
.zgp-svg .zgp-node text { font-size: 10.5px; }
.zgp-svg .zgp-seed circle { fill: var(--accent-blue, #4072e5); stroke: var(--accent-blue, #4072e5); }
/* 种子标签会压在连线上，用背景色描边做一圈光晕保证可读 */
.zgp-svg .zgp-seed text { font-size: 11.5px; font-weight: 600;
  paint-order: stroke; stroke: var(--color-background, #fff); stroke-width: 3px;
  stroke-linejoin: round; }
.zgp-svg .zgp-ref circle { fill: var(--accent-blue, #4072e5); opacity: 0.75; }
.zgp-svg .zgp-cit circle { fill: var(--tag-purple, #9a5fd0); opacity: 0.75; }
.zgp-svg .zgp-miss circle { fill: var(--fill-tertiary, #9a9a9a); opacity: 0.9; }
/* 缩略图容器：角落按钮与缩放控件压在图上，所以要 position:relative */
.zgp-mini { position: relative; user-select: none; -webkit-user-select: none; }
.zgp-mini-btn { position: absolute; top: 0; right: 0; z-index: 2; padding: 1px 7px; font-size: 11px; border-radius: 4px; }
.zgp-mini-note { position: absolute; top: 0; left: 0; z-index: 2; height: 22px; line-height: 22px;
  font-size: 11px; color: var(--fill-secondary, #6f695d); pointer-events: none; white-space: nowrap; }
.zgp-mini-zoom { position: absolute; right: 0; bottom: 0; z-index: 2; display: flex; gap: 2px; }
.zgp-mini-zoom .zgp-btn { min-width: 22px; height: 22px; padding: 0 5px; line-height: 1;
  font-size: 12px; border-radius: 4px; }
/* 交互式缩略图：画布可平移/缩放，节点可拖拽，选中后下方展开详情 */
.zgp-svg { touch-action: none; }
.zgp-mini .zgp-svg { cursor: grab; }
.zgp-mini .zgp-svg.is-panning { cursor: grabbing; }
.zgp-svg .zgp-hit { fill: transparent; stroke: none; pointer-events: all; }
.zgp-svg .zgp-node.is-dragging { cursor: grabbing; }
.zgp-svg .zgp-node.is-dragging circle:not(.zgp-hit) { stroke: var(--accent-blue, #4072e5); stroke-width: 2.2; }
.zgp-svg .zgp-node.is-selected circle:not(.zgp-hit) { stroke: var(--accent-blue, #4072e5); stroke-width: 2.6; }
.zgp-svg .zgp-node.is-dimmed { opacity: 0.35; }
.zgp-svg .zgp-node { transition: opacity 120ms ease; }
.zgp-svg .zgp-edge { transition: stroke-opacity 120ms ease; }
.zgp-svg .zgp-edge.is-dim { stroke-opacity: 0.07; }
.zgp-svg .zgp-edge.is-focus { stroke-opacity: 0.95; }
.zgp-svg .zgp-node:focus { outline: none; }
.zgp-svg .zgp-node:focus-visible circle:not(.zgp-hit) { stroke: var(--accent-blue, #4072e5); stroke-width: 2.2; }
/* 详情卡片只留三行：徽标+动作 / 标题（最多两行）/ 作者·年份·期刊·被引（单行省略）。
   作者全名单、DOI、连接概况折叠进悬停提示，不占版面 */
.zgp-detail { margin-top: 4px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--material-border-quinary, #8884);
  background: var(--fill-quinary, #8881); }
.zgp-detail[hidden] { display: none; }
.zgp-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.zgp-detail-badges { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.zgp-badge-seed { color: var(--fill-primary, inherit); }
.zgp-detail-tools { flex: none; display: flex; align-items: center; gap: 4px; }
.zgp-detail-open { padding: 0; border: 0; background: transparent; color: var(--fill-secondary, #6f695d);
  font: inherit; font-size: 11px; white-space: nowrap; cursor: pointer; transition: color 120ms ease; }
.zgp-detail-open:hover { color: var(--fill-primary, inherit); text-decoration: underline; text-underline-offset: 2px; }
.zgp-detail-open:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 2px; }
.zgp-detail-close { flex: none; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 4px;
  background: transparent; color: var(--fill-secondary, #6f695d); font: inherit; font-size: 14px;
  line-height: 1; cursor: pointer; }
.zgp-detail-close:hover { background: var(--fill-quinary, #8882); color: var(--fill-primary, inherit); }
.zgp-detail-close:focus-visible { outline: 2px solid var(--accent-blue, #4072e5); outline-offset: 1px; }
.zgp-detail-title { margin-top: 5px; font-size: 12px; font-weight: 600; line-height: 1.4;
  overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  overflow: hidden; }
/* 单行溢出省略不能写 white-space:nowrap：nowrap 让整行元信息的最小内容宽度 = 整行文字宽度，
   会把 item-details（min-width:auto 的网格子项）撑到 1000px+，把整块面板挤爆。改用
   单行 line-clamp——文字照常折行（最小宽度只剩最长单词），显示仍是一行加省略号。 */
.zgp-detail-meta { margin-top: 3px; color: var(--fill-secondary, #6f695d); font-size: 11px;
  line-height: 1.45; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical;
  -webkit-line-clamp: 1; overflow: hidden; }
`
};
