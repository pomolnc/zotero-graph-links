# `ZoteroGraphStyle` — 节点样式常量与映射（纯函数）

`modules/graph-style.js`。**零 Zotero 依赖、零 DOM**，可直接 `node --test`。
图谱窗口（`content/graph.js`）与离线查看器（`offline/graph-template.html`、`offline/demo.html`）共用同一份「节点统一半径」和「关联度 → 透明度」公式。

## 为什么单独成模块

节点半径 `10` 与透明度公式 `0.25 + 0.75 · clamp((sim − 0.35) / 0.50, 0, 1)` 原本在 `content/graph.js` 与两份离线 HTML 里各写一份，每次调样式要三处同步。收拢到这里后：

- 窗口通过 `bootstrap.js` 加载、`core-registry.js` 登记，`graph.js` 直接引用 `ZoteroGraphStyle`（不在窗口里再 `loadSubScript` 一份）；
- 离线页在数据脚本前加一行 `<script src="../modules/graph-style.js"></script>`，`offline/` 目录与 `modules/` 同级即可加载。

## 接口

| 成员 | 值 / 返回 | 说明 |
|---|---|---|
| `NODE_RADIUS` | `10` | 节点统一半径（模型 px）：库总览与文献图谱（力导向/放射状/时间轴）都用同一种小圆点，不按连线数或关联度分大小 |
| `OPACITY_FLOOR` | `0.25` | 关联度低于 `SIM_MIN` 时落到的最低透明度 |
| `SIM_MIN` | `0.35` | 透明度映射下界（按实测种子边关联度区间取） |
| `SIM_MAX` | `0.85` | 透明度映射上界，达到即完全不透明 |
| `nodeRadius()` | `number` | 恒返回 `NODE_RADIUS`，供窗口与离线页的 `radiusFor()` 委托 |
| `opacityFromSim(sim)` | `number` ∈ `[0.25, 1]` | 关联度越高越不透明；`NaN`/`null`/负数按 `0` 处理落到 `0.25`，超过 `SIM_MAX` 封顶 `1` |

## 边界

- 纯算术，不读 `Zotero`/`Services`/`document`，不访问网络或文件。
- 不认识的输入不抛错：`opacityFromSim` 用 `Number(sim) || 0` 兜底，永不返回 `NaN`。
- 种子节点与总览节点恒不透明（透明度 `1`）由调用方（`content/graph.js#nodeOpacity`）决定，本模块只提供映射本身。
- 改这里的常量或公式必须同步 `tests/graph-style.test.mjs` 的边界断言；`tests/graph-node-style.test.mjs` 也会随之失败，提醒核对窗口侧行为。
