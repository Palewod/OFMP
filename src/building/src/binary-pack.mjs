import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

const MAGIC = Buffer.from("OBLD", "ascii");
// Version 2 adds a compact, optional cul-de-sac signature to each source
// block. Version 1 packs remain readable while newly built packs use v2.
const VERSION = 2;
const UNITS_PER_METER = 10;
const STYLE_CODES = new Map([
  ["japan", 1], ["europe", 2], ["north-america", 3], ["china", 4],
  ["global-office", 5], ["global-industrial", 6], ["global-mixed-residential", 7], ["global-commercial", 8],
]);
const VISUAL_TAG_KEYS = [
  "building", "building:levels", "building:min_level", "building:use", "height", "min_height",
  "roof:shape", "roof:levels", "roof:height", "roof:material", "roof:colour", "roof:color",
  "building:material", "building:colour", "building:color",
];

class Writer {
  constructor() {
    this.buffer = Buffer.allocUnsafe(1024 * 1024);
    this.offset = 0;
  }

  ensure(length) {
    if (this.offset + length <= this.buffer.length) return;
    let size = this.buffer.length;
    while (size < this.offset + length) size *= 2;
    const next = Buffer.allocUnsafe(size);
    this.buffer.copy(next, 0, 0, this.offset);
    this.buffer = next;
  }

  byte(value) {
    this.ensure(1);
    this.buffer[this.offset++] = value & 0xff;
  }

  bytes(value) {
    this.ensure(value.length);
    value.copy(this.buffer, this.offset);
    this.offset += value.length;
  }

  varuint(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid unsigned integer: ${value}`);
    let remaining = value;
    while (remaining > 0x7f) {
      this.byte((remaining & 0x7f) | 0x80);
      remaining = Math.floor(remaining / 128);
    }
    this.byte(remaining);
  }

  signed(value) {
    if (!Number.isSafeInteger(value)) throw new Error(`Invalid signed integer: ${value}`);
    this.varuint(value >= 0 ? value * 2 : -value * 2 - 1);
  }

  string(value) {
    const encoded = Buffer.from(value, "utf8");
    this.varuint(encoded.length);
    this.bytes(encoded);
  }

  finish() {
    return this.buffer.subarray(0, this.offset);
  }
}

class Reader {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }

  byte() {
    if (this.offset >= this.buffer.length) throw new Error("Unexpected end of binary pack");
    return this.buffer[this.offset++];
  }

  bytes(length) {
    if (this.offset + length > this.buffer.length) throw new Error("Unexpected end of binary pack");
    const value = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  varuint() {
    let value = 0;
    let multiplier = 1;
    for (let index = 0; index < 8; index += 1) {
      const byte = this.byte();
      value += (byte & 0x7f) * multiplier;
      if (!(byte & 0x80)) return value;
      multiplier *= 128;
    }
    throw new Error("Invalid variable-length integer");
  }

  signed() {
    const value = this.varuint();
    return value & 1 ? -(value + 1) / 2 : value / 2;
  }

  string() {
    return this.bytes(this.varuint()).toString("utf8");
  }
}

function cleanedTags(tags = {}) {
  const result = {};
  for (const key of VISUAL_TAG_KEYS) {
    const value = tags[key];
    if (typeof value === "string" && value.length) result[key] = value;
  }
  if (!result.building) result.building = "yes";
  return result;
}

function tagTableFor(pack) {
  const tagSets = new Map();
  const add = (tags) => {
    const cleaned = cleanedTags(tags);
    const key = JSON.stringify(Object.entries(cleaned).sort(([a], [b]) => a.localeCompare(b)));
    if (!tagSets.has(key)) tagSets.set(key, cleaned);
    return key;
  };
  for (const block of pack.templates) for (const building of block.buildings) add(building.tags);
  for (const frontage of pack.frontageSegments ?? []) for (const building of frontage.buildings) add(building.tags);
  const keys = [...new Set([...tagSets.values()].flatMap((tags) => Object.keys(tags)))].sort();
  const keyIndices = new Map(keys.map((key, index) => [key, index]));
  const entries = [...tagSets.entries()].sort(([a], [b]) => a.localeCompare(b));
  const tagSetIndices = new Map(entries.map(([key], index) => [key, index]));
  return {
    keys,
    keyIndices,
    tagSetIndices,
    tagSets: entries.map(([, tags]) => tags),
    idFor: (tags) => tagSetIndices.get(JSON.stringify(Object.entries(cleanedTags(tags)).sort(([a], [b]) => a.localeCompare(b)))),
  };
}

function writeRing(writer, ring, anchorX, anchorY) {
  const points = ring.slice(0, -1);
  writer.varuint(points.length);
  let previousX = 0;
  let previousY = 0;
  for (const [x, y] of points) {
    const relativeX = x - anchorX;
    const relativeY = y - anchorY;
    writer.signed(relativeX - previousX);
    writer.signed(relativeY - previousY);
    previousX = relativeX;
    previousY = relativeY;
  }
}

function readRing(reader) {
  const count = reader.varuint();
  if (count < 3 || count > 100_000) throw new Error(`Invalid ring point count: ${count}`);
  const points = [];
  let x = 0;
  let y = 0;
  for (let index = 0; index < count; index += 1) {
    x += reader.signed();
    y += reader.signed();
    points.push([x, y]);
  }
  points.push([...points[0]]);
  return points;
}

function writeBuildings(writer, buildings, tagTable, anchorX, anchorY) {
  writer.varuint(buildings.length);
  for (const building of buildings) {
    writer.varuint(tagTable.idFor(building.tags));
    writeRing(writer, building.ring_dm, anchorX, anchorY);
  }
}

function readBuildings(reader, tagSets) {
  const count = reader.varuint();
  if (count > 100_000) throw new Error(`Invalid building count: ${count}`);
  const buildings = [];
  for (let index = 0; index < count; index += 1) {
    const tagSetId = reader.varuint();
    if (tagSetId >= tagSets.length) throw new Error(`Invalid tag-set index: ${tagSetId}`);
    buildings.push({ tags: tagSets[tagSetId], ring_dm: readRing(reader) });
  }
  return buildings;
}

function writeInternalRoads(writer, roads, anchorX, anchorY) {
  const entries = Array.isArray(roads) ? roads : [];
  writer.varuint(entries.length);
  for (const road of entries) {
    const points = Array.isArray(road.points_dm) ? road.points_dm : [];
    writer.byte(road.dead_end ? 1 : 0);
    writer.varuint(points.length);
    let previousX = 0;
    let previousY = 0;
    for (const [x, y] of points) {
      const relativeX = Math.round(x - anchorX);
      const relativeY = Math.round(y - anchorY);
      writer.signed(relativeX - previousX);
      writer.signed(relativeY - previousY);
      previousX = relativeX;
      previousY = relativeY;
    }
  }
}

function readInternalRoads(reader) {
  const roads = [];
  const count = reader.varuint();
  if (count > 10_000) throw new Error(`Invalid internal-road count: ${count}`);
  for (let index = 0; index < count; index += 1) {
    const deadEnd = Boolean(reader.byte());
    const pointCount = reader.varuint();
    if (pointCount < 2 || pointCount > 10_000) throw new Error(`Invalid internal-road point count: ${pointCount}`);
    const points = [];
    let x = 0;
    let y = 0;
    for (let pointIndex = 0; pointIndex < pointCount; pointIndex += 1) {
      x += reader.signed();
      y += reader.signed();
      points.push([x, y]);
    }
    roads.push({ dead_end: deadEnd, points_dm: points });
  }
  return roads;
}

export function encodeBlockPack(pack) {
  const styleCode = STYLE_CODES.get(pack.styleFamily);
  if (!styleCode) throw new Error(`Unsupported style family: ${pack.styleFamily}`);
  const tagTable = tagTableFor(pack);
  const roadTypes = [...new Set((pack.frontageSegments ?? []).flatMap((frontage) => [frontage.highway, frontage.service]).filter(Boolean))].sort();
  const roadTypeIndices = new Map(roadTypes.map((type, index) => [type, index]));
  const writer = new Writer();
  writer.bytes(MAGIC);
  writer.byte(VERSION);
  writer.byte(UNITS_PER_METER);
  writer.byte(styleCode);
  writer.string(pack.attribution ?? "© OpenStreetMap contributors");
  writer.string(pack.license ?? "ODbL-1.0");
  writer.string(pack.licenseUrl ?? "https://www.openstreetmap.org/copyright");
  writer.varuint(tagTable.keys.length);
  for (const key of tagTable.keys) writer.string(key);
  writer.varuint(tagTable.tagSets.length);
  for (const tags of tagTable.tagSets) {
    const entries = Object.entries(tags).sort(([a], [b]) => a.localeCompare(b));
    writer.varuint(entries.length);
    for (const [key, value] of entries) {
      writer.varuint(tagTable.keyIndices.get(key));
      writer.string(value);
    }
  }
  writer.varuint(roadTypes.length);
  for (const type of roadTypes) writer.string(type);
  writer.varuint(pack.templates.length);
  for (const block of pack.templates) {
    const [anchorX, anchorY] = block.ring_dm[0];
    writeRing(writer, block.ring_dm, anchorX, anchorY);
    writeBuildings(writer, block.buildings, tagTable, anchorX, anchorY);
    writeInternalRoads(writer, block.internal_roads ?? block.internalRoads, anchorX, anchorY);
  }
  const frontages = pack.frontageSegments ?? [];
  writer.varuint(frontages.length);
  for (const frontage of frontages) {
    const [startX, startY] = frontage.start_dm;
    const [endX, endY] = frontage.end_dm;
    const kind = frontage.highway ? 1 : frontage.service ? 2 : 0;
    const type = frontage.highway || frontage.service;
    writer.byte(frontage.source === "osm-road-frontage" ? 1 : 0);
    writer.byte(kind);
    if (kind) writer.varuint(roadTypeIndices.get(type));
    writer.signed(endX - startX);
    writer.signed(endY - startY);
    writeBuildings(writer, frontage.buildings, tagTable, startX, startY);
  }
  const raw = writer.finish();
  const compressed = brotliCompressSync(raw, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_GENERIC,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
  return { raw, compressed, templateCount: pack.templates.length, frontageCount: frontages.length, tagSetCount: tagTable.tagSets.length };
}

export function decodeBlockPack(compressed) {
  const raw = brotliDecompressSync(compressed);
  const reader = new Reader(raw);
  if (!reader.bytes(MAGIC.length).equals(MAGIC)) throw new Error("Invalid OBLD magic header");
  const version = reader.byte();
  if (version !== 1 && version !== VERSION) throw new Error(`Unsupported OBLD version: ${version}`);
  const unitsPerMeter = reader.byte();
  const styleCode = reader.byte();
  const styleFamily = [...STYLE_CODES.entries()].find(([, code]) => code === styleCode)?.[0] ?? "unknown";
  const attribution = reader.string();
  const license = reader.string();
  const licenseUrl = reader.string();
  const tagKeys = Array.from({ length: reader.varuint() }, () => reader.string());
  const tagSetCount = reader.varuint();
  const tagSets = [];
  for (let index = 0; index < tagSetCount; index += 1) {
    const tags = {};
    const pairCount = reader.varuint();
    for (let pair = 0; pair < pairCount; pair += 1) {
      const keyIndex = reader.varuint();
      if (keyIndex >= tagKeys.length) throw new Error(`Invalid tag key index: ${keyIndex}`);
      tags[tagKeys[keyIndex]] = reader.string();
    }
    tagSets.push(tags);
  }
  const roadTypes = Array.from({ length: reader.varuint() }, () => reader.string());
  const templates = [];
  for (let index = 0, count = reader.varuint(); index < count; index += 1) {
    const ring = readRing(reader);
    const block = { ring_dm: ring, buildings: readBuildings(reader, tagSets) };
    if (version >= 2) block.internal_roads = readInternalRoads(reader);
    templates.push(block);
  }
  const frontageSegments = [];
  for (let index = 0, count = reader.varuint(); index < count; index += 1) {
    const sourceCode = reader.byte();
    const kind = reader.byte();
    const typeIndex = kind ? reader.varuint() : null;
    if (typeIndex !== null && typeIndex >= roadTypes.length) throw new Error(`Invalid road type index: ${typeIndex}`);
    const endDelta = [reader.signed(), reader.signed()];
    frontageSegments.push({
      source: sourceCode ? "osm-road-frontage" : "block-boundary-frontage",
      roadKind: kind === 1 ? "highway" : kind === 2 ? "service" : null,
      roadType: typeIndex === null ? null : roadTypes[typeIndex],
      endDelta_dm: endDelta,
      buildings: readBuildings(reader, tagSets),
    });
  }
  if (reader.offset !== raw.length) throw new Error(`Trailing bytes in binary pack: ${raw.length - reader.offset}`);
  return {
    version, unitsPerMeter, styleFamily, attribution, license, licenseUrl,
    templates, frontageSegments, rawBytes: raw.length,
  };
}

