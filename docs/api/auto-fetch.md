# auto-fetch.js — 新建条目自动获取引用 / 被引数据

`modules/auto-fetch.js` 导出全局对象 `ZoteroGraphAutoFetch`（可选功能，不在 `PANEL_REQUIRED` / `WINDOW_REQUIRED` 里，缺失不影响窗口与面板）。

## 开关与默认值

| 项 | 值 |
|---|---|
| 偏好键 | `extensions.zotero-graph.autoFetchOnNewItem` |
| 默认值 | `false`（`prefs.js` 显式注册；偏好缺失/读取出错一律按关闭处理，不联网） |
| 设置页控件 | `content/preferences.xhtml`「自动获取」分组：`<html:input id="zg-auto-fetch" type="checkbox" preference="extensions.zotero-graph.autoFetchOnNewItem"/>`，由 Zotero 设置页的 `preference` 绑定自动读写并持久化，重启后保持 |
| 生效时机 | Notifier 事件发生时实时读偏好，设置页切换后无需重启；关闭时立即清空待抓队列与待补全表 |

## 行为

- 监听 `Zotero.Notifier` 的 `item` 事件（观察者 id `zotero-graph-auto-fetch`，由 `main.js#initAutoFetch` 在 `ZoteroGraph.init` 时注册，`shutdown` 时经 `ZoteroGraph.shutdownAutoFetch` 注销）。
- **add 事件**：新建条目进队列，延迟 `DELAY_MS`（1200ms）后经 `drain()` 顺序处理（一次只抓一篇，避免并发打爆数据源）。
- **modify 事件**：只跟进待补全表里的条目——刚建出来还没填标题/DOI 的空条目先不抓，等用户补全并保存触发 `modify` 时再入队；补全后仍抓取失败（如网络错误）则移出待补全表，不因后续编辑反复请求。
- 每条处理（`process(id)`）依次过滤：条目存在 → `isRegularItem()`（跳过笔记/附件/批注）→ 未删除 → 非信息流条目 → 本地还没有引用记录 → 有 DOI 或标题；然后复用 `ZoteroGraphItemPane.fetchRelations(item)` 拉取并落盘，成功后调用 `notifyRelationsChanged(item)` 刷新图谱栏、`ZoteroGraph.refreshSection('zotero-graph-references')` 刷新引用栏。
- 失败只写 `Zotero.debug` 日志（`Zotero Graph AutoFetch: ...`），不重试、不弹窗，不影响新建条目本身与队列中后续条目。

## 防刷数据源的护栏

| 常量 | 值 | 含义 |
|---|---|---|
| `BATCH_LIMIT` | 5 | 同一批新增超过 5 条，或 `BURST_WINDOW_MS` 内累计新增超过 5 条（批量导入 / 短时间连续新建），整批跳过、清空待抓队列 |
| `BURST_WINDOW_MS` | 5000 | 突发判定窗口（毫秒） |
| `PENDING_TTL_MS` | 600000 | 空条目留在待补全表的最长时间（10 分钟），超时后不再跟进它的 `modify` |
| `DELAY_MS` | 1200 | 新建后到开始抓取的延迟（毫秒）；`init({ delayMs })` 可覆盖（单测用） |

## API

| 方法 | 说明 |
|---|---|
| `init(opts?)` | 注册 `item` 观察者（重复调用幂等）；返回是否已注册。`opts.delayMs` 可覆盖延迟 |
| `shutdown()` | 清除定时器、待抓队列、待补全表、突发记录，并注销观察者 |
| `isEnabled()` | 读偏好，缺失/异常返回 `false` |
| `onNotify(event, type, ids)` | Notifier 回调（只做顺序分派）：开关关闭清空队列与待补全表 → `_validIds` 归一化 id → `_prunePending` 清过期待补全 → `modify` 走 `_resumePending`、`add` 走 `_enqueueNew` |
| `drain()` | 顺序处理队列；处理中开关被关掉则清空剩余队列；队列非空时再排一次定时器 |
| `process(id)` | 处理单条：`_getItem` → `_skipItem`（普通条目/未删除/非信息流）→ `_hasRelations` → `_canFetch` → `hasQuery` → `fetchRelations` → `_refreshPanes`；返回是否真的抓取 |
| `hasQuery(item)` | 是否有可检索的 DOI 或标题 |
| `now()` | 时间戳（单测可覆写） |

内部拆分（2026-12-29 重构，不对外）：`_validIds` / `_resumePending` / `_isBurst` / `_enqueueNew`（通知侧）；`_getItem` / `_skipItem` / `_hasRelations` / `_canFetch` / `_refreshPanes`（处理侧）。

## 测试

`tests/auto-fetch.test.mjs`（15 条）：默认关闭不抓、设置页绑定与默认值、延迟触发/拉取/双栏刷新、普通条目筛选、事件过滤、批量与短时突发跳过（含窗口过后恢复）、空条目补全标题后触发与 TTL、关闭开关清队列与待补全表、抓取失败隔离、初始化/注销生命周期；id 归一化（非正整数忽略/单值接受/重复不排队）、modify 边界（空条目保留待补全/条目已删清标记/非待补全忽略）、`process` 对不存在条目返回 false 且不刷新。
