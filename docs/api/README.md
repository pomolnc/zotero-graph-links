# 模块接口总览

本项目的 `modules/` 是**平铺的 JS 文件**（没有子目录、没有模块系统），每个文件把一个全局对象挂到插件作用域：

| 全局对象 | 文件 | 层 |
|---|---|---|
| `ZoteroGraph` | `main.js` | 入口层（菜单/栏目/开窗） |
| `ZoteroGraphUI` | `content/graph.js` | 窗口层（图谱窗口控制器） |
| `ZoteroGraphItemPane` | `modules/item-pane.js` | 面板层 |
| `ZoteroGraphOpenAlex` | `modules/openalex.js` | 服务层（默认数据源） |
| `ZoteroGraphS2` | `modules/semantic-scholar.js` | 服务层（备用数据源） |
| `ZoteroGraphSimilarity` | `modules/similarity.js` | 服务层（纯函数） |
| `ZoteroGraphIdentity` | `modules/identity.js` | 服务层（本地库） |
| `ZoteroGraphRelations` | `modules/relations.js` | 持久层 |
| `ZoteroGraphCache` | `modules/cache.js` | 持久层 |

因此模块文档集中放在本目录，**不在 `modules/` 下建 `README.md` 子目录树**——那会和 `loadSubScript` 的平铺加载方式冲突，也让 `scripts/build.py` 的打包路径变复杂。

## 依赖关系

```
main.js ──> item-pane ──> cache, identity, openalex, relations
graph-ui ─> cache, identity, openalex, s2, similarity, relations
openalex ─> cache
s2       ─> cache, identity
similarity, relations ─> 无业务依赖
```

无环。`similarity.js` 保持零 Zotero 依赖，是唯一能在 `node --test` 下真跑的模块。

## 两个数据源必须保持同形

`openalex.js` 与 `semantic-scholar.js` 对外暴露同名方法，返回同构数据，`graph.js` 才能按 `provider` 直接分派并自动回退：

| 方法 | 返回 |
|---|---|
| `resolveSeed(query)` | 单个 paper（`paperId`/`title`/`year`/`authors`/`externalIds.DOI`/`citationCount`/`url`/`relation='seed'`） |
| `loadNeighborhood(seedId)` | `{ seedId, seedPaper, seedRefs:Set, seedRefsById?, candidates: paper[] }`，每个 candidate 带 `_refs:Set`、`_citedBy:Set`、`relation`、可选 `_seedIds` |

改其中一边的字段，必须同步另一边，否则切换数据源时会静默丢节点（历史 bug 见 [`../troubleshooting.md#e`](../troubleshooting.md#e)）。

## 新增模块的三步

1. 新建 `modules/<name>.js`，首行 `var ZoteroGraph<Name> = { ... };`，不用 `import/export`。
2. 在 `bootstrap.js` 的 `modules` 数组里加路径（条目面板要用），在 `content/graph.xhtml` 的 boot 列表里也加（图谱窗口要用）。**两处都要加**，只加一处会在另一个入口报 `undefined`。
3. 若含纯函数，在 `tests/core.test.mjs` 补用例。测试用**最小 vm 上下文**加载，不 mock 整个 Zotero：

```js
function loadModule(relativePath) {
  const file = fileURLToPath(new URL(relativePath, import.meta.url));
  const context = { console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}
const { ZoteroGraphSimilarity } = loadModule('../modules/similarity.js');
```

要求：模块在**加载时**不能触碰 `Zotero`/`Services`（只能在函数体内用），否则 `node --test` 会直接抛 `Zotero is not defined`。`relations.js`、`openalex.js` 目前满足这一点，`item-pane.js`、`graph.js` 因依赖 DOM 不做单测。

## 各模块文档

`bootstrap-main.md` · `openalex.md` · `semantic-scholar.md` · `similarity.md` · `identity.md` · `relations.md` · `cache.md` · `item-pane.md` · `graph-ui.md`
