const overlaps = (a, b) =>
  a.x <= b.x2 && a.x2 >= b.x && a.y <= b.y2 && a.y2 >= b.y;

// Packed bounding-volume hierarchy. Each item is stored once, including objects
// spanning the whole planet; index size does not grow with covered tile count.
export class BoundsIndex {
  constructor() {
    this.records = [];
    this.root = null;
  }
  insert(item, box) {
    if (
      ![box.x, box.y, box.x2, box.y2].every(Number.isFinite) ||
      box.x > box.x2 ||
      box.y > box.y2
    )
      return;
    this.records.push({ item, box });
    this.root = null;
  }
  all() {
    return this.records.map((record) => record.item);
  }
  build() {
    this.records.sort(
      (a, b) => a.box.x + a.box.x2 - b.box.x - b.box.x2 || a.box.y - b.box.y,
    );
    const build = (start, end) => {
      const box = { x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity };
      const include = (b) => {
        box.x = Math.min(box.x, b.x);
        box.y = Math.min(box.y, b.y);
        box.x2 = Math.max(box.x2, b.x2);
        box.y2 = Math.max(box.y2, b.y2);
      };
      const node = { start, end, box };
      if (end - start <= 16) {
        for (let i = start; i < end; i++) include(this.records[i].box);
      } else {
        const middle = (start + end) >>> 1;
        node.left = build(start, middle);
        node.right = build(middle, end);
        include(node.left.box);
        include(node.right.box);
      }
      return node;
    };
    this.root = build(0, this.records.length);
  }
  query(box) {
    if (!this.root) this.build();
    const result = [];
    const visit = (node) => {
      if (!node) return;
      if (!overlaps(box, node.box)) return;
      if (node.left) {
        visit(node.left);
        visit(node.right);
      } else {
        for (let i = node.start; i < node.end; i++) {
          const record = this.records[i];
          if (overlaps(box, record.box)) result.push(record.item);
        }
      }
    };
    visit(this.root);
    return result;
  }
  nearest(point, distanceSquared, maxDistance = Infinity) {
    if (!this.root) this.build();
    let best = maxDistance * maxDistance,
      item = null;
    const lower = (box) =>
      Math.max(box.x - point.x, 0, point.x - box.x2) ** 2 +
      Math.max(box.y - point.y, 0, point.y - box.y2) ** 2;
    const visit = (node) => {
      if (!node || lower(node.box) > best) return;
      if (node.left) {
        const a = lower(node.left.box),
          b = lower(node.right.box);
        if (a <= b) {
          visit(node.left);
          visit(node.right);
        } else {
          visit(node.right);
          visit(node.left);
        }
      } else
        for (let i = node.start; i < node.end; i++) {
          const record = this.records[i];
          if (lower(record.box) > best) continue;
          const d = distanceSquared(record.item);
          if (Number.isFinite(d) && (d < best || (!item && d === best))) {
            best = d;
            item = record.item;
          }
        }
    };
    visit(this.root);
    return item ? { item, distanceSquared: best } : null;
  }
}

// Mutable overlay for edited features. Choose a cell size at least as wide as
// each item's box, so one object occupies at most four cells at one level.
// This avoids scanning every previously edited feature on each pointer query.
export class DynamicBoundsIndex {
  constructor(baseSize = 256) {
    this.baseSize = baseSize;
    this.cells = new Map();
    this.entries = new Map();
    this.levels = new Set();
  }
  remove(id) {
    const old = this.entries.get(id);
    if (!old) return;
    for (const key of old.keys) {
      const bucket = this.cells.get(key);
      bucket.delete(id);
      if (!bucket.size) this.cells.delete(key);
    }
    this.entries.delete(id);
  }
  insert(id, item, box) {
    this.remove(id);
    if (!box || ![box.x, box.y, box.x2, box.y2].every(Number.isFinite)) return;
    const level = Math.max(
      0,
      Math.ceil(
        Math.log2(
          Math.max(box.x2 - box.x, box.y2 - box.y, this.baseSize) /
            this.baseSize,
        ),
      ),
    );
    const size = this.baseSize * 2 ** level;
    const keys = [];
    for (let x = Math.floor(box.x / size); x <= Math.floor(box.x2 / size); x++)
      for (
        let y = Math.floor(box.y / size);
        y <= Math.floor(box.y2 / size);
        y++
      ) {
        const key = `${level}:${x}:${y}`;
        if (!this.cells.has(key)) this.cells.set(key, new Set());
        this.cells.get(key).add(id);
        keys.push(key);
      }
    this.entries.set(id, { item, box, keys });
    this.levels.add(level);
  }
  query(box) {
    const found = new Set();
    for (const level of this.levels) {
      const size = this.baseSize * 2 ** level;
      const x0 = Math.floor(box.x / size),
        x1 = Math.floor(box.x2 / size);
      const y0 = Math.floor(box.y / size),
        y1 = Math.floor(box.y2 / size);
      // A far-zoom viewport can cover billions of empty base cells. Visiting
      // only occupied overlay records is cheaper in that case.
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.entries.size * 4) {
        for (const [id, entry] of this.entries)
          if (
            entry.keys[0]?.startsWith(`${level}:`) &&
            overlaps(entry.box, box)
          )
            found.add(id);
        continue;
      }
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++)
          for (const id of this.cells.get(`${level}:${x}:${y}`) || [])
            found.add(id);
    }
    return [...found]
      .map((id) => this.entries.get(id))
      .filter((entry) => entry && overlaps(entry.box, box))
      .map((entry) => entry.item);
  }
}
