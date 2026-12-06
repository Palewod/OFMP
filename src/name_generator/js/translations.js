const english = new Map(Object.entries({
  "地名造境 · 架空地名生成器": "Fictional Place Names · Generator",
  "地名造境首页": "Fictional place-name generator home", "地名造境": "Fictional Place Names",
  "离线可用": "Available offline", "跨语言地名构词实验": "A cross-language place-name experiment",
  "为不存在的地方，": "For places that don't exist,", "找到一个像真的名字。": "find a name that feels real.",
  "从中日真实地名学习汉字位置规律，从五种拉丁字母风格与一种斯拉夫西里尔字母风格学习拼写结构，再组合出新的地图地名。":
    "Learn character patterns from real Chinese and Japanese place names, and spelling patterns from five Latin-script styles and one Slavic Cyrillic style. Then combine them to create new map names.",
  "地名生成器": "Place-name generator", "设定采样范围": "Set the sampling range", "选好词库，再开始造境。": "Choose a corpus to begin.",
  "语言风格": "Language style", "汉字地名": "Chinese-character names", "中国 · 简体中文": "China · Simplified Chinese", "日本 · 日语汉字": "Japan · Japanese kanji",
  "地名类型": "Place type", "县级以上 · 城市与区县": "Cities and administrative areas", "村镇 · 小型聚落": "Towns and small settlements", "城区社区 · 街道地名": "Urban neighbourhoods and streets",
  "市区町村 · 都道府县与市区": "Prefectures, cities and wards", "町村 · 小型聚落": "Towns and small settlements", "城区街坊 · 町丁目与社区": "Urban neighbourhoods and districts",
  "生成数量": "Number of names", "个": "names", "随机种子": "Random seed", "留空则每次不同": "New batch if blank",
  "生成地名": "Generate names", "掷一个新种子": "Generate a new seed", "只取": "Use only", "1–2 字前缀": "1–2 character prefixes",
  "1 字后缀": "1-character suffixes", "与": " and ", "。每次组合后都会与现实地名黑名单核对。": ". Each combination is checked against a blacklist of real place names.",
  "六组汉字词库 · GeoNames CC BY 4.0": "Six Chinese-character corpora · GeoNames CC BY 4.0",
  "本地聚落语料 · GeoNames CC BY 4.0": "Local settlement corpus · GeoNames CC BY 4.0", "该风格的来源数据尚未构建": "Source data for this style has not been built",
  "这批地名": "This batch", "中国 · 县级以上": "China · administrative areas", "复制全部": "Copy all",
  "点击任意名字即可复制": "Click any name to copy it", "随机生成": "Random generation", "数据来源与使用说明": "Data sources and usage",
  "此窗口不允许访问剪贴板，请手动选择名字复制。": "Clipboard access is unavailable. Select and copy the name manually.",
  "当前窗口不允许访问剪贴板，请手动选择名字复制。": "Clipboard access is unavailable. Select and copy the name manually.",
  "请输入 1 到 1000 之间的整数。": "Enter a whole number from 1 to 1,000.", "此风格的聚落语料尚未构建。": "Settlement data for this style has not been built.",
  "在同一种来源国家的词形模型内组合字母与语素，保留该语言的拼写习惯、常见连接词与名称结构。":
    "Combine letters and morphemes within a model for the selected language, preserving its spelling conventions, common connectors and name structures.",
  "中": "CN", "日": "JP", "地": "N",
  "中国": "China", "日本": "Japan", "县级以上": "administrative areas", "村镇": "towns",
  "城区社区": "urban neighbourhoods", "市区町村": "municipalities", "町村聚落": "towns and villages", "城区街坊": "urban districts",
  "English · 英语": "English", "French · 法语": "French", "Spanish–Portuguese · 西葡语": "Spanish–Portuguese",
  "Italian · 意大利语": "Italian", "Germanic–Nordic · 日耳曼与北欧": "Germanic–Nordic",
  "Slavic–Cyrillic · 西里尔字母斯拉夫语": "Slavic · Cyrillic",
}));

export function translateGeneratorString(value) {
  if (value.startsWith("复制地名")) return `Copy place name: ${value.slice(4)}`;
  if (english.has(value)) return english.get(value);
  let match = value.match(/^种子\s+(.+)$/);
  if (match) return `Seed ${match[1]}`;
  match = value.match(/^已复制「(.+)」$/);
  if (match) return `Copied “${match[1]}”`;
  match = value.match(/^已复制\s+(\d+)\s*个地名$/);
  if (match) return `Copied ${match[1]} place names`;
  const parts = value.split(" · ");
  if (parts.length > 1 && parts.every(part => english.has(part))) {
    return parts.map(part => english.get(part)).join(" · ");
  }
  return value;
}

