# 三方对比：Zotero Graph Links vs. Zotero-Citation-Graph vs. Zotero-reference-graph

> 对比日期 2026-12-11。两个参照项目均为本地 Zotero 库内的"引用关系可视化"插件，代码级细节来自直接读源码（不是只看 README）。
> 参照物现状：`Thrillcrazyer/Zotero-Citation-Graph` v0.4.2，2026-04-28 最后提交，9 star，无 LICENSE；`JimCSuen/Zotero-reference-graph` 是前者的再发布改版（自称 Codex 改的），2026-06-21 创建，GPL-3.0，0 star。

## 0. 一句话结论

**三者都在画"文献之间的连线"，但回答的是三个不同的问题。**

- **他们两家**（同一份代码的两个分支）：*"我这个库里 / 这个分类里的文献，谁引了谁？"* —— 纯本地、离线、零 API，图的范围就是库的范围，画的是**库内引用骨架**。
- **本项目**：*"我手上这篇论文，在学术版图里处在什么位置？"* —— 联网拉邻域（Connected Papers 式），画的是**种子 + 邻域 + 相似度**，并叠加"这篇文章我库里有没有"。图的范围由 API 决定，不受库大小限制。

一句话取舍：他们是**库内审计工具**，我们是**选题/综述定位工具**。两者不冲突，且他们有一块能力我们完全空白（全库/全分类的总览图、PDF 全文引用抽取）。

## 1. 定位与入口

| 维度 | 本项目 Zotero Graph Links 0.1.2 | A: Zotero-Citation-Graph 0.4.2 | B: Zotero-reference-graph |
|---|---|---|---|
| 图的主体 | 一个/多个**种子**及其参考文献、施引文献、相似文献 | **当前库/分类/可见列表里的全部条目**（≤500） | 同 A（同一份代码） |
| 回答的问题 | 这篇论文周围有什么、值不值得读、我有没有 | 我的库里引用网络长什么样、哪些是孤立点 | 同 A |
| 是否联网 | 是，OpenAlex（默认）/ Semantic Scholar（可选 key） | 否，纯本地解析 | 否 |
| 入口 | 视图菜单 + 条目右键「生成文献关联图谱…」+ 条目面板两个栏目 | 工具菜单 ×3 + 条目右键「Show Graph」 | 同 A，**外加主窗口菜单栏/工具栏按钮、内嵌面板（默认展示在主窗口内）** |
| 图谱形态 | 独立窗口（1440×920 级别完整画布） | 独立弹窗（`openDialog`），内嵌面板代码存在但未接通（`showEmbeddedGraph` 无人调用） | **内嵌 iframe 面板为主**，可拉高、可关闭，独立窗口为辅 |
| 多窗口/多选 | 支持多选多种子（`arr.indexOf(id)===i` 去重） | 只支持单条目右键（`getSingleGraphableMenuItem` 要求 `items.length === 1`） | 同 A |
| i18n | FTL 中英双语 | 全部硬编码英文 | 同 A |

**这里的差异是根本性的**：A/B 的 `resolveCurrentScope()` 先取分类 `/ 库 / 当前可见列表`，把**整个范围**做成节点集；我们的 `resolveSeed()` 先拿一个 DOI/标题，再去拉邻域。所以他们的图节点数 = 库条目数（上限 500），我们的节点数 = `maxNodes`（默认 60）。

## 2. 技术栈与工程形态

| 项 | 本项目 | A | B |
|---|---|---|---|
| 语言/构建 | 纯 JS（无模块系统、无打包器）+ XHTML + FTL；Python 只做打包/截图 | ESM 源码 + **esbuild 打包**（3 个 entry，target firefox115）+ `zotero-plugin-scaffold` | 同 A |
| 依赖 | 零运行时依赖（力导向自己写、渲染自己写） | `cytoscape ^3.30.4`、`d3-force ^3.0.0`（运行时）；`zotero-types`、`typescript`、`archiver`、`esbuild`（开发） | 同 A |
| 渲染 | **SVG DOM 手写**（`svgEl('circle'|'line'|'text')`，1 节点 1 `<g>`） | **Cytoscape Canvas** | 同 A |
| 布局 | **自写力导向**，每帧 O(n²) 两两算斥力，主线程 rAF | **自写 d3-force 模拟** + Cytoscape `preset` 布局（cose 被换掉） | 同 A |
| 模块边界 | 7 个模块 + 2 个 UI，服务层与渲染分离，`similarity.js` 零依赖可单测 | **单文件 `plugin-core.js` 1405 行、约 60 个方法的巨型对象**；UI 逻辑全在 `graph-entry.js` 1334 行 | core 涨到 1676 行、graph-entry 38.4KB（加了关闭按钮、菜单栏/工具栏、警告自动消失） |
| 测试 | `node --test`，**37/37 通过**（含持久化双实例竞争回归） | **无测试** | 无测试 |
| 文档 | `docs/` 20+ 篇（architecture / adr ×6 / api / specs / troubleshooting） | README 5 节 | README 3 节 |
| 宿主版本声明 | Zotero `10.0`–`10.0.*` | `6.999`–`9.*` | `6.999`–`9.*` |

**这条最值得注意**：A/B 的 `manifest.json` 上限写死 `9.*`，而 Zotero 10.0 已于 2026-08 发布。也就是说这两份代码在今天的宿主上**装不上**（会被 `strict_max_version` 拒绝），它们是"Zotero 7–9 时代的产物"。我们的价值主张里，"Zotero 10 / Firefox 140 ESR 适配"是真实的差异化，不是自嗨——但同时也意味着我们的 API 用法（`ItemPaneManager` 的 section refresh、`getSelectedLibraryIDs`）没有前人踩过，坑都得自己趟。

## 3. 图的来源：三条完全不同的数据管线

### 3.1 A/B：本地元数据 + PDF 全文的正则考古

`buildGraph(items)` 的证据链有四层，全部本地：

1. **Zotero relations**：`item.getRelations()` 的谓词里含 `cites` / `references` / `isCitedBy`；值可以是 `/items/XXXXXXXX`（8 位 key 正则）或 DOI，`resolveRelationTarget()` 分别映射到条目 ID 或 `itemByDOI`。
2. **Extra 字段**：按行扫描，只有行内含 `cited doi|references doi|references|citations` 关键字才抽 DOI（`extractReferenceDOIs`），避免把作者地址里的数字当 DOI。
3. **子笔记**：`getChildNotesText` 去标签后全文抽 DOI。
4. **附件全文**：`readAttachmentFullText` 走 `Zotero.Fulltext.getItemCacheFile`；**缓存不存在时主动 `Zotero.Fulltext.indexItems([id], {complete:true})` 现场建索引**，然后整篇读文本 → 抽 DOI + `extractReferenceSection()` 截出"参考文献"段 → 用**标题子串匹配**（` ${normalizedTitle} ` 前后加空格，标题需 ≥24 字符且 ≥4 个词）反查库内条目。

代价：`maxVisibleItems = 500` 意味着最坏情况对 500 个条目逐一读全文 + 可能批量建索引，首次构建是分钟级阻塞操作，所以它必须提供独立的「Build Citation Graph Cache」菜单，让用户先忍着等一次。

### 3.2 本项目：API 邻域 + IDF 加权相似度

`build()` → `resolveSeed()` → `loadNeighborhood()`（`referenced_works` + `cited_by` 抽样 `maxCitingPapers=20`）→ `mergeRaw()` 合并候选池 → `Identity.buildIndex()` → `Similarity.buildGraph()` → `persistRelations()` → `render()`。

关键：我们的边有两类，**引用骨架边**（种子↔候选，权重 0.45/0.35 起）和**相似度边**（候选之间，IDF 加权 Jaccard）。A/B 只有第一类，而且**没有权重**。

### 3.3 差别的后果

- A/B 能发现"我库里的 A 引了我库里的 B"这种**局部事实**，对**书、专利、中文文献、没有 DOI 的扫描件**照样能连（走标题匹配）——这是我们的盲区：DOI/标题查不到 OpenAlex 就直接空图。
- 我们能发现"这两篇谁也没引谁，但共享 12 篇参考文献"这种**隐性关系**，A/B 结构上做不到。
- A/B 的图天然是"我有什么"，我们能回答"我缺什么"——`Identity.match()` 分 `matched / ambiguous / missing` 三级，`ambiguous` 用 bigram Dice ≥0.88，≥0.97 且作者/年份吻合才升级为 `matched`。

## 4. 数据结构与算法逐项对照

| 项 | 本项目 | A/B |
|---|---|---|
| 节点字段 | `paperId / title / authors / year / citationCount / venue / url / relation(seed·reference·citation) / local{level,item,reason,score} / degree` | `id: "item-<id>" / itemID / label("标题 (年)") / shortLabel / creatorSummary / year / doi / external:false / degree` |
| 边字段 | `source / target / sim / sharedRef / sharedCite / kind(seed·similarity)` | `id("src->tgt") / source / target / kind(cites·cited-by)` —— **无权重、无共有计数** |
| 去重 | 节点按 `paperId`；边靠 `chosenIds` 过滤 + 每节点 top-k | 边按字符串 id 去重（`edgeKeys`） |
| 权重计算 | IDF = `ln(1 + total/df)`，加权 Jaccard 分别算 refs 与 citedBy；`sharedCite>0` 时 `0.5*ref + 0.5*cite`，否则纯 ref；种子边 `min(0.85, base + shared/20)` | 无 |
| 剪枝 | `minShared≥2` 建边；节点预算 `maxNodes - seedCount`；保留全部种子边 + 每节点 top `maxEdgesPerNode=6` | 只截断总条目数 500 |
| 布局 | 自写力导向：`F_rep = repulsion·α/d²`、`F_att = attraction·(d-target)`、`target = linkDistance·(1-0.6·sim)`，三参数实时可调 | d3-force：`α=0.9, αMin=0.015, αDecay=0.024, velocityDecay=0.34`；电荷 `-82 - min(150, degree·12)`，`distanceMax=460`；连线 116（内部）/176（外部），强度 0.1/0.05；碰撞 `r+11`，强度 0.68；中心力 0.022；**黄金角螺旋**播种 |
| 备选布局 | 无（只有力导向 + 手动拖拽固定） | `breadthfirst`（有向层级）、`concentric`（按度分层）可切换 |
| 路径 | `shortestPath()` Dijkstra，代价 `1/sim`（越相似越短） | 无 |
| 复杂度 | 斥力 O(n²)/帧 + 构图 O(m²) 对相似（m=候选数，默认 60 → 1770 对，可接受） | d3-force 四叉树近似 O(n log n)；构图本身 O(N·(E+T))，N≤500 |
| 缓存 | `<ProfD>/zotero-graph-cache.json`，按 key + TTL 14 天（`cache.js`） | **`Services.prefs.getStringPref()` 把整张图的 JSON 塞进一个字符串 pref** |
| 持久化 | `<ProfD>/zotero-graph-relations.json`，按 `"<libraryID>-<itemKey>"` 分桶；读盘-合并-原子写 + 写队列挂 `Zotero` 单例 + `Services.obs` 广播失效 | 只有整图快照（一个 pref），无按条目记录 |

**两处代码级发现，值得记下来：**

1. A/B 里 `externalDOIs` 这个 Set 被反复填充、最后 `delete(ownDOI)`，**但从来没用它生成外部节点**——而 `graph-entry.js` 里 `.external-node`（菱形、虚线边）的样式却写得很完整。结论：**"库外文献"这个功能是半成品**，未收录的引用会**静默消失**（只有在一条边都没有时才给一句 warning）。这正是我们 `missing` 状态 + 虚线描边 + 「导入 Zotero」按钮在做的事。
2. 把图 JSON 写进 pref 是危险的：pref 字符串有长度上限，500 节点的 payload 加上 warnings 很容易到 MB 级，写入变慢且可能被截断；而且 pref 是同步写、每次 build 都全量重写。我们走文件 + 原子写虽然也土，但至少不会因为 pref 超限而丢图。

## 5. 交互能力对照

| 能力 | 本项目 | A/B |
|---|---|---|
| 搜索 | 标题过滤（`searchInput`） | 搜索高亮 + 邻域聚焦 + fit |
| 筛选 | 收录状态（全部/库内/疑似/未收录）、年份区间、最小连线关联度滑块 | 显示/隐藏外部节点（外部节点实际不存在） |
| 节点详情 | 侧栏：标题、作者、年份、被引数、库内状态与判定依据、相似度 | 详情面板 + **关联文献邻接列表**（可点跳转） |
| 定位条目 | 「打开」→ `ZoteroPane.selectItem` | 「Focus」→ `selectItem` |
| 反向落地 | **「导入 Zotero」把未收录节点建成条目** | 无 |
| 导出 | CSV + SVG | **无** |
| 缩放/拖拽 | 滚轮缩放 0.18–3.5、平移、fit、节点拖拽固定 | 同级别（Cytoscape 内建），拖拽会 `alphaTarget` 扰动 |
| 力参数 | 三滑块实时生效 + 重置 | 写死，不可调 |
| 主题 | 自带 `--zg-*` 令牌，跟随 Zotero 暗色 | 未处理暗色（硬编码 `#f5f7fb` 等） |
| 仓库/分类总览 | **无** | 有（这是他们的主场景） |

## 6. 优缺点

### 6.1 A（Thrillcrazyer）

优：本地零 API、装完即用；证据链覆盖 relations / Extra / 笔记 / PDF 全文，对"库里已有 PDF"极有效；Cytoscape + d3-force 的交互手感与规模上限明显强于手写 SVG；构建链（scaffold + esbuild + zotero-types）是标准做法。

劣：无权重、无相似度 → 只能看到显式引用，隐性关联看不见；未收录引用静默丢弃（`externalDOIs` 死代码）；pref 存图；单文件 1405 行 god object、零测试；`strict_max_version=9.*`，**在 Zotero 10 上装不上**；无 LICENSE → 法律上默认保留所有权利，**代码一行都不能抄**。

### 6.2 B（JimCSuen）

优：把"看图"从弹窗挪进主窗口内嵌面板（可拉高、可关闭），并加了菜单栏/工具栏直达按钮——这是**真实的 UX 改进**，值得学（不是代码，是交互决策）。

劣：算法层与 A 完全一致，A 的问题它全有；`manifest` 仍是 `9.*`；GPL-3.0 传染性更强（**抄了就得整仓 GPL**）；README 自己写明"modifications are done with Codex"，没有测试、没有 diff 说明，可信度与可维护性都弱。

### 6.3 本项目

优：唯一面向 Zotero 10 的实现；唯一联网拉邻域 + 相似度构图（能表达"没互引但强相关"）；唯一把"库内/疑似/未收录"做成一级语义并支持反向导入；37 条单测覆盖持久化竞争这类真坑；文档与 ADR 完整；模块化 + 纯函数可测。

劣：**依赖网络**（离线/冷门文献直接空图）；**没有全库总览视角**（只能从一篇出发）；**没有全文引用抽取**（无法利用已有 PDF）；布局与渲染都是手写，规模上限低（>300 节点 SVG 会明显卡，且斥力是 O(n²) 主线程）；无打包 → `relations.js` 被两个作用域各加载一份，曾导致丢数据（已用合并写修掉，但**病根是重复加载**）；无暗色适配以外的主题细节（已有令牌，风险低）；`manifest` 上限同为 `10.0.*`，未来升级同样要改。

## 7. 可借鉴之处（按"能不能直接拿来"分级）

**能直接借鉴的设计（不涉及代码）：**

1. **内嵌面板 + 菜单栏按钮**（B 的做法）：把"生成图谱"从三级菜单搬到主窗口可见位置，并把图嵌在条目列表下方可拉高——这对"随手看一眼"的场景比独立窗口低摩擦得多。我们已有条目面板两个栏目，可在栏目里加一个"在下方展开大图"的入口。
2. **构建前显式"准备缓存"**（A 的 `Build Citation Graph Cache` + 状态窗口）：把一次昂贵操作变成用户可预期的一次性动作，并给出 `scopeKey + totalItems` 的失鲜判断。我们的 `cacheDays` TTL 是隐式的，用户可以借鉴"缓存状态"这个可见性设计。
3. **分层警告横幅**：他们把 `warnings[]` 一路带到 UI（截断、范围回退、无匹配缓存），我们只有单条 `setBannerError`。
4. **布局预设**（breadthfirst / concentric）：力导向在"看结构"时好用，在"看层级/看核心"时不好用，多一个确定性布局成本很低。

**需要换实现才能借鉴（不要抄代码，A 无 LICENSE、B 是 GPL）：**

5. **PDF 全文 → 参考文献段 → 标题匹配**：这是我们最大的能力缺口，但绝不能抄。自研路径：`Zotero.Fulltext.getItemCacheFile` 取文本 → 只在"References/Bibliography/参考文献"标题后截断 → 用**我们已有的** `Identity.dice()` 做模糊标题匹配（而不是他们的空格子串包含），阈值 ≥0.9 且要求年份一致，避免把 "Deep learning" 这种短标题匹配到几十篇。
6. **Canvas 渲染 + d3-force**：若要把上限从 60 推到 300+，SVG + O(n²) 必须换。可选：Cytoscape（重，但成熟）或 Canvas 2D + 自己写四叉树（轻）。**注意 d3-force 是 ISC，cytoscape 是 MIT，依赖本身没问题；有版权风险的是 A/B 的应用代码，不是它们的依赖。**

**不建议借鉴：**

7. pref 存整图 JSON（长度上限 + 同步写）。
8. 单文件 god object（我们的 7 模块划分是资产，别回头）。
9. 只按 `scopeKey + totalItems` 判断缓存失鲜（改元数据不会变 totalItems，会读到旧图）。

## 8. 本项目改进方向

按"投入产出 + 是否补结构性缺口"排序。每条都给了验收判据，避免变成愿望清单。

### P0 — 补结构性缺口（不补就永远只是一半的工具）

**P0-1 全库/全分类总览图（借 A 的场景，自研实现）**

- 现状：只能"从一篇出发"，无法回答"我这个课题的 200 篇文献整体是什么形状、哪些是孤岛"。
- 做法：新增 `modules/library-graph.js`，输入 = 当前分类条目（`getSelectedCollection` 已禁用，用 `getSelectedLibraryIDs()` + `Zotero.Items.getAll(libraryID, true)`），边 = 本地 `relations.json` 里已有的 `reference/citation` 记录 + 可选 OpenAlex 补齐（受 `cacheDays` 约束）。**不新建任何抽取逻辑**，先用已有数据画；空缺再考虑 P1 的全文抽取。
- 判据：在 300 篇的分类上，一次生成 <3s（全本地）、节点全部渲染、孤立点单独成组（不散在画布中间）；`npm test` 新增至少 6 条纯函数用例（范围解析、孤立点分组、上限截断）。

**P0-2 渲染与布局的规模升级**

- 现状：SVG DOM + O(n²) 斥力，60 节点舒适，300 节点开始掉帧。
- 做法：把 `paintLayout` 换成 Canvas 2D 绘制层（交互层仍可用 SVG 命中区或自己算最近节点），斥力引入网格/四叉树近似；或直接接 d3-force（ISC，可打包进 xpi）。**先做基准测量再选**：在 `offline/` 里造 60/150/300/500 节点的固定数据集，量每帧耗时，拿数据决定，而不是凭感觉换库。
- 判据：300 节点布局收敛 <2s、拖拽 ≥45fps（本机 1080p）、导出 SVG 功能不退化（Canvas 渲染 + 独立 SVG 导出器）。

**P0-3 消灭"模块双实例"这个病根**

- 现状：`bootstrap.js` 与 `graph.xhtml` 各 `loadSubScript` 一份 `relations.js`，0.1.2 的丢数据就是它引起的；现在是靠合并写 + 单例写队列兜住，属"治好症状"。
- 做法：引入 esbuild 打包（三个 entry：主进程 / 图谱窗口 / 设置页），模块只进一次；或退一步，把持久层收进一个挂在 `Zotero` 上的单例对象，UI 只拿句柄。前者同时解决"无类型、无打包"的工程债。
- 判据：图谱窗口与面板同时写同一文件不再需要 `_merge` 兜底也能通过回归测试（保留 `tests/relations-persist.test.mjs` 作为护栏，它必须继续绿）。

### P1 — 能力补齐（决定"专业用户会不会长期留着"）

**P1-1 本地全文兜底（不联网也能出图）**

- 触发条件：OpenAlex 查不到种子，或 `provider` 全部失败。
- 做法：读取条目附件的 `Zotero.Fulltext` 缓存（**不在插件里现场建索引**，没索引就跳过并提示"该附件未建全文索引"，把 `indexItems` 留给用户手动触发，避免我们重蹈 A 的分钟级阻塞），截"参考文献"段，用 `Identity.dice()` + 年份约束匹配库内条目。
- 判据：断网状态下对一篇有 PDF 的论文能画出至少 3 条库内引用边；`dice` 阈值有单测；单篇处理 <1.5s。

**P1-2 图的"第二视角"：确定性布局**

- 做法：在现有画布上加布局切换：`force`（默认）/ `radial`（种子在中心，按 hop 分层）/ `timeline`（按年份分列）。不需要新依赖，纯坐标映射。
- 判据：三种布局切换 <200ms，节点坐标稳定（同样输入两次生成同一坐标），不破坏拖拽固定状态。

**P1-3 警告与状态可见化**

- 做法：`setBannerError` 扩成 `setStatus({level, messages[]})`，承接现有 warnings（截断、回退、源切换、缓存命中/失鲜），并在面板栏目里显示同一份状态；A/B 的"缓存状态窗口"思路可以只做一个折叠区，不必单开窗口。
- 判据：一次"缓存命中 + 候选截断"的生成过程，UI 上能同时看到两条，且不遮挡画布。

### P2 — 工程与发布

**P2-1 打包链**：esbuild + 版本号三处同步脚本化（`manifest.json` / `package.json` / `update.json` 当前靠手改，AGENTS.md 已提醒但没自动化）。
**P2-2 性能基准进 CI**：`offline/` 造固定数据集，`npm run bench` 输出构图/布局耗时，回归时对比基线（这条与你"新东西要能跑实盘 + 和历史基线对比"的一贯要求一致）。
**P2-3 发布元数据**：`homepage_url` / `update_url` 仍是 `example.com`，`update.json` 的 `update_link` 也是占位——发布前必须替换，否则自动更新永远是死的。
**P2-4 许可**：参照 A 无 LICENSE、B 为 GPL-3.0。本项目若要开源，建议明确 MIT/Apache-2.0，并在 README 写清"设计思路参考了 X/Y，代码为独立实现"，避免后续被指抄袭。

## 9. 结论

- **不需要"追平"他们**：他们的核心（本地引用抽取）是另一个问题域，追平等于重写一个插件。
- **必须补的是两块**：P0-1 全库总览（否则用户永远得先想"从哪篇开始"）、P1-1 全文兜底（否则离线/中文/书籍场景直接残废）。
- **最该立刻做的是 P0-3**：打包 + 单实例，因为"模块被加载两次"这类问题每加一个 UI 入口就会再来一次，而且它挡着 P0-1/P0-2 的工程量。
- **他们唯一的"我们学不来"的优势是离线**：那是架构选择，不是功能遗漏。我们可以在 P1-1 之后变成"在线优先、离线兜底"，但做不到"完全离线还能拉邻域"——这点要如实写在 README 的已知限制里，别含糊。
