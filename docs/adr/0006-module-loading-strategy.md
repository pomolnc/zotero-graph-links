# ADR-0006：`bootstrap.js` 预加载模块 + 弹窗内二次 `loadSubScript`

- 状态：已被 [ADR-0007](0007-single-instance-module-registry.md) 取代（2026-12-12）
- 相关：`bootstrap.js#startup`、`content/graph.xhtml` 的 boot 脚本

> 保留本文是为了留下「为什么当初会重复加载」的来路。它描述的「两处都加载」正是双实例的源头，不要照此实现。

## 背景

代码要在两个完全不同的执行环境里跑：

1. 主窗口进程：条目面板的 `onRender` 回调，属于插件作用域；
2. 独立 chrome 弹窗：`graph.xhtml` 的脚本作用域，**看不到主窗全局**。

初版只在弹窗里 `loadSubScript` 模块，结果条目面板报 `ZoteroGraphItemPane is not defined`；后来只在 bootstrap 预加载，弹窗里又拿不到。

## 决策

**两处都加载，各自独立**：

```text
bootstrap.startup()
  └─ loadSubScript(modules/cache, identity, relations, openalex, similarity, item-pane)
  └─ loadSubScript(main.js) → ZoteroGraph.init / addToAllWindows / registerItemPanes

graph.xhtml boot
  └─ 校验 Zotero / Services
  └─ loadSubScript(scriptRoot + modules/*)   // 逐文件 try/catch
  └─ ZoteroGraphUI.init(args)
```

- 预加载列表只含**主窗需要**的模块（`item-pane` 及其依赖）；`semantic-scholar.js` 只在弹窗按需加载，避免主窗无谓载入。
- 弹窗按 `args.scriptRoot`（插件**文件根** `rootURI`）加载，不用 chrome URL 加载模块——`chrome://` 只用于打开窗口。
- 每步独立 `try/catch`，失败写到窗口内可见错误条（`#bootStatus`）而不是静默。

## 后果

- 新增模块要**改两处**（bootstrap 数组 + xhtml boot 列表），漏一处就在某个入口报 `undefined`。已写入 `docs/api/README.md` 的新增模块三步。
- 两个作用域各有一份模块实例（各自的 `Set`、缓存对象），**不要跨窗口传对象引用**；传 ID 与纯数据。
- 弹窗重复加载带来少量内存开销，可接受（窗口通常只开一个）。
