// 夹具：中英混排、两侧数量不对称、含三种库内状态。
// 生成器（make-item-pane-svg.mjs）与测试共用同一份，否则黄金样本对不上。
export const SEED_TITLE = '集成熔池相机的焊枪用于焊接过程数据采集';

const REF_TITLES = [
  'A review of recent methods and applications in surgical robotics',
  '基于视觉的焊接熔池特征提取与缺陷识别方法研究',
  'Real-time soft tissue modelling for robotic surgery: a survey',
  '面向人形机器人的自主焊接轨迹规划与工艺参数优化',
  'Deep learning for welding seam tracking with arc light interference'
];

const CIT_TITLES = [
  'Haptic guidance can enhance motor learning of a steering task',
  '多模态数据采集系统在弧焊机器人中的应用',
  'Gravity compensation in robotics: a tutorial',
  'A survey of sim-to-real transfer for manipulation'
];

export const makeRecord = (type, title, i) => ({
  type,
  paperId: 'p' + i,
  title,
  year: 2000 + (i % 20),
  localLevel: i % 5 === 0 ? 'matched' : (i % 7 === 0 ? 'ambiguous' : 'missing')
});

export const refs20 = () => Array.from({ length: 20 }, (_, i) =>
  makeRecord('reference', REF_TITLES[i % REF_TITLES.length] + ' #' + i, i));

export const cits8 = () => Array.from({ length: 8 }, (_, i) =>
  makeRecord('citation', CIT_TITLES[i % CIT_TITLES.length] + ' #' + i, 100 + i));

/** 列表布局的四个用例：常规宽度、宽面板、施引为空、极少数据 */
export const listCases = () => [
  { name: 'w300', width: 300, refs: refs20(), cits: cits8(), seed: SEED_TITLE },
  { name: 'w500', width: 500, refs: refs20(), cits: cits8(), seed: SEED_TITLE },
  { name: 'refsOnly', width: 300, refs: refs20(), cits: [], seed: 'Only references' },
  { name: 'sparse', width: 300, refs: refs20().slice(0, 3), cits: cits8().slice(0, 3), seed: SEED_TITLE }
];

/** 固定 16 节点 / 29 边的缩略图：两簇 + 种子，覆盖 seed/similarity 两类边与三种库内状态 */
export function miniFixture() {
  const nodes = [{ id: 'S', title: 'Seed paper', year: 2018, relation: 'seed', x: 0, y: 0 }];
  for (let i = 0; i < 15; i++) {
    nodes.push({
      id: 'n' + i,
      title: 'Node ' + i + ' — a fairly long title to exercise tooltips',
      year: 2005 + i,
      relation: i % 3 === 0 ? 'citation' : 'reference',
      x: 0,
      y: 0
    });
  }
  const edges = [];
  for (let i = 0; i < 15; i++) edges.push({ source: 'S', target: 'n' + i, kind: 'seed', sim: 0 });
  for (let i = 1; i < 8; i++) edges.push({ source: 'n0', target: 'n' + i, kind: 'similarity', sim: 0.15 * (i % 5) });
  for (let i = 8; i < 15; i++) edges.push({ source: 'n7', target: 'n' + i, kind: 'similarity', sim: 0.4 });

  const levels = new Map();
  nodes.forEach(node => {
    if (node.id === 'S') return;
    const level = node.id.endsWith('2') ? 'matched' : (node.id.endsWith('5') ? 'ambiguous' : 'missing');
    levels.set(node.id, { localLevel: level, title: node.title });
  });
  return { nodes, edges, levels, width: 300, height: 250 };
}
