#include "geometry.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>

namespace {
constexpr double pi = 3.14159265358979323846;
struct Pose {
  double x = 0, y = 0, a = 0;
};
struct Piece {
  Pose p;
  double length, k0, k1;
};
struct State {
  double k, length, floor;
};
struct Observation {
  double x, y, weight;
};
struct Bend {
  double ax, ay, bx, by, angle, height;
};
struct Definition {
  double sign, floor, minimumK;
  bool zero = false;
};
struct Evaluation {
  bool valid = false;
  double cost = 0;
  std::vector<double> errors, matches;
};
thread_local std::vector<double> output;
double clamp(double v, double a, double b) {
  return std::max(a, std::min(b, v));
}
double wrap(double a) { return std::atan2(std::sin(a), std::cos(a)); }
Pose advance(Pose p, double length, double k0, double k1) {
  if (length < 1e-10)
    return p;
  if (std::abs(k1 - k0) < 1e-15) {
    if (std::abs(k0) < 1e-14) {
      p.x += length * std::cos(p.a);
      p.y += length * std::sin(p.a);
    } else {
      const double a = p.a + length * k0;
      p.x += (std::sin(a) - std::sin(p.a)) / k0;
      p.y += (std::cos(p.a) - std::cos(a)) / k0;
    }
    p.a += length * k0;
    return p;
  }
  // Eight-point Gauss-Legendre integration, subdivided by phase rather than
  // platform-dependent tolerances. The stored curve remains an Euler spiral.
  constexpr double x[] = {.1834346424956498, .5255324099163290,
                          .7966664774136267, .9602898564975363};
  constexpr double w[] = {.3626837833783620, .3137066458778873,
                          .2223810344533745, .1012285362903763};
  const int count =
      std::max(1, static_cast<int>(std::ceil(
                      length * std::max(std::abs(k0), std::abs(k1)) / 1.5)));
  const double rate = (k1 - k0) / length, half = length / count / 2,
               start = p.a;
  for (int j = 0; j < count; j++)
    for (int i = 0; i < 4; i++)
      for (int side : {-1, 1}) {
        const double s = (j + .5) * length / count + side * half * x[i],
                     a = start + k0 * s + .5 * rate * s * s;
        p.x += half * w[i] * std::cos(a);
        p.y += half * w[i] * std::sin(a);
      }
  p.a += length * (k0 + k1) / 2;
  return p;
}
struct Problem {
  double radius, rate, length, dx, dy, scale, error, startAngle, endAngle,
      pinStart, pinEnd, noise, maximumTurn;
  int flags, primary, iterations;
  bool ordered;
  std::vector<Definition> definitions;
  std::vector<Observation> observations;
  std::vector<Bend> bends;
  std::vector<Piece> pieces;
  std::vector<Pose> samples;
  std::vector<double> fractions;
  std::vector<double> previous, current;
  std::vector<uint16_t> links;
  int evaluations = 0;
  bool build(const std::vector<double> &values) {
    std::vector<State> states;
    size_t at = 0;
    double transitions = 0;
    for (size_t i = 0; i < definitions.size(); i++) {
      const auto d = definitions[i];
      double k =
          d.sign ? d.sign * clamp(values[at++], d.minimumK, 1) / radius : 0;
      if (i == 0 && pinStart)
        k = pinStart;
      if (i + 1 == definitions.size() && pinEnd)
        k = pinEnd;
      const double free =
          d.zero ? (at++, 0.) : std::max(0., values[at++]) * length;
      if (!states.empty())
        transitions += std::abs(k - states.back().k) / rate;
      states.push_back({k, free, d.floor});
    }
    if (transitions > length * 3)
      return false;
    auto endpoint = [&](double factor) {
      Pose pose;
      double total = 0;
      for (size_t i = 0; i < states.size(); i++) {
        const auto s = states[i];
        if (i) {
          const double l = std::abs(s.k - states[i - 1].k) / rate;
          pose = advance(pose, l, states[i - 1].k, s.k);
          total += l;
        }
        const double l = s.floor + s.length * factor;
        pose = advance(pose, l, s.k, s.k);
        total += l;
      }
      return std::make_pair(pose, total);
    };
    const double chord = std::hypot(dx, dy);
    double t = 1;
    bool solved = false;
    for (int i = 0; i < 14; i++) {
      const auto a = endpoint(t);
      const double f = std::hypot(a.first.x, a.first.y) - chord;
      if (std::abs(f) < 1e-7) {
        solved = true;
        break;
      }
      const auto b = endpoint(t + 1e-5);
      const double derivative = (std::hypot(b.first.x, b.first.y) -
                                 std::hypot(a.first.x, a.first.y)) /
                                1e-5;
      if (std::abs(derivative) < 1e-10)
        break;
      t -= clamp(f / derivative, -.3, .3);
      if (t < 0 || t > 8)
        break;
    }
    if (!solved) {
      double lo = 0, hi = 1;
      auto a = endpoint(lo), b = endpoint(hi);
      if (std::hypot(a.first.x, a.first.y) > chord)
        return false;
      for (int i = 0; i < 7 && std::hypot(b.first.x, b.first.y) < chord; i++) {
        hi *= 1.5;
        b = endpoint(hi);
      }
      if (std::hypot(b.first.x, b.first.y) < chord)
        return false;
      for (int i = 0; i < 38; i++) {
        t = (lo + hi) / 2;
        const auto p = endpoint(t);
        if (std::hypot(p.first.x, p.first.y) > chord)
          hi = t;
        else
          lo = t;
      }
      t = (lo + hi) / 2;
    }
    const auto local = endpoint(t);
    if (local.second > length * 1.4 || !std::isfinite(local.second))
      return false;
    double totalTurn = 0;
    for (size_t i = 0; i < states.size(); i++) {
      const double phase =
          std::abs(states[i].k) * (states[i].floor + states[i].length * t);
      if (phase > pi * 1.8)
        return false;
      totalTurn += phase;
      if (i) {
        const double a = states[i - 1].k, b = states[i].k;
        totalTurn += a * b < 0 ? (a * a + b * b) / (2 * rate)
                               : std::abs(a + b) * std::abs(a - b) / (2 * rate);
      }
    }
    if (totalTurn > maximumTurn)
      return false;
    Pose pose;
    pose.a = std::atan2(dy, dx) - std::atan2(local.first.y, local.first.x);
    pieces.clear();
    auto append = [&](double l, double k0, double k1) {
      if (l < 1e-8)
        return;
      pieces.push_back({pose, l, k0, k1});
      pose = advance(pose, l, k0, k1);
    };
    for (size_t i = 0; i < states.size(); i++) {
      const auto s = states[i];
      if (i)
        append(std::abs(s.k - states[i - 1].k) / rate, states[i - 1].k, s.k);
      append(s.floor + s.length * t, s.k, s.k);
    }
    if (pieces.empty())
      return false;
    samples.clear();
    samples.push_back(pieces.front().p);
    fractions.clear();
    fractions.push_back(0);
    double station = 0;
    for (const auto &p : pieces) {
      const double k = std::max(std::abs(p.k0), std::abs(p.k1)),
                   step = k > 1e-14 ? std::sqrt(8 * std::max(.002, error) / k)
                                    : p.length;
      const int n = std::max(
          1, static_cast<int>(std::ceil(p.length / std::max(.01, step))));
      if (samples.size() + n > 3000)
        return false;
      for (int j = 1; j <= n; j++) {
        const double s = p.length * j / n;
        samples.push_back(
            advance(p.p, s, p.k0, p.k0 + (p.k1 - p.k0) * s / p.length));
        fractions.push_back((station + s) / local.second);
      }
      station += p.length;
    }
    return true;
  }
  std::pair<double, double> residual(const Observation &q, int j) const {
    const Pose a = samples[j], b = samples[j + 1];
    const double x = b.x - a.x, y = b.y - a.y,
                 t = clamp(((q.x - a.x) * x + (q.y - a.y) * y) /
                               (x * x + y * y + 1e-30),
                           0, 1);
    double ex = a.x + t * x - q.x, ey = a.y + t * y - q.y;
    const double d = std::hypot(ex, ey),
                 f = d > noise ? (d - noise) / std::max(d, 1e-30) : 0;
    ex *= f / scale;
    ey *= f / scale;
    // A fourth-order positional loss protects small but explicit mature bends
    // from being traded against kilometres of already well-fitted straight.
    const double weight = q.weight * std::sqrt(1 + ex * ex + ey * ey);
    return {ex * weight, ey * weight};
  }
  Evaluation evaluate(const std::vector<double> &values, double tangentWeight,
                      const std::vector<double> *reference = nullptr) {
    evaluations++;
    Evaluation result;
    if (!build(values))
      return result;
    const int m = static_cast<int>(samples.size()) - 1;
    result.matches.resize(observations.size());
    auto group = [&](int first, int last) {
      if (first == last)
        return;
      const int n = last - first;
      if (reference && reference->size() == observations.size()) {
        // Finite differences perturb one parameter by a tiny amount. Reuse the
        // current ordered correspondence and search its neighbouring stations;
        // full trial steps still recompute the global monotone correspondence.
        for (int i = first; i < last; i++) {
          const double f = (*reference)[i];
          const int lo = std::max(
                        0, static_cast<int>(std::lower_bound(fractions.begin(),
                                                             fractions.end(),
                                                             f - .002) -
                                            fractions.begin()) -
                               2),
                    hi = std::min(
                        m, static_cast<int>(std::upper_bound(fractions.begin(),
                                                             fractions.end(),
                                                             f + .002) -
                                            fractions.begin()) +
                               1);
          double best = std::numeric_limits<double>::infinity();
          int at = lo;
          std::pair<double, double> error;
          for (int j = lo; j < hi; j++) {
            const auto e = residual(observations[i], j);
            const double d = e.first * e.first + e.second * e.second;
            if (d < best) {
              best = d;
              at = j;
              error = e;
            }
          }
          result.errors.push_back(error.first);
          result.errors.push_back(error.second);
          result.matches[i] = (fractions[at] + fractions[at + 1]) / 2;
        }
      } else if (ordered && n > 6) {
        previous.assign(m, 0);
        current.resize(m);
        links.resize(n * m);
        for (int i = 0; i < n; i++) {
          double best = std::numeric_limits<double>::infinity();
          int index = 0;
          for (int j = 0; j < m; j++) {
            if (previous[j] < best) {
              best = previous[j];
              index = j;
            }
            const auto e = residual(observations[first + i], j);
            current[j] = best + e.first * e.first + e.second * e.second;
            links[i * m + j] = static_cast<uint16_t>(index);
          }
          previous.swap(current);
        }
        int index = static_cast<int>(
            std::min_element(previous.begin(), previous.end()) -
            previous.begin());
        std::vector<int> matches(n);
        for (int i = n - 1; i >= 0; i--) {
          matches[i] = index;
          index = links[i * m + index];
        }
        for (int i = 0; i < n; i++) {
          const auto e = residual(observations[first + i], matches[i]);
          result.errors.push_back(e.first);
          result.errors.push_back(e.second);
          result.matches[first + i] =
              (fractions[matches[i]] + fractions[matches[i] + 1]) / 2;
        }
      } else {
        int begin = 0;
        for (int i = first; i < last; i++) {
          double best = std::numeric_limits<double>::infinity();
          int at = begin;
          std::pair<double, double> e;
          for (int j = begin; j < m; j++) {
            const auto next = residual(observations[i], j);
            const double d =
                next.first * next.first + next.second * next.second;
            if (d < best) {
              best = d;
              at = j;
              e = next;
            }
          }
          begin = at;
          result.errors.push_back(e.first);
          result.errors.push_back(e.second);
          result.matches[i] = (fractions[at] + fractions[at + 1]) / 2;
        }
      }
    };
    group(0, primary);
    group(primary, static_cast<int>(observations.size()));
    auto headingAt = [&](double x, double y) {
      double best = std::numeric_limits<double>::infinity(), heading = 0;
      for (int j = 0; j < m; j++) {
        const Pose a = samples[j], b = samples[j + 1];
        const double dx = b.x - a.x, dy = b.y - a.y,
                     t = clamp(((x - a.x) * dx + (y - a.y) * dy) /
                                   (dx * dx + dy * dy + 1e-30),
                               0, 1),
                     d = std::hypot(a.x + t * dx - x, a.y + t * dy - y);
        if (d < best) {
          best = d;
          heading = a.a + t * (b.a - a.a);
        }
      }
      return heading;
    };
    for (const Bend &b : bends) {
      const double sign = b.angle > 0 ? 1 : -1,
                   turn =
                       (headingAt(b.bx, b.by) - headingAt(b.ax, b.ay)) * sign;
      result.errors.push_back(std::max(0., std::abs(b.angle) * .72 - turn) *
                              std::max(1., b.height / scale) * 4);
    }
    if (flags & 1)
      result.errors.push_back(wrap(pieces.front().p.a - startAngle) *
                              tangentWeight);
    if (flags & 2) {
      const auto p = pieces.back();
      result.errors.push_back(
          wrap(p.p.a + p.length * (p.k0 + p.k1) / 2 - endAngle) *
          tangentWeight);
    }
    for (double e : result.errors)
      result.cost += e * e;
    result.valid = std::isfinite(result.cost);
    return result;
  }
};
bool solve(std::vector<double> matrix, std::vector<double> rhs,
           std::vector<double> &out) {
  const int n = static_cast<int>(rhs.size());
  for (int c = 0; c < n; c++) {
    int pivot = c;
    for (int r = c + 1; r < n; r++)
      if (std::abs(matrix[r * n + c]) > std::abs(matrix[pivot * n + c]))
        pivot = r;
    if (std::abs(matrix[pivot * n + c]) < 1e-15)
      return false;
    if (pivot != c) {
      for (int j = c; j < n; j++)
        std::swap(matrix[pivot * n + j], matrix[c * n + j]);
      std::swap(rhs[pivot], rhs[c]);
    }
    const double f = matrix[c * n + c];
    for (int j = c; j < n; j++)
      matrix[c * n + j] /= f;
    rhs[c] /= f;
    for (int r = c + 1; r < n; r++) {
      const double factor = matrix[r * n + c];
      for (int j = c; j < n; j++)
        matrix[r * n + j] -= factor * matrix[c * n + j];
      rhs[r] -= factor * rhs[c];
    }
  }
  out.assign(n, 0);
  for (int r = n - 1; r >= 0; r--) {
    out[r] = rhs[r];
    for (int j = r + 1; j < n; j++)
      out[r] -= matrix[r * n + j] * out[j];
  }
  return true;
}
Evaluation optimize(Problem &p, std::vector<double> &values,
                    double tangentWeight, int iterations) {
  auto current = p.evaluate(values, tangentWeight);
  if (!current.valid)
    return current;
  double damping = .001;
  const int n = static_cast<int>(values.size());
  for (int iteration = 0; iteration < iterations; iteration++) {
    const int rows = static_cast<int>(current.errors.size());
    std::vector<double> jac(n * rows, 0), normal(n * n, 0), rhs(n, 0), delta;
    for (int i = 0; i < n; i++) {
      double step = .0001 * std::max(.01, std::abs(values[i]));
      auto trial = values;
      trial[i] += step;
      auto next = p.evaluate(trial, tangentWeight, &current.matches);
      if (!next.valid) {
        trial[i] = values[i] - step;
        next = p.evaluate(trial, tangentWeight, &current.matches);
        step = -step;
      }
      if (next.valid)
        for (int r = 0; r < rows; r++)
          jac[i * rows + r] = (next.errors[r] - current.errors[r]) / step;
    }
    for (int i = 0; i < n; i++) {
      for (int r = 0; r < rows; r++)
        rhs[i] -= jac[i * rows + r] * current.errors[r];
      for (int j = 0; j <= i; j++) {
        double value = 0;
        for (int r = 0; r < rows; r++)
          value += jac[i * rows + r] * jac[j * rows + r];
        normal[i * n + j] = normal[j * n + i] = value;
      }
      normal[i * n + i] += damping * (1 + normal[i * n + i]);
    }
    if (!solve(normal, rhs, delta))
      break;
    bool accepted = false;
    for (double f : {1., .5, .2}) {
      auto trial = values;
      for (int i = 0; i < n; i++)
        trial[i] = clamp(values[i] + f * delta[i], 0, 4);
      auto next = p.evaluate(trial, tangentWeight);
      if (next.valid && next.cost < current.cost - 1e-8) {
        values.swap(trial);
        current = std::move(next);
        damping = std::max(1e-7, damping * .4);
        accepted = true;
        break;
      }
    }
    if (!accepted)
      damping *= 10;
    if (damping > 1e10)
      break;
  }
  return current;
}
} // namespace

// Header: radius, q, source length, end dx/dy, loss scale, sampling error,
// start/end tangent, flags, pinned start/end curvature, primary count,
// ordered correspondence, max iterations, positional noise floor.
// Then: freeze zero-length tangents, screening mode, restart count, bend count.
// States use sign/floor/minimum normalized curvature; bends follow the point
// buffer as start/end coordinates, signed angle and height (six doubles).
extern "C" int railway_optimize(const double *header, const double *definitions,
                                int state_count, const double *observations,
                                int point_count, const double *seed,
                                int value_count) {
  output.clear();
  if (!header || !definitions || !observations || !seed || state_count < 1 ||
      state_count > 160 || point_count < 2 || point_count > 4096 ||
      value_count < 1 || value_count > 400)
    return 0;
  try {
    Problem p;
    p.radius = header[0];
    p.rate = header[1];
    p.length = header[2];
    p.dx = header[3];
    p.dy = header[4];
    p.scale = header[5];
    p.error = header[6];
    p.startAngle = header[7];
    p.endAngle = header[8];
    p.flags = static_cast<int>(header[9]);
    p.pinStart = header[10];
    p.pinEnd = header[11];
    p.primary = static_cast<int>(header[12]);
    p.ordered = header[13] != 0;
    p.iterations = std::min(60, std::max(1, static_cast<int>(header[14])));
    p.noise = std::max(0., header[15]);
    if (!(p.radius >= 5 && p.radius <= 1e7 && p.rate >= 1e-12 && p.rate <= .1 &&
          p.length > .01 && p.length < 1e11 && p.scale > 0 && p.error > 0) ||
        p.primary < 0 || p.primary > point_count)
      return 0;
    for (int i = 0; i < 21; i++)
      if (!std::isfinite(header[i]))
        return 0;
    p.maximumTurn = header[20];
    if (p.maximumTurn <= 0)
      return 0;
    for (int i = 0; i < value_count; i++)
      if (!std::isfinite(seed[i]))
        return 0;
    int required = 0;
    for (int i = 0; i < state_count; i++) {
      const double sign = definitions[i * 3], floor = definitions[i * 3 + 1],
                   minimumK = definitions[i * 3 + 2];
      if (!std::isfinite(sign) || !(floor >= 0) || !std::isfinite(floor) ||
          !(minimumK > 0 && minimumK <= 1))
        return 0;
      const int lengthIndex = required + (sign ? 1 : 0);
      if (lengthIndex >= value_count)
        return 0;
      p.definitions.push_back(
          {sign, floor, minimumK,
           header[16] != 0 && sign == 0 && seed[lengthIndex] <= 1e-12});
      required += sign ? 2 : 1;
    }
    if (required != value_count)
      return 0;
    for (int i = 0; i < point_count; i++) {
      Observation q{observations[i * 3], observations[i * 3 + 1],
                    observations[i * 3 + 2]};
      if (!std::isfinite(q.x) || !std::isfinite(q.y) || !(q.weight >= 0) ||
          !std::isfinite(q.weight))
        return 0;
      p.observations.push_back(q);
    }
    const int bendCount = static_cast<int>(header[19]);
    if (bendCount < 0 || bendCount > 200)
      return 0;
    const double *bendData = observations + point_count * 3;
    for (int i = 0; i < bendCount; i++) {
      const double *b = bendData + i * 6;
      for (int j = 0; j < 6; j++)
        if (!std::isfinite(b[j]))
          return 0;
      p.bends.push_back({b[0], b[1], b[2], b[3], b[4], b[5]});
    }
    const bool coarse = header[17] != 0;
    const int attempts =
        coarse ? 1 : std::max(1, std::min(3, static_cast<int>(header[18])));
    if (coarse)
      p.error = std::max(.8, p.error);
    std::vector<double> bestValues;
    Evaluation best;
    for (int attempt = 0; attempt < attempts; attempt++) {
      std::vector<double> values(seed, seed + value_count);
      int at = 0;
      for (int i = 0; i < state_count; i++) {
        if (p.definitions[i].sign) {
          values[at] *= attempt == 1 ? .85 : attempt == 2 ? 1.15 : 1;
          at++;
        }
        if (at < value_count && attempt)
          values[at] *= 1 + (attempt == 1 ? -.12 : .12) * std::sin(i * 2.17);
        at++;
      }
      for (int retry = 0; retry < 6 && !p.build(values); retry++) {
        int j = 0;
        for (const auto &d : p.definitions) {
          if (d.sign)
            values[j++] *= .7;
          j++;
        }
      }
      Evaluation fitted;
      if (coarse)
        fitted = optimize(p, values, 10, std::min(8, p.iterations));
      else {
        if (p.flags) {
          fitted = optimize(p, values, 10, 12);
          if (fitted.valid)
            fitted = optimize(p, values, 300, 10);
        }
        if (!p.flags || fitted.valid)
          fitted = optimize(p, values, 1000000, p.iterations);
      }
      if (fitted.valid && (!best.valid || fitted.cost < best.cost)) {
        best = std::move(fitted);
        bestValues = values;
      }
      if (best.valid && best.cost < 1e-7)
        break;
    }
    if (!best.valid)
      return 0;
    output = {best.cost, static_cast<double>(p.evaluations),
              static_cast<double>(bestValues.size())};
    output.insert(output.end(), bestValues.begin(), bestValues.end());
    return 1;
  } catch (...) {
    output.clear();
    return 0;
  }
}
extern "C" const double *railway_result_data() {
  return output.empty() ? nullptr : output.data();
}
extern "C" int railway_result_size() { return static_cast<int>(output.size()); }
extern "C" void railway_release_result() { std::vector<double>().swap(output); }
