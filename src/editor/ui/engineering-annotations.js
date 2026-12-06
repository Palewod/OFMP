import { isCircularGuide, guidePoint, arcSweep } from '../geometry/engineering-alignment.js';
import { guidePose } from '../geometry/engineering-connector.js';

export function engineeringRadiusLabels(guides, scale, view, labelBoxes = []) {
  const labeledGuides = guides
    .filter(
      (guide) =>
        !guide.invalid &&
        (isCircularGuide(guide) ||
          (guide.type === 'spiral' && guide.kind === 'composite' && guide.center && guide.radius)),
    )
    .map((guide) => {
      if (guide.type !== 'spiral') return guide;
      const middle = guidePose(guide, guide.pieces[0].length + guide.pieces[1].length / 2);
      return {
        ...guide,
        radiusAngle: Math.atan2(middle.y - guide.center.y, middle.x - guide.center.x),
      };
    });
  return labeledGuides
    .map((guide) => {
      const at =
        guide.type === 'arc'
          ? guide.startAngle + ((guide.clockwise ? 1 : -1) * arcSweep(guide)) / 2
          : (guide.radiusAngle ?? 0);
      const anchor = guidePoint(guide, at);
      if (
        anchor.x < view.x - 50 / scale ||
        anchor.x > view.x + view.w + 50 / scale ||
        anchor.y < view.y - 50 / scale ||
        anchor.y > view.y + view.h + 50 / scale
      )
        return '';
      const label = `R${Number(guide.radius.toFixed(2))}`;
      const radial = { x: Math.cos(at), y: Math.sin(at) };
      const side = { x: -radial.y, y: radial.x };
      const width = (label.length * 7.5 + 8) / scale,
        height = 17 / scale;
      let best = null;
      for (const offset of [13, 26, 39, -16])
        for (const shift of [0, 25, -25, 50, -50]) {
          const x = anchor.x + (radial.x * offset + side.x * shift) / scale;
          const y = anchor.y + (radial.y * offset + side.y * shift) / scale;
          const box = {
            left: x - width / 2,
            right: x + width / 2,
            top: y - height / 2,
            bottom: y + height / 2,
          };
          const overlaps = labelBoxes.filter(
            (other) =>
              box.left < other.right + 4 / scale &&
              box.right > other.left - 4 / scale &&
              box.top < other.bottom + 4 / scale &&
              box.bottom > other.top - 4 / scale,
          ).length;
          const outside =
            box.left < view.x || box.right > view.x + view.w || box.top < view.y || box.bottom > view.y + view.h;
          const cost = overlaps * 1000 + (outside ? 500 : 0) + Math.abs(shift) + Math.abs(offset - 13) * 0.4;
          if (!best || cost < best.cost) best = { x, y, box, cost };
        }
      if (!best) return '';
      labelBoxes.push(best.box);
      const arrow = {
        x: anchor.x - (radial.x * 5) / scale,
        y: anchor.y - (radial.y * 5) / scale,
      };
      const wing = 2.5 / scale;
      return (
        `<g data-engineering-radius="${guide.id}" pointer-events="none">` +
        `<path d="M${guide.center.x},${guide.center.y}L${anchor.x},${anchor.y}" fill="none" stroke="#303735" stroke-width="${0.8 / scale}" opacity=".55"/>` +
        `<path d="M${arrow.x + side.x * wing},${arrow.y + side.y * wing}L${anchor.x},${anchor.y}L${arrow.x - side.x * wing},${arrow.y - side.y * wing}" fill="none" stroke="#303735" stroke-width="${0.8 / scale}"/>` +
        `<text x="${best.x}" y="${best.y}" text-anchor="middle" dominant-baseline="central" font-size="${12 / scale}" fill="#111" stroke="white" stroke-width="${3.5 / scale}" stroke-linejoin="round" paint-order="stroke">${label}</text></g>`
      );
    })
    .join('');
}
