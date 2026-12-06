# 架空地名生成器

离线运行的 HTML + CSS + 原生 JavaScript 地名生成器，包含中日汉字地名，以及 English、French、Spanish–Portuguese、Italian、Germanic–Nordic、Slavic–Cyrillic 六类字母风格。页面与生成模块可直接放入 Chromium 桌面应用，不需要服务器、Node、Python 或网络请求。

## 打开使用

双击 `index.html` 即可。选择国家/风格、地名类别和数量；可填写随机种子复现同一结果。点击单个名称复制，或用“复制全部”复制整批。

## 项目结构

- `index.html`、`style.css`：独立前端。
- `js/generator.js`：中日地名模块与紧凑数据解码器。
- `js/latin-generator.js`：六种字母风格模块。
- `js/random.js`、`js/scorer.js`：随机数及候选评分工具。
- `data/`：可直接由浏览器读取的本地运行数据；无源记录对象、坐标、行政代码或构建 QA 样本。
- 仓库根目录 `scripts/name-generator/`：数据导入、清洗、统计与压缩脚本；普通使用不需要它们。
- `SOURCES.md`：数据来源、筛选方式和许可证说明。
- `DATA-PROCESSING.md`：数据处理方法、源文件摆放位置和重建步骤。

当前 13 个运行数据文件合计约 6.49 MiB。紧凑化主要移除了重复逐条记录与冗余统计数组，同时保留中日生成所需的词素权重、名称黑名单和来源元数据。原始下载包不随成品分发。

## 嵌入 Chromium / 独立调用

页面使用经典脚本标签加载数据与模块。嵌入时按 `index.html` 中的顺序加载本地脚本，或在自己的页面中先加载所需数据文件、随机模块、评分模块和生成模块。

中日模块的 API：

```js
const generator = new PlaceNameGeneratorModule.PlaceNameGenerator(PlaceNameData);
const names = generator.generate({
  country: "CN",       // "CN" 或 "JP"
  category: "admin",   // "admin"、"town" 或 "urban"
  count: 20,
  seed: 12345
});
```

字母风格模块的 API：

```js
const generator = new LatinPlaceNameGeneratorModule.LatinPlaceNameGenerator(LatinPlaceData);
const names = generator.generate({
  style: "english",    // english/french/spanish-portuguese/italian/germanic-nordic/slavic-cyrillic
  count: 20,
  seed: 12345
});
```

生成器实例可复用。中日类别与拉丁风格名以 `js/app.js` 的配置为准。`seed` 可以是数字或字符串；相同版本数据、相同参数和种子会得到相同批次。返回值均为字符串数组。数据和模块均挂在 `window` 全局对象上，适合从 Chromium WebView/桌面壳直接调用。

## 紧凑数据格式

中文词素频率按固定长度的汉字键及十进制权重连续编码，例如：

```text
昆5张22
```

单字键宽度为 1 时表示“昆”权重 5、“张”权重 22；双字词素表键宽度为 2。各字段（单字/双字前缀、尾字、城市片段等）分别保存，解码器按 Unicode code point 读取，不需要分隔符。小数权重也可表示为十进制数。

黑名单使用前缀差分编码：每个名称由一个 base-36 公共前缀长度、剩余字符和分号组成。压缩只改变存储方式；实例初始化时会解码为集合，保留原有的真实地名冲突检查。

## 数据重建与处理方法

完整处理流程和可运行命令见 [DATA-PROCESSING.md](DATA-PROCESSING.md)。其中包含 GeoNames、TGAZ、OSM 数据的准备位置，以及导入、清洗、统计、抽样、压缩各脚本的用途。成品运行不需要 Python、Node、PowerShell 或网络；这些依赖只用于重新构建数据。

数据处理脚本集中在仓库根目录的 `scripts/name-generator/`。从完整源数据重建并压缩后，可让打包器从 `outputs/name/data/` 读取，并写回应用运行数据：

```powershell
.\scripts\name-generator\pack-data.ps1 -SourceProject .\outputs\name -DestinationProject .\src\name_generator
```

打包会覆盖相应的运行时数据文件；需要保留完整逐条构建记录时，请先备份 `data/`。
