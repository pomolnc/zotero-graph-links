# ADR-0004：图谱窗口自带 `--zg-*` 主题令牌，并读 Zotero 外观偏好

- 状态：已采纳（2026-12）
- 相关：`content/style.css`、`content/graph.js#applyTheme/#themeVar`

## 背景

主窗口切到深色，图谱窗口仍是白底；条目面板里 SVG 文字在深色下接近黑色，几乎不可读。

## 根因（两个独立原因）

1. `style.css` 用的是 **Zotero 7 的令牌**（`--material-background`、`--material-foreground`、`--muted-foreground`、`--border`、`--status-success`），Zotero 10 已不存在，全部静默回退到 `#fff` / `#1a1a1a`。
2. 图谱窗口是独立 `openDialog`，**不继承**主窗的 `prefers-color-scheme` 强制值；只写媒体查询在"系统浅色 + Zotero 强制深色"时必错。

## 决策

图谱窗口维护**自带的一套令牌**，取值由 Zotero 外观偏好驱动：

```css
:root { --zg-bg: #fff; --zg-fg: #1a1a1a; ... }
:root[data-theme="dark"] { --zg-bg: #1e1e20; --zg-fg: #e8e8e8; ... }
@media (prefers-color-scheme: dark) { :root:not([data-theme]) { /* 首帧兜底 */ } }
```

```js
const pref = Zotero.Prefs.get('browser.theme.toolbar-theme', true); // 0=深 1=浅 2=跟随系统
const dark = pref === 0 || (pref === 2 && matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
```

同时挂 `Services.prefs` observer 与 `matchMedia` 监听，主窗切外观时窗口立即跟随；`unload` 时注销。内联 SVG 属性用 `themeVar(name, fallback)` 读计算值，保证导出的 SVG 也带正确颜色。

## 为什么给面板层另一套做法

条目面板跑在主窗文档里，能直接继承 Zotero 的设计令牌与前景色。所以面板用**真实令牌 + `fill: currentColor`**，只有图谱窗口需要自带令牌。两套机制不要混用：

| 场景 | 做法 |
|---|---|
| 条目面板（主窗内） | `--fill-primary/secondary/quinary`、`--material-border-quinary`、`--accent-*`、`--tag-purple`、`currentColor` |
| 图谱窗口（独立 dialog） | `--zg-*` + `<html data-theme>` + `themeVar()` |

## 后果

- 新增颜色必须两边分别处理，不能指望一套变量通吃。
- 验证方式：切偏好 2→1→0，看 `data-theme` 与 `body` 计算色是否跟随（记录见 `compatibility.md`）。
- 图例色块用 class（`.zg-swatch.ok/.amb/.miss`）而非内联 hex，否则深色下固定的浅色块会刺眼。
