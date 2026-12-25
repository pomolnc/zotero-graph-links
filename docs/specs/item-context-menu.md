# 规格：条目列表右键菜单

实现：`main.js#addItemMenuItem(window)` + `syncItemMenuItem(window)`，节点 id 为 `zotero-graph-itemmenu-item` / `zotero-graph-itemmenu-item-sep`。

## 1. 挂载方式

往 `#zotero-itemmenu`（`menupopup`）追加一个 `menuseparator` + 一个 `menuitem`。菜单项在**每次弹出**时由 `popupshowing` 重算，**不缓存状态**——缓存会拿到上一次的选中项。

## 2. 显示 / 禁用规则

| 场景 | 表现 |
|---|---|
| 未选中条目 / 只选中笔记、附件 | `hidden=true` + `disabled=true`，**分隔线一起隐藏**（不出现永远点不动的灰项） |
| 选中 1 条文献 | "生成文献关联图谱…" |
| 选中 N 条文献 | "生成文献关联图谱（已选 N 篇）…"，点击后 N 条全部作为种子 |

"常规条目"判据：非 note、非 attachment；与 `item-pane.isRegular()` 一致，避免两处口径分叉。

## 3. 点击行为

```
openGraphForSelection(window)
  → getSelectedRegularItems(window)   // 过滤笔记/附件
  → openGraph(window, { items, autoBuild: true })
```

- `autoBuild=true`：窗口打开即自动开跑，**不需要再点一次"生成图谱"**。
- `itemIDs` 与 `autoBuild` 通过 `openDialog` 的 `args` 传入。
- 进度文案写入窗口内横幅（"解析文献（DOI）… / 拉取参考文献与被引文献… / 匹配本地库…"），失败在窗口内显示错误汇总，不静默失败。

## 4. 与"视图"菜单入口的关系

| 入口 | `autoBuild` | 行为 |
|---|---|---|
| 条目右键菜单 | `true` | 开窗即生成 |
| 视图 → 生成文献关联图谱… | `false` | 只预填种子，等用户点"生成图谱" |

**两个入口都要保留**：右键适合"看到一篇就想看它的邻居"，视图菜单适合先改参数/换数据源再生成。二者共用 `openGraph()`，不重复实现。

## 5. 多选语义

- 每个选中条目解析成一个种子（DOI 优先，缺 DOI 回退标题）。
- 候选只连回"把它带进图"的种子（`paper._seedIds`），不跨种子乱连。
- 某一条解析失败不阻断其余种子；失败项在错误汇总里列出，成功项照常出图。

## 6. 清理

菜单元素 id 记录在 `addedElementIDs`，`removeFromWindow()` / `removeFromAllWindows()` 按 **id 精确移除**，`shutdown` 后不留 DOM。不要用 `querySelector('[href*=...]')` 一类模糊选择器——会误删其他插件的菜单项。

## 7. 验收

- [ ] 未选中/只选笔记时菜单项与分隔线都不出现。
- [ ] 选中 1 条显示不带计数文案；选中 N 条显示"（已选 N 篇）"。
- [ ] 点击后窗口自动开始生成，最终出图（不得报"没有可用的参考文献/施引文献"，见 [`../troubleshooting.md#e`](../troubleshooting.md#e)）。
- [ ] 视图菜单入口仍可用，且开窗后**不**自动生成。
- [ ] 禁用/卸载插件并重启后，右键菜单无残留。
