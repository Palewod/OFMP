import '../webview-compat.js';
import { planetWindow } from "./atlas.js";
import { planetVectorSVG } from "./vector-preview.js";
import { simplifyChain } from "../editor/geometry/simplify.js";
import {restoreStyleContext} from '../editor/model/style-context.js';

let project = null;
const queue = new Map();
const renderContexts = new Map();
const displayChains = new Map();
let displayContext = null;
let scheduled = false;
let windowPool = null;
function simplifyDisplay(p, tolerance, atlas, contextKey) {
  if (!(tolerance > 0)) return;
  if (displayContext !== contextKey) {
    displayChains.clear();
    displayContext = contextKey;
  }
  let chains = displayChains.get(tolerance);
  if (!chains) {
    if (displayChains.size >= 4) displayChains.delete(displayChains.keys().next().value);
    displayChains.set(tolerance, chains = new Map());
  }
  const protectedIds = new Set();
  for (const f of p.features)
    for (const span of f.spans || []) {
      protectedIds.add(span.from);
      protectedIds.add(span.to);
    }
  const ring = (ids) => {
    if (ids.length < 5) return ids;
    const closed = ids[0] === ids.at(-1),
      chain = simplifyChain(p, ids, tolerance, protectedIds);
    return chain.length < (closed ? 4 : 2) ? ids : chain;
  };
  p.features = p.features.map((f) => {
    if (
      f.geometry !== "line" ||
      f.nodes.length < 5 ||
      f.extensions?.svgSource ||
      f.extensions?.smartRoad?.enabled
    )
      return f;
    const known = chains.get(f.id);
    if (known) return known.length === f.nodes.length ? f : { ...f, nodes: known };
    for (const id of f.nodes)
      if (atlas.nodeUse[id] > 1) protectedIds.add(id);
    const nodes = ring(f.nodes);
    const bounds = atlas.features[f.id]?.geoBounds;
    if (chains.size < 8000 && bounds && bounds.east - bounds.west <= 180)
      chains.set(f.id, nodes);
    return nodes === f.nodes ? f : { ...f, nodes };
  });
}
function processQueue() {
  scheduled = false;
  const jobs = [...queue.values()];
  queue.clear();
  jobs.sort(
    (a, b) =>
      Number(a.channel.startsWith("overview")) -
      Number(b.channel.startsWith("overview")),
  );
  for (const job of jobs) {
    try {
      const started = performance.now();
      const args = job.args, source = job.window || project;
      if (job.window) {
        const context = renderContexts.get(job.contextKey);
        if (!context) throw Error('Expired planet render context');
        source.styles = context.styles;
        Object.assign(source.extensions, context.extensions);
        restoreStyleContext(source, context.styleContext);
      }
      const p = planetWindow(source, args.queryBox || args.box, {
          projection: args.projection,
          local: !!args.local,
          includeReferences: false,
          minimumSize: args.minimumSize || 0,
          candidateIds: job.candidateIds || (job.window ? Object.keys(job.window.extensions.planetAtlas.features) : null),
          projectedNodes: job.projectedNodes,
        });
      const windowed = performance.now();
      simplifyDisplay(p, 0.25 / args.options.layoutScale, source.extensions.planetAtlas,
        JSON.stringify([job.contextKey, args.projection.editorProjection, args.projection.centralMeridian,
          args.projection.radius, args.projection.flattening, args.projection.crs]));
      const projected = performance.now(), stages = {};
      const markup = planetVectorSVG(p, {
        ...args.options,
        externalBackground: args.options.background === false,
        visible: () => args.visible,
        featureOpacityOverride: (_f, _p, base) => base * args.opacity,
        onStage: (name, at) => { stages[name] = at - projected; },
      });
      const bytes = new TextEncoder().encode(markup);
      const metrics = { features: p.features.length, bytes: bytes.length, transferred: job.transferred,
        projectMs: windowed - started, simplifyMs: projected - windowed,
        drawingMs: performance.now() - projected, stages };
      self.postMessage({ id: job.id, bytes: bytes.buffer, metrics }, [bytes.buffer]);
    } catch (error) {
      self.postMessage({ id: job.id, error: error.stack || error.message });
    }
  }
}
self.onmessage = ({ data }) => {
  try {
    if (data.type === 'render-context') {
      renderContexts.set(data.contextKey, data);
      if (renderContexts.size > 4) renderContexts.delete(renderContexts.keys().next().value);
      return;
    }
    if (data.type === "data") {
      displayChains.clear();
      if (!project || data.reset) {
        project = {
          ...data.project,
          nodes: {},
          features: [],
          references: [],
          extensions: {
            ...data.project.extensions,
            planetAtlas: {
              version: 1,
              coordinateFormat: "lonlat-e8",
              nodes: {},
              features: {},
              references: {},
              referenceOrder: [],
              nodeUse: {},
            },
          },
        };
      }
      const atlas = project.extensions.planetAtlas;
      const unused = new Set();
      for (const id of [...data.removed, ...Object.keys(data.features)]) {
        const old = atlas.features[id];
        if (old)
          for (const node of new Set([
            ...(old.nodes || []),
            ...(old.holes || []).flat(),
          ])) {
            atlas.nodeUse[node] = (atlas.nodeUse[node] || 1) - 1;
            if (!atlas.nodeUse[node]) unused.add(node);
          }
        delete atlas.features[id];
      }
      Object.assign(atlas.nodes, data.nodes);
      Object.assign(atlas.features, data.features);
      for (const f of Object.values(data.features))
        for (const node of new Set([
          ...(f.nodes || []),
          ...(f.holes || []).flat(),
        ]))
          atlas.nodeUse[node] = (atlas.nodeUse[node] || 0) + 1;
      for (const id of unused)
        if (!atlas.nodeUse[id]) {
          delete atlas.nodes[id];
          delete atlas.nodeUse[id];
        }
      Object.assign(atlas, data.index);
      Object.assign(project, {
        ...data.project,
        extensions: { ...data.project.extensions, planetAtlas: atlas },
      });
      restoreStyleContext(project, data.styleContext);
      self.postMessage({ id: data.id, ready: true });
      return;
    }
    if (data.poolVersion != null) {
      if (windowPool?.version !== data.poolVersion)
        windowPool = { version: data.poolVersion, projections: new Map(),
          atlas: { features: {}, nodes: {}, nodeUse: {}, nativeNodes: {}, references: {},
            referenceOrder: [], tiles: {}, fineTiles: {}, wide: [], wideFine: [] } };
      const packet = data.window.extensions.planetAtlas;
      const nodeIds = Object.keys(packet.nodes);
      data.transferred = { nodes: nodeIds.length, features: Object.keys(packet.features).length };
      for (const id of nodeIds) {
        if (windowPool.atlas.nodes[id])
          for (const coordinates of windowPool.projections.values()) coordinates.delete(id);
        delete windowPool.atlas.nativeNodes[id];
      }
      for (const table of ['features', 'nodes', 'nodeUse', 'nativeNodes'])
        Object.assign(windowPool.atlas[table], packet[table]);
      data.window.extensions.planetAtlas = windowPool.atlas;
      const p = data.args.projection;
      const projection = [p.editorProjection, p.centralMeridian, p.radius, p.flattening, p.crs].join(':');
      if (!windowPool.projections.has(projection)) {
        if (windowPool.projections.size >= 2)
          windowPool.projections.delete(windowPool.projections.keys().next().value);
        windowPool.projections.set(projection, new Map());
      }
      data.projectedNodes = windowPool.projections.get(projection);
    }
    queue.set(data.channel, data);
    if (!scheduled) {
      scheduled = true;
      setTimeout(processQueue, 0);
    }
  } catch (error) {
    self.postMessage({ id: data.id, error: error.stack || error.message });
  }
};
self.postMessage({ boot: true });
