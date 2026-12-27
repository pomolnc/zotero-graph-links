/**
 * 云端同步 · 远端载荷合入本地（纯函数，零 Zotero / 零宿主依赖）
 *
 * 分工：sync-format.js 负责「笔记 ↔ 载荷」与胜负判定；本文件负责「赢了之后怎么改写本地」。
 *
 * 为什么合并不能直接整条替换本地条目：
 *   - 同步载荷里没有 local* 字段（那是各设备自己的库内匹配结果，带过去就错了）；
 *     但本地那台设备已经匹配过的记录，合并完必须还记着「库内已收录/条目 ID/冲突数」，
 *     否则一次远端拉取就会让条目面板上几十条「库内」标记掉回「未收录」，总览也失真。
 *   - 远端可能新增了记录：本地没有匹配结果，置 localLevel='missing'，等下次本地索引匹配。
 *   - 远端删掉的记录：远端是胜者，本地对应记录随条目一起消失。
 *   - 文献元数据（papers）取并集：远端载荷带了它引用的元数据，本地记录里也存着展开后的元数据，
 *     按字段回退补齐（远端 > 本地记录 > 本地 papers 表），输出的记录是 relations.js 内存形状，
 *     可直接写进 relations.data.items，_compact 落盘时元数据会自动回到 papers 表。
 *
 * 这里只做纯计算、不改入参；写盘、广播、回声抑制由编排层（阶段 3）负责。
 */
var ZoteroGraphSyncMerge = {
  /** 新记录（本地从未匹配过）的本地匹配字段默认值。 */
  LOCAL_DEFAULTS: {
    localLevel: 'missing',
    localItemID: null,
    localLibraryID: null,
    localConflicts: 0,
    localReason: ''
  },

  _format() {
    if (typeof ZoteroGraphSyncFormat === 'undefined' || !ZoteroGraphSyncFormat) {
      throw new Error('ZoteroGraphSyncFormat 未加载，无法判断合并胜者');
    }
    return ZoteroGraphSyncFormat;
  },

  _clone(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  },

  /** 记录对齐键：`type + paperId`；同一键多次出现时按出现顺序加序号（真实数据里未见过重复）。 */
  _recordKey(record, seen) {
    const r = record || {};
    const base = String(r.type || '') + '\u0000' + String(r.paperId || '');
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : base + '\u0000#' + n;
  },

  /**
   * 记录元数据：远端载荷里的 papers 是胜者侧权威值；缺字段时按「本地记录（展开形状）> 本地 papers 表」
   * 回退，最后落到与 relations._expandRecord 一致的默认值。
   */
  _metaFor(paperId, remotePapers, localPapers, localRecord, remoteRecord) {
    const remote = (paperId && remotePapers && remotePapers[paperId])
      || (!paperId ? remoteRecord : null) || null;
    const localTable = (paperId && localPapers && localPapers[paperId]) || null;
    const pick = (field, fallback) => {
      if (remote && remote[field] !== undefined) return remote[field];
      if (localRecord && localRecord[field] !== undefined) return localRecord[field];
      if (localTable && localTable[field] !== undefined) return localTable[field];
      return fallback;
    };
    const out = {};
    const authors = pick('authors', []);
    const yearRaw = pick('year', null);
    out.title = String(pick('title', '(untitled)') || '(untitled)');
    out.year = (yearRaw === null || yearRaw === undefined || yearRaw === '') ? null : (Number(yearRaw) || null);
    out.authors = Array.isArray(authors) ? authors.slice() : [];
    out.venue = String(pick('venue', '') || '');
    out.doi = String(pick('doi', '') || '');
    out.citationCount = Number(pick('citationCount', 0) || 0);
    out.url = String(pick('url', '') || '');
    return out;
  },

  /** 一条远端记录 → relations 内存形状的记录：非本地字段取远端，本地匹配字段取本地同键记录。 */
  _buildRecord(remoteRecord, localRecord, remotePapers, localPapers) {
    const F = this._format();
    const rec = remoteRecord || {};
    const paperId = String(rec.paperId || '');
    const meta = this._metaFor(paperId, remotePapers, localPapers, localRecord, rec);
    const out = {
      type: rec.type,
      relation: rec.relation,
      direction: rec.direction,
      label: rec.label,
      paperId
    };
    for (const field of F.PAPER_FIELDS) out[field] = meta[field];
    for (const field of F.LOCAL_FIELDS) {
      if (localRecord && localRecord[field] !== undefined) out[field] = localRecord[field];
      else out[field] = this.LOCAL_DEFAULTS[field];
    }
    if (rec.mutual !== undefined) out.mutual = rec.mutual;
    // 远端记录里若有本模块不认识的额外非本地字段，原样带上（前向兼容），本地匹配字段一律不认
    for (const key of Object.keys(rec)) {
      if (out[key] !== undefined) continue;
      if (key.startsWith(F.LOCAL_FIELD_PREFIX)) continue;
      out[key] = rec[key];
    }
    return out;
  },

  /**
   * 本地条目引用到的 papers 子表。内存形状的记录自己带元数据，字段级优先；
   * 磁盘形状的紧凑记录没有元数据，退回 localPapers 表；都没有就留空由 projectEntry 跳过。
   */
  _localPapersTable(localEntry, localPapers) {
    const F = this._format();
    const table = {};
    for (const r of (Array.isArray(localEntry.records) ? localEntry.records : [])) {
      const id = r && r.paperId;
      if (!id || table[id]) continue;
      const external = (localPapers && localPapers[id]) || null;
      const meta = {};
      for (const field of F.PAPER_FIELDS) {
        if (r[field] !== undefined) meta[field] = r[field];
        else if (external && external[field] !== undefined) meta[field] = external[field];
      }
      if (Object.keys(meta).length) table[id] = meta;
    }
    return table;
  },

  /**
   * 把一条已解码的远端条目合入本地。
   *
   * 参数：
   *   localEntry    本地条目（relations.data.items[key]，内存展开形状或磁盘紧凑形状皆可）；没有传 null。
   *   remoteDecoded sync-format.decodeEntry 的返回值（必须 ok=true）。
   *   localPapers   本地 papers 表或其中的子集（paperId → 元数据）；可省略。
   *   opts          { localDeviceId, localSha }：本地副本的修订信息（来自同步状态），用于同刻决胜与回声判定；
   *                 本地从未上传过或拿不到就省略。
   *
   * 返回：
   *   {
   *     changed,   // 本地是否需要改写
   *     winner,    // 'local' | 'remote' | 'none'
   *     action,    // 'ignore'（本地胜）| 'noop'（远端胜但内容一致）| 'write'（写入 entry）
   *     entry,     // action='write' 时为合并后的新条目；否则为原 localEntry
   *     papers,    // 合并后该条目引用到的元数据（paperId → 元数据）；action≠'write' 时为空对象
   *     stats      // { recordsTotal, recordsAdded, recordsKeptLocal, recordsDropped }；action≠'write' 时为 null
   *   }
   */
  mergeRemoteEntry(localEntry, remoteDecoded, localPapers, opts) {
    const F = this._format();
    const options = opts || {};
    if (!remoteDecoded || remoteDecoded.ok !== true || !remoteDecoded.payload
      || typeof remoteDecoded.payload !== 'object' || Array.isArray(remoteDecoded.payload)) {
      throw new Error('远端条目未通过校验（decodeEntry 未返回 ok），不能合并');
    }
    const payload = remoteDecoded.payload;
    const remoteUpdatedAt = Number(payload.updatedAt) || 0;
    const remoteRev = {
      updatedAt: remoteUpdatedAt,
      deviceId: String(remoteDecoded.deviceId || ''),
      sha: String(remoteDecoded.sha || ''),
      tombstone: false
    };

    if (localEntry) {
      const localRev = {
        updatedAt: Number(localEntry.updatedAt) || 0,
        deviceId: String(options.localDeviceId || ''),
        sha: String(options.localSha || ''),
        tombstone: false
      };
      if (F.mergeDecision(localRev, remoteRev) === 'local') {
        return { changed: false, winner: 'local', action: 'ignore', entry: localEntry, papers: {}, stats: null };
      }
      // 判定上远端胜出，但内容可能与本地逐字段相同（例：本地还没记下上次同步的 sha/device）。
      // 用纯投影的 JSON 原文比较兜住这种「赢了却不用改」，避免无意义的写盘、广播与来回回荡。
      let equal = false;
      try {
        const localPayload = F.projectEntry(localEntry, this._localPapersTable(localEntry, localPapers));
        equal = JSON.stringify(localPayload) === JSON.stringify(payload);
      }
      catch (e) { equal = false; }
      if (equal) {
        return { changed: false, winner: 'remote', action: 'noop', entry: localEntry, papers: {}, stats: null };
      }
    }

    const remotePapers = (payload.papers && typeof payload.papers === 'object' && !Array.isArray(payload.papers))
      ? payload.papers
      : {};
    const remoteRecords = Array.isArray(payload.records) ? payload.records : [];
    const localRecords = (localEntry && Array.isArray(localEntry.records)) ? localEntry.records : [];

    const localSeen = new Map();
    const localByKey = new Map();
    for (const r of localRecords) {
      const rk = this._recordKey(r, localSeen);
      if (!localByKey.has(rk)) localByKey.set(rk, r);
    }
    const remoteSeen = new Map();
    const merged = [];
    const usedLocal = new Set();
    let added = 0;
    let kept = 0;
    for (const rec of remoteRecords) {
      const rk = this._recordKey(rec, remoteSeen);
      const localRec = localByKey.get(rk) || null;
      if (localRec) { kept++; usedLocal.add(rk); }
      else added++;
      merged.push(this._buildRecord(rec, localRec, remotePapers, localPapers));
    }
    let dropped = 0;
    for (const rk of localByKey.keys()) {
      if (!usedLocal.has(rk)) dropped++;
    }

    // 键序与 relations.saveForItem 落盘时的条目形状一致：updatedAt, provider, seed, counts, [totals], [truncated], records
    const entry = {
      updatedAt: remoteUpdatedAt,
      provider: payload.provider === undefined ? null : this._clone(payload.provider),
      seed: payload.seed === undefined ? null : this._clone(payload.seed),
      counts: payload.counts === undefined ? null : this._clone(payload.counts)
    };
    if (payload.totals !== undefined) entry.totals = this._clone(payload.totals);
    if (payload.truncated !== undefined) entry.truncated = this._clone(payload.truncated);
    entry.records = merged;

    const papers = {};
    for (const r of merged) {
      const id = r.paperId;
      if (!id || papers[id]) continue;
      const meta = {};
      for (const field of F.PAPER_FIELDS) meta[field] = r[field];
      papers[id] = meta;
    }

    return {
      changed: true,
      winner: 'remote',
      action: 'write',
      entry,
      papers,
      stats: { recordsTotal: merged.length, recordsAdded: added, recordsKeptLocal: kept, recordsDropped: dropped }
    };
  },

  /**
   * 远端墓碑（删除）合入本地。规则与 mergeDecision 一致：更新者胜，同刻墓碑胜活条目；
   * 本地条目比墓碑更新时忽略（旧墓碑不能删新条目）。
   * 本地本来就没有该条目时返回 ignore——没有可删的东西，也不该由本函数制造 removed 记录。
   *
   * 返回 { changed, winner, action: 'ignore'|'delete', removed, removedAt }；
   * action='delete' 时调用方应删除本地条目并把 removed[localKey] 置为 removedAt（≥ 条目 updatedAt，
   * 这样其它副本再写盘也不会把旧条目搬回来）。
   */
  applyTombstone(localEntry, tombUpdatedAt) {
    const F = this._format();
    const ts = Number(tombUpdatedAt);
    if (!Number.isFinite(ts) || ts < 0) throw new Error('墓碑时间戳非法：' + tombUpdatedAt);
    if (!localEntry) {
      return { changed: false, winner: 'none', action: 'ignore', removed: false, removedAt: null };
    }
    const localRev = {
      updatedAt: Number(localEntry.updatedAt) || 0,
      deviceId: '', sha: '', tombstone: false
    };
    const tombRev = { updatedAt: ts, deviceId: '', sha: '', tombstone: true };
    if (F.mergeDecision(localRev, tombRev) === 'local') {
      return { changed: false, winner: 'local', action: 'ignore', removed: false, removedAt: null };
    }
    return { changed: true, winner: 'remote', action: 'delete', removed: true, removedAt: ts };
  }
};
