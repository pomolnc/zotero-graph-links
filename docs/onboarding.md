# 新人上手

目标：从零到"改一行代码、在真机 Zotero 里看到效果"。

## 1. 前置

| 依赖 | 版本 / 说明 |
|---|---|
| Zotero | 10.0.x（当前验证 10.0.8）；9 及以下不支持 |
| Node.js | 18+（`node --test` 需要）；仅用于单测与 bench，不参与插件运行时打包 |
| Python | 3.9+；用于 `scripts/build.py`、截图脚本、离线验证 |
| 系统 | 截图/点击脚本仅 Windows（`ctypes` + user32/gdi32） |

日常开发无需 `npm install`：`modules/d3-force.bundle.js` 已提交在仓库，测试/打包不读 `node_modules`。只有升级 vendored d3-force 或审计重建时才需要 `npm install && npm run vendor:d3`（`package.json` 的 `devDependencies` 固定 `d3-force@3.0.1`、`esbuild@0.25.5`；产物与 `modules/d3-force.LICENSE.txt` 一并提交）。

## 2. 前 5 分钟

```bash
cd zotero-graph
npm test            # 期望 194/194 通过
npm run build       # 产出 build/zotero-graph-<version>.xpi
sh scripts/deploy.sh
```

性能/拖拽验证（无头 Edge，不需要 Zotero）：

```bash
node bench/run-browser.mjs --label=d3          # 收敛/帧率/内存 + 四档浅深截图 + 导出 SVG
node bench/run-browser.mjs --diag --label=diag-d3   # 力循环 vs 非力循环拆账
node bench/run-modes.mjs --sizes=300 --label=modes  # 确定性布局（带截图）
node bench/drag-test.mjs --size=300            # 拖拽专项：按住/绕圈/松手三态 + 数字
node bench/run-overview.mjs                    # 总览构图/布局耗时（纯 node）
```

`deploy.sh` 做三件事：打包 → 解析本机 profile → 覆盖 xpi 并报告插件状态。

profile 不需要手改：脚本从 `profiles.ini` 里挑 `Default=1` 的那个，Windows 走 `$APPDATA/Zotero/Zotero`，Linux/macOS 依次探测常见数据目录。需要指定时用环境变量覆盖：

```sh
ZOTERO_PROFILE=/c/Users/xxx/AppData/Roaming/Zotero/Zotero/Profiles/abcd.default sh scripts/deploy.sh
ZOTERO_PROFILE_DIR=/c/Users/xxx/AppData/Roaming/Zotero/Zotero sh scripts/deploy.sh
```

**首次安装要手动装一次**：把 xpi 直接丢进 `extensions/` 属于 sideload，Zotero 7+ 会把它登记成「已安装但禁用」，而且扫描新投放的 xpi 只在宿主版本变化时才发生。所以第一台机器上是「工具 → 插件 → 齿轮 → Install Add-on From File…」选中 `build/zotero-graph-<version>.xpi`（版本号取自 `manifest.json`），之后 `deploy.sh` 覆盖 xpi + 重启即可；脚本会用 `scripts/addon_state.py` 判断状态，输出 `active` / `disabled` / `missing` 并给出对应动作。

部署后**完全退出并重启 Zotero**，仅在插件管理器里禁用/启用通常不生效。

> 强杀 Zotero 之后重启会「闪一下就退出」：profile 里留下 `parent.lock`，窗口只是被吞掉。删掉 `parent.lock` 再启动即可。
>
> 另外 `extensions.json` 里的 `version` 不一定跟着 xpi 更新，别拿它判断代码有没有生效——看界面文案或 `Zotero Graph Links:` 日志更可靠。

## 3. 安装为普通用户

1. 下载 `build/zotero-graph-<version>.xpi`；
2. Zotero → 工具 → 插件 → 齿轮 → Install Add-on From File…；
3. 完全重启；
4. 视图菜单出现"生成文献关联图谱…"，条目右键出现同名项。

## 4. 开发模式（从源码目录加载）

1. 关闭 Zotero。
2. 进入 profile 下的 `extensions/`，新建**无扩展名**文本文件 `zotero-graph-links@pomolnc`，内容为源码根目录绝对路径。
3. 编辑 profile 的 `prefs.js`，删除 `extensions.lastAppBuildId` 与 `extensions.lastAppVersion` 两行。
4. 启动 Zotero（必要时加 `-purgecaches`）。
5. 改代码后重启 Zotero 生效。

开发模式与 `deploy.sh` 二选一：两者同时存在会以 xpi 为准，容易误判"改了没生效"。

## 5. 调试

```bash
zotero -ZoteroDebugText -purgecaches     # 日志打到控制台
zotero -ZoteroDebugText -jsdebugger      # 若该构建含 devtools
```

所有日志以 `Zotero Graph Links: ` 开头，先按阶段过滤：

| 关键字 | 阶段 |
|---|---|
| `startup begin` / `startup done` | 生命周期 |
| `chrome://zotero-graph/ registered` | chrome 注册 |
| `module load failed <path>` | 模块加载 |
| `menu item added` | 菜单注入 |
| `openGraph dialog=` | 打开图谱窗口 |
| `core registry published, modules=N` | 模块登记完成（`missing=` 会在缺模块时出现） |
| `dialog boot: modules bound:` | 窗口绑定了共享模块引用 |
| `dialog boot: init ok` | 弹窗引导完成 |
| `dialog boot: failed:` | 弹窗引导失败（原因同时写在窗口 `#bootStatus`） |
| `build clicked` → `seed=` → `neighborhood candidates=` → `graph nodes=… edges=…` | 生成流程 |
| `Zotero Graph Links UI error:` | 渲染异常 |
| `makeLayout failed: 力导向引擎未加载：缺少 modules/d3-force.bundle.js…` | 缺 d3 bundle（窗口同时显示「布局初始化失败」横幅）；重装/重打包即可 |
| `layout converged in …ms, frames=…, iterations=…, algorithm=d3-force` | 力导向收敛日志（调试输出可用 `Zotero.Debug.setStore(true)` 后读 `getConsoleViewerOutput()`） |

各关键字的含义与处理见 [`troubleshooting.md`](troubleshooting.md#f)。

### 5.1 图谱窗口不能单独打开调试

自 2026-12 起，图谱窗口的脚本**不再自己加载 `modules/*.js`**：它从 `bootstrap.js` 登记的 `Zotero.__zoteroGraph` 槽位里取同一批模块引用。因此：

- 不能用 `file://` 或直接 `zotero -chrome chrome://zotero-graph/content/graph.xhtml` 单独打开调 UI——槽位不存在，窗口只会显示「插件核心未登记…」。这是**有意的硬失败**，回退到逐个加载会把双实例问题重新引进来。
- 调 UI 的正确姿势：`sh scripts/deploy.sh` → 完全重启 Zotero → 从视图菜单或条目右键打开窗口。
- 只改 `content/graph.js` / `content/style.css` 时，仍可只重启 Zotero（不需要重新打包），但插件必须处于启用状态。
- 只想验证纯计算（`similarity` / `graph-layout`）时不需要 Zotero：`npm test` 直接跑。

## 6. 真机视觉验证脚本

条目面板与菜单在独立窗口/弹出层里，普通截图常抓不到，项目自带三个脚本：

```bash
python scripts/grab_main.py build/main_window.png   # PrintWindow 抓主窗口（含条目面板）
python scripts/grab_screen.py build/screen.png      # BitBlt 整屏（抓右键菜单、独立弹窗）
python scripts/grab_window.py <PID>                 # 按 PID 抓指定窗口
python scripts/click.py 400 166                     # 在客户区坐标点一下（选中条目）
```

配合 `SetCursorPos` + `mouse_event` 完成"选中条目 → 右键 → 点菜单项"的真机链路，避免只靠单测臆测 UI。

### 6.1 在 Zotero 里执行 JS 读状态（0.5.0 新增）

`scripts/run_js_real.py` 把一段 JS 送进「工具 → 开发者 → 执行 JavaScript」对话框（Ctrl+R 执行），
用于读 `Zotero.__zoteroGraph` 槽位、`Services.console.getMessageArray()`、`Zotero.Debug.getConsoleViewerOutput()`：

```bash
python scripts/run_js_real.py build/rjs.js         # 对话框须已手工打开
python scripts/run_js_real.py build/rjs.js --check # 勾选「作为异步函数执行」（脚本里用 await 时）
```

- 脚本会先 `AttachThreadInput` + `SetForegroundWindow` 抢焦点并核对 `GetForegroundWindow()`，
  抢不到直接退出（不盲打）；输出脚本用 `Zotero.File.putContentsAsync` 落盘到 `build/` 再读。
- 菜单路径坐标会随主窗位置漂移；先把主窗挪到屏幕内（`scripts/move.py`）并确认前置的是 Zotero，
  再点 工具 → 开发者 → 执行 JavaScript。
- 插件对象在插件作用域，不在主窗：读 `Zotero.__zoteroGraph.modules.force`，而不是
  `Zotero.getMainWindow().ZoteroGraphForce`。

## 7. 离线验证（隔离 Zotero）

怀疑"数据抓不到"还是"窗口渲染坏"时，先跑离线链路：

```bash
cd offline
python fetch_demo_openalex.py \
  --doi "10.48550/arXiv.1706.03762" \
  --proxy "http://127.0.0.1:7897"    # 无代理可省略
```

产出 `graph-data.json` 与 `demo.html`（数据内嵌，双击可开）。实测样本：种子 "Attention Is All You Need"（W2626778328）→ 50 节点 / 204 边。若离线正常而 Zotero 内异常，问题在窗口初始化/脚本作用域/权限，不在数据或算法。

`fetch_demo.py` 是 Semantic Scholar 版，无 key 时容易 429，优先用 OpenAlex 版。

## 8. 改一个功能的标准流程

1. 查 [`docs/INDEX.md`](INDEX.md) 确认文档归属；改渲染先读 [`specs/graph-canvas.md`](specs/graph-canvas.md)。
2. 用全局对象名 grep 定位（`ZoteroGraphUI`、`ZoteroGraphOpenAlex`、`ZoteroGraphItemPane` …）。
3. 改代码 → `node --check <file>` → `npm test`。
4. `sh scripts/deploy.sh` → 完全重启 → 真机点一遍；视觉改动留截图。
5. bug 修复补一条回归单测（`tests/core.test.mjs`）。
6. 更新文档：功能 → `specs/`，坑 → `troubleshooting.md`，选型 → `adr/`；同步 `docs/INDEX.md` 状态列。
7. 交付说明写清：改了哪些文件、验证证据、遗留风险。

## 9. 常见首次踩坑

| 现象 | 原因 |
|---|---|
| 改了代码没效果 | 只改了源码没 deploy，或没完全重启 Zotero |
| 栏目一片空白 | FTL 写成了"值"形式，见 `troubleshooting.md#f` |
| 暗色下文字几乎看不见 | 用了 Zotero 7 令牌，见 `troubleshooting.md#g` |
| 点击生成毫无反应 | 弹窗 boot 阶段就中断，查 `dialog boot failed` |
| 提示"没有可用的参考文献/施引文献"但面板有数据 | 候选池归一化被丢空，见 `troubleshooting.md#e` |
| 打包后安装缺模块 | `scripts/build.py` 的 `INCLUDE` 没加新目录 |
