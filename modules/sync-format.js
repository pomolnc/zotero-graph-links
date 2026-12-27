/**
 * 云端同步 · 笔记格式与编解码（纯 JS，零 Zotero / 零宿主依赖）
 *
 * 为什么是「笔记」：Zotero 官方同步只认自己的对象模型（条目/笔记/分类），没有插件 KV，
 * 也没有自定义对象类型；插件在别的设备上唯一能读到的落点，就是个人文库里的独立笔记。
 * 于是把关系条目投影成 JSON → base64 → 塞进一条（或多条）普通笔记，交给 Zotero 数据同步。
 *
 * 格式（v1，标记 `zgl-sync/1`）：
 *   首行  <div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="u:…:KEY"
 *              data-zgl-rev="<updatedAt ms>" data-zgl-device="…" data-zgl-sha="<64hex>"
 *              data-zgl-part="i/n">ZGL 同步数据 · <key> · i/n</div>
 *   次行  <pre data-zgl-part="i">BASE64</pre>
 *   墓碑  <div data-zgl-sync="1" data-zgl-kind="tomb" data-zgl-key="…" data-zgl-rev="…"
 *              data-zgl-device="…">ZGL 同步数据 · 已移除 · <key></div>（没有 <pre>）
 *
 * 为什么 base64 而不是 JSON 原文：base64 只有 [A-Za-z0-9+/=]，放进 <pre> 不会被 HTML
 * 解析器改写（真机 100,307 字符笔记经 Web API 回读逐字符一致）；sha256 校验的是解码后的
 * JSON 原文，任何一处被改写/截断都会在校验和上暴露。
 *
 * 为什么自带 utf8/base64/sha256：这段代码要在 Zotero 插件沙箱与 node:vm 裸上下文里得出
 * 完全一致的结果，不赌宿主有没有 btoa/TextEncoder/crypto.subtle；单测用 node:crypto 对照。
 *
 * 本文件不读文件、不碰 Zotero，只做纯计算；调用方见 docs/specs/cloud-sync.md。
 */
var ZoteroGraphSyncFormat = {
  FORMAT: 'zgl-sync/1',
  /** 载荷 JSON 的 schema 版本；未知版本一律不解析（前向兼容）。 */
  PAYLOAD_VERSION: 1,
  /** 单条笔记的 base64 载荷上限（字符）。Zotero 笔记字段硬上限 250,000，取 40% 留余量。 */
  CHUNK: 100000,
  /** Zotero 单条笔记正文的硬上限；encodeEntry 据此在写入前拦截，而不是等同步失败。 */
  NOTE_LIMIT: 250000,
  TITLE_PREFIX: 'ZGL 同步数据 · ',
  TOMB_TITLE_PREFIX: 'ZGL 同步数据 · 已移除 · ',
  /** 记录里以 local 开头的字段（本地匹配状态）不跨设备，投影时剥掉。 */
  LOCAL_FIELD_PREFIX: 'local',
  LOCAL_FIELDS: ['localLevel', 'localItemID', 'localLibraryID', 'localConflicts', 'localReason'],
  /** 写进 papers 表的元数据字段；顺序固定，JSON 串两端一致，sha256 才有跨设备可比性。 */
  PAPER_FIELDS: ['title', 'year', 'authors', 'venue', 'doi', 'citationCount', 'url'],
  /** 可移植键：u:<userID>:<itemKey>（个人库）或 g:<groupID>:<itemKey>（群组库，v1 不写但可解析）。 */
  KEY_PATTERN: /^(u|g):\d+:[A-Za-z0-9]{1,32}$/,
  /** 设备标识只允许安全字符：要原样进入 div 属性，不能带引号/尖括号/换行。 */
  DEVICE_PATTERN: /^[A-Za-z0-9._:-]{1,64}$/,

  // ---------- 可移植键 ----------

  isValidKey(key) {
    return typeof key === 'string' && this.KEY_PATTERN.test(key);
  },

  isValidDeviceId(deviceId) {
    return typeof deviceId === 'string' && this.DEVICE_PATTERN.test(deviceId);
  },

  /** 构造可移植键；非法输入抛错而不是返回空串，免得把坏键写进笔记。 */
  makeKey(kind, ownerID, itemKey) {
    const k = String(kind || 'u');
    const owner = Number(ownerID);
    const item = String(itemKey || '');
    if (k !== 'u' && k !== 'g') throw new Error('同步键类型非法：' + kind);
    if (!Number.isInteger(owner) || owner <= 0) throw new Error('同步键 ownerID 非法：' + ownerID);
    const key = k + ':' + owner + ':' + item;
    if (!this.isValidKey(key)) throw new Error('同步键非法：' + key);
    return key;
  },

  /** 解析可移植键；格式不符返回 null（不抛错：解析远端未知数据时用）。 */
  parseKey(key) {
    if (!this.isValidKey(key)) return null;
    const parts = key.split(':');
    return { kind: parts[0], ownerID: Number(parts[1]), itemKey: parts[2] };
  },

  /**
   * 可移植键 → relations.js 的本地键 `<libraryID>-<itemKey>`。
   * 库归属（个人库还是某个群组库）由调用方按 Zotero.Libraries 决定并传入 libraryID；
   * 本函数只做拼装，不猜库号。
   */
  toLocalKey(key, libraryID) {
    const parsed = this.parseKey(key);
    const lib = Number(libraryID);
    if (!parsed || !Number.isInteger(lib) || lib <= 0) return '';
    return lib + '-' + parsed.itemKey;
  },

  // ---------- 编码底层（纯 JS，零宿主依赖） ----------

  utf8ToBytes(str) {
    const s = String(str);
    const len = s.length;
    // 一次分配（BMP 每字符最多 3 字节；代理对 2 字符 4 字节也放得下），写完再裁到实际长度
    const out = new Uint8Array(len * 3);
    let p = 0;
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) {
        out[p++] = c;
      }
      else if (c < 0x800) {
        out[p++] = 0xC0 | (c >> 6);
        out[p++] = 0x80 | (c & 0x3F);
      }
      else if (c >= 0xD800 && c <= 0xDBFF) {
        const c2 = i + 1 < len ? s.charCodeAt(i + 1) : 0;
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          const cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
          out[p++] = 0xF0 | (cp >> 18);
          out[p++] = 0x80 | ((cp >> 12) & 0x3F);
          out[p++] = 0x80 | ((cp >> 6) & 0x3F);
          out[p++] = 0x80 | (cp & 0x3F);
          i++;
        }
        else {
          out[p++] = 0xEF; out[p++] = 0xBF; out[p++] = 0xBD;
        }
      }
      else if (c >= 0xDC00 && c <= 0xDFFF) {
        out[p++] = 0xEF; out[p++] = 0xBF; out[p++] = 0xBD;
      }
      else {
        out[p++] = 0xE0 | (c >> 12);
        out[p++] = 0x80 | ((c >> 6) & 0x3F);
        out[p++] = 0x80 | (c & 0x3F);
      }
    }
    return out.slice(0, p);
  },

  bytesToUtf8(bytes) {
    const len = bytes.length;
    const parts = [];
    let units = [];
    const flush = () => {
      if (!units.length) return;
      parts.push(String.fromCharCode.apply(null, units));
      units = [];
    };
    let i = 0;
    while (i < len) {
      const b0 = bytes[i];
      let cp;
      if (b0 < 0x80) { cp = b0; i += 1; }
      else if ((b0 & 0xE0) === 0xC0) {
        if (i + 1 >= len || (bytes[i + 1] & 0xC0) !== 0x80) throw new Error('UTF-8 序列非法 @' + i);
        cp = ((b0 & 0x1F) << 6) | (bytes[i + 1] & 0x3F);
        if (cp < 0x80) throw new Error('UTF-8 过长编码 @' + i);
        i += 2;
      }
      else if ((b0 & 0xF0) === 0xE0) {
        if (i + 2 >= len || (bytes[i + 1] & 0xC0) !== 0x80 || (bytes[i + 2] & 0xC0) !== 0x80) {
          throw new Error('UTF-8 序列非法 @' + i);
        }
        cp = ((b0 & 0x0F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F);
        if (cp < 0x800) throw new Error('UTF-8 过长编码 @' + i);
        if (cp >= 0xD800 && cp <= 0xDFFF) throw new Error('UTF-8 代理区码点 @' + i);
        i += 3;
      }
      else if ((b0 & 0xF8) === 0xF0) {
        if (i + 3 >= len || (bytes[i + 1] & 0xC0) !== 0x80
          || (bytes[i + 2] & 0xC0) !== 0x80 || (bytes[i + 3] & 0xC0) !== 0x80) {
          throw new Error('UTF-8 序列非法 @' + i);
        }
        cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3F) << 12) | ((bytes[i + 2] & 0x3F) << 6)
          | (bytes[i + 3] & 0x3F);
        if (cp < 0x10000 || cp > 0x10FFFF) throw new Error('UTF-8 码点越界 @' + i);
        i += 4;
      }
      else throw new Error('UTF-8 首字节非法 @' + i);
      if (cp <= 0xFFFF) units.push(cp);
      else {
        const v = cp - 0x10000;
        units.push(0xD800 + (v >> 10), 0xDC00 + (v & 0x3FF));
      }
      if (units.length >= 8192) flush();
    }
    flush();
    return parts.join('');
  },

  B64_ALPHABET: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
  _B64_CODES: null,
  _B64_DEC: null,

  /** 字母表各字符的 ASCII 码（编码时避免逐字符拼字符串）。 */
  _b64Codes() {
    if (this._B64_CODES) return this._B64_CODES;
    const A = this.B64_ALPHABET;
    const codes = new Array(A.length);
    for (let i = 0; i < A.length; i++) codes[i] = A.charCodeAt(i);
    this._B64_CODES = codes;
    return codes;
  },

  /** 128 项反查表：字符码 → 6 位值（非法字符 -1），避免解码时每个字符 indexOf。 */
  _b64DecTable() {
    if (this._B64_DEC) return this._B64_DEC;
    const T = new Array(128);
    for (let i = 0; i < 128; i++) T[i] = -1;
    const A = this.B64_ALPHABET;
    for (let i = 0; i < A.length; i++) T[A.charCodeAt(i)] = i;
    this._B64_DEC = T;
    return T;
  },

  /** ASCII 字节数组 → 字符串（分块 fromCharCode，避免逐字符拼接）。 */
  _asciiToString(bytes) {
    const parts = [];
    const CHUNK = 8192;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const end = Math.min(bytes.length, i + CHUNK);
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, end)));
    }
    return parts.join('');
  },

  b64Encode(bytes) {
    const C = this._b64Codes();
    const len = bytes.length;
    const out = new Uint8Array(Math.ceil(len / 3) * 4);
    let j = 0;
    const full = len - (len % 3);
    for (let i = 0; i < full; i += 3) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      out[j++] = C[b0 >> 2];
      out[j++] = C[((b0 & 3) << 4) | (b1 >> 4)];
      out[j++] = C[((b1 & 15) << 2) | (b2 >> 6)];
      out[j++] = C[b2 & 63];
    }
    const rem = len - full;
    if (rem === 1) {
      const b0 = bytes[full];
      out[j++] = C[b0 >> 2];
      out[j++] = C[(b0 & 3) << 4];
      out[j++] = 61;
      out[j++] = 61;
    }
    else if (rem === 2) {
      const b0 = bytes[full];
      const b1 = bytes[full + 1];
      out[j++] = C[b0 >> 2];
      out[j++] = C[((b0 & 3) << 4) | (b1 >> 4)];
      out[j++] = C[(b1 & 15) << 2];
      out[j++] = 61;
    }
    return this._asciiToString(out);
  },

  b64Decode(str) {
    if (typeof str !== 'string' || str.length % 4 !== 0) throw new Error('base64 文本非法');
    const len = str.length;
    if (!len) return new Uint8Array(0);
    const T = this._b64DecTable();
    // 允许的填充只有末尾 1~2 个 '='；其它位置出现 '=' 或非法字符都在下面按非法处理
    let pad = 0;
    if (str.charCodeAt(len - 1) === 61) pad++;
    if (str.charCodeAt(len - 2) === 61) pad++;
    const out = new Uint8Array((len >> 2) * 3 - pad);
    let j = 0;
    for (let i = 0; i < len; i += 4) {
      const q0 = str.charCodeAt(i);
      const q1 = str.charCodeAt(i + 1);
      const q2 = str.charCodeAt(i + 2);
      const q3 = str.charCodeAt(i + 3);
      const c0 = q0 < 128 ? T[q0] : -1;
      const c1 = q1 < 128 ? T[q1] : -1;
      const isEq2 = q2 === 61;
      const isEq3 = q3 === 61;
      const c2 = isEq2 ? 0 : (q2 < 128 ? T[q2] : -1);
      const c3 = isEq3 ? 0 : (q3 < 128 ? T[q3] : -1);
      if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('base64 字符非法');
      if ((isEq2 || isEq3) && i + 4 !== len) throw new Error('base64 文本非法');
      if (isEq2 && !isEq3) throw new Error('base64 文本非法');
      out[j++] = (c0 << 2) | (c1 >> 4);
      if (!isEq2) out[j++] = ((c1 & 15) << 4) | (c2 >> 2);
      if (!isEq3) out[j++] = ((c2 & 3) << 6) | c3;
    }
    if (j !== out.length) throw new Error('base64 文本非法');
    return out;
  },

  SHA256_K: [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ],

  sha256Hex(str) {
    const bytes = typeof str === 'string' ? this.utf8ToBytes(str) : str;
    const K = this.SHA256_K;
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const len = bytes.length;
    const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
    padded.set(bytes);
    padded[len] = 0x80;
    const bitLen = len * 8;
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    const tail = padded.length - 8;
    padded[tail] = (hi >>> 24) & 0xff;
    padded[tail + 1] = (hi >>> 16) & 0xff;
    padded[tail + 2] = (hi >>> 8) & 0xff;
    padded[tail + 3] = hi & 0xff;
    padded[tail + 4] = (lo >>> 24) & 0xff;
    padded[tail + 5] = (lo >>> 16) & 0xff;
    padded[tail + 6] = (lo >>> 8) & 0xff;
    padded[tail + 7] = lo & 0xff;
    const W = new Uint32Array(64);
    for (let off = 0; off < padded.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        W[i] = ((padded[off + i * 4] << 24) | (padded[off + i * 4 + 1] << 16)
          | (padded[off + i * 4 + 2] << 8) | padded[off + i * 4 + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const w15 = W[i - 15];
        const w2 = W[i - 2];
        const s0 = (((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)) >>> 0;
        const s1 = (((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)) >>> 0;
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
        const ch = ((e & f) ^ (~e & g)) >>> 0;
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0; H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(x => x.toString(16).padStart(8, '0')).join('');
  },

  // ---------- 投影 ----------

  /**
   * 把 relations 条目投影成可跨设备传输的载荷：
   * - 记录剥离所有 local* 字段（本地匹配状态只在产生它的设备上有效）；
   * - 记录的文献元数据（PAPER_FIELDS）也不留在记录里，统一进 papers 表——这样无论入参是
   *   磁盘紧凑形状还是内存展开形状，投影出的 JSON 逐字符一致（sha 才能跨设备比较/回声判定）；
   *   只有没有 paperId 的记录无处可放元数据，才原样保留在记录里；
   * - 附带该条目记录引用到的 papers 元数据（只取 PAPER_FIELDS），合并时不必依赖对方的 papers 表；
   * - totals/truncated 存在时一并带上：它们是「数据源返回了多少、截掉了多少」的用户可见信息，
   *   纯投影应无损（spike 原型漏了这两个字段，合入另一台设备后会丢截断提示）。
   * 输出字段顺序固定（v, updatedAt, provider, seed, counts, [totals], [truncated], records, papers），
   * 两端 JSON 串一致，sha256 才有跨设备可比性。
   */
  projectEntry(entry, papersTable) {
    const src = entry || {};
    const srcRecs = Array.isArray(src.records) ? src.records : [];
    const table = (papersTable && typeof papersTable === 'object') ? papersTable : {};
    const records = [];
    const papers = {};
    for (const r of srcRecs) {
      const o = {};
      const paperId = r && r.paperId ? String(r.paperId) : '';
      const inlineMeta = !paperId;
      for (const k of Object.keys(r || {})) {
        if (k.startsWith(this.LOCAL_FIELD_PREFIX)) continue;
        if (!inlineMeta && this.PAPER_FIELDS.indexOf(k) !== -1) continue;
        o[k] = r[k];
      }
      records.push(o);
      const id = paperId;
      if (id && table[id] && !Object.prototype.hasOwnProperty.call(papers, id)) {
        const meta = table[id];
        const copy = {};
        for (const field of this.PAPER_FIELDS) {
          if (meta[field] !== undefined) copy[field] = meta[field];
        }
        papers[id] = copy;
      }
    }
    const out = {
      v: this.PAYLOAD_VERSION,
      updatedAt: Number(src.updatedAt) || 0,
      provider: src.provider === undefined ? null : src.provider,
      seed: src.seed === undefined ? null : src.seed,
      counts: src.counts === undefined ? null : src.counts
    };
    if (src.totals !== undefined) out.totals = src.totals;
    if (src.truncated !== undefined) out.truncated = src.truncated;
    out.records = records;
    out.papers = papers;
    return out;
  },

  // ---------- 笔记编码 / 解析 ----------

  buildEntryHtml(key, updatedAt, sha, deviceId, part, total, chunk) {
    const title = this.TITLE_PREFIX + key + ' · ' + part + '/' + total;
    return '<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="' + key + '"'
      + ' data-zgl-rev="' + updatedAt + '" data-zgl-device="' + deviceId + '"'
      + ' data-zgl-sha="' + sha + '" data-zgl-part="' + part + '/' + total + '">'
      + title + '</div>\n<pre data-zgl-part="' + part + '">' + chunk + '</pre>';
  },

  buildTombstoneHtml(key, updatedAt, deviceId) {
    const title = this.TOMB_TITLE_PREFIX + key;
    return '<div data-zgl-sync="1" data-zgl-kind="tomb" data-zgl-key="' + key + '"'
      + ' data-zgl-rev="' + updatedAt + '" data-zgl-device="' + deviceId + '">'
      + title + '</div>';
  },

  /**
   * 一条条目 → 若干条笔记 HTML。每片 ≤ chunk 字符 base64，片头自带 key/rev/device/sha/part。
   * 返回 { key, updatedAt, deviceId, sha, jsonLen, b64Len, total, notes: [html...] }。
   */
  encodeEntry(entry, opts) {
    const options = opts || {};
    const chunkSize = Number(options.chunk) > 0 ? Math.floor(Number(options.chunk)) : this.CHUNK;
    if (chunkSize < 4) throw new Error('分片大小过小：' + chunkSize);
    const key = entry && entry.key;
    const deviceId = entry && entry.deviceId;
    const payload = entry && entry.payload;
    if (!this.isValidKey(key)) throw new Error('条目 key 缺失或非法：' + key);
    if (!this.isValidDeviceId(deviceId)) throw new Error('deviceId 缺失或非法：' + deviceId);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('载荷必须是对象');
    }
    if (Number(payload.v) !== this.PAYLOAD_VERSION) {
      throw new Error('载荷版本不受支持：' + payload.v);
    }
    const updatedAt = Number(payload.updatedAt);
    if (!Number.isFinite(updatedAt) || updatedAt < 0) {
      throw new Error('载荷 updatedAt 非法：' + payload.updatedAt);
    }
    const ts = Math.floor(updatedAt);
    const json = JSON.stringify(payload);
    const sha = this.sha256Hex(json);
    // base64 载荷只含 [A-Za-z0-9+/=]，直接放进 <pre> 不会被 HTML 解析器改写
    const b64 = this.b64Encode(this.utf8ToBytes(json));
    const total = Math.max(1, Math.ceil(b64.length / chunkSize));
    const notes = [];
    for (let i = 0; i < total; i++) {
      const chunk = b64.slice(i * chunkSize, (i + 1) * chunkSize);
      const html = this.buildEntryHtml(key, ts, sha, deviceId, i + 1, total, chunk);
      // Zotero 会拒绝超过 250,000 字符的笔记正文；宁可在这里抛错，也不要写到一半被同步打回
      if (html.length >= this.NOTE_LIMIT) {
        throw new Error('单条同步笔记超过 Zotero 上限（' + html.length + ' ≥ ' + this.NOTE_LIMIT + '）');
      }
      notes.push(html);
    }
    return { key, updatedAt: ts, deviceId, sha, jsonLen: json.length, b64Len: b64.length, total, notes };
  },

  encodeTombstone(key, removedAt, deviceId) {
    if (!this.isValidKey(key)) throw new Error('条目 key 缺失或非法：' + key);
    if (!this.isValidDeviceId(deviceId)) throw new Error('deviceId 缺失或非法：' + deviceId);
    const ts = Number(removedAt);
    if (!Number.isFinite(ts) || ts < 0) throw new Error('墓碑时间戳非法：' + removedAt);
    return this.buildTombstoneHtml(key, Math.floor(ts), deviceId);
  },

  parseAttrs(attrText) {
    const attrs = {};
    const re = /([a-z][a-z0-9-]*)="([^"]*)"/g;
    let m;
    while ((m = re.exec(attrText))) attrs[m[1]] = m[2];
    return attrs;
  },

  /**
   * 解析单条同步笔记 HTML；不是本格式（普通笔记、未知 kind、键非法）返回 null。
   * 返回对象形状：{ format, kind, key, sha, updatedAt, deviceId, part, total, title, chunk }，
   * 墓碑没有 part/total/chunk，sha 为 null。
   */
  parseNote(html) {
    if (typeof html !== 'string') return null;
    const text = html.trim();
    const entry = /^<div ([^>]*)>([^<]*)<\/div>\n<pre data-zgl-part="(\d+)">([^<]*)<\/pre>$/.exec(text);
    if (entry) {
      const attrs = this.parseAttrs(entry[1]);
      if (attrs['data-zgl-sync'] !== '1' || attrs['data-zgl-kind'] !== 'entry') return null;
      const key = attrs['data-zgl-key'];
      const sha = attrs['data-zgl-sha'];
      const deviceId = attrs['data-zgl-device'] || '';
      const partAttr = attrs['data-zgl-part'] || '';
      const [p, t] = partAttr.split('/').map(Number);
      if (!this.isValidKey(key) || !/^[0-9a-f]{64}$/.test(sha || '')) return null;
      if (!this.isValidDeviceId(deviceId)) return null;
      if (!(p >= 1 && t >= 1 && p <= t) || Number(entry[3]) !== p) return null;
      return {
        format: this.FORMAT, kind: 'entry', key, sha,
        updatedAt: Number(attrs['data-zgl-rev']) || 0,
        deviceId, part: p, total: t, title: entry[2], chunk: entry[4]
      };
    }
    const tomb = /^<div ([^>]*)>([^<]*)<\/div>$/.exec(text);
    if (tomb) {
      const attrs = this.parseAttrs(tomb[1]);
      if (attrs['data-zgl-sync'] !== '1' || attrs['data-zgl-kind'] !== 'tomb') return null;
      const key = attrs['data-zgl-key'];
      const deviceId = attrs['data-zgl-device'] || '';
      if (!this.isValidKey(key) || !this.isValidDeviceId(deviceId)) return null;
      return {
        format: this.FORMAT, kind: 'tomb', key, sha: null,
        updatedAt: Number(attrs['data-zgl-rev']) || 0,
        deviceId, title: tomb[2]
      };
    }
    return null;
  },

  /**
   * 把同一条目的若干笔记 HTML 拼回条目载荷并做完整性校验。
   * 返回 { ok, errors, key, updatedAt, deviceId, sha, payload }；任何一步不过 ok=false。
   */
  decodeEntry(noteHtmlList) {
    const errors = [];
    const parsed = [];
    for (const html of (noteHtmlList || [])) {
      const p = this.parseNote(html);
      if (!p) { errors.push('笔记格式不匹配'); continue; }
      if (p.kind !== 'entry') { errors.push('不是条目分片（kind=' + p.kind + '）'); continue; }
      parsed.push(p);
    }
    if (!parsed.length) return { ok: false, errors: errors.length ? errors : ['没有可解析的分片'], payload: null };
    const first = parsed[0];
    for (const p of parsed) {
      if (p.key !== first.key) errors.push('分片 key 不一致');
      if (p.sha !== first.sha) errors.push('分片 sha 不一致');
      if (p.deviceId !== first.deviceId) errors.push('分片 deviceId 不一致');
      if (p.total !== first.total) errors.push('分片 total 不一致');
    }
    if (errors.length) return { ok: false, errors, key: first.key, payload: null };
    const byPart = new Map();
    for (const p of parsed) {
      if (byPart.has(p.part)) { errors.push('分片重复: ' + p.part); continue; }
      byPart.set(p.part, p.chunk);
    }
    for (let i = 1; i <= first.total; i++) {
      if (!byPart.has(i)) errors.push('缺少分片: ' + i);
    }
    if (errors.length) return { ok: false, errors, key: first.key, payload: null };
    let b64 = '';
    for (let i = 1; i <= first.total; i++) b64 += byPart.get(i);
    let json;
    try {
      json = this.bytesToUtf8(this.b64Decode(b64));
    }
    catch (e) {
      return { ok: false, errors: ['载荷解码失败: ' + e.message], key: first.key, payload: null };
    }
    const sha = this.sha256Hex(json);
    if (sha !== first.sha) {
      return { ok: false, errors: ['校验和不匹配'], key: first.key, payload: null };
    }
    let payload;
    try { payload = JSON.parse(json); }
    catch (e) {
      return { ok: false, errors: ['JSON 解析失败: ' + e.message], key: first.key, payload: null };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, errors: ['载荷结构非法'], key: first.key, payload: null };
    }
    if (Number(payload.v) !== this.PAYLOAD_VERSION) {
      return { ok: false, errors: ['载荷版本不受支持: ' + payload.v], key: first.key, payload: null };
    }
    if (!Array.isArray(payload.records)
      || !payload.papers || typeof payload.papers !== 'object' || Array.isArray(payload.papers)) {
      return { ok: false, errors: ['载荷结构非法'], key: first.key, payload: null };
    }
    if (Number(payload.updatedAt) !== first.updatedAt) {
      return { ok: false, errors: ['updatedAt 与片头不一致'], key: first.key, payload: null };
    }
    return {
      ok: true, errors: [], key: first.key, updatedAt: first.updatedAt,
      deviceId: first.deviceId, sha, payload
    };
  },

  // ---------- 合并判定 ----------

  /**
   * 两条设备副本（{ updatedAt, deviceId, sha, tombstone }）谁赢。
   * 规则：updatedAt 大者优先 → 同刻墓碑优先 → deviceId 字典序大者 → sha 字典序大者。
   * 对参数顺序对称：mergeDecision(a, b) 与 mergeDecision(b, a) 结论相反（完全相同的副本都判 'local'，即无需改写）。
   * 两台设备各自以自己的本地副本为 local、对方为 remote 调用，必选出同一个赢家。
   */
  mergeDecision(local, remote) {
    if (!local) return 'remote';
    if (!remote) return 'local';
    const lu = Number(local.updatedAt) || 0;
    const ru = Number(remote.updatedAt) || 0;
    if (lu !== ru) return lu > ru ? 'local' : 'remote';
    const lt = !!local.tombstone;
    const rt = !!remote.tombstone;
    if (lt !== rt) return lt ? 'local' : 'remote';
    const ld = String(local.deviceId || '');
    const rd = String(remote.deviceId || '');
    if (ld !== rd) return ld > rd ? 'local' : 'remote';
    const ls = String(local.sha || '');
    const rs = String(remote.sha || '');
    return ls >= rs ? 'local' : 'remote';
  }
};
