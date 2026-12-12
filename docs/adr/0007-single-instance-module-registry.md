# ADR-0007：模块只加载一次，跨作用域共享同一批对象引用

- 状态：已采纳（2026-12-12），取代 [ADR-0006](0006-module-loading-strategy.md)
- 相关：`bootstrap.js#startup`、`modules/core-registry.js`、`content/graph-boot.js`

## 背景

ADR-0006 选了"两处都加载、各自独立"：`bootstrap.js` 给插件作用域加载一份，`content/graph.xhtml` 的 boot 脚本给每个图谱窗口再加载一份。它解决了"某一侧拿不到全局名"的报错，但代价是同进程里 `cache` / `relations` 各有两份对象。

后果在 0.1.2 集中爆发：条目面板对条目 A 抓取完，打开图谱窗口对 B 抓取，关窗后 A 的数据消失。当时的处置是在写入侧兜底（读盘合并 + 共享写队列 + 变更广播）。那是止血，不是修复：两份内存视图依旧存在，任何一个没走 `save()` 的路径（例如以后有人直接改 `data.items`，或新增一个写盘函数）都会重新踩坑。

## 决策

**模块只由插件作用域加载一次，其它作用域通过引用复用。**

```text
bootstrap.startup()
  └─ loadSubScript(modules/core-registry.js)          // 先加载登记表
  └─ loadSubScript(modules/*.js 全部共享模块)
  └─ ZoteroGraphCore.publish(Zotero, {cache, identity, relations, ...})
  └─ loadSubScript(main.js) → ZoteroGraph.init / addToAllWindows / registerItemPanes

graph.xhtml
  └─ <script src="graph-boot.js">                       // 视图启动器，不加载共享模块
       └─ slot = Zotero.__zoteroGraph
       └─ slot.core.bind(window, slot)                  // 同名模块 → 同一个引用
       └─ loadSubScript(content/graph.js, window)       // 只有视图控制器是窗口本地的
       └─ ZoteroGraphUI.init(args)
```

要点：

1. **登记表 `ZoteroGraphCore` 自身无状态**，真相全在 `Zotero.__zoteroGraph` 槽位里，因此它被多个作用域各加载一份也不会产生"第二份真相"。
2. **`publish` 用显式 map 传值**，不依赖 `bootstrap` 的 `this` 指向沙箱全局（那一点在 Zotero 的不同启动路径下不保证），也没用 `eval`/反射。
3. **`bind` 缺核心或必需项就抛错**，窗口把错误写到 `#bootStatus`，**不回退到 `loadSubScript`**——回退等于把根因原样装回去。
4. **`semantic-scholar.js` 改为在插件作用域预加载**：窗口不再自己加载模块，S2 必须由单例提供。代价是主窗多解析 226 行对象字面量（无副作用），换来图谱窗口的 `ZoteroGraphS2` 与面板同源。
5. **`shutdown` 顺序**：先关图谱窗口（关闭流程里还有回调取模块），再 `clear` 槽位。插件禁用再启用要拿到新对象，不能沿用旧槽。

## 后果

- 写盘侧的合并/共享队列/观察者**保留**，但降级为"万一将来又有人加载第二份"的护栏；它们不再承担正确性。
- 新增模块变成**一处登记**：`bootstrap.js` 的 `modules` 数组 + `ZoteroGraphCore.publish` 的 map；漏传会在 `missing` 里显形，窗口直接报错而不是静默少功能。
- `content/graph.js` 仍按窗口实例化：它裸用 `document`/`window`，方法体内的全局名解析绑定在定义它的作用域上，无法跨窗口共享；它是**视图控制器**，不在插件作用域存在第二份，且所有带状态的数据模块已单例，因此两个窗口并存不会数据分叉。
- 调试方式变化：不能再用 `file://` 单开 `graph.xhtml` 调 UI，必须让插件先跑起来（见 `docs/onboarding.md#5-调试`）。

## 否决的方案

| 方案 | 否决理由 |
|---|---|
| 继续在写入侧加合并/锁/状态同步 | 只是把根因盖得更严；用户明确判不合格 |
| 引入 esbuild 打成单文件 UMD | 能解决，但会改掉全部单测的加载方式、`scripts/build.py` 清单与真机调试路径；收益与成本不成比例 |
| 把 `content/graph.js` 也做成跨窗口单例 | 它依赖 `document`/`window` 的裸引用，改成实例化工厂要重写 1381 行；且 UI 状态本就该按窗口隔离 |
| 让窗口继续 `loadSubScript`，但配一个"状态同步器" | 两套状态机互相追赶，永远存在时间窗口，正是 0.1.2 的老路 |
