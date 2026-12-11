# ADR-0002：外部请求统一走 `Zotero.HTTP.request`，不用 `fetch`

- 状态：已采纳（2026-12）
- 相关：`modules/openalex.js#request`、`modules/semantic-scholar.js#request`

## 背景

初版用浏览器 `fetch` 直连 Semantic Scholar。表现：窗口能打开、点击也有反应，但状态栏始终没有进度，画布毫无变化。

## 问题

1. 图谱窗口是**特权 chrome 文档**（`chrome://zotero-graph/content/graph.xhtml`），`fetch` 的 CORS/CSP 行为与普通网页不同，请求可能被静默拒绝。
2. `fetch` 的失败与网络错误没有映射到 UI；错误只写 console，用户只看到"没反应"。
3. 匿名 S2 实测持续 429，单源无退路。

## 决策

所有出站请求改用 `Zotero.HTTP.request`（特权 XHR，走 Zotero 网络栈），并统一：

- `successCodes: false`（自己判状态码，不让库抛异常），429/5xx 指数退避重试；
- `responseType: 'json'`，对字符串响应兜底 `JSON.parse`；
- 请求头显式 `Accept: application/json`，S2 额外带 `x-api-key`；
- 失败信息一路冒泡到画布中央 `#canvasBanner`（红底），不只写日志。

## 后果

- 请求不再受页面 CSP 限制，代理/系统证书设置与 Zotero 本体一致（用户配一次即可）。
- 退避逻辑要在两个数据源各实现一份（或抽公共函数），新增数据源必须复用。
- 无法使用 `fetch` 的流式/AbortController 能力；当前接口都是小 JSON，可接受。
- 单元测试不能覆盖网络层，靠离线脚本（`offline/fetch_demo_openalex.py`）与真机日志验证。
