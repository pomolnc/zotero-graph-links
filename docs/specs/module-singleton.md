# 规格：消除模块双实例（P0-3）

> 起因：三方对比里的 P0-3。目标不是"让覆盖写不丢数据"，而是"从根上不产生第二份副本"。

## 1. 用户能看到的症状

对条目 A「获取引用数据」、再对条目 B 抓一次，两个都显示正常；切条目、点重新读取、或重启 Zotero 后，只剩最后一个。0.1.2 已修，但只是用"读盘合并 + 共享写队列"把症状兜住。

## 2. 根因（代码事实）

| 入口 | 加载了什么 | 落到哪个作用域 |
|---|---|---|
| `bootstrap.js` `startup()` L57–74 | `cache` `identity` `relations` `openalex` `similarity` `graph-layout` `item-pane` + `main.js` | 插件作用域（主窗口标签页用它） |
| `content/graph.xhtml` L117–135 | `cache` `identity` `relations` `similarity` `semantic-scholar` `openalex` + `content/graph.js` | 每个图谱弹窗的 `window` |

交集是 6 个模块，**每个都在进程里存在两份对象**：

- `modules/relations.js`：`data` / `loaded` / `_queue` / `_initPromise` 都是实例字段。`_sync()` 只把**写队列**挂到 `Zotero.__zoteroGraphRelationsSync` 共享（L50–57），数据仍是各一份；`save()` L296 靠"读盘 → `_merge` → 原子写"来兜住覆盖。
- `modules/cache.js`：`memory` 与 `disk` 各一份，`save()` 整文件覆盖写 —— 同一类 bug，只是目前两边都很少写，还没暴露。
- `_notify()` L407 用 `Services.obs` 广播，观察者用 `data === this._id` 跳过自己（L421），所以"收自己通知→重读"不会自激；单例后这段退化为无害的兜底。

证据链：`tests/relations-persist.test.mjs` 头注释直接写了这个根因，并用"同一假磁盘 + 两个 vm context"复现。

## 3. 目标（不变量）

同一进程内，任意两个 UI 作用域（插件作用域、每个图谱弹窗）取到的同名模块**是同一个对象**：`a === b`。新增副本的路径必须被关掉，而不是被兜住。

## 4. 设计（已实现，2026-12-12）

新增 `modules/core-registry.js`（**无状态**，被加载两次也安全）：

```js
var ZoteroGraphCore = {
  SLOT: '__zoteroGraph',
  NAMES: {
    cache: 'ZoteroGraphCache',
    identity: 'ZoteroGraphIdentity',
    relations: 'ZoteroGraphRelations',
    similarity: 'ZoteroGraphSimilarity',
    semanticScholar: 'ZoteroGraphS2',
    openalex: 'ZoteroGraphOpenAlex',
    layout: 'ZoteroGraphLayout',
    itemPane: 'ZoteroGraphItemPane'
  },
  PANEL_REQUIRED: [...], WINDOW_REQUIRED: [...],
  // 由 bootstrap 调用：显式 map 传值，缺失只记录；无条件覆盖写入 root.__zoteroGraph
  publish(root, map) { ... },
  read(root) { ... },
  // 由图谱窗口调用：把槽位里的同名对象挂到 window；缺核心/缺必需项 → 抛 Error
  bind(scope, slot, options) { ... },
  clear(root) { ... }
};
```

实现时改掉的两处细节：

- `publish(Zotero, this)` 不可靠：`bootstrap` 里拿不到可信的沙箱全局引用（顶层 `this` 不保证指向它）。改成**显式 map + `typeof` 守卫**，取值不靠反射。
- 把 `core` 自身也放进槽位（`slot.core`）：图谱窗口不必再加载一份 `core-registry.js` 就能调用 `bind`，否则"绑定"这件事本身又得靠第二份副本。

改动点：

1. `bootstrap.js`：模块列表**第一项**加 `modules/core-registry.js`；补 `modules/semantic-scholar.js`（窗口不再自己加载，必须由单例提供）；循环加载完成后 `ZoteroGraphCore.publish(Zotero, {显式 map})`，再加载 `main.js`。publish 用**赋值覆盖**，不要 `||=`——插件禁用再启用后要拿到新对象。
2. `content/graph.xhtml`：内联 boot 换成 `<script src="graph-boot.js">`。启动器只做「取槽位 → `core.bind(window, slot)` → `loadSubScript(content/graph.js)`」。缺槽位/缺模块 → 写 `#bootStatus`，**禁止回退到逐个 `loadSubScript`**（回退等于悄悄恢复双实例）。
3. `bootstrap.js` `shutdown()`：顺序必须是"先关图谱窗口 → 再 `ZoteroGraphCore.clear(Zotero)`"。窗口关闭流程里还有回调会调模块，先清空会踩空。
4. `modules/cache.js`：单例后无需改内部。**不要**顺手给它加合并写（那会把根因重新盖住）。
5. `modules/relations.js`：保留 `_sync()` 与 `_merge()` 不动。它们不再是主防线，而是"将来有人又加载第二份时仍不丢数据"的护栏，`relations-persist.test.mjs` 继续跑。

## 5. 不做

- 不上 esbuild / 打包（另一件事，会牵动全部单测的加载方式与打包清单）。
- 不改模块全局名（`item-pane.js`、`content/graph.js`、测试都按名字取）。
- 不改构图算法、UI、文件路径、`relations.json` 结构。
- 不删 `_merge` / 观察者 / 审计日志。

## 6. 验收

单测（用两个 vm context 共享同一个假 `Zotero`，文件 `tests/module-registry.test.mjs` + `tests/graph-boot.test.mjs` + `tests/cache-init.test.mjs`，共 23 条）：

1. `bind` 之后两个 context 的 `ZoteroGraphRelations` / `ZoteroGraphCache` 引用相等（`===`）；
2. 一个 context 写、另一个 context **不 reload、不等观察者 tick** 立刻读得到；
3. 槽位缺失、缺必需模块、槽位无 `core.bind`（旧版本）→ 启动器把可读文案写进 `#bootStatus`；
4. `publish` 覆盖旧槽；`clear` 后绑定不可能；registry 自身两份也不影响真相唯一；
5. 启动器只加载 `content/graph.js`，一个 `modules/*.js` 都不碰（防回退）；
6. `NAMES` 里每个全局名都在 `modules/` 有定义、bootstrap 预加载的路径都存在；
7. `cache.init()` 读盘一次、并发合流，后到的 init 不会冲掉另一侧刚写入的 key（单例带来的竞态）。

回归：`npm test` 全部通过（当前 125 条，`relations-persist.test.mjs` 必须绿）。

真机（`sh scripts/deploy.sh` + 完全重启 Zotero）：

- 面板抓 A（99/8）→ 打开图谱窗口抓 B → 关窗口 → 面板仍显示 A；
- `<profile>/zotero-graph-relations.log` 里 `init items=N` **只出现一次**（单例只读一次盘），两次抓取之间 `save ok items=N` 递增；
- 图谱窗口 banner 没有出现"插件核心未初始化"。

## 7. 风险与边界

- **跨 compartment 引用**：插件作用域与 chrome 窗口同进程、同 principal，直接共享对象是 Zotero 插件常规做法；但不要给共享对象加 `window` 专属字段（如 DOM 引用），否则关窗后残留（`content/graph.js` 的 UI 状态因此仍按窗口实例化）。
- **旧版本残留**：插件更新但 startup 崩在 publish 之前，`Zotero.__zoteroGraph` 会是旧对象；publish 必须覆盖写，shutdown 必须 clear。
- **多窗口**：`content/graph.js` 按窗口一份（视图控制器，裸用 `document`/`window`），但数据模块已是单例，两个窗口并存不会数据分叉。要求中的"同名模块同一引用"针对带状态的共享模块，这一点严格成立。
- **调试便利下降**：以后不能再单开 `graph.xhtml` 调试，必须先让插件跑起来。已写进 `docs/onboarding.md` §5.1。
