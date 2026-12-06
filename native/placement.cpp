#include "geometry.h"
#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace {
double boundary_tail(const double *points, int count, const double *ring,
                     int vertices) {
  std::vector<double> distances;
  distances.reserve(count);
  double mean = 0;
  for (int p = 0; p < count; ++p) {
    const double x = points[p * 2], y = points[p * 2 + 1];
    double best = std::numeric_limits<double>::infinity();
    for (int i = 1; i < vertices; ++i) {
      const double ax = ring[(i - 1) * 2], ay = ring[(i - 1) * 2 + 1];
      const double dx = ring[i * 2] - ax, dy = ring[i * 2 + 1] - ay;
      const double squared = dx * dx + dy * dy;
      const double t =
          squared >= 1e-10
              ? std::clamp(((x - ax) * dx + (y - ay) * dy) / squared, 0.0, 1.0)
              : 0;
      const double rx = x - (ax + dx * t), ry = y - (ay + dy * t);
      best = std::min(best, rx * rx + ry * ry);
    }
    distances.push_back(std::sqrt(best));
  }
  std::sort(distances.begin(), distances.end());
  for (double distance : distances)
    mean += distance;
  return mean / count * .12 + distances[count * 3 / 4] * .2 +
         distances[count * 9 / 10] * .28 + distances.back() * .4;
}
} // namespace

double template_boundary_score(const double *source, int ns,
                               const double *target, int nt,
                               const double *source_ring, int nrs,
                               const double *target_ring, int nrt,
                               double span) {
  if (!ns || !nt || nrs < 2 || nrt < 2 || span <= 0)
    return -1;
  const double nearest = (boundary_tail(target, nt, source_ring, nrs) * .8 +
                          boundary_tail(source, ns, target_ring, nrt) * .2) /
                         span;
  if (ns != nt || ns < 4)
    return nearest;
  double ordered = std::numeric_limits<double>::infinity();
  for (int shift = 0; shift < nt; ++shift)
    for (int direction : {1, -1}) {
      double sum = 0;
      for (int i = 0; i < ns; ++i) {
        const int j = (shift + direction * i + nt) % nt;
        const double dx = source[2 * i] - target[2 * j],
                     dy = source[2 * i + 1] - target[2 * j + 1];
        sum += std::sqrt(dx * dx + dy * dy);
      }
      ordered = std::min(ordered, sum / ns);
    }
  return nearest * .82 + ordered / span * .18;
}

double facility_ray_depth(const double *edges, int count, double x, double y,
                          double nx, double ny) {
  double depth = std::numeric_limits<double>::infinity();
  for (int i = 0; i < count; ++i) {
    const double *edge = edges + i * 4;
    const double dx = edge[2], dy = edge[3], den = nx * dy - ny * dx;
    if (std::abs(den) < 1e-10)
      continue;
    const double px = edge[0] - x, py = edge[1] - y;
    const double t = (px * dy - py * dx) / den, u = (px * ny - py * nx) / den;
    if (t > 1e-6 && t < depth && u >= -1e-8 && u <= 1 + 1e-8)
      depth = t;
  }
  return std::isfinite(depth) ? depth : 0;
}
