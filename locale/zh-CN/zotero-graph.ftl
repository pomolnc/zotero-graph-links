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
zg-show-edges = 显示连线
zg-show-edges-title = 当前 { $edges } 条连线 · 边数阈值 { $threshold }（超过阈值默认隐藏全部连线，勾选可强制显示全部）
zg-show-edges-timeline = 时间轴不画连线
zg-force-hint = 拖动滑块即时重算并解除已固定节点；调整力参数后该节点重新参与布局
zg-force-disabled-hint = 放射状与时间轴是确定性排法，没有物理过程，力参数在这两种模式下不生效
zg-timeline-unknown = 年份未知
zg-timeline-unknown-count = 年份未知（{ $count } 篇）
zg-legend-toggle = 图例
zg-legend-timeline = 点 = 1 篇文献；关键文献在图上方标注（种子/强关联或高连线），未知年份在下方单独列出
zg-legend-toggle-collapse = 收起图例
zg-help-toggle = 操作说明
zg-help-toggle-collapse = 收起说明
zg-legend-isolated = 孤立（与图中其他文献无连线）
zg-layout-status-force = 力导向布局（从当前坐标续算）
zg-layout-status-radial = 放射状布局（种子居中，按跳数与关联度分环）
zg-layout-status-radial-overview = 放射状布局（中心取连线数最多的条目，其余按跳数分环）
zg-layout-status-timeline = 时间轴图（横向年份轴，关键文献有标注，未知年份单独列出）

# ---- 全库 / 全分类总览 ----
# 这一组是「值」形式，由 content/graph.js 用 Localization API 取出来写进 DOM。
zg-overview-title = 全库总览
zg-overview-scope-label = 范围
zg-overview-scope-library = 整个库
zg-overview-scope-collection = 当前分类
zg-overview-reload = 重新统计
zg-overview-show-unfetched = 显示无记录
zg-overview-coverage = 显示 { $kept } / { $total } 篇 · 有记录 { $fetched } · 无记录 { $unfetched } · 孤立 { $isolated }
zg-overview-coverage-hidden = 显示 { $kept } / { $total } 篇 · 库里有记录 { $fetched } · 孤立 { $isolated } · 已隐藏无记录 { $hidden }
zg-overview-empty-unfetched = 当前范围 { $total } 篇都没有引用记录，无记录节点已隐藏 { $hidden } 个
zg-overview-empty-unfetched-hint = 先在条目上生成一次文献图谱抓取引用/施引记录，或勾选「显示无记录」；也可以把范围切到「整个库」
zg-overview-empty-filtered = 当前筛选条件下没有可显示的节点
zg-overview-details = 统计详情
zg-overview-details-collapse = 收起详情
zg-overview-edges = 边的证据：库内引用 { $cite }（双向互引 { $mutual } · 单向 { $oneSided }）· 文献耦合 { $coupling } · 共被引 { $cocitation }
zg-overview-truncated = 已截断：另有 { $dropped } 篇未显示（有记录 { $droppedFetched } · 无记录 { $droppedUnfetched }）
zg-overview-truncated-rule = 截断规则：保留 { $kept } 篇，有连线的按连线数从多到少取，孤立条目另有配额
zg-overview-conflicts = 身份冲突：{ $count } 条记录命中重复的本地条目（同一 DOI 或外部 ID 对应多个条目），已按同库优先、itemID 最小者取主选
zg-overview-records = 记录侧：指向库外 { $outside } 条 · 只匹配到疑似库内 { $ambiguous } 条 · 快照指向已删条目 { $broken } 条 · 未能识别 { $unresolved } 条
zg-overview-revalidated = 身份重算：本次认出 { $recovered } 条当年未收录的记录、{ $revalidated } 条重新确认，{ $snapshot } 条沿用快照（条目仍在库）
zg-overview-readonly = 总览不联网：只画已保存的引用记录，无线条不等于没有关系
zg-overview-force-budget = 力导向跑了 { $ms }ms（{ $iterations } 轮）还没收敛，画面停在这里；可点「重新布局」或调整力参数继续，放射状和时间轴是毫秒级
zg-toast-close = 关闭通知
zg-overview-no-center = 图里没有任何连线，以下中心只是排版用的基准点，不代表骨架
zg-overview-status = 总览：{ $kept } / { $total } 篇 · 有记录 { $fetched } · 孤立 { $isolated } · { $ms }ms
zg-overview-loading = 读取本地已保存的引用记录…
zg-overview-indexing = 建立本地库索引…
zg-overview-no-items = 当前范围里没有可用的文献条目
zg-overview-empty-collection = 分类「{ $name }」里没有文献条目，已回退到整库
zg-overview-no-collection = 打开窗口时没有选中任何分类
zg-overview-filter-label = 覆盖状态
zg-overview-filter-all = 全部
zg-overview-filter-fetched = 有记录
zg-overview-filter-isolated = 孤立

zg-legend-cite = 库内引用（有方向）
zg-legend-coupling = 文献耦合（共享参考文献）
zg-legend-cocitation = 共被引（共享施引文献）
zg-legend-seed-style = 节点大小统一 · 透明度表示与种子关联度（越不透明越相关）

zg-detail-degree = 连线构成
zg-detail-degree-value = 被引 { $inCount } · 引用 { $outCount }
zg-detail-fetched = 记录状态
zg-detail-never-fetched = 无记录（没有保存过它的引用记录）
zg-detail-records = 有记录：本文引用 { $references } 条 · 引用本文 { $citations } 条
zg-detail-island = 孤立原因
zg-detail-island-why = 与图中其他条目没有任何已保存的引用关系，也没有与它们共享参考文献
zg-detail-observed = 记录保存于

# ---- 侧栏操作按钮的状态文案 ----
zg-action-open = 打开
zg-action-open-zotero = 在 Zotero 中打开
zg-action-open-zotero-tip = 在 Zotero 主窗口选中该条目
zg-action-open-web = 打开网页
zg-action-open-web-tip = 在浏览器打开这篇文献的页面
zg-action-open-unavailable = 没有可打开的内容
zg-action-import = 导入 Zotero
zg-action-import-unavailable = 没有可导入的来源
zg-action-need-graph = 先生成图谱
zg-action-need-selection = 请先选择一个节点

zotero-graph-overview-menu =
    .label = 全库总览图谱…
    .accesskey = O
