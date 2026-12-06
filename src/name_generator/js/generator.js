(function (root, factory) {
  const randomModule = typeof module !== "undefined" && module.exports
    ? require("./random.js")
    : root.PlaceNameRandom;
  const scorerModule = typeof module !== "undefined" && module.exports
    ? require("./scorer.js")
    : root.PlaceNameScorer;
  const api = factory(randomModule, scorerModule);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.PlaceNameGeneratorModule = api;
  root.PlaceNameGenerator = api.PlaceNameGenerator;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Random, Scorer) {
  "use strict";

  const CATEGORIES = ["admin", "town", "urban"];
  const HAN = /^\p{Script=Han}+$/u;
  const DEFAULT_CANDIDATE_POOL = 50;
  const MAX_DRAW_ATTEMPTS = 500;
  const MAX_REPAIR_DRAW_ATTEMPTS = 5000;
  const RECENT_WEIGHT_DECAY = 0.68;
  const HIGH_FREQUENCY_CAP_MULTIPLIER = 4;
  const STYLE_ENRICHMENT_RATIO = 1.25;
  const STYLE_MINIMUM_SOURCE_COUNT = 3;
  const HAN_THREE_CHAR_APPEND_SHARE = 0.0;
  const COLLISION_HISTORICAL_WEIGHT_MULTIPLIER = 1;
  const COLLISION_HISTORICAL_BOOST_DRAWS = 1;

  function codePoints(value) {
    return Array.from(String(value));
  }

  function haveRepeatChars(chars) {
    return chars.length === 3 && (chars[0] === chars[1] || chars[1] === chars[2] || chars[0] == chars[2]);
  }

  function safeFrequency(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 1;
  }

  function safeSamplingWeight(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 1;
  }

  function add(map, key, weight) {
    map.set(key, (map.get(key) || 0) + weight);
  }

  function decayRecentWeights(map) {
    for (const [key, value] of map) {
      const decayed = value * RECENT_WEIGHT_DECAY;
      if (decayed < 0.05) map.delete(key);
      else map.set(key, decayed);
    }
  }

  function cappedWeights(counts) {
    const positive = Array.from(counts.values()).filter((count) => count > 0).sort((a, b) => a - b);
    const q98 = positive[Math.floor((positive.length - 1) * 0.98)] || 1;
    const frequencyExponent = 1.0;
    const cap = Math.pow(q98, frequencyExponent) * HIGH_FREQUENCY_CAP_MULTIPLIER;
    const items = [];
    let totalWeight = 0;
    for (const [value, count] of counts) {
      const baseWeight = Math.min(Math.pow(count, frequencyExponent), cap);
      totalWeight += baseWeight;
      items.push({ value, sourceCount: count, baseWeight, cumulativeWeight: totalWeight });
    }
    return { items, totalWeight };
  }

  function sampleWeighted(list, recent, random) {
    if (!list.items.length || list.totalWeight <= 0) return null;
    let last = null;
    // Recent-use damping via rejection sampling avoids scanning a large
    // prefix table on every draw.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const target = random() * list.totalWeight;
      let low = 0;
      let high = list.items.length - 1;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (target < list.items[middle].cumulativeWeight) high = middle;
        else low = middle + 1;
      }
      last = list.items[low];
      const recentCount = recent.get(last.value) || 0;
      if (random() < 1 / (1 + recentCount * 0.62)) return last.value;
    }
    return last ? last.value : null;
  }

  function buildLexicon(records, country, category, nameStyle) {
    const prefix1 = new Map();
    const prefix2 = new Map();
    const suffix1 = new Map();
    const suffix2 = new Map();
    const suffixFromThreeCharacterNames = new Map();
    const firstPositionLong = new Map();
    const secondPositionLong = new Map();
    const unigram = new Map();
    const bigram = new Map();
    const trigram = new Map();
    const seenPlaceNames = new Set();
    let oneCharacterPrefixes = 0;
    let twoCharacterPrefixes = 0;
    let sourcePlaceFrequency = 0;

    for (const record of records) {
      const rawName = typeof record === "string" ? record : record.rawName;
      const coreName = typeof record === "string" ? record : (record.coreName || record.rawName);
      const frequency = typeof record === "string"
        ? 1
        : safeFrequency(record.frequency) * safeSamplingWeight(record.samplingWeight);
      if (typeof rawName !== "string" || typeof coreName !== "string") continue;
      const chars = codePoints(coreName);
      if (chars.length < 2 || !HAN.test(coreName)) continue;
      const recordStyle = typeof record === "string" ? "" : (record.nameStyle || "");
      const dedupeKey = `${rawName}\u0000${coreName}\u0000${nameStyle === "all" ? recordStyle : ""}`;
      if (seenPlaceNames.has(dedupeKey)) continue;
      seenPlaceNames.add(dedupeKey);
      sourcePlaceFrequency += frequency;

      const prefix = chars.length === 2 ? chars[0] : chars.slice(0, 2).join("");
      const last = chars[chars.length - 1];
      if (chars.length === 2) {
        add(prefix1, prefix, frequency);
        add(suffix1, last, frequency);
        oneCharacterPrefixes += frequency;
      } else {
        add(prefix2, prefix, frequency);
        add(firstPositionLong, chars[0], frequency);
        add(secondPositionLong, chars[1], frequency);
        add(suffix2, last, frequency);
        if (chars.length === 3) add(suffixFromThreeCharacterNames, last, frequency);
        twoCharacterPrefixes += frequency;
      }
      for (let index = 0; index < chars.length; index += 1) add(unigram, chars[index], frequency);
      for (let index = 0; index < chars.length - 1; index += 1) add(bigram, chars[index] + chars[index + 1], frequency);
      for (let index = 0; index < chars.length - 2; index += 1) add(trigram, chars.slice(index, index + 3).join(""), frequency);
    }

    return {
      country,
      category,
      nameStyle,
      oneCharacterPrefixes,
      twoCharacterPrefixes,
      prefixes1: cappedWeights(prefix1),
      prefixes2: cappedWeights(prefix2),
      suffixes1: cappedWeights(suffix1),
      suffixes2: cappedWeights(suffix2),
      suffixesFromThreeCharacterNames: cappedWeights(suffixFromThreeCharacterNames),
      firstPositionLong: cappedWeights(firstPositionLong),
      secondPositionLong: cappedWeights(secondPositionLong),
      nameCount: seenPlaceNames.size,
      rawRecordCount: records.length,
      sourcePlaceFrequency,
    };
  }

  function buildUrbanPartLexicon(lexicon, records, adminNames) {
    const leftParts = new Map();
    const rightParts = new Map();
    const leftPartsByLength = { 1: new Map(), 2: new Map() };
    const prefixLengthByRightPart = new Map();
    const seen = new Set();
    for (const record of records) {
      if (typeof record === "string" || record.samplingEligible === false) continue;
      const parts = record.urbanParts;
      if (!Array.isArray(parts) || parts.length !== 2) continue;
      const [left, right] = parts;
      const leftLength = codePoints(left).length;
      const rightLength = codePoints(right).length;
      if (leftLength < 1 || leftLength > 2 || rightLength < 1 || rightLength > 2
        || !HAN.test(left) || !HAN.test(right)) continue;
      // A street fragment that is itself a county-and-above place name can
      // drag that real place into unrelated neighborhood combinations.
      // Keep the source record for provenance, but leave the colliding part
      // out of the urban sampling lexicon.
      if (adminNames.has(left) || adminNames.has(right)) continue;
      const rawName = record.rawName;
      const coreName = record.coreName || rawName;
      const key = `${rawName}\u0000${coreName}\u0000${record.nameStyle || ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const samplingWeight = safeSamplingWeight(record.samplingWeight);
      const frequency = safeFrequency(record.frequency) * samplingWeight;
      add(leftParts, left, frequency);
      add(leftPartsByLength[leftLength], left, frequency);
      add(rightParts, right, frequency);
      if (!prefixLengthByRightPart.has(right)) prefixLengthByRightPart.set(right, { one: 0, two: 0 });
      const prefixLengths = prefixLengthByRightPart.get(right);
      // Estimate the pairing shape from distinct source names. `frequency`
      // still weights the morphemes themselves, but repeated instances of a
      // generic street name (such as 东大街 across many places) should not
      // overwhelm the observed one-name/one-pair structural ratio.
      if (leftLength === 1) prefixLengths.one += samplingWeight;
      else prefixLengths.two += samplingWeight;
    }
    lexicon.leftParts = cappedWeights(leftParts);
    lexicon.rightParts = cappedWeights(rightParts);
    lexicon.leftPartsByLength = {
      1: cappedWeights(leftPartsByLength[1]),
      2: cappedWeights(leftPartsByLength[2]),
    };
    lexicon.prefixLengthByRightPart = prefixLengthByRightPart;
    return lexicon;
  }

  function buildCategoryLexicon(records, country, category, nameStyle, adminNames) {
    const lexicon = buildLexicon(records, country, category, nameStyle);
    return country === "CN" && category === "urban"
      ? buildUrbanPartLexicon(lexicon, records, adminNames)
      : lexicon;
  }

  function unpackFrontCodedNames(packed) {
    if (Array.isArray(packed)) return packed;
    if (typeof packed !== "string" || packed.length === 0) return [];
    const input = codePoints(packed);
    const names = [];
    let previous = [];
    let index = 0;
    while (index < input.length) {
      const prefixLength = Number.parseInt(input[index++], 36);
      if (!Number.isInteger(prefixLength) || prefixLength > previous.length) {
        throw new TypeError("Invalid front-coded place-name list.");
      }
      let suffix = "";
      while (index < input.length && input[index] !== ";") suffix += input[index++];
      if (input[index] !== ";") throw new TypeError("Unterminated front-coded place name.");
      index += 1;
      previous = previous.slice(0, prefixLength).concat(codePoints(suffix));
      names.push(previous.join(""));
    }
    return names;
  }

  function unpackCountMap(packed, keyLength) {
    const counts = new Map();
    if (typeof packed !== "string" || !packed) return counts;
    const input = codePoints(packed);
    let index = 0;
    while (index < input.length) {
      const key = input.slice(index, index + keyLength).join("");
      index += keyLength;
      let digits = "";
      while (index < input.length && /[0-9.]/.test(input[index])) digits += input[index++];
      const count = Number(digits);
      if (!key || !Number.isFinite(count) || count <= 0) throw new TypeError("Invalid packed name frequency.");
      counts.set(key, count);
    }
    return counts;
  }

  function unpackShapeMap(packed, keyLength) {
    const shapes = new Map();
    if (typeof packed !== "string" || !packed) return shapes;
    for (const entry of packed.split(";")) {
      if (!entry) continue;
      const chars = codePoints(entry);
      const key = chars.slice(0, keyLength).join("");
      const [oneText, twoText] = chars.slice(keyLength).join("").split("/");
      const one = Number(oneText);
      const two = Number(twoText);
      if (!key || !Number.isFinite(one) || !Number.isFinite(two)) throw new TypeError("Invalid packed urban-name shape.");
      shapes.set(key, { one, two });
    }
    return shapes;
  }

  function buildCompactPositionLexicon(model, country, category, nameStyle) {
    const prefix1 = unpackCountMap(model.p1, 1);
    const prefix2 = unpackCountMap(model.p2, 2);
    const suffix1 = unpackCountMap(model.s1, 1);
    const suffix2 = unpackCountMap(model.s2, 1);
    const suffixFromThreeCharacterNames = unpackCountMap(model.s3, 1);
    return {
      country,
      category,
      nameStyle,
      oneCharacterPrefixes: Number(model.one) || 0,
      twoCharacterPrefixes: Number(model.two) || 0,
      prefixes1: cappedWeights(prefix1),
      prefixes2: cappedWeights(prefix2),
      suffixes1: cappedWeights(suffix1),
      suffixes2: cappedWeights(suffix2),
      suffixesFromThreeCharacterNames: cappedWeights(suffixFromThreeCharacterNames),
      firstPositionLong: cappedWeights(unpackCountMap(model.f1, 1)),
      secondPositionLong: cappedWeights(unpackCountMap(model.f2, 1)),
      nameCount: Number(model.names) || 0,
      rawRecordCount: Number(model.records) || 0,
      sourcePlaceFrequency: Number(model.frequency) || 0,
    };
  }

  function buildCompactUrbanLexicon(lexicon, model) {
    const left1 = unpackCountMap(model.left1, 1);
    const left2 = unpackCountMap(model.left2, 2);
    const right1 = unpackCountMap(model.right1, 1);
    const right2 = unpackCountMap(model.right2, 2);
    const left = new Map([...left1, ...left2]);
    const right = new Map([...right1, ...right2]);
    lexicon.leftParts = cappedWeights(left);
    lexicon.rightParts = cappedWeights(right);
    lexicon.leftPartsByLength = { 1: cappedWeights(left1), 2: cappedWeights(left2) };
    lexicon.prefixLengthByRightPart = new Map([
      ...unpackShapeMap(model.shape1, 1),
      ...unpackShapeMap(model.shape2, 2),
    ]);
    return lexicon;
  }

  function buildCompactCategoryLexicon(dataset, country, category, adminNames) {
    const model = dataset.compactModel;
    const styles = Object.entries(model.styles || {}).map(([name, styleModel]) => {
      let lexicon = buildCompactPositionLexicon(styleModel, country, category, name);
      if (country === "CN" && category === "urban") lexicon = buildCompactUrbanLexicon(lexicon, styleModel);
      return { name, lexicon };
    });
    const historicalCharactersByStyle = model.historicalCharacters || {};
    for (const style of styles) {
      style.lexicon.historicalPrefixes1 = buildHistoricalPrefixLexicon(historicalCharactersByStyle[style.name]);
    }
    if (country === "CN") {
      const ownership = positionStyleOwnership(styles);
      for (const style of styles) restrictLexiconToStyleCharacters(style.lexicon, style.name, ownership);
    }
    for (const style of styles) {
      style.lexicon.prefixes1WithHistory = combinePrefixWeights(style.lexicon.prefixes1, style.lexicon.historicalPrefixes1, 1);
      style.lexicon.prefixes1WithBoostedHistory = combinePrefixWeights(
        style.lexicon.prefixes1, style.lexicon.historicalPrefixes1, COLLISION_HISTORICAL_WEIGHT_MULTIPLIER,
      );
      style.lexicon.historicalPrefixSet = new Set(style.lexicon.historicalPrefixes1.items.map((entry) => entry.value));
    }
    const aggregateModel = model.aggregate || model.styles?.han;
    let aggregate = buildCompactPositionLexicon(aggregateModel, country, category, "all");
    if (country === "CN" && category === "urban") aggregate = buildCompactUrbanLexicon(aggregate, aggregateModel);
    const allHistoricalCharacters = Object.values(historicalCharactersByStyle)
      .flatMap((value) => typeof value === "string" ? codePoints(value) : value);
    aggregate.historicalPrefixes1 = buildHistoricalPrefixLexicon(allHistoricalCharacters);
    aggregate.prefixes1WithHistory = combinePrefixWeights(aggregate.prefixes1, aggregate.historicalPrefixes1, 1);
    aggregate.prefixes1WithBoostedHistory = combinePrefixWeights(
      aggregate.prefixes1, aggregate.historicalPrefixes1, COLLISION_HISTORICAL_WEIGHT_MULTIPLIER,
    );
    aggregate.historicalPrefixSet = new Set(aggregate.historicalPrefixes1.items.map((entry) => entry.value));
    aggregate.styles = styles;
    return aggregate;
  }

  function buildHistoricalPrefixLexicon(entries) {
    const counts = new Map();
    if (typeof entries === "string") {
      for (const character of codePoints(entries)) {
        if (codePoints(character).length === 1 && HAN.test(character)) counts.set(character, 1);
      }
      return cappedWeights(counts);
    }
    for (const [character] of entries || []) {
      if (codePoints(character).length !== 1 || !HAN.test(character)) continue;
      counts.set(character, 1);
    }
    return cappedWeights(counts);
  }

  function combinePrefixWeights(prefixes, historicalPrefixes, historicalMultiplier) {
    const items = [];
    let totalWeight = 0;
    for (const entry of prefixes.items) {
      totalWeight += entry.baseWeight;
      items.push({ ...entry, cumulativeWeight: totalWeight });
    }
    for (const entry of historicalPrefixes.items) {
      const baseWeight = entry.baseWeight * historicalMultiplier;
      totalWeight += baseWeight;
      items.push({ ...entry, baseWeight, cumulativeWeight: totalWeight, historicalOnly: true });
    }
    return { items, totalWeight };
  }

  function restrictWeightedList(list, keep) {
    const items = [];
    let totalWeight = 0;
    for (const entry of list.items) {
      if (!keep(entry.value)) continue;
      totalWeight += entry.baseWeight;
      items.push({ ...entry, cumulativeWeight: totalWeight });
    }
    return { items, totalWeight };
  }

  function positionStyleOwnership(styles) {
    const roles = [
      ["prefix1", "prefixes1"],
      ["suffix1", "suffixes1"],
      ["firstPositionLong", "firstPositionLong"],
      ["secondPositionLong", "secondPositionLong"],
      ["suffix2", "suffixes2"],
    ];
    const totals = new Map();
    const roleTotals = new Map();
    for (const { name, lexicon } of styles) {
      if (name !== "han" && name !== "regional") continue;
      for (const [role, listName] of roles) {
        const roleKey = `${role}\u0000${name}`;
        roleTotals.set(roleKey, lexicon[listName].items.reduce((sum, item) => sum + item.sourceCount, 0));
        for (const item of lexicon[listName].items) {
          const key = `${role}\u0000${item.value}`;
          if (!totals.has(key)) totals.set(key, { han: 0, regional: 0 });
          totals.get(key)[name] += item.sourceCount;
        }
      }
    }
    const owners = new Map();
    for (const [key, counts] of totals) {
      const role = key.slice(0, key.indexOf("\u0000"));
      const hanRate = counts.han / (roleTotals.get(`${role}\u0000han`) || 1);
      const regionalRate = counts.regional / (roleTotals.get(`${role}\u0000regional`) || 1);
      if (counts.regional >= STYLE_MINIMUM_SOURCE_COUNT
        && regionalRate >= hanRate * STYLE_ENRICHMENT_RATIO) {
        owners.set(key, "regional");
      } else if (counts.han >= STYLE_MINIMUM_SOURCE_COUNT
        && hanRate >= regionalRate * STYLE_ENRICHMENT_RATIO) {
        owners.set(key, "han");
      } else {
        // Position characters with similar rates in both source pools stay
        // usable in either style as common/shared geographic vocabulary.
        owners.set(key, "shared");
      }
    }
    return owners;
  }

  function keepForStyle(owners, role, value, style) {
    const owner = owners.get(`${role}\u0000${value}`) || "shared";
    return owner === "shared" || owner === style;
  }

  function restrictLexiconToStyleCharacters(lexicon, style, owners) {
    if (style !== "han" && style !== "regional") return lexicon;
    lexicon.prefixes1 = restrictWeightedList(lexicon.prefixes1, (value) => keepForStyle(owners, "prefix1", value, style));
    lexicon.suffixes1 = restrictWeightedList(lexicon.suffixes1, (value) => keepForStyle(owners, "suffix1", value, style));
    lexicon.firstPositionLong = restrictWeightedList(lexicon.firstPositionLong, (value) => keepForStyle(owners, "firstPositionLong", value, style));
    lexicon.secondPositionLong = restrictWeightedList(lexicon.secondPositionLong, (value) => keepForStyle(owners, "secondPositionLong", value, style));
    lexicon.suffixes2 = restrictWeightedList(lexicon.suffixes2, (value) => keepForStyle(owners, "suffix2", value, style));
    lexicon.prefixes2 = restrictWeightedList(lexicon.prefixes2, (value) => {
      const chars = codePoints(value);
      return chars.length === 2
        && keepForStyle(owners, "firstPositionLong", chars[0], style)
        && keepForStyle(owners, "secondPositionLong", chars[1], style);
    });
    return lexicon;
  }

  class PlaceNameGenerator {
    constructor(data) {
      if (!data || typeof data !== "object") throw new TypeError("PlaceNameGenerator requires local country/category data.");
      this.data = data;
      this.lexicons = new Map();
      this.blacklists = new Map();
      this.adminBlacklists = new Map();
      this.diagnostics = [];
      this.lastGenerationDiagnostics = null;
      this.#build();
    }

    #build() {
      for (const country of Object.keys(this.data).filter((key) => key !== "blacklists")) {
        const countryNames = new Set(unpackFrontCodedNames(this.data.blacklists?.[country]));
        for (const name of unpackFrontCodedNames(this.data.blacklists?.derived?.[country])) countryNames.add(name);
      const adminNames = new Set(unpackFrontCodedNames(this.data.blacklists?.admin?.[country]));
      const adminDataset = this.data[country]?.admin;
      const adminRecords = Array.isArray(adminDataset) ? adminDataset : adminDataset?.records;
      for (const record of adminRecords || []) {
        // The admin dataset retains a small number of road-label aliases for
        // provenance and the broad all-name blacklist. They are explicitly
        // excluded from sampling and must not be treated as county-level
        // names here (for example, an alias named only “大街”).
        if (typeof record !== "string" && record.samplingEligible === false) continue;
        const rawName = typeof record === "string" ? record : record.rawName;
        const coreName = typeof record === "string" ? record : (record.coreName || record.rawName);
        if (typeof rawName === "string") adminNames.add(rawName);
        if (typeof coreName === "string") adminNames.add(coreName);
      }
      for (const name of adminNames) countryNames.add(name);
      this.adminBlacklists.set(country, adminNames);
      for (const category of CATEGORIES) {
        const dataset = this.data[country]?.[category];
        if (!dataset) continue;
        if (dataset.compactModel) {
          const compactLexicon = buildCompactCategoryLexicon(dataset, country, category, adminNames);
          this.lexicons.set(`${country}:${category}`, compactLexicon);
          continue;
        }
        const records = Array.isArray(dataset) ? dataset : dataset.records;
        const historicalRecords = Array.isArray(dataset.historicalRecords) ? dataset.historicalRecords : [];
        if (!Array.isArray(records)) throw new TypeError(`Missing records for ${country}/${category}.`);
        const styleRecords = new Map();
        for (const record of records) {
          const rawName = typeof record === "string" ? record : record.rawName;
          const coreName = typeof record === "string" ? record : (record.coreName || record.rawName);
          if (typeof rawName !== "string" || typeof coreName !== "string") continue;
          countryNames.add(rawName);
          countryNames.add(coreName);
          // Preserve every real form in the blacklist. Clear road-label
          // aliases may still be kept in the data for provenance but do not
            // contribute to city or neighborhood sampling statistics.
            if (typeof record !== "string" && record.samplingEligible === false) continue;
            // Regional-proxy street records are retained in countryNames for
            // blacklist coverage, but don't train the Han-style urban pool.
            if (country === "CN" && category === "urban"
              && typeof record !== "string" && record.nameStyle === "regional") continue;
            const style = country === "CN"
              ? (typeof record === "string" ? "han" : (record.nameStyle || "han"))
              : "default";
            if (!styleRecords.has(style)) styleRecords.set(style, []);
            styleRecords.get(style).push(record);
          }
          const styles = Array.from(styleRecords, ([name, styleNames]) => ({
            name,
            lexicon: buildCategoryLexicon(styleNames, country, category, name, adminNames),
          }));
          const historicalCharactersByStyle = dataset.historicalNovelCharactersByStyle || {};
          for (const style of styles) {
            style.lexicon.historicalPrefixes1 = buildHistoricalPrefixLexicon(historicalCharactersByStyle[style.name]);
          }
          if (country === "CN") {
            const ownership = positionStyleOwnership(styles);
            for (const style of styles) {
              restrictLexiconToStyleCharacters(style.lexicon, style.name, ownership);
            }
          }
          for (const style of styles) {
            style.lexicon.prefixes1WithHistory = combinePrefixWeights(
              style.lexicon.prefixes1, style.lexicon.historicalPrefixes1, 1,
            );
            style.lexicon.prefixes1WithBoostedHistory = combinePrefixWeights(
              style.lexicon.prefixes1, style.lexicon.historicalPrefixes1, COLLISION_HISTORICAL_WEIGHT_MULTIPLIER,
            );
            style.lexicon.historicalPrefixSet = new Set(style.lexicon.historicalPrefixes1.items.map((entry) => entry.value));
          }
          const aggregate = buildCategoryLexicon(Array.from(styleRecords.values()).flat(), country, category, "all", adminNames);
          const allHistoricalCharacters = Object.values(historicalCharactersByStyle).flat();
          aggregate.historicalPrefixes1 = buildHistoricalPrefixLexicon(allHistoricalCharacters);
          aggregate.prefixes1WithHistory = combinePrefixWeights(aggregate.prefixes1, aggregate.historicalPrefixes1, 1);
          aggregate.prefixes1WithBoostedHistory = combinePrefixWeights(
            aggregate.prefixes1, aggregate.historicalPrefixes1, COLLISION_HISTORICAL_WEIGHT_MULTIPLIER,
          );
          aggregate.historicalPrefixSet = new Set(aggregate.historicalPrefixes1.items.map((entry) => entry.value));
          aggregate.styles = styles;
          aggregate.rawRecordCount = records.length;
          aggregate.historicalTrainingRecordCount = historicalRecords.length;
          this.lexicons.set(`${country}:${category}`, aggregate);
        }
        this.blacklists.set(country, countryNames);
      }

      for (const [key, lexicon] of this.lexicons) {
        const allLexicons = [lexicon, ...lexicon.styles.map((style) => style.lexicon)];
        for (const entry of allLexicons.flatMap((item) => [...item.prefixes1.items, ...item.prefixes2.items])) {
          this.#recordPrefix(entry.value);
        }
        for (const entry of allLexicons.flatMap((item) => [...item.suffixes1.items, ...item.suffixes2.items])) {
          this.#recordSuffix(entry.value);
        }
      }
    }

    #recordPrefix(prefix) {
      const length = codePoints(prefix).length;
      if (length !== 1 && length !== 2) throw new Error(`Invalid learned prefix length: ${prefix}`);
    }

    #recordSuffix(suffix) {
      if (codePoints(suffix).length !== 1) throw new Error(`Invalid learned suffix length: ${suffix}`);
    }

    getDiagnostics() {
      const result = [];
      for (const [key, lexicon] of this.lexicons) {
        result.push({
          key,
          recordCount: lexicon.rawRecordCount,
          usableUniqueNames: lexicon.nameCount,
          prefix1Count: lexicon.prefixes1.items.length,
          prefix2Count: lexicon.prefixes2.items.length,
          suffix1Count: lexicon.suffixes1.items.length,
          suffix2Count: lexicon.suffixes2.items.length,
          historicalFirstPositionCharacterCount: lexicon.historicalPrefixes1?.items.length || 0,
          historicalFirstPositionCharacterWeight: 1,
          historicalCollisionWeight: COLLISION_HISTORICAL_WEIGHT_MULTIPLIER,
          lengthRatio: {
            prefix1: lexicon.oneCharacterPrefixes,
            prefix2: lexicon.twoCharacterPrefixes,
          },
          allPrefixesValid: [...lexicon.prefixes1.items, ...lexicon.prefixes2.items].every((item) => {
            const size = codePoints(item.value).length;
            return size === 1 || size === 2;
          }),
          allSuffixesValid: [...lexicon.suffixes1.items, ...lexicon.suffixes2.items].every((item) => codePoints(item.value).length === 1),
          styles: lexicon.styles.map(({ name, lexicon: styled }) => ({
            name,
            sourcePlaceFrequency: styled.sourcePlaceFrequency,
            usableUniqueNames: styled.nameCount,
            prefix1Count: styled.prefixes1.items.length,
            prefix2Count: styled.prefixes2.items.length,
            suffix1Count: styled.suffixes1.items.length,
            suffix2Count: styled.suffixes2.items.length,
            historicalFirstPositionCharacterCount: styled.historicalPrefixes1?.items.length || 0,
            historicalFirstPositionCharacterWeight: 1,
            historicalCollisionWeight: COLLISION_HISTORICAL_WEIGHT_MULTIPLIER,
          })),
        });
      }
      return result;
    }

    getLastGenerationDiagnostics() {
      return this.lastGenerationDiagnostics
        ? JSON.parse(JSON.stringify(this.lastGenerationDiagnostics))
        : null;
    }

    getBlacklist(country, category) {
      // Village/town names are numerous and the hard blocklist removes too
      // many useful combinations. CN urban names may overlap real street
      // names, but county-and-above names are blocked to avoid city-name parts
      // leaking into newly recombined neighborhood labels.
      if (category === "town") return new Set();
      if (country === "CN" && category === "urban") {
        return new Set(this.adminBlacklists.get(country) || []);
      }
      return new Set(this.blacklists.get(country) || []);
    }

    getLearnedUnits(country, category, nameStyle) {
      const lexicon = this.lexicons.get(`${country}:${category}`);
      if (!lexicon) throw new RangeError(`No dataset for country=${country}, category=${category}.`);
      const selectedLexicon = nameStyle
        ? lexicon.styles.find((style) => style.name === nameStyle)?.lexicon
        : lexicon;
      if (!selectedLexicon) throw new RangeError(`No style=${nameStyle} for country=${country}, category=${category}.`);
      return {
        prefix1: [...new Set([
          ...selectedLexicon.prefixes1.items.map((entry) => entry.value),
          ...(selectedLexicon.historicalPrefixes1?.items || []).map((entry) => entry.value),
        ])],
        historicalPrefix1: (selectedLexicon.historicalPrefixes1?.items || []).map((entry) => entry.value),
        prefix2: selectedLexicon.prefixes2.items.map((entry) => entry.value),
        suffix1: selectedLexicon.suffixes1.items.map((entry) => entry.value),
        suffix2: selectedLexicon.suffixes2.items.map((entry) => entry.value),
        suffixFromThreeCharacterNames: selectedLexicon.suffixesFromThreeCharacterNames.items.map((entry) => entry.value),
        firstPositionLong: selectedLexicon.firstPositionLong.items.map((entry) => entry.value),
        secondPositionLong: selectedLexicon.secondPositionLong.items.map((entry) => entry.value),
        // Backward-compatible union for callers that inspect the complete
        // one-character ending vocabulary.
        suffix: [...new Set([...selectedLexicon.suffixes1.items, ...selectedLexicon.suffixes2.items].map((entry) => entry.value))],
        leftParts: (selectedLexicon.leftParts?.items || []).map((entry) => entry.value),
        rightParts: (selectedLexicon.rightParts?.items || []).map((entry) => entry.value),
      };
    }

    generate(options) {
      const {
        country,
        category,
        count = 20,
        seed,
        excludeStyles = [],
        candidatePool = DEFAULT_CANDIDATE_POOL,
      } = options || {};
      const categoryLexicon = this.lexicons.get(`${country}:${category}`);
      if (!categoryLexicon) throw new RangeError(`No dataset for country=${country}, category=${category}.`);
      if (!Number.isInteger(count) || count < 0 || count > 50000) throw new RangeError("count must be an integer from 0 to 50,000.");
      if (!Number.isInteger(candidatePool) || candidatePool < 1 || candidatePool > 60) throw new RangeError("candidatePool must be from 1 to 60.");
      if (count === 0) {
        this.lastGenerationDiagnostics = {
          country, category, requestedCount: 0, rejectedModernNames: 0,
          uniqueTwoCharacterCollisions: 0, collisionRepairs: [], skippedRepairs: [], pendingRepairs: [],
        };
        return [];
      }

      const random = Random.createRandom(seed == null ? `${Date.now()}-${Math.random()}` : seed);
      const segmentedUrban = country === "CN" && category === "urban";
      const blacklist = category === "town"
        ? new Set()
        : (segmentedUrban
          ? (this.adminBlacklists.get(country) || new Set())
          : (this.blacklists.get(country) || new Set()));
      const collisionAwareAdmin = country === "CN" && category === "admin";
      const output = [];
      const outputSet = new Set();
      const collisionRepairs = [];
      const scheduledCollisions = new Set();
      const excludedStyles = new Set(Array.isArray(excludeStyles) ? excludeStyles : []);
      const diagnostics = {
        country,
        category,
        requestedCount: count,
        rejectedModernNames: 0,
        rejectedAabAbbNames: 0,
        historicalPrefixUses: 0,
        historicalBoostedPrefixUses: 0,
        uniqueTwoCharacterCollisions: 0,
        collisionRepairs: [],
        skippedRepairs: [],
        excludedStyles: [...excludedStyles],
        styleCounts: {},
      };
      let historicalBoostRemaining = 0;
      let activeStyles = categoryLexicon.styles.filter((style) =>
        style.lexicon.sourcePlaceFrequency > 0 && !excludedStyles.has(style.name));
      const recentByStyle = new Map(activeStyles.map((style) => [style.name, {
        prefixes: new Map(),
        suffixes: new Map(),
      }]));

      while (output.length < count && activeStyles.length) {
        const pendingRepair = collisionAwareAdmin ? collisionRepairs[0] : null;
        let styleEntry = pendingRepair
          ? activeStyles.find((style) => style.name === pendingRepair.nameStyle)
          : null;
        if (pendingRepair && !styleEntry) {
          diagnostics.skippedRepairs.push({
            candidate: pendingRepair.candidate,
            nameStyle: pendingRepair.nameStyle,
            position: pendingRepair.nextPosition === 0 ? "prefix" : "suffix",
            character: pendingRepair.chars[pendingRepair.nextPosition],
            reason: "source-style-no-longer-available",
          });
          collisionRepairs.shift();
          continue;
        }
        styleEntry ||= Random.weightedChoice(activeStyles.map((style) => ({
          value: style,
          weight: style.lexicon.sourcePlaceFrequency,
        })), random);
        if (!styleEntry) break;
        diagnostics.styleCounts[styleEntry.name] = (diagnostics.styleCounts[styleEntry.name] || 0) + 1;
        const lexicon = styleEntry.lexicon;
        const recent = recentByStyle.get(styleEntry.name);
        const observedOnePrefixShare = lexicon.oneCharacterPrefixes + lexicon.twoCharacterPrefixes > 0
          ? lexicon.oneCharacterPrefixes / (lexicon.oneCharacterPrefixes + lexicon.twoCharacterPrefixes)
          : (lexicon.prefixes1.items.length ? 1 : 0);
        // Keep the established two-character preference for high-level names,
        // but calculate the proportion independently for each naming style.
        const adminShortNameFloor = country === "CN" ? 0.88 : 0.80;
        const chineseTownShortNameFloor = 0.72;
        const onePrefixShare = category === "admin"
          ? Math.max(observedOnePrefixShare, adminShortNameFloor):
          category === "town" && country === "CN"
          ? Math.max(observedOnePrefixShare, chineseTownShortNameFloor):
          observedOnePrefixShare;
        const canMakeTwo = lexicon.prefixes1.items.length > 0 && lexicon.suffixes1.items.length > 0;
        const canMakeThreeByLongPositions = lexicon.firstPositionLong.items.length > 0
          && lexicon.secondPositionLong.items.length > 0 && lexicon.suffixes2.items.length > 0;
        const canAppendHanThree = country === "CN" && category === "admin" && styleEntry.name === "han"
          && canMakeTwo && lexicon.suffixesFromThreeCharacterNames.items.length > 0;
        const canMakeThree = canMakeThreeByLongPositions || canAppendHanThree;
        const effectiveOnePrefixShare = canMakeTwo && canMakeThree ? onePrefixShare : (canMakeTwo ? 1 : 0);
        const sampleLexeme = (list, recentMap) => sampleWeighted(list, recentMap, random);

        let mostRecentUrbanParts = null;
        let lastCandidateBoostEligible = false;
        const drawCandidate = (wantsTwoCharacterName, positionConstraint = null) => {
          lastCandidateBoostEligible = false;
          const samplePosition = (list, recentMap, role) => {
            if (!positionConstraint || positionConstraint.role !== role) return sampleLexeme(list, recentMap);
            const constrained = restrictWeightedList(list, (value) => value === positionConstraint.value);
            return sampleLexeme(constrained, recentMap);
          };
          const sampleTwoCharacterPrefix = () => {
            if (positionConstraint?.role === "prefix") {
              return samplePosition(lexicon.prefixes1, recent.prefixes, "prefix");
            }
            const boosted = historicalBoostRemaining > 0;
            const list = boosted ? lexicon.prefixes1WithBoostedHistory : lexicon.prefixes1WithHistory;
            lastCandidateBoostEligible = boosted;
            const prefix = sampleLexeme(list, recent.prefixes);
            if (prefix && lexicon.historicalPrefixSet?.has(prefix)) {
              diagnostics.historicalPrefixUses += 1;
              if (boosted) diagnostics.historicalBoostedPrefixUses += 1;
            }
            return prefix;
          };
          if (segmentedUrban) {
            // Draw the right morpheme by its observed frequency, then choose
            // a one- or two-character left part using the real conditional
            // distribution P(prefix length | right morpheme).
            const right = sampleLexeme(lexicon.rightParts, recent.suffixes);
            const observedLengths = right && lexicon.prefixLengthByRightPart.get(right);
            const lengthTotal = observedLengths ? observedLengths.one + observedLengths.two : 0;
            const leftLength = lengthTotal > 0 && random() * lengthTotal >= observedLengths.one ? 2 : 1;
            const left = sampleLexeme(lexicon.leftPartsByLength[leftLength], recent.prefixes);
            mostRecentUrbanParts = left && right ? { left, right } : null;
            return mostRecentUrbanParts ? left + right : null;
          }
          if (wantsTwoCharacterName && canMakeTwo) {
            const prefix = sampleTwoCharacterPrefix();
            const suffix = samplePosition(lexicon.suffixes1, recent.suffixes, "suffix");
            return prefix && suffix ? prefix + suffix : null;
          }
          if (canMakeThree) {
            if (canAppendHanThree && random() < HAN_THREE_CHAR_APPEND_SHARE) {
              const basePrefix = sampleTwoCharacterPrefix();
              const baseSuffix = sampleLexeme(lexicon.suffixes1, recent.suffixes);
              const tail = samplePosition(lexicon.suffixesFromThreeCharacterNames, recent.suffixes, "suffix");
              const baseName = basePrefix && baseSuffix ? basePrefix + baseSuffix : null;
              if (!baseName || !tail || blacklist.has(baseName)) return null;
              return baseName + tail;
            }
            // Every character position comes from a source name of this same
            // category and style, so Han-style and regional lexicons never mix.
            const first = samplePosition(lexicon.firstPositionLong, recent.prefixes, "prefix");
            const second = sampleLexeme(lexicon.secondPositionLong, recent.prefixes);
            const suffix = samplePosition(lexicon.suffixes2, recent.suffixes, "suffix");
            return first && second && suffix ? first + second + suffix : null;
          }
          if (canMakeTwo) {
            const prefix = sampleTwoCharacterPrefix();
            const suffix = sampleLexeme(lexicon.suffixes1, recent.suffixes);
            return prefix && suffix ? prefix + suffix : null;
          }
          return null;
        };

        if (collisionAwareAdmin) {
          const initialTwoCharacterChoice = random() < effectiveOnePrefixShare;
          let accepted = null;
          let acceptedParts = null;
          let acceptedBoostEligible = false;

          for (let draw = 0; draw < (collisionRepairs.length ? MAX_REPAIR_DRAW_ATTEMPTS : MAX_DRAW_ATTEMPTS); draw += 1) {
            const repair = collisionRepairs[0] || null;
            const positionConstraint = repair
              ? {
                role: repair.nextPosition === 0 ? "prefix" : "suffix",
                value: repair.chars[repair.nextPosition],
              }
              : null;
            // A forced character can have no remaining legal pair at one
            // length after modern-name filtering. Keep the empirical short
            // name bias, but let repair draws use the other observed length.
            const wantsTwoCharacterName = repair
              ? random() < effectiveOnePrefixShare
              : initialTwoCharacterChoice;
            const candidate = drawCandidate(wantsTwoCharacterName, positionConstraint);
            const candidateBoostEligible = lastCandidateBoostEligible;
            if (!candidate) continue;
            const chars = codePoints(candidate);
            if (haveRepeatChars(chars)) {
              diagnostics.rejectedAabAbbNames += 1;
              continue;
            }
            if ((chars.length !== 2 && chars.length !== 3)
              || chars.every((char) => char === chars[0])
              || !HAN.test(candidate)) continue;

            if (blacklist.has(candidate)) {
              diagnostics.rejectedModernNames += 1;
              // Only an unconstrained rejection opens a new repair pair. A
              // collision while fulfilling an existing pair is another
              // rejected attempt for that same next place; recursively
              // queueing it would make the queue grow faster than names can
              // satisfy it when the nationwide blacklist is dense.
              if (chars.length === 2 && !repair && !scheduledCollisions.has(candidate)) {
                scheduledCollisions.add(candidate);
                const pendingPositions = collisionRepairs.reduce((sum, item) => sum + (2 - item.nextPosition), 0);
                const firstOutputIndex = output.length + pendingPositions;
                const collision = {
                  candidate,
                  nameStyle: styleEntry.name,
                  chars,
                  nextPosition: 0,
                };
                collisionRepairs.push(collision);
                historicalBoostRemaining = Math.max(historicalBoostRemaining, COLLISION_HISTORICAL_BOOST_DRAWS);
                diagnostics.uniqueTwoCharacterCollisions += 1;
                diagnostics.collisionRepairs.push({
                  candidate,
                  nameStyle: styleEntry.name,
                  firstCharacter: chars[0],
                  lastCharacter: chars[1],
                  firstOutputIndex,
                  secondOutputIndex: firstOutputIndex + 1,
                });
              }
              // The rejected two-character name has now contributed a queued
              // positional repair, which constrains this retry if it is next.
              continue;
            }
            if (outputSet.has(candidate)) continue;

            accepted = candidate;
            acceptedParts = repair;
            acceptedBoostEligible = candidateBoostEligible;
            break;
          }

          if (!accepted && collisionRepairs.length) {
            const repair = collisionRepairs[0];
            const forced = repair.chars[repair.nextPosition];
            const matchingLongEndings = lexicon.suffixes2.items.filter((ending) => ending.value === forced);
            const candidates = new Set();
            let totalWeight = 0;
            let selected = null;
            const consider = (candidate, weight) => {
              const chars = codePoints(candidate);
              if (!Number.isFinite(weight) || weight <= 0
                || (chars.length !== 2 && chars.length !== 3)
                || !HAN.test(candidate)
                || haveRepeatChars(chars)
                || chars.every((char) => char === chars[0])
                || blacklist.has(candidate)
                || outputSet.has(candidate)
                || candidates.has(candidate)) return;
              if (repair.nextPosition === 0 && chars[0] !== forced) return;
              if (repair.nextPosition === 1 && chars[chars.length - 1] !== forced) return;
              candidates.add(candidate);
              totalWeight += weight;
              if (random() * totalWeight < weight) selected = candidate;
            };

            if (repair.nextPosition === 0) {
              for (const ending of lexicon.suffixes1.items) {
                consider(forced + ending.value, ending.baseWeight);
              }
              if (canAppendHanThree) {
                for (const baseEnding of lexicon.suffixes1.items) {
                  const baseName = forced + baseEnding.value;
                  if (blacklist.has(baseName)) continue;
                  for (const ending of lexicon.suffixesFromThreeCharacterNames.items) {
                    consider(baseName + ending.value, baseEnding.baseWeight * ending.baseWeight);
                  }
                }
              }
              for (const first of lexicon.firstPositionLong.items) {
                if (first.value !== forced) continue;
                for (const second of lexicon.secondPositionLong.items) {
                  for (const ending of matchingLongEndings) {
                    consider(first.value + second.value + ending.value,
                      first.baseWeight * second.baseWeight * ending.baseWeight);
                  }
                }
              }
            } else {
              const twoCharacterPrefixes = historicalBoostRemaining > 0
                ? lexicon.prefixes1WithBoostedHistory
                : lexicon.prefixes1WithHistory;
              for (const prefix of twoCharacterPrefixes.items) {
                for (const ending of lexicon.suffixes1.items) {
                  if (ending.value === forced) consider(prefix.value + ending.value, prefix.baseWeight);
                }
                if (canAppendHanThree) {
                  for (const baseEnding of lexicon.suffixes1.items) {
                    const baseName = prefix.value + baseEnding.value;
                    if (blacklist.has(baseName)) continue;
                    for (const ending of lexicon.suffixesFromThreeCharacterNames.items) {
                      if (ending.value === forced) {
                        consider(baseName + ending.value, prefix.baseWeight * baseEnding.baseWeight * ending.baseWeight);
                      }
                    }
                  }
                }
              }
              for (const first of lexicon.firstPositionLong.items) {
                for (const second of lexicon.secondPositionLong.items) {
                  for (const ending of matchingLongEndings) {
                    consider(first.value + second.value + ending.value,
                      first.baseWeight * second.baseWeight * ending.baseWeight);
                  }
                }
              }
            }

            if (selected) {
              accepted = selected;
              acceptedParts = repair;
              const chars = codePoints(selected);
              acceptedBoostEligible = repair.nextPosition === 1
                && chars.length === 2
                && historicalBoostRemaining > 0;
              if (chars.length === 2 && lexicon.historicalPrefixSet?.has(chars[0])) {
                diagnostics.historicalPrefixUses += 1;
                if (historicalBoostRemaining > 0) diagnostics.historicalBoostedPrefixUses += 1;
              }
            }
          }

      if (!accepted) {
            const unfulfilled = collisionRepairs[0];
            if (unfulfilled) {
              diagnostics.skippedRepairs.push({
                candidate: unfulfilled.candidate,
                nameStyle: unfulfilled.nameStyle,
                position: unfulfilled.nextPosition === 0 ? "prefix" : "suffix",
                character: unfulfilled.chars[unfulfilled.nextPosition],
                reason: "no-unique-nonblacklisted-name-found-in-retry-budget",
              });
              collisionRepairs.shift();
            } else {
              activeStyles = activeStyles.filter((style) => style.name !== styleEntry.name);
            }
            continue;
          }

          output.push(accepted);
          outputSet.add(accepted);
          if (acceptedBoostEligible) historicalBoostRemaining = Math.max(0, historicalBoostRemaining - 1);
          const chars = codePoints(accepted);
          const suffix = chars[chars.length - 1];
          decayRecentWeights(recent.prefixes);
          decayRecentWeights(recent.suffixes);
          for (const prefixChar of chars.slice(0, -1)) {
            recent.prefixes.set(prefixChar, (recent.prefixes.get(prefixChar) || 0) + 1);
          }
          recent.suffixes.set(suffix, (recent.suffixes.get(suffix) || 0) + 1);

          if (acceptedParts && collisionRepairs[0] === acceptedParts) {
            acceptedParts.nextPosition += 1;
            if (acceptedParts.nextPosition >= 2) collisionRepairs.shift();
          }
          continue;
        }

        const candidates = [];
        const urbanPartsByName = new Map();
        const pool = Math.max(candidatePool, 1);
        const wantsTwoCharacterName = !segmentedUrban && random() < effectiveOnePrefixShare;
        for (let draw = 0; draw < pool && draw < MAX_DRAW_ATTEMPTS; draw += 1) {
          const candidate = drawCandidate(wantsTwoCharacterName);
          if (!candidate) continue;
          const chars = codePoints(candidate);
          if (haveRepeatChars(chars)) {
            diagnostics.rejectedAabAbbNames += 1;
            continue;
          }
          const validLength = segmentedUrban
            ? chars.length >= 2 && chars.length <= 4
            : chars.length === 2 || chars.length === 3;
          if (!validLength || chars.every((char) => char === chars[0])) continue;
          if (!HAN.test(candidate)) continue;
          if (blacklist.has(candidate)) {
            if (segmentedUrban) diagnostics.rejectedModernNames += 1;
            continue;
          }
          if (outputSet.has(candidate)) continue;
          // Keep duplicate draws in the pool: repeated weighted picks preserve
          // the observed character-frequency probabilities.
          candidates.push(candidate);
          if (segmentedUrban && mostRecentUrbanParts) urbanPartsByName.set(candidate, mostRecentUrbanParts);
        }

        // When valid combinations are scarce, keep drawing until we find one
        // safe result or deterministically stop at the hard guard above.
        if (!candidates.length) {
          let fallback = null;
          for (let draw = 0; draw < MAX_DRAW_ATTEMPTS; draw += 1) {
            const candidate = drawCandidate(wantsTwoCharacterName);
            if (!candidate) break;
            const fallbackChars = codePoints(candidate);
            if (haveRepeatChars(fallbackChars)) {
              diagnostics.rejectedAabAbbNames += 1;
              continue;
            }
            const size = fallbackChars.length;
            const validLength = segmentedUrban ? size >= 2 && size <= 4 : size === 2 || size === 3;
            if (validLength && HAN.test(candidate) && !codePoints(candidate).every((char) => char === codePoints(candidate)[0])
              && !blacklist.has(candidate) && !outputSet.has(candidate)) {
              fallback = candidate;
              if (segmentedUrban && mostRecentUrbanParts) urbanPartsByName.set(candidate, mostRecentUrbanParts);
              break;
            }
            if (segmentedUrban && blacklist.has(candidate)) diagnostics.rejectedModernNames += 1;
          }
          if (!fallback && candidates.length === 0) {
            // A small style pool can run out while the other style still has
            // valid names; retire only the exhausted pool and keep generating.
            activeStyles = activeStyles.filter((style) => style.name !== styleEntry.name);
            continue;
          }
          if (fallback) candidates.push(fallback);
        }

        const chosen = Scorer.chooseFromPool(candidates, random);
        if (!chosen) continue;
        output.push(chosen);
        outputSet.add(chosen);
        const chars = codePoints(chosen);
        const suffix = chars[chars.length - 1];
        // Recent-use damping must fade with subsequent results. Keeping a
        // lifetime counter makes frequent, useful characters progressively
        // impossible in long batches and drifts away from source frequencies.
        decayRecentWeights(recent.prefixes);
        decayRecentWeights(recent.suffixes);
        if (segmentedUrban) {
          const parts = urbanPartsByName.get(chosen);
          if (parts) {
            recent.prefixes.set(parts.left, (recent.prefixes.get(parts.left) || 0) + 1);
            recent.suffixes.set(parts.right, (recent.suffixes.get(parts.right) || 0) + 1);
          }
        } else {
          for (const prefixChar of chars.slice(0, -1)) {
            recent.prefixes.set(prefixChar, (recent.prefixes.get(prefixChar) || 0) + 1);
          }
          recent.suffixes.set(suffix, (recent.suffixes.get(suffix) || 0) + 1);
        }
      }

      diagnostics.pendingRepairs = collisionRepairs.map((repair) => ({
        candidate: repair.candidate,
        nameStyle: repair.nameStyle,
        nextRequiredPosition: repair.nextPosition === 0 ? "prefix" : "suffix",
        nextRequiredCharacter: repair.chars[repair.nextPosition],
      }));
      this.lastGenerationDiagnostics = diagnostics;
      if (output.length === 0) throw new Error(`No new fictional name could be built for ${country}/${category}.`);

      return output;
    }
  }

  return { PlaceNameGenerator, codePoints };
});
