import { simplifyPolylinePoints } from '../simplify-kernel.js';
import { advance, distance } from './alignment.js';
import { pathHit, pathPose, crossover, branchTurnout,measuredPath,pathBoxSegments } from './turnout.js';


export function railwayPlaneAt(f = {}, index = 0) {
  const nodes = f.nodes || [];
  const span = (f.spans || []).find((s) => {
    const a = nodes.indexOf(s.from),
      b = nodes.indexOf(s.to);
    return a >= 0 && b >= 0 && index >= Math.min(a, b) && index < Math.max(a, b);
  });
  return { level: span?.level ?? f.level ?? 0, structure: span?.kind ?? f.structure ?? 'ground' };
}
function plane(rail, index) {
  const p = railwayPlaneAt(rail?.feature, index);
  return `${p.level}:${p.structure}`;
}
function turnoutMetadata(rail) {
  const meta = rail.feature?.extensions?.railwayTurnout;
  if (!meta?.result || meta.result.length !== rail.feature.nodes?.length) return null;
  return rail.path.segments.every(
    (segment) => distance(segment.a, meta.result[segment.index]) < 1e-6 &&
      distance(segment.b, meta.result[segment.index + 1]) < 1e-6,
  ) ? meta : null;
}
function intersection(a, b, c, d) {
  const x = b.x - a.x,
    y = b.y - a.y,
    u = d.x - c.x,
    v = d.y - c.y,
    den = x * v - y * u;
  if (Math.abs(den) < 1e-10) return null;
  const t = ((c.x - a.x) * v - (c.y - a.y) * u) / den,
    s = ((c.x - a.x) * y - (c.y - a.y) * x) / den;
  return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? { x: a.x + t * x, y: a.y + t * y } : null;
}
function validConnection(value, rails, query, reach) {
  if (!value) return false;
  const a = value.contacts[0],
    b = value.contacts[1],
    second = b && rails.find((r) => r.id === b.id),
    gap = second ? pathHit(second.path, a).d : 0,
    nominal = b ? 2 * Math.sqrt(Math.max(1, value.radius * gap - (gap * gap) / 4)) : value.length;
  // A biarc is only used after the exact equal-radius construction failed.
  // Large-radius turnouts are especially sensitive to polyline tangent
  // quantisation, so allow a small amount of extra span/centre drift while
  // retaining the hard crossing and height checks below.
  const approximate = value.approximate === true;
  if (value.length > Math.max(25, nominal * (approximate ? 2.5 : 2.2)) ||
      distance(value.center, query) > Math.max(reach, nominal * (approximate ? 0.95 : 0.7)))
    return false;
  const source = rails.find((r) => r.id === a.id),
    level = plane(source, a.index ?? pathHit(source.path, a).index);
  if(second&&plane(second,b.index??pathHit(second.path,b).index)!==level)return false;
  // A shifted approximation must stay on the local bridge/tunnel level the
  // user pointed at, rather than escaping to matching ground sections beyond it.
  if (second && (plane(source, pathHit(source.path, query).index) !== level ||
      plane(second, pathHit(second.path, query).index) !== level)) return false;
  const candidate=measuredPath(value.points);
  for (const rail of rails) {
    const contact = value.contacts.find((c) => c.id === rail.id);
    if (turnoutMetadata(rail) && !contact) continue;
    for (const segment of pathBoxSegments(rail.path,candidate.bounds)) {
      const box={minX:Math.min(segment.a.x,segment.b.x),maxX:Math.max(segment.a.x,segment.b.x),minY:Math.min(segment.a.y,segment.b.y),maxY:Math.max(segment.a.y,segment.b.y)};
      for (const own of pathBoxSegments(candidate,box)) {
        const p = intersection(own.a,own.b, segment.a, segment.b);
        if (!p || plane(rail, segment.index) !== level || (contact && distance(contact, p) < 0.25)) continue;
        const sharedJoint = value.contacts.some((end) => distance(end, p) < 0.25 &&
          (distance(end, segment.a) < 1e-5 || distance(end, segment.b) < 1e-5));
        if (!sharedJoint) return false;
      }
    }
  }
  return true;
}

// Select local, adjacent hosts before solving geometry. An endpoint elsewhere
// on a large bounding box is never evidence that a remote track is a host.
export function turnoutPlan(
  rails,
  pointer,
  { radius = 350, direction = 1, reach = 30, snapReach = 10, snap = true, snapId = '', simplifyTolerance = 0,
    selected = [], manualDirection = false, allowReverse = true } = {},
) {
  // Keep the user's selection distinct from the eligible candidates. Removing
  // an ineligible member must not silently turn a pair into a single host.
  const active = new Set(selected);
  rails = rails.filter((rail) => 
    (active.size < 2 || active.has(rail.id)));
  const ordinary = rails.filter((r) => !turnoutMetadata(r) || active.has(r.id));
  const allowed = (a, b) => active.size < 1 ||
    (active.size === 1 ? active.has(a) || active.has(b) : !!b && active.has(a) && active.has(b));
  const near =
    ordinary
      .map((r) => ({ ...r, hit: pathHit(r.path, pointer) }))
      .filter((r) => r.hit && r.hit.d <= reach)
      .sort((a, b) => a.hit.d - b.hit.d)
      .slice(0, 10);
  const existing = snap
    ? rails
        .map((r) => ({ r, meta: turnoutMetadata(r) }))
        .filter(
          ({ r, meta }) =>
            meta?.center && distance(meta.center, pointer) <= snapReach,
        )
        .sort((a, b) => distance(a.meta.center, pointer) - distance(b.meta.center, pointer))[0]
    : null;
  let query = pointer,
    snapped = '';
  if (existing) {
    query = existing.meta.center;
    snapped = existing.r.id;
    if (snapId !== snapped && !manualDirection) direction = -existing.meta.direction;
  }
  let best = null,duplicateFound=false,hasPair=false;
  const duplicate=value=>value&&rails.some(r=>{
    if (!turnoutMetadata(r)) return false;
    const first=r.path.segments[0].a,last=r.path.segments.at(-1).b,a=value.points[0],b=value.points.at(-1);
    return distance(first,a)<.1&&distance(last,b)<.1||distance(first,b)<.1&&distance(last,a)<.1;
  });
  const solve = (a, b, at, dir, solveOptions = {}) => allowed(a.id, b.id) && crossover(a, b, at, radius, dir, {
    ...solveOptions, allowReverse: solveOptions.allowReverse ?? allowReverse,
    validate: value => validConnection(value, rails, pointer, reach),
  });
  const accept = (value, score, id = '') => {
    if(duplicate(value)){duplicateFound=true;return;}
    if ((!best || score < best.score)&&validConnection(value, rails, pointer, reach))
      best = { ...value, score, snapId: id, direction };
  };
  if (existing?.meta.sources?.length === 2) {
    const a = ordinary.find((r) => r.id === existing.meta.sources[0]),
      b = ordinary.find((r) => r.id === existing.meta.sources[1]);
    if (a && b) accept(solve(a, b, query, direction), -2, snapped);
  }
  for(let pass=0;pass<2;pass++){
  if(pass===1&&!duplicateFound)break;
  for (let i = 0; i < near.length; i++)
    for (let j = i + 1; j < near.length; j++) {
      let a = near[i],
        b = near[j];
      if (!allowed(a.id, b.id)) continue;
      if (a.order > b.order) [a, b] = [b, a];
      if (plane(a, a.hit.index) !== plane(b, b.hit.index) || Math.abs(Math.cos(a.hit.angle - b.hit.angle)) < 0.8)
        continue;
      const dx = b.hit.x - a.hit.x,
        dy = b.hit.y - a.hit.y,
        den = dx * dx + dy * dy,
        between = (pointer.x - a.hit.x) * dx + (pointer.y - a.hit.y) * dy;
      if (
        den < 0.04 ||
        Math.abs(-dx * Math.sin(a.hit.angle) + dy * Math.cos(a.hit.angle)) < 0.2 ||
          (pass===0 && active.size < 2 && (between < -0.05||between > den + 0.05))
      )
        continue;
      if (
        near.some(
          (c) =>
            c.id !== a.id &&
            c.id !== b.id &&
            plane(c, c.hit.index) === plane(a, a.hit.index) &&
            (() => {
              const t = ((c.hit.x - a.hit.x) * dx + (c.hit.y - a.hit.y) * dy) / den;
              return (
                t > 0.02 &&
                t < 0.98 &&
                Math.abs((c.hit.x - a.hit.x) * dy - (c.hit.y - a.hit.y) * dx) / Math.sqrt(den) < 0.5
              );
            })(),
        )
      )
        continue;
      hasPair=true;
      const score=a.hit.d+b.hit.d+(pass?reach:0);
      if(!best||score<best.score)accept(solve(a, b, query, direction), score, snapped);
    }
  }
  if (snap) {
    for (const anchor of ordinary)
      for (const [station, end, outward] of [
        [0, anchor.path.segments[0].a, anchor.path.segments[0].heading + Math.PI],
        [anchor.path.length, anchor.path.segments.at(-1).b, anchor.path.segments.at(-1).heading],
      ]) {
        const dx = pointer.x - end.x,
          dy = pointer.y - end.y,
          ahead = dx * Math.cos(outward) + dy * Math.sin(outward),
          lateral = Math.abs(-dx * Math.sin(outward) + dy * Math.cos(outward));
        if (ahead <= 0.05 || lateral > reach) continue;
        for (const b of near) {
          if (b.id === anchor.id) continue;
          const bh = pathHit(b.path, end),
            gap = bh.d,
            nominal = 2 * Math.sqrt(Math.max(1, radius * gap - (gap * gap) / 4));
          if (
            gap < 0.2 ||
            gap > reach * 2 ||
            ahead > nominal * 1.7 + snapReach ||
            Math.abs(Math.cos(outward - bh.angle)) < 0.8 ||
            plane(anchor, station === 0 ? 0 : anchor.path.segments.at(-1).index) !== plane(b, bh.index)
          )
            continue;
          const dir = station === 0 ? -1 : 1,
            value = solve(anchor, b, end, dir, { fixedStart: true });
          if (value && !duplicate(value)&&validConnection(value, rails, pointer, reach)) {
            const score = distance(value.center, pointer) - snapReach;
            if (!best || score < best.score)
              best = { ...value, direction: dir, score, snapId: `${anchor.id}:${station}`, snap: 'endpoint' };
          }
        }
      }
    for (const r of rails) {
      const meta = turnoutMetadata(r);
      if (meta?.sources?.length !== 2 || !meta.pieces?.length) continue;
      const tip = meta.result?.at(-1);
      if (!tip || distance(tip, pointer) > snapReach) continue;
      const a = ordinary.find((r) => r.id === meta.sources[1]);
      if (!a) continue;
      const third = near.find((r) => !meta.sources.includes(r.id) && allowed(a.id, r.id));
      if (!third) continue;
      const p = meta.pieces.at(-1),
        pose = advance({ x: p.x, y: p.y, angle: p.heading }, p.length, p.k0),
        dir = Math.cos(pose.angle - pathHit(a.path, tip).angle) >= 0 ? 1 : -1;
      const value = solve(a, third, tip, dir, { fixedStart: true });
      if (value && !duplicate(value)&&validConnection(value, rails, pointer, reach))
        best = { ...value, direction: dir, score: -3, snapId: r.id, snap: 'continuation' };
    }
  }
  const host = near.find((rail) => allowed(rail.id));
  if (!best && host && !hasPair) {
    const level = plane(host, host.hit.index);
    const nx = -Math.sin(host.hit.angle), ny = Math.cos(host.hit.angle);
    const offset = (q) => (q.x - host.hit.x) * nx + (q.y - host.hit.y) * ny;
    const cursor = offset(pointer);
    // The one-ended tool applies on the exterior of a track bank. An invalid
    // crossover inside the bank must not turn into an unattached spur.
    const insideBank = rails.some((other) => {
      if (other.id === host.id || turnoutMetadata(other)) return false;
      const hit = pathHit(other.path, pointer);
      if (!hit || hit.d > reach || plane(other, hit.index) !== level || Math.abs(Math.cos(hit.angle - host.hit.angle)) < 0.8) return false;
      const across = offset(hit);
      return cursor * across > 0 && Math.abs(across) > Math.abs(cursor) + 0.15;
    });
    if (!insideBank) accept(branchTurnout(host, pointer, radius, direction), host.hit.d);
  }
  if (!best || !(simplifyTolerance > 0) || best.points.length < 4) return best;
  // Keep both end tangents and verify the actual chords against nearby tracks.
  const points = [best.points[0], ...simplifyPolylinePoints(best.points.slice(1, -1), simplifyTolerance), best.points.at(-1)];
  if (points.length < best.points.length) {
    const simplified = { ...best, points };
    if (validConnection(simplified, rails, pointer, reach)) return simplified;
  }
  return best;
}

export function turnoutTrims(rails, plan, connect) {
  if (!plan) return [];
  let trims = plan.contacts.flatMap((contact, index) => {
    const rail = rails.find((candidate) => candidate.id === contact.id);
    const station = contact.station ?? pathHit(rail.path, contact).station;
    if (station <= 1e-5 || station >= rail.path.length - 1e-5)
      return [{ index, keepBefore: station > rail.path.length / 2, removed: 0, terminal: true }];
    if (!connect || plan.contacts.length < 2) return [];
    const forward = Math.cos(pathPose(rail.path, station).angle - contact.angle) >= 0;
    const keepBefore = index === 0 ? forward : !forward;
    return [{ index, keepBefore, removed: keepBefore ? rail.path.length - station : station, terminal: false }];
  });
  if (!connect) return trims;
  // A coincident terminal is only a splice candidate when the route continues
  // through the joint.  Otherwise preserve the generated turnout as its own
  // path; a visual coincidence is not sufficient reason to concatenate it.
  // If either end of a two-rail plan lands on a rail endpoint with a reversed
  // tangent, do not splice the *other* contact as a fallback. Doing so splits
  // one host at an interior point and leaves the turnout's reverse-facing end
  // visually hooked onto the first host, producing the short kink seen in the
  // reported screenshot. Keep this plan as an ordinary independent turnout;
  // both contacts must be directionally valid for a connected plan.
  if (trims.some((trim) => trim.terminal && !terminalJoinable(rails, plan, trim))) return [];
  trims = trims.filter((trim) => !trim.terminal || terminalJoinable(rails, plan, trim));
  return trims.length ? [trims.reduce((best, candidate) => candidate.removed < best.removed - 1e-6 ? candidate : best)] : [];
}

export function selectedTurnoutPlan(rails, pointer, options, connect) {
  // Keep the solver's reverse-node-order fallback available in connected
  // mode too.  Whether an endpoint can be spliced is decided from the actual
  // resulting tangents below; suppressing the alternate traversal here made
  // valid end snaps disappear whenever source node order was reversed.
  const solveOptions = options;
  const firstRaw = turnoutPlan(rails, pointer, solveOptions);
  const first = firstRaw;
  // A curved pair can be digitised with opposite node directions.  The
  // crossover solver keeps both physical turnout directions available; this
  // retry remains for legacy/invalid inputs and for a manually unlocked
  // preview that has not yet produced a result.
  if (!connect) {
    if (first || options.manualDirection) return first;
    const opposite = turnoutPlan(rails, pointer, { ...options, direction: -(options.direction ?? 1) });
    return opposite ? { ...opposite, direction: opposite.direction } : first;
  }
  const hasReversedTerminal = (plan) => !!plan && plan.contacts.some((contact, index) => {
    const rail = rails.find((candidate) => candidate.id === contact.id);
    if (!rail) return false;
    const station = contact.station ?? pathHit(rail.path, contact).station;
    if (station > 1e-5 && station < rail.path.length - 1e-5) return false;
    const trim = { index, keepBefore: station > rail.path.length / 2, removed: 0, terminal: true };
    return !terminalJoinable(rails, plan, trim);
  });
  const secondRaw = turnoutPlan(rails, pointer, { ...solveOptions, direction: -(options.direction ?? 1),
    snapId: first?.snapId || options.snapId });
  const second = secondRaw;
  const cost = (plan) => plan?.contacts.length === 2
    ? (hasReversedTerminal(plan) ? Infinity : turnoutTrims(rails, plan, true)[0]?.removed ?? Infinity) : Infinity;
  const a = cost(first), b = cost(second);
  if (options.manualDirection && first?.contacts.length === 2) return first;
  // If neither traversal can be safely spliced, keep the best ordinary turnout
  // geometry as an independent path instead of hiding the preview or forcing
  // a reverse-facing endpoint merge.
  if (a === Infinity && b === Infinity) {
    // Do not fall back to an independent-looking path whose endpoint still
    // visually doubles back onto a host rail. This was indistinguishable from
    // the erroneous splice in the canvas even though its node IDs differed.
    if (hasReversedTerminal(first) || hasReversedTerminal(second)) return null;
    if (!first) return second;
    if (!second) return first;
    return (second.score ?? Infinity) < (first.score ?? Infinity) ? second : first;
  }
  return b < a - 1e-6 ? second : first;
}

function terminalJoinable(rails, plan, trim) {
  const contact = plan.contacts[trim.index], rail = rails.find((candidate) => candidate.id === contact?.id);
  if (!rail || !contact) return false;
  const hostPoints = rail.path.segments.length
    ? [rail.path.segments[0].a, ...rail.path.segments.map((segment) => segment.b)]
    : [];
  let host = [...hostPoints];
  if (!trim.keepBefore) host.reverse();
  if (samePoint(host[0], contact)) host.reverse();
  if (host.length < 2 || !samePoint(host.at(-1), contact)) return false;

  let turnout = [...plan.points];
  if (trim.index === 1) turnout.reverse();
  if (turnout.length < 2 || !samePoint(turnout[0], contact)) return false;
  const a = host.at(-1), before = host.at(-2), after = turnout[1],
    ax = a.x - before.x, ay = a.y - before.y,
    bx = after.x - a.x, by = after.y - a.y,
    al = Math.hypot(ax, ay), bl = Math.hypot(bx, by);
  return al > 1e-8 && bl > 1e-8 && (ax * bx + ay * by) / (al * bl) > 0.8;
}

function samePoint(a, b) {
  return !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-5;
}
