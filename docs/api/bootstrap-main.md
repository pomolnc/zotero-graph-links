# 入口层：`bootstrap.js` / `main.js`

## `bootstrap.js`

Zotero 生命周期入口，无导出对象，只有约定的全局函数。

| 函数 | 触发 | 职责 |
|---|---|---|
| `install(data, reason)` | 安装 | 空实现（无需迁移） |
| `startup({id, version, rootURI}, reason)` | 启用 | 注册设置面板 → `registerChrome` → 预加载 `modules/*` → 加载 `main.js` → `ZoteroGraph.init` → `addToAllWindows` → `registerItemPanes` |
| `shutdown(data, reason)` | 禁用/卸载 | `ZoteroGraph.shutdownSync()`（退订同步观察者）→ `ZoteroGraph.shutdownAutoFetch()`（退订自动抓取观察者）→ `unregisterItemPanes` → `removeFromAllWindows` → 关闭所有 `zotero-graph-window` → `chromeHandle.destruct()` |
| `uninstall(data, reason)` | 卸载 | 删除 `extensions.zotero-graph.` 偏好分支 |
| `onMainWindowLoad({window})` | 新主窗 | `ZoteroGraph.addToWindow(window)` |
| `onMainWindowUnload({window})` | 主窗关闭 | `ZoteroGraph.removeFromWindow(window)` |
| `log(msg)` | 内部 | `Zotero.debug('Zotero Graph Links: ' + msg)` |

关键约束：

- `registerChrome(manifestURI, [['content','zotero-graph', rootURI + 'content/', 'contentaccessible=yes']])` —— 第 3 项是 **provider 根**，所以 `chrome://zotero-graph/content/graph.xhtml` 映射到 `rootURI + 'content/graph.xhtml'`。传 `rootURI` 会导致弹窗打不开。
- 预加载列表必须覆盖条目面板与同步用到的模块（`cache/identity/relations/openalex/similarity/item-pane/sync-format/sync-merge/sync-store/sync`）；漏一个 → 主窗口里 `ZoteroGraphXxx is not defined`。
- 每个步骤独立 `try/catch`，任何一步失败只记日志、不中断后续（否则一个面板注册失败会连带菜单消失）。

## `main.js` — `ZoteroGraph`

| 成员 | 说明 |
|---|---|
| `init({id, version, rootURI, chromeRegistered})` | 存元数据，初始化 `addedElementIDs` / `_menuHandlers` |
| `getPref(name, fallback)` | 读 `extensions.zotero-graph.<name>`，异常回退 |
| `addToWindow(window)` | 注入视图菜单项、条目右键菜单项，挂 `popupshowing` 监听 |
| `addToAllWindows()` / `removeFromAllWindows()` | 遍历 `Services.wm` 主窗 |
| `removeFromWindow(window)` | 按记录 id 精确移除菜单节点与监听 |
| `getSelectedRegularItems(window)` | 过滤掉笔记/附件，返回常规条目数组 |
| `addItemMenuItem(window)` | 往 `#zotero-itemmenu` 追加 `menuseparator` + `menuitem`（`id=zotero-graph-itemmenu-item` / `-sep`） |
| `syncItemMenuItem(window)` | **每次弹出重算**：0 条 → `hidden+disabled`；1 条 → "生成文献关联图谱…"；N 条 → "…（已选 N 篇）…" |
| `openGraphForSelection(window)` | 取选中项 → `openGraph(window, {items, autoBuild:true})` |
| `registerItemPanes()` | 注册 `zotero-graph-references`、`zotero-graph-network` 两个 section，`onRender` 调 `ZoteroGraphItemPane.mountReferences/mountNetwork` |
| `unregisterItemPanes()` | 逐个 `unregisterSection`，清 `_paneKeys` |
| `openGraph(window, {items, autoBuild})` | 优先 `openDialog('chrome://zotero-graph/content/graph.xhtml', ..., args)`；chrome 失败回退文件 URL；`args` 含 `itemIDs`、`autoBuild`、`scriptRoot=rootURI` |
| `initSync()` / `shutdownSync()` | `init` 末尾调用 `ZoteroGraphSync.init({autoStart:true})`（默认关闭，只读偏好并在开启时启动）；`shutdown` 时退订观察者与定时器 |
| `initAutoFetch()` / `shutdownAutoFetch()` | `init` 末尾调用 `ZoteroGraphAutoFetch.init()` 注册 `item` 观察者（开关 `autoFetchOnNewItem` 实时读取，默认关闭）；`shutdown` 时注销观察者并清定时器/队列 |

两个入口的差异（必须保留）：

| 入口 | `autoBuild` | 行为 |
|---|---|---|
| 条目右键菜单 | `true` | 窗口打开即自动开跑 |
| 视图菜单 | `false` | 只预填种子，等用户点"生成图谱" |

`syncItemMenuItem` 不缓存状态：Zotero 的 `popupshowing` 在每次打开时都会触发，缓存会拿到上一次的选中项。
