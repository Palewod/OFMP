# Portable geometry core

`geometry.cpp` exposes a C ABI over standard C++17, with no Windows, Electron,
DOM, filesystem, or JavaScript dependency. Coordinates are exact integer
millimetres passed in binary double buffers; boolean fill is NonZero.

The desktop application loads the WebAssembly bridge from `src/geometry-native`.
The editor, railway tools and building generator share this bridge, including
their worker entry points. `scripts/build/compile-geometry.mjs` uses a local Emscripten 3.1.74 SDK;
`scripts/build/setup-emsdk.py` installs it without administrator access or
changing the machine's global PATH. Set `EMSDK` to reuse an installed SDK.

`CMakeLists.txt` defines a shared-library target for a future Linux or Android
NDK integration. These platforms and their application-side bridges have not
been tested in this round. The core deliberately has no platform UI code.

Clipper 6.4.2 matches the version of the prior JavaScript port. Vendored source:
https://github.com/skyrpex/clipper/tree/b1f1e1672745c1e1d73dd0437d1643f9633e7508/cpp
Copyright Angus Johnson, Boost Software License 1.0; see the packaged notice
in `assets/native-geometry-LICENSE.txt`.

The clipping API is `clip_paths`, `offset_paths`, `result_data`, `result_size`,
`release_result`. The spatial API is `bvh_create`, `bvh_query`, `bvh_hits`,
`bvh_contains`, `bvh_free`. Result buffers are thread-local; a caller reads and
releases results on the same thread. Indices own immutable coordinates and
require exclusive ownership when freeing. The JS bridge frees an index when
its owning object is collected, without retaining that object in the finalizer.
Clipping result storage is released after every call. Exceptions are caught
within the clipping C ABI; a failed operation uses the existing JS implementation.
Release tests require native loading to succeed.

Use `OFMP_GEOMETRY_JS=1` for Node-based reference comparisons. Production does
not reduce precision, alter collision distances, or reduce template candidates.
