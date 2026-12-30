# `modules/graph-export.js` — `ZoteroGraphExport`

图谱窗口导出。2026-12-29 从 `content/graph.js` 的 `exportCSV` / `exportStyleSheet` / `exportSvgString` / `saveExport` / `download` 抽出：CSV 文本、导出件样式表、SVG 克隆序列化与落盘。纯拼装逻辑（`csvRows` / `csvText` / `styleSheet`）不碰 DOM 与 Zotero；`svgString` 接 `doc` 与可注入的 `serializer`；`save` 接 `Zotero` 单例，写盘失败交 `onError`，无写盘能力时退化为浏览器下载。主题色由调用方从 `getComputedStyle` 读出后传入。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `CSV_HEADER` | `title, year, doi, status, similarity, radius, citations, localItemKey` | 固定前 8 列（种子视图口径） |
| `OVERVIEW_HEADER` | `degree, inDegree, outDegree, fetched` | 总览在 8 列之后追加的 4 列 |
| `FONT_STACK` | `"Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif` | 导出件字体栈，与 `style.css` 一致 |
| `DEFAULT_THEME` | `{ fg, bg, focus, edgeCite, edgeCo, muted, surface, border }` | 浅色主题令牌缺省值；深色由调用方传入实际值 |

## 接口

| 方法 | 说明 |
|---|---|
| `csvRows(graph, opts)` | 节点 → 行数组（首行为表头）。`opts = { overview, similarity(node), radius(node) }`：`status` 取 `node.local ? node.local.level : 'missing'`；`similarity` 缺失留空串；`radius` 保留两位小数；`citations` 取 `citationCount ?? 0`；`localItemKey` 取 `local.item.key`；总览追加 `degree` / `inDegree` / `outDegree`（缺省 0）与 `fetched`（`false → 'no'`，其余 `'yes'`） |
| `csvText(rows)` | 行数组 → CSV 文本：每格加双引号、内部引号翻倍、CRLF 换行、前置 BOM `\ufeff` |
| `csv(graph, opts)` | `csvText(csvRows(graph, opts))` 一步出完整文本 |
| `styleSheet(theme, { timeline, k })` | 导出件内联样式（屏幕规则来自 `style.css`，导出件脱离它后要自带）：非缩放描边、标签纸底与颜色、选中环、孤立虚线、总览 `cite` / `cocitation` 边与 `unfetched` 节点、箭头。标签描边宽 `3/k`（`k` 缺省/非正按 1）。`timeline` 为真时再追加 `.zg-tl-*` 规则（轴/网格/刻度/未知区面板与标题/散点描边与选中/标签纸底/引线） |
| `svgString(doc, svg, { sheet, bg, serializer })` | 导出用 SVG 文本：`svg` 无子节点返回 `null`；克隆 DOM → 补 `xmlns` → 头部插 `<style>`（`sheet`）与背景 `<rect>`（取 `viewBox`，`bg` 缺省 `DEFAULT_THEME.bg`）→ 序列化（`serializer` 缺省 `new XMLSerializer()`） |
| `save(zotero, filename, text, { onSaved, onError })` | 落盘到 `<Zotero 数据目录>/export/`（分隔符按 `zotero.isWin`），`createDirectoryIfMissingAsync` → `putContentsAsync`，重名依次加 `-2/-3`；成功调 `onSaved(path)` 并 resolve 路径，失败调 `onError(e)` 并 resolve `null`。没有 `zotero.File`/`DataDirectory` 写盘能力时退化为 `download` 并 resolve `null` |
| `download(filename, text, env)` | 浏览器下载回退：`a[download]` + `Blob` + `URL.createObjectURL`，点击后 1 秒 `revokeObjectURL`；`env` 可注入 `document` / `Blob` / `URL` / `setTimeout`（bench 与单测） |

## 与 `graph.js` 的边界

- `exportCSV()`：`ZoteroGraphUI` 算 `similarity`（`seedSimilarityMap`）与 `radius`（`(laid && laid.r) || nodeRadius(node)`），再调 `ZoteroGraphExport.csv(graph, { overview, similarity, radius })`。
- 主题色：`readThemeVars()` 从 `themeVar` 读 `--zg-fg / --zg-bg / --zg-focus / --zg-edge-cite / --zg-edge-co / --zg-fg-muted / --zg-surface / --zg-border`，传给 `styleSheet` 与 `svgString` 的 `bg`。
- `exportSVG()` / `saveExport(name, text)`：`saveExport` 接 `Zotero` 单例，`onSaved: path => this.setStatus('已导出：' + path)`、`onError: e => this.setStatus('导出失败：' + ...)`。
- 导出**不弹保存对话框**（`<a download>` 在 chrome 窗口被吞、`nsIFilePicker` 弹不出），直接写盘是唯一可靠路径，详见 [troubleshooting](../troubleshooting.md)。

## 测试

`tests/graph-export.test.mjs`（7 条）：`csv` 种子/总览列与引号转义/BOM/CRLF、`styleSheet` 基础与时间轴规则及 `3/k`、`svgString` 空输入与 xmlns/style/背景/序列化、`save` 落盘/重名序号/失败回调/无 Zotero 退化下载、`download` 的 a[download] 与 1 秒 revoke。
