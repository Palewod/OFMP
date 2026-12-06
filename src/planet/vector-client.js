import {styleContext} from '../editor/model/style-context.js';
import { planetVectorData } from './atlas.js';
const transparentTile = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>').buffer;
const windowFeatureLimit = 16000, windowNodeLimit = 160000;
export class PlanetVectorClient {
  constructor() {
    this.worker = new Worker(new URL("./vector-worker.js", import.meta.url), {
      type: "module",
    });
    this.serial = 0;
    this.pending = new Map();
    this.channels = new Map();
    this.sentFeatures = new Map();
    this.sentNodes = new WeakSet();
    this.renderMetrics = [];
    this.boot = new Promise((resolve, reject) => {
      this.bootReady = resolve;
      this.bootFailed = reject;
    });
    this.worker.onmessage = ({ data }) => {
      if (data.boot) {
        this.bootReady();
        return;
      }
      const pending = this.pending.get(data.id);
      if (!pending) return;
      if (data.metrics) {
        this.renderMetrics.push({ channel: pending.channel, candidateMs: pending.candidateMs,
          responseMs: performance.now() - pending.started, ...data.metrics });
        if (this.renderMetrics.length > 48) this.renderMetrics.shift();
      }
      this.pending.delete(data.id);
      if (pending.channel && this.channels.get(pending.channel) === data.id) this.channels.delete(pending.channel);
      if (data.error) pending.reject(Error(data.error));
      else pending.resolve(data.bytes || data.ready);
    };
    this.worker.onerror = (event) => {
      this.bootFailed(Error(event.message));
      for (const p of this.pending.values()) p.reject(Error(event.message));
      this.pending.clear();
    };
  }
  call(data, channel = null, candidateMs = 0) {
    if (channel && this.channels.has(channel)) {
      const old = this.channels.get(channel);
      this.pending.get(old)?.resolve(null);
      this.pending.delete(old);
    }
    const id = ++this.serial;
    if (channel) this.channels.set(channel, id);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, channel, started: performance.now(), candidateMs });
      this.worker.postMessage({ ...data, id });
    });
  }
  sync(project, key) {
    if (this.project === project && this.key === key) return this.ready;
    const reset = this.project !== project;
    if (reset) {
      this.sentFeatures.clear();
      this.sentNodes = new WeakSet();
    }
    this.project = project;
    this.key = key;
    const atlas = project.extensions.planetAtlas,
      features = {},
      nodes = {},
      removed = [];
    const retained = new Set();
    for (const id in atlas.features) {
      const f = atlas.features[id];
      // The canonical SVG basemap already paints its source paths. Their editable
      // geometry stays in the atlas, but must not be projected and painted twice.
      if (
        f.extensions?.svgSource &&
        atlas.references[f.extensions.svgSource.refId]
      )
        continue;
      retained.add(id);
      if (this.sentFeatures.get(id) !== f) {
        features[id] = f;
        this.sentFeatures.set(id, f);
        for (const node of [...(f.nodes || []), ...(f.holes || []).flat()]) {
          const pair = atlas.nodes[node];
          if (pair && !this.sentNodes.has(pair)) {
            nodes[node] = pair;
            this.sentNodes.add(pair);
          }
        }
      }
    }
    for (const id of this.sentFeatures.keys())
      if (!retained.has(id)) {
        removed.push(id);
        this.sentFeatures.delete(id);
      }
    const indexChanged = reset || this.indexAtlas !== atlas ||
      this.indexRevision !== atlas.geometryRevision || Object.keys(features).length > 0 || removed.length > 0;
    this.indexAtlas = atlas;
    this.indexRevision = atlas.geometryRevision;
    const packet = {
      id: project.id,
      name: project.name,
      version: project.version,
      extent: project.extent,
      coordinateSystem: project.coordinateSystem,
      styles: project.styles,
      defaults: project.defaults,
      relations: project.relations,
      extensions: {
        planet: project.extensions.planet,
        display: project.extensions.display,
        styleTheme: project.extensions.styleTheme,
        stylePolicies: project.extensions.stylePolicies,
        customLayers: project.extensions.customLayers,
      },
    };
    this.ready = this.boot.then(() =>
      this.call({
        type: "data",
        reset,
        project: packet,
        styleContext: styleContext(project),
        features,
        nodes,
        removed,
        index: indexChanged ? {
          tiles: atlas.tiles,
          fineTiles: atlas.fineTiles,
          wide: atlas.wide,
          wideFine: atlas.wideFine,
          fineLevel: atlas.fineLevel,
          geometryRevision: atlas.geometryRevision,
        } : undefined,
      }),
    );
    return this.ready;
  }
  async request(channel, args) {
    await this.ready;
    return this.call({ type: "render", channel, args }, channel);
  }
  async requestWindow(channel, project, args, contextKey = project.id) {
    if (args.visible === false) return transparentTile;
    await this.boot;
    const started = performance.now();
    const window = planetVectorData(project, args.queryBox || args.box, {
      projection: args.projection,
      layoutScale: args.options.layoutScale ?? args.options.scale,
      labels: args.options.labels,
    });
    if (args.options.background === false && Object.keys(window.extensions.planetAtlas.features).length === 0)
      return transparentTile;
    if (this.renderContextKey !== contextKey) {
      this.renderContextKey = contextKey;
      const { display, styleTheme, stylePolicies, customLayers, layers } = window.extensions;
      this.worker.postMessage({ type: 'render-context', contextKey, styles: window.styles,
        extensions: { display, styleTheme, stylePolicies, customLayers, layers }, styleContext: styleContext(project) });
    }
    delete window.styles;
    const { planet, planetAtlas, planetPlacements } = window.extensions;
    window.extensions = { planet, planetAtlas, planetPlacements };
    const packet = this.windowPacket(window, contextKey);
    return this.call({ type: 'render', channel, args, ...packet, contextKey }, channel, performance.now() - started);
  }
  windowPacket(window, contextKey) {
    const atlas = window.extensions.planetAtlas;
    const candidateIds = Object.keys(atlas.features), nodeIds = Object.keys(atlas.nodes);
    if (candidateIds.length > windowFeatureLimit || nodeIds.length > windowNodeLimit) return { window };
    const pool = this.windowPool;
    let reuse = pool?.key === contextKey, features = [], nodes = [];
    if (reuse) {
      features = candidateIds.filter(id => pool.features.get(id) !== atlas.features[id]);
      nodes = nodeIds.filter(id => pool.nodes.get(id) !== atlas.nodes[id]);
      reuse = pool.features.size + features.length <= windowFeatureLimit &&
        pool.nodes.size + nodes.length <= windowNodeLimit;
    }
    if (!reuse) {
      this.windowPool = { key: contextKey, version: (pool?.version || 0) + 1, features: new Map(), nodes: new Map() };
      features = candidateIds;
      nodes = nodeIds;
    }
    const shared = this.windowPool, packet = { features: {}, nodes: {}, nodeUse: {}, nativeNodes: {} };
    for (const id of features) shared.features.set(id, packet.features[id] = atlas.features[id]);
    for (const id of nodes) {
      shared.nodes.set(id, packet.nodes[id] = atlas.nodes[id]);
      packet.nodeUse[id] = atlas.nodeUse[id];
      if (atlas.nativeNodes[id]) packet.nativeNodes[id] = atlas.nativeNodes[id];
    }
    window.extensions.planetAtlas = packet;
    return { window, candidateIds, poolVersion: shared.version };
  }
  dispose() {
    this.worker.terminate();
    this.windowPool = null;
    for (const p of this.pending.values()) p.resolve(null);
    this.pending.clear();
  }
}
