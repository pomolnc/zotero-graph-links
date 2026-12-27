# `ZoteroGraphCore`（`modules/core-registry.js`）

进程级模块登记表。作用只有一个：**让同一进程内的同名模块只有一个对象**。

## 为什么需要它

条目面板跑在插件作用域，图谱窗口跑在自己的 `window`，两者是不同的全局。以前两边各自 `loadSubScript` 一遍 `modules/*.js`，于是 `ZoteroGraphCache.memory`、`ZoteroGraphRelations.data` 各有两份，互不可见。现场症状是"先抓的条目数据在别处操作后就没了"。

本模块把模块对象挂到 `Zotero` 单例上的一个槽位，窗口只绑定引用。详见 [ADR-0007](../adr/0007-single-instance-module-registry.md)。

## 无状态契约

`ZoteroGraphCore` 本身**不持有任何数据**，所有状态都在 `Zotero[SLOT]` 里。因此它被多个作用域各加载一份也不会产生"第二份真相"——这是它和 `cache.js` / `relations.js` 的本质区别。

**不要**给它加实例字段（缓存、数组、计数器）。要用状态就放槽位里。

## 常量

| 名称 | 值 | 说明 |
|---|---|---|
| `SLOT` | `'__zoteroGraph'` | 挂在 `Zotero` 上的键名，带命名空间避免抢注 |
| `VERSION` | `2` | 槽位结构版本；窗口会检查槽位里有没有 `core.bind` |
| `NAMES` | 逻辑名 → 全局名 | `cache/identity/relations/similarity/semanticScholar/openalex/layout/itemPane/syncFormat/syncMerge/syncStore/sync` |
| `PANEL_REQUIRED` | 6 项 | 面板真正依赖的模块（含 `layout`、`itemPane`） |
| `WINDOW_REQUIRED` | 6 项 | 窗口真正依赖的模块（含 `semanticScholar`，不含面板专属） |

新增模块时必须同时改 `NAMES` 与 `bootstrap.js#publish` 的 map，否则启动日志的 `missing=` 会列出它。

## API

| 签名 | 行为 |
|---|---|
| `publish(root, map)` | 把 `map` 里的模块登记进 `root[SLOT]`。**覆盖写**（禁用再启用要拿新对象，不能 `\|\|=`）。返回槽位；`missing` 列出没传或传了 null 的项 |
| `read(root)` | 返回槽位（含 `modules/missing/names/core`），没有则 `null` |
| `bind(scope, slot, options)` | 把槽位里的引用挂到 `scope`（窗口的 `window`）。`options.required` 默认 `WINDOW_REQUIRED`；缺核心或缺必需项 → **抛 `Error`**，信息里点名缺了谁。返回 `{ bound, slot }` |
| `clear(root)` | 删除槽位。`shutdown` 关窗之后调用 |

`publish` 的 `map` 必须由调用方**显式传裸名**：

```js
ZoteroGraphCore.publish(Zotero, {
  cache: typeof ZoteroGraphCache !== 'undefined' ? ZoteroGraphCache : null,
  ...
});
```

不要改成"传一个作用域对象、由 registry 自己按名字取"：`bootstrap.js` 里没有可靠的沙箱全局引用（顶层 `this` 不保证指向它），反射取值在 Zotero 的不同启动路径下会静默拿到 `undefined`。

## 失败语义

| 情况 | 表现 |
|---|---|
| 槽位不存在 | 窗口 `#bootStatus` 显示「插件核心未登记（Zotero.__zoteroGraph 缺失），请完全重启 Zotero」 |
| 槽位是旧版本（无 `core.bind`） | 显示「模块登记表版本不匹配……请重装插件后完全重启 Zotero」 |
| 缺某个必需模块 | 显示「模块缺失：cache（插件启动时未加载，请重装插件或重启 Zotero）」 |

**任何情况下都不回退到 `loadSubScript`**：回退会重新造出第二份副本，症状会消失、根因会回来。

## 单测

`tests/module-registry.test.mjs`：跨作用域同一引用、一侧写入另一侧零延迟可见、缺失报错、`publish` 覆盖语义、`clear`、registry 自身无状态、`NAMES` 完整性。
`tests/graph-boot.test.mjs`：启动器只加载 `content/graph.js`、绑定后引用相同、各失败分支的可见文案。
