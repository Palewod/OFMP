cmake_minimum_required(VERSION 3.16)
project(ofmp_geometry LANGUAGES CXX)
add_library(ofmp_geometry SHARED geometry.cpp spatial.cpp simplify.cpp railway.cpp station.cpp placement.cpp editor.cpp vendor/clipper/clipper.cpp)
target_compile_features(ofmp_geometry PRIVATE cxx_std_17)
set_target_properties(ofmp_geometry PROPERTIES WINDOWS_EXPORT_ALL_SYMBOLS ON)
# This target is usable with Linux CMake or an Android NDK toolchain. The
# browser/Electron distribution uses the separate Emscripten build script.
