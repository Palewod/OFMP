# OFMP 建筑生成器 / OFMP Building Generator

## 中文
建筑生成器根据预处理的 OSM 街区模板，在 OFMP 项目中生成建筑。浏览器运行时只读取 `runtime-data/<style>/` 中的压缩模板和预计算索引，不需要下载原始 OSM 数据。

支持的风格包括 `japan`、`europe`、`north-america`、`china`、`global-mixed-residential`、`global-commercial`、`global-office` 和 `global-industrial`。风格、模板数量、许可和包大小见 `manifest.json`。

运行时入口位于 `src/index.mjs`，核心算法位于 `src/`。仓库中的开发工具放在 `scripts/building/`，用于构建模板、验证结果和渲染示例。

```powershell
node scripts/building/build/generate-ofmp.mjs --help
```

从仓库根目录执行。使用 `--project=map.ofmp` 指定输入，使用 `--style=japan` 选择模板，使用 `--output=map-filled.ofmp` 指定另一个输出文件。相关参数见 [使用说明](USAGE.md)，数据许可见 [来源与署名](ATTRIBUTION.md)。

## English
The building generator creates buildings in OFMP projects from preprocessed OSM block templates. The browser runtime reads only the compressed templates and precomputed indexes under `runtime-data/<style>/` and does not download raw OSM data.

Supported styles are `japan`, `europe`, `north-america`, `china`, `global-mixed-residential`, `global-commercial`, `global-office`, and `global-industrial`. See `manifest.json` for styles, template counts, licenses, and package sizes.

The runtime entry point is `src/index.mjs`, with core algorithms in `src/`. Development tools in `scripts/building/` build templates, check results, and render examples.

```powershell
node scripts/building/build/generate-ofmp.mjs --help
```

Run from the repository root. Pass `--project=map.ofmp` for the input, `--style=japan` to select a template library, and `--output=map-filled.ofmp` to write a separate file. See the [usage guide](USAGE.md) and [data attribution](ATTRIBUTION.md).
