// A control edits an appearance property, not just the base JSON field.
// Existing zoom overrides of that property follow the edit; other properties
// retain their authored zoom behavior. Explicit structure differences survive.
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const read = (value, path) => path.reduce((at, key) => at?.[key], value);
function write(value, path, next) {
  for (const key of path.slice(0, -1)) value = value[key] ??= {};
  if (next === undefined || next === null || next === "")
    delete value[path.at(-1)];
  else value[path.at(-1)] = structuredClone(next);
}
function replacePattern(style, pattern) {
  if (pattern === "composite") return;
  if (pattern === "" || pattern == null) {
    delete style.pattern;
    if (style.linePattern?.svg === "") delete style.linePattern;
    return;
  }
  style.pattern = pattern;
  // An empty SVG is a valid disabled pattern and masks an inherited SVG.
  // Deleting the structure field alone would reveal the parent's pattern.
  style.linePattern = { svg: "" };
  if(['dashed','dotted','sleepers'].includes(pattern))style.dashArray=style.dashArray?.length?style.dashArray:pattern==='dotted'?[1,3]:[4,2];
}
export function editStyleProperty(style, ranges, path, value) {
  const previous = read(style, path);
  if (path.at(-1) === "pattern" && value === "composite") return;
  const rootPattern = path.length === 1 && path[0] === "pattern";
  const mutate = (root, force) => {
    const old = read(root, path);
    if (path[0] !== "structureStyles" && !rootPattern)
      for (const part of Object.values(root.structureStyles || {})) {
        const own = read(part, path);
        if (own !== undefined && (equal(own, old) || equal(own, previous)))
          write(part, path, value);
      }
    if (force || old !== undefined) {
      write(root, path, value);
      const key=path.at(-1);
      if(['casingPattern','secondaryPattern'].includes(key)&&['dashed','dotted'].includes(value)){
        let parent=root;for(const at of path.slice(0,-1))parent=parent[at];
        parent[key.replace('Pattern','DashArray')]??=value==='dotted'?[1,3]:[4,2];
      }
    }
    if (path.at(-1) === "edgeWidthPx" && value !== "" && value != null)
      write(root, [...path.slice(0, -1), "casingWidthPx"], undefined);
    if (path.at(-1) === "casingWidthPx" && Number(value) > 0)
      write(root, [...path.slice(0, -1), "edgeWidthPx"], undefined);
    if (rootPattern) {
      if (
        force ||
        old !== undefined ||
        root.linePattern
      )
        replacePattern(root, value);
      for (const part of Object.values(root.structureStyles || {}))
        if (!part.pattern || equal(part.pattern, previous))
          replacePattern(part, value);
    } else if (path[0] === "structureStyles" && path[2] === "pattern") {
      // A structure can mask a compound base paint without copying it. All
      // matching zoom branches must mask it too, otherwise their old sleepers
      // silently override the newly selected solid line.
      if (force || root.structureStyles?.[path[1]])
        replacePattern(root.structureStyles[path[1]], value);
    }
  };
  mutate(style, true);
  for (const range of ranges) if (range.style) mutate(range.style, false);
}

export function compactStructureStyles(style, ranges = []) {
  for (const [kind, part] of Object.entries(style.structureStyles || {})) {
    for (const key of Object.keys(part))
      if (
        key !== "occlusionStructure" &&
        equal(part[key], style[key]) &&
        ranges.every(
          (range) =>
            range.style?.structureStyles?.[kind]?.[key] !== undefined ||
            range.style?.[key] === undefined ||
            equal(range.style[key], part[key]),
        )
      )
        delete part[key];
    if (!Object.keys(part).length) delete style.structureStyles[kind];
  }
  if (style.structureStyles && !Object.keys(style.structureStyles).length)
    delete style.structureStyles;
  return style;
}
