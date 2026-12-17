# 全库扫描与批量引用挖掘（`scripts/mine_citations.py`）

插件原有的「获取引用数据」是**按条目点击**触发的：只有用户点过的那几篇才会写进
`<ProfD>/zotero-graph-relations.json`。库大了以后，全库总览上绝大多数点都是孤立的。
这个脚本把同一件事离线化：先识别库里哪些是学术文献/书籍，再批量向 OpenAlex 拉取
参考文献与施引文献，按插件同一套规则算好本地匹配字段，合并写进同一个 v2 存储。
插件侧**零新增网络调用**，只是下次打开总览/条目面板时直接读到了数据。

脚本只用 Python 3 标准库（无 `requests`），以 `mode=ro` 只读打开 `zotero.sqlite`，
**不新建、不修改、不删除**任何 Zotero 条目；唯一写入的文件是插件自己的
`zotero-graph-relations.json`（以及 `build/` 下的缓存与报告）。

## 1. 分类口径

扫描范围：**顶层条目**（排除回收站 `deletedItems`、笔记 `itemNotes`、子附件与批注），
按 Zotero 条目类型判定：

| 归类 | Zotero `itemType` | 说明 |
|---|---|---|
| 纳入（学术文献/书籍） | `journalArticle`、`preprint`、`conferencePaper`、`thesis`、`book`、`bookSection` | 参与 `mine` 挖掘 |
| 排除：研报/报告 | `report` | 研报、机构报告、技术报告 |
| 排除：专利 | `patent` | — |
| 排除：网页 | `webpage`、`blogPost` | — |
| 排除：文档/白皮书/指南 | `document`、`manuscript` | — |
| 排除：独立附件/其他 | `attachment`、`presentation`、`newspaperArticle`、`interview`、`hearing`、`email`、`dataset`、`computerProgram` 等 | — |

`scan` 输出的 `build/library-scan.json` 含：`totalTopLevel`、`academicCount`、
`excludedCount`、`academicByType`、`byType`（每类的数量、是否纳入、原始 DOI 数、
可用于查询的 DOI 数、有年份数、有 ISBN 数）、`distinctDoi`、
`duplicateDoiGroups`（同一 DOI 的重复条目，供去重参考）、`academicWithoutDoi`。
`build/library-scan.csv` 是逐条清单（`itemID,key,typeName,category,reason,title,year,doi,isbn`）。

本机首次扫描结果（供对照）：顶层 4403 条，纳入 **3878** 条
（journalArticle 1860、preprint 852、book 644、conferencePaper 345、thesis 124、bookSection 53），
排除 525 条（report 245、独立 attachment 196、webpage 29、patent 22、document 20 等）。
学术条目里 2260 个去重有效 DOI（7 组重复、4 条占位 `undefined`），1619 条无有效 DOI，
其中 385 条可从 arXiv 链接推导出 DOI。

## 2. 命令

```bash
# 1) 扫描分类（只读，输出 build/library-scan.json 与 .csv）
python scripts/mine_citations.py scan

# 2) 批量挖掘（默认：全部待办学术条目，写入当前 profile 的 relations 存储）
python scripts/mine_citations.py mine

# 常用子集 / 调试
python scripts/mine_citations.py mine --keys ABC12345,DEF67890   # 只跑指定条目
python scripts/mine_citations.py mine --only-doi                # 只跑带有效 DOI 的
python scripts/mine_citations.py mine --limit 50                # 只处理前 50 条待办
python scripts/mine_citations.py mine --dry-run                 # 不联网，只读缓存出计划
python scripts/mine_citations.py mine --resolve-only            # 只做 DOI 解析与计划统计
python scripts/mine_citations.py mine --refresh                 # 重抓已写入的条目
python scripts/mine_citations.py mine --retry-unresolved        # 重试之前判定无法解析的
python scripts/mine_citations.py mine --max-requests 100 --workers 4 --batch-size 30
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `--profile` / `--db` | 自动探测 | profile 目录 / `zotero.sqlite` 路径（默认读 `prefs.js` 的 `dataDir`） |
| `--relations` | `<ProfD>/zotero-graph-relations.json` | 输出存储路径（试跑时可指向副本） |
| `--cache` | `build/mine-cache/cache.sqlite` | 请求缓存 |
| `--report` | `build/mine-report.json` | 运行报告（传空字符串不写） |
| `--api-key` / `--email` | 环境变量 `OPENALEX_API_KEY` / `OPENALEX_EMAIL` | 配置后进入付费/ polite 配额 |
| `--types` | 六类学术类型 | 逗号分隔的 Zotero 类型 |
| `--max-refs` | 200 | 每条目最多保留的参考文献数 |
| `--max-citations` | 20 | 每条目最多保留的施引文献数 |
| `--max-requests` | 受服务端预算限制 | 本轮最多发起的 OpenAlex 请求数 |
| `--workers` | 4 | 并发网络请求数（SQLite 写入主线程串行） |
| `--batch-size` / `--batch-commit` | 30 / 每批一次 | 每批处理多少条 / 每隔多少条写盘 |
| `--quiet` | 关 | 减少日志输出 |

退出码 0 表示正常结束（包括预算耗尽时的干净停止）。

## 3. 条目如何解析到 OpenAlex

按顺序，前一步失败才走下一步：

1. **DOI 字段**：`normalizeDOI` 清洗（去掉 `https://doi.org/`、`doi:` 前缀，过滤
   `undefined/null/none/n/a/nan` 等占位串）。字段是脏串时用 `10.\d{4,9}/...` 提取。
2. **URL / Extra**：从 URL 中提取 DOI，或由 `extra` 的 `arXiv:` / URL 里的 arXiv ID
   推导 `10.48550/arxiv.<id>`。
3. **批量 DOI 解析**：`works?filter=doi:d1|d2|...`，每批 50 个 DOI；结果写 `doi_lookup` 缓存，
   包括「确实不在 OpenAlex」的否定结论。
4. **标题检索**（前 5 候选）：对无 DOI 或 DOI 未命中的条目用 `search=<标题>`，并用
   `_title_eval` / `_accept_title_match` 做保守判定：
   - 作者冲突直接拒绝（除非 `sim ≥ 0.995` 且年份完全相同）——实测能把《Numerical Analysis》
     这类书名相同但作者不同的书挡掉；
   - `sim < 0.90` 拒绝；年份不符拒绝；无作者佐证且 `sim < 0.97` 拒绝；
   - 多个候选都 `≥ 0.95` 且分数接近、又无精确同年者，判为歧义拒绝。

被拒绝/找不到的条目在 `item_state` 里记为 `unresolved` 并附原因（如
`DOI not in OpenAlex`、`author mismatch`），下次运行会跳过，不重复烧请求；
只有 `--retry-unresolved` 才重试。

## 4. 抓取与上限

- **参考文献**：从 work 的 `referenced_works`（OpenAlex ID 列表）取前 `--max-refs`（默认 200），
  再用 `filter=openalex_id:W...|...` 批量补元数据，**每批最多 100 个**（200 个会返回 400）。
- **施引文献**：`filter=cites:<W...>` 分页（单页最多 200），取前 `--max-citations`（默认 20）。
- 两侧上限不同：`truncated` 里写 `limits: { references, citations }`，条目面板底栏显示为
  「上限 引用 200 条 · 施引 20 条」；仅由插件面板抓取的旧条目没有 `limits`，继续显示
  「每侧上限 N 条」（由偏好 `maxRecordsPerType` 控制）。

## 5. 本地匹配字段

每条记录在落盘前按 `modules/identity.js` 的同一套规则标出 `localLevel` / `localItemID` /
`localLibraryID` / `localConflicts` / `localReason`：DOI → 外部 ID（S2 / OpenAlex / PMID / arXiv）
→ 标题模糊匹配（同样的长度剪枝、0.88/0.97 阈值、同年 ±1 或同首作者约束、占位 DOI 不入索引）。
这样总览打开时这些记录能直接走快照校验，不必再逐条重算。作者、年份缺失的记录如果无法
可靠匹配就保持 `missing`，不会猜。

## 6. 缓存、断点与预算

`build/mine-cache/cache.sqlite`（WAL）表：

| 表 | 内容 |
|---|---|
| `works` | work 元数据（id、JSON、抓取时间） |
| `doi_lookup` | DOI → work_id 或「未找到」的否定结论 |
| `citations` | work 的参考文献+施引列表（含总数与上限） |
| `item_state` | 条目状态：`resolved`（对应 work_id）/ `unresolved`（附原因） |
| `title_lookup` | 标题检索缓存的候选结果 |
| `meta` | 汇总计数等杂项 |

因此中断（Ctrl-C、预算耗尽、崩溃）后直接重跑就是断点续跑，不会重复消耗同一请求。
OpenAlex 无 key 时共享 IP 每日预算约 1000 次请求（响应头 `X-RateLimit-Limit/Remaining/Reset`），
脚本每发一次请求都记账，剩余额度不足时设置 `stop` 干净收尾并写出报告。
带 `-api-key` 或超过 24 小时后可继续处理剩余待办。

## 7. 写盘安全

- 只在每批结束（或 `--batch-commit`）时写盘，不是每条都写。
- 写前读盘合并：磁盘上 `updatedAt` 更新的条目、其他 `papers` 元数据与 `removed` 记录都保留，
  不会覆盖用户在 Zotero 界面里刚抓的数据。
- 本次运行首次写盘前把原文件备份为 `zotero-graph-relations.json.mine.bak`（已存在不覆盖）。
- 先写 `*.mine.tmp` 再 `os.replace` 原子替换。
- 追加一行审计日志到同目录 `zotero-graph-relations.log`：`<时间> mine ok items=N papers=M`。

## 8. 运行报告（`build/mine-report.json`）

`requestsUsed`、`remaining`、`limit`、`resetInSeconds`、`budgetExhausted`、
`writtenEntries`、`writtenRecords`、`totalEntries`、`totalPapers`、
`pendingTotal` / `pendingWithEntry` / `pendingUnresolved` / `pendingLeft`、
`unresolvedReasons`（Top 12 原因及条数）、`startedAt` / `finishedAt`。

本机首轮全库挖掘（2026-12-17，当日无 key 预算用尽）：

- 写入 **651** 条新条目（存储共 663 条），**38,336** 条记录，去重文献元数据 **27,111** 篇；
- 原有 12 条记录哈希校验完好，零记录条目 3、截断条目 519；
- 待办池 3866：已写 652 · 无法解析 222（221 `DOI not in OpenAlex`、1 `author mismatch`）· 待继续 2992。

次日续跑：`python scripts/mine_citations.py mine`。

## 9. 已知边界

- 依赖 OpenAlex 的覆盖与预算：无 key 每天约 1000 请求，全库跑完需要多天或配置 key；
  DOI 解析不到的条目只能靠保守的标题检索，宁可漏配也不错配。
- 施引列表默认只取前 20 条（热点论文会有几百上千引用），`totals.citations` 仍记录
  `cited_by_count` 供界面显示截断；需要更多时调大 `--max-citations` 并 `--refresh --keys ...`。
- 仅处理六类顶层学术条目：`report`（含预印本平台以外的大量研报）、`patent`、网页等不纳入。
- 不修改 `zotero.sqlite`，也不会替用户在 Zotero 里创建条目；条目本身没有 DOI 且标题检索
  被拒时会留空，等待用户补 DOI/arXiv ID 后再跑。
- 匹配规则若与 `modules/identity.js` 后续演进出现差异，以插件侧为准并同步脚本
  （当前真实库 538 条旧记录逐条比对 0 mismatch）。
