# 界面视觉语言（谱图窗口与条目面板）

> 为什么不是「默认亮蓝 + 纯白 + 系统灰」：那套组合是每个模型、每个模板的默认产物，
> 放在一起就有一股生成感。本文件把这次视觉重做（Unreleased）定下的规则写清楚，
> 新增控件照此取色取尺，不再各自挑一个差不多的灰或圆角。

## 1. 方向：书房纸感

- **底**：暖纸（`#fbf8f1` / 深色 `#1d1a16`），靠明度分层而不是靠阴影堆叠。
- **字**：墨色（`#26221c` / `#ece5d8`），次要信息用同色系的暖灰（`--zg-fg-muted`），不用纯灰。
- **信号色**：**只有一个**——赭红 `--zg-accent`。它只代表三件事：
  主操作（`#buildBtn`）、选中、库内引用边（`--zg-edge-cite`）。
  其他任何地方都不许拿它当装饰。
- **语义色**（只用于图元，不用于 UI 控件）：库内 = 苔绿、疑似 = 赭黄、未收录 = 石灰色；
  文献耦合 = 暖灰、共被引 = 灰紫、种子边 = 黄铜。同一套低饱和颜料，不用鲜亮的纯色。
- **焦点环**：墨青 `--zg-focus`，与赭红、错误红、节点绿都能一眼分开。

## 2. 令牌（`content/style.css` 三个 `:root` 块）

| 组 | 令牌 | 用途 |
|---|---|---|
| 表面 | `--zg-shell` / `--zg-surface` / `--zg-bg` / `--zg-input-bg` | 外壳 → 面板条 → 纸面 → 输入框，四级明度 |
| 文字 | `--zg-fg` / `--zg-fg-muted` | 正文 / 次要说明与标签 |
| 边线 | `--zg-border` / `--zg-border-strong` | 默认 / hover 与强调 |
| 交互 | `--zg-accent` / `--zg-accent-hover` / `--zg-accent-text` / `--zg-highlight` | 主按钮三态与顶部高光 |
| 焦点 | `--zg-focus` / `--zg-focus-ring` | 焦点描边 / 输入框光圈 |
| 图元 | `--zg-edge*` / `--zg-node-*` / `--zg-arrow`（沿用 cite 色） | 见 §1 语义色 |
| 状态 | `--zg-error*` / `--zg-warn-bg` / `--zg-warn-border` | 错误横幅、截断警示行 |

**硬规则**：颜色与字体只能出现在 `:root` 令牌块里（两套主题 + 首帧深色兜底各一份），
其余选择器一律 `var(--zg-*)`；JS 侧（`graph.js#themeVar`、`exportStyleSheet`）读令牌并带同值回退。
新增颜色先加令牌再使用，不允许在规则里写死十六进制。

## 3. 尺度

| 维度 | 取值 | 说明 |
|---|---|---|
| 字体 | 单一家族：`Segoe UI Variable Text → Segoe UI → 中文回退`；不引 Web 字体 | 离线插件，系统字族最稳 |
| 字号 | `11.5 / 12 / 12.5 / 13 / 15` 五档 | 正文基准 13px，**桌面密度，不是网页的 16px**；Zotero 自身 UI 也是 13px |
| 数字 | `font-variant-numeric: tabular-nums` | 滑块读数、缩放比、覆盖率、计数、序号 |
| 圆角 | `4 / 6 / 8 / 10 / 999` | 小标记 → 控件 → 面板条 → 纸面 → 药丸徽章（按嵌套层级各一级） |
| 间距 | `4 / 8 / 12 / 16` | 不出现 10px、7px 这类随手值 |
| 控件高 | `30px` | 文本/数字/下拉/按钮同一高度；缩放条按钮例外（24px，分段控件） |

## 4. 组件规则

- **主按钮唯一**：只有 `#buildBtn` 用赭红实底；其余按钮一律 `--zg-surface` 底 + 边框，
  hover 换 `--zg-surface-hover`，active 换 `--zg-border`，disabled 半透明。
- **输入框**：`--zg-input-bg` 底、6px 圆角；`:focus` 时边框转焦点色 + 3px 光圈，不靠 outline 跳动。
- **下拉**：`appearance: none` + 两段 45° 线性渐变拼出自绘箭头，颜色取 `--zg-fg-muted`，不引图片。
- **滑块**：Gecko 伪元素（`::-moz-range-track/progress/thumb`）：3px 轨道、赭红进度、
  13px 白芯赭红边拇指；hover/active 只做 `transform: scale`，不动宽高。
- **焦点**：所有交互元素都有 `:focus-visible`；文本输入与下拉用「焦点色边框 + 3px 光圈」，
  按钮与滑块用 2px 实线焦点环（offset 2px），同一个控件不会叠两道环。
- **动效**：只过渡 `background-color / border-color / color / box-shadow` 与 `transform`，
  140ms；`prefers-reduced-motion: reduce` 全部关闭。禁止 `transition: all`，不掺宽度/位置。
- **图例**：9px 色块或 16px 线段样本 + 11.5px 文字；用上边线与正文隔开，不套卡片。
- **标题**：统一字重 600、统一墨色；详情面板的标签用 500 字重 + 次要色，值留墨色。
- **不写斜体**：`从未抓取` 节点靠点线圆环 + 次要色区分，标签不用 `font-style: italic`。
- **隐藏补丁**：所有 `display:flex/inline-flex` 的容器必须显式写 `[hidden]{display:none}`。

## 5. 与宿主的关系

- 图谱窗口：`<html data-theme>` 由 `graph.js#applyTheme()` 读 `browser.theme.toolbar-theme`
  并跟随系统偏好；`@media (prefers-color-scheme: dark)` 只做首帧兜底（避免白闪）。
- 条目面板：跑在 Zotero 侧栏里，共用 Zotero 自己的 `--fill-*` / `--material-*` 令牌
  （只取确认存在的），但**尺度、圆角、徽章、hover 规则与图谱窗口同源**；内联样式在
  `modules/item-pane.js#ensureStyle`。
- `content/preferences.xhtml` 是 Zotero 原生首选项面板，沿用 Zotero 自己的控件外观，未改。

## 6. 不做什么与允许收拢的范围

- 不用 Emoji 当图标、不用紫蓝渐变、不套卡片中套卡片、不画大写加字距的小标签。
- 不在界面上编造数字或示例内容（覆盖面板的数字全部来自构图结果）。
- 不为「好看」隐藏或改写已有信息：截断、无记录、孤立原因必须照原样显示。
- 允许把**解释口径 / 诊断**类次要内容收进默认折叠的详情（总览「统计详情」），但覆盖/截断/无骨架等
  结论必须留在常显区（标题行 + 警示行），不能只藏在折叠里。
- 允许为收拢空间隐藏当前模式下无效的整组控件（如确定性布局下的力参数行）；网格用命名区域
  换模板，不留下空行，也不把主画布挤到别的行。
- 结构类调整（删按钮、折叠区、隐藏行、按钮按状态换文案）必须同步规格与 CHANGELOG；
  纯视觉改动仍只碰 `:root` 令牌与组件样式。

## 7. 验证

- 纯视觉改动：`npm test`（186 条）覆盖构图与交互逻辑不受影响；`node --check` 覆盖改动的 JS。
- 渲染核对：用无头 Edge 打开与窗口同 DOM 的静态页（加载同一份 `content/style.css`
  与 `content/graph.js`），浅色/深色各截一张；Gecko 专有滑块样式以真机窗口为准。
- 导出件：`graph.js#exportStyleSheet()` 同步了新的字体族、未抓取文字的次要色与所有边色，
  CSV/SVG 列与结构不变。
