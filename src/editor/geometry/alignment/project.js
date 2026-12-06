import { reflowSmartRoadMembers, syncSmartRoadTopology } from '../../../smart-roads/model/member-reflow.js';
import { uid } from '../../model/model.js';
import { allNodes, clearUnusedNodes } from '../rings.js';
import { nearestOnPoints } from '../line-math.js';
import { sampleAlignment, alignmentPoint,closestAlignmentPoint, distance, validateAlignment } from './alignment.js';
import { isRail } from '../../model/catalog.js';
import { measuredPath, pathHit } from './turnout.js';
import { insertAt } from '../geometry.js';
import {storeAlignmentGuides} from './references.js';

export function railwayEndpointConstraints(project, feature, points) {
  const constraints = {};
  for (const [name, index, neighbor] of [
    ['start', 0, 1],
    ['end', points.length - 1, points.length - 2],
  ]) {
    const q = points[index],
      next = points[neighbor];
    if (!q || !next) continue;
    const intended = Math.atan2(
      name === 'start' ? next.y - q.y : q.y - next.y,
      name === 'start' ? next.x - q.x : q.x - next.x,
    );
    let best = null;
    for (const other of project.features) {
      if (other.id === feature.id || other.geometry !== 'line' || !isRail(other.category)) continue;
      const ps = other.nodes.map((id) => project.nodes[id]),
        path = measuredPath(ps);
      if (!path.segments.length) continue;
      const hit = pathHit(path, q);
      if (hit.d > 0.01) continue;
      let heading = hit.angle;
      if (Math.cos(heading - intended) < 0) heading += Math.PI;
      const alignment = other.extensions?.railwayAlignment;
      const turnout = other.extensions?.railwayTurnout;
      const validTurnout =
        turnout?.result?.length === other.nodes.length &&
        turnout.result.every((p, i) => distance(p, project.nodes[other.nodes[i]]) < 1e-7) &&
        turnout.pieces?.length &&
        distance(turnout.pieces[0], ps[0]) < 0.01 &&
        distance(alignmentPoint(turnout.pieces.at(-1), turnout.pieces.at(-1).length), ps.at(-1)) < 0.01;
      const stored =
        alignment && sameRailwayGeometry(project, other, alignment) ? alignment : validTurnout ? turnout : null;
      if (stored?.pieces?.length) {
        const total = stored.pieces.reduce((s, p) => s + p.length, 0),
          station = (hit.station / path.length) * total;
        const piece = stored.pieces.find((p) => p.station + p.length >= station) || stored.pieces.at(-1);
        heading = alignmentPoint(piece, station - piece.station).angle;
        if (Math.cos(heading - intended) < 0) heading += Math.PI;
      }
      const score = Math.abs(Math.sin(heading - intended));
      if (!best || score < best.score)
        best = {
          heading,
          score,
          host: {
            id: other.id,
            points: ps.map(({ x, y }) => ({ x, y })),
            station: hit.station,
            length: path.length,
            isEndpoint: hit.station < 0.01 || hit.station > path.length - 0.01,
            direction: Math.cos(heading - hit.angle) < 0 ? -1 : 1,
            pieces: stored?.pieces,
          },
          ...(validTurnout && (hit.station < 0.01 || hit.station > path.length - 0.01)
            ? (() => {
                const piece = hit.station < 0.01 ? turnout.pieces[0] : turnout.pieces.at(-1);
                const curvature =
                  (hit.station < 0.01 ? piece.k0 : piece.k1) * (Math.cos(heading - hit.angle) < 0 ? -1 : 1);
                return { radius: 1 / Math.abs(curvature), curvature, inherited: true };
              })()
            : {}),
        };
    }
    if (best) constraints[name] = best;
    // Continuing a turnout keeps its analytic endpoint even when its sampled
    // node list has grown, reversed, or acquired structure-boundary nodes.
    const turnout = feature.extensions?.railwayTurnout;
    if (turnout?.pieces?.length) {
      for (const piece of turnout.pieces) {
        const atEnd = alignmentPoint(piece, piece.length),
          atStart = { x: piece.x, y: piece.y, angle: piece.heading };
        for (const [pose, k] of [
          [atStart, piece.k0],
          [atEnd, piece.k1],
        ]) {
          if (distance(q, pose) > 0.01 || Math.abs(k) < 1e-12) continue;
          let heading = pose.angle,
            curvature = k;
          if (Math.cos(heading - intended) < 0) {
            heading += Math.PI;
            curvature = -curvature;
          }
          const samples = sampleAlignment({ pieces: [piece] }, 0.005);
          if (nearestOnPoints(samples, next)?.d > 1) continue;
          constraints[name] = { ...constraints[name], heading, radius: 1 / Math.abs(k), curvature, inherited: true };
        }
      }
    }
  }
  return constraints;
}

export function sameRailwayGeometry(project, feature, stored) {
  return (
    stored?.result?.length === feature.nodes.length &&
    stored.result.every((p, i) => {
      const q = project.nodes[feature.nodes[i]];
      return q && Math.abs(q.x - p.x) < 1e-7 && Math.abs(q.y - p.y) < 1e-7;
    })
  );
}
export function railwaySource(project, feature) {
  const stored = feature.extensions?.railwayAlignment;
  return sameRailwayGeometry(project, feature, stored)
    ? stored.sketch.map((p) => ({ ...p }))
    : [...feature.nodes, ...(feature.geometry === 'polygon' ? [feature.nodes[0]] : [])].map((id) => ({
        ...project.nodes[id],
        id,
      }));
}
export function railwaySelection(project, ids) {
  const selected = new Set(ids),
    features = project.features.filter((f) => selected.has(f.id));
  if (!features.length) throw Error('选择铁路或草图线以开始');
  if (features.some((f) => !['line', 'polygon'].includes(f.geometry) || f.extensions?.svgSource))
    throw Error('请选择路径或面；导入的 SVG 请先转换为可编辑对象');
  return features.map((f) => {
    const points = railwaySource(project, f);
    const stored=f.extensions?.railwayAlignment;
    return { id: f.id, points, constraints: railwayEndpointConstraints(project, f, points),...(sameRailwayGeometry(project,f,stored)?{existingAlignment:stored}:{}) };
  });
}

function stationPoint(alignment, fraction) {
  const s = fraction * alignment.length;
  const piece = alignment.pieces.find((p) => p.station + p.length >= s - 1e-8) || alignment.pieces.at(-1);
  return alignmentPoint(piece, s - piece.station);
}

export function prepareRailwayApplication(project, results) {
  const resultIds = new Set(results.map((r) => r.id)),
    shared = new Set();
  const relevant = new Set(
    project.features
      .filter((f) => resultIds.has(f.id))
      .flatMap((f) => (f.geometry === 'polygon' || f.nodes[0] === f.nodes.at(-1) ? f.nodes : f.nodes.slice(1, -1))),
  );
  if (relevant.size)
    for (const f of project.features)
      if (!resultIds.has(f.id)) for (const id of allNodes(f)) if (relevant.has(id)) shared.add(id);
  const selectedUsage = new Map();
  for (const f of project.features)
    if (resultIds.has(f.id)) for (const id of new Set(f.nodes)) selectedUsage.set(id, (selectedUsage.get(id) || 0) + 1);
  for (const [id, n] of selectedUsage) if (n > 1) shared.add(id);
  return results.map((result) => {
    const feature = project.features.find((f) => f.id === result.id);
    if (!feature || !['line', 'polygon'].includes(feature.geometry)) throw Error('所选草图已改变，请重新预览');
    validateAlignment(result, result.options);
    const original = feature.nodes.map((id) => ({ ...project.nodes[id], id }));
    if(result.reused){if(!sameRailwayGeometry(project,feature,feature.extensions?.railwayAlignment))throw Error('草图已改变，请重新预览');return{id:result.id,points:original,sketch:railwaySource(project,feature),result};}
    const points = (result.points || sampleAlignment(result)).map((p) => ({ ...p }));
    const contacts = result.contactChanges || [],
      freeContacts = result.freeEndpointChanges || [];
    for (const [name, index] of [
      ['start', 0],
      ['end', points.length - 1],
    ]) {
      if (result.closed) continue;
      const source = name === 'start' ? original[0] : original.at(-1),
        contact = contacts.find((c) => c.name === name);
      if (contact) {
        const host = project.features.find((f) => f.id === contact.id);
        const hit =
          host &&
          nearestOnPoints(
            host.nodes.map((id) => project.nodes[id]),
            contact,
          );
        if (!hit || hit.d > 1e-4 || distance(points[index], contact) > 1e-3) throw Error('接入线路已改变，请重新预览');
      } else if (freeContacts.some((c) => c.name === name)) {
        if (!result.options.pinnedStartCurvature && !result.options.pinnedEndCurvature)
          throw Error('草图端点已改变，请重新预览');
        const free = freeContacts.find((c) => c.name === name),
          radius = 1 / Math.abs(result.options.pinnedStartCurvature || result.options.pinnedEndCurvature);
        if (distance(points[index], free) > 1e-4 || distance(source, free) > Math.max(1, radius * 0.015) + 1e-4)
          throw Error('草图端点已改变，请重新预览');
      } else if (distance(points[index], source) > 1e-3) throw Error('草图端点已改变，请重新预览');
    }
    if (!result.closed) {
      if (![...contacts, ...freeContacts].some((c) => c.name === 'start')) points[0] = { ...original[0] };
      if (![...contacts, ...freeContacts].some((c) => c.name === 'end'))
        points[points.length - 1] = { ...original.at(-1) };
    } else if (feature.geometry === 'polygon') points.pop();
    const insert = (p, id) => {
      const hit = nearestOnPoints(points, p);
      if (hit.d < 1e-7 && distance(points[hit.index], p) < 1e-7) points[hit.index].id = id;
      else if (hit.d < 1e-7 && distance(points[hit.index + 1], p) < 1e-7) points[hit.index + 1].id = id;
      else points.splice(hit.index + 1, 0, { x: p.x, y: p.y, id });
    };
    for (let i = result.closed ? 0 : 1; i < original.length - (result.closed ? 0 : 1); i++)
      if (shared.has(original[i].id)) {
        const hit = nearestOnPoints(points, original[i]);
        const point=hit&&hit.d<=1e-5?original[i]:closestAlignmentPoint(result,original[i]);
        if(point)insert(point, original[i].id);
      }
    const stations = [0];
    for (let i = 1; i < original.length; i++) stations.push(stations.at(-1) + distance(original[i], original[i - 1]));
    for (const id of new Set((feature.spans || []).flatMap((s) => [s.from, s.to]))) {
      if (freeContacts.some((c) => id === (c.name === 'start' ? original[0].id : original.at(-1).id))) continue;
      if (points.some((p) => p.id === id)) continue;
      const index = original.findIndex((p) => p.id === id);
      if (index < 0) throw Error('线路区段端点无效');
      const p = stationPoint(result, stations[index] / stations.at(-1));
      insert(p, id);
    }
    const sketch = railwaySource(project, feature);
    for (const c of [...contacts, ...freeContacts]) {
      const index = c.name === 'start' ? 0 : sketch.length - 1;
      sketch[index] = { x: c.x, y: c.y };
    }
    return { id: result.id, points, sketch, result };
  });
}

export function applyRailwayApplication(project, prepared) {
  for (const item of prepared) {
    const feature = project.features.find((f) => f.id === item.id);
    if(item.result.reused){storeAlignmentGuides(project,feature,item.result);continue;}
    const oldEnds = [feature.nodes[0], feature.nodes.at(-1)];
    for (const contact of item.result.contactChanges || []) {
      const host = project.features.find((f) => f.id === contact.id),
        index = contact.name === 'start' ? 0 : item.points.length - 1;
      const oldId = contact.name === 'start' ? feature.nodes[0] : feature.nodes.at(-1);
      const node = insertAt(project, host, contact),
        id = typeof node === 'string' ? node : node.id;
      item.points[index].id = id;
      for (const span of feature.spans || []) {
        if (span.from === oldId) span.from = id;
        if (span.to === oldId) span.to = id;
      }
    }
    feature.nodes = item.points.map((p) => {
      const id = p.id || uid();
      project.nodes[id] = { x: p.x, y: p.y };
      return id;
    });
    for (const span of feature.spans || [])
      for (const key of ['from', 'to']) {
        if (span[key] === oldEnds[0]) span[key] = feature.nodes[0];
        else if (span[key] === oldEnds[1]) span[key] = feature.nodes.at(-1);
      }
    if (item.result.closed && feature.geometry === 'line') feature.nodes[feature.nodes.length - 1] = feature.nodes[0];
    feature.extensions ??= {};
    const { pieces, length, options } = item.result;
    if (feature.extensions?.smartRoad?.enabled) reflowSmartRoadMembers(project, feature);
    else if (feature.extensions?.smartPart?.materialized) syncSmartRoadTopology(project, feature);
    feature.extensions.railwayAlignment = {
      version: 1,
      pieces,
      length,
      options,
      sketch: item.sketch,
      result: item.points.map(({ x, y }) => ({ x, y })),
    };
    storeAlignmentGuides(project,feature,item.result);
  }
  clearUnusedNodes(project);
}
