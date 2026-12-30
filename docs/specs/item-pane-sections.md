# 规格：条目窗口两个栏目

注册：`main.js#registerItemPanes()` → `Zotero.ItemPaneManager.registerSection`。
渲染：`modules/item-pane.js`（接口见 [`../api/item-pane.md`](../api/item-pane.md)）。

| `paneID` | 标题 | 内容 |
|---|---|---|
| `zotero-graph-references` | 引用与被引 | 分类列表（可浏览、可点开、可重新抓取） |
| `zotero-graph-network` | 关系图谱 | 同一份本地数据的 SVG 关系图 |

Zotero 会把 `paneID` 拼成 `<pluginID>-<paneID>`，实际 key 形如 `zotero-graph@example.com-zotero-graph-references`。

## 1. "引用与被引"栏目

- 顶部工具条只有一行：「排序：时间 | 关联度 | 被引数」+ 靠右的「获取引用数据 / 重新获取」按钮；默认按时间，当前项高亮（`aria-pressed`），切换只重画列表不重建排序条；无记录时排序控件隐藏，刷新按钮仍靠右显示。工具栏不再重复「引用 N 条 · 被引 M 条」计数（已由下方两个分组头显示）；进度/失败提示单独一行 `.zgp-stat`，默认 `hidden`，只在获取过程或写盘失败时出现。
- 排序口径：时间 = 发表年份从新到旧（缺年份排最后，同年按被引数）；关联度 = 与种子文献的关联度从高到低（与图谱种子边同口径，取本地邻域缓存 `oa:raw:v2:<seedId>`，不联网；缓存缺失时退回方向基线 引用 0.45 / 被引 0.35，再接被引数）；被引数 = 被引次数从多到少（同数按年份）；同分统一按原顺序稳定排列。
- 两个可折叠分组：
  - "本文引用的文献 → 引用（N 条）"
  - "被引文献 ← 被引（M 条）"
- 列表项之间**没有分割线**（`.zgp-item` 不再有 `border-top`），靠行高与展开区留白区分，仅保留分组外框；
- 每个分组是**可折叠列表**：每一项是一个独立可折叠 item（`.zgp-item`），折叠态只显示文献名（`title`，前带 `▸/▾` 折叠指示），点击标题或 Enter/空格展开/收起（`aria-expanded`）；
- 展开区（`.zgp-item-body`）显示该条完整信息：方向 `→`（引用）/ `←`（被引）+ 作者/年份/期刊/被引数元信息、徽标、动作按钮；
- **同一面板任一时刻最多展开一项**：展开新项会自动折叠此前已展开的项（跨「引用」「被引」两个分组全局互斥，分页追加的新项同样遵守）；折叠/收起后允许 0 项展开，列表始终紧凑一致；
- 徽标只留真正起区分作用的：`互引`、`库内` / `疑似库内` / `未收录`、`重复候选 ×N`（`localConflicts > 1`，悬停用大白话说明「库里可能有 N 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇」；不再逐行重复「本文引用它 / 它引用本文」，也不再把 `DOI` 当徽标贴）；
- **未收录项可一键创建条目**：`未收录` 徽标旁显示「创建条目」按钮；点击后按该记录的标题/作者/年份/期刊/DOI/URL 在当前条目所在库静默新建 Zotero 条目（复用 `Identity.importPaper` 的查重：库内精确命中则复用已有条目，不新建重复条目），成功后该项与同 `paperId` 的另一侧项原地改为绿色 `库内` 徽标、按钮隐藏、「打开」文案改为「打开条目 ↗」，记录同步落盘（`Relations.markMatched`）并通知关系图谱栏刷新；失败时按钮变为「创建失败，重试」并保留未收录状态。`库内` / `疑似库内` 项不显示创建按钮（已有对应条目）；
- 展开区内的「打开条目 / 打开网页 ↗」按钮执行原有打开动作：优先跳库内条目（`localItemID`，创建成功后即新条目），否则打开 DOI/URL；组头也可用键盘折叠/展开（`aria-expanded`）；「创建条目」与「打开」按钮上的回车/空格不会冒泡成标题切换；
- 每个分组首屏只渲染 `PAGE_SIZE=10` 项，底部「加载更多（剩余 N 条）」每点一次再追加 10 项，按钮始终在列表末尾，全部加载完后自动移除（避免大列表卡住面板）。
- 页脚只在截断时出现（`.zgp-foot-trunc`）：写清截断条数、数据源返回数与上限，行尾带「调大「每侧保存记录上限」 ↗」按钮，点击经 `Zotero.Utilities.Internal.openPreferences('zotero-graph-prefs')` 直达设置页对应项。数据源/更新时间/已保存到本地与云端同步状态不再显示；写盘失败（`entry.persisted === false`）改在工具条下方 `.zgp-stat` 提示行报「写入本地存储失败，重启后会丢失」。
- 面板整体字号较上一版缩小一号：根 13→12px，徽标/元信息/按钮/页脚/排序条/详情卡动作等次级文字 12→11px，空态/错误提示 12.5→11.5px，详情标题 13→12px；缩略图 SVG 内节点标签仍按 1:1 几何的 10.5/11.5px（字号参与几何定位，不随界面缩放）。

**零联网**：数据来自 `zotero-graph-relations.json`，切换条目不发请求。只有点"获取引用数据"才联网（`fetchRelations`：DOI → 标题回退 → OpenAlex → 本地匹配 → 落盘 → 重绘）。

记录字段与方向口径见 [`../api/relations.md`](../api/relations.md)。

## 2. "关系图谱"栏目

画的是**可交互的缩略图谱**，不是静态清单，也没有底部说明文字：

- 种子居中偏大（带底色描边），邻居由力导向布局铺开，**邻居之间的共引/耦合边也画出来**（灰线，越粗越像）；
- 蓝线 = 引用，紫线 = 被引，灰线 = 邻居互引；绿点 库内 / 金点 疑似 / 灰点 未收录；
- 底部**不放**节点/边统计、图例、更新时间、云端同步提示（这些只留在「引用与被引」栏页脚）；整块区域在选中节点前保持净空；
- 最多 `MINI_NODES=16` 个节点，完整图谱（300 节点、可筛选、可切布局）由右上角「全图 ↗」按钮在独立窗口打开；右下角另有 `+` / `−` / `⟲` 缩放与重置视图按钮；
- 交互：滚轮以指针为中心缩放（0.5–4×）；空白处按住拖动平移；节点可拖拽（有引擎时邻居实时受力，松手后节点回弹并回温 alpha=0.2）；单击节点**只选中**并在下方展开详情，双击（或详情里的打开按钮）才打开条目/网页；点空白或详情右上角 `×` 取消选中；节点可 Tab 聚焦、Enter/空格选中；
- 选中态：选中节点加蓝色描边、其他节点变淡、与选中节点相连的边 `is-focus` 其余 `is-dim`；
- 下方详情区 `.zgp-detail`（未选中时 `hidden`）只占三行、不堆信息：① 关系徽标（种子文献/本文引用/被引文献）+ 库内徽标（库内/疑似库内/未收录），同行右侧是行内文字动作「打开条目/打开网页 ↗」与 `×`；② 标题（最多两行截断，`title` 悬停看全）；③ 单行元信息「第一作者 等 N 人 · 年份 · 被引数 · 期刊」（单行省略，`title` 悬停看全；书目顺序先作者年份、被引数，期刊居末位以便被截断）。作者全名单、DOI、连接概况（与种子直连/未与种子直连 + 邻居关联条数；种子按引用/被引拆分）折叠进元信息行的悬停提示，不再各占一行；
- 空态里的「重新读取本地数据」是排障入口，用文字链接样式而非主按钮（不联网，只重读磁盘）。

### 数据来源必须与独立窗口一致

面板**不要**用 `ZoteroGraphRelations.get()` 的落盘记录构图：`relations.toRecord` 只保留标题/年份/库内状态，把每个候选的 `_refs`（参考文献集合）丢掉了，没有它就算不出邻居之间的共引与文献耦合——这正是"面板只有星形、窗口才有边"的根因。

正确路径（与 `content/graph.js` 完全同一套）：

```
ZoteroGraphCache.init()
  → ZoteroGraphOpenAlex.loadNeighborhood(seedId)      // 缓存键 oa:raw:v2:<seedId>，两入口共用
  → ZoteroGraphSimilarity.buildGraph(raw, [seedId], { maxNodes: MINI_NODES, minShared: 2, maxEdgesPerNode: 3 })
```

差异只允许出现在显式参数上：节点预算（面板 16 / 窗口 300）与布局（面板力导向同步预收敛 / 窗口力导向 + 入场动画）。节点集合、边的定义、种子与库内匹配口径必须相同。

### 窄面板的四个硬约束

1. **`viewBox` 必须按容器实测宽度 1:1 铺**：`W = body.getBoundingClientRect().width`，`viewBox="0 0 W H"`，且**不写 `height` 属性**。曾把宽度钳到 320（面板 300）会整图缩 6.25%，10.5px 字渲染成 9.8px；量不到宽度按 300 兜底，不要跳 460。
2. **入场不跑 rAF 动画，只在交互时跑**：面板每次切条目都重建，入场循环既费电又会露出没收敛的半成品；先用 `layoutMiniGraph` 确定性初值，再由 `ZoteroGraphForce` 同步预收敛到 `alphaMin`（最多 320 轮），只在拖拽节点期间/松手回弹期间用 `requestAnimationFrame` 推进。无引擎（测试桩 / 引擎缺失）时退化为纯确定性坐标，拖拽仍可用。
3. **视图区必须给覆盖控件留位**：顶部 22px 给「全图」按钮（左上角兜底说明条同高度）、底部 22px 给缩放按钮；`ZoteroGraphForce` 配置用 `marginX=14, marginY=22, labelOffset=0, labelDescender=0`（缩略图不画节点标签，不按标签半宽留位，否则 300px 宽的画布会被长标题挤成一团）。
4. **栏内内容不能撑宽面板**：两栏挂在 `item-details`（网格子项，`min-width:auto`）里，`white-space: nowrap` 的长文本会把它的 min-content 撑成整行宽（实测 372px → 1086px）。面板一变宽，引用栏按新宽度重排、行高缩短几千像素，上方内容整体上移；被滚到顶部的图谱栏随上移，而 `scrollTop` 因底部 `--min-scroll-height` 占位让 `scrollHeight` 不变、不会被浏览器夹回，视口落进空白占位区——表现为「选中节点后整块条目面板变空白」。约束：`.zgp-root` 固定 `min-width: 0; contain: inline-size`；单行省略一律用单行 `-webkit-line-clamp`（`.zgp-detail-meta`），禁 `nowrap`；回归用例见 `tests/item-pane-graph.test.mjs` 的 blank-pane regression。

### 退化路径

`loadNeighborhood` 失败（离线 / 缓存过期 / 数据源缺 `referenced_works`）时不再退回静态单列清单：用 `buildFallbackGraph` 拼一张以种子为中心的星形图（种子 + 最多 15 条落盘记录），交互完全一致，左上角显示小字条「按引用清单显示」并在悬停说明原因——不要静默画成星形让人误以为邻居之间真的没有关联。只有连可用记录都凑不出两个节点时，才退回 `buildNetworkSvg` 的单列清单。

自检目标（布局由力导向同步预收敛时）：`overflow=0`（节点在画布内）、`nodeOverlap=0`（节点最小间距 ≥ 半径和 + 6px 碰撞间隙）；力导向不可用走确定性布局时另加 `labelClash=0`（清单布局标签互不重叠）。

## 3. 视觉规则

| 规则 | 说明 |
|---|---|
| 库内状态只由颜色表达 | 节点填充色 + 图例色块（`.zg-swatch.ok/.amb/.miss`）；标签**不再拼** `[库内]/[疑似]/[未]` |
| 标签只保留 `[种子]` | 种子是结构角色，不是库内状态 |
| 主题跟随主窗 | 用 Zotero 真实令牌 + `fill: currentColor`；**不要**用 Zotero 7 令牌（见 [`../troubleshooting.md#g`](../troubleshooting.md#g)） |
| 表单控件显式配色 | input/select/button 在 XUL chrome 文档里不会自动变深 |

标签去掉 `[库内]/[疑似]/[未]` 的原因：与颜色重复表达同一件事，还让 20 字截断后的标题更挤。

## 4. 状态与切换

- 切换条目**不得残留**上一个条目的内容：`mount*` 时清空容器，异步回调用 token 守卫。
- 守卫只判 token，不判 `body.isConnected`——面板折叠/重挂时 `isConnected` 会短暂为 `false`，用它做守卫会把正常渲染丢掉。（`isConnected` 只用于判断 section 实例是否已销毁，见 §5.2。）
- 两个栏目各自持有 token（`_tokenRefs` / `_tokenNet`），互不干扰。
- 抓取成功后必须**主动刷新另一栏**，见 §5.2。
- 折叠摘要：两栏统一显示 `引用 N · 被引 M`（`setSectionSummary`），数字不一致即为不同步。

## 5. 已知一致性陷阱

### 5.1 图谱窗口 vs 条目面板（同一份缓存，两条路径）

面板走 `loadRelations()`（只 `slim()`），图谱走 `loadNeighborhood()`（走候选池）。两条路径若对同一份缓存做了不同的归一化，就会出现"面板有数据、图谱说没有"。

约束：

- `normalize()` 必须幂等；
- 候选池统一走 `candidatesFromRaw()`；
- 图谱侧失败允许用 `rawFromLocalRelations()` 兜底，但**只读不写**。

排查步骤见 [`../troubleshooting.md#e`](../troubleshooting.md#e)。

### 5.2 「引用与被引」vs 「关系图谱」（同一份本地记录，两次独立挂载）

两栏各注册一个 section、各自只在 `mount` / `onItemChange` 读一次 `Relations.get(item)`，token 也各自独立。抓取落盘只重绘列表栏，图谱栏会停在旧 DOM 上——表现为"列表 46 条、图谱说暂无数据"。

约束：

- 抓取成功后必须调 `notifyRelationsChanged()`；
- 刷新走宿主下发的 `refresh`（**只有 `onInit` 的 props 里有**，其余钩子没有），插件侧封装为 `ZoteroGraph.refreshSection(paneID)`；
- 拿不到钩子时允许按 `item-pane-custom-section[data-pane="…-network"] [data-type="body"]` 直接重挂，但**只读不写**存储；
- 内存落后磁盘时用 `Relations.reload()` 强制重读，不要用"重新联网抓一遍"来掩盖。

排查步骤见 [`../troubleshooting.md#j`](../troubleshooting.md#j)。


## 6. 真机验证基线（Zotero 10.0.6）

| 检查项 | 结果 |
|---|---|
| 栏目注册 | `paneKeys=[…-references, …-network]`，`data-pane` 在 DOM |
| 渲染 | 两栏 body `isConnected=true`；引用栏 30 行/2 组，`zgpNodes=339`；关系栏 1 SVG / 25 节点 / 24 连线 |
| 布局 | `labelClash=0`、`overflow=0` |
| 抓取 | 界面按钮 7s 返回 `引用 48 条 · 施引 0 条`，落盘 13,953 字节 |
| 主题 | 偏好 2/1/0 切换，`bodyBg` `rgb(30,30,32)`↔`rgb(255,255,255)`，`bracketTags=0`，节点数不变 |

截图：[`../assets/verification/pane-refs2-crop.png`](../assets/verification/pane-refs2-crop.png)、[`pane-net5-crop.png`](../assets/verification/pane-net5-crop.png)、[`final-verify-pane.png`](../assets/verification/final-verify-pane.png)。

### 跨栏刷新真机验证（0.1.1，Zotero 10.0.8）

场景：把 `zotero-graph-relations.json` 临时移走 → 重启（内存里没有记录）→ 两栏都是空态 → 在「引用与被引」点「获取引用数据」。

| 检查项 | 结果 |
|---|---|
| 抓取前两栏 | 均为空态；图谱栏文案为新版"该条目还没有关系数据…"并带「重新读取本地数据」按钮 |
| 空态点「重新读取本地数据」 | 出现"已重新读取本地文件，其中仍没有该条目的记录。"（`Relations.reload()` 生效，不联网） |
| 抓取完成后（**未切换条目**） | 列表 `引用 26 条 · 施引 20 条`；**图谱栏同时画出**，图例 `左 26 / 右 20`，页脚 `更新于 22:23`（即本次抓取时间） |

截图：[`../assets/verification/pane-net-after-fetch.png`](../assets/verification/pane-net-after-fetch.png)、[`pane-net-empty-reload.png`](../assets/verification/pane-net-empty-reload.png)。

这条场景是关键回归：旧版本在抓取完成后图谱栏仍停在空态，必须切换条目才恢复。

**未在真机确认**：折叠摘要（`setSectionSummary`）的实际显示——折叠态截取时坐标定位反复失败，机制由单测 `both panes show the same summary…` 覆盖，显示效果待下次折叠截图补。

### 图谱布局的回归网

几何、截断、配额与样式算术都在 `modules/graph-layout.js`（零 Zotero、零 DOM），单测 `tests/graph-layout.test.mjs` 34 条；`modules/item-pane.js` 只负责建 SVG 元素。

端到端行为由 `tests/item-pane-graph.test.mjs` 锁定（41 条，走 `buildNetworkSvg` / `layoutMiniGraph` / `buildMiniGraphSvg` / `buildMiniGraphView` / `paintNetwork` / `paintNodeDetail` / `buildFallbackGraph`，桩 DOM 免 Zotero；`loadItemPane({ force: true })` 另加载 d3-force + 适配层验证动态路径）：

- 几何：画布宽度与实测一致、无 `height` 属性、行距 26px、连线全在标签左侧；
- 配额：12 行上限、任一侧至少 3 行、空侧不预留、空位回填；
- 截断：全角 11px / 半角 5.6px 口径下标签不越右缘；
- 布局：确定性、全部在框内、最小间距 15px、种子居中、空图与悬空边不产生 NaN；有力导向时同步预收敛到 `alphaMin`、节点仍在画布内；
- 交互：点击只选中（选中态/变淡/相连边聚焦）、双击打开、空白点选清空、滚轮以指针为中心缩放并夹在 0.5–4×、重置回 1:1、空白拖拽平移、节点拖拽改写位置与边并抑制尾随 click、拖拽时钉住/松手释放；`pointerdown` 不抓指针（否则浏览器把 click 改派到 svg，节点上的点选/双击失效），位移越过 3px 确认拖拽后才 `setPointerCapture`、抬起时释放；
- 详情：三块结构（头部徽标 + 行内打开/关闭、两行内标题、单行元信息）、单作者不写「等 N 人」、无可打开入口时不显示打开按钮、悬停提示含作者全名单/DOI/连接概况、打开按钮走 `openRecord`、关闭按钮清空选中并隐藏详情；
- 降级：`buildFallbackGraph` 种子在首、节点上限 `MINI_NODES`、边全部为种子边；
- 行为冻结：`tests/fixtures/item-pane-svg.json` 里 4 组列表 + 1 组缩略图（视图层/边层/节点层结构、transform、透明命中区、tooltip 文案）的逐属性快照。

**改布局必须一起改基线**：跑 `node tests/fixtures/make-item-pane-svg.mjs` 重生成 JSON，然后 review 这份 diff——它涨了什么、掉了什么，就是用户会看到的视觉变化。只改代码不重生成，冻结测试会红；重生成却不看 diff，等于把回归网剪断。
