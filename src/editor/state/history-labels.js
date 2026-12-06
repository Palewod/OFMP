export function describeChange(before, after) {
  try {
    const a = JSON.parse(before),
      b = JSON.parse(after),
      old = new Map(a.features.map((f) => [f.id, f])),
      currentIds = new Set(b.features.map((f) => f.id)),
      added = b.features.filter((f) => !old.has(f.id)),
      removed = a.features.filter((f) => !currentIds.has(f.id));
    if (added.length || removed.length)
      return added.length && removed.length
        ? '替换 ' + removed.length + ' 个对象，生成 ' + added.length + ' 个对象'
        : added.length
          ? '新增 ' + added.length + ' 个对象'
          : '删除 ' + removed.length + ' 个对象';
    if (a.name !== b.name) return '重命名地图';
    if (JSON.stringify(a.references) !== JSON.stringify(b.references)) return '调整或导入底图';
    for (const f of b.features) {
      const prev = old.get(f.id);
      if (JSON.stringify(prev.holes) !== JSON.stringify(f.holes)) return '修改孔洞';
      if (prev.name !== f.name) return '修改对象名称';
      if (prev.nodes.length !== f.nodes.length)
        return prev.nodes.length > f.nodes.length ? '删除或简化节点' : '增加节点';
      if (JSON.stringify(prev.spans) !== JSON.stringify(f.spans)) return '修改桥梁或隧道区段';
      if (JSON.stringify(prev) !== JSON.stringify(f)) return '修改对象属性';
    }
    if (JSON.stringify(a.nodes) !== JSON.stringify(b.nodes)) return '移动节点或对象';
    if (JSON.stringify(a.relations) !== JSON.stringify(b.relations)) return '修改交叉关系';
    return '修改项目设置';
  } catch {
    return '编辑地图';
  }
}
