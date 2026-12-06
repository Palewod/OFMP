import { orthogonalFrame } from '../geometry/orthogonal-guide.js';
const punctuation = { '+': 'plus', '-': 'minus', '/': 'slash', '.': 'period', ',': 'comma', ';': 'semicolon', '=': 'equal',
  '\\': 'backslash', '[': 'bracketleft', ']': 'bracketright', "'": 'quote', '`': 'backquote',
  '!': 'exclamation', '"': 'doublequote', '#': 'hash', '$': 'dollar', '%': 'percent', '&': 'ampersand',
  '(': 'parenleft', ')': 'parenright', '*': 'asterisk', ':': 'colon', '<': 'lessthan', '>': 'greaterthan',
  '?': 'question', '@': 'at', '^': 'caret', '_': 'underscore', '|': 'pipe', '~': 'tilde', '{': 'braceleft', '}': 'braceright' };
export const punctuationLabels = Object.fromEntries(Object.entries(punctuation).map(([symbol, name]) => [name, symbol]));
// Shortcut chords are stored as normalized KeyboardEvent.key tokens.  Allow
// any named key exposed by the browser (including international/numpad keys),
// while reserving '+' as the chord delimiter and encoding punctuation above.
export const shortcutKeyPattern = /^(?:[\p{L}\p{N}_-]+)$/u;
const modifierOrder = Object.freeze(['ctrl', 'shift', 'alt']);
export function keyName(key = '', code = '') {
  if (code === 'Space' || String(key).toLowerCase() === 'spacebar') return 'space';
  return (
    {
      Control: 'ctrl',
      Meta: 'ctrl',
      ' ': 'space',
      Spacebar: 'space',
    }[key] || punctuation[key] || key.toLowerCase()
  );
}

export function normalizeSavedBinding(value) {
  if (typeof value !== 'string') return value;
  if (value === ' ') return 'space';
  let binding = value.trim().toLowerCase();
  if (value && !binding) return value;
  if (binding === '+' || binding.endsWith('++')) binding = binding.slice(0, -1) + 'plus';
  const aliases = { control: 'ctrl', meta: 'ctrl', esc: 'escape', del: 'delete', spacebar: 'space',
    up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright' };
  const parts = binding.split('+').map((part) => {
    const key = part.trim();
    return Object.hasOwn(aliases, key) ? aliases[key] : keyName(key);
  });
  const modifiers = modifierOrder.filter((modifier) => parts.includes(modifier));
  const keys = parts.filter((part) => !modifierOrder.includes(part));
  return [...modifiers, ...keys].join('+');
}

export function matchesKey(event, binding) {
  const parts = String(binding || '')
    .toLowerCase()
    .split('+');
  const key = parts.at(-1);
  if (!key || keyName(event.key, event.code) !== key) return false;
  return ['ctrl', 'shift', 'alt'].every(
    (modifier) =>
      modifier === key ||
      Boolean(modifier === 'ctrl' ? event.ctrlKey || event.metaKey : event[modifier + 'Key']) ===
        parts.includes(modifier),
  );
}

// The additive-selection setting is a choice between Ctrl, Shift, or the
// legacy "Ctrl / Shift" option.  Its stored value uses the normal chord
// spelling (ctrl+shift), but that option means either modifier, rather than
// requiring both at once.  Keep this interpretation in one place so pointer
// selection and the railway tools cannot drift apart.
export function additiveModifierActive(event, binding) {
  const value = String(binding || '').toLowerCase();
  const ctrl = Boolean(event?.ctrlKey || event?.metaKey);
  const shift = Boolean(event?.shiftKey);
  if (value === 'ctrl') return ctrl;
  if (value === 'shift') return shift;
  if (value === 'ctrl+shift') return ctrl || shift;
  return false;
}

// Use key release when a binding could otherwise fire before the user
// completes a modifier chord (for example, Alt+Space while Alt is also a
// standalone command).
export function matchesKeyRelease(event, binding) {
  if (event?.type !== 'keyup') return false;
  const parts = String(binding || '').toLowerCase().split('+'),
    key = keyName(event.key, event.code),
    modifiers = ['ctrl', 'shift', 'alt'];
  if (!parts[0]) return false;
  if (!modifiers.includes(parts.at(-1))) return matchesKey(event, binding);
  if (!modifiers.includes(key) || !parts.includes(key)) return false;
  return ['ctrl', 'shift', 'alt'].every((modifier) => {
    const down = modifier === key || Boolean(
      modifier === 'ctrl' ? event.ctrlKey || event.metaKey : event[modifier + 'Key'],
    );
    return down === parts.includes(modifier);
  });
}

// A non-modifier chord was matched exactly on keydown. Only its trigger
// key needs to match on release, because users can lift modifiers first.
export function isShortcutTrigger(event, binding) {
  const trigger = String(binding || '').toLowerCase().split('+').at(-1);
  return !!trigger && keyName(event.key, event.code) === trigger;
}

export function releasesShortcutTrigger(event, binding) {
  return event.type === 'keyup' && (/(?:^|\+)(?:ctrl|shift|alt)$/.test(binding)
    ? matchesKeyRelease(event, binding) : isShortcutTrigger(event, binding));
}

export class HeldKeys {
  constructor(target = window) {
    this.keys = new Set();
    target.addEventListener('keydown', (event) => this.keys.add(keyName(event.key, event.code)), true);
    target.addEventListener('keyup', (event) => this.keys.delete(keyName(event.key, event.code)), true);
    target.addEventListener('blur', () => this.keys.clear());
    target.addEventListener('pointermove', (event) => this.sync(event), true);
    target.addEventListener('pointerdown', (event) => this.sync(event), true);
  }

  sync(event) {
    for (const [key, down] of [
      ['ctrl', event.ctrlKey || event.metaKey],
      ['shift', event.shiftKey],
      ['alt', event.altKey],
    ]) {
      if (down) this.keys.add(key);
      else this.keys.delete(key);
    }
  }

  has(binding) {
    return (
      Boolean(binding && binding !== 'none') && binding.split('+').every((key) => this.keys.has(key.toLowerCase()))
    );
  }
}

export function constrainDirection(origin, point, degrees = 15) {
  if (!origin) return point;
  const radius = Math.hypot(point.x - origin.x, point.y - origin.y);
  const step = (degrees * Math.PI) / 180;
  const angle = Math.round(Math.atan2(point.y - origin.y, point.x - origin.x) / step) * step;
  return { x: origin.x + Math.cos(angle) * radius, y: origin.y + Math.sin(angle) * radius };
}

// Work in the first edge's local frame. Every previous ordinate defines an
// infinite construction line; its crossing with the current axis is a snap.
export function orthogonalSnap(points, point, tolerance = 0, reference = null, equalDistance = null) {
  const frame=orthogonalFrame(points,reference);
  if (!frame) return point;
  const {origin,ux,uy}=frame;
  const local = p => ({u:(p.x-origin.x)*ux+(p.y-origin.y)*uy,
    v:-(p.x-origin.x)*uy+(p.y-origin.y)*ux});
  const q = local(point), last = local(points.at(-1) || origin);
  const horizontal = Math.abs(q.u-last.u) >= Math.abs(q.v-last.v);
  const free = horizontal ? 'u' : 'v';
  const cursorOrdinate = q[free];
  q[horizontal ? 'v' : 'u'] = last[horizontal ? 'v' : 'u'];
  if (equalDistance>0 && points.length) {
    const target=last[free]+(cursorOrdinate>=last[free]?1:-1)*equalDistance;
    if (Math.abs(target-cursorOrdinate)<=tolerance) {
      q[free]=target;
      return {x:origin.x+q.u*ux-q.v*uy,y:origin.y+q.u*uy+q.v*ux};
    }
  }
  let nearest = tolerance;
  for (const node of points) {
    const value = local(node)[free], delta = Math.abs(value-cursorOrdinate);
    if (delta <= nearest) { nearest=delta; q[free]=value; }
  }
  return {x:origin.x+q.u*ux-q.v*uy, y:origin.y+q.u*uy+q.v*ux};
}

export function lineDragAction(config, held) {
  const modified = held.has(config.objectDragModifier);
  return config.lineDragAction === 'insert'
    ? modified ? 'move' : 'insert'
    : modified ? 'insert' : 'move';
}
