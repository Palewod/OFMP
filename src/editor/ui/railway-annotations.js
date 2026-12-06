import { alignmentGuides } from '../geometry/alignment/references.js';
import { alignmentPoint } from '../geometry/alignment/alignment.js';
import { engineeringRadiusLabels } from './engineering-annotations.js';

export function railwayAnnotations(alignment, scale, view, id = 'preview') {
  const guides = alignmentGuides(
    alignment,
    id,
    alignment.pieces.map((_, i) => `${id}:${i}`),
  );
  const parts = alignment.pieces
    .map((piece, i) => {
      if (piece.type === 'spiral') return '';
      const end = alignmentPoint(piece, piece.length),
        guide = guides[i];
      if (guide.type === 'circle')
        return `<circle data-railway-piece="arc" cx="${guide.center.x}" cy="${guide.center.y}" r="${guide.radius}" fill="none" stroke="#1378a1" stroke-width="${1.8 / scale}"/>`;
      const path =
        piece.type === 'line'
          ? `M${piece.x},${piece.y}L${end.x},${end.y}`
          : `M${piece.x},${piece.y}A${guide.radius},${guide.radius} 0 ${piece.length * Math.abs(piece.k0) > Math.PI ? 1 : 0} ${piece.k0 > 0 ? 1 : 0} ${end.x},${end.y}`;
      return `<path data-railway-piece="${piece.type}" d="${path}" fill="none" stroke="#1378a1" stroke-width="${1.8 / scale}"/>`;
    })
    .join('');
  return `<g data-railway-annotations="${id}" pointer-events="none">${parts}${engineeringRadiusLabels(guides, scale, view)}</g>`;
}
