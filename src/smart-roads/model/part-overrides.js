const EPSILON = 1e-7;

const fraction = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
};

export function partRange(part = {}) {
  const from = fraction(part.sourceFrom, 0);
  const to = fraction(part.sourceTo, 1);
  return from <= to ? { from, to } : { from: to, to: from };
}

function samePart(record, part) {
  const range = partRange(part);
  return (
    record?.band === part?.band &&
    Math.abs(fraction(record.from, 0) - range.from) < EPSILON &&
    Math.abs(fraction(record.to, 1) - range.to) < EPSILON
  );
}

export function partOverride(feature, part) {
  return (feature?.extensions?.smartRoadPartOverrides || []).find((record) => samePart(record, part)) || null;
}

// A direct edit of a generated carriageway is stored on its parent source as
// a small, explicit range record.  No visible child path is copied into the
// project: the runtime remains the only place where that child is produced.
export function setPartOverride(feature, part, changes) {
  if (!feature?.extensions || !part?.band) return false;
  const range = partRange(part);
  if (range.to - range.from <= EPSILON) return false;
  const records = [...(feature.extensions.smartRoadPartOverrides || [])];
  const index = records.findIndex((record) => samePart(record, part));
  const next = {
    ...(index >= 0 ? records[index] : {}),
    band: part.band,
    from: range.from,
    to: range.to,
    ...changes,
  };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  if (index >= 0) records[index] = next;
  else records.push(next);
  feature.extensions.smartRoadPartOverrides = records;
  return true;
}

export function clearPartOverride(feature, part) {
  if (!feature?.extensions?.smartRoadPartOverrides) return false;
  const records = feature.extensions.smartRoadPartOverrides.filter((record) => !samePart(record, part));
  if (records.length === feature.extensions.smartRoadPartOverrides.length) return false;
  if (records.length) feature.extensions.smartRoadPartOverrides = records;
  else delete feature.extensions.smartRoadPartOverrides;
  return true;
}

function applicable(records, band, at) {
  return records.find(
    (record) =>
      record?.band === band && fraction(record.from, 0) <= at + EPSILON && fraction(record.to, 1) >= at - EPSILON,
  );
}

// Split a generated band only where an explicit user edit begins or ends.
// Each interval inherits the latest matching record, leaving untouched areas
// linked to the source road and inexpensive to derive.
export function partIntervals(feature, band, range) {
  const records = (feature?.extensions?.smartRoadPartOverrides || []).filter((record) => record?.band === band.id);
  if (!records.length) return [{ ...range, override: null }];
  const cuts = new Set([range.from, range.to]);
  for (const record of records) {
    const from = Math.max(range.from, fraction(record.from, 0));
    const to = Math.min(range.to, fraction(record.to, 1));
    if (to - from > EPSILON) {
      cuts.add(from);
      cuts.add(to);
    }
  }
  const values = [...cuts].sort((a, b) => a - b);
  const intervals = [];
  for (let index = 1; index < values.length; index++) {
    const from = values[index - 1];
    const to = values[index];
    if (to - from <= EPSILON) continue;
    intervals.push({ from, to, override: applicable(records, band.id, (from + to) / 2) || null });
  }
  return intervals;
}
