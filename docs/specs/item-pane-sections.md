# 规格：条目窗口两个栏目

注册：`main.js#registerItemPanes()` → `Zotero.ItemPaneManager.registerSection`。
渲染：`modules/item-pane.js`（接口见 [`../api/item-pane.md`](../api/item-pane.md)）。

| `paneID` | 标题 | 内容 |
|---|---|---|
| `zotero-graph-references` | 引用与施引 | 分类列表（可浏览、可点开、可重新抓取） |
| `zotero-graph-network` | 关系图谱 | 同一份本地数据的 SVG 关系图 |

Zotero 会把 `paneID` 拼成 `<pluginID>-<paneID>`，实际 key 形如 `zotero-graph@example.com-zotero-graph-references`。

## 1. "引用与施引"栏目

- 顶部工具条：`引用 N 条 · 施引 M 条` + "获取引用数据 / 重新获取"按钮 + 更新时间。
- 两个可折叠分组：
  - "本文引用的文献 → 引用（N 条）"
  - "引用本文的文献 ← 施引（M 条）"
- 行内徽标：`本文引用它` / `它引用本文`、`互引`、`库内` / `疑似库内` / `未收录`、`DOI`。
- 点击行：优先跳库内条目（`localItemID`），否则打开 DOI/URL。
- 每组默认渲染 `PAGE_SIZE=40` 行，其余按需展开（避免大列表卡住面板）。

**零联网**：数据来自 `zotero-graph-relations.json`，切换条目不发请求。只有点"获取引用数据"才联网（`fetchRelations`：DOI → 标题回退 → OpenAlex → 本地匹配 → 落盘 → 重绘）。

记录字段与方向口径见 [`../api/relations.md`](../api/relations.md)。

## 2. "关系图谱"栏目

读同一份本地数据画 SVG：

- 种子在**顶部做轮毂**；
- 左侧蓝点 = 本文引用的文献，右侧紫点 = 引用本文的文献；
- 每侧最多 `GRAPH_LIMIT=14` 个（超出显示"+N"提示）；
- 点可点击跳转；未收录为空心灰点。

### 窄面板的两个硬约束

1. **`viewBox` 必须按容器实测宽度 1:1 铺**：`W = body.getBoundingClientRect().width`，`viewBox="0 0 W H"`。固定 760 宽在 450px 面板里会等比缩小，10.5px 字渲染成 6px。
2. **种子标签放顶部独占一行**：不能用"种子居中 + 标签压中间行"，居中标签会横穿两侧行标签。标签截断长度按 `(半幅宽 - 42) / 5.6` 估算。

布局自检目标：`labelClash=0`（SVG 标签互不重叠）、`overflow=0`（无越界）。

## 3. 视觉规则

| 规则 | 说明 |
|---|---|
| 库内状态只由颜色表达 | 节点填充色 + 图例色块（`.zg-swatch.ok/.amb/.miss`）；标签**不再拼** `[库内]/[疑似]/[未]` |
| 标签只保留 `[种子]` | 种子是结构角色，不是库内状态 |
| 主题跟随主窗 | 用 Zotero 真实令牌 + `fill: currentColor`；**不要**用 Zotero 7 令牌（见 [`../troubleshooting.md#g`](../troubleshooting.md#g)） |
| 表单控件显式配色 | input/select/button 在 XUL chrome 文档里不会自动变深 |

标签去掉 `[库内]/[疑似]/[未]` 的原因：与颜色重复表达同一件事，还让 20 字截断后的标题更挤。

## 4. 状态与切换

- 切换条目**不得残留**上一个条目的内容：`mount*` 时清空容器，异步回调用 token 守卫。
- 守卫只判 token，不判 `body.isConnected`——面板折叠/重挂时 `isConnected` 会短暂为 `false`，用它做守卫会把正常渲染丢掉。
- 两个栏目各自持有 token（`_tokenRefs` / `_tokenNet`），互不干扰。

## 5. 已知一致性陷阱

面板走 `loadRelations()`（只 `slim()`），图谱走 `loadNeighborhood()`（走候选池）。两条路径若对同一份缓存做了不同的归一化，就会出现"面板有数据、图谱说没有"。

约束：

- `normalize()` 必须幂等；
- 候选池统一走 `candidatesFromRaw()`；
- 图谱侧失败允许用 `rawFromLocalRelations()` 兜底，但**只读不写**。

排查步骤见 [`../troubleshooting.md#e`](../troubleshooting.md#e)。

## 6. 真机验证基线（Zotero 10.0.6）

| 检查项 | 结果 |
|---|---|
| 栏目注册 | `paneKeys=[…-references, …-network]`，`data-pane` 在 DOM |
| 渲染 | 两栏 body `isConnected=true`；引用栏 30 行/2 组，`zgpNodes=339`；关系栏 1 SVG / 25 节点 / 24 连线 |
| 布局 | `labelClash=0`、`overflow=0` |
| 抓取 | 界面按钮 7s 返回 `引用 48 条 · 施引 0 条`，落盘 13,953 字节 |
| 主题 | 偏好 2/1/0 切换，`bodyBg` `rgb(30,30,32)`↔`rgb(255,255,255)`，`bracketTags=0`，节点数不变 |

截图：[`../assets/verification/pane-refs2-crop.png`](../assets/verification/pane-refs2-crop.png)、[`pane-net5-crop.png`](../assets/verification/pane-net5-crop.png)、[`final-verify-pane.png`](../assets/verification/final-verify-pane.png)。
