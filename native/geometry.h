#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
// Coordinates: exact integer millimetres for clipping, original doubles for
// spatial queries. Lengths count doubles, not bytes. Indices are opaque owners.
int clip_paths(const double *data, int length, int operation,
               int strictly_simple);
int offset_paths(const double *data, int length, double delta, double miter,
                 double arc_tolerance, int join_type, int end_type);
const double *result_data(void);
int result_size(void);
void release_result(void);
void *bvh_create(const double *coordinates, int edge_count);
void bvh_free(void *index);
int bvh_query(void *index, double x, double y, double x2, double y2, int mode,
              double dx, double dy, int finite_line);
const uint32_t *bvh_hits(void);
int bvh_nearest(void *index, double x, double y);
int bvh_transverse(void *index, double x, double y, double tx, double ty, double nx, double ny, double limit);
int bvh_contains(void *index, double x, double y, double tolerance,
                 int boundary);
int bvh_crosses_roads(void *index, const double *ring, int count,
                      const double *radii, double max_radius, double extra);
int simplify_chain(const double *xy, const uint32_t *anchors, uint32_t count,
                   double tolerance, uint32_t *output);
int railway_optimize(const double *header, const double *states,
                     int state_count, const double *observations,
                     int point_count, const double *seed, int value_count);
const double *railway_result_data(void);
int railway_result_size(void);
void railway_release_result(void);
int station_optimize(double *data, int length);
int station_narrowing(double span, double value, double height, double radius,
                      double rate, double *output);
double template_boundary_score(const double *source, int ns,
                               const double *target, int nt,
                               const double *source_ring, int nrs,
                               const double *target_ring, int nrt, double span);
double facility_ray_depth(const double *edges, int count, double x, double y,
                          double nx, double ny);
void transform_points(const double *source, double *output, int count,
                      double bx, double by, double ax, double ay, double m00,
                      double m01, double m10, double m11);
void *path_window_create(const double *xy, int count, int closed);
void path_window_free(void *window);
int path_window_nearest(void *window, double x, double y);
#ifdef __cplusplus
}
#endif
