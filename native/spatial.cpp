#include "geometry.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>
struct Edge {
  double ax, ay, bx, by, x, y, x2, y2;
  uint32_t key, id;
};
struct Node {
  double x, y, x2, y2;
  int start, end, left = -1, right = -1;
};
struct Index {
  std::vector<Edge> edges;
  std::vector<Node> nodes;
};
static thread_local std::vector<uint32_t> hits;
static uint32_t spread(uint32_t v) {
  v = (v | v << 8) & 0x00ff00ff;
  v = (v | v << 4) & 0x0f0f0f0f;
  v = (v | v << 2) & 0x33333333;
  return (v | v << 1) & 0x55555555;
}
static int build(Index &index, int start, int end) {
  Node n{INFINITY, INFINITY, -INFINITY, -INFINITY, start, end};
  int id = index.nodes.size();
  index.nodes.push_back(n);
  if (end - start <= 8) {
    for (int i = start; i < end; i++) {
      const auto &e = index.edges[i];
      n.x = std::min(n.x, e.x);
      n.y = std::min(n.y, e.y);
      n.x2 = std::max(n.x2, e.x2);
      n.y2 = std::max(n.y2, e.y2);
    }
  } else {
    int mid = (start + end) / 2;
    n.left = build(index, start, mid);
    n.right = build(index, mid, end);
    const auto &a = index.nodes[n.left];
    const auto &b = index.nodes[n.right];
    n.x = std::min(a.x, b.x);
    n.y = std::min(a.y, b.y);
    n.x2 = std::max(a.x2, b.x2);
    n.y2 = std::max(a.y2, b.y2);
  }
  index.nodes[id] = n;
  return id;
}
static bool box(double x, double y, double x2, double y2, double a, double b,
                double c, double d) {
  return x <= c && x2 >= a && y <= d && y2 >= b;
}
extern "C" {
void *bvh_create(const double *input, int count) {
  if (count <= 0)
    return nullptr;
  Index *p = nullptr;
  try {
    p = new Index;
    p->edges.reserve(count);
    double x = INFINITY, y = INFINITY, x2 = -INFINITY, y2 = -INFINITY;
    for (int i = 0; i < count; i++) {
      const double *a = input + i * 4;
      Edge e{a[0],
             a[1],
             a[2],
             a[3],
             std::min(a[0], a[2]),
             std::min(a[1], a[3]),
             std::max(a[0], a[2]),
             std::max(a[1], a[3]),
             0,
             static_cast<uint32_t>(i)};
      if (!std::isfinite(e.x) || !std::isfinite(e.y) || !std::isfinite(e.x2) ||
          !std::isfinite(e.y2)) {
        delete p;
        return nullptr;
      }
      x = std::min(x, e.x);
      y = std::min(y, e.y);
      x2 = std::max(x2, e.x2);
      y2 = std::max(y2, e.y2);
      p->edges.push_back(e);
    }
    const double sx = 65535 / (x2 - x ? x2 - x : 1),
                 sy = 65535 / (y2 - y ? y2 - y : 1);
    for (auto &e : p->edges) {
      const auto xx = static_cast<uint32_t>(std::max(
                     0.0, std::min(65535.0, ((e.x + e.x2) / 2 - x) * sx))),
                 yy = static_cast<uint32_t>(std::max(
                     0.0, std::min(65535.0, ((e.y + e.y2) / 2 - y) * sy)));
      e.key = spread(xx) | (spread(yy) << 1);
    }
    std::sort(p->edges.begin(), p->edges.end(),
              [](const Edge &a, const Edge &b) {
                return a.key < b.key || (a.key == b.key && a.id < b.id);
              });
    p->nodes.reserve(count / 2 + 1);
    build(*p, 0, count);
    return p;
  } catch (...) {
    delete p;
    return nullptr;
  }
}
void bvh_free(void *index) { delete static_cast<Index *>(index); }
// mode 0 collects rectangle hits, 1 tests any rectangle hit, 2 collects
// infinite-line hits with an optional finite endpoint (same exact predicates).
int bvh_query(void *pointer, double x, double y, double x2, double y2, int mode,
              double dx, double dy, int finite) {
  try {
    hits.clear();
    auto *p = static_cast<Index *>(pointer);
    if (!p)
      return 0;
    const auto touches = [&](double a, double b, double c, double d) {
      if (mode != 2)
        return box(a, b, c, d, x, y, x2, y2);
      if (finite && !box(a, b, c, d, std::min(x, x2), std::min(y, y2),
                         std::max(x, x2), std::max(y, y2)))
        return false;
      double a1 = (a - x) * dy, a2 = (c - x) * dy, b1 = -(b - y) * dx,
             b2 = -(d - y) * dx;
      return std::min(a1, a2) + std::min(b1, b2) <= 1e-8 &&
             std::max(a1, a2) + std::max(b1, b2) >= -1e-8;
    };
    std::vector<int> stack{0};
    while (!stack.empty()) {
      const auto &n = p->nodes[stack.back()];
      stack.pop_back();
      if (!touches(n.x, n.y, n.x2, n.y2))
        continue;
      if (n.left < 0) {
        for (int i = n.start; i < n.end; i++) {
          const auto &e = p->edges[i];
          if (touches(e.x, e.y, e.x2, e.y2)) {
            if (mode == 1)
              return 1;
            hits.push_back(e.id);
          }
        }
      } else {
        stack.push_back(n.left);
        stack.push_back(n.right);
      }
    }
    // Viewport node windows require source path order, unlike the Morton-order
    // prepared-ring callers. Mode 3 keeps that contract without JS sorting.
    if (mode == 3)
      std::sort(hits.begin(), hits.end());
    return static_cast<int>(hits.size());
  } catch (...) {
    hits.clear();
    return -1;
  }
}
const uint32_t *bvh_hits() { return hits.data(); }
int bvh_nearest(void *pointer, double x, double y) {
  hits.clear();
  auto *index = static_cast<Index *>(pointer);
  if (!index || index->nodes.empty()) return -1;
  const double tolerance = std::max({1e-8, std::abs(x) * 1e-14, std::abs(y) * 1e-14});
  double best = INFINITY;
  const auto boxDistance = [&](const Node &node) {
    return std::hypot(std::max({0., node.x - x, x - node.x2}),
                      std::max({0., node.y - y, y - node.y2}));
  };
  const auto visit = [&](const auto &self, int id) -> void {
    const auto &node = index->nodes[id];
    if (boxDistance(node) > best + tolerance) return;
    if (node.left >= 0) {
      const bool first = boxDistance(index->nodes[node.left]) <= boxDistance(index->nodes[node.right]);
      self(self, first ? node.left : node.right);
      self(self, first ? node.right : node.left);
      return;
    }
    for (int i = node.start; i < node.end; i++) {
      const auto &edge = index->edges[i];
      const double dx = edge.bx - edge.ax, dy = edge.by - edge.ay;
      const double length = std::hypot(dx, dy);
      const double t = length > 0 ? std::clamp(((x - edge.ax) * dx + (y - edge.ay) * dy) / (length * length), 0., 1.) : 0;
      const double distance = std::hypot(x - (edge.ax + dx * t), y - (edge.ay + dy * t));
      if (distance > best + tolerance) continue;
      // Return near ties too. JS applies the original exact distance and
      // source-index tie break, including shared vertices and self crossings.
      if (distance + tolerance < best) hits.clear();
      best = std::min(best, distance);
      hits.push_back(edge.id);
    }
  };
  visit(visit, 0);
  return static_cast<int>(hits.size());
}
int bvh_transverse(void *pointer, double x, double y, double tx, double ty,
                   double nx, double ny, double limit) {
  hits.clear();
  auto *index = static_cast<Index *>(pointer);
  if (!index || index->nodes.empty()) return -1;
  const double tolerance = std::max({1e-8, std::abs(x) * 1e-14, std::abs(y) * 1e-14});
  double best = INFINITY;
  const auto visit = [&](const auto &self, int id) -> void {
    const auto &node = index->nodes[id];
    const double cx = (node.x + node.x2) / 2 - x, cy = (node.y + node.y2) / 2 - y;
    const double hx = (node.x2 - node.x) / 2, hy = (node.y2 - node.y) / 2;
    // Conservative bounds include the endpoint tolerance used by the exact
    // intersection test. JS retains the final arithmetic and source tie break.
    const double padding = 1e-7 * (1 + 2 * hx + 2 * hy);
    if (std::abs(cx * tx + cy * ty) > std::abs(tx) * hx + std::abs(ty) * hy + padding ||
        std::abs(cx * nx + cy * ny) > limit + std::abs(nx) * hx + std::abs(ny) * hy + padding) return;
    if (node.left >= 0) {
      self(self, node.left);
      self(self, node.right);
      return;
    }
    for (int i = node.start; i < node.end; i++) {
      const auto &edge = index->edges[i];
      const double vx = edge.bx - edge.ax, vy = edge.by - edge.ay;
      const double denominator = vx * tx + vy * ty;
      if (std::abs(denominator) < std::hypot(vx, vy) * .45) continue;
      const double u = ((x - edge.ax) * tx + (y - edge.ay) * ty) / denominator;
      if (u < -1e-7 || u > 1 + 1e-7) continue;
      const double lateral = std::abs((edge.ax + vx * u - x) * nx + (edge.ay + vy * u - y) * ny);
      if (lateral > limit || lateral > best + tolerance) continue;
      if (lateral + tolerance < best) hits.clear();
      best = std::min(best, lateral);
      hits.push_back(edge.id);
    }
  };
  visit(visit, 0);
  std::sort(hits.begin(), hits.end());
  return static_cast<int>(hits.size());
}
int bvh_crosses_roads(void *pointer, const double *ring, int count,
                      const double *radii, double maxRadius, double extra) {
  try {
    auto *p = static_cast<Index *>(pointer);
    if (!p || !ring || count < 2)
      return 0;
    double x = INFINITY, y = INFINITY, x2 = -INFINITY, y2 = -INFINITY;
    for (int i = 0; i < count; i++) {
      x = std::min(x, ring[i * 2]);
      y = std::min(y, ring[i * 2 + 1]);
      x2 = std::max(x2, ring[i * 2]);
      y2 = std::max(y2, ring[i * 2 + 1]);
    }
    const double padding = std::max(0.0, maxRadius + extra);
    const auto inside = [&](double qx, double qy) {
      bool result = false;
      for (int i = 0, j = count - 1; i < count; j = i++) {
        const double ax = ring[i * 2], ay = ring[i * 2 + 1], bx = ring[j * 2],
                     by = ring[j * 2 + 1];
        if ((ay > qy) != (by > qy) &&
            qx <
                (bx - ax) * (qy - ay) / ((by - ay) == 0 ? 1e-12 : by - ay) + ax)
          result = !result;
      }
      return result;
    };
    const auto distance = [](double qx, double qy, double ax, double ay,
                             double bx, double by) {
      const double dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy,
                   t = l < 1e-10
                           ? 0
                           : std::max(0.0, std::min(1.0, ((qx - ax) * dx +
                                                          (qy - ay) * dy) /
                                                             l));
      return std::hypot(qx - (ax + t * dx), qy - (ay + t * dy));
    };
    const auto orient = [](double ax, double ay, double bx, double by,
                           double cx, double cy) {
      return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    };
    const auto opposite = [](double a, double b) {
      return (a > 1e-7 && b < -1e-7) || (a < -1e-7 && b > 1e-7);
    };
    std::vector<int> stack{0};
    while (!stack.empty()) {
      const auto &n = p->nodes[stack.back()];
      stack.pop_back();
      if (!box(n.x, n.y, n.x2, n.y2, x - padding, y - padding, x2 + padding,
               y2 + padding))
        continue;
      if (n.left >= 0) {
        stack.push_back(n.left);
        stack.push_back(n.right);
        continue;
      }
      for (int k = n.start; k < n.end; k++) {
        const auto &e = p->edges[k];
        const double r = std::max(0.0, radii[e.id] + extra);
        if (!box(e.x, e.y, e.x2, e.y2, x - r, y - r, x2 + r, y2 + r))
          continue;
        if (inside(e.ax, e.ay) || inside(e.bx, e.by))
          return 1;
        for (int i = 0; i < count; i++) {
          const int j = (i + 1) % count;
          const double ax = ring[i * 2], ay = ring[i * 2 + 1], bx = ring[j * 2],
                       by = ring[j * 2 + 1];
          if (opposite(orient(e.ax, e.ay, e.bx, e.by, ax, ay),
                       orient(e.ax, e.ay, e.bx, e.by, bx, by)) &&
              opposite(orient(ax, ay, bx, by, e.ax, e.ay),
                       orient(ax, ay, bx, by, e.bx, e.by)))
            return 1;
          if (r > 0 &&
              std::min({distance(ax, ay, e.ax, e.ay, e.bx, e.by),
                        distance(bx, by, e.ax, e.ay, e.bx, e.by),
                        distance(e.ax, e.ay, ax, ay, bx, by),
                        distance(e.bx, e.by, ax, ay, bx, by)}) < r - 1e-7)
            return 1;
        }
      }
    }
    return 0;
  } catch (...) {
    return -1;
  }
}
int bvh_contains(void *pointer, double x, double y, double tolerance,
                 int boundary) {
  try {
    auto *p = static_cast<Index *>(pointer);
    if (!p)
      return 0;
    bool inside = false;
    std::vector<int> stack{0};
    while (!stack.empty()) {
      const auto &n = p->nodes[stack.back()];
      stack.pop_back();
      const bool near =
          boundary && box(n.x, n.y, n.x2, n.y2, x - tolerance, y - tolerance,
                          x + tolerance, y + tolerance);
      const bool ray = n.x2 >= x && n.y <= y && n.y2 >= y;
      if (!near && !ray)
        continue;
      if (n.left >= 0) {
        stack.push_back(n.left);
        stack.push_back(n.right);
        continue;
      }
      for (int i = n.start; i < n.end; i++) {
        const auto &e = p->edges[i];
        if (boundary && box(e.x, e.y, e.x2, e.y2, x - tolerance, y - tolerance,
                            x + tolerance, y + tolerance)) {
          const double dx = e.bx - e.ax, dy = e.by - e.ay,
                       length = dx * dx + dy * dy,
                       t = length
                               ? std::max(0.0, std::min(1.0, ((x - e.ax) * dx +
                                                              (y - e.ay) * dy) /
                                                                 length))
                               : 0;
          if (std::hypot(x - e.ax - t * dx, y - e.ay - t * dy) <= tolerance)
            return 1;
        }
        if ((e.ay > y) != (e.by > y) &&
            x < (e.bx - e.ax) * (y - e.ay) / (e.by - e.ay) + e.ax)
          inside = !inside;
      }
    }
    return inside ? 1 : 0;
  } catch (...) {
    return -1;
  }
}
}
