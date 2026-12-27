/**
 * 云端同步可行性验证 · 格式与合并原型（**spike 原型，未被插件加载**）
 *
 * 目的只有一个：在不动生产模块的前提下，用真实 relations.json 验证三件事能否成立：
 *   1. 一条条目的同步投影（剥离本地字段 + 附带被引文献元数据）编码成「HTML 笔记」后，
 *      在 100,000 字符分片下能无损往返，且能自校验（sha256）；
 *   2. 纯 JS 的 utf8/base64/sha256 不依赖宿主 btoa/TextEncoder/crypto.subtle，
 *      在 node:vm 裸上下文与 Zotero 插件沙箱里行为一致；
 *   3. 两条设备副本的合并判定（updatedAt 新者胜、同刻按 deviceId/sha 决胜、墓碑优先）
 *      对参数顺序对称，两端得出同一结论。
 *
 * 原型通过不代表可以直接进生产：真机同步链路另见同目录 real-machine-probe.js
 * 与 docs/specs/cloud-sync.md 的「可行性验证」一节。
 */
var ZoteroGraphSyncSpike = {
  FORMAT: 'zgl-sync/1',
  /** 单条笔记的 base64 载荷上限（字符）。Zotero 笔记字段硬上限 250,000 字符，取 40% 留余量。 */
  CHUNK: 100000,
  ENTRY_TITLE_PREFIX: 'ZGL 同步数据 · ',
  TOMB_TITLE_PREFIX: 'ZGL 同步数据 · 已移除 · ',
  LOCAL_FIELD_PREFIX: 'local',

  // ---------- 编码底层（纯 JS，零宿主依赖） ----------

  utf8ToBytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) {
        const c2 = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
          i++;
        }
        else c = 0xFFFD;
      }
      else if (c >= 0xDC00 && c <= 0xDFFF) c = 0xFFFD;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      else {
        out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 0x3F), 0x80 | ((c >> 6) & 0x3F),
          0x80 | (c & 0x3F));
      }
    }
    return new Uint8Array(out);
  },

  bytesToUtf8(bytes) {
    let out = '';
    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i];
      let cp;
      if (b0 < 0x80) { cp = b0; i += 1; }
      else if ((b0 & 0xE0) === 0xC0) {
        if (i + 1 >= bytes.length || (bytes[i + 1] & 0xC0) !== 0x80) throw new Error('UTF-8 序列非法 @' + i);
        cp = ((b0 & 0x1F) << 6) | (bytes[i + 1] & 0x3F);
        if (cp < 0x80) throw new Error('UTF-8 过长编码 @' + i);
        i += 2;
      }
      else if ((b0 & 0xF0) === 0xE0) {
        if (i + 2 >= bytes.length || (bytes[i + 1] & 0xC0) !== 0x80 || (bytes[i + 2] & 0xC0) !== 0x80) {
          throw new Error('UTF-8 序列非法 @' + i);
        }
        cp = ((b0 & 0x0F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F);
        if (cp < 0x800) throw new Error('UTF-8 过长编码 @' + i);
        if (cp >= 0xD800 && cp <= 0xDFFF) throw new Error('UTF-8 代理区码点 @' + i);
        i += 3;
      }
      else if ((b0 & 0xF8) === 0xF0) {
        if (i + 3 >= bytes.length || (bytes[i + 1] & 0xC0) !== 0x80
          || (bytes[i + 2] & 0xC0) !== 0x80 || (bytes[i + 3] & 0xC0) !== 0x80) {
          throw new Error('UTF-8 序列非法 @' + i);
        }
        cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3F) << 12) | ((bytes[i + 2] & 0x3F) << 6)
          | (bytes[i + 3] & 0x3F);
        if (cp < 0x10000 || cp > 0x10FFFF) throw new Error('UTF-8 码点越界 @' + i);
        i += 4;
      }
      else throw new Error('UTF-8 首字节非法 @' + i);
      out += String.fromCodePoint(cp);
    }
    return out;
  },

  B64_ALPHABET: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',

  b64Encode(bytes) {
    const T = this.B64_ALPHABET;
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : undefined;
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : undefined;
      out += T[b0 >> 2];
      out += T[((b0 & 3) << 4) | (b1 === undefined ? 0 : b1 >> 4)];
      out += b1 === undefined ? '=' : T[((b1 & 15) << 2) | (b2 === undefined ? 0 : b2 >> 6)];
      out += b2 === undefined ? '=' : T[b2 & 63];
    }
    return out;
  },

  b64Decode(str) {
    const T = this.B64_ALPHABET;
    if (typeof str !== 'string' || str.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(str)) {
      throw new Error('base64 文本非法');
    }
    const out = [];
    for (let i = 0; i < str.length; i += 4) {
      const c0 = T.indexOf(str[i]);
      const c1 = T.indexOf(str[i + 1]);
      const c2 = str[i + 2] === '=' ? 0 : T.indexOf(str[i + 2]);
      const c3 = str[i + 3] === '=' ? 0 : T.indexOf(str[i + 3]);
      if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('base64 字符非法');
      out.push((c0 << 2) | (c1 >> 4));
      if (str[i + 2] !== '=') out.push(((c1 & 15) << 4) | (c2 >> 2));
      if (str[i + 3] !== '=') out.push(((c2 & 3) << 6) | c3);
    }
    return new Uint8Array(out);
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
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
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
        const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
        const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = ((e & f) ^ (~e & g)) >>> 0;
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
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
   * 把 relations v2 的条目投影成可跨设备传输的载荷：
   * - 记录剥离所有 local* 字段（本地匹配状态只在产生它的设备上有效）；
   * - 附带该条目记录引用到的 papers 元数据（跨设备合并时不必依赖对方的 papers 表）。
   * 输出字段顺序固定，JSON 串两端一致，sha256 才有跨设备可比性。
   */
  projectEntry(entry, papersTable) {
    const src = entry || {};
    const srcRecs = Array.isArray(src.records) ? src.records : [];
    const records = [];
    const papers = {};
    for (const r of srcRecs) {
      const o = {};
      for (const k of Object.keys(r || {})) {
        if (k.startsWith(this.LOCAL_FIELD_PREFIX)) continue;
        o[k] = r[k];
      }
      records.push(o);
      const id = r && r.paperId;
      if (id && papersTable && papersTable[id] && !Object.prototype.hasOwnProperty.call(papers, id)) {
        papers[id] = papersTable[id];
      }
    }
    return {
      v: 1,
      updatedAt: Number(src.updatedAt) || 0,
      provider: src.provider === undefined ? null : src.provider,
      seed: src.seed === undefined ? null : src.seed,
      counts: src.counts === undefined ? null : src.counts,
      records,
      papers
    };
  },

  // ---------- 笔记编码 / 解析 ----------

  buildEntryHtml(key, payload, sha, deviceId, part, total, chunk) {
    const rev = String(Number(payload.updatedAt) || 0);
    const title = this.ENTRY_TITLE_PREFIX + key + ' · ' + part + '/' + total;
    return '<div data-zgl-sync="1" data-zgl-kind="entry" data-zgl-key="' + key + '"'
      + ' data-zgl-rev="' + rev + '" data-zgl-device="' + deviceId + '"'
      + ' data-zgl-sha="' + sha + '" data-zgl-part="' + part + '/' + total + '">'
      + title + '</div>\n<pre data-zgl-part="' + part + '">' + chunk + '</pre>';
  },

  buildTombstoneHtml(key, removedAt, deviceId) {
    const title = this.TOMB_TITLE_PREFIX + key;
    return '<div data-zgl-sync="1" data-zgl-kind="tomb" data-zgl-key="' + key + '"'
      + ' data-zgl-rev="' + String(Number(removedAt) || 0) + '" data-zgl-device="' + deviceId + '">'
      + title + '</div>';
  },

  /**
   * 一条条目 → 若干条笔记 HTML。每片 ≤ CHUNK 字符 base64，片头自带 key/rev/device/sha/part。
   * 返回 { key, updatedAt, sha, jsonLen, b64Len, total, notes: [html...] }。
   */
  encodeEntry(entry, opts) {
    const options = opts || {};
    const chunkSize = Number(options.chunk) > 0 ? Math.floor(Number(options.chunk)) : this.CHUNK;
    const key = entry.key;
    const deviceId = entry.deviceId || 'unknown';
    if (!key || /["<>\n]/.test(key)) throw new Error('条目 key 缺失或含非法字符');
    if (/["<>\n]/.test(deviceId)) throw new Error('deviceId 含非法字符');
    const payload = entry.payload;
    const json = JSON.stringify(payload);
    const sha = this.sha256Hex(json);
    // 换行/引号都在 JSON 里由 JSON.stringify 转义；base64 载荷只含 [A-Za-z0-9+/=]，
    // 直接放进 <pre> 不会被 HTML 解析器改写（真机已验 100,321 字符原文往返一致）。
    const b64 = this.b64Encode(this.utf8ToBytes(json));
    const total = Math.max(1, Math.ceil(b64.length / chunkSize));
    const notes = [];
    for (let i = 0; i < total; i++) {
      const chunk = b64.slice(i * chunkSize, (i + 1) * chunkSize);
      notes.push(this.buildEntryHtml(key, payload, sha, deviceId, i + 1, total, chunk));
    }
    return { key, updatedAt: Number(payload.updatedAt) || 0, deviceId, sha, jsonLen: json.length,
      b64Len: b64.length, total, notes };
  },

  encodeTombstone(key, removedAt, deviceId) {
    if (!key || /["<>\n]/.test(key)) throw new Error('条目 key 缺失或含非法字符');
    return this.buildTombstoneHtml(key, removedAt, deviceId || 'unknown');
  },

  parseAttrs(attrText) {
    const attrs = {};
    const re = /([a-z][a-z0-9-]*)="([^"]*)"/g;
    let m;
    while ((m = re.exec(attrText))) attrs[m[1]] = m[2];
    return attrs;
  },

  /** 解析单条同步笔记 HTML；不是本格式返回 null。 */
  parseNote(html) {
    if (typeof html !== 'string') return null;
    const text = html.trim();
    const entry = /^<div ([^>]*)>([^<]*)<\/div>\n<pre data-zgl-part="(\d+)">([^<]*)<\/pre>$/.exec(text);
    if (entry) {
      const attrs = this.parseAttrs(entry[1]);
      if (attrs['data-zgl-sync'] !== '1' || attrs['data-zgl-kind'] !== 'entry') return null;
      const key = attrs['data-zgl-key'];
      const sha = attrs['data-zgl-sha'];
      const partAttr = attrs['data-zgl-part'] || '';
      const [p, t] = partAttr.split('/').map(Number);
      if (!key || !/^[0-9a-f]{64}$/.test(sha || '')) return null;
      if (!(p >= 1 && t >= 1 && p <= t) || Number(entry[3]) !== p) return null;
      return {
        format: this.FORMAT, kind: 'entry', key, sha,
        updatedAt: Number(attrs['data-zgl-rev']) || 0,
        deviceId: attrs['data-zgl-device'] || '',
        part: p, total: t, title: entry[2], chunk: entry[4]
      };
    }
    const tomb = /^<div ([^>]*)>([^<]*)<\/div>$/.exec(text);
    if (tomb) {
      const attrs = this.parseAttrs(tomb[1]);
      if (attrs['data-zgl-sync'] !== '1' || attrs['data-zgl-kind'] !== 'tomb') return null;
      const key = attrs['data-zgl-key'];
      if (!key) return null;
      return {
        format: this.FORMAT, kind: 'tomb', key, sha: null,
        updatedAt: Number(attrs['data-zgl-rev']) || 0,
        deviceId: attrs['data-zgl-device'] || '', title: tomb[2]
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
      const bytes = this.b64Decode(b64);
      json = this.bytesToUtf8(bytes);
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
   * 对参数顺序对称：mergeDecision(a, b) 与 mergeDecision(b, a) 结论相反。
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
