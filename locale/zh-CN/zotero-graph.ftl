zotero-graph-menu =
    .label = 生成文献关联图谱…
    .accesskey = G

zotero-graph-itemmenu =
    .label = 生成文献关联图谱…

# 条目窗口栏目：这些消息只能包含属性，不能包含「值」。
# 若写成 `xxx = 引用与施引`，l10n 引擎会在翻译带 data-l10n-id 的
# collapsible-section 时把它的 textContent 设为该值，直接清空 header 与 body。
zotero-graph-refs-header =
    .label = 引用与施引

zotero-graph-refs-header-sidenav =
    .tooltiptext = 引用与施引

zotero-graph-net-header =
    .label = 关系图谱

zotero-graph-net-header-sidenav =
    .tooltiptext = 关系图谱

# 图谱窗口的布局模式控件。这些是「值」形式消息，由 content/graph.js 用 Localization API
# 取出来写进 textContent —— 不是靠 data-l10n-id 自动填充，所以这里写值形式是对的。
# 上面那些栏目消息必须保持属性形式，两者不要混。
zg-layout-label = 布局
zg-layout-force = 力导向
zg-layout-radial = 放射状
zg-layout-timeline = 时间轴
zg-force-hint = 拖动滑块即时重算并解除已固定节点；调整力参数后该节点重新参与布局
zg-force-disabled-hint = 放射状与时间轴是确定性排法，没有物理过程，力参数在这两种模式下不生效
zg-timeline-unknown = 年份未知
zg-legend-isolated = 孤立（与图中其他文献无连线）
zg-layout-status-force = 力导向布局（从当前坐标续算）
zg-layout-status-radial = 放射状布局（种子居中，按跳数与关联度分环）
zg-layout-status-timeline = 时间轴布局（按年份成列，未知年份在最左）
