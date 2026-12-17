var ZoteroGraphSimilarity = {
  buildDF(papers) {
    const dfRef = new Map();
    const dfCite = new Map();
    let totalRef = 0;
    let totalCite = 0;
    for (const paper of papers) {
      for (const id of paper._refs || []) {
        dfRef.set(id, (dfRef.get(id) || 0) + 1);
        totalRef++;
      }
      for (const id of paper._citedBy || []) {
        dfCite.set(id, (dfCite.get(id) || 0) + 1);
        totalCite++;
      }
    }
    return { dfRef, dfCite, totalRef, totalCite };
  },

  idf(df, total, id) {
    const n = df.get(id) || 0;
    return Math.log(1 + total / Math.max(1, n));
  },

  /**
   * 把 id → IDF 权重预先算好。构图时要对同一批 id 反复求权重
   * （300 候选 × 每对 54 个 id 的求对数），提前算一次能省掉绝大部分 Math.log。
   * 值与 idf() 完全一致，不改变任何边权。
   */
  idfMap(df, total) {
    const weights = new Map();
    for (const id of df.keys()) {
      weights.set(id, Math.log(1 + total / Math.max(1, df.get(id) || 0)));
    }
    return weights;
  },

  /**
   * @param {Map} [weights] 预先算好的 id→权重；不传就按 idf() 现算（保持旧签名可用）
   *
   * 累加顺序必须与「先 A 后 B 的并在集」一致：交集与并集都按 A 的顺序、再补 B 独有的 id。
   * 顺序一变，浮点加法结果就会差最后几位，黄金样本的逐位比对立刻失效。
   */
  weightedJaccard(a, b, df, total, weights) {
    const setA = a instanceof Set ? a : new Set(a || []);
    const setB = b instanceof Set ? b : new Set(b || []);
    if (!setA.size || !setB.size) return { score: 0, shared: 0 };

    let intersection = 0;
    let union = 0;
    let shared = 0;
    for (const id of setA) {
      const weight = weights ? weights.get(id) : this.idf(df, total, id);
      if (setB.has(id)) {
        intersection += weight;
        shared++;
      }
      union += weight;
    }
    for (const id of setB) {
      if (setA.has(id)) continue;
      union += weights ? weights.get(id) : this.idf(df, total, id);
    }
    return { score: union ? intersection / union : 0, shared };
  },

  /**
   * 预先把集合里的 id 换成权重（Map 保持 Set 的迭代顺序）。
   * 总览构图要对同一批候选算上千对，每对都 weights.get(id) 是 O(候选数 × 清单长度)；
   * 每个节点只查一次权重，后面按预计算表累加。
   */
  weightView(set, weights) {
    // 用扁平数组 [id0, w0, id1, w1, ...] 而不是 Map：遍历时没有哈希表开销
    const view = new Array(set.size * 2);
    let k = 0;
    for (const id of set) {
      view[k++] = id;
      view[k++] = weights.get(id);
    }
    return view;
  },

  /**
   * weightedJaccard 的预计算版本：入参是 set 与对应的 weightView。
   * 累加顺序与 weightedJaccard 完全一致（先 A 的并集、再补 B 独有的 id），
   * 结果逐位相同。
   */
  weightedJaccardView(setA, viewA, setB, viewB) {
    if (!setA.size || !setB.size) return { score: 0, shared: 0 };
    let intersection = 0;
    let union = 0;
    let shared = 0;
    for (let k = 0; k < viewA.length; k += 2) {
      const id = viewA[k];
      const weight = viewA[k + 1];
      if (setB.has(id)) {
        intersection += weight;
        shared++;
      }
      union += weight;
    }
    for (let k = 0; k < viewB.length; k += 2) {
      if (setA.has(viewB[k])) continue;
      union += viewB[k + 1];
    }
    return { score: union ? intersection / union : 0, shared };
  },

  pairSimilarity(a, b, stats, weights) {
    const ref = this.weightedJaccard(a._refs, b._refs, stats.dfRef, stats.totalRef,
      weights && weights.ref);
    const cite = this.weightedJaccard(a._citedBy, b._citedBy, stats.dfCite, stats.totalCite,
      weights && weights.cite);
    return {
      ref: ref.score,
      cite: cite.score,
      sharedRef: ref.shared,
      sharedCite: cite.shared
    };
  },

  seedSimilarity(paper, seedRefs) {
    const refs = paper._refs || new Set();
    const seed = seedRefs instanceof Set ? seedRefs : new Set(seedRefs || []);
    let shared = 0;
    for (const id of refs) if (seed.has(id)) shared++;
    const base = paper.relation === 'reference' ? 0.45 : 0.35;
    return shared >= 2 ? Math.min(0.85, base + shared / 20) : base;
  },

  /**
   * 找出「可能连边」的候选对：只比较至少共享 minShared 个参考文献或施引文献的配对。
   *
   * 旧实现是候选两两全比（300 候选 = 44850 对、600 候选 = 18 万对），而候选随后就被
   * 截断到 maxNodes——大半计算白扔。这里按 id 建倒排链，共现次数就是 sharedRef/sharedCite，
   * 达不到阈值的配对根本不进加权 Jaccard。
   *
   * 返回的 key 是 i * n + j（i<j）并升序排列：旧实现按 (i,j) 字典序 push 边，
   * 顺序一致才能保证边数组逐位相同（导出 CSV/SVG 的图层顺序跟着它）。
   */
  sharedPairs(candidates, minShared) {
    const n = candidates.length;
    const limit = Math.max(1, minShared);

    const count = (prop, hits) => {
      const index = new Map();
      for (let i = 0; i < n; i++) {
        const value = candidates[i][prop];
        // 同一个 id 只能算一次：数组里可能有重复，Set 天然去重
        const ids = value instanceof Set ? value : new Set(value || []);
        for (const id of ids) {
          const posting = index.get(id);
          if (!posting) { index.set(id, [i]); continue; }
          for (let k = 0; k < posting.length; k++) {
            const key = posting[k] * n + i;
            hits.set(key, (hits.get(key) || 0) + 1);
          }
          posting.push(i);
        }
      }
    };

    const refHits = new Map();
    const citeHits = new Map();
    count('_refs', refHits);
    count('_citedBy', citeHits);

    const keys = [];
    for (const [key, value] of refHits) {
      if (value >= limit) keys.push(key);
    }
    for (const [key, value] of citeHits) {
      if (value >= limit && !(refHits.get(key) >= limit)) keys.push(key);
    }
    keys.sort((a, b) => a - b);
    return keys.map(key => [Math.floor(key / n), key % n]);
  },

  /**
   * @param {object} raw  邻域数据：candidates / seedRefs(/seedRefsById) / seedPaper(/seedPapers)
   * @param {string|string[]} seedIdOrIds  单个种子或多种子（条目列表多选场景）
   */
  buildGraph(raw, seedIdOrIds, options) {
    const opts = options || {};
    const maxNodes = opts.maxNodes || 60;
    const minShared = opts.minShared || 2;
    const maxEdgesPerNode = opts.maxEdgesPerNode || 6;

    const seedIds = (Array.isArray(seedIdOrIds) ? seedIdOrIds : [seedIdOrIds])
      .filter(Boolean)
      .filter((id, i, arr) => arr.indexOf(id) === i);
    if (!seedIds.length) return { nodes: [], edges: [] };
    const seedSet = new Set(seedIds);

    const fallbackRefs = raw.seedRefs instanceof Set
      ? raw.seedRefs : new Set(raw.seedRefs || []);
    const refsById = raw.seedRefsById || {};
    const refsFor = sid => (refsById[sid] ? new Set(refsById[sid]) : fallbackRefs);

    const candidates = (raw.candidates || []).filter(p => p.paperId && !seedSet.has(p.paperId));
    const stats = this.buildDF(candidates);
    const weights = {
      ref: this.idfMap(stats.dfRef, stats.totalRef),
      cite: this.idfMap(stats.dfCite, stats.totalCite)
    };
    const edges = [];

    for (const [i, j] of this.sharedPairs(candidates, minShared)) {
      const a = candidates[i];
      const b = candidates[j];
      const sim = this.pairSimilarity(a, b, stats, weights);
      if (sim.sharedRef < minShared && sim.sharedCite < minShared) continue;
      const score = sim.sharedCite
        ? 0.5 * sim.ref + 0.5 * sim.cite
        : sim.ref;
      if (score <= 0) continue;
      edges.push({
        source: a.paperId,
        target: b.paperId,
        sim: score,
        sharedRef: sim.sharedRef,
        sharedCite: sim.sharedCite,
        kind: 'similarity'
      });
    }

    // 种子边：多种子时，候选只连回「把它带进这张图」的那些种子
    for (const paper of candidates) {
      const owners = Array.isArray(paper._seedIds) && paper._seedIds.length
        ? paper._seedIds.filter(sid => seedSet.has(sid))
        : seedIds;
      const from = owners.length ? owners : seedIds;
      for (const sid of from) {
        edges.push({
          source: sid,
          target: paper.paperId,
          sim: this.seedSimilarity(paper, refsFor(sid)),
          sharedRef: 0,
          sharedCite: 0,
          kind: 'seed'
        });
      }
    }

    const edgeScore = new Map(candidates.map(p => [p.paperId, 0]));
    for (const edge of edges) {
      if (!seedSet.has(edge.source)) {
        edgeScore.set(edge.source, Math.max(edgeScore.get(edge.source) || 0, edge.sim));
      }
      if (!seedSet.has(edge.target)) {
        edgeScore.set(edge.target, Math.max(edgeScore.get(edge.target) || 0, edge.sim));
      }
    }

    // 多种子时要给种子节点本身留出位置，否则多选 4 篇会挤掉 4 个候选
    const candidateBudget = Math.max(0, maxNodes - seedIds.length);
    const chosen = candidates
      .slice()
      .sort((a, b) => (edgeScore.get(b.paperId) || 0) - (edgeScore.get(a.paperId) || 0))
      .slice(0, candidateBudget);

    const chosenIds = new Set([...seedIds, ...chosen.map(p => p.paperId)]);
    const keptEdges = edges.filter(e => chosenIds.has(e.source) && chosenIds.has(e.target));

    const byNode = new Map();
    for (const edge of keptEdges) {
      if (!byNode.has(edge.source)) byNode.set(edge.source, []);
      if (!byNode.has(edge.target)) byNode.set(edge.target, []);
      byNode.get(edge.source).push(edge);
      byNode.get(edge.target).push(edge);
    }

    const keep = new Set();
    // 种子边无条件保留：它们定义邻域骨架，且 sim 系统性高于相似边，
    // 若参与 top-k 会挤掉所有节点间连线。
    for (const edge of keptEdges) {
      if (edge.kind === 'seed') keep.add(edge);
    }
    for (const list of byNode.values()) {
      list.filter(edge => edge.kind !== 'seed')
        .sort((a, b) => b.sim - a.sim)
        .slice(0, maxEdgesPerNode)
        .forEach(edge => keep.add(edge));
    }

    const seedNodes = [];
    const known = new Map();
    for (const p of (raw.seedPapers || [])) {
      if (p && p.paperId && seedSet.has(p.paperId)) known.set(p.paperId, p);
    }
    if (raw.seedPaper && raw.seedPaper.paperId && seedSet.has(raw.seedPaper.paperId)
      && !known.has(raw.seedPaper.paperId)) {
      known.set(raw.seedPaper.paperId, raw.seedPaper);
    }
    for (const sid of seedIds) {
      const meta = known.get(sid) || {};
      seedNodes.push(Object.assign({
        paperId: sid,
        title: '种子文献',
        authors: [],
        year: null,
        citationCount: 0
      }, meta, { relation: 'seed', id: sid }));
    }

    const nodes = [
      ...seedNodes,
      ...chosen.map(p => Object.assign({}, p, { id: p.paperId }))
    ];

    return { nodes, edges: [...keep] };
  },

  shortestPath(graph, from, to) {
    if (from === to) return [from];
    const adjacency = new Map();
    for (const node of graph.nodes || []) adjacency.set(node.id, []);
    for (const edge of graph.edges || []) {
      const cost = 1 / Math.max(0.01, edge.sim || 0.01);
      if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
      if (!adjacency.has(edge.target)) adjacency.set(edge.target, []);
      adjacency.get(edge.source).push({ id: edge.target, cost });
      adjacency.get(edge.target).push({ id: edge.source, cost });
    }

    const dist = new Map([[from, 0]]);
    const prev = new Map();
    const queue = new Set([from]);

    while (queue.size) {
      let current = null;
      let best = Infinity;
      for (const id of queue) {
        const d = dist.get(id) ?? Infinity;
        if (d < best) { best = d; current = id; }
      }
      if (current === null || current === to) break;
      queue.delete(current);
      for (const next of adjacency.get(current) || []) {
        const alt = best + next.cost;
        if (alt < (dist.get(next.id) ?? Infinity)) {
          dist.set(next.id, alt);
          prev.set(next.id, current);
          queue.add(next.id);
        }
      }
    }

    if (!dist.has(to)) return [];
    const path = [to];
    let cursor = to;
    while (prev.has(cursor)) {
      cursor = prev.get(cursor);
      path.unshift(cursor);
    }
    return path;
  }
};
