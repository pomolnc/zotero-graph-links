# 规格：条目窗口两个栏目

注册：`main.js#registerItemPanes()` → `Zotero.ItemPaneManager.registerSection`。
渲染：`modules/item-pane.js`（接口见 [`../api/item-pane.md`](../api/item-pane.md)）。

| `paneID` | 标题 | 内容 |
|---|---|---|
| `zotero-graph-references` | 引用与被引 | 分类列表（可浏览、可点开、可重新抓取） |
| `zotero-graph-network` | 关系图谱 | 同一份本地数据的 SVG 关系图 |

Zotero 会把 `paneID` 拼成 `<pluginID>-<paneID>`，实际 key 形如 `zotero-graph@example.com-zotero-graph-references`。

## 1. "引用与被引"栏目

- 顶部工具条：`引用 N 条 · 被引 M 条` + "获取引用数据 / 重新获取"按钮 + 更新时间。
- 两个可折叠分组：
  - "本文引用的文献 → 引用（N 条）"
  - "被引文献 ← 被引（M 条）"
- 行首方向：`→`（引用）/ `←`（被引），方向只在这里与组头徽标各出现一次；
- 行内徽标只留真正起区分作用的：`互引`、`库内` / `疑似库内` / `未收录`、`重复候选 ×N`（`localConflicts > 1`，悬停用大白话说明「库里可能有 N 篇是同一篇（共享 DOI 或外部 ID）；这里先用了同一库中入库较早的那篇」；不再逐行重复「本文引用它 / 它引用本文」，也不再把 `DOI` 当徽标贴）；
- **未收录行可一键创建条目**：`未收录` 徽标旁显示「创建条目」按钮；点击后按该记录的标题/作者/年份/期刊/DOI/URL 在当前条目所在库静默新建 Zotero 条目（复用 `Identity.importPaper` 的查重：库内精确命中则复用已有条目，不新建重复条目），成功后该行与同 `paperId` 的另一侧行原地改为绿色 `库内` 徽标、按钮隐藏，记录同步落盘（`Relations.markMatched`）并通知关系图谱栏刷新；失败时按钮变为「创建失败，重试」并保留未收录状态。`库内` / `疑似库内` 行不显示创建按钮（已有对应条目，点行即可打开）；
- 行尾 `↗ 打开` 提示可点；整行 `role="button"` / `tabindex="0"`，点击或 Enter/空格打开，
  组头也可用键盘折叠/展开（`aria-expanded`）；「创建条目」按钮上的回车/空格不会冒泡成整行打开；
- 点击行：优先跳库内条目（`localItemID`，创建成功后即新条目），否则打开 DOI/URL。
- 每个分组默认渲染 `PAGE_SIZE=40` 行，其余按需展开（避免大列表卡住面板）。
- 页脚分两行，不挤成一段日志：第一行 `.zgp-foot-status` 只写「数据源 · 更新时间 · 已保存到本地」（不暴露内部文件名；写盘失败才显示「写入本地存储失败…」）；截断单独一行 `.zgp-foot-trunc`，写清截断条数、数据源返回数与上限，行尾带「调大「每侧保存记录上限」 ↗」按钮，点击经 `Zotero.Utilities.Internal.openPreferences('zotero-graph-prefs')` 直达设置页对应项；未截断时该行不出现。
- 面板内文字字号最小 12px（徽标、元信息、页脚、图例、行尾 `↗ 打开` 与按钮）；缩略图 SVG 内节点标签仍按 1:1 几何的 10.5/11.5px。

**零联网**：数据来自 `zotero-graph-relations.json`，切换条目不发请求。只有点"获取引用数据"才联网（`fetchRelations`：DOI → 标题回退 → OpenAlex → 本地匹配 → 落盘 → 重绘）。

记录字段与方向口径见 [`../api/relations.md`](../api/relations.md)。

## 2. "关系图谱"栏目

画的是**缩略图谱**，不是邻域清单：

- 种子居中偏大（带底色描边），邻居按松弛布局铺开，**邻居之间的共引/耦合边也画出来**（灰线，越粗越像）；
- 蓝线 = 引用，紫线 = 被引，灰线 = 邻居互引；绿点 库内 / 金点 疑似 / 灰点 未收录；
- 图注合并成一行：`线：蓝 引用 · 紫 被引 · 灰 邻居互引　点：绿 库内 / 金 疑似 / 灰 未收录`；
- 最多 `MINI_NODES=16` 个节点，完整图谱（60 节点、可缩放筛选）由右上角「全图 ↗」按钮在独立窗口打开；
- 空态里的「重新读取本地数据」是排障入口，用文字链接样式而非主按钮（不联网，只重读磁盘）；
- 点节点跳转：库内条目直接选中，否则打开 DOI/URL。

### 数据来源必须与独立窗口一致

面板**不要**用 `ZoteroGraphRelations.get()` 的落盘记录构图：`relations.toRecord` 只保留标题/年份/库内状态，把每个候选的 `_refs`（参考文献集合）丢掉了，没有它就算不出邻居之间的共引与文献耦合——这正是"面板只有星形、窗口才有边"的根因。

正确路径（与 `content/graph.js` 完全同一套）：

```
ZoteroGraphCache.init()
  → ZoteroGraphOpenAlex.loadNeighborhood(seedId)      // 缓存键 oa:raw:v2:<seedId>，两入口共用
  → ZoteroGraphSimilarity.buildGraph(raw, [seedId], { maxNodes: MINI_NODES, minShared: 2, maxEdgesPerNode: 3 })
```

差异只允许出现在显式参数上：节点预算（面板 16 / 窗口 60）与布局（面板一次松弛 / 窗口力导向 + 动画）。节点集合、边的定义、种子与库内匹配口径必须相同。

### 窄面板的三个硬约束

1. **`viewBox` 必须按容器实测宽度 1:1 铺**：`W = body.getBoundingClientRect().width`，`viewBox="0 0 W H"`，且**不写 `height` 属性**。曾把宽度钳到 320（面板 300）会整图缩 6.25%，10.5px 字渲染成 9.8px；量不到宽度按 300 兜底，不要跳 460。
2. **布局不许跑 rAF 动画**：面板每次切条目都重建，动画循环既费电又会露出没收敛的半成品；用 `layoutMiniGraph` 的固定迭代 + 温度退火，结果确定。
3. **布局必须留出按钮位**：顶部 22px 内不放节点，否则右上角「全图」按钮会压住节点、吞掉点击。

### 退化路径

`loadNeighborhood` 失败（离线 / 缓存过期 / 数据源缺 `referenced_works`）时，退回 `buildNetworkSvg` 的单列清单，并在图注里明说"关联边没算出来"，不要静默画成星形让人误以为邻居之间真的没有关联。

自检目标：`labelClash=0`（若回退到清单布局，标签互不重叠）、`overflow=0`（无越界）、`nodeOverlap=0`（节点最小间距 ≥15px）。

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

端到端行为由 `tests/item-pane-graph.test.mjs` 锁定（31 条，走 `buildNetworkSvg` / `layoutMiniGraph` / `buildMiniGraphSvg` 三个公开方法，桩 DOM 免 Zotero）：

- 几何：画布宽度与实测一致、无 `height` 属性、行距 26px、连线全在标签左侧；
- 配额：12 行上限、任一侧至少 3 行、空侧不预留、空位回填；
- 截断：全角 11px / 半角 5.6px 口径下标签不越右缘；
- 布局：确定性、全部在框内、最小间距 15px、种子居中、空图与悬空边不产生 NaN；
- 行为冻结：`tests/fixtures/item-pane-svg.json` 里 4 组列表 + 1 组缩略图的逐属性快照。

**改布局必须一起改基线**：跑 `node tests/fixtures/make-item-pane-svg.mjs` 重生成 JSON，然后 review 这份 diff——它涨了什么、掉了什么，就是用户会看到的视觉变化。只改代码不重生成，冻结测试会红；重生成却不看 diff，等于把回归网剪断。
