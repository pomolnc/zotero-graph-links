# ADR-0001：默认数据源选 OpenAlex，Semantic Scholar 作可选备用

- 状态：已采纳（2026-12）
- 相关：`modules/openalex.js`、`modules/semantic-scholar.js`、`prefs.js#provider`

## 背景

需要拉取种子的参考文献与施引文献，并拿到足够的元数据（标题/年份/作者/DOI/被引数）做本地匹配与相似度计算。

## 选项

| 选项 | 优点 | 缺点 |
|---|---|---|
| Semantic Scholar 唯一 | 数据质量高、字段齐、`references`/`citations` 自带元数据 | 匿名请求实测持续 429；需 key 才有可用配额 |
| OpenAlex 唯一 | 免 key、无限流阈值、`filter=cites:` 与批量 `openalex_id` 好用 | 需自己拼候选池与 `_citedBy`；共享 IP 配额仍可能 429 |
| OpenAlex 默认 + S2 可选并自动回退 | 免配置可用，有 key 的用户可切高质量源，单源故障不影响出图 | 两套 ID 体系、两套归一化，维护成本翻倍 |

## 决策

选第三种。`provider` 默认 `openalex`；用户填了 `apiKey` 且切到 `semanticScholar` 时优先 S2；主源抛错或候选为空时自动切另一个源。

## 后果

- 必须维护两个同形模块（`resolveSeed` / `loadNeighborhood` 接口一致），字段变更要同步，否则切换时静默丢节点。
- 缓存 key 必须带源前缀（`oa:` / `s2:`），两套 `paperId` 不可混用。
- 无 key 用户第一次就能用；有 key 用户可规避 OpenAlex 的共享配额问题。
- 错误文案要区分"429 请填 key"与"确实没有邻域数据"，否则用户无法判断该不该配置。
