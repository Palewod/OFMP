// Older Chromium WebViews can run the editor modules but predate these APIs.
// Install the fallbacks in each realm that runs editor code.
if (typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true, writable: true,
    value(object, key) { return Object.prototype.hasOwnProperty.call(object, key); },
  });
}

if (typeof Array.prototype.at !== 'function') {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true, writable: true,
    value(index) {
      if (this == null) throw new TypeError('Invalid array');
      const array = Object(this);
      const length = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(+array.length) || 0));
      const offset = Math.trunc(+index) || 0;
      const position = offset < 0 ? length + offset : offset;
      return position >= 0 && position < length ? array[position] : undefined;
    },
  });
}

if (globalThis.isSecureContext && globalThis.crypto && typeof crypto.randomUUID !== 'function') {
  Object.defineProperty(crypto, 'randomUUID', {
    configurable: true, writable: true,
    value() {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },
  });
}

if (typeof globalThis.structuredClone !== 'function') {
  Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true, writable: true,
    value(value, options) {
      if (options?.transfer?.length) throw new DOMException('Transfer is unavailable', 'DataCloneError');
      const seen = new Map();
      function clone(input) {
        if (typeof input === 'function' || typeof input === 'symbol')
          throw new DOMException('Value cannot be cloned', 'DataCloneError');
        if (input === null || typeof input !== 'object') return input;
        if (seen.has(input)) return seen.get(input);
        let output;
        if (input instanceof Date) output = new Date(input.getTime());
        else if (input instanceof RegExp) output = new RegExp(input.source, input.flags);
        else if (input instanceof ArrayBuffer) output = input.slice(0);
        else if (input instanceof DataView)
          output = new DataView(clone(input.buffer), input.byteOffset, input.byteLength);
        else if (ArrayBuffer.isView(input))
          output = new input.constructor(clone(input.buffer), input.byteOffset, input.length);
        else if (typeof File === 'function' && input instanceof File)
          output = new File([input], input.name, {type: input.type, lastModified: input.lastModified});
        else if (typeof Blob === 'function' && input instanceof Blob) output = input.slice(0, input.size, input.type);
        else if (input instanceof Map) output = new Map();
        else if (input instanceof Set) output = new Set();
        else if (Array.isArray(input)) output = new Array(input.length);
        else if (Object.prototype.toString.call(input) === '[object Object]') output = {};
        else throw new DOMException('Value cannot be cloned', 'DataCloneError');
        seen.set(input, output);
        if (input instanceof Map) for (const [key, item] of input) output.set(clone(key), clone(item));
        else if (input instanceof Set) for (const item of input) output.add(clone(item));
        else if (Array.isArray(input) || Object.getPrototypeOf(output) === Object.prototype) {
          for (const key of Object.keys(input)) Object.defineProperty(output, key, {
            value: clone(input[key]), enumerable: true, configurable: true, writable: true,
          });
        }
        return output;
      }
      return clone(value);
    },
  });
}

function findLastIndex(predicate, thisArg) {
  if (this == null || typeof predicate !== 'function') throw new TypeError('Invalid search');
  const array = Object(this);
  const length = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(Number(array.length)) || 0));
  for (let index = length - 1; index >= 0; index--)
    if (predicate.call(thisArg, array[index], index, array)) return index;
  return -1;
}

if (!Array.prototype.findLastIndex)
  Object.defineProperty(Array.prototype, 'findLastIndex', { configurable: true, writable: true, value: findLastIndex });
if (!Array.prototype.findLast)
  Object.defineProperty(Array.prototype, 'findLast', {
    configurable: true, writable: true,
    value(predicate, thisArg) {
      const index = findLastIndex.call(this, predicate, thisArg);
      return index < 0 ? undefined : this[index];
    },
  });
