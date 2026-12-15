# 兼容性、权限与版本适配

## 1. 宿主矩阵

| 项 | 要求 / 处理 |
|---|---|
| Zotero 版本 | 仅声明支持 `10.0.*`：`strict_min_version=10.0`，`strict_max_version=10.0.*`。发布版会执行上限检查，禁止写 `99.*` 或缺失上限 |
| Mozilla 平台 | Zotero 10 与 9 同为 Firefox 140 ESR；无平台层适配差异 |
| 清单格式 | `manifest_version: 2`，bootstrapped 插件（非 overlay） |
| 已验证组合 | Zotero **10.0.8** + Windows 11（0.5.0 真机验证，记录见 `assets/verification/d3-force-session.txt`） |
| 未验证组合 | macOS / Linux 桌面、群组库写入、Zotero 9 及以下 |

## 2. Zotero 10 API 适配

| API / 行为 | 变更 | 本插件的处理 |
|---|---|---|
| 多选集合 | `getSelectedCollection()` / `getSelectedLibraryID()` 等单数 getter 在多选时抛错 | 书单范围统一用复数的 `getSelectedLibraryIDs()`；总览取选中分类（`main.js#resolveCollection`）在 Zotero 10 优先调用 `getSelectedCollections()`（返回数组），旧名仅作兜底。**不要直接调单数 getter**：即使被 try/catch 兜住，宿主也会往控制台记一条 `called … which was removed` |
| 单数 collection getter | Zotero 10 已移除 `ZoteroPane.getSelectedCollection()` | 0.5.0 已改为 `getSelectedCollections()`；`getSelectedLibraryID()` 等同类不调用 |
| 列表视图 | `ItemTree#collectionTreeRow` 已移除 | 不使用 |
| 高级检索 | `advancedSearch.xhtml` 已移除 | 不使用 |
| Search API | `addCondition()` 移除 `required` 参数 | 插件不调用 `Zotero.Search`；扩展时不要用该参数 |
| 本地化 | FTL 源合并 + locale 回退 | 同时提供 `en-US` 与 `zh-CN`，菜单项用 `data-l10n-id` 注入 |
| 数据库 | 启用 WAL | 不读 `zotero.sqlite`，一律走 `Zotero.Items` API |
| Cookie | `Zotero.CookieSandbox` 已移除 | 用 `Zotero.HTTP.request` + `x-api-key`，不依赖 CookieSandbox |
| 菜单 | `MenuManager` 上下文里 `collectionTreeRow` 可能抛错 | 手动注入菜单并记录 id，shutdown 时按 id 精确移除 |
| 撤销 | 导入未使用 `saveTx({undoAction})` | 如需纳入撤销栈，需注册 FTL 消息 ID 后传入 `undoAction` |
| 条目面板 | `Zotero.ItemPaneManager.registerSection` 新增 API | 用 `paneID` + `header{l10nID}` + `onRender`（同步）+ `onAsyncRender` |
| 设计令牌 | Zotero 7 的 `--material-foreground` / `--muted-foreground` / `--accent-purple` / `--border` / `--status-success` 已不存在 | 只用 `--fill-primary/secondary/quinary`、`--material-border-quinary`、`--accent-*`、`--tag-purple`、`--color-background`；图谱窗口另带 `--zg-*` 令牌 |

完整的"Zotero 10 不存在的令牌清单"与症状见 [`troubleshooting.md`](troubleshooting.md#g)。

## 3. 权限与数据边界

| 项 | 说明 |
|---|---|
| 代码权限 | 插件拥有 Zotero 内部 JS API 完全访问权限 |
| 库写入 | 只读库元数据；写入仅发生在用户确认"导入 Zotero"后 |
| 群组库 | 写入受该群组成员权限约束 |
| 外部请求 | 仅发送：种子 DOI / 标题、扩展出的 paperId / OpenAlex ID。不上传整个库、笔记或附件 |
| 入站流量 | 只访问 `api.openalex.org`、`api.semanticscholar.org`（用户可在 hosts/代理层拦截） |
| 本地文件 | 只写 `<ProfD>/zotero-graph-relations.json` 与缓存 JSON |

## 4. 发布约束

1. `manifest.json`、`package.json`、`update.json` 三处版本号同步。
2. `manifest.json` 的 `strict_max_version` 与 `update.json` 中每条的 `strict_max_version` 必须一致为 `10.0.*`。
3. 发布前替换占位 URL：`homepage_url`、`update_url`、`update_link`。
4. `scripts/build.py` 的 `INCLUDE` 列表决定打包内容；新增顶层目录必须同步加入，否则安装后缺文件。
5. 打包后核对条目数：`unzip -l build/zotero-graph-<version>.xpi`，应包含 `bootstrap.js`、`main.js`、`content/graph.xhtml`、`modules/*.js`、`locale/*`。

## 5. 真机验证基线（Zotero 10.0.6 / Windows 11）

| 检查项 | 结果 |
|---|---|
| 右键菜单注入 | `zotero-graph-itemmenu-item` / `-sep` 存在；单条 `生成文献关联图谱…`；多选带"（已选 N 篇）" |
| 栏目注册 | `paneKeys=[zotero-graph@example.com-zotero-graph-references, …-network]`，`data-pane` 在 DOM 中 |
| 栏目渲染 | 两栏 body `isConnected=true`；引用栏 30 行/2 组；关系栏 1 个 SVG、25 节点、24 连线 |
| 接口抓取 | 条目面板"获取引用数据" 7s 返回 `引用 48 条 · 施引 0 条` |
| 落盘 | `zotero-graph-relations.json` 13,953 字节，记录含 `type/relation/direction/label` 与本地匹配结果 |
| 构图 | 单测 12/12；同一篇文献候选 54 条 → `完成：55 个节点，220 条边` |
| 主题 | 偏好 2/1/0 三态切换，`data-theme` dark→light→dark，`bodyBg` `rgb(30,30,32)`↔`rgb(255,255,255)` |

截图留证：[`assets/verification/`](assets/verification/README.md)（右键菜单、图谱窗口、两栏目、深色主题）。

宿主升级（如 10.1 / 11）后按 [`specs/acceptance-checklist.md`](specs/acceptance-checklist.md) 重跑一遍，重点回归：条目面板渲染、右键菜单位置、设计令牌、`registerChrome` 行为。
