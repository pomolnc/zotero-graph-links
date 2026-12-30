# 协作指南

面向参与本插件开发的人（与 agent）。**动手前先读 [`AGENTS.md`](AGENTS.md)**——命令、约定、11 条禁忌都在那里，本文只讲协作流程。

## 1. 本地跑通

```bash
git clone https://github.com/pomolnc/zotero-graph-links.git
cd zotero-graph-links
npm test            # 期望 458/458
npm run build       # build/zotero-graph-0.6.0.xpi
sh scripts/deploy.sh    # 部署到本机 profile（自动探测 profiles.ini，可用 ZOTERO_PROFILE 覆盖）
```

需要 Zotero 10.0.x、Node 18+、Python 3.9+。无第三方 npm 依赖，**不需要 `npm install`**。首次上手细节见 [`docs/onboarding.md`](docs/onboarding.md)。

## 2. 分支模型

| 分支 | 用途 | 规则 |
|---|---|---|
| `main` | 可发布状态 | 保护分支，只接受 PR 合并；每次合并后应能直接 `npm run build` |
| `feat/<短名>` | 新功能 | 从 `main` 切出，例：`feat/pane-keyboard-nav` |
| `fix/<短名>` | 缺陷修复 | 例：`fix/candidate-normalize` |
| `docs/<短名>` | 纯文档 | 例：`docs/split-readme` |

- 一个 PR 只做一件事；顺手重构请在描述里单独说明。
- 不直接 push `main`；合并后删除源分支。

## 3. 提交信息

格式：`type(scope): 中文简述`，行宽 ≤ 72。

```
feat(item-pane): 关系图支持点击跳转库内条目
fix(openalex): normalize 幂等，修复候选池被清空
docs(adr): 补 ADR-0004 主题令牌决策
test(similarity): 补多种子归属回归用例
chore(build): 打包列表加入 locale
```

`type`：`feat` / `fix` / `docs` / `test` / `refactor` / `chore`。
`scope`：模块名（`main`、`graph`、`openalex`、`item-pane`、`relations`、`build`、`docs`）。
正文写**为什么**，不要复述 diff。

## 4. 提交前自查（缺一不可）

- [ ] `node --check` 通过（改动的每个 JS 文件）。
- [ ] `npm test` 全绿；**修 bug 必须附回归用例**。
- [ ] `sh scripts/deploy.sh` + **完全重启 Zotero**，真机点过一遍；视觉改动用 `scripts/grab_main.py` / `grab_screen.py` 留证。
- [ ] 没有残留调试探针（`window.__dbg`、计数器、改过的 `browser.theme.*` 偏好要还原）。
- [ ] 未提交 `build/`、`.xpi`、日志与临时脚本。
- [ ] 文档已更新（见 §5），且 `docs/INDEX.md` 状态列同步。

## 5. 文档规则

**写任何文档前先查 [`docs/INDEX.md`](docs/INDEX.md)**，按内容类型落到对应文件：

| 写什么 | 放哪 |
|---|---|
| 为什么这样选型 | `docs/adr/NNNN-title.md` |
| 接口 / 字段 / 返回形状 | `docs/api/<module>.md` |
| 功能行为与验收标准 | `docs/specs/<feature>.md` |
| 新踩的坑、报错、症状 | `docs/troubleshooting.md` |
| 配置项与调参口径 | `docs/configuration.md` |
| Zotero 版本适配 | `docs/compatibility.md` |

`README.md` 只留门面与导航，**不再增长**；单文件超 300 行要拆。

## 6. PR 流程

1. 开 PR 时填清楚：改了什么、为什么、怎么验证（命令 / 截图 / 日志片段）。
2. 关联 Issue（如有），正文写 `Closes #12`。
3. 自查 §4 清单，并对照 [`docs/specs/acceptance-checklist.md`](docs/specs/acceptance-checklist.md) 勾选受影响项。
4. 评审关注点（按此顺序）：
   - 是否碰到 `AGENTS.md` 禁忌（FTL 值形式、Zotero 7 令牌、`fetch`、二次 `normalize`、`registerChrome` 根）；
   - 两种入口（条目面板 / 图谱窗口）是否都验证过；
   - 失败路径是否有可见反馈（不能只写 debug 日志）；
   - 是否新增了未登记文档。
5. 至少 1 人 approve 后合并；冲突自行 rebase，不要 `--force` 推 `main`。

## 7. 发布

1. 三处版本号同步：`manifest.json`、`package.json`、`update.json`（新版本加到 `update.json` 的 `updates` 首位，`update_link` 为 `https://github.com/pomolnc/zotero-graph-links/releases/download/v<version>/zotero-graph-<version>.xpi`）。
2. 本地 `npm test && npm run build`。
3. 按 `docs/specs/acceptance-checklist.md` 在真机过一遍。
4. 打 tag 并推送：`git tag v0.6.0 && git push origin v0.6.0`。`.github/workflows/release.yml` 会自动校验版本号与 `update.json` 一致、跑测试、打包 xpi，并创建 GitHub Release 上传 `zotero-graph-<version>.xpi` 与 `update.json`，不需要手动上传。
5. 核对 `manifest.json` 的 `homepage_url` / `update_url` 与 `update.json` 的 `update_link` 指向本次 Release 的 tag（当前均指向 GitHub 仓库）。
6. `CHANGELOG.md` 补一条。

> 推送 tag 后到仓库 Actions 页看 Release 工作流是否成功；若仓库的 Workflow permissions 被设为只读，需要在 Settings → Actions → General 允许 workflow 声明 `contents: write`。`npm run build` 与 `npm test` 也会在 PR 和 `main` 的 CI（`.github/workflows/ci.yml`）里跑。

## 8. 不要提交的内容

- `build/`（含 `.xpi`）与任何构建产物；
- 本机 profile 路径、个人 token、代理地址等环境相关配置（`scripts/deploy.sh` 里的 `PROFILE` 是占位示例）；
- `zotero-graph-relations.json` / `zotero-graph-cache.json` 等运行时数据；
- 未脱敏的真实文献库截图；README 截图用 `node scripts/readme-shots.mjs` 以公开示例数据重新生成。
