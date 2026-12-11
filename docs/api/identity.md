# `modules/identity.js` — `ZoteroGraphIdentity`

把外部 paper 映射到 Zotero 本地库条目，并支持"导入未收录条目"。

## 接口

| 方法 | 说明 |
|---|---|
| `normalizeDOI(v)` | 去 `https://doi.org/`、`doi:` 前缀，小写、trim |
| `parseExtra(extra)` | 从条目 Extra 字段抽 `Semantic Scholar:`、`OpenAlex:`、`PMID:`、`arXiv:` 等 ID |
| `normalizeTitle(t)` | 小写、去标点/空白，用于模糊匹配 |
| `bigrams(text)` / `dice(a, b)` | 标题相似度（Dice 系数，基于 bigram） |
| `paperFirstAuthor(paper)` / `itemFirstAuthor(item)` | 取第一作者姓名字符串 |
| `itemYear(item)` | 条目年份（`date` 解析，失败回退 `0`） |
| `getScopeLibraryIDs()` | 按 `scope` pref 返回 `[libraryID]` 或全部库 ID |
| `buildIndex(libraryIDs?)` | 建索引：`{byDOI, byS2, byOpenAlex, byPMID, byArxiv, byTitle[], total}` |
| `match(paper, index)` | 返回 `{level, item?, reason, score}` |
| `importPaper(paper, window)` | 用户确认后创建条目，打 `zotero-graph-import` 标签 |

## 匹配优先级

**精确 ID 优先，标题兜底**（顺序不可调换）：

1. `DOI` → `matched`，`reason='DOI'`
2. `Semantic Scholar` 的 `paperId`
3. `OpenAlex` ID
4. `PMID`
5. `arXiv`
6. 标题 + 年 + 首作者：相似度达阈值 → `matched`；仅标题相近 → `ambiguous`（"疑似库内"）
7. 都不中 → `missing`（"未收录"）

返回的 `level` 只有三种值：`matched` / `ambiguous` / `missing`，界面文案映射为"库内 / 疑似库内 / 未收录"。

## 约定

- 索引按库构建：`Zotero.Items.getAll(libraryID, true, false, true)`，**第 4 参 `asIDs=true`** 只取 ID，避免把全库条目读进内存。
- 只索引常规条目（排除笔记/附件），`isRegular()` 判据与 `item-pane.js` 一致。
- `ambiguous` **不视为已收录**，不会自动合并、不会自动改条目。
- `importPaper` 只有用户显式确认才调用；群组库写入受成员权限限制。
- 导入未接入 Zotero 撤销栈（未传 `saveTx({undoAction})`），需要时先注册 FTL 消息 ID。
