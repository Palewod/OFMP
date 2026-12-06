import { MAX_SIMPLIFY_TOLERANCE, SIMPLIFY_TOLERANCE_LABEL, rememberSimplifyTolerance, simplifyTolerance } from '../state/settings.js';

export function autoSimplifyControls({ id, label, enabled, project, toggle, changed }) {
  const divider = document.createElement('hr');
  divider.className = 'auto-simplify-divider';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = id;
  checkbox.checked = enabled;
  const checkRow = document.createElement('label');
  checkRow.className = 'standard-checkbox-row';
  const caption = document.createElement('span');
  caption.textContent = label;
  checkRow.append(caption, checkbox);

  const input = document.createElement('input');
  input.type = 'number';
  input.id = `${id}Tolerance`;
  input.min = '0';
  input.max = String(MAX_SIMPLIFY_TOLERANCE);
  input.step = 'any';
  input.value = String(simplifyTolerance(project()));
  input.disabled = !enabled;
  const toleranceRow = document.createElement('label');
  const toleranceCaption = document.createElement('span');
  toleranceCaption.textContent = `${SIMPLIFY_TOLERANCE_LABEL} / m`;
  toleranceRow.append(toleranceCaption, input);
  checkbox.onchange = () => {
    input.disabled = !checkbox.checked;
    toggle(checkbox.checked);
  };
  input.onchange = () => {
    const updated = rememberSimplifyTolerance(project(), input.valueAsNumber);
    input.value = String(simplifyTolerance(project()));
    if (updated) changed();
  };
  return { rows: [divider, checkRow, toleranceRow], checkbox };
}
