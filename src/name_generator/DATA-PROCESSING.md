# 数据处理方法与重建说明

本文说明当前成品的数据是怎样从公开地名资料整理成生成器词库的，并列出随项目交付的处理脚本。它不改变成品的运行方式：打开 `index.html` 后，网页只读取 `data/` 中已经打包的静态文件。

## 处理原则

1. **按国家、类别或语言子模型分别处理。** 中国县级以上、村镇、城区街坊和日本对应类别各自统计；六种字母风格也按来源国家/语言保留独立子模型。
2. **名称字段单独读取。** GeoNames 的 ID、语言码、行政代码、要素类别和坐标只用于关联、过滤与抽查，不会拼到名称里。中国/日本取语言标记的第 4 列名称；拉丁语种取主表第 2 列名称；西里尔模型取 alternate names 的第 4 列名称。
3. **先清洗、规范化、去重，再统计。** 去除括号说明和编号，执行 Unicode 规范化，按名称和地点 ID 去重。重复出现的同一地点不会重复增加权重；同名但确属不同地点时，可按不同地点数形成频率。
4. **生成器学习短位置片段，不搬用长名称。** 中文基础行政/村镇名字从真实名称的对应位置统计 1 字前缀、2 字前缀和 1 字尾字；三字及更长名称的中间部分不作为完整前缀保留。城区街坊专用“短左片段 + 短右片段”统计，真实名称拆分例子见 `SOURCES.md`。
5. **历史资料只补字，不混进现代地名训练。** 历史中文行政名只提供现代县级以上地名未出现过的首字候选。常态权重为 1；现代地名冲突后临时升为 3。历史原名不作为现代黑名单项。
6. **压缩仅改变文件表示。** 初始化时生成器会解码词素权重与名称黑名单；频率抽样、现实地名过滤、固定种子和风格隔离仍由独立 JS 生成模块执行。

## 随附脚本

| 脚本 | 用途 |
| --- | --- |
| `scripts/name-generator/import-tgaz-history.py` | 从 TGAZ SQL ZIP 筛选历史中国县级以上地名，去通名后写入 `data/historical-cn-admin.json`。 |
| `scripts/name-generator/build-data.py` | 处理 CN/JP GeoNames 国家包与别名包，构建三类分类数据、现实地名黑名单、统计权重和中日各 100 条字段抽查样本。 |
| `scripts/name-generator/import-osm-urban-south.ps1` | 清洗本地 OSM 城区街坊/街路 JSON 补充资料，拆成左右短片段，写入 `data/cn-urban-osm-south.js`；`-AuditOnly` 只输出抽查结果。该脚本不下载数据。 |
| `scripts/name-generator/build-latin-data.py` | 从 GeoNames `allCountries.zip` 及西里尔语言别名包构建 5 种拉丁字母风格和斯拉夫西里尔风格；同时写出每个来源模型的 100 条字段抽查记录。 |
| `scripts/name-generator/pack-latin-data.js` | 将字母风格模型的名称及频率记录前缀差分编码。通常由 `pack-data.ps1` 自动调用。 |
| `scripts/name-generator/pack-data.ps1` | 将中日词素统计、名称黑名单、南方城区补充和六类字母风格写成适合浏览器本地加载的紧凑数据文件。 |

Python 脚本只用 Python 标准库，需 Python 3.10 或更新版本。PowerShell 数据工具建议使用 PowerShell 7；打包器还需 Node.js。网页运行时不需要这些开发工具。

## 原始输入目录

以下输入包不包含在本交付目录中。来源网址、许可证、数据快照与筛选细节另见 [SOURCES.md](SOURCES.md)。把所需源文件放到独立的构建工作目录 `outputs/name/data/source/`：

```text
outputs/name/
└─ data/source/
   ├─ CN.zip
   ├─ JP.zip
   ├─ alternateNames-CN.zip
   ├─ alternateNames-JP.zip
   ├─ latin/
   │  ├─ allCountries.zip
   │  └─ cyrillic/
   │     ├─ RU.zip
   │     ├─ UA.zip
   │     ├─ BY.zip
   │     ├─ BG.zip
   │     ├─ RS.zip
   │     └─ MK.zip
   ├─ osm-urban-south/
   │  ├─ guangzhou.json
   │  ├─ pearl-river-east.json
   │  └─ yangtze-delta.json
   └─ tgaz_bak_2018.zip   # 可选的历史地名导入源
```

`CN.zip`、`JP.zip` 和 `alternateNames-*.zip` 来自 GeoNames 国家与名称别名下载；`allCountries.zip` 同样来自 GeoNames。六个西里尔包是 RU、UA、BY、BG、RS、MK 对应的 alternate names 国家压缩包，放入 `data/source/latin/cyrillic/`。TGAZ 原始 SQL ZIP 只在重建历史词素时需要。OSM 文件应为 Overpass 导出的三个区域响应；导入脚本会读它们，但不会自行请求网络。

## 从源数据重建

以下命令在仓库根目录的 PowerShell 7 中执行。按实际情况跳过无需重建的源类别。

### 1. 导入历史地名（可选）

```powershell
python .\scripts\name-generator\import-tgaz-history.py .\outputs\name\data\source\tgaz_bak_2018.zip --project-root .\outputs\name
```

脚本输出 `data/historical-cn-admin.json`。它只保留简体中文、1949 年前结束的较高级行政记录，并按 `rawName/coreName` 去重；根据记录类型去掉郡、府、州、县等可识别通名。历史名不参与现代地名黑名单，也不计入常规前后缀统计。

### 2. 构建中日数据

```powershell
python .\scripts\name-generator\build-data.py --project-root .\outputs\name
```

脚本从 `CN.zip`、`JP.zip` 和两个别名包按 GeoNames ID 关联记录，按语言和类别筛选，并读取独立的名称字段。行政后缀按国家和类别使用明确列表处理，不按“删除最后一个字”的方式截断。每个名称会保留 `rawName` 和 `coreName`；现实名称黑名单在随机抽样和中国村镇 60% 确定性抽样之前建立，以免未入训练样本的现实名称漏进结果。

中国县级以上还进行风格分池：根据自治区级区域、自治县/自治州等行政隶属关系及其别名、名称中的自治/民族标志，以及人工复核的少数民族来源名称分类为 `regional`；其余归入 `han`。行政隶属关系会向下传递，以覆盖自治区域内部的地名。当前人工补充到 `regional` 例外表的名称核心为：昂昂溪、大兴安岭、佳木斯、梅里斯、牡丹江、齐齐哈尔、萨尔图、绥芬河、汤旺河、乌伊岭、乌马河、富拉尔基、哈尔滨、黑龙江、鲁沙尔。其余区域性分类来自行政层级、辖区和名称标记规则，不应理解为每条三字以上名称都已完成词源学人工鉴定。该分池是用于避免两种构词池直接混搭的实用代理，不代表对居民民族身份的判断。城区模型排除 `regional` 街道训练项，但保留来源名称供黑名单和溯源使用。

县级以上另排除矿区标签、三字及以上且以乡/镇/苏木/嘎查结尾的低层级行政标签、道路别名，以及人工排除的“攀枝花”和“神农架”。这些过滤只影响统计训练；现实名称仍保留在黑名单中。二字且确属县级名称的“安乡”等仍能贡献“乡”字权重。

### 3. 导入城区街坊补充资料（可选）

将三个 OSM Overpass JSON 响应放入 `data/source/osm-urban-south/`，然后执行：

```powershell
.\scripts\name-generator\import-osm-urban-south.ps1 -ProjectRoot .\outputs\name
```

城区优先使用真实街道及街坊式地名，排除社区编号、期数、道路编号等明显字段噪声。按照已识别的真实双字通名（如“新村”“大街”）保留右片段；其他名称拆成最多 2 字的左片段和最多 2 字的右片段，超过长度的中间部分丢弃。按真实数据统计右片段搭配单字/双字左片段的条件比例，并按出现频次抽样。OSM 补充条目统一乘以 0.05 的低采样权重，不为“浦、涌、濠”等字单独加权。若未准备 OSM 文件，压缩器仍可只打包 GeoNames 城区底库，但生成结果不会包含当前成品中的 OSM 南方补充数据。

### 4. 构建字母风格数据

```powershell
python .\scripts\name-generator\build-latin-data.py --project-root .\outputs\name
```

脚本只保留聚落类要素，严格校验拉丁字母或西里尔字母范围及正常空格、撇号、连字符；使用 NFC/NFKC 规范化、去括号和异常符号。每个来源国家/语言单独建立训练子模型，再按固定哈希及不同地点数做确定性、频率倾斜的限量抽样，控制每种风格的数据体积。生成一批名称时选用一个子模型，保持该批拼写体系一致。

### 5. 压缩成品数据

```powershell
.\scripts\name-generator\pack-data.ps1 -SourceProject .\outputs\name -DestinationProject .\src\name_generator
```

打包器将 `outputs/name/data/` 中的完整构建数据压缩后写入 `src/name_generator/data/`。中日词素表采用定长词素键加十进制权重的紧凑串；黑名单按相邻名称的公共前缀差分编码；拉丁/西里尔模型保存名称与频率的前缀差分记录。运行时解码回权重表或集合，结果与完整数据使用同一套生成逻辑。

如果希望保留可编辑的完整训练记录，请在运行打包前备份 `src/name_generator/data/`，或把完整源数据放在其他兼容目录并通过 `-SourceProject` 指定；打包操作会覆盖对应的运行时数据文件。

## 中文县级以上生成方法

中文县级以上模型按真实样本的位置和频率学习字形组合，而不是截取一个长前缀再接尾字：真实两字核心名贡献“首字”和“尾字”统计；三字及更长核心名贡献“前两字”统计，同时第二位及尾字按位置统计；中间长段不作为完整前缀。汉风三字名的主要路径改为先按真实二字名的首尾字频率组合出虚构二字基名，再接一个真实汉风三字地名的末字；二字基名若与现实名称重合就重新抽，完整三字候选也仍会经过现实名称黑名单。该接尾路径占汉风三字抽样的 82%，原来的三字位置组合保留为补充。区域风格不启用这条路径。

二字/三字总体抽样比例保持原设置，因此本次改动不提高三字名占比；实际占比会受数据长度比例、候选冲突过滤和类别词库影响。生成时按真实一字/两字前缀比例抽取，县级以上提高两字地名常见的短名占比；前缀、尾字与汉族/区域风格池均按频率加权，并限制极高频词素，降低近期重复词素的权重。

候选与现代真实名称黑名单冲突时直接取消。如果冲突项为两字名，系统安排后续两个县级以上名称：一个以该冲突名首字开头，另一个以末字结尾，以继续利用真实位置字的频率结构。候选依然经过现代地名黑名单、重复名和 AAB/ABB 形态过滤。若候选数过多，生成器仍随机挑选而不固定拿评分最高项。

## 抽查产物

- `build-data.py` 会将中日各 100 条名称字段检查打印到控制台，并写入完整记录 `data/qa-samples.json`。
- `build-latin-data.py` 会对每个国家/语言子模型蓄水抽样 100 条，验证字符集、数字/代码、坐标、括号和字段拼接，并写入 `data/latin-qa-samples.json`。
- `import-osm-urban-south.ps1 -AuditOnly` 可在不覆盖补充库文件的情况下输出 OSM 清理与拆分样例。

这些 QA 文件是构建期抽查结果，不是浏览器运行所需数据。重建后可按本文件核对命令输出和样本，再运行最后的压缩步骤。
