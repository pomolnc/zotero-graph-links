# 配置与调参

首选项前缀：`extensions.zotero-graph.`。设置入口：Zotero → 设置 → Zotero Graph Links；默认值在 `prefs.js`。

## 1. 首选项

| 键 | 默认 | 说明 |
|---|---|---|
| `provider` | `openalex` | `openalex`（无需 key，默认）或 `semanticScholar`（需 `apiKey`，否则自动回落 OpenAlex） |
| `apiKey` | 空 | Semantic Scholar API key；强烈建议填写以提高限流阈值 |
| `scope` | `currentLibrary` | `currentLibrary` 或 `allLibraries`；决定"已收录"的判定范围 |
| `maxCandidates` | 400 | 种子邻域候选池大小 |
| `maxCitingPapers` | 20 | 抽样多少篇施引文献用于近似共引 |
| `maxNodes` | 300 | 图谱最大节点数 |
| `minShared` | 2 | 建立相似度边所需的最少共享引用/施引数 |
| `maxEdgesPerNode` | 6 | 每节点保留的最强边数 |
| `cacheDays` | 14 | 邻域缓存有效期（天） |

另有非 pref 的运行时参数：图谱窗口的"最小连线关联度"滑块与三个力参数（见 §3、§4），只影响当前窗口显示，不写盘。

<a id="min-sim"></a>
## 2. 最小连线关联度：只过滤边，不过滤节点

滑块 `minSim` 是**边权阈值**，只决定是否绘制一条连线，**不决定是否显示文献节点**。

| 实现 | 阈值对象 | 节点是否受影响 |
|---|---|---|
| 修复前 | 节点到种子的相似度 `simToSeed` | 是（低于阈值直接隐藏节点，表现为"只有 0% 才有文献"） |
| 当前 | 每条边的 `edge.sim` | 否（节点始终保留，只隐藏弱连线） |

种子边权重基线 `0.35`（施引文献）或 `0.45`（参考文献），最高 `0.85`；节点间相似边来自 IDF 加权 Jaccard，实测均值约 `0.10`。因此阈值设到 `0.4` 在旧逻辑下会隐藏一半节点——那是刻度与数据分布不匹配，不是数据丢失。

滑块只是显示过滤，**不重新构图**；构图参数在首选项里，改完需重新生成。

## 3. 力参数（实时生效，无需"应用"）

| 参数 | 范围 | 默认 | 作用 |
|---|---:|---:|---|
| 排斥力 | 200–8000 | 2600 | 节点间斥力 `F_rep = repulsion × alpha / d²` |
| 吸引力 | 0.002–0.120 | 0.025 | 弹簧系数 `F_att = attraction × (d - target)` |
| 连线目标长度 | 60–360 | 200 | `target = linkDistance × (1 - 0.6 × similarity)` |

滑块 `input` 事件即时更新 `state.force` 并 `reheat(0.9)`；每次力参数变化会调用 `unpinAll()` 解除拖拽留下的固定，正在拖拽的节点除外。详见 [`specs/graph-canvas.md`](specs/graph-canvas.md)。

**这三个滑块只影响力导向布局。** 布局下拉框切到「放射状」或「时间轴」时，三个滑块与"重置力参数"一起禁用，
下方提示改为"放射状与时间轴是确定性排法，没有物理过程，力参数在这两种模式下不生效"；
切回「力导向」时滑块值与图一起原样恢复，并从当前坐标继续收敛。布局本身没有新增偏好项
（三种模式只活在窗口状态里，不落盘），规则见 [`specs/layout-modes.md`](specs/layout-modes.md)。

### 3.1 滑块值是"60 节点下的手感"，不随节点数变含义

节点数上去后世界尺寸与受力按 `scale = sqrt(N / 60)` 标定（`force-layout.js#effectiveParams`）：

```
repulsion   × scale²       // 斥力 ∝ 1/d²，要撑开 1.7 倍的间距得按面积放大
linkDistance × scale       // 连线目标长度按线性放大
gravity      / scale       // 回中力减弱，否则大图被压成一团
attraction   不变           // 弹簧系数是以 d 为线性系数的，放大后自然变强
```

所以用户把"连线目标长度"从 200 调到 450 时，60 节点图与 300 节点图的**相对松紧**是一致的；不需要按 `maxNodes` 分档记忆不同数值。世界尺寸 `800×600×scale` 也随之放大，`适应视图` 会将整个模型空间装进画布。

## 4. 调参速查

| 症状 | 先调 | 说明 |
|---|---|---|
| 连线太少 / 只剩星形 | `maxEdgesPerNode` 6→8~12 | 种子边已无条件保留，不再挤占 top-k 名额 |
| 图太稀、孤立点多 | `minShared` 2→1 | 噪音上升，强关联场景保持 2~3 |
| 节点太密看不清 | `maxCandidates` / `maxNodes` 调低 | 减少请求量，图更聚焦 |
| 邻域覆盖不足（重要文献没出现） | `maxCandidates` 调高 | API 请求数与耗时同步上升 |
| 共引边太弱 | `maxCitingPapers` 20→40~60 | 代价是更多请求 |
| 弱边糊成一片 | `minSim` 滑块 0→10~20% | 只影响显示，不改构图 |
| 打开图谱要等很久 | `cacheDays` 调大、`maxCandidates` 调低 | 缓存命中可省掉重复请求 |
| Semantic Scholar 频繁 429 | 填 `apiKey`，或把 `provider` 切回 `openalex` | 无 key 时匿名配额极低 |

## 5. 数据落在哪

| 文件 | 位置 | 内容 |
|---|---|---|
| `zotero-graph-relations.json` | `<ProfD>/` | 引用/施引记录，按 `"<libraryID>-<itemKey>"` 分桶 |
| 邻域缓存 | `<ProfD>/`（由 `cache.js` 管理） | 原始邻域 JSON，`oa:raw:v2:<seedId>` 等 key，按 `cacheDays` 失效 |

`<ProfD>` 是 Zotero profile 目录（本机为 `C:\Users\<user>\AppData\Roaming\Zotero\Zotero\Profiles\<id>.default`）。删除这两个文件等同于"清空已抓取数据"，不影响 Zotero 库本身。
