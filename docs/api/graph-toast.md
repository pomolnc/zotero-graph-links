# `modules/graph-toast.js` — `ZoteroGraphToast`

图谱窗口右下角的临时通知（toast）。2026-12-29 从 `content/graph.js` 的 `showToast` / `dismissToast` / `clearToasts` 抽出。定时器句柄挂在调用方传入的 `state.toastTimers`（`Map<元素, id>`）上，模块自身无状态；文案与关闭按钮无障碍标签由调用方传入。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `DEFAULT_TIMEOUT_MS` | `6000` | 默认自动消失时长（毫秒）；取代 `graph.js` 原来的 `ZoteroGraphToastMs` |
| `CLOSE_LABEL` | `'关闭通知'` | 未传 FTL 文案时关闭按钮的 `aria-label` 兜底 |

## 接口

| 方法 | 说明 |
|---|---|
| `show(doc, state, text, options, closeLabel)` | 往 `#toastHost` 弹 `div.zg-toast`（含 `.zg-toast-text` 与 `.zg-toast-close`）；`options = { key, kind, timeoutMs }`。带 `key` 时按 `[data-toast-key="key"]` 原地更新内容并重新计时，不堆叠；`kind === 'info'` 不加警示类，其余带 `zg-toast-warn`；`timeoutMs` 非数字用 `DEFAULT_TIMEOUT_MS`。`text` 为空或找不到 `#toastHost` 返回 `null` |
| `dismiss(doc, state, key, toast)` | 移除一条并清定时器；传 `toast` 元素直接按元素关（关闭按钮/定时器用），只给 `key` 时按 `[data-toast-key="key"]` 找；找不到安静返回 |
| `clear(doc, state, prefix)` | 清 `#toastHost` 下全部 toast；给 `prefix` 时只清 `data-toast-key` 以该前缀开头的（按类别清理不误关另一类，例如力导向预算那条） |

## 与 `graph.js` 的边界

`ZoteroGraphUI.showToast(text, { key, kind, timeoutMs })` 委托 `show`，关闭按钮文案取 FTL `zg-toast-close` 经 `this.text?` 注入；`dismissToast(key, toast)` / `clearToasts(prefix)` 原样转发。目前用于总览力导向预算未收敛提示（`key: 'force-budget'`）。

## 测试

`tests/graph-toast.test.mjs`（8 条）：`show` 新建/同 key 就地更新/无 key 追加/自动消失/关闭按钮、`dismiss` 按元素与按 key、`clear` 按前缀与全清，以及 UI 三个同名委托。
