# 数据署名与许可

生成器的模板数据来自 OpenStreetMap 贡献者。分发模板包或其衍生地图时，请保留以下署名：

> © OpenStreetMap contributors

OpenStreetMap 数据依据 Open Database License (ODbL) 发布。许可与署名要求见：<https://www.openstreetmap.org/copyright>。

几何布尔运算包含 `polygon-clipping 0.15.7` 的独立 UMD 发行文件，包含 splaytree 与 robust-predicates。源码和许可保存在 `src/vendor/`；分发时保留该目录中的许可文件。运行时不需要安装 npm 依赖。

其中 splaytree 使用 MIT 许可，robust-predicates 使用 Unlicense；发行文件内嵌的 TypeScript 运行辅助代码带有 Microsoft 的 Apache-2.0 声明。相应完整许可文本也一并保存在 `src/vendor/`。
