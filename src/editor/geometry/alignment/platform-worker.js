import '../../../webview-compat.js';
import { previewPlatformPlan } from '../../model/platforms.js';

let project, rails, byId;
self.onmessage = ({ data }) => {
  const { id, context, pick, options } = data;
  try {
    if (context) {
      ({ project, rails } = context);
      byId = new Map(rails.map(rail => [rail.id, rail]));
    }
    const plan = previewPlatformPlan(project, {
      ...pick, first: byId.get(pick.first), second: byId.get(pick.second),
    }, options, null, rails);
    if (!plan) return self.postMessage({ id, plan });
    const { first, second, ...placement } = plan.pick;
    self.postMessage({ id, plan: {
      ...plan,
      pick: { ...placement, first: first.id, second: second?.id },
      changes: plan.changes.map(({ id, local, points }) => ({ id, local: local || { points } })),
    } });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};

// The module worker can finish loading after the UI has created it.  Signal
// readiness only after the message handler is installed so the first preview
// request cannot be lost during that small startup window.
self.postMessage({ ready: true });
