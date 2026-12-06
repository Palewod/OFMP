#include "geometry.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace {
struct Pose {
  double x, y, angle;
};

// Match the editor's quadrature, residuals, constraints and iteration order.
// This accelerates the existing fit without choosing another railway shape.
Pose stationAdvance(Pose pose, double length, double k0, double k1) {
  if (!(length > 1e-10))
    return pose;
  if (std::abs(k1 - k0) <= 1e-15) {
    if (std::abs(k0) < 1e-14) {
      pose.x += length * std::cos(pose.angle);
      pose.y += length * std::sin(pose.angle);
    } else {
      const double angle = pose.angle + length * k0;
      pose.x += (std::sin(angle) - std::sin(pose.angle)) / k0;
      pose.y += (std::cos(pose.angle) - std::cos(angle)) / k0;
    }
    pose.angle += length * k0;
    return pose;
  }
  constexpr double nodes[] = {-.9602898564975363, -.7966664774136267,
                              -.525532409916329, -.1834346424956498,
                              .1834346424956498, .525532409916329,
                              .7966664774136267, .9602898564975363};
  constexpr double weights[] = {.1012285362903763, .2223810344533745,
                                .3137066458778873, .362683783378362,
                                .362683783378362, .3137066458778873,
                                .2223810344533745, .1012285362903763};
  constexpr double pi = 3.14159265358979323846;
  const int count = std::max(1, static_cast<int>(std::ceil(
      length * std::max(std::abs(k0), std::abs(k1)) / pi)));
  for (int segment = 0; segment < count; segment++) {
    const double from = length * segment / count;
    const double to = length * (segment + 1) / count;
    for (int i = 0; i < 8; i++) {
      const double s = from + (nodes[i] + 1) * (to - from) / 2;
      const double angle = pose.angle + k0 * s +
                           (k1 - k0) * s * s / (2 * length);
      pose.x += weights[i] * (to - from) * std::cos(angle) / 2;
      pose.y += weights[i] * (to - from) * std::sin(angle) / 2;
    }
  }
  pose.angle += length * (k0 + k1) / 2;
  return pose;
}

} // namespace

namespace {
struct BowPiece {
  double x, y, heading, length, k0, k1, station;
};
struct HalfBow {
  std::array<BowPiece, 5> pieces;
  int count = 0;
  double length = 0, x = 0, y = 0;
  bool valid = false;
};

HalfBow halfModel(double kp, double kn, double arc, double rate) {
  const double turn = (kp * kp - kn * kn) / rate + kp * arc;
  const double negative = turn / kn;
  if (negative < 0 || kp * kp / rate + kp * arc > 1.3)
    return {};
  HalfBow model;
  Pose pose{0, 0, 0};
  const double definitions[][3] = {{kp / rate, 0, kp}, {arc, kp, kp},
      {(kp + kn) / rate, kp, -kn}, {negative, -kn, -kn}, {kn / rate, -kn, 0}};
  for (const auto &part : definitions) {
    const double length = part[0], k0 = part[1], k1 = part[2];
    if (length < 1e-9)
      continue;
    model.pieces[model.count++] = {pose.x, pose.y, pose.angle, length, k0, k1, model.length};
    pose = stationAdvance(pose, length, k0, k1);
    model.length += length;
  }
  model.x = pose.x;
  model.y = pose.y;
  model.valid = true;
  return model;
}

HalfBow halfBow(double kn, double height, double maximum, double rate) {
  double low = kn * (1 + 1e-10), high = maximum;
  if (low < high) {
    high = std::min(high, std::sqrt(rate * 1.29));
    const auto atHigh = halfModel(high, kn, 0, rate);
    const auto atLow = halfModel(low, kn, 0, rate);
    if (atLow.valid && atLow.y > height + 1e-7)
      return {};
    if (atHigh.valid && atHigh.y >= height) {
      for (int i = 0; i < 29; i++) {
        const double k = (low + high) / 2;
        const auto model = halfModel(k, kn, 0, rate);
        if (model.valid && model.y >= height) high = k;
        else low = k;
      }
      return halfModel((low + high) / 2, kn, 0, rate);
    }
  }
  const double kp = maximum;
  low = std::max(0.0, (kn * kn - kp * kp) / (rate * kp)) + 1e-7;
  high = (1.29 - kp * kp / rate) / kp;
  if (high <= low) return {};
  const auto minimum = halfModel(kp, kn, low, rate);
  const auto largest = halfModel(kp, kn, high, rate);
  if (!minimum.valid || !largest.valid || minimum.y > height || largest.y < height)
    return {};
  for (int i = 0; i < 29; i++) {
    const double arc = (low + high) / 2;
    if (halfModel(kp, kn, arc, rate).y >= height) high = arc;
    else low = arc;
  }
  return halfModel(kp, kn, (low + high) / 2, rate);
}

double bowValue(const HalfBow &model, double x) {
  if (x <= model.pieces[0].x) return model.pieces[0].y;
  const BowPiece *piece = &model.pieces[model.count - 1];
  for (int i = 0; i < model.count; i++) {
    const auto &p = model.pieces[i];
    const auto end = stationAdvance({p.x, p.y, p.heading}, p.length, p.k0, p.k1);
    if (x <= end.x + 1e-8) { piece = &p; break; }
  }
  const auto &p = *piece;
  const auto end = stationAdvance({p.x, p.y, p.heading}, p.length, p.k0, p.k1);
  if (x >= end.x) return end.y;
  double s = std::clamp((x - p.x) / (end.x - p.x == 0 ? 1 : end.x - p.x) * p.length, 0.0, p.length);
  for (int i = 0; i < 7; i++) {
    const auto pose = stationAdvance({p.x, p.y, p.heading}, s, p.k0, p.k0 + (p.k1 - p.k0) * s / p.length);
    const double cosine = std::cos(pose.angle);
    s = std::clamp(s - (pose.x - x) / (cosine == 0 ? 1 : cosine), 0.0, p.length);
  }
  return stationAdvance({p.x, p.y, p.heading}, s, p.k0, p.k0 + (p.k1 - p.k0) * s / p.length).y;
}
} // namespace

// The same logarithmic brackets, bisection counts and acceptance thresholds
// as fish-bow.js. A zero result leaves its existing Euler-S fallback in JS.
extern "C" int station_narrowing(double span, double value, double height,
                                  double radius, double rate, double *output) {
  struct Candidate { HalfBow model; double kn = 0, error = 0; } previous, best;
  const double maximum = 1 / radius;
  const auto evaluate = [&](double kn) {
    const auto model = halfBow(kn, height, maximum, rate);
    return Candidate{model, kn, model.valid ? (model.x > span ? bowValue(model, model.x - span) : 0) - value : 0};
  };
  HalfBow selected;
  for (int i = 0; i <= 36; i++) {
    auto candidate = evaluate(maximum * std::exp((i / 36.0 - 1) * 12));
    if (!candidate.model.valid) continue;
    if (!best.model.valid || std::abs(candidate.error) < std::abs(best.error)) best = candidate;
    if (previous.model.valid && previous.error * candidate.error <= 0) {
      auto low = previous, high = candidate;
      for (int j = 0; j < 26; j++) {
        auto middle = evaluate((low.kn + high.kn) / 2);
        if (!middle.model.valid) break;
        if (middle.error * low.error <= 0) high = middle;
        else low = middle;
      }
      selected = std::abs(low.error) < std::abs(high.error) ? low.model : high.model;
      break;
    }
    previous = candidate;
  }
  if (!selected.valid && best.model.valid && std::abs(best.error) < .015) selected = best.model;
  if (!selected.valid) return 0;
  output[0] = selected.length; output[1] = selected.x; output[2] = selected.y;
  for (int i = 0; i < selected.count; i++) {
    const auto &p = selected.pieces[i];
    const double fields[] = {p.x, p.y, p.heading, p.length, p.k0, p.k1, p.station};
    std::copy(fields, fields + 7, output + 3 + i * 7);
  }
  return selected.count;
}

namespace {
double wrap(double angle) {
  return std::atan2(std::sin(angle), std::cos(angle));
}

bool solve(std::vector<std::vector<double>> matrix, std::vector<double> rhs,
           std::vector<double> &result) {
  const int count = static_cast<int>(rhs.size());
  for (int i = 0; i < count; i++)
    matrix[i].push_back(rhs[i]);
  for (int column = 0; column < count; column++) {
    int pivot = column;
    for (int row = column + 1; row < count; row++)
      if (std::abs(matrix[row][column]) > std::abs(matrix[pivot][column]))
        pivot = row;
    if (std::abs(matrix[pivot][column]) < 1e-12)
      return false;
    std::swap(matrix[column], matrix[pivot]);
    const double divisor = matrix[column][column];
    for (int j = column; j <= count; j++)
      matrix[column][j] /= divisor;
    for (int row = column + 1; row < count; row++) {
      const double factor = matrix[row][column];
      for (int j = column; j <= count; j++)
        matrix[row][j] -= factor * matrix[column][j];
    }
  }
  result.assign(count, 0);
  for (int row = count - 1; row >= 0; row--) {
    result[row] = matrix[row][count];
    for (int j = row + 1; j < count; j++)
      result[row] -= matrix[row][j] * result[j];
  }
  return true;
}

struct StationFit {
  int segments, count;
  double limit, rate, smoothness, startAngle, endAngle;
  bool pinStart, pinEnd, bounded;
  const double *curvature, *lengths, *targets;

  std::vector<double> constrain(std::vector<double> values) const {
    if (!bounded)
      return values;
    std::vector<double> ks(values.begin() + 1, values.end() - 1);
    for (double &k : ks)
      k = std::clamp(k / 100, -limit, limit);
    for (int i = 1; i <= segments; i++) {
      const double reach = rate * lengths[i - 1] * values.back();
      ks[i] = std::clamp(ks[i], ks[i - 1] - reach, ks[i - 1] + reach);
    }
    for (int i = 0; i <= segments; i++)
      values[i + 1] = ks[i] * 100;
    return values;
  }

  std::vector<double> evaluate(const std::vector<double> &values,
                               std::vector<Pose> *capture = nullptr,
                               int from = 0,
                               const std::vector<Pose> *prefix = nullptr,
                               const std::vector<double> *previous = nullptr) const {
    std::vector<double> ks;
    if (!bounded)
      ks.push_back(curvature[0]);
    for (int i = 1; i < count - 1; i++)
      ks.push_back(values[i] / 100);
    if (!bounded)
      ks.push_back(curvature[segments]);
    const double scale = values.back();
    Pose pose{targets[0], targets[1], values[0]};
    std::vector<double> residual;
    residual.reserve(3 * segments + 3);
    if (from && prefix && previous) {
      pose = (*prefix)[from];
      residual.insert(residual.end(), previous->begin(), previous->begin() + 2 * from);
    }
    if (capture) {
      capture->clear();
      capture->push_back(pose);
    }
    for (int i = from; i < segments; i++) {
      pose = stationAdvance(pose, lengths[i] * scale, ks[i], ks[i + 1]);
      if (capture) capture->push_back(pose);
      const double weight = i == segments - 1 ? (!pinEnd && bounded ? 8 : 2000) : 1;
      residual.push_back((pose.x - targets[2 * (i + 1)]) * weight);
      residual.push_back((pose.y - targets[2 * (i + 1) + 1]) * weight);
    }
    residual.push_back(wrap(values[0] - startAngle) * (pinStart ? 2000 : 20));
    residual.push_back(wrap(pose.angle - endAngle) * (pinEnd ? 2000 : 20));
    residual.push_back((scale - 1) * 10);
    for (int i = 1; i < segments; i++)
      residual.push_back((ks[i - 1] - 2 * ks[i] + ks[i + 1]) * smoothness);
    return residual;
  }
};

double cost(const std::vector<double> &errors) {
  double result = 0;
  for (double value : errors)
    result += value * value;
  return result;
}
} // namespace

extern "C" int station_optimize(double *data, int length) {
  if (!data || length < 9)
    return 0;
  const int segments = static_cast<int>(data[0]);
  const int count = static_cast<int>(data[8]);
  if (segments < 1 || segments > 44 || count < 3 || count > 47 ||
      length != 9 + count + 4 * segments + 3)
    return 0;
  try {
    const bool bounded = std::isfinite(data[1]);
    if (count != (bounded ? segments + 3 : segments + 1))
      return 0;
    double *seed = data + 9;
    StationFit fit{segments, count, data[1], data[2], data[3], data[4], data[5],
                   data[6] != 0, data[7] != 0, bounded, seed + count,
                   seed + count + segments + 1, seed + count + 2 * segments + 1};
    std::vector<double> values(seed, seed + count);
    auto errors = fit.evaluate(values);
    double price = cost(errors), damping = 1e-5;
    for (int iteration = 0; iteration < (bounded ? 14 : 6); iteration++) {
      std::vector<Pose> prefix;
      fit.evaluate(values, &prefix);
      std::vector<std::vector<double>> columns;
      for (int i = 0; i < count; i++) {
        auto trial = values;
        const double delta = i == count - 1 ? 1e-6 : 1e-5;
        trial[i] += delta;
        // A curvature perturbation cannot affect the already integrated
        // prefix. Reuse it exactly, rather than evaluating those same
        // quadrature points for every Jacobian column.
        const int from = i == 0 || i == count - 1 ? 0 : std::max(0, i - (bounded ? 2 : 1));
        auto next = fit.evaluate(trial, nullptr, from, &prefix, &errors);
        for (size_t j = 0; j < next.size(); j++)
          next[j] = (next[j] - errors[j]) / delta;
        columns.push_back(std::move(next));
      }
      std::vector<std::vector<double>> normal(count, std::vector<double>(count));
      std::vector<double> rhs(count);
      for (int i = 0; i < count; i++) {
        for (size_t row = 0; row < errors.size(); row++)
          rhs[i] -= columns[i][row] * errors[row];
        for (int j = 0; j <= i; j++) {
          double value = 0;
          for (size_t row = 0; row < errors.size(); row++)
            value += columns[i][row] * columns[j][row];
          normal[i][j] = normal[j][i] = value;
        }
        normal[i][i] += damping;
      }
      std::vector<double> delta;
      if (!solve(std::move(normal), std::move(rhs), delta))
        break;
      bool accepted = false;
      for (double factor : {1., .5, .25, .125}) {
        auto trial = values;
        for (int i = 0; i < count; i++)
          trial[i] += delta[i] * factor;
        if (trial.back() < .98 || trial.back() > 1.04)
          continue;
        trial = fit.constrain(std::move(trial));
        auto next = fit.evaluate(trial);
        const double nextPrice = cost(next);
        if (nextPrice < price) {
          values = std::move(trial);
          errors = std::move(next);
          price = nextPrice;
          accepted = true;
          damping = std::max(1e-9, damping / 3);
          break;
        }
      }
      if (!accepted)
        damping *= 10;
      if (price < .00001)
        break;
    }
    for (double value : values)
      if (!std::isfinite(value))
        return 0;
    std::copy(values.begin(), values.end(), seed);
    return 1;
  } catch (...) {
    return 0;
  }
}
