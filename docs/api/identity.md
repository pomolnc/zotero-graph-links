# `modules/identity.js` — `ZoteroGraphIdentity`

把外部 paper 映射到 Zotero 本地库条目，并支持"导入未收录条目"。

## 接口

| 方法 | 说明 |
|---|---|
| `normalizeDOI(v)` | 去 `https://doi.org/`、`doi:` 前缀，小写、trim；过滤 `undefined/null/none/n/a/nan` 占位串（返回 `''`，不参与索引与匹配） |
| `parseExtra(extra)` | 从条目 Extra 字段抽 `Semantic Scholar:`、`OpenAlex:`、`PMID:`、`arXiv:` 等 ID |
| `normalizeTitle(t)` | 小写、去标点/空白，用于模糊匹配 |
| `bigrams(text)` / `dice(a, b)` | 标题相似度（Dice 系数，基于 bigram） |
| `paperFirstAuthor(paper)` / `itemFirstAuthor(item)` | 取第一作者姓名字符串 |
| `itemYear(item)` | 条目年份（`date` 解析，失败回退 `0`） |
| `getScopeLibraryIDs()` | 按 `scope` pref 返回 `[libraryID]` 或全部库 ID |
| `buildIndex(libraryIDs?)` | 建索引：`{byDOI, byS2, byOpenAlex, byPMID, byArxiv, conflicts, items, titleEntries, titleByYear, titleByAuthor, matchCache, fingerprint}` |
| `match(paper, index, opts?)` | 返回 `{level, item?, reason, score, conflicts?}`；`opts.libraryID` 指定同库优先，冲突键的 `conflicts` 列出全部候选；命中 `index.diskCache` 时按 itemID 还原条目，不重算 |
| `loadMatchCache(index)` | 读 `<ProfD>/zotero-graph-match-cache.json`；仅 `MATCH_CACHE_VERSION` 与 `index.fingerprint` 都一致才启用 `index.diskCache`，否则返回 `false` 并留空表等本次重算覆盖；不抛错 |
| `saveMatchCache(index)` | `index.diskDirty` 为真时覆盖写缓存（`{version, fingerprint, entries}`），返回 `Promise<boolean>`；失败静默降级 |
| `findExisting(paper, libraryID?)` | 导入前查重：在目标库（缺省按 `scope`）建索引并 `match`，返回 `{level, item, reason, score, conflicts?}` |
| `paperFromRecord(record)` | 持久化扁平记录（`paperId/title/year/authors/venue/doi/url`）→ `importPaper` 需要的 paper 形状（`authors: [{name}]`、`externalIds.DOI`） |
| `importPaper(paper, window, options?)` | 先 `findExisting` 查重：命中已有条目时确认后 `selectItem` 复用、不新建；疑似时警告后由用户决定；新建条目打 `zotero-graph-import` 标签。`options.silent`（条目面板行内「创建条目」用）不弹确认框、命中精确匹配直接复用且不切换选中；`options.libraryID` 指定目标库（缺省沿用主窗当前选中库） |
| `createItem(paper, libraryID, title)` | `importPaper` 的新建内核：建 `journalArticle`、赋 `libraryID`、写元数据与作者并 `saveTx()` |
| `paperUrl(paper)` | 论文网页地址：优先 `paper.url`，缺省按 `paperId` 拼 Semantic Scholar 页 |
| `creatorsFromAuthors(authors)` | 作者数组 → Zotero creators（按空白拆姓/名，空名丢弃） |
| `lastImport` | 最近一次 `importPaper` 结果：`{item, reused, reason}`（`reused=true` 表示打开已有条目） |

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

## 冲突键与同库优先（P0）

真实库里同一 DOI / 外部 ID 可能对应多条条目（重复录入），同一篇文献也可能同时存在于个人库与群组库：

- `buildIndex` 写入每个 Map 时经 `_put()` 记录多值冲突：候选进入 `index.conflicts`（键为 `mapName + '\0' + key`，按 itemID 升序），Map 主选固定为 **itemID 较小者**，不再随库返回顺序漂移。
- `match(paper, index, { libraryID })` 对冲突键**同库优先**（多候选同库时取 itemID 最小者），返回值附 `conflicts: [{id, libraryID, key, title}]`；`matchCache` 键包含 `opts.libraryID`，同一索引跨库查询不会串结果。
- **占位 DOI 不入索引**：`normalizeDOI()` 把 `undefined` / `null` / `none` / `n/a` / `nan` 等占位串归一化为 `''`（真实主库存在 `DOI='undefined'` 的脏数据）。否则这些条目全被塞进同一个 `byDOI` 键，匹配必然张冠李戴；过滤后它们只能走标题模糊匹配。
- 调用方按语境传 `libraryID`：条目面板/持久化按当前条目所在库，图谱种子节点按种子条目所在库，总览按记录所属节点库。不传时行为与旧版一致（取主选）。
- 单独查重示例：

```js
const hit = await ZoteroGraphIdentity.findExisting({ paperId: 'W1', title: '...', externalIds: { DOI: '10.1/x' } }, 1);
if (hit.level === 'matched') { /* hit.item 即目标库已有条目 */ }
```

`importPaper` 的行为：

1. **matched**：弹出原生确认框「库内已收录」，确认后 `ZoteroPane.selectItem(已有条目.id)` 并返回该条目（`lastImport.reused = true`），**不新建重复条目**；取消则放弃导入返回 `null`。
2. **ambiguous**：在导入确认框中附加「可能有相同文献《…》（疑似匹配）」警告，用户确认才新建，取消返回 `null`。
3. **missing**：与旧版一致，确认后创建 `journalArticle` 并写入标题/DOI/年份/期刊/摘要/作者/URL。
4. **`silent: true`（条目面板「创建条目」）**：不弹确认框；`matched` 直接返回已有条目（`lastImport.reused = true`，不 `selectItem`）；`ambiguous` 按用户点击意图新建；`missing` 直接新建。目标库由 `options.libraryID` 指定（条目面板传种子条目所在库）。

## 标题模糊匹配的快速路径

`_matchUncached` 只做编排：`_matchByExternalId`（DOI → S2 paperId → OpenAlex → PMID → arXiv 精确命中）未命中后进入标题匹配 `_matchByTitle`，有倒排表走 `_matchByTitleIndexed`、否则退回 `_matchByTitleScan`。

标题兜底不再扫描全部 `titleEntries`：

- `buildIndex()` 为每个标题条目预计算 `order`（原始下标）与排序后的 bigram 码表 `codes`
  （UTF-16 两字符编码成一个 `uint32`，与 `bigrams()` 的多重集同构），并建两张倒排表：
  `titleByYear`（`itemYear` 为有限数的条目）与 `titleByAuthor`（首作者非空的条目）。
- 修剪条件本来就是「同首作者或年份 ±1」，所以候选集合恰好是
  `titleByYear[pYear-1..pYear+1] ∪ titleByAuthor[pAuthor]` 的并集；桶内仍执行原长度剪枝
  （`min(la,lb)*100/(la+lb) >= 44`）、0.88/0.97 阈值与同一 `score` 口径。
- `_bigramCodes(norm)` 与 `_sortedDice(a, b)` 是纯函数（`_sortedDice` 与 `dice()` 对同一对
  归一化标题给出逐位相同分数）；热循环里内联了双指针求交。命中 ≥0.97 取 `order` 最小者，
  0.88–0.97 取最高分（平分取 `order` 最小者），与旧「顺序扫描、首个 ≥0.97 立即返回」等价。
- 没有预计算表（手工构造的 index、单测）时退回旧的全表扫描实现。实测真实库 3.5 万条库外
  记录，全库总览构图主线程从约 58 秒降到约 4 秒（Node 同域）；差距由
  `tests/identity-index-match.test.mjs` 的差分类用例守住。

## 跨会话匹配缓存（索引指纹）

3.8 万条记录下，每次打开总览仍有 26,206 条唯一论文要重跑模糊匹配（约 368 万次 Dice，占构图 9 成）。
索引没变时上次结论与重算逐字段一致，按指纹复用：

- `buildIndex()` 末尾算 `index.fingerprint`（`v1:<条数>:<hash1>:<hash2>`）：覆盖 `titleEntries`
  顺序（平分取舍按 `order`）与每条 `item.id/libraryID/norm/year/author`，以及五张精确 ID 表的
  键 + 主选（按字典序排序后入哈希，避免宿主返回顺序影响指纹）。库内增删条目、改标题/年份/作者/
  DOI/extra 都会改变指纹。哈希用移位累加而不用 `Math.imul`（跨 realm 下快 20 倍，vm 实测 15–22ms）。
- 缓存文件：`<ProfD>/zotero-graph-match-cache.json`，`{version: 1, fingerprint, entries}`；
  条目形如 `{level, reason?, score?, itemID?, conflicts?}`（`item` 对象只存 `itemID`）。
- `match()` 顺序：`index.matchCache`（单次构图内存）→ `index.diskCache`（跨会话，按 `itemID`
  从当前索引还原条目，`index.diskHits++`）→ `_matchUncached`（算完写入两者，`diskDirty=true`）。
  缓存键 `_matchKey` = `paperId + title + year + 归一化 DOI + libraryID`；比旧键多了 DOI，
  同 paperId/title/year 但 DOI 不同的输入不会串结果。上限 `MATCH_CACHE_MAX_ENTRIES = 120000`。
- 失效/降级：指纹或版本不符、JSON 损坏、条目不在当前索引里（`itemID` 找不到）一律按 miss 重算，
  P2「库内新增条目必须被认出」的语义不变——库变了指纹必变，缓存整表作废。
- 调用点：`content/graph.js#buildOverview` 在 `buildIndex` 后 `loadMatchCache`、`Overview.build`
  后 `saveMatchCache`（dirty 才写）。实测真实库冷启动 11,733ms → 二次打开 1,035ms（`_matchUncached` 0 次，
  coverage/节点/边逐字段一致），缓存文件约 4.3MB。回归见 `tests/identity-match-cache.test.mjs`。

## 约定

- 索引按库构建：`Zotero.Items.getAll(libraryID, true, false, true)`，**第 4 参 `asIDs=true`** 只取 ID，避免把全库条目读进内存。
- 只索引常规条目（排除笔记/附件），`isRegular()` 判据与 `item-pane.js` 一致。
- `ambiguous` **不视为已收录**，不会自动合并、不会自动改条目。
- `importPaper` 只有用户显式确认才调用；群组库写入受成员权限限制。命中已有条目时默认复用并打开，不新建重复条目。
- 导入未接入 Zotero 撤销栈（未传 `saveTx({undoAction})`），需要时先注册 FTL 消息 ID。
