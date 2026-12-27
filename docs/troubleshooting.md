# 排障手册

> 先查症状索引，再按 §0 的分层法定位。不要一上来改代码。

## 0. 通用方法：分层排除

| 层级 | 检查点 | 怎么判断 |
|---|---|---|
| 数据获取 | `resolveSeed` / `loadNeighborhood` / `loadRelations` | 状态栏或日志有无 `seed=`、`candidates=`；把 DOI 拿去 `curl` 端点 |
| 图谱计算 | `similarity.buildGraph` | 日志 `graph nodes=… edges=…`；单测 `npm test` |
| 组件渲染 | `graph.js#render` / `item-pane.js#paint*` | 窗口内有无红色错误条；DOM 里有没有节点 |
| 窗口/作用域 | `graph.xhtml` boot、chrome 注册 | 窗口是空白还是"有壳无内容"；`dialog boot` 日志 |

一句话判据：**窗口连工具栏都没有 → 窗口初始化问题；有壳无图 → 数据或渲染；有图无连线 → 边权/阈值**。

## 症状索引

| 症状 | 去 |
|---|---|
| 右键菜单里没有本插件项、或整个右键菜单/检索按钮失灵 | [§A](#a) |
| 图谱窗口完全空白，只有关闭按钮 | [§B](#b) |
| 点"生成图谱"毫无反应 | [§C](#c) |
| 点了有反应但画面不变、看不到状态文字 | [§D](#d) |
| 右侧栏目有引用/施引，右键生成却说"没有可用的参考文献/施引文献" | [§E](#e) |
| 条目窗口栏目一片空白（有标题无内容） | [§F](#f) |
| 暗色主题下文字几乎看不见 | [§G](#g) |
| 离线 `demo.html` 有节点但一条连线都没有 | [§H](#h) |
| 「引用与施引」有数据，「关系图谱」却说暂无关系数据 | [§J](#j) |
| 抓到的引用/施引数据在重读或重启后全部丢失 | [§K](#k) |
| 面板抓了 A，打开图谱窗口抓 B，关窗后 A 的数据不见了 | [§L](#l) |
| 图谱窗口提示「插件核心未登记」/「模块缺失」 | [§L](#l) |
| 点「导出 CSV / 导出 SVG」没反应，或找不到导出文件 | [§M](#m) |
| 横幅提示「布局初始化失败：力导向引擎未加载：缺少 modules/d3-force.bundle.js…」 | [§N](#n) |
| 云端同步开关打不开 / 一直待上传 / 提示校验失败 / WebDAV 文件同步卡住担心影响同步 | [§O](#o) |
| 只想按日志关键字定位 | [§I](#i) |

<a id="a"></a>
## A. 菜单项不出现 / 右键菜单失效 / 右侧"检索"按钮无响应

### A.1 先确认因果关系

1. `帮助 → Restart in Troubleshooting Mode…`（临时禁用所有插件）。
2. 若恢复正常 → 插件冲突；若仍异常 → 不是本插件导致，按 Zotero 核心问题提交 Report ID。
3. 退出故障模式后，**逐个**禁用其他 UI 类插件（Better BibTeX、ZoteroPreview、Attachment Scanner 等），每次禁用后**完全重启**——只开关不重启通常不生效。

### A.2 版本与打包

- `帮助 → About` 确认实际版本是 10.0.x；Zotero 9/8 不要用开发代理强载。
- `manifest.json`：`manifest_version=2`、`strict_min_version=10.0`、`strict_max_version=10.0.*`。
- `update.json` 的上限与 manifest 一致。
- `unzip -l build/zotero-graph-<version>.xpi` 确认含 `bootstrap.js`、`main.js`、`content/graph.xhtml`、`modules/*.js`。

### A.3 抓脚本报错

```bash
zotero -ZoteroDebugText
# 若该构建含 devtools，也可加 -jsdebugger 打开 Browser Toolbox
```

搜索 `Zotero Graph Links:`，对照 [§I](#i) 的日志表。

### A.4 验证

1. 启动后"视图"菜单只有**一条**"生成文献关联图谱…"。
2. 条目列表右键菜单正常弹出，条目操作可用；集合树右键正常；"检索"按钮有响应。
3. 打开窗口生成一次，日志无 `UI error`。
4. 禁用/卸载并重启后，菜单项消失，右键与检索仍正常。

<a id="b"></a>
## B. 图谱窗口空白（只有关闭按钮和左上角图标）

### B.1 分层判断

| 层级 | 检查点 | 结论 |
|---|---|---|
| 数据获取 | `resolveSeed` / `loadNeighborhood` | 只在点"生成图谱"后执行；空白发生在**打开窗口**阶段，与 API 无关 |
| 图谱计算 | `buildGraph` | 同上，尚未执行 |
| 组件渲染 | `render()` | 未执行；但静态 DOM 也应先显示，故不是唯一原因 |
| 窗口初始化 | `graph.xhtml` + 脚本作用域 | **根因所在**：Zotero 弹窗不继承主窗全局；原实现依赖 `<script src>` 相对路径且窗口未注入 `Zotero`/`Services`，脚本未定义、`init()` 未运行；深色主题下又缺显式前景色，表现为空白 |

### B.2 修复要点

| 文件 | 修复 |
|---|---|
| `bootstrap.js` | `registerChrome()` 注册 `chrome://zotero-graph/`；shutdown 时 `destruct()` 并关闭已开窗口 |
| `main.js` | 优先用 `chrome://zotero-graph/content/graph.xhtml` 打开；把 `rootURI`/`scriptRoot` 传给弹窗 |
| `graph.xhtml` | 根节点加 `windowtype="zotero-graph-window"`；引入 Zotero 样式与 `include.js`；内联 boot 脚本依次 `loadSubScript` 模块后调用 `ZoteroGraphUI.init(args)`；失败写入可见 `#bootStatus` |
| `graph.js` | `init()` 显式接收参数；`reportError()` 同步显示到状态栏与错误条；校验 14 个必需 DOM 节点 |
| `style.css` | 去掉 `color-scheme` 暗底暗字风险，显式设置 `background`/`color`；加错误条样式 |

### B.3 先离线验证

```bash
cd offline
python fetch_demo_openalex.py --doi "10.48550/arXiv.1706.03762"
```

`demo.html` 双击可开。离线通即证明"抓取→构图→渲染"正常，问题在窗口初始化层。

### B.4 验证

1. 重装 xpi 并完全重启。
2. 打开窗口应见工具栏、筛选栏、SVG 画布、状态栏，画布中央提示"输入 DOI 或标题…"。
3. 若仍空白，读顶部红色错误条，或搜日志 `dialog boot failed`。
4. 填 DOI 生成，状态栏应从"解析种子…/拉取…/计算…"变为"完成：N 个节点，M 条边"。

<a id="c"></a>
## C. 点"生成图谱"没有任何反应

### C.1 触发链

```
视图菜单项 → main.js openGraph()
  → window.openDialog(dialogURI, args)
  → graph.xhtml 内联 boot
      → 校验 Zotero / Services
      → 按 scriptRoot 依次 loadSubScript 模块
      → ZoteroGraphUI.init(args) 绑定 buildBtn click
  → 点击 → ZoteroGraphUI.build()
      → Cache.init → 数据源 resolveSeed → loadNeighborhood
      → Identity.buildIndex → Similarity.buildGraph → render()
```

**任一环节在绑定 `buildBtn` 之前抛错，界面都表现为"点了没反应"。**

### C.2 历史根因：`registerChrome` 的注册根传错

Chrome registry 规则：`chrome://<pkg>/content/X` 映射到 `<注册根>/X`，provider 名 `content` **不会**再拼一层 `content/`。

| 代码里的 URL | 错误注册（根=rootURI） | 结果 |
|---|---|---|
| `chrome://zotero-graph/content/graph.xhtml` | `<rootURI>/graph.xhtml` | 文件不存在，弹窗打不开/空白 |
| `chrome://zotero-graph/modules/cache.js` | provider `modules` 未注册 | `loadSubScript` 抛错，init 中断，按钮未绑定 |

修复：注册根改为 `rootURI + 'content/'` 并加 `contentaccessible=yes`；`main.js` 始终传插件**文件根** `rootURI` 作 `scriptRoot`，chrome URL 只用于开窗；`openDialog` 加 `try/catch`，chrome 失败回退文件 URL；`graph.xhtml` 逐文件 `try/catch` 并在窗口内显示错误条。

### C.3 排查清单（按顺序）

| 检查 | 操作 | 通过标准 |
|---|---|---|
| 安装与启用 | 工具 → 插件 → 找 `Zotero Graph Links`，确认已启用，重启 | 插件可见且启用 |
| 版本匹配 | 帮助 → 关于 | 10.0.x 且 manifest 匹配 |
| 打包完整 | `unzip -l build/*.xpi` | 含 `content/graph.xhtml`、`modules/*.js`、`bootstrap.js` |
| 启动日志 | `zotero -ZoteroDebugText -purgecaches` | 有 `startup done`、`menu item added` |
| 菜单点击 | 点菜单后搜日志 | 有 `openGraph dialog=...`、`openDialog returned` |
| 弹窗初始化 | 看窗口 | 有 `dialog boot: init ok`、`init done, buildBtn bound` |
| 生成流程 | 点"生成图谱" | 依次 `build clicked` → `cache init ok` → `seed=` → `neighborhood candidates=` → `graph nodes=… edges=…` → `render done` |

### C.4 常见失败点

| 失败点 | 特征 | 处理 |
|---|---|---|
| 未真正启用 | 无 `startup` 日志、无菜单 | 重装 xpi 并完全重启 |
| 版本不匹配 | 插件显示不兼容/被禁用 | 只能用于 10.0.x，不要强载 |
| Chrome URL 错误 | 空白窗口或 boot 报模块加载失败 | 确认注册根为 `rootURI + 'content/'` |
| 模块加载失败 | `dialog boot failed: 加载 modules/... 失败` | 核对 xpi 完整性 |
| 数据源 429 | 状态栏"接口限流（429）" | 填 API Key 或切 `provider=openalex` |
| 候选为空 | "该文献没有可用的参考文献/施引文献" | 换文献或调大 `maxCandidates`；先看 [§E](#e) |
| 本地索引失败 | `Identity.buildIndex` 抛错 | 确认库可读、群组库权限正常 |
| 渲染异常 | `UI error:` | 查该日志与 DOM 节点缺失提示 |

<a id="d"></a>
## D. 点了有反应但画面不变、看不到状态文字

### D.1 两个独立问题叠加

| # | 问题 | 证据 |
|---|---|---|
| 1 | 网络层用浏览器 `fetch`。Zotero 弹窗是特权 chrome 文档，跨域/CSP 行为不可靠；且 S2 匿名请求实测持续 429 | `curl` 实测 S2 无 key 返回 429 |
| 2 | 所有进度与错误只写到最底部 `#status`，该栏在窗口视口外 | 截图无任何状态文字 |
| 3 | 只有一个数据源，S2 挂了没有退路 | — |

### D.2 修复

1. 网络层改用 `Zotero.HTTP.request`（特权 XHR，不走 CSP/CORS）；两个数据源模块都改；`successCodes:false` 自判状态，429/5xx 指数退避，`responseType:'json'` 并对字符串响应兜底解析。
2. 新增 `modules/openalex.js` 作默认源，接口与 S2 一致（`resolveSeed` / `loadNeighborhood`）。
3. `build()` 支持 provider 分派 + 自动回退 + 防重复点击。
4. 画布中央新增 `#canvasBanner`：每步进度与错误都写这里，成功隐藏，错误红底。
5. 设置面板加数据源下拉，`prefs.js` 默认 `openalex`。
6. 种子节点用数据源返回的真实元数据替换占位"种子文献"。

### D.3 验证

1. 重装并完全重启 → 打开窗口应立即显示"就绪 · 请在上方输入 DOI 或标题…"横幅。
2. 输入标题点生成，横幅依次显示"初始化缓存 → 解析种子 → 拉取引用与施引 → 建立本地索引 → 计算共引与耦合"，最后出图并隐藏横幅。
3. 失败时横幅红底给具体错误（如 HTTP 429），不再静默。

> OpenAlex 免 key 走共享 IP 配额；频繁生成可能 429，可在 openalex.org 申请免费 key。

<a id="e"></a>
## E. 栏目有引用/施引，右键生成却提示"没有可用的参考文献/施引文献"

**症状**：同一篇文献，右侧"引用与施引"已列出 34 条引用 + 20 条施引；右键"生成文献关联图谱…"报
`生成失败：该文献没有可用的参考文献/施引文献，无法构图`。

**根因**（数据管线两端各走一条路，只有图谱那条坏了）：

`openalex.js#loadRaw()` 产出的 `refPapers/citePapers` **已经是归一化对象**（字段 `paperId`/`title`/`externalIds`，
没有 OpenAlex 原始响应的 `id`/`display_name`/`authorships`），并且这份结构直接写进了缓存 `oa:raw:v2:<seedId>`。
而 `loadNeighborhood()` 里的 `add()` 又对它调了一次 `normalize()`：

```js
const n = this.normalize(paper, relation);        // paper.id 不存在 → shortId(undefined) = ''
if (!n.paperId || seen.has(n.paperId)) return;    // 每一条候选都在这里被丢掉
```

结果 `candidates` 恒为空 → `build()` 判空 → 报错。条目面板走的是 `loadRelations()`（只 `slim()`，不 normalize），
所以列表照常显示——这就是"提示与实际数据不一致"的来源。复现输出：

```
candidates = 0                    ← 图谱路径
references = 1  citations = 1     ← 数据本身是有的
panel references = 1  panel citations = 1
```

**修复**：

1. `normalize()` 做成**幂等**：入参已含 `paperId`/`externalIds` 时直接拷贝并保留 `_refs`；
2. 新增纯函数 `candidatesFromRaw(raw, maxCandidates)` 供 `loadNeighborhood()` 使用——只做"拷贝 + 打 `relation` 标记 + 算共引"，不再归一化；
3. 图谱窗口加本地兜底 `rawFromLocalRelations()`：网络侧拿不到邻域或候选为空时，用面板已存的记录构图，且**不回写**存储（避免用空结果覆盖已有记录）。代价是只有骨架边，没有文献间共引/耦合边。

**验证**（Zotero 10.0.6，同一篇文章）：

| 检查项 | 修复前 | 修复后 |
|---|---|---|
| `loadNeighborhood(seed).candidates` | 0 | **54**（refs 34 / cits 20） |
| 右键 → 生成图谱 | 报错"没有可用的参考文献/施引文献" | **`完成：55 个节点，220 条边。`** |
| 图谱窗口 DOM | 0 节点 | 55 个圆点 / 55 个标签 |

回归单测：`normalize is idempotent for already normalized papers`、`candidatesFromRaw keeps cached references and citations`、`graph can be built from locally saved relations when network has nothing`。

<a id="f"></a>
## F. 条目窗口栏目一片空白（有标题、无内容）

**根因：栏目 header/sidenav 的 FTL 只能写属性，不能写值。**

```ftl
# 错：l10n 引擎会把 collapsible-section 的 textContent 设成「引用与施引」
zotero-graph-refs-header = 引用与施引
    .label = 引用与施引

# 对
zotero-graph-refs-header =
    .label = 引用与施引
zotero-graph-refs-header-sidenav =
    .tooltiptext = 引用与施引
```

写成"值"形式时，`data-l10n-id` 落在 `collapsible-section` 上，翻译过程中 `textContent = <值>` 会把刚生成的 header 和 body **整体清空**。

症状极具迷惑性：hooks 全部被调用、`body.innerHTML` 有内容，但 `body.isConnected=false`、`parentNode=null`、`querySelector('[data-type="body"]')` 拿不到——界面一片空白。对照可用的第三方插件（如 zoteroreference）即可确认写法。

排查顺序：① 看 FTL 是否值形式；② 看 `body.isConnected`；③ 再看 `resolveBody()` 兜底是否命中。

<a id="g"></a>
## G. 暗色主题下文字几乎看不见

**根因：用了 Zotero 7 的设计令牌，Zotero 10 里已不存在，全部静默回退。**

| 不存在（禁用） | 真实存在（可用） |
|---|---|
| `--material-foreground` | `--fill-primary`（正文） |
| `--muted-foreground` | `--fill-secondary`（次要） |
| `--accent-purple` | `--tag-purple` |
| `--border` | `--material-border-quinary` |
| `--status-success` | `--accent-green` |
| `--material-background` | `--fill-quinary` / `--color-background` |

SVG 文字统一 `fill: currentColor`，继承面板前景色。图谱窗口是独立 `openDialog`，不继承主窗 `prefers-color-scheme`，必须自带 `--zg-*` 令牌并读外观偏好，见 [ADR-0004](adr/0004-self-contained-theme-tokens.md)。

判据：暗色下文字色接近 `#1a1a1a`、背景 `#1e1e20`，即命中了回退值。

<a id="h"></a>
## H. 离线 `demo.html` 有节点但一条连线都没有

**根因：数据缺 `id`。** 渲染器用 `byId = new Map(nodes.map(n => [n.id, n]))` 关联边两端，再 `.filter(e => e.a && e.b)` 丢弃找不到端点的边。Python 离线脚本生成的节点只有 `paperId`、没有 `id`，于是 `byId.get(edge.source)` 全返回 `undefined`，204 条边被全部过滤——**节点画得出，边一条都画不出**。

Zotero 插件本体不受影响：`similarity.js#buildGraph()` 已显式写入 `{ id: p.paperId }`。

修复：`fetch_demo_openalex.py` / `fetch_demo.py` 生成节点时补 `clean["id"] = clean["paperId"]`；已有 `graph-data.json` 就地补 `id` 并重新生成 `demo.html`。验证：`ids = {n['id']}`，204/204 条边两端均可解析。

<a id="i"></a>
## I. 日志关键字总表

全部日志前缀：`Zotero Graph Links: `。

| 关键字 | 含义 | 处理 |
|---|---|---|
| `startup begin, version=` | 生命周期开始 | 无此行 = 插件未加载 |
| `chrome://zotero-graph/ registered` | chrome 注册成功 | 失败见 [§B](#b)/[§C](#c) |
| `module load failed <path>` | 模块加载失败 | 核对 xpi 与路径 |
| `main.js load failed` | 入口脚本语法/路径错误 | `node --check main.js`，重打包 |
| `preferences pane registration failed` | 设置面板参数不兼容 | 已修：去掉非标准 `label` |
| `UI injection failed` / `addToWindow failed` | 菜单 DOM 被抢占或 API 缺失 | 已加特性检测；查冲突插件 |
| `openGraph dialog=` / `openDialog returned` | 打开窗口 | 无此行 = 菜单未绑定 |
| `dialog boot failed` | 弹窗引导中断 | 读窗口红色错误条 |
| `init done, buildBtn bound` | 按钮已绑定 | 无此行 = 上面某步抛错 |
| `build clicked` → `cache init ok` → `seed=` → `neighborhood candidates=` → `graph nodes=… edges=…` → `render done` | 生成链路 | 断在哪行就查哪层 |
| `Zotero Graph Links UI error:` | 渲染期异常 | 查该行堆栈 + DOM 节点缺失提示 |
| `refreshSection <paneID>: called=` | 主动刷新栏目 | `called=0` + 上一行 `no live hook` = 该栏从未 init 过 |
| `no refresh hook for` | `onInit` 没拿到 `refresh` | 宿主版本变化时先查钩子参数 |
| `shutdown done` | 卸载清理完成 | 有残留 DOM 时查 `removeFromAllWindows` |

<a id="j"></a>
## J. 「引用与施引」有数据，「关系图谱」仍说暂无关系数据

**症状**：上方列表已经列出 26 条引用 + 20 条施引，下方图谱还是空态（旧文案："暂无关系数据，请先在「引用与施引」点击获取"）。再点一次获取也没用。

**先确认数据在不在**：`<profile>/zotero-graph-relations.json` 里该条目键（`<libraryID>-<itemKey>`）存在、`counts` 与界面一致，就说明抓取和落盘都没问题，是**界面没跟上**。

**根因**：两个栏目是两次独立注册，各自只在 `mount` / `onItemChange` 时读一次 `Relations.get(item)`。抓取成功后 `refresh()` 只调 `paintReferences()` 重绘列表栏，没有任何路径通知图谱栏；两栏 token 互相独立（`_tokenRefs` / `_tokenNet`），所以列表栏的更新天然传不过去。

**30 秒判定**：切到旁边条目、再切回来，图谱出现 → 就是这一条（数据是对的，DOM 是旧的）。

**修复（`main.js` + `modules/item-pane.js`）**：

| 环节 | 做法 |
|---|---|
| 拿刷新入口 | `refresh` 只在 `onInit` 的 props 里下发（`itemPaneCustomSection.js#_handleInit`），其余钩子拿不到 → `trackSectionRefresh()` 存下来，按 `body` 去重（多窗口各一份实例） |
| 刷新别的栏 | `ZoteroGraph.refreshSection(paneID)` → 调该回调 → 宿主 `_forceRenderAll()` 清渲染标记后重跑 `onRender`/`onAsyncRender`；折叠态只置 pending，展开时补渲染 |
| 通知时机 | `refresh()` 落盘成功后 `notifyRelationsChanged(item)`；钩子拿不到时按 `item-pane-custom-section[data-pane="…-network"] [data-type="body"]` 直接重挂（兜底，不写存储） |
| 内存落后磁盘 | 图谱空态给「重新读取本地数据」→ `Relations.reload()` 强制重读（另一个窗口刚写过、或首次挂载读早了），不用重新联网 |
| 一眼看出不同步 | 两栏折叠摘要都用 `引用 N · 施引 M`，数字不一致 = 有一栏是旧数据 |

**回归单测**：`tests/pane-refresh.test.mjs`（`refreshSection` 调用/跳过已销毁实例/清空登记、`applySummary` 两栏文案一致、`notifyRelationsChanged` 优先官方钩子并保留兜底、`reload()` 读到另一窗口写入的记录）。

**不要做的事**：别用 `body.isConnected` 去判"栏目是否在显示"（折叠时会短暂为 false，见 [§F](#f)）；它只用来判断"这个 section 实例是不是已经销毁"，处置是**跳过刷新**而不是跳过渲染。

<a id="k"></a>
## K. 抓到的数据在重读/重启后全部丢失

**症状**：在条目面板对几篇文献分别点了「获取引用数据」，列表和图谱都出来了；切条目、点「重新读取本地数据」或重启 Zotero 之后，只剩最后一两篇，其余全没了。

**先看磁盘**（`<profile>/zotero-graph-relations.json`）：

| 观察 | 说明 |
|---|---|
| `items` 里只剩少数几个键，`updatedAt` 很新 | 被某个"内存里只有部分条目"的副本整文件覆盖了 → 本文这一条 |
| 文件时间戳停在上一次成功抓取，之后没更新 | 后续保存根本没落盘：看 `save failed` / `persisted=false` 日志 |
| 文件是完整 JSON 但某条目 `counts` 对不上界面 | 界面画的是返回值，不是磁盘内容 → 看 `persisted` |

另外还有一个极简审计日志 `<profile>/zotero-graph-relations.log`，每次启动读盘和每次写盘各一行（Windows 上 `-ZoteroDebugText` 抓不到文件，只能靠它）：

```
2026-12-11T14:50:51.459Z init items=1          # 启动预读：磁盘上有 1 篇
2026-12-11T15:02:10.118Z save ok items=3       # 写完一共 3 篇
2026-12-11T15:03:44.902Z save FAILED disk full # 写失败及原因
```

`init items=N` 的 N 比你预期少 → 文件早就被覆盖了；完全看不到 `init` 行 → 插件没加载或版本不对。

**根因**：`modules/relations.js` 被加载进**两个互不相干的全局**（0.1.2 及更早）：

- `bootstrap.js` → 插件作用域（条目面板用它）；
- `content/graph.xhtml` 的 boot 脚本 → `Services.scriptloader.loadSubScript(root + file, window)`，**每个图谱弹窗一份**。

两份各有自己的 `data` 和写队列，`init()` 只在各自首次调用时读一次盘，而 `save()` 是整文件覆盖写。于是经典交错：

```
面板 init 读到 {A}          弹窗 init 读到 {A}
面板 saveForItem(D)  → 写 {A,D}      ← 内存里没有 B/C
弹窗 saveForItem(B/C) → 写 {A,B,C,D}（弹窗先写的话）
面板再存一篇          → 写 {A,D,...}，B/C 被抹掉
```

面板从启动就 `init()` 完、之后再不读盘，所以它越早启动、丢得越多；重启后再看就是"全丢了"。

**修复**（`modules/relations.js`，0.1.2）：

| 环节 | 做法 |
|---|---|
| 写盘 | 改成「读盘 → 合并 → 原子写」：`_merge()` 同 key 取 `updatedAt` 更新的一条，旧副本覆盖不掉新数据 |
| 跨副本互斥 | 写队列挂在 `Zotero` 单例上（`_sync()`），插件作用域和弹窗拿到同一个队列，不会同时读改写 |
| 删除 | `removeForItem()` 写 `removed[key] = 时间戳`，合并时按时间戳压住旧副本，删掉的条目不会被复活 |
| 并发 init | `_initPromise` 合流，两次读盘不再互相冲掉结果；读盘失败时保留内存里已有的条目 |
| 跨副本可见 | 写完 `Services.obs` 广播 `zotero-graph:relations-changed`，其它副本标记失效并在后台重读 |
| 诚实报告 | `saveForItem()` 写完回读校验，返回值上挂不可枚举的 `persisted`；失败时界面显示"写入本地存储失败，重启后会丢失"，不再假装已保存 |

**验证**：`tests/relations-persist.test.mjs` —— 用同一个假磁盘 + 两个独立 vm context 模拟插件作用域与弹窗，覆盖跨实例合并、删除传播、写失败标记、并发 init、坏文件保留内存数据。

**已知边界**：合并写能处理同进程多副本；若同时开两个 Zotero 进程写同一 profile（极少见），原子写保证文件不损坏，但仍是后写者胜。`removed` 目前不自动清理，单条目一条记录，量级可忽略。

**根因已在 0.1.3 消除**：共享模块只由 `bootstrap.js` 加载一次，引用登记在 `Zotero.__zoteroGraph`，图谱窗口绑定同一批引用（[ADR-0007](adr/0007-single-instance-module-registry.md)）。上面那张表里的护栏**保留**，但它们不再是主防线——现在进程里根本不存在第二份 `relations`。判断是否真的单例：启动日志里 `core registry published, modules=8`，且 `zotero-graph-relations.log` 整个会话只出现一次 `init items=`。如果反复出现 `init` 行，说明还有第二条加载路径，按 [§L](#l) 排查。

<a id="l"></a>
## L. 面板抓 A、图谱窗口抓 B，关窗后 A 的数据消失 / 窗口提示「插件核心未登记」

**症状**：对条目 A 在面板里抓完引用数据，打开图谱窗口对条目 B 抓一次，关掉窗口回到面板，A 的列表和图谱空了（或重读后只剩 B）。0.1.2 报的就是这个。

> 与 [§K](#k) 的区别：§K 是"写盘互相覆盖"，看磁盘能看出少了条目；这一条是**内存视图分叉**——磁盘可能完全正确，但面板手里那份 `relations` 对象里没有窗口写的条目，窗口那份也没有面板写的，界面上看着就像"丢了"。

**根因（已修）**：插件作用域与每个图谱窗口的 `window` 是两个全局。旧代码在 `content/graph.xhtml` 的 boot 脚本里又把 `modules/*.js` `loadSubScript` 了一遍，同进程出现两份 `cache` / `relations`，各自的 `memory` / `data` / 写队列互不可见；写盘侧的合并只保证"文件里都有"，保证不了"面板立刻看得见"。

**0.1.3 的做法**（见 [ADR-0007](adr/0007-single-instance-module-registry.md)）：

| 环节 | 做法 |
|---|---|
| 加载 | `bootstrap.js` 加载 `modules/core-registry.js` + 全部共享模块，**只此一处** |
| 登记 | `ZoteroGraphCore.publish(Zotero, {cache, relations, …})` → `Zotero.__zoteroGraph` |
| 窗口 | `content/graph-boot.js`：`slot.core.bind(window, slot)` 挂上同一批引用，再只加载 `content/graph.js` |
| 缺失 | 缺槽位/缺模块 → 窗口 `#bootStatus` 显示「插件核心未登记…」或「模块缺失：xxx」，**不回退到逐个加载** |
| 清槽 | `shutdown` 先关窗再 `clear(Zotero.__zoteroGraph)`，禁用再启用拿到新对象 |

**排查顺序**：

1. 启动日志有没有 `core registry published, modules=8`？没有 → `modules/core-registry.js` 没加载或 `startup` 提前失败，看 `module load failed`。
2. 有 `missing=` → 对应模块加载失败，按路径查 `module load failed`。
3. 窗口横幅写「模块登记表版本不匹配」→ profile 里还是旧版 xpi 的 `graph-boot.js` 配新版 `bootstrap.js`（或反之），重装 xpi 并完全重启。
4. 仍然丢数据 → 看 `<profile>/zotero-graph-relations.log` 是否出现多次 `init items=`；多次说明还有别处 `loadSubScript` 了 `modules/*.js`，`grep -rn "loadSubScript" --include=*.js --include=*.xhtml .` 应当只剩 `bootstrap.js` 与 `content/graph-boot.js`（后者只加载 `content/graph.js`）。

**验证**：`tests/module-registry.test.mjs`（跨作用域同一引用、一侧写入另一侧零延迟可见、缺失报错、publish 覆盖、clear、NAMES 完整性）与 `tests/graph-boot.test.mjs`（只加载视图控制器、各失败分支文案）。

<a id="m"></a>
## M. 点「导出 CSV / 导出 SVG」没反应，或找不到文件

0.2.0 起导出**不弹对话框**，直接写 `<Zotero 数据目录>/export/`，文件名 `zotero-graph.svg` / `zotero-graph.csv`，重名自动加 `-2`、`-3`；成功后状态栏显示完整路径（如 `已导出：D:\Zotero\export\zotero-graph.svg`）。Windows 上数据目录默认是 `%USERPROFILE%\Zotero`。

**为什么不用系统对话框**（两条路都试过，都是真机实测）：

| 做法 | 结果 |
|---|---|
| `<a download>` + Blob URL | Zotero 的 chrome 窗口会吞掉：点击不报错、也没有文件；同一段代码在 Chrome 里正常 |
| `nsIFilePicker` + `Zotero.FilePicker`（`filePicker.mjs`） | 部分桌面会话里 `show()` 的 Promise 永远不 resolve，界面表现为「点了没反应」；**Zotero 自带的「文件 → 导出文献库」在这一样弹不出对话框**，所以不是插件用法问题 |

**排查顺序**：

1. 状态栏有没有 `导出失败：…`？有 → 按错误文本查（常见是目录不可写）。
2. 状态栏没变化 → 点击没落到按钮上（先确认窗口在前台；图谱窗口是主窗口的 owned window，主窗口一激活就会盖上来）。
3. 文件在但打不开 → 用浏览器直接拖入 SVG；导出件已内联样式与背景，不依赖 `style.css`。

**验证**：真机 0.2.0（2026-12-12）导出 108 节点 SVG 49496 字节、`<path>` 3 / `<circle>` 108 / `<text>` 108 / `<image>` 0，浏览器打开与屏幕一致；证据见 `docs/assets/verification/perf-session.txt`。

<a id="n"></a>
## N. 横幅「布局初始化失败：力导向引擎未加载：缺少 modules/d3-force.bundle.js…」/ d3 引擎相关问题

**症状**：打开图谱窗口或切到力导向时顶部出现「布局初始化失败：力导向引擎未加载：缺少 modules/d3-force.bundle.js（请重装插件或检查打包清单）」，画布被清空；或单测/bench 报 `available()===false`。

**原因**：`bootstrap.js` 在 `modules/force-layout.js` 之前加载 `modules/d3-force.bundle.js`（经典 IIFE，挂全局 `ZoteroGraphD3Force`）。缺 bundle、加载顺序反了、或打包清单漏了 `modules/` 下的新文件，适配层就会拒绝工作——**不静默降级**，一定有横幅。

**排查顺序**：

1. `unzip -l build/zotero-graph-<version>.xpi | grep d3-force`：应有 `modules/d3-force.bundle.js` 与 `modules/d3-force.LICENSE.txt`。没有 → `scripts/build.py` 的 INCLUDE 没覆盖 `modules/`，重新打包。
2. 启动日志搜 `module load failed modules/d3-force.bundle.js`。有 → xpi 损坏或脚本语法错误；开发机可 `node --check modules/d3-force.bundle.js`。
3. 窗口里在「工具 → 开发者 → 执行 JavaScript」跑 `Zotero.__zoteroGraph.modules.force.available()`，应为 `true`；为 `false` 则 bundle 没加载到插件作用域。
4. 单测/bench 的 vm 上下文要补 `Float64Array`、`setTimeout/clearTimeout/setInterval/clearInterval`、`performance` 桩，并先加载 bundle 再加载适配层（见 `tests/layout-modes.test.mjs#load`、`bench/run-overview.mjs`）。
5. 开发模式（源码目录加载）不会跑 `npm run vendor:d3`，但 bundle 已提交在仓库；若 `git status` 显示它被删除，恢复它。

**验证**：真机 0.5.0（2026-12-15，Zotero 10.0.8）重启后 `modules` 11 项、`missing: []`、`force.ENGINE='d3-force@3.0.1'`、`available()=true`；全库总览 154 节点 168 轮收敛，无横幅（`docs/assets/verification/d3-force-session.txt`）。

<a id="o"></a>
## O. 云端同步：开关打不开 / 一直待上传 / 校验失败提示 / WebDAV 文件同步卡住

### O.1 先分清两条同步通道，别被全局同步状态误导

| 通道 | 传什么 | 和插件的关系 |
|---|---|---|
| **数据同步**（Zotero 账号服务器） | 条目、笔记、分类及其删除状态 | 插件同步笔记走这条：在个人文库专用分类里新建 `ZGL 同步数据 · …` 笔记/墓碑，交给 Zotero 保存后的自动数据同步 |
| **文件同步**（WebDAV / Zotero Storage 附件） | PDF 等附件文件 | **与插件无关**：插件不建附件、不调用文件同步 |

本机验证（`docs/specs/cloud-sync.md` §4.3）见过 **WebDAV 文件同步故障会卡住 `Zotero.Sync.Runner` 串行队列**，Zotero 底部同步提示可能一直转圈或报错，但同步笔记的数据同步其实已完成。因此插件**不调用 `Zotero.Sync.Runner.sync()`**，写路径只保存对象；**判断插件同步成功与否，看条目/同步笔记，而不是看全局同步图标或 Runner**。

### O.2 按顺序自查

1. **设置页**：Zotero 设置 → Zotero Graph Links →「云端同步（实验性）」状态行：未启用 / 已开启·空闲 / 正在上传同步笔记… / 同步出错（自动重试中显示「同步出错，正在自动重试（第 N 次）」）/ 同步出错，带「本地 N 条 · 已上传 N 条 · 已移除 N 条 · 待上传 N 条」、上次同步时间、同步分类名、警告/错误与进度条；「立即同步」只跑插件自己的扫描/合并/补传队列（不等 Runner）。
2. **看专用分类**：在「我的文库」找到「Zotero Graph Links · 同步数据（请勿删除）」，里面应有 `ZGL 同步数据 · u:<userID>:<itemKey> · i/n` 笔记（删除过的条目只有 `ZGL 同步数据 · 已移除 · …` 墓碑）。笔记的修改时间/是否进入回收站比全局同步图标更可靠。
3. **看条目层面**：条目面板页脚只读行显示「云端同步：此条已上传 / 此条待上传」；或在「工具 → 开发者 → 执行 JavaScript」里：
   - `Zotero.__zoteroGraph.modules.sync.getEntryStatus('1-<itemKey>')` → `synced / pending / none / unsupported / disabled`；
   - `Zotero.__zoteroGraph.modules.sync.getStatus()` → 状态行同款快照（`localEntries/syncedEntries/tombstoneEntries/pendingUpload/lastSyncAt/lastError/retryAttempt/nextRetryAt`）。
4. **看状态文件**：`<ProfD>/zotero-graph-sync-state.json` 的 `entries["u:<userID>:<itemKey>"]`（`rev/sha/deviceId/total/noteIDs/noteKeys`）、`tombstones`、`lastSyncAt/lastScanAt/lastError`；`noteKeys` 对应的笔记应仍在分类里存活。

### O.3 常见症状

| 症状 | 原因 / 处理 |
|---|---|
| 勾选开关后回弹并提示「未登录 Zotero 账号…」 | 当前未登录 Zotero 账号。先在 Zotero 设置登录并启用**数据同步**；插件不存账号密码，只借 Zotero 已登录的账号与个人文库。 |
| 提示「无法定位 Zotero 个人文库，云端同步未启动」 | `Zotero.Libraries.userLibraryID` 取不到；重开 Zotero 后重试，仍失败查启动日志 `module load failed`。 |
| 提示「Zotero 账号已更换（原 …，当前 …）…」 | 状态文件的 `userID` 与当前登录账号不一致，插件拒绝混写并回滚开关。确认要用新账号同步后：停用、删除旧专用分类与 `zotero-graph-sync-state.json`，再用新账号重新开启（会重新全量上传）。 |
| 状态行停在「等待上传 / 待上传 N 条」或进度条不动 | ① 确认开关仍勾选；② 点「立即同步」看是否重试成功；③ 看 `lastError`/日志 `Zotero Graph Links Sync: error`；④ 同步笔记已保存但 Zotero 数据同步较慢/失败时，状态行仍显示已上传——「已上传」指写入本机文库并交给 Zotero；真正跨设备到达看另一台设备的同步分类笔记与扫描结果。**若全局显示文件同步（WebDAV）报错或卡住，不需要等它**：它不影响数据同步，插件也不等 Runner。 |
| 状态行显示「同步出错，正在自动重试（第 N 次）」 | 写笔记/落盘/合并/分类操作等临时失败会自动重试：间隔 5s → 10s → 20s → 40s → 60s（第 5 次后退避封顶 60s），最多 5 次。期间「待上传 N 条」保留未完成部分（已成功的不重复写）；等它自己恢复成「空闲」即可，也可以点「立即同步」提前重跑。若一直恢复不了，看 `lastError` 与同步分类是否被删/满/被其他程序占用；账号未登录/账号更换/文库定位失败/模块未加载这类错误**不会**自动重试（重试无意义），按对应行处理。 |
| 重试 5 次后仍显示「同步出错」且不再自动重试 | 退避次数已耗尽（`retryAttempt = 5`、`nextRetryAt = 0`），避免无限打扰。修好根因（网络/磁盘/账号/分类）后点「立即同步」，或让下一条本地改动/Notifier 事件再触发一轮；成功后 `retryAttempt/nextRetryAt` 归零、错误文案清空。停用再启用、退出重启也会清零重试计数。 |
| 一批多条上传时中途失败，部分条目没写进去 | 每轮上传逐条落盘状态，失败轮 `pendingUpload` 只保留未成功的条目数（如 2 条里第 2 条失败则 `pendingUpload = 1`），已成功的条目不会在重试时重复写；自动重试或手动「立即同步」会按重新扫描的计划只补剩余条目。 |
| 状态行出现「⚠ 有 N 条同步笔记校验失败，已忽略（可能是同步笔记被手工编辑过）」 | 分类里有同步笔记正文被手工改过/损坏，`decodeEntry` 校验和不匹配。插件**不覆盖、不删除**这些笔记，只在清理旧修订时跳过它们。处理：在本机或另一台健康设备确认该条目有正常修订；直接损坏笔记移入回收站，再点「立即同步」——若本地仍有该条目，`missing-notes`/`changed` 会补写一版规范修订；若本地也已无有效条目，让健康设备修改/重传一次。**不要手工改笔记正文**。 |
| 专用分类被删、改名或清空 | `ensureCollection` 先按状态里的 `collectionKey` 找（改名也能找回），再按分类名找存活分类，都没有则新建；状态原本有分类却找不到时返回 `recreated=true`，上传计划把本地 `relations` 全部重写（`missing-notes`/`new`），墓碑也会保留防旧数据复活。若分类在回收站，先从回收站恢复或让它新建后跑一轮。 |
| 另一台设备的改动很久才出现 | 远端笔记到达后由 `Zotero.Notifier` 防抖 800ms 自动拉取；确认两台设备登录同一 Zotero 账号且都开启数据同步；在本机点「立即同步」可强制扫描合并。仅开启同步设置但从未上传过的设备，首次会全量上传本地已有条目。 |
| 关闭开关后担心数据被删 | 关闭只停写、退订观察者，专用分类与同步笔记原样保留；彻底移除见 O.4。 |
| 群组库条目没有同步 | v1 只同步个人文库（`u:<userID>:<itemKey>`），群组库条目跳过（`unsupported`）；这是已知边界，见 `docs/specs/cloud-sync.md`。 |

### O.4 彻底移除 / 重置

1. 设置页取消勾选「启用云端同步」（或 Run JS `Zotero.__zoteroGraph.modules.sync.disable()`）。
2. 删除个人文库里的专用分类「Zotero Graph Links · 同步数据（请勿删除）」（先清空/移入回收站，旧修订笔记会被一起清理）。
3. 删除 `<ProfD>/zotero-graph-sync-state.json`（下次开启会生成新 `deviceId` 并重新全量上传）。
4. 本地 `zotero-graph-relations.json` 全程不被同步层改写格式，只是远端合并会更新其中的条目/墓碑；备份该文件即可回退。

### O.5 日志关键字

- 插件 debug 前缀：`Zotero Graph Links Sync:`（编排/错误/校验警告）、`Zotero Graph Links SyncStore:`（状态文件/分类/清理笔记失败）、`Zotero Graph Links:`（关系落盘）。
- 关键串：`sync error`、`retry #`（安排第 N 次自动重试及延迟）、`retry exhausted after`（退避次数耗尽）、`merge failed for`、`trash stale after`、`registerObserver failed`、`合并远端改动后写入本地失败`、`校验失败`、`账号已更换`。
- 通知主题：`zotero-graph:sync-status`（状态变化）、`zotero-graph:relations-changed`（合并落盘后其它副本重读）。

**验证参考**：单测 `tests/sync-{format,merge,store,orchestrator,exclusion,dual-device,retry,fault-injection}.test.mjs`；真机单设备链路 `docs/assets/verification/cloud-sync-phase3/`；真机双设备实测（A 为插件本体，B 用生产模块模拟，共用同步分类）`docs/assets/verification/cloud-sync-phase4/`（含 `zg-phase4-dual.json` 7 轮 57 项检查与设置页截图）；阶段 5 真机故障注入（篡改笔记/未知笔记/分类进回收站/临时写入失败退避重试）`docs/assets/verification/cloud-sync-phase5/`（`real-machine-phase5-faults.json` 48 项检查、`real-machine-phase5-cleanup.json`、`perf-667-and-2001.json`）。

