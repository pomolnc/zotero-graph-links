/**
 * 图谱窗口导出（从 content/graph.js 的 exportCSV / exportStyleSheet / exportSvgString /
 * saveExport / download 抽出）：CSV 文本、导出件样式表、SVG 克隆序列化与落盘。
 *
 * 纯拼装逻辑（csvRows / csvText / styleSheet）不碰 DOM 与 Zotero；svgString 接 doc 与
 * 可注入的 serializer；save 接 Zotero 单例并把「写盘失败」交给 onError，无写盘能力时
 * 退化为浏览器下载（bench / 测试）。主题色由调用方从 getComputedStyle 读出后传入。
 */
var ZoteroGraphExport = {
  /** CSV 固定前 8 列（种子视图口径，不随总览功能改变语义） */
  CSV_HEADER: ['title', 'year', 'doi', 'status', 'similarity', 'radius', 'citations', 'localItemKey'],
  /** 总览在 8 列之后追加的 4 列 */
  OVERVIEW_HEADER: ['degree', 'inDegree', 'outDegree', 'fetched'],

  /** 导出件字体栈（与 style.css 保持一致） */
  FONT_STACK: '"Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif',

  /** 主题令牌缺省值（浅色主题；深色由调用方传入实际值） */
  DEFAULT_THEME: {
    fg: '#26221c',
    bg: '#fbf8f1',
    focus: '#2e6472',
    edgeCite: '#a94a26',
    edgeCo: '#6f5b86',
    muted: '#6f695d',
    surface: '#efe9dc',
    border: '#d9d0bd'
  },

  /**
   * 组装 CSV 行：graph 节点 → 行数组。opts:
   *   overview   总览口径（追加 degree/inDegree/outDegree/fetched 四列）
   *   similarity (node) → 与种子关联度或 ''（种子节点为空）
   *   radius     (node) → 节点半径数值（保留两位小数）
   */
  csvRows(graph, opts) {
    const o = opts || {};
    const overview = !!o.overview;
    const rows = [this.CSV_HEADER.concat(overview ? this.OVERVIEW_HEADER : [])];
    for (const node of (graph && graph.nodes) || []) {
      const row = [
        node.title || '',
        node.year || '',
        (node.externalIds && node.externalIds.DOI) || '',
        node.local ? node.local.level : 'missing',
        typeof o.similarity === 'function' ? o.similarity(node) : '',
        typeof o.radius === 'function' ? o.radius(node).toFixed(2) : '',
        String(node.citationCount ?? 0),
        node.local?.item ? String(node.local.item.key) : ''
      ];
      if (overview) {
        row.push(String(node.degree ?? 0), String(node.inDegree ?? 0),
          String(node.outDegree ?? 0), node.fetched === false ? 'no' : 'yes');
      }
      rows.push(row);
    }
    return rows;
  },

  /** 行数组 → CSV 文本（每格加双引号、内部双引号转义、CRLF 换行、前置 BOM） */
  csvText(rows) {
    const csv = (rows || [])
      .map(row => row.map(cell => '"' + String(cell).replace(/"/g, '""') + '"').join(','))
      .join('\r\n');
    return '\ufeff' + csv;
  },

  /** 一步出完整 CSV 文本 */
  csv(graph, opts) {
    return this.csvText(this.csvRows(graph, opts));
  },

  /**
   * 导出件的样式。屏幕上这些规则来自 style.css；导出件是独立文件，不带 CSS 就会丢：
   * 非缩放描边（线宽会跟着视图缩放变细）、标签颜色（深色主题下变黑）、选中环、背景色。
   * 只补「页面 CSS 里生效、而行内属性没写」的那几条，写多了会和行内属性打架。
   * 字号的 `font-size` 故意不写：标签已按 1/k 反向缩放过，再写死 11px 会让导出件字变小。
   * opts: { timeline, k }（时间轴图追加轴/网格/未知区/标注规则；k 用于标签描边 3/k）
   */
  styleSheet(theme, opts) {
    const t = Object.assign({}, this.DEFAULT_THEME, theme || {});
    const o = opts || {};
    const font = this.FONT_STACK;
    const labelK = Number(o.k) > 0 ? Number(o.k) : 1;
    const base = '.zg-edge{vector-effect:non-scaling-stroke}'
      + '.zg-edge-preview{display:none}'
      + '.zg-node circle{stroke-width:2;vector-effect:non-scaling-stroke}'
      + '.zg-node.seed circle{stroke-width:4}'
      + '.zg-node text{fill:' + t.fg
      + ';font-family:' + font
      + ';paint-order:stroke;stroke:' + t.bg
      + ';stroke-width:' + (3 / labelK).toFixed(2) + ';stroke-linejoin:round}'
      + '.zg-node text.zg-label-hidden{display:none}'
      + '.zg-node.selected circle{stroke:' + t.focus + ';stroke-width:4;opacity:1}'
      + '.zg-node.selected text{font-weight:600}'
      // 放射状的孤立节点：虚线描边，与「疑似收录」的 dasharray 用不同节奏区分
      + '.zg-node.isolated circle{stroke-dasharray:2 4;stroke-width:2.5}'
      // 总览的三类边与「从未抓取」节点：导出件脱离 style.css 后这些全是默认黑，
      // 不补就会把「有证据 / 没证据」的区分丢掉
      + '.zg-edge.cite{stroke:' + t.edgeCite + '}'
      + '.zg-edge.cocitation{stroke:' + t.edgeCo + ';stroke-dasharray:5 4}'
      + '.zg-node.unfetched circle{fill:none;stroke-opacity:0.9}'
      + '.zg-node.unfetched text{fill:' + t.muted + '}'
      + '.zg-arrow{fill:' + t.edgeCite + '}';
    // 时间轴图（年表散点图）的轴/网格/未知区/关键标注都不在 base 里，导出件脱离
    // style.css 后必须把颜色、字号、引线、选中态一并带上；只在时间轴图时追加，
    // 免得放射状/力导向的导出件白背一段用不上的规则
    if (!o.timeline) return base;
    return base
      + '.zg-tl-axis{stroke:' + t.muted + ';stroke-opacity:0.65;stroke-width:1}'
      + '.zg-tl-grid{stroke:' + t.muted + ';stroke-opacity:0.16;stroke-width:1}'
      + '.zg-tl-tick{stroke:' + t.muted + ';stroke-opacity:0.35;stroke-width:1}'
      + '.zg-tl-tick.major{stroke-opacity:0.55}'
      + '.zg-tl-tick-label{fill:' + t.muted + ';font-family:' + font + ';font-size:12px}'
      + '.zg-tl-axis-note{fill:' + t.muted + ';font-family:' + font + ';font-size:12px}'
      + '.zg-tl-unknown-panel{fill:' + t.surface + ';stroke:' + t.border + ';stroke-width:1}'
      + '.zg-tl-unknown-title{fill:' + t.fg + ';font-weight:600;font-size:12px;font-family:' + font + '}'
      + '.zg-tl-mark circle{stroke-width:1.2}'
      + '.zg-tl-mark.ambiguous circle{stroke-dasharray:2 2}'
      + '.zg-tl-mark.key circle{stroke-width:1.6}'
      + '.zg-tl-mark.selected circle{stroke:' + t.focus + ';stroke-width:2.6}'
      + '.zg-tl-label{fill:' + t.fg + ';font-size:12px;paint-order:stroke;stroke:' + t.bg
      + ';stroke-width:3px;stroke-linejoin:round;font-family:' + font + '}'
      + '.zg-tl-callout.selected .zg-tl-label{fill:' + t.focus + ';font-weight:600}'
      + '.zg-tl-leader{stroke:' + t.muted + ';stroke-opacity:0.5;stroke-width:1}';
  },

  /**
   * 导出用的 SVG 文本：克隆 DOM + 内联样式 + 补背景。opts:
   *   sheet      样式表正文（调用方给 exportStyleSheet() 的结果）
   *   bg         背景填充色
   *   serializer 可注入序列化器（缺省 new XMLSerializer()）
   */
  svgString(doc, svg, opts) {
    const o = opts || {};
    if (!svg || !svg.childNodes || !svg.childNodes.length) return null;
    const ns = 'http://www.w3.org/2000/svg';
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', ns);
    const style = doc.createElementNS(ns, 'style');
    style.textContent = o.sheet || '';
    const first = clone.firstChild;
    clone.insertBefore(style, first);
    // 屏幕上的底色挂在 <html> 上，导出件自己补一块，否则深色主题会变成白底浅字
    const box = (svg.getAttribute('viewBox') || '0 0 800 600').split(/[\s,]+/).map(Number);
    const bg = doc.createElementNS(ns, 'rect');
    bg.setAttribute('x', String(box[0]));
    bg.setAttribute('y', String(box[1]));
    bg.setAttribute('width', String(box[2]));
    bg.setAttribute('height', String(box[3]));
    bg.setAttribute('fill', o.bg || this.DEFAULT_THEME.bg);
    clone.insertBefore(bg, first);
    const serializer = o.serializer || new XMLSerializer();
    return serializer.serializeToString(clone);
  },

  /**
   * 落盘。两条“照理说能用”的路都不行，真机实测：
   * 1) `<a download>` 在 Zotero 的 chrome 窗口里被吞——点击不报错、也不产生文件；
   * 2) nsIFilePicker 在这个桌面会话里弹不出来（连 Zotero 自己的「导出文献库」也弹不出），
   *    `show()` 的 Promise 永远不 resolve，界面就此卡在“点了没反应”。
   * 所以这里直接写盘：落到 <Zotero 数据目录>/export/，重名自动加序号，路径交给 onSaved。
   * 没有写盘能力（bench / 测试）退化为浏览器下载，返回 null。
   */
  save(zotero, filename, text, handlers) {
    const h = handlers || {};
    const onSaved = typeof h.onSaved === 'function' ? h.onSaved : () => {};
    const onError = typeof h.onError === 'function' ? h.onError : () => {};
    const file = zotero && zotero.File;
    const canWrite = !!(zotero && zotero.DataDirectory && file
      && typeof file.createDirectoryIfMissingAsync === 'function'
      && typeof file.putContentsAsync === 'function');
    if (!canWrite) {
      this.download(filename, text);
      return Promise.resolve(null);
    }
    const sep = zotero.isWin ? '\\' : '/';
    const dir = zotero.DataDirectory.dir + sep + 'export';
    const stem = filename.replace(/\.[^.]+$/, '');
    const suffix = filename.slice(stem.length);
    let path = dir + sep + filename;
    return file.createDirectoryIfMissingAsync(dir).then(() => {
      for (let i = 2; file.pathToFile(path).exists(); i++) {
        path = dir + sep + stem + '-' + i + suffix;
      }
      return file.putContentsAsync(path, text);
    }).then(() => {
      onSaved(path);
      return path;
    }).catch(e => {
      onError(e);
      return null;
    });
  },

  /** 浏览器下载回退（bench 无 Zotero；或写盘能力不可用时）。env 可注入 document/Blob/URL/setTimeout */
  download(filename, text, env) {
    const e = env || {};
    const doc = e.document || (typeof document !== 'undefined' ? document : null);
    const BlobCtor = e.Blob || (typeof Blob !== 'undefined' ? Blob : null);
    const Url = e.URL || (typeof URL !== 'undefined' ? URL : null);
    const schedule = e.setTimeout || (typeof setTimeout === 'function' ? setTimeout : null);
    if (!doc || !BlobCtor || !Url) return;
    const url = Url.createObjectURL(new BlobCtor([text], { type: 'text/plain;charset=utf-8' }));
    const link = doc.createElement('a');
    link.href = url;
    link.download = filename;
    doc.body.appendChild(link);
    link.click();
    link.remove();
    if (schedule) schedule(() => Url.revokeObjectURL(url), 1000);
  }
};
