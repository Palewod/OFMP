(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.PlaceNameScorer = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Candidates have already been drawn from position-specific weighted
  // character tables. Short n-grams are a weak signal for tiny place names,
  // so choose randomly from the valid weighted-draw pool instead of ranking
  // candidates by accidental character adjacency.
  function chooseFromPool(candidates, random) {
    if (!candidates.length) return null;
    return candidates[Math.floor(random() * candidates.length)];
  }

  return { chooseFromPool };
});
