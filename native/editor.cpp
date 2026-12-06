#include "geometry.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace {
struct Point {
  double x, y;
};

struct Bounds {
  double x = std::numeric_limits<double>::infinity();
  double y = x;
  double x2 = -x;
  double y2 = -x;

  void include(const Bounds &other) {
    x = std::min(x, other.x);
    y = std::min(y, other.y);
    x2 = std::max(x2, other.x2);
    y2 = std::max(y2, other.y2);
  }

  double distance(Point point) const {
    return std::hypot(std::max({x - point.x, 0.0, point.x - x2}),
                      std::max({y - point.y, 0.0, point.y - y2}));
  }
};

struct Node {
  int start, end, left = -1, right = -1;
  Bounds bounds;
};

struct PathWindow {
  std::vector<Point> points;
  std::vector<Node> nodes;
  int count;

  PathWindow(const double *xy, int size, bool closed) : count(size) {
    points.reserve(size + closed);
    for (int i = 0; i < size; ++i)
      points.push_back({xy[2 * i], xy[2 * i + 1]});
    if (closed)
      points.push_back(points.front());
    build(0, count);
  }

  int build(int start, int end) {
    Node node{start, end, -1, -1, {}};
    const int index = nodes.size();
    nodes.push_back(node);
    if (end - start > 64) {
      const int mid = start + (end - start) / 2;
      node.left = build(start, mid);
      node.right = build(mid, end);
      node.bounds.include(nodes[node.left].bounds);
      node.bounds.include(nodes[node.right].bounds);
    } else {
      const int stop = std::min(end + 1, static_cast<int>(points.size()));
      for (int i = start; i < stop; ++i) {
        const auto &p = points[i];
        node.bounds.include({p.x, p.y, p.x, p.y});
      }
    }
    nodes[index] = node;
    return index;
  }

  int nearest(int index, Point cursor, double &best, int match) const {
    const auto &node = nodes[index];
    if (best == 0 || node.bounds.distance(cursor) > best)
      return match;
    if (node.left >= 0) {
      const bool left_first = nodes[node.left].bounds.distance(cursor) <
                              nodes[node.right].bounds.distance(cursor);
      match = nearest(left_first ? node.left : node.right, cursor, best, match);
      return nearest(left_first ? node.right : node.left, cursor, best, match);
    }
    const int stop = std::min(node.end, static_cast<int>(points.size()) - 1);
    for (int i = node.start; i < stop; ++i) {
      const auto &a = points[i];
      const auto &b = points[i + 1];
      const double dx = b.x - a.x, dy = b.y - a.y;
      const double squared = dx * dx + dy * dy;
      const double t = squared == 0 ? 0 : std::clamp(
          ((cursor.x - a.x) * dx + (cursor.y - a.y) * dy) / squared, 0.0, 1.0);
      const double distance = std::hypot(cursor.x - (a.x + t * dx),
                                         cursor.y - (a.y + t * dy));
      if (distance < best) {
        best = distance;
        match = i;
      }
    }
    return match;
  }
};
} // namespace

extern "C" {
void transform_points(const double *source, double *output, int count,
                      double bx, double by, double ax, double ay, double m00,
                      double m01, double m10, double m11) {
  for (int i = 0; i < count; ++i) {
    const double dx = source[2 * i] - bx;
    const double dy = source[2 * i + 1] - by;
    output[2 * i] = ax + m00 * dx + m01 * dy;
    output[2 * i + 1] = ay + m10 * dx + m11 * dy;
  }
}

void *path_window_create(const double *xy, int count, int closed) {
  if (!xy || count < 2)
    return nullptr;
  try {
    return new PathWindow(xy, count, closed != 0);
  } catch (...) {
    return nullptr;
  }
}

void path_window_free(void *window) { delete static_cast<PathWindow *>(window); }

int path_window_nearest(void *window, double x, double y) {
  double distance = std::numeric_limits<double>::infinity();
  return static_cast<PathWindow *>(window)->nearest(0, {x, y}, distance, -1);
}
}
