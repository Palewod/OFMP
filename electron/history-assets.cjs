// All immutable references emitted by HistoryCodec must be understood by
// both lazy loading and collection. Keep that format contract in one place.
function referencedAssetIds(data) {
  const ids = new Set();
  if (typeof data !== "string") return ids;
  for (const m of data.matchAll(
    /"__ofmp_(?:asset|svg|config|chain)"\s*:\s*"([\w-]{1,100})"/g,
  ))
    ids.add(m[1]);
  for (const m of data.matchAll(/"__ofmp_node_blocks"\s*:\s*(\[[^\]]*\])/g)) {
    const blocks = JSON.parse(m[1]);
    if (
      !blocks.every((id) => typeof id === "string" && /^[-\w]{1,100}$/.test(id))
    )
      throw Error("历史节点引用无效");
    for (const id of blocks) ids.add(id);
  }
  return ids;
}
module.exports = { referencedAssetIds };
