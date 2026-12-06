// Embedded artwork must keep its viewBox and local paint/shape references.
// Namespace IDs so two imported tiles do not share gradients or clip paths.
export function embeddedSvg(source, namespace = "art", { inlinePng = false } = {}) {
  let text = String(source || "")
    .replace(/^\uFEFF/, "")
    .replace(/^\s*<\?xml[^>]*\?>/i, "")
    .trim();
  if (!/^<svg[\s>]/i.test(text)) return null;
  text = text
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(["'])[\s\S]*?\1/gi, "")
    .replace(
      /\s(?:href|xlink:href)\s*=\s*(["'])(.*?)\1/gi,
      (all, quote, value, offset, markup) => {
        if (value.startsWith("#")) return all;
        if (!inlinePng || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value))
          return "";
        const tagStart = markup.lastIndexOf("<", offset);
        return tagStart > markup.lastIndexOf(">", offset) && /^<image\b/i.test(markup.slice(tagStart, tagStart + 8))
          ? all : "";
      },
    );
  const root = text.match(/^<svg\b([^>]*)>/i)?.[1] || "",
    attr = (name) =>
      root.match(
        new RegExp("\\b" + name + "\\s*=\\s*([\"'])(.*?)\\1", "i"),
      )?.[2],
    viewBox = attr("viewBox")
      ?.trim()
      .split(/[\s,]+/)
      .map(Number),
    width = parseFloat(attr("width")),
    height = parseFloat(attr("height")),
    box =
      viewBox?.length === 4 &&
      viewBox.every(Number.isFinite) &&
      viewBox[2] > 0 &&
      viewBox[3] > 0
        ? viewBox
        : [0, 0, width > 0 ? width : 16, height > 0 ? height : 16];
  let body = text.replace(/^<svg\b[^>]*>/i, "").replace(/<\/svg>\s*$/i, "");
  const prefix = String(namespace).replace(/[^\w-]/g, "-") + "-",
    ids = new Map();
  for (const m of body.matchAll(/\bid\s*=\s*(["'])(.*?)\1/gi))
    ids.set(m[2], prefix + m[2]);
  body = body
    .replace(
      /\bid\s*=\s*(["'])(.*?)\1/gi,
      (_, q, id) => "id=" + q + ids.get(id) + q,
    )
    .replace(
      /url\(\s*(["']?)#([^\s)'"\s]+)\1\s*\)/gi,
      (_, q, id) => "url(#" + (ids.get(id) || prefix + id) + ")",
    )
    .replace(
      /\b((?:xlink:)?href)\s*=\s*(["'])#(.*?)\2/gi,
      (_, key, q, id) => key + "=" + q + "#" + (ids.get(id) || prefix + id) + q,
    );
  const paint = [
    "fill",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "opacity",
    "color",
  ]
    .map((name) => [name, attr(name)])
    .filter(([, value]) => value !== undefined);
  // Imported artwork can contain prefixed attributes and editor metadata.
  // Keep their declarations in scope when replacing the original SVG root.
  const namespaces = [...root.matchAll(/\s(xmlns:[\w.-]+\s*=\s*(["'])(.*?)\2)/g)].map(match => match[1]);
  if (namespaces.length) body = `<g ${namespaces.join(' ')}>${body}</g>`;
  return { body, box, paint };
}
