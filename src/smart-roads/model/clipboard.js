export function copySmartRelationships(project, ids) {
  const selected = new Set(ids);
  const smartJunctions = Object.fromEntries(
    Object.entries(project.extensions.smartJunctions || {}).filter(([key]) =>
      key
        .slice(0, key.lastIndexOf(':'))
        .split('|')
        .every((id) => selected.has(id)),
    ),
  );
  return structuredClone({ smartJunctions });
}

export function pasteSmartRelationships(project, clip, ids) {
  for (const [key, settings] of Object.entries(clip.smartJunctions || {})) {
    const split = key.lastIndexOf(':'),
      parents = key.slice(0, split).split('|');
    if (!parents.every((id) => ids.has(id))) continue;
    const target =
      parents
        .map((id) => ids.get(id))
        .sort()
        .join('|') + key.slice(split);
    project.extensions.smartJunctions ??= {};
    project.extensions.smartJunctions[target] = structuredClone(settings);
  }
}
