/**
 * 图谱窗口右侧详情栏的 DOM 构建（从 content/graph.js 的 showDetail / showEmptyDetail /
 * buildDetailBadges / buildDetailStats / buildDetailMore 抽出）。
 *
 * 模块只负责「按给定节点数据拼 DOM」：概要（标题/作者·年份·期刊）、状态徽标、关键数字、
 * 默认折叠的「更多信息」；文案一律由调用方注入 text/textf，折叠态与 toggle 回写由调用方
 * 通过 opts.open / opts.onToggle 负责，模块自己不持有状态。
 */
var ZoteroGraphDetail = {
  EMPTY_TITLE: '文献详情',
  EMPTY_HINT: '点击节点查看关联路径与库内状态。',

  /** 收录状态三档映射：徽标文案与样式类（详情徽标与总览徽标共用一张表） */
  levelBadge(level) {
    if (level === 'matched') return { label: '库内', kind: 'ok' };
    if (level === 'ambiguous') return { label: '疑似库内', kind: 'warn' };
    return { label: '未收录', kind: 'miss' };
  },

  /** 清空详情栏并写空态标题 + 提示语（message 缺省时给引导语） */
  empty(doc, box, message) {
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    const h = doc.createElement('h3');
    h.textContent = this.EMPTY_TITLE;
    box.appendChild(h);
    const p = doc.createElement('p');
    p.textContent = message || this.EMPTY_HINT;
    box.appendChild(p);
  },

  /** 详情状态徽标：收录状态 + 总览的有记录/孤立标记 */
  badges(doc, node, overview, degree) {
    const badges = doc.createElement('div');
    badges.className = 'zg-detail-badges';
    const addBadge = (text, kind, tip) => {
      const span = doc.createElement('span');
      span.className = 'zg-detail-badge' + (kind ? ' ' + kind : '');
      span.textContent = text;
      if (tip) span.title = tip;
      badges.appendChild(span);
    };
    const level = node.local ? node.local.level : 'missing';
    const badge = this.levelBadge(level);
    addBadge(badge.label, badge.kind, node.local?.reason || '');
    if (overview) {
      addBadge(node.fetched === false ? '无记录' : '有记录',
        node.fetched === false ? 'miss' : 'ok');
      if (degree === 0) addBadge('孤立', 'miss');
    }
    return badges;
  },

  /** 详情关键数字一行：被引数 + 总览连线数或种子视图的关联度 */
  stats(doc, node, overview, degree, sim) {
    const stats = doc.createElement('div');
    stats.className = 'zg-detail-stats';
    const addStat = (label, value) => {
      const item = doc.createElement('span');
      const b = doc.createElement('b');
      b.textContent = label;
      item.appendChild(b);
      item.appendChild(doc.createTextNode(' ' + value));
      stats.appendChild(item);
    };
    addStat('被引', String(node.citationCount ?? 0));
    if (overview) addStat('连线数', String(degree));
    else if (sim !== null) addStat('与种子关联度', (sim * 100).toFixed(1) + '%');
    return stats;
  },

  /** 详情折叠区「更多信息」：连线构成、记录来源与匹配依据（节点半径/透明度等绘制参数不上界面） */
  more(doc, node, overview, degree, opts) {
    const o = opts || {};
    const text = typeof o.text === 'function' ? o.text : () => '';
    const textf = typeof o.textf === 'function' ? o.textf : () => '';
    const label = key => text(key) || key.replace(/^zg-/, '');
    const more = [];
    if (overview) {
      more.push([label('zg-detail-degree'), textf('zg-detail-degree-value', {
        inCount: Number(node.inDegree) || 0, outCount: Number(node.outDegree) || 0
      })]);
      more.push([label('zg-detail-fetched'), node.fetched === false
        ? text('zg-detail-never-fetched')
        : textf('zg-detail-records', {
          references: node.records ? node.records.references : 0,
          citations: node.records ? node.records.citations : 0
        })]);
      if (degree === 0) {
        more.push([label('zg-detail-island'), text('zg-detail-island-why')]);
      }
      if (node.observedAt) {
        more.push([label('zg-detail-observed'),
          new Date(node.observedAt).toLocaleString()]);
      }
    }
    more.push(['本地条目', node.local?.item ? node.local.item.getField('title') : '—']);
    more.push(['DOI', (node.externalIds && node.externalIds.DOI) || '—']);
    if (node.local?.reason) more.push(['匹配依据', node.local.reason]);

    const details = doc.createElement('details');
    details.className = 'zg-detail-more';
    details.open = !!o.open;
    const summary = doc.createElement('summary');
    summary.textContent = '更多信息';
    details.appendChild(summary);
    details.addEventListener('toggle', () => {
      if (typeof o.onToggle === 'function') o.onToggle(details.open);
    });
    for (const [rowLabel, value] of more) {
      const p = doc.createElement('p');
      const strong = doc.createElement('strong');
      strong.textContent = rowLabel + '：';
      p.appendChild(strong);
      p.appendChild(doc.createTextNode(value));
      details.appendChild(p);
    }
    return details;
  },

  /**
   * 把完整详情写进 box：清空 → 标题 → 作者·年份·期刊（全缺则跳过）→ 徽标 → 关键数字 → 折叠区。
   * opts: { overview, degree, sim, text, textf, moreOpen, onMoreToggle }
   */
  populate(doc, box, node, opts) {
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    const o = opts || {};
    const overview = !!o.overview;
    const degree = o.degree == null ? 0 : o.degree;
    const sim = o.sim === undefined ? null : o.sim;

    const h = doc.createElement('h3');
    h.textContent = node.title || '(untitled)';
    box.appendChild(h);

    const authors = (node.authors || []).map(a => a.name).filter(Boolean);
    const metaBits = [authors.join(', '), node.year, node.venue].filter(Boolean);
    if (metaBits.length) {
      const meta = doc.createElement('p');
      meta.className = 'zg-detail-meta';
      meta.textContent = metaBits.join(' · ');
      box.appendChild(meta);
    }

    box.appendChild(this.badges(doc, node, overview, degree));
    box.appendChild(this.stats(doc, node, overview, degree, sim));
    box.appendChild(this.more(doc, node, overview, degree, {
      text: o.text,
      textf: o.textf,
      open: !!o.moreOpen,
      onToggle: o.onMoreToggle
    }));
  }
};
