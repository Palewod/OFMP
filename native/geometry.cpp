#include "geometry.h"
#include "vendor/clipper/clipper.hpp"
#include <cmath>
#include <stdexcept>
#include <vector>

// The wire format carries integer millimetres as exact doubles. No JSON or
// per-vertex language callbacks enter the clipping sweep.
using namespace ClipperLib;
static thread_local std::vector<double> output;
static Paths read_paths(const double *data, int length, int &at) {
  if (at >= length)
    throw std::runtime_error("missing path count");
  int count = static_cast<int>(data[at++]);
  if (count < 0 || count > length)
    throw std::runtime_error("invalid path count");
  Paths paths;
  paths.reserve(count);
  for (int i = 0; i < count; ++i) {
    if (at >= length)
      throw std::runtime_error("missing vertex count");
    int size = static_cast<int>(data[at++]);
    if (size < 0 || size > (length - at) / 2)
      throw std::runtime_error("invalid vertex count");
    Path path;
    path.reserve(size);
    for (int j = 0; j < size; ++j) {
      double x = data[at++], y = data[at++];
      if (!std::isfinite(x) || !std::isfinite(y) ||
          std::abs(x) > 4503599627370495.0 || std::abs(y) > 4503599627370495.0)
        throw std::runtime_error("invalid coordinate");
      path.emplace_back(static_cast<cInt>(x), static_cast<cInt>(y));
    }
    paths.push_back(std::move(path));
  }
  return paths;
}
static int write_paths(const Paths &paths) {
  output.clear();
  size_t size = 1;
  for (const auto &path : paths)
    size += 1 + path.size() * 2;
  output.reserve(size);
  output.push_back(paths.size());
  for (const auto &path : paths) {
    output.push_back(path.size());
    for (const auto &p : path) {
      output.push_back(p.X);
      output.push_back(p.Y);
    }
  }
  return 1;
}
extern "C" {
int clip_paths(const double *data, int length, int operation, int strict) {
  try {
    int at = 0;
    const auto subject = read_paths(data, length, at),
               clips = read_paths(data, length, at);
    if (at != length || operation < 0 || operation > 3)
      return 0;
    Clipper engine;
    engine.StrictlySimple(strict != 0);
    engine.AddPaths(subject, ptSubject, true);
    engine.AddPaths(clips, ptClip, true);
    Paths result;
    if (!engine.Execute(static_cast<ClipType>(operation), result, pftNonZero,
                        pftNonZero))
      return 0;
    return write_paths(result);
  } catch (...) {
    output.clear();
    return 0;
  }
}
int offset_paths(const double *data, int length, double delta, double miter,
                 double arc, int join, int end) {
  try {
    int at = 0;
    const auto paths = read_paths(data, length, at);
    if (at != length || !std::isfinite(delta) || join < 0 || join > 2 ||
        end < 0 || end > 4)
      return 0;
    ClipperOffset engine(miter, arc);
    engine.AddPaths(paths, static_cast<JoinType>(join),
                    static_cast<EndType>(end));
    Paths result;
    engine.Execute(result, delta);
    return write_paths(result);
  } catch (...) {
    output.clear();
    return 0;
  }
}
const double *result_data() { return output.data(); }
int result_size() { return static_cast<int>(output.size()); }
void release_result() { std::vector<double>().swap(output); }
}
