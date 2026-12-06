export function boundaryPath(project, feature, ids = feature.nodes, closed = false) {
  const gaps = new Set((feature.extensions?.boundaryGaps || []).map((pair) => pair.join('|')));
  return (
    ids
      .map((id, i) => {
        const point = project.nodes[id];
        const move = i === 0 || gaps.has(ids[i - 1] + '|' + id) || gaps.has(id + '|' + ids[i - 1]);
        return `${move ? 'M' : 'L'}${point.x},${point.y}`;
      })
      .join(' ') + (closed ? 'Z' : '')
  );
}
