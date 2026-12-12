# Changelog

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [0.1.3] - 2026-12-12

### 修复

- **模块双实例（0.1.2 的根因，不是症状）**：图谱窗口的 boot 脚本曾把 `cache`/`identity`/`relations`/`similarity`/`openalex`/`semantic-scholar` 又 `loadSubScript` 一遍到自己的 `window`，同进程存在两份带状态的模块，界面表现是「面板抓了 A、窗口抓了 B、关窗后 A 的数据没了」。
  现在共享模块只由 `bootstrap.js` 加载一次，引用登记在 `Zotero.__zoteroGraph`（新增 `modules/core-registry.js`）；窗口用 `content/graph-boot.js` 把同一批引用挂到 `window`，再只加载视图控制器 `content/graph.js`。**不再有任何窗口级模块加载路径**。
- 窗口启动失败不再静默：缺核心、缺模块、旧版槽位、`graph.js` 加载失败，都会把具体原因写到 `#bootStatus`（例如「模块缺失：cache…」「插件核心未登记…请完全重启 Zotero」），且**不回退**到逐个加载——回退会把双实例重新引进来。
- `semantic-scholar.js` 改由插件作用域预加载，窗口不再自备一份；`shutdown` 先关图谱窗口再清槽位，禁用再启用拿到新对象。
- `cache.init()` 改为读盘一次 + 并发合流：单例后两个入口都会调它，重复读盘会用旧快照覆盖 `disk`，把另一侧刚写入、`save()` 还在飞的 key 抹掉。`tests/cache-init.test.mjs` 守住。

### 保留

- `relations.js` 的读盘合并、共享写队列、`Services.obs` 变更广播**保留**：不再是主防线，作为「将来有人又加载第二份时仍不丢数据」的护栏；`tests/relations-persist.test.mjs` 继续跑。

### 测试

- 新增 `tests/module-registry.test.mjs`、`tests/graph-boot.test.mjs`（20 条）：跨作用域同一引用、一侧写入另一侧零延迟可见、缺失可读报错、启动器只加载视图控制器。
- 全量 125/125。

## [0.1.2] - 2026-12-11

### 修复

- **引用/施引数据在重读或重启后丢失**：`modules/relations.js` 被加载进两个互不相干的全局（插件作用域 + 每个图谱弹窗），两份各自只读一次盘、写的时候整文件覆盖，后写的一方会把另一方保存的条目抹掉。现在写盘改为「读盘 → 合并 → 原子写」（同 key 取 `updatedAt` 更新者），写队列挂在 `Zotero` 单例上供所有副本共用，删除用 `removed` 时间戳防止旧副本复活。
- 并发 `init()` 互相冲掉结果：合并为单个 in-flight promise；读盘失败时不再清空内存里可用的条目。
- 保存结果不再"假装成功"：`saveForItem()` 写完回读校验，返回值带不可枚举的 `persisted`，失败时界面显示"写入本地存储失败，重启后会丢失"。
- 条目缺少 `libraryID`/`key` 时 `saveForItem()` 明确抛错（原来静默返回 `null`，界面仍显示已保存）。

### 新增

- 写完通过 `Services.obs` 广播 `zotero-graph:relations-changed`，其它副本自动失效重读，弹窗与面板不再各看各的。
- 图谱空态的「重新读取本地数据」现在会带上文件里现有多少篇文献的记录，便于区分"没读到"和"本来就没有"。
- 极简审计日志 `<profile>/zotero-graph-relations.log`：每次读盘/写盘各一行（Windows 上 Zotero 的 `-ZoteroDebugText` 不落文件，这是唯一能事后确认"到底读了几条、写成功没有"的途径）。
- 启动时预读一次关系数据，栏目首次挂载不用等读盘。

## [0.1.1] - 2026-12-11

### 修复

- 「引用与施引」抓取成功、下方「关系图谱」仍显示"暂无关系数据"：两栏各自只在挂载时读一次本地记录，抓取后只重绘列表栏。现在落盘成功会主动刷新图谱栏（走宿主 `onInit` 下发的 `refresh`，拿不到时 DOM 兜底重挂）。
- 图谱栏空态只给"去另一栏点击获取"的引导，在数据其实存在时是误导：改为区分状态，并加「重新读取本地数据」（`Relations.reload()` 强制重读磁盘，不联网）。

### 新增

- 两栏折叠摘要统一显示 `引用 N · 施引 M`，数字不一致就说明有一栏读的是旧数据。
- `ZoteroGraph.refreshSection(paneID)` / `trackSectionRefresh()`：按 section 实例登记刷新入口，已销毁实例自动跳过并剔除。

## [0.1.0] - 2026-12-11

首个可用版本，在 Zotero 10.0.6（Windows 11）真机验证。

### 新增

- 条目列表右键菜单"生成文献关联图谱…"：选中 1 条或多条即可触发，开窗后自动开始生成；未选中/只选笔记时隐藏并禁用。
- 条目窗口两个栏目："引用与施引"（分类列表、方向/库内徽标、按需抓取）、"关系图谱"（种子轮毂 + 左右两列 SVG）。
- 引用/施引持久化：`<ProfD>/zotero-graph-relations.json`，按 `<libraryID>-<itemKey>` 分桶，每条记录标注 `type/relation/direction/label` 与本地匹配结果。
- 独立图谱窗口：多种子构图、力导向布局、最短路径高亮、关键字与库内状态筛选、CSV/SVG 导出、条目导入。
- 双数据源：OpenAlex（默认，免 key）+ Semantic Scholar（可选，需 key），主源失败自动回退。
- 图谱窗口自带 `--zg-*` 主题令牌，跟随 Zotero 外观偏好（深色/浅色/跟随系统）实时切换。

### 修复

- 条目面板有数据、右键生成图谱却报"没有可用的参考文献/施引文献"：`normalize()` 改为幂等，候选池改走 `candidatesFromRaw()`，并新增本地兜底构图。
- 图谱窗口空白：`registerChrome` 注册根改为 `rootURI + 'content/'`，弹窗内二次 `loadSubScript` 并显示可见错误条。
- 点击"生成图谱"无可见变化：网络层改用 `Zotero.HTTP.request`，进度与错误写入画布中央横幅。
- 暗色主题下文字不可读：弃用 Zotero 7 已移除的设计令牌。
- 拖拽过的节点不响应力参数：力参数变化时 `unpinAll()`。
- 栏目正文空白：FTL header 改为只写属性形式。
- 离线 `demo.html` 有节点无连线：数据补 `id` 字段。

### 已知限制

- 共引为邻域近似（抽样 `maxCitingPapers` 篇施引文献），非全库共引。
- 记录不同步到其他设备；"疑似"匹配不自动合并。
- 未实现摘要 embedding 与 PNG 导出。
