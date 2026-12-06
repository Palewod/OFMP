(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.PlaceNameRandom = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function hashSeed(seed) {
    if (typeof seed === "number" && Number.isFinite(seed)) return seed >>> 0;
    const text = String(seed == null ? "" : seed);
    let hash = 2166136261;
    for (const char of text) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function createRandom(seed) {
    let state = hashSeed(seed);
    return function random() {
      state = (state + 0x6D2B79F5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function weightedChoice(items, random) {
    let total = 0;
    for (const item of items) total += item.weight;
    if (!items.length || total <= 0) return null;
    let target = random() * total;
    for (const item of items) {
      target -= item.weight;
      if (target < 0) return item.value;
    }
    return items[items.length - 1].value;
  }

  return { hashSeed, createRandom, weightedChoice };
});
