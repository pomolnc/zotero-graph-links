# `modules/sync-format.js` — `ZoteroGraphSyncFormat`

云端同步的**笔记格式、编解码与胜负判定**。纯函数：零 Zotero / 零 DOM / 零宿主依赖，可在 `node --test` 的裸 `vm` 上下文里直接跑（`tests/sync-format.test.mjs`，用 `node:crypto` / `Buffer` 对照）。

相关：[ADR-0012](../adr/0012-cloud-sync-via-notes.md)、[`docs/specs/cloud-sync.md`](../specs/cloud-sync.md)、[`sync-merge.md`](sync-merge.md)、[`sync-store.md`](sync-store.md)、[`sync.md`](sync.md)。

## 笔记格式（`zgl-sync/1`）

条目修订（可多片）：

```html
<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="u:1000001:ABCD2345"
     data-zgl-rev="1760000000000" data-zgl-device="zg-abc123-x9k2"
     data-zgl-sha="<64位小写hex>" data-zgl-part="1/2">ZGL 同步数据 · u:1000001:ABCD2345 · 1/2</div>
<pre data-zgl-part="1">BASE64…</pre>
```

墓碑（单行、没有 `<pre>`）：

```html
<div data-zgl-sync="1" data-zgl-kind="tomb" data-zgl-key="u:1000001:ABCD2345"
     data-zgl-rev="1760000005000" data-zgl-device="zg-abc123-x9k2">ZGL 同步数据 · 已移除 · u:1000001:ABCD2345</div>
```

- 标题前缀：`TITLE_PREFIX = 'ZGL 同步数据 · '`、`TOMB_TITLE_PREFIX = 'ZGL 同步数据 · 已移除 · '`；标题不参与解析，解析只认 `data-zgl-*` 属性与结构。
- 载荷：`JSON.stringify(payload)` → UTF-8 → base64，按 `chunk` 字符一片放进 `<pre>`；base64 只有 `[A-Za-z0-9+/=]`，不会被 HTML 解析器改写。`sha` 是**解码后的 JSON 原文**的 SHA-256，任何改写/截断都会在校验和暴露。
- 载荷对象固定字段顺序（两端投影逐字符一致，`sha256` 才可跨设备比较）：

```json
{
  "v": 1,
  "updatedAt": 1760000000000,
  "provider": "openalex",
  "seed": { "paperId": "…", "title": "…", "doi": "…", "year": 2020 },
  "counts": { "references": 2, "citations": 1 },
  "totals": { "references": 4, "citations": 3 },
  "truncated": { "references": 2, "citations": 1, "total": 3, "limit": 300 },
  "records": [
    { "type": "reference", "relation": "cites", "direction": "out", "label": "本文引用", "paperId": "W1" }
  ],
  "papers": {
    "W1": { "title": "…", "year": 2015, "authors": ["…"], "venue": "…", "doi": "…", "citationCount": 7, "url": "…" }
  }
}
```

- `totals` / `truncated` 只在原条目存在时带上（可选，纯投影无损）。
- `records[]` 剥离全部 `local*` 字段与 `PAPER_FIELDS`；文献元数据统一进 `papers` 表（按 `PAPER_FIELDS` 顺序）。**没有 `paperId` 的记录无处放元数据，元数据原样留在记录里**。
- `papers[paperId]` 只取 `PAPER_FIELDS` 中该条记录存在的字段，同一 `paperId` 只取第一次出现。
- 单条笔记正文长度必须 `< NOTE_LIMIT`（250,000）；`encodeEntry` 在写入前检查并抛错，不等 Zotero 同步失败。

## 常量

| 常量 | 值 | 说明 |
|---|---|---|
| `FORMAT` | `'zgl-sync/1'` | 格式标记（解析返回对象的 `format` 字段） |
| `PAYLOAD_VERSION` | `1` | 载荷 `v`；未知版本一律不解析（前向兼容） |
| `CHUNK` | `100000` | 单片 base64 默认字符数（约 73KB 原文；250k 上限的 40% 留余量） |
| `NOTE_LIMIT` | `250000` | Zotero 单条笔记正文硬上限 |
| `TITLE_PREFIX` / `TOMB_TITLE_PREFIX` | 见上 | 笔记标题前缀 |
| `LOCAL_FIELD_PREFIX` | `'local'` | 以此开头的记录字段视为本机匹配状态，不跨设备 |
| `LOCAL_FIELDS` | `localLevel/localItemID/localLibraryID/localConflicts/localReason` | 本地匹配字段全集（合并时用） |
| `PAPER_FIELDS` | `title/year/authors/venue/doi/citationCount/url` | 写进 `papers` 的元数据字段与固定顺序 |
| `KEY_PATTERN` | `/^(u\|g):\d+:[A-Za-z0-9]{1,32}$/` | 可移植键：`u:<userID>:<itemKey>` 个人库 / `g:<groupID>:<itemKey>` 群组库（v1 不写但可解析） |
| `DEVICE_PATTERN` | `/^[A-Za-z0-9._:-]{1,64}$/` | `deviceId` 允许字符（要原样进入 div 属性，不能带引号/尖括号/换行） |

## 接口

### 可移植键

| 方法 | 说明 |
|---|---|
| `isValidKey(key)` | 是否符合 `KEY_PATTERN` |
| `isValidDeviceId(deviceId)` | 是否符合 `DEVICE_PATTERN` |
| `makeKey(kind, ownerID, itemKey)` | 组装 `kind + ':' + ownerID + ':' + itemKey`；`kind` 非 `u/g`、`ownerID` 非正整数或结果不合法时**抛错**（不把坏键写进笔记） |
| `parseKey(key)` | 返回 `{ kind, ownerID, itemKey }`；格式不符返回 `null`（解析远端未知数据不抛错） |
| `toLocalKey(key, libraryID)` | 可移植键 → `relations.js` 本地键 `<libraryID>-<itemKey>`；`key` 非法或 `libraryID` 非正整数返回 `''`（库归属由调用方按 `Zotero.Libraries` 决定，本函数不猜库号） |

### 编码底层（纯 JS，零宿主）

| 方法 | 说明 |
|---|---|
| `utf8ToBytes(str)` / `bytesToUtf8(bytes)` | UTF-8 ↔ 字节；孤立代理项按 U+FFFD 处理；非法序列/过长编码抛错。实现：编码预分配 `len*3` 的 `Uint8Array` 后 `slice` 收口；解码按 8192 码元分块 `String.fromCharCode.apply`（避免逐字符字符串拼接与参数栈溢出） |
| `b64Encode(bytes)` / `b64Decode(str)` | 标准 base64（带 `=` 填充）；非法字符/长度/填充抛错。实现：编码用 64 项码表直接写 `Uint8Array`，再按 8192 分块转 ASCII 字符串；解码用 128 项反查表，严格要求长度 `% 4 == 0`、`=` 只在末尾出现 1~2 个，非法字符抛「base64 字符非法」、长度不符抛「base64 文本非法」 |
| `sha256Hex(str \| Uint8Array)` | SHA-256 十六进制小写（64 位）；字符串先按 UTF-8 编码。压缩函数内联循环右移表达式（去掉了每轮的 `rotr` 闭包调用） |

自带这套实现是为了 Zotero 插件沙箱与 `node:vm` 裸上下文得到完全一致的结果，不赌宿主是否有 `btoa` / `TextEncoder` / `crypto.subtle`；单测与 `node:crypto` / `Buffer` 逐字节对照。阶段 5 只改实现不改变语义与输出，编解码热点优化后真实 667 条首次全量投影/编码从 18.2s 降到 3.7s（见 `docs/specs/cloud-sync.md` §4.7）。

### 投影与笔记编码

| 方法 | 说明 |
|---|---|
| `projectEntry(entry, papersTable)` | 把 relations 条目投影成载荷（见上）。`entry` 可为内存展开形状或磁盘紧凑形状，`papersTable` 为 `paperId → 元数据`（可省略）；输出字段顺序固定：`v, updatedAt, provider, seed, counts, [totals], [truncated], records, papers`（`provider/seed/counts` 缺省写 `null`） |
| `buildEntryHtml(key, updatedAt, sha, deviceId, part, total, chunk)` | 拼一条分片笔记 HTML（`part` 从 1 开始） |
| `buildTombstoneHtml(key, updatedAt, deviceId)` | 拼墓碑笔记 HTML |
| `encodeEntry(entry, opts)` | `entry = { key, deviceId, payload }`，`opts = { chunk }`（正整数，默认 `CHUNK`，`< 4` 抛错）。校验 key/deviceId/payload 为对象/`payload.v === 1`/`updatedAt` 为非负有限数；按切片生成 `notes[]`，每片正文 `>= NOTE_LIMIT` 抛错。返回 `{ key, updatedAt, deviceId, sha, jsonLen, b64Len, total, notes }`（`updatedAt` 取整到毫秒） |
| `encodeTombstone(key, removedAt, deviceId)` | 校验 key/deviceId/时间戳后返回墓碑 HTML 字符串（时间戳取整） |
| `parseAttrs(attrText)` | 解析 `name="value"` 属性对 → 对象（仅 `[a-z][a-z0-9-]*`） |
| `parseNote(html)` | 解析单条同步笔记；**普通笔记/未知 kind/属性不合法/结构不符一律返回 `null`**。条目分片返回 `{ format:'zgl-sync/1', kind:'entry', key, sha, updatedAt, deviceId, part, total, title, chunk }`（校验 `sha` 为 64 位小写 hex、`deviceId` 合法、`part/total` 合法且与 `<pre data-zgl-part>` 一致）；墓碑返回 `{ format, kind:'tomb', key, sha:null, updatedAt, deviceId, title }` |
| `decodeEntry(noteHtmlList)` | 把同一条目的分片拼回载荷并校验：逐条 `parseNote` → key/sha/deviceId/total 一致 → 无重复分片、无缺片 → base64/UTF-8 解码 → `sha256Hex(json) === sha` → `JSON.parse` → 载荷为对象、`v === 1`、`records` 为数组、`papers` 为对象、`payload.updatedAt === 片头 updatedAt`。返回 `{ ok, errors, key?, updatedAt?, deviceId?, sha?, payload }`；任一步失败 `ok=false`、`payload=null`（`errors` 为中文原因列表；全无分片时不含 `key`） |

### 合并判定

| 方法 | 说明 |
|---|---|
| `mergeDecision(local, remote)` | 两个副本 `{ updatedAt, deviceId, sha, tombstone }` 谁赢：`local` / `remote`。规则按序：① `updatedAt` 大者；② 同刻墓碑胜活条目；③ 同刻 `deviceId` 字典序大者；④ 同刻同设备 `sha` 字典序大者（相等判 `local`）。`local` 为假返回 `'remote'`，`remote` 为假返回 `'local'`。对参数对称：`mergeDecision(a,b)` 与 `mergeDecision(b,a)` 结论相反（完全相同副本都判 `local`，即无需改写），两端各以自己为 `local` 调用必选同一赢家 |

## 使用方与约束

- 调用方：`sync-merge.js`（`mergeDecision`、`projectEntry`、`PAPER_FIELDS/LOCAL_*`）、`sync-store.js`（`parseNote`、`decodeEntry`、`isValidDeviceId`）、`sync.js`（`projectEntry`、`sha256Hex`、`encodeEntry`、`encodeTombstone`、`makeKey/parseKey`、`mergeDecision`）。
- **写入前校验优于事后失败**：`encodeEntry` / `encodeTombstone` 对非法 key、deviceId、版本、时间戳、超长笔记直接抛错。
- **未知格式不误判**：`parseNote` 对未知 `kind` 返回 `null`（普通笔记不计入未知同步笔记）；`decodeEntry` 对未知 `v`、坏结构返回 `ok=false`，由编排层忽略并保留原笔记（不覆盖不删除）。
- 改载荷字段顺序或元数据字段会改变 `sha`，两端必须同步升级格式版本（`PAYLOAD_VERSION`）。
