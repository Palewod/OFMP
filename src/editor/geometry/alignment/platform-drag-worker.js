import '../../../webview-compat.js';
import { platformEdit } from '../../model/platforms.js';

let context;
self.onmessage = ({ data }) => {
  try {
    if (data.context) context = data.context;
    const feature = context.project.features.find(feature => feature.id === data.featureId);
    const { location, ...drag } = data.edit;
    const edit = platformEdit(context.project, feature, { ...drag, guide: () => location }, context.rails);
    // Internal solver backlinks contain the entire source railway. The UI
    // and commit use the returned geometry plus prepared source signature.
    if (edit) edit.changes = edit.changes.map(({ rail, ...change }) => change);
    self.postMessage({ id: data.id, edit });
  } catch (error) { self.postMessage({ id: data.id, error: error.message }); }
};
self.postMessage({ ready: true });
