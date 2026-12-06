import { allNodes } from '../geometry/rings.js';

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function historyNodeBucket(id) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return hash & 255;
}

export function historyNodeChanges(before, after, readBlock, inverse) {
  const changes = new Map();
  const compare = (source, target, sourceKeys, targetKeys, coordinatePair) => {
    for (const id of sourceKeys) {
      if (Object.hasOwn(target, id)) continue;
      changes.set(id, undefined);
      if (inverse?.size < 4096) inverse.set(id, source[id]);
    }
    for (const id of targetKeys) {
      const previous = source[id], point = target[id];
      const identical = coordinatePair?.(id) && previous
        ? previous.x === point.x && previous.y === point.y : same(previous, point);
      if (!identical) {
        changes.set(id, point);
        if (inverse?.size < 4096) inverse.set(id, Object.hasOwn(source, id) ? previous : undefined);
      }
    }
  };
  const left = before.__ofmp_node_blocks, right = after.__ofmp_node_blocks;
  if (!left || !right) {
    const unpack = (blocks, inline) => blocks ? Object.assign({}, ...blocks.map(id => readBlock(id).values)) : inline;
    const source = unpack(left, before), target = unpack(right, after);
    compare(source, target, Object.keys(source), Object.keys(target));
    return changes;
  }
  const differentBlocks = (ids, excluded) => {
    const blocks = new Map();
    for (const id of ids) {
      if (excluded.has(id)) continue;
      const block = readBlock(id);
      if (block.keys.length) blocks.set(historyNodeBucket(block.keys[0]), block);
    }
    return blocks;
  };
  const oldIds = new Set(left), newIds = new Set(right);
  const oldBlocks = differentBlocks(left, newIds), newBlocks = differentBlocks(right, oldIds);
  for (const bucket of new Set([...oldBlocks.keys(), ...newBlocks.keys()])) {
    const old = oldBlocks.get(bucket), next = newBlocks.get(bucket);
    compare(old?.values || {}, next?.values || {}, old?.keys || [], next?.keys || [],
      id => !old?.other?.has(id) && !next?.other?.has(id));
  }
  return changes;
}

function patchAtlas(archive, before, after, codec) {
  const old = before ? JSON.parse(before) : {};
  const next = JSON.parse(after);
  const atlas = { ...archive };
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (key === 'features' || key === 'nodes' || same(old[key], next[key])) continue;
    if (Object.hasOwn(next, key)) atlas[key] = codec.decode(next[key]);
    else delete atlas[key];
  }
  const nodes = !same(old.nodes, next.nodes)
    ? historyNodeChanges(codec.decode(old.nodes) || {}, codec.decode(next.nodes) || {}, codec.readNodes) : new Map();
  const sourceNodes = {};
  const removedSources = new Set();
  let featuresChanged = false;
  const features = {};
  for (const [id, raw] of Object.entries(next.features)) {
    if (archive?.features[id] && same(old.features?.[id], raw)) features[id] = archive.features[id];
    else {
      featuresChanged = true;
      features[id] = codec.readFeature(JSON.stringify(raw), sourceNodes);
      const previous = archive?.features[id];
      if (previous?.extensions?.svgSource) for (const node of allNodes(previous)) removedSources.add(node);
    }
  }
  for (const [id, feature] of Object.entries(archive?.features || {})) {
    if (Object.hasOwn(features, id)) continue;
    featuresChanged = true;
    if (feature.extensions?.svgSource) for (const node of allNodes(feature)) removedSources.add(node);
  }
  includeSourceNodes(archive?.nodes || {}, Object.values(features), nodes, removedSources, sourceNodes);
  atlas.features = featuresChanged || !archive ? features : archive.features;
  atlas.nodes = archive?.nodes || {};
  return { atlas, nodes };
}

function includeSourceNodes(currentNodes, features, nodes, removedSources, sourceNodes) {
  const sourceIds = Object.keys(sourceNodes);
  const deleted = [...nodes].filter(([, point]) => point === undefined).map(([id]) => id);
  if (!removedSources.size && !sourceIds.length && !deleted.length) return;
  if (!removedSources.size && !sourceIds.length && !features.some(f => f.extensions?.svgSource)) return;
  const candidates = new Set([...removedSources, ...sourceIds, ...deleted]);
  const regular = new Set(), source = new Set();
  for (const feature of features) {
    const owners = feature.extensions?.svgSource ? source : regular;
    for (const id of allNodes(feature)) if (candidates.has(id)) owners.add(id);
  }
  for (const id of removedSources) {
    if (!source.has(id) && !regular.has(id) && !nodes.has(id)) nodes.set(id, undefined);
  }
  for (const id of deleted) if (source.has(id) && !regular.has(id)) nodes.delete(id);
  for (const id of sourceIds) {
    if (regular.has(id)) continue;
    if (same(currentNodes[id], sourceNodes[id])) nodes.delete(id);
    else nodes.set(id, sourceNodes[id]);
  }
}

export function applyHistoryNodes(target, changes) {
  for (const [id, point] of changes) {
    if (point === undefined) delete target[id];
    else target[id] = structuredClone(point);
  }
}

// Build the complete change before mutating live objects. Missing or damaged
// history assets must never leave a partially reverted document on screen.
export function prepareHistoryTransition(project, before, after, codec) {
  const { nodes: oldNodes, extensions: oldExt, ...oldHeader } = before.header;
  const { nodes: newNodes, extensions: newExt, ...newHeader } = after.header;
  if (oldHeader.id !== project.id || newHeader.id !== project.id) throw Error('历史记录不属于当前项目');
  const nodes = codec.nodeChanges(oldNodes, newNodes);
  const changed = new Map();
  let features = project.features;
  if (before.records.length !== after.records.length || after.records.some((record, index) => record !== before.records[index])) {
    const existing = new Map(project.features.map((feature, index) => [feature.id, { feature, raw: before.records[index] }]));
    const removedSources = new Set();
    const sourceNodes = {};
    features = after.records.map((raw, index) => {
      const id = after.ids[index], prior = existing.get(id);
      existing.delete(id);
      if (prior?.raw === raw) return prior.feature;
      const feature = codec.readFeature(raw, sourceNodes);
      changed.set(id, { before: prior?.feature, after: feature });
      return feature;
    });
    for (const [id, { feature }] of existing) changed.set(id, { before: feature });
    for (const { before: feature } of changed.values())
      if (feature?.extensions?.svgSource) for (const id of allNodes(feature)) removedSources.add(id);
    includeSourceNodes(project.nodes, features, nodes, removedSources, sourceNodes);
  }
  const fields = {};
  for (const key of new Set([...Object.keys(oldHeader), ...Object.keys(newHeader)]))
    if (!same(oldHeader[key], newHeader[key])) fields[key] = codec.decode(newHeader[key]);
  const extensions = { ...project.extensions };
  const extKeys = new Set();
  for (const key of new Set([...Object.keys(oldExt), ...Object.keys(newExt)])) {
    if (key === '__ofmpStyleContext' || same(oldExt[key], newExt[key])) continue;
    extKeys.add(key);
    if (Object.hasOwn(newExt, key)) extensions[key] = codec.decode(newExt[key]);
    else delete extensions[key];
  }
  let atlasNodes = null;
  if (before.atlas !== after.atlas) {
    extKeys.add('planetAtlas');
    if (after.atlas) {
      const patch = patchAtlas(project.extensions.planetAtlas, before.atlas, after.atlas, codec);
      extensions.planetAtlas = patch.atlas;
      atlasNodes = patch.nodes;
    } else delete extensions.planetAtlas;
  }
  const styleContextChanged = extKeys.has('display') || !same(oldExt.__ofmpStyleContext, newExt.__ofmpStyleContext);
  if (styleContextChanged) extensions.display = { ...extensions.display };
  const context = styleContextChanged && codec.decode(newExt.__ofmpStyleContext);
  return { fields, extensions, extKeys, features, changed, nodes, atlasNodes, styleContextChanged, context };
}
