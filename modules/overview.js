/**
 * 全库 / 全分类总览图。
 *
 * 与种子视图的根本区别：种子视图是「一篇文献认识谁」，总览是「这批文献自己长什么样」。
 * 所以这里不联网、不取邻域，只做一件事：把磁盘上已保存的引用/施引记录，加上一份活索引，
 * 拼成一张**库内**图，并把「哪些边有证据、哪些条目没抓过、哪些身份是重算出来的」全部
 * 摆在返回值里，交给界面如实显示。
 *
 * 三条硬规矩（对应 specs/library-overview.md）：
 *   1. 绝不静默丢条目：裁剪只发生一次，且裁剪数、裁剪依据写在 coverage 里。
 *   2. 绝不把持久化里的旧匹配结果当真相：快照只在「条目还在、且就是它」时复用，
 *      其余一律拿活索引重算，重算结果标 `revalidated` / `recovered`。
 *   3. 一篇文献只有一个节点：节点身份取本地条目（libraryID-itemKey），
 *      记录里的 DOI / 各数据源 ID 只作为属性，不另立节点。
 *
 * 零 DOM；对 Zotero 的依赖只有条目对象上的读字段方法（getField/getCreators），
 * 单测用假条目即可跑。
 */
var ZoteroGraphOverview = {
  VERSION: 1,

  DEFAULTS: {
    // 全库图的上限与单种子图分开：单种子默认 300 是给「一篇文献的邻域」定的，
    // 几百篇的分类直接套那个值会把条目静默截掉（0.3.0 的教训）。
    maxNodes: 600,
    maxEdgesPerNode: 8,
    minShared: 2,
    // 默认保留无记录条目（模块层向后兼容）；界面（全库总览）会打开它
    hideUnfetched: false
  },

  // 孤立条目的配额：截断时不能把「孤岛」整批裁掉 —— 那恰好是用户最想看见的那部分
  ISOLATED_QUOTA_MIN: 20,
  ISOLATED_QUOTA_RATIO: 0.2,

  itemKey(item) {
    if (!item) return '';
    const lib = item.libraryID;
    const key = item.key;
    if (!Number.isInteger(lib) || !key) return '';
    return lib + '-' + key;
  },

  field(item, name) {
    try { return String(item.getField(name) || ''); }
    catch (e) { return ''; }
  },

  yearOf(item) {
    const date = this.field(item, 'date');
    const hit = date.match(/\d{4}/);
    return hit ? Number(hit[0]) : 0;
  },

  authorsOf(item) {
    try {
      return (item.getCreators() || [])
        .map(c => {
          const last = String((c && c.lastName) || '').trim();
          const first = String((c && c.firstName) || '').trim();
          const name = [last, first].filter(Boolean).join(' ');
          return name ? { name } : null;
        })
        .filter(Boolean);
    }
    catch (e) { return []; }
  },

  /** 记录归一化：只取构图要用的字段，避免把整条记录塞进节点 */
  recordRef(record) {
    const isCitation = record.type === 'citation';
    const conflicts = Number(record.localConflicts) > 1 ? Number(record.localConflicts) : 0;
    return {
      paperId: String(record.paperId || ''),
      doi: String(record.doi || ''),
      title: String(record.title || ''),
      year: Number(record.year) || 0,
      isCitation,
      localLevel: String(record.localLevel || 'missing'),
      localItemID: Number.isInteger(record.localItemID) ? record.localItemID : null,
      localLibraryID: Number.isInteger(record.localLibraryID) ? record.localLibraryID : null,
      localConflicts: conflicts
    };
  },

  /** 与 identity.normalizeDOI 同口径（本模块零依赖，不反向引用 identity） */
  normalizeDOI(value) {
    if (!value) return '';
    const doi = String(value)
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
      .replace(/^doi:\s*/i, '')
      .replace(/\s+/g, '');
    if (!doi || /^(undefined|null|none|n\/?a|nan)$/i.test(doi)) return '';
    return doi;
  },

  /**
   * 快照除了「条目 id 还在」还要「还是同一篇」才敢复用：
   *  - `localLibraryID` 与条目所在库一致（防同 id 跨库/迁移后的旧记录）；
   *  - 记录与条目都带 DOI 时必须一致（条目 DOI 被改成另一篇文献、或条目被
   *    换掉后，localItemID 没变但指的不再是同一篇）。
   * 旧记录缺 `localLibraryID` / `doi` 时按缺失跳过该维校验，不倒退成全部不可复用。
   */
  snapshotStillValid(record, item) {
    if (!record || !item) return false;
    if (Number.isInteger(record.localLibraryID) && Number.isInteger(item.libraryID)
      && record.localLibraryID !== item.libraryID) {
      return false;
    }
    const recDOI = this.normalizeDOI(record.doi);
    const itemDOI = this.normalizeDOI(this.field(item, 'DOI'));
    if (recDOI && itemDOI && recDOI !== itemDOI) return false;
    return true;
  },

  /**
   * 把一条记录指向的本地条目找出来。
   *
   * 快照优先但**要校验**：`localItemID` 是条目主键，只要索引里还有这个 id、
   * 且 `snapshotStillValid` 确认库归属与 DOI 没变就直接用（比重新模糊匹配快
   * 两个量级）。校验失配或索引里没有这个 id，快照失效，不能拿它当边，改用
   * 当前索引 `match()` 重算：这正是「先存记录、后补条目」能被认出来的那条路。
   *
   * @returns {{item: object|null, evidence: string, conflicts?: number}}
   *   evidence: 'snapshot' | 'revalidated' | 'recovered' | 'broken' | 'ambiguous' | 'missing'
   *   conflicts: 该记录命中的重复本地条目数（>1 表示身份冲突，界面据此提示）
   */
  resolveRecord(record, ctx) {
    return this._resolveRef(this.recordRef(record), ctx);
  },

  /**
   * resolveRecord 的内核：吃已经归一化过的 ref。
   * build() 里每条记录只归一化一次，两趟循环与解析共用同一份 ref，
   * 避免 38,897 条记录被 recordRef 反复转换三遍（实测占总耗时约三分之一）。
   */
  _resolveRef(ref, ctx) {
    const byID = ctx.itemByID;

    if (ref.localItemID && byID.has(ref.localItemID)) {
      const snap = byID.get(ref.localItemID);
      if (this.snapshotStillValid(ref, snap)) {
        return { item: snap, evidence: 'snapshot', conflicts: ref.localConflicts };
      }
      // 快照失效（库不符 / 条目 DOI 已变 / 条目被替换）：不复用，继续走活索引重算
    }

    let live = null;
    if (typeof ctx.match === 'function') {
      try {
        // 同一条目的所有记录共用一份 opts，避免每条记录都新建对象
        let matchOpts = ctx.matchOpts;
        if (matchOpts === undefined && Number.isInteger(ctx.libraryID)) {
          matchOpts = { libraryID: ctx.libraryID };
          ctx.matchOpts = matchOpts;
        }
        live = ctx.match({
          paperId: ref.paperId,
          title: ref.title,
          year: ref.year,
          externalIds: ref.doi ? { DOI: ref.doi } : {}
        }, matchOpts);
      }
      catch (e) {
        live = null;
      }
    }

    if (live && live.level === 'matched' && live.item) {
      // 快照说「未收录 / 疑似」，现在能匹配上 —— 库里后来补了这个条目，
      // 或者当年 DOI 还没补。这类边要单独计数，别让它悄悄混进正常边里
      const wasMissing = ref.localLevel !== 'matched';
      const conflicts = Array.isArray(live.conflicts) && live.conflicts.length > 1
        ? live.conflicts.length
        : 0;
      return {
        item: live.item,
        evidence: wasMissing ? 'recovered' : 'revalidated',
        conflicts
      };
    }
    if (live && live.level === 'ambiguous') return { item: null, evidence: 'ambiguous' };
    if (ref.localItemID && !byID.has(ref.localItemID)) return { item: null, evidence: 'broken' };
    return { item: null, evidence: 'missing' };
  },

  /**
   * 建图。
   *
   * @param {object} input
   *   items     本次口径内的本地条目（分类或整库），已被调用方筛过
   *   relations ZoteroGraphRelations.data（{items:{key:{updatedAt,records[]}}}）
   *   match     (paper) => {level,item,reason,score}，通常是 ZoteroGraphIdentity.match 的闭包
   *   itemByID  Map<itemID, item>，用于快照校验
   *   options   {maxNodes, maxEdgesPerNode, maxShared}
   */
  build(input) {
    const items = (input.items || []).filter(Boolean);
    const store = (input.relations && input.relations.items) || {};
    const opts = Object.assign({}, this.DEFAULTS, input.options || {});
    const ctx = { itemByID: input.itemByID || new Map(), match: input.match };
    const similarity = input.similarity
      || (typeof ZoteroGraphSimilarity !== 'undefined' ? ZoteroGraphSimilarity : null);

    const nodes = [];
    const byKey = new Map();
    const byItemID = new Map();
    // 每条有记录条目的归一化记录，供「计数」与「解析库内边」两趟共用；
    // 放在局部 Map 里而不是挂到 node 上，避免把 3.9 万个 ref 对象带进返回结果
    const refsByKey = new Map();
    const coverage = {
      items: items.length,
      kept: 0,
      fetched: 0,
      unfetched: 0,
      records: 0,
      recordsResolved: 0,
      recordsOutside: 0,
      recordsAmbiguous: 0,
      recordsUnresolved: 0,
      // 记录命中的本地条目有多个候选（同一 DOI/外部 ID 重复录入）的条数
      conflictRecords: 0,
      snapshotReused: 0,
      revalidated: 0,
      recovered: 0,
      broken: 0,
      edges: { cite: 0, coupling: 0, cocitation: 0 },
      mutual: 0,
      oneSided: 0,
      truncated: { total: 0, dropped: 0, droppedFetched: 0, droppedUnfetched: 0 },
      isolated: 0,
      // `hideUnfetched` 生效时实际不显示的「无记录」条目数（在截断之后剔除）
      hiddenUnfetched: 0
    };

    for (const item of items) {
      const key = this.itemKey(item);
      if (!key || byKey.has(key)) continue;
      const doi = this.field(item, 'DOI');
      const entry = store[key] || null;
      const node = {
        // 唯一身份：本地条目。不是 DOI、不是 paperId —— 三套 ID 里只有它在库里唯一且稳定
        id: key,
        localKey: key,
        libraryID: item.libraryID,
        itemKey: item.key,
        relation: 'library',
        item,
        local: { level: 'matched', item, reason: '库内条目', score: 1 },
        title: this.field(item, 'title') || '(未命名条目)',
        year: this.yearOf(item) || null,
        authors: this.authorsOf(item),
        venue: this.field(item, 'publicationTitle'),
        citationCount: 0,
        externalIds: { DOI: doi },
        url: '',
        fetched: !!(entry && Array.isArray(entry.records) && entry.records.length),
        observedAt: entry && entry.updatedAt ? entry.updatedAt : 0,
        records: { references: 0, citations: 0 },
        degree: 0,
        inDegree: 0,
        outDegree: 0,
        isolated: false,
        // 耦合/共被引用的 paperId 集合（只放各自抓到的清单）
        _refs: new Set(),
        _citedBy: new Set()
      };
      if (node.fetched) {
        coverage.fetched++;
        const refs = new Array(entry.records.length);
        for (let i = 0; i < entry.records.length; i++) {
          const ref = this.recordRef(entry.records[i]);
          refs[i] = ref;
          coverage.records++;
          if (ref.isCitation) node.records.citations++;
          else node.records.references++;
          // paperId 可能为空（数据源没给）—— 空 id 会把所有空 id 记录连成一张假网，
          // 所以这种记录只统计、不进集合
          if (ref.paperId) {
            if (ref.isCitation) node._citedBy.add(ref.paperId);
            else node._refs.add(ref.paperId);
          }
        }
        refsByKey.set(key, refs);
      }
      else {
        coverage.unfetched++;
      }
      nodes.push(node);
      byKey.set(key, node);
      if (Number.isInteger(item.id)) byItemID.set(item.id, node);
    }

    // ---- 库内引用边：从每条记录解析目标条目 ----
    const citePairs = new Map(); // 'src>dst' -> {edge, dirs:Set}
    for (const node of nodes) {
      const refs = refsByKey.get(node.localKey);
      if (!refs) continue;
      // 一个条目的全部记录共用同一个 ctx：matchOpts 只建一次
      const resolveCtx = {
        itemByID: ctx.itemByID,
        match: ctx.match,
        libraryID: node.libraryID,
        matchOpts: undefined
      };
      for (const ref of refs) {
        const hit = this._resolveRef(ref, resolveCtx);
        if (hit.evidence === 'snapshot') coverage.snapshotReused++;
        else if (hit.evidence === 'revalidated') coverage.revalidated++;
        else if (hit.evidence === 'recovered') coverage.recovered++;
        else if (hit.evidence === 'broken') coverage.broken++;
        else if (hit.evidence === 'ambiguous') coverage.recordsAmbiguous++;
        else coverage.recordsUnresolved++;
        if (Number(hit.conflicts) > 1) coverage.conflictRecords++;

        if (!hit.item) continue;
        const targetKey = this.itemKey(hit.item);
        const target = targetKey ? byKey.get(targetKey) : null;
        if (!target) {
          // 匹配到了库里的条目，但不在本次口径内（比如另一个分类）—— 画外，但要计数
          coverage.recordsOutside++;
          continue;
        }
        if (target === node) continue; // 自引不算边
        coverage.recordsResolved++;

        // 方向：reference 记录 = 本文引用对方（node → target）
        //       citation 记录  = 对方引用本文（target → node）
        const from = ref.isCitation ? target : node;
        const to = ref.isCitation ? node : target;
        const pairKey = from.id + '>' + to.id;
        let pair = citePairs.get(pairKey);
        if (!pair) {
          pair = {
            source: from.id,
            target: to.id,
            kind: 'cite',
            sim: 1,
            weight: 1,
            mutual: false,
            evidence: 'record',
            recovered: false
          };
          citePairs.set(pairKey, pair);
        }
        if (hit.evidence === 'recovered') pair.recovered = true;
      }
    }

    // 互引：A→B 与 B→A 同时有记录，才算双向证据
    for (const pair of citePairs.values()) {
      const back = citePairs.get(pair.target + '>' + pair.source);
      if (back) pair.mutual = true;
    }

    const edges = [...citePairs.values()];
    for (const edge of edges) {
      if (edge.mutual) coverage.mutual++;
      else coverage.oneSided++;
    }

    // ---- 耦合 / 共被引：只对「双方都抓过」的节点算 ----
    // 复用 similarity 的倒排 + IDF 加权 Jaccard：同一套口径，且已经被单测钉住。
    // 注意这两个指标只用到各自抓到的清单，所以缺记录的一侧必然算不出边 ——
    // 这不是遗漏，是证据本身不存在，coverage 里的 unfetched 就是它的说明。
    if (similarity && typeof similarity.sharedPairs === 'function') {
      const candidates = nodes.filter(n => n.fetched && (n._refs.size || n._citedBy.size));
      if (candidates.length > 1) {
        const stats = similarity.buildDF(candidates);
        const weights = {
          ref: similarity.idfMap(stats.dfRef, stats.totalRef),
          cite: similarity.idfMap(stats.dfCite, stats.totalCite)
        };
        const maxPer = Math.max(1, opts.maxEdgesPerNode);
        // 候选对共享的 id 可能上百个，每对都 weights.get(id) 是重复查表；
        // 每个候选预先算一份「id → 权重」，后续按预计算表累加（结果逐位一致）
        const canPrecompute = typeof similarity.weightView === 'function'
          && typeof similarity.weightedJaccardView === 'function';
        const refViews = canPrecompute ? new Map() : null;
        const citeViews = canPrecompute ? new Map() : null;
        if (canPrecompute) {
          for (const n of candidates) {
            refViews.set(n.id, similarity.weightView(n._refs, weights.ref));
            citeViews.set(n.id, similarity.weightView(n._citedBy, weights.cite));
          }
        }
        for (const [i, j] of similarity.sharedPairs(candidates, opts.minShared)) {
          const a = candidates[i];
          const b = candidates[j];
          let sim;
          if (canPrecompute) {
            const ref = similarity.weightedJaccardView(
              a._refs, refViews.get(a.id), b._refs, refViews.get(b.id));
            const cite = similarity.weightedJaccardView(
              a._citedBy, citeViews.get(a.id), b._citedBy, citeViews.get(b.id));
            sim = { ref: ref.score, cite: cite.score, sharedRef: ref.shared, sharedCite: cite.shared };
          }
          else {
            sim = similarity.pairSimilarity(a, b, stats, weights);
          }
          if (sim.sharedRef >= opts.minShared) {
            edges.push({
              source: a.id,
              target: b.id,
              kind: 'coupling',
              sim: sim.ref,
              weight: sim.sharedRef,
              sharedRef: sim.sharedRef,
              sharedCite: 0,
              mutual: true,
              evidence: 'shared-refs',
              recovered: false
            });
          }
          if (sim.sharedCite >= opts.minShared) {
            edges.push({
              source: a.id,
              target: b.id,
              kind: 'cocitation',
              sim: sim.cite,
              weight: sim.sharedCite,
              sharedRef: 0,
              sharedCite: sim.sharedCite,
              mutual: true,
              evidence: 'shared-cites',
              recovered: false
            });
          }
        }
        // 每个节点的同类边按强度截断，避免 hub 把画面糊死；截断只影响绘制，
        // 度数在截断前算好（度数反映真实结构，不因显示配额而变）
        const perNode = new Map();
        for (const edge of edges) {
          for (const id of [edge.source, edge.target]) {
            if (!perNode.has(id)) perNode.set(id, []);
            perNode.get(id).push(edge);
          }
        }
        const drop = new Set();
        for (const list of perNode.values()) {
          for (const kind of ['coupling', 'cocitation']) {
            const same = list.filter(e => e.kind === kind).sort((a, b) => b.weight - a.weight);
            for (const edge of same.slice(maxPer)) drop.add(edge);
          }
        }
        for (let i = edges.length - 1; i >= 0; i--) {
          if (drop.has(edges[i])) edges.splice(i, 1);
        }
      }
    }

    // ---- 度数 / 孤立 ----
    for (const edge of edges) {
      const a = byKey.get(edge.source);
      const b = byKey.get(edge.target);
      if (!a || !b) continue;
      a.degree++; b.degree++;
      if (edge.kind === 'cite') {
        const from = byKey.get(edge.source);
        const to = byKey.get(edge.target);
        if (from) from.outDegree++;
        if (to) to.inDegree++;
      }
    }
    // 边数按最终留下的边统计（同类边被 per-node 配额裁掉的不能再算进去）
    for (const edge of edges) {
      if (edge.kind === 'cite') coverage.edges.cite++;
      else if (edge.kind === 'coupling') coverage.edges.coupling++;
      else if (edge.kind === 'cocitation') coverage.edges.cocitation++;
    }
    for (const node of nodes) {
      node.isolated = node.degree === 0;
      if (node.isolated) coverage.isolated++;
    }

    // ---- 截断（唯一一处丢弃，且必须报数）----
    coverage.truncated.total = nodes.length;
    const maxNodes = Math.max(1, opts.maxNodes);
    let keptNodes = nodes;
    if (nodes.length > maxNodes) {
      const connected = nodes.filter(n => !n.isolated)
        .sort((a, b) => (b.degree - a.degree)
          || ((b.fetched ? 1 : 0) - (a.fetched ? 1 : 0))
          || (this.yearValue(b) - this.yearValue(a))
          || (a.id < b.id ? -1 : 1));
      const isolated = nodes.filter(n => n.isolated)
        .sort((a, b) => ((b.fetched ? 1 : 0) - (a.fetched ? 1 : 0))
          || (this.yearValue(b) - this.yearValue(a))
          || (a.id < b.id ? -1 : 1));
      const isoQuota = Math.min(isolated.length,
        Math.max(this.ISOLATED_QUOTA_MIN, Math.round(maxNodes * this.ISOLATED_QUOTA_RATIO)));
      const connQuota = Math.max(0, maxNodes - isoQuota);
      const keep = new Set([...connected.slice(0, connQuota), ...isolated.slice(0, isoQuota)]
        .map(n => n.id));
      keptNodes = nodes.filter(n => keep.has(n.id));
      const dropped = nodes.filter(n => !keep.has(n.id));
      coverage.truncated.dropped = dropped.length;
      coverage.truncated.droppedFetched = dropped.filter(n => n.fetched).length;
      coverage.truncated.droppedUnfetched = dropped.length - coverage.truncated.droppedFetched;
      const keepSet = keep;
      for (let i = edges.length - 1; i >= 0; i--) {
        if (!keepSet.has(edges[i].source) || !keepSet.has(edges[i].target)) edges.splice(i, 1);
      }
      // 裁掉节点后度数会变：孤立标记、度数、边数按保留后的图重算，界面不能给假度数
      this._recount(keptNodes, edges, coverage, byKey);
    }

    // 可选：不显示「无记录」条目（库里在册、但从没抓过引用记录的条目）。它们图上只有
    // 空心点、没有任何边，体量大时占掉近三成节点与整圈孤立环带，却提供不了关系信息。
    // 放在截断之后剔除、不补位：否则 600 的上限会被它们重新填满，节点数降不下来。
    // 剔除后度数、孤立、边数构成、kept/isolated 全部按最终图重算，隐藏数写进 coverage
    // （界面必须如实报出来，这不是静默丢条目）。
    if (opts.hideUnfetched) {
      const visible = keptNodes.filter(n => n.fetched);
      const hidden = keptNodes.length - visible.length;
      coverage.hiddenUnfetched = hidden;
      if (hidden > 0) {
        const keep = new Set(visible.map(n => n.id));
        keptNodes = visible;
        for (let i = edges.length - 1; i >= 0; i--) {
          if (!keep.has(edges[i].source) || !keep.has(edges[i].target)) edges.splice(i, 1);
        }
        this._recount(keptNodes, edges, coverage, byKey);
      }
    }
    coverage.kept = keptNodes.length;
    coverage.isolated = keptNodes.filter(n => n.isolated).length;

    return {
      nodes: keptNodes,
      edges,
      coverage,
      centerId: this.pickCenter(keptNodes, edges),
      scope: 'overview'
    };
  },

  yearValue(node) {
    const year = Number(node && node.year);
    return Number.isFinite(year) && year > 1000 ? year : 0;
  },

  /**
   * 保留集变化后按「留下的节点与边」重算派生计数：
   * 度数（degree/inDegree/outDegree）、孤立标记、边的三类构成与互引/单向数、
   * coverage.kept/isolated。截断与隐藏无记录条目都走这里 —— 界面上的「连线数」
   * 必须永远是最终图上真实的条数，不能沿用裁剪前的计数。
   */
  _recount(keptNodes, edges, coverage, byKey) {
    for (const node of keptNodes) {
      node.degree = 0;
      node.inDegree = 0;
      node.outDegree = 0;
    }
    for (const edge of edges) {
      const a = byKey.get(edge.source);
      const b = byKey.get(edge.target);
      if (!a || !b) continue;
      a.degree++;
      b.degree++;
      if (edge.kind === 'cite') { a.outDegree++; b.inDegree++; }
    }
    for (const node of keptNodes) node.isolated = node.degree === 0;
    coverage.edges = { cite: 0, coupling: 0, cocitation: 0 };
    coverage.mutual = 0;
    coverage.oneSided = 0;
    for (const edge of edges) {
      if (edge.kind === 'cite') {
        coverage.edges.cite++;
        if (edge.mutual) coverage.mutual++;
        else coverage.oneSided++;
      }
      else if (edge.kind === 'coupling') coverage.edges.coupling++;
      else if (edge.kind === 'cocitation') coverage.edges.cocitation++;
    }
    coverage.kept = keptNodes.length;
    coverage.isolated = keptNodes.filter(n => n.isolated).length;
  },

  /**
   * 全库视图没有「种子」，放射状的中心必须有个规则，不能默认取数组第一个。
   *
   * 规则：度数最大的节点（"骨架里最靠中心的那篇"）；度数并列取 localKey 字典序最小，
   * 保证同一份数据两次出图中心一致。全是孤立节点时退化为字典序最小者，并在调用侧提示。
   */
  pickCenter(nodes, edges) {
    const list = (nodes || []).filter(Boolean);
    if (!list.length) return null;
    const degree = new Map(list.map(n => [n.id, 0]));
    for (const edge of (edges || [])) {
      if (degree.has(edge.source)) degree.set(edge.source, degree.get(edge.source) + 1);
      if (degree.has(edge.target)) degree.set(edge.target, degree.get(edge.target) + 1);
    }
    let best = null;
    let bestDegree = -1;
    for (const node of list) {
      const value = degree.get(node.id) || 0;
      // 并列时按 localKey 字典序取最小：同一份数据两次出图中心必须一致，
      // 不能依赖 items 数组的先后（那是宿主返回顺序，不是语义）
      if (value > bestDegree
        || (value === bestDegree && best && node.id < best.id)) {
        best = node;
        bestDegree = value;
      }
    }
    return best ? best.id : null;
  },

  /** 中心是不是「被迫选的」（全孤立）：界面据此在状态栏说明，不假装有骨架 */
  centerIsFallback(result) {
    if (!result || !result.centerId) return false;
    const center = (result.nodes || []).find(n => n.id === result.centerId);
    return !center || center.degree === 0;
  },

  /** FNV-1a 文本散列：孤立节点扰动用的确定性伪随机，不用 Math.random（同输入同输出） */
  hashText(text) {
    let h = 2166136261;
    const str = String(text == null ? '' : text);
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  },

  /** Halton 低差异序列：确定性、均匀铺开，不依赖随机源 */
  halton(index, base) {
    let i = index;
    let f = 1;
    let r = 0;
    while (i > 0) {
      f /= base;
      r += f * (i % base);
      i = Math.floor(i / base);
    }
    return r;
  },

  /**
   * 孤立节点的落位：在模型框有效区域内做确定性低差异散点（全部钉住）。
   *
   * 为什么钉：力导向里没有边的节点只受向心引力，会全部堆到中心成一团。
   * 为什么不是正圆/椭圆环：正圆与模型矩形无关（会整个缩在左上象限、还压到夹取边界外），
   * 等角均分一眼就是画的。孤立节点只是「当前图里没有边」，没有理由围成一圈；
   * 这里按 Halton(2,3) 铺满模型框有效区，再用节点 id 散列做小幅抖动打散网格感，
   * 坐标统一按节点占位（半径/描边/标签）内缩后再夹一次，保证圆和文字都不越界。
   *
   * 函数名保留 isolatedRing 兼容既有调用；语义已从「环带」改为「散点」。
   *
   * @param {Array} nodes 图节点（只读，不会写回）
   * @param {object} [options] width/height 模型框，marginX/marginY 外边距，
   *   bounds（id → {half,top,bottom}）节点占位
   */
  isolatedRing(nodes, options) {
    const opts = options || {};
    const list = (nodes || []).filter(n => n && n.isolated);
    if (!list.length) return [];
    const width = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : 800;
    const height = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : 600;
    const marginX = Number.isFinite(opts.marginX) ? opts.marginX : 40;
    const marginY = Number.isFinite(opts.marginY) ? opts.marginY : 30;
    const sorted = list.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const boundsMap = opts.bounds || null;
    const boundsOf = (node) => {
      let raw = null;
      if (boundsMap) raw = typeof boundsMap.get === 'function' ? boundsMap.get(node.id) : boundsMap[node.id];
      if (raw && Number.isFinite(raw.half)) {
        return {
          half: Math.max(0, raw.half),
          top: Math.max(0, Number(raw.top) || 0),
          bottom: Math.max(0, Number(raw.bottom) || 0)
        };
      }
      // 没有外部占位信息时的兜底：默认半径 + 一行居中标签估算
      const r = Number.isFinite(node.r) && node.r > 0 ? node.r : 10;
      return { half: Math.max(r, 24), top: r, bottom: r + 18 };
    };
    let maxHalf = 0;
    let maxTop = 0;
    let maxBottom = 0;
    for (const node of sorted) {
      const b = boundsOf(node);
      if (b.half > maxHalf) maxHalf = b.half;
      if (b.top > maxTop) maxTop = b.top;
      if (b.bottom > maxBottom) maxBottom = b.bottom;
    }
    const xMin = marginX + maxHalf;
    const xMax = width - marginX - maxHalf;
    const yMin = marginY + maxTop;
    const yMax = height - marginY - maxBottom;
    const cx = width / 2;
    const cy = yMin + Math.max(0, yMax - yMin) / 2;

    const out = [];
    for (let i = 0; i < sorted.length; i++) {
      const node = sorted[i];
      const h = this.hashText(node.id);
      // Halton 基底 2/3 负责铺开，id 散列 ±3% 抖动打破规律网格感
      const ju = ((h & 0xffff) / 65535 - 0.5) * 0.06;
      const jv = (((h >>> 16) & 0xffff) / 65535 - 0.5) * 0.06;
      const u = Math.max(0, Math.min(1, this.halton(i + 1, 2) + ju));
      const v = Math.max(0, Math.min(1, this.halton(i + 1, 3) + jv));
      let x = xMin <= xMax ? xMin + u * (xMax - xMin) : cx;
      let y = yMin <= yMax ? yMin + v * (yMax - yMin) : cy;
      // 再按本节点自己的占位夹一次：长标签节点不会因为用了全局最大占位仍偏出边界
      const b = boundsOf(node);
      const loX = marginX + b.half;
      const hiX = width - marginX - b.half;
      const loY = marginY + b.top;
      const hiY = height - marginY - b.bottom;
      x = loX <= hiX ? Math.max(loX, Math.min(hiX, x)) : cx;
      y = loY <= hiY ? Math.max(loY, Math.min(hiY, y)) : cy;
      out.push({ id: node.id, x, y, pinned: true });
    }
    return out;
  }
};
