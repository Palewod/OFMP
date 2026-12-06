import { connectPaths, reverseForJoin } from '../connect-paths.js';
import { splitLineAt } from '../geometry.js';
import { removeFeatures } from '../../model/model.js';
import { reversePlatformTrack } from '../../model/platforms.js';

export function joinTurnout(project, turnout, contacts, trims) {
  const removed = [];
  // A terminal contact with a reverse-facing tangent is not a continuous
  // splice. connectPaths deliberately keeps the coincident node identities
  // separate in that case, but it still concatenates the paths; doing that
  // here creates a zero-length segment and makes the turnout immediately
  // retrace the host. Leave that terminal in the ordinary independent-path
  // flow instead. Interior contacts continue through the normal split/join
  // logic below.
  const usableTrims = trims.filter(({ index, terminal, keepBefore }) => {
    if (!terminal) return true;
    const contact = contacts[index],
      rail = project.features.find((feature) => feature.id === contact?.rail);
    return rail && canSpliceTerminal(project, rail, turnout, contact.railNode, contact.node, keepBefore);
  });
  if (!usableTrims.length) return turnout;
  const ordered = [...usableTrims].sort((a, b) => Number(b.terminal) - Number(a.terminal));
  const joins = ordered.map(({ index, terminal, keepBefore }) => {
    const contact = contacts[index];
    const rail = project.features.find((feature) => feature.id === contact.rail);
    if (terminal) return { rail, contact };
    if (!keepBefore) {
      reverseForJoin(rail);
      reversePlatformTrack(project, rail);
    }
    removed.push(splitLineAt(project, rail, contact.railNode).id);
    return { rail, contact };
  });
  removeFeatures(project, removed);

  // Preserve an existing terminal track's identity where possible.
  delete turnout.extensions.railwayTurnout;
  let joined = turnout;
  for (const { rail, contact } of joins) {
    if (joined === turnout) {
      joined = connectPaths(project, rail, joined, contact.railNode, contact.node,
        { requireDirectionalCoincident: true });
    } else {
      joined = connectPaths(project, joined, rail, contact.node, contact.railNode,
        { requireDirectionalCoincident: true });
    }
  }
  delete joined.extensions?.railwayTurnout;
  return joined;
}

function canSpliceTerminal(project, rail, turnout, railNode, turnoutNode, keepBefore) {
  if (!samePosition(project, railNode, turnoutNode)) return false;
  let railNodes = [...rail.nodes];
  if (!keepBefore) railNodes.reverse();
  if (railNodes[0] === railNode) railNodes.reverse();
  let turnoutNodes = [...turnout.nodes];
  if (turnoutNodes.at(-1) === turnoutNode) turnoutNodes.reverse();
  const railIndex = railNodes.indexOf(railNode), turnoutIndex = turnoutNodes.indexOf(turnoutNode);
  if (railIndex !== railNodes.length - 1 || turnoutIndex !== 0) return false;
  const a = project.nodes[railNodes[railIndex - 1]], jointA = project.nodes[railNode],
    jointB = project.nodes[turnoutNode], b = project.nodes[turnoutNodes[1]];
  if (!a || !jointA || !jointB || !b) return false;
  const ax = jointA.x - a.x, ay = jointA.y - a.y,
    bx = b.x - jointB.x, by = b.y - jointB.y,
    al = Math.hypot(ax, ay), bl = Math.hypot(bx, by);
  return al > 1e-8 && bl > 1e-8 && (ax * bx + ay * by) / (al * bl) > 0.8;
}

function samePosition(project, a, b) {
  const first = project.nodes[a], second = project.nodes[b];
  return !!first && !!second && Math.hypot(first.x - second.x, first.y - second.y) < 1e-6;
}
