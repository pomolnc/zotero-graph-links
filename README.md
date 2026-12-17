# Zotero Graph Links（Zotero 10）

结论：这是一个**可安装、已在本机 Zotero 10.0.6 上跑通的插件**。它以 Zotero 条目为种子（支持多选多种子），调用 OpenAlex（默认，无需 key）或 Semantic Scholar（可选，需 key）拉取参考文献/施引文献，计算共引与文献耦合相似度，生成力导向关联图谱，并在本地匹配 Zotero 库，标注"库内 / 疑似 / 未收录"。

## 三处界面入口

1. **条目列表右键菜单**"生成文献关联图谱…"（选中 1 条或多条即出现，未选中时隐藏并禁用，点击后窗口打开即自动开始生成）；
2. **条目窗口栏目**"引用与施引" —— 分类浏览持久化的引用/施引记录；
3. **条目窗口栏目**"关系图谱" —— 用同一份本地数据画种子与引用/施引的关系图。

另有"视图 → 生成文献关联图谱…"打开独立图谱窗口（完整画布、筛选、导入导出）。

当前版本：`0.1.0`。目标宿主：**Zotero 10.0.x**（官方 10.0 于 2026-08-17 发布；10.0.10 于 2026-12-04 发布，基于 Firefox 140 ESR）。

## 快速开始

```bash
npm test          # 纯函数单测，当前 12/12
npm run build     # 产出 build/zotero-graph-<version>.xpi
sh scripts/deploy.sh   # 打包并覆盖本机 profile 里的 xpi（profile 自动探测，可用 ZOTERO_PROFILE 覆盖）
```

安装（用户）：

1. 下载 `build/zotero-graph-<version>.xpi`；
2. Zotero → 工具 → 插件 → 齿轮 → Install Add-on From File…；
3. **完全重启** Zotero；
4. 视图菜单或条目右键菜单触发生成。

开发模式（从源码目录加载）、调试参数、截图脚本、离线验证流程见 [`docs/onboarding.md`](docs/onboarding.md)。

发布前必须替换 `manifest.json` 的 `homepage_url` / `update_url` 与 `update.json` 的 `update_link`，且 `strict_max_version` 保持 `10.0.*`（与 `manifest.json` 一致）。

## 目录结构（顶层）

| 路径 | 职责 |
|---|---|
| `manifest.json` / `update.json` / `prefs.js` | 插件元数据、更新清单、默认首选项 |
| `bootstrap.js` | 生命周期、`registerChrome`、模块预加载、栏目注册/注销 |
| `main.js` | 菜单注入、条目右键菜单、条目面板注册、打开图谱窗口 |
| `content/` | 图谱窗口（`graph.xhtml` / `graph.js` / `style.css`）与设置面板 |
| `modules/` | 数据源、相似度、本地匹配、持久化、条目面板渲染（平铺 JS，无模块系统） |
| `locale/` | 中英文 FTL 文案 |
| `scripts/` | 打包、部署、真机截图与点击 |
| `tests/` | 纯函数单测 |
| `offline/` | 免 Zotero 的抓取 → 构图 → HTML 查看器链路 |
| `docs/` | 文档体系（[`docs/INDEX.md`](docs/INDEX.md)） |

模块职责、数据流、为什么这样切，见 [`docs/architecture.md`](docs/architecture.md)。

## 文档导航

| 想了解 | 看 |
|---|---|
| 改代码前必读的约定与禁忌 | [`AGENTS.md`](AGENTS.md) |
| 协作流程（分支、提交、PR、发布） | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| 版本记录 | [`CHANGELOG.md`](CHANGELOG.md) |
| 全库扫描与批量引用挖掘脚本 | [`docs/mine-citations.md`](docs/mine-citations.md) |
| 架构、两条数据流、模块依赖 | [`docs/architecture.md`](docs/architecture.md) |
| 首选项、阈值含义、力参数怎么调 | [`docs/configuration.md`](docs/configuration.md) |
| Zotero 10 适配矩阵与权限 | [`docs/compatibility.md`](docs/compatibility.md) |
| 环境搭建、调试、真机验证 | [`docs/onboarding.md`](docs/onboarding.md) |
| 报错、空白、提示无数据 | [`docs/troubleshooting.md`](docs/troubleshooting.md) |
| 模块接口 | [`docs/api/README.md`](docs/api/README.md) |
| 技术选型理由 | [`docs/adr/`](docs/adr/) |
| 功能规格与验收清单 | [`docs/specs/`](docs/specs/) |

## 已知限制

- 共引是**邻域近似**：只抽样种子施引文献的前 `maxCitingPapers` 篇，再统计其参考文献，而非全库共引。
- 候选池默认 60；调高 `maxCandidates` / `maxNodes` 会增加 API 请求数与耗时。
- 标题检索可能命中多篇，插件取第一条并提示改用 DOI。
- "疑似"匹配不视为已收录，也不会自动合并条目。
- 未实现全文相似度、摘要 embedding、PNG 导出（已实现 SVG）。
- 图谱窗口的网络兜底（用本地已存记录构图）只有"种子—文献"骨架边，没有文献之间的共引/耦合边。
