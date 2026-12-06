import { punctuationLabels } from '../input/bindings.js';
export const shortcutLabel = (spec) =>
  String(spec || '')
    .split('+')
    .map((part) => ({
      ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', enter: 'Enter',
      escape: 'Esc', delete: 'Delete', space: 'Space', tab: 'Tab',
      backspace: 'Backspace', arrowup: 'Up', arrowdown: 'Down',
      arrowleft: 'Left', arrowright: 'Right',
    })[part.toLowerCase()] || punctuationLabels[part.toLowerCase()] || part.toUpperCase())
    .join('+');

const obvious = new Set(['escape', 'enter', 'ctrl+z', 'ctrl+shift+z', 'ctrl+y']);
const shortcutHint = (label, spec) =>
  spec && !String(spec).includes('+') && !obvious.has(String(spec).toLowerCase())
    ? `${label}(${shortcutLabel(spec)})` : '';

function contextHint(s) {
  const key = (name) => s.shortcuts?.[name];
  if (s.contextOverride) return [...s.contextOverride.matchAll(/[^\s()·]+\([^()\r\n]+\)/gu)]
    .map(match=>match[0]).join('  ');
  if (s.picker) return [shortcutHint('确认', key('confirmLayer')),
    shortcutHint('取消', key('cancel'))].filter(Boolean).join('  ');
  if (s.bridge || s.removeSpan) return [shortcutHint('完成', key('finish')),
    shortcutHint('取消', key('cancel'))].filter(Boolean).join('  ');
  if (s.drag === 'objects' || s.drag === 'node')
    return shortcutHint('取消吸附', s.drawSnapModifier);
  if (s.tool === 'line' || s.tool === 'polygon')
    return [shortcutHint('完成', key('finish')),
      s.orthogonal ? (s.orthogonalDirectionPicking
        ? ''
        : `选择正交方向(${shortcutLabel(s.directionModifier)})`) : shortcutHint('定向', s.directionModifier),
      shortcutHint('取消吸附', s.drawSnapModifier),
      shortcutHint('取消', key('cancel'))].filter(Boolean).join('  ');
  if (s.tool === 'insert') return shortcutHint('取消', key('cancel'));
  if (s.tool === 'point' || s.tool === 'box') return '';
  const items = [shortcutHint('撤销', key('undo')),
    shortcutHint('重做', key('redo'))];
  if (s.tapInsertNodeKey) items.push(shortcutHint('增点', s.tapInsertNodeKey));
  if (s.tapMoveNodeKey) items.push(shortcutHint('移点', s.tapMoveNodeKey));
  if (s.selected) items.push(shortcutHint('切换图层', key('restyle')));
  if (s.canReverse) items.push(shortcutHint('反序', key('reverse')));
  return items.filter(Boolean).join('  ');
}

export function operationHint(s) {
  const toolbar = [
    ['draw', '绘制'], ['insertNode','插入'], ['bridge', '桥梁'], ['tunnel', '隧道'],
    ['joinRoad', '接入'], ['connector', '渠化'],
    ['roundabout', '环岛'], ['engineering', '工程'], ['fill', '填充'], ['orthogonal', '正交'],
    ['measure', '测量'],
  ];
  const layers = [
    ['marker', '地名'],
    ['road', '道路'],
    ['transport', '交通'],
    ['water', '水系'], ['construction', '建筑'],
    ['zoning', '用地'], ['amenity', '设施'],
    ['district', '特殊线'], ['custom', '自定义'],
  ];
  const render = (items) => items.map(([key, label]) =>
    shortcutHint(label, s.shortcuts?.[key])).filter(Boolean).join('  ');
  const eligible = s.tool === 'select' && !s.picker && !s.bridge && !s.removeSpan && !s.drag;
  const geometryTools = eligible ? render([
    ...(s.canSimplify ? [['simplify', '简化']] : []),
    ...(s.canSmooth ? [['smooth', '平滑']] : []),
  ]) : '';
  const pathTools = eligible ? render([
    ...(s.canConnect ? [['connect', '连接']] : []),
    ...(s.canDisconnect ? [['disconnect', '断开']] : []),
  ]) : '';
  const other = [shortcutHint('搜索', s.shortcuts?.searchLayer), contextHint(s), pathTools, geometryTools]
    .filter(Boolean).join('  ');
  return [other, render(toolbar), render(layers)].join('\n');
}
