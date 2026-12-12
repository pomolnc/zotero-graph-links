# 真机验证截图

Zotero 10.0.6 / Windows 11，示例条目为公开文献（Attentional networks / Attention Is All You Need 等），不含个人库敏感内容。

| 文件 | 对应验证点 |
|---|---|
| `menu-zoom.png` | 条目列表右键菜单出现分隔线 + "生成文献关联图谱…" |
| `graph-dialog.png` | 右键点击后图谱窗口自动开跑并出图（55 节点 / 220 边） |
| `pane-refs2-crop.png` | 条目窗口"引用与施引"栏目：两组折叠、方向与库内徽标、`引用 N 条 · 施引 M 条` |
| `pane-net5-crop.png` | 条目窗口"关系图谱"栏目：种子轮毂 + 左蓝（引用）右紫（施引）两列，无标签重叠 |
| `final-verify-pane.png` | 两栏目并存时的条目面板整体布局 |
| `theme-dark.png` | 深色主题下图谱窗口配色（`data-theme=dark`，无 `[库内]/[疑似]/[未]` 后缀） |
| `singleton-graph-window.png` | 0.1.3 模块单例：第二次 boot 的图谱窗口正常出图（55 节点 / 220 边），无「插件核心未登记」横幅 |
| `singleton-pane-after-window.png` | 0.1.3 关窗后回到面板：A 的引用列表与缩略图谱仍在（窗口对 B 抓取没有冲掉面板数据） |
| `singleton-pane-shared-timestamp.png` | 0.1.3 跨作用域同一对象：面板里该条目页脚显示「更新于 2026-12-12 12:31」，正是图谱窗口最后一次保存的时间；面板进程 12:23 启动后没有再读盘，说明两边读的是同一份 `relations.data`，而不是各自的副本 |
| `singleton-session.txt` | 0.1.3 日志摘录：`core registry published, modules=8`、3 次 boot 全部 `modules bound`、本会话 `init` 仅 1 行、`save` 递增；附修复前 4 次 `init` 对照 |

采集脚本见 `scripts/grab_main.py`（PrintWindow 抓主窗）、`scripts/grab_screen.py`（整屏，抓弹窗/菜单）。新增截图请沿用"验证点"命名并在上表登记。
