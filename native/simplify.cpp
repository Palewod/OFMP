#include "geometry.h"
#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>
#include <vector>

// Batch RDP with protected anchors. All buffers belong to the caller; the C
// ABI has no platform dependencies or retained output allocations.
extern "C" int simplify_chain(const double *xy, const uint32_t *anchors,
                              uint32_t count, double tolerance,
                              uint32_t *output) {
  if (!xy || !anchors || !output)
    return -1;
  if (!count)
    return 0;
  try {
    std::vector<uint8_t> keep(count, 0);
    std::vector<std::pair<uint32_t, uint32_t>> stack;
    keep[0] = keep[count - 1] = 1;
    uint32_t previous = 0;
    for (uint32_t i = 1; i < count; ++i) {
      if (anchors[i] || i == count - 1) {
        keep[i] = 1;
        stack.emplace_back(previous, i);
        previous = i;
      }
    }
    while (!stack.empty()) {
      const auto span = stack.back();
      stack.pop_back();
      const uint32_t a = span.first, b = span.second;
      const double ax = xy[a * 2], ay = xy[a * 2 + 1];
      const double dx = xy[b * 2] - ax, dy = xy[b * 2 + 1] - ay;
      const double squared = dx * dx + dy * dy;
      double maximum = tolerance;
      uint32_t index = a;
      for (uint32_t i = a + 1; i < b; ++i) {
        const double x = xy[i * 2], y = xy[i * 2 + 1];
        const double t =
            std::max(0.0, std::min(1.0, ((x - ax) * dx + (y - ay) * dy) /
                                            (squared == 0 ? 1 : squared)));
        const double ex = x - (ax + t * dx), ey = y - (ay + t * dy);
        // Only skip clearly shorter candidates. Keep hypot at the decision
        // boundary so the portable and JS paths choose the same anchors.
        const double distanceSquared = ex * ex + ey * ey;
        const double maximumSquared = maximum * maximum;
        if (maximum > 0 && std::isfinite(maximumSquared) &&
            maximumSquared >= std::numeric_limits<double>::min() &&
            distanceSquared <
                maximumSquared *
                    (1 - 8 * std::numeric_limits<double>::epsilon()))
          continue;
        const double distance = std::hypot(ex, ey);
        if (distance > maximum) {
          maximum = distance;
          index = i;
        }
      }
      if (index != a) {
        keep[index] = 1;
        stack.emplace_back(a, index);
        stack.emplace_back(index, b);
      }
    }
    uint32_t length = 0;
    for (uint32_t i = 0; i < count; ++i)
      if (keep[i])
        output[length++] = i;
    return static_cast<int>(length);
  } catch (...) {
    return -1;
  }
}
