# 使用接口与格式说明

## 1. 运行环境

- Node.js 18 或更新版本；生成器没有额外 npm 依赖。
- 输入存档为 OFMP v5 JSON。
- 运行时发行包只依赖 `src/`、`data/` 和 `manifest.json`；OSM 原始下载和 QA 工程不参与生成。

## 2. 命令行

入口：仓库根目录的 `scripts/building/build/generate-ofmp.mjs`。运行 `node scripts/building/build/generate-ofmp.mjs --help` 查看帮助。

必需参数：

- `--project=<path>`：OFMP v5 存档。相对路径从当前工作目录解析。
- `--style=<name>`：`japan`、`europe`、`north-america`、`china`、`global-mixed-residential`、`global-commercial`、`global-office`、`global-industrial`。

目标区域可以这样选择：

- `--width=<m> --height=<m>`：在原点附近生成矩形目标；`--road-width=<m>` 指定四边道路宽度，默认 8 m。
- `--edge-point=x,y`：在城市边缘的道路附近生成一片非闭合街区形态的小片区。坐标是 OFMP 米坐标。
- 不传前两种参数时，从项目道路图提取闭合街区；可用 `--crop=minX,minY,maxX,maxY` 和 `--face-index=n` 指定范围和街区。

常用可选项：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--seed=<text>` | 每次新随机值 | 指定后同 seed 可复现同一结果 |
| `--output=<path>` | `output/<style>-generated.ofmp` | 生成的 OFMP 文件 |
| `--report=<path>` | 与输出同名的 JSON | 生成摘要和覆盖率等指标 |
| `--min-area=<m²>` | 2500 | 自动提取街区的最小面积 |
| `--max-area=<m²>` | 8000 | 自动提取街区的最大面积 |
| `--inner-setback=<m>` | 0 | 可建设面以外的额外内退距离 |
| `--edge-inset=<m>` | 0 | 城市边缘目标面的额外内退 |
| `--edge-max-road-distance=<m>` | 160 | 城市边缘点击点搜索道路的最大距离 |
| `--quality-first=true/false` | true | 兼容已有调用；当前均使用同一套有界搜索，不切换到低质量算法 |
| `--allow-split=true/false` | 普通闭合面为 true；城市边缘为 false | 是否允许多源块组合 |
| `--include-target=true` | false | 是否把目标面本身也写入存档 |
| `--pack=<path>` | 对应风格的内置包 | 需要时指定另一模板包路径 |

指定 `--width` 与 `--height` 时，目标矩形会按道路宽度的一半向内退让。真实闭合面提取也会使用道路宽度；`--inner-setback` 只表示额外退让，默认 0。这样可避免重复计算道路宽度。

内部道路应作为生成约束传入，边界道路不应再次作为内部道路传入。矩形测试模式没有内部道路。自动提取面时，铁路与水域、海岸、岛屿边界也参与闭合，不受道路等级筛选限制。铁路有明确宽度时使用该宽度，否则以轨道数乘 3.5 m 估算路廊；水面会从目标中排除。目前接口仅表示无孔的单环目标，完全包围水域、且扣除后仍带孔的面不会作为自动候选；调用方应先将其分成无孔面。

## 3. JavaScript API

稳定入口为 `src/index.mjs`。OFMP 项目格式和主要参数类型见 `src/index.d.ts`。

```js
import {
  decodeBlockPack,
  extractRoadFaces,
  generateOfmpProject,
  readOfmp,
  writeOfmp,
} from "./src/index.mjs";
import { readFile } from "node:fs/promises";

const project = await readOfmp("map.ofmp");
const compressed = await readFile("data/japan/templates-v1.ogb.br");
const pack = decodeBlockPack(compressed);
const face = extractRoadFaces(project, { minArea: 2500, maxArea: 8000 }).faces[0];
if (!face) throw new Error("No buildable road-enclosed face found");

const { project: output, placed, seed } = generateOfmpProject({
  project,
  pack,
  targetRing: face.buildableRing,
  roads: face.innerRoads,
  // seed: "city-block-001", // 可复现调用时提供
});
await writeOfmp("map-filled.ofmp", output);
console.log({ seed, buildings: placed.buildings.length });
```

`generateOfmpProject` 返回新的 project 对象，不会覆盖传入的输入对象。`targetRing` 由 `{x, y}` 点组成，坐标单位为米；首尾可以重复。`roads` 使用 `readRoadFeatures` 或街区面的 `innerRoads` 结构，每条路提供 `points: Point[]`，可附带 `widthM` 和 `deadEnd`。传入的道路用于内部碰撞/盲肠道匹配约束。

`decodeBlockPack` 和 `encodeBlockPack` 用于 OGB 模板包的读写。直接对 OFMP 生成时更方便使用 `readPack`。`readOfmp` / `writeOfmp` 读写 OFMP JSON 存档。

`readPack` 默认在读入时执行 `preparePack(pack)`，预计算不可变源几何。直接使用 `decodeBlockPack` 的调用方可以在加载风格时显式调用 `preparePack`；同一个 pack 应复用，不应每次生成都重新解码。初始化耗时与单次目标生成耗时应分别统计。

闭合街区采用道路边界结构匹配：比较有顺序的街边方向、转角、相对边长，并保留向内缺口的几何惩罚。建筑墙面角度只用于 `measureStreetAlignment` 的结果检查，不影响模板排名。算法先用固定长度描述符初筛，再对最多 256 个源候选精算，不使用搜索超时截断。

有内部巷道时，优先在分解阶段扣除实际半路宽路面，并从盲肠道尽端尝试续接外边界或另一条巷道。续接方向来自实际道路和外边界，不是固定上下、左右或固定比例；候选分解按模板库中的常见形状评价。较大子面还可继续细分。整块匹配和拼接分别抽样，其概率随匹配质量连续变化，不会因为整块候选数量多就自动压过拼接。

每个子面搬入一个完整源街区的建筑集合；虚拟拼接线不生成道路，建筑可小幅跨线，但必须同时通过完整外边界、实际内部路面和源块之间的碰撞检查。拼接只在无重叠的完整源集合之间选择，不通过删楼或补造建筑解决冲突；含盲肠道的目标不执行单栋缩楼避巷分支。搜索保留质量较高的多个不同源组合，使同一目标可以重试不同方案。若在有界候选中找不到合法组合，会明确报错，不会输出缺少部分源建筑的结果。

城市边缘使用 `extractEdgeTarget(project, options)` 返回的完整对象作为 `generateOfmpProject({ project, pack, edgeTarget, seed })` 的 `edgeTarget` 参数。也可以直接调用 `placeEdgeTemplate(pack, edgeTarget, { random })` 取得源片段放置结果。它会记录原模板编号和每栋建筑的原索引；不对单栋建筑拉伸、弯曲，也不补造建筑。整体源片段缩放为 0.92–1.08，轮廓和邻接关系保持刚性变换。

`extractRoadFaces` 支持 `boundaryRoadPolicy: "all" | "tertiary-and-above-only"` 和 `preserveInteriorRoads: boolean`。普通街区和传统商业默认按所有道路围合；中国、办公和工业的 CLI 使用三级及以上道路围合。中国、传统商业、办公和工业的 CLI 不额外传入内部道路层。普通住宅的内部巷道不仅检查中心线，也会按路宽的一半保护实际路面。外部道路已由可建设面退让，不重复扣除。

欧洲模板按完整街区筛选：建筑占地中位数至少 120 m²；若明确标注的独栋或联排类建筑占数量一半以上，中位数至少 180 m²；明确工业建筑占地比例不超过 25%。从工业采样窗口派生的街区，至少 50% 建筑占地需有明确的住宅、商业、办公等城市用途证据，通用 `building=yes` 不算证据。办公建筑允许保留。通过筛选的街区整体保留，不按单栋大小删减。

`insetRing` 对正常边界使用平行线退让，对尖角、变宽或凹形造成的无效偏移使用道路路面布尔扣除，返回模式 `road-surface-difference`；若路面把地块分成多个可建设部分，`rings` 保存各部分。`extractRoadFaces` 会把这些部分作为独立候选面。

城市边缘的包络包含逐渐收尾的空地，因此它的覆盖率不能当成闭合街区的同一种统计指标。普通闭合街区的多面比较使用真实源面的平均覆盖率、平均建筑数量密度，不能用单块或局部边缘片区冒充总体达标。

传统商业和高层办公的区别在源模板层处理。传统商业源面要求建筑覆盖率至少 35%、明确商业建筑占全部建筑占地至少 50%、不相容用途最多 25%、8 层或 28 m 以上的明确高层最多 25%。沿街片段也执行用途和高层比例检查。维护已有二进制库使用 `scripts/building/build/audit-commercial-pack.mjs`；它先保存原包和被排除索引，再重建并逐项核对源几何、标签，审计记录放在发行目录之外。未知用途和高度不会被当作明确商业或低层的证据，代表性仍需人工复核。

## 4. 二进制包

- 文件名：`data/<style>/templates-v1.ogb.br`。
- 压缩：Brotli；未压缩内容含 `OBLD` 标记和版本信息。
- 几何：整数局部相对坐标，单位为分米，即 10 个单位等于 1 m。
- `templates[]` 保存完整源街区边界、建筑和内部道路；`frontageSegments[]` 保存可用的真实沿街片段。
- 不保存经纬度和街区名称等无关地理信息。
- 八种模板数量、建筑数和字节数见 `manifest.json`。

## 5. 结果检查与来源

生成报告包含实际 seed、模板索引、生成建筑数、覆盖率、源模板比较比例、边界误差和内部道路信息。用户可用这些字段定位一次生成采用的方案。生成器不会读取目标区域中已有建筑来估算建筑数量；目标区域应为空白建筑面。

OSM 原始数据、手工审核材料、下载缓存、旧版生成器副本、AI 审核中间图和历史实验已移出仓库，完整保存在旁边的 `OFMP-archive-2026-11-06` 归档目录。它们不是运行依赖。维护脚本集中在仓库根目录的 `scripts/building/`，按数据构建、QA 和示例渲染分类。`src/building/examples/` 仅保留最终版的八风格实际渲染总览；维护脚本的其他图和 JSON 报告写入已忽略的 `src/building/output/`。

## 6. 许可

模板源自 OpenStreetMap。分发时保留 `© OpenStreetMap contributors` 署名并遵守 ODbL：<https://www.openstreetmap.org/copyright>。
