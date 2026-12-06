(function (root, factory) {
  const randomModule = typeof module !== "undefined" && module.exports
    ? require("./random.js")
    : root.PlaceNameRandom;
  const api = factory(randomModule);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.LatinPlaceNameGeneratorModule = api;
  root.LatinPlaceNameGenerator = api.LatinPlaceNameGenerator;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Random) {
  "use strict";

  const STYLE_IDS = ["english", "french", "spanish-portuguese", "italian", "germanic-nordic", "slavic-cyrillic"];
  const CONTEXT = "\u0002";
  const END = "\u0003";
  const LATIN_LETTERS = /^\p{Script=Latin}[\p{Script=Latin}'’ .-]*$/u;
  const CYRILLIC_LETTERS = /^\p{Script=Cyrillic}[\p{Script=Cyrillic}'’ .-]*$/u;
  const RECENT_DECAY = 0.72;
  const MAX_WORD_ATTEMPTS = 60;
  const MAX_NAME_ATTEMPTS = 500;
  const PARTICLE_HINTS = {
    english: ["new", "old", "north", "south", "east", "west", "upper", "lower", "great", "little", "st", "fort", "port", "mount"],
    french: ["saint", "sainte", "mont", "ville", "sur", "sous", "en", "les", "le", "la", "du", "des", "de", "aux", "l", "grand", "grande", "petit", "petite", "vieux", "vieille", "neuf", "neuve"],
    "spanish-portuguese": ["san", "santa", "santo", "bueno", "buena", "buenos", "buenas", "nuevo", "nueva", "nuevos", "nuevas", "novo", "nova", "novos", "novas", "alto", "alta", "altos", "altas", "grande", "grandes", "viejo", "vieja", "viejos", "viejas", "villa", "vila", "puerto", "porto", "são", "valle", "de", "del", "la", "las", "los", "do", "da", "dos", "das"],
    italian: ["monte", "castel", "san", "santa", "di", "del", "della", "delle", "dei", "degli", "dell", "nuovo", "nuova", "nuovi", "nuove", "vecchio", "vecchia", "vecchi", "vecchie", "alto", "alta", "alti", "alte", "basso", "bassa"],
    "germanic-nordic": ["bad", "sankt", "st", "neu", "alt", "ober", "unter", "nord", "süd", "syd", "west", "ost", "van", "von", "ter", "den"],
  };

  function points(value) { return Array.from(String(value)); }
  function normalizeName(value) {
    return String(value == null ? "" : value).normalize("NFC").trim()
      .replace(/[‘’]/gu, "'").replace(/[‐‑‒–—−]/gu, "-")
      .replace(/\s+/gu, " ").replace(/\s*([-' ])\s*/gu, "$1");
  }
  function canonical(value) { return normalizeName(value).toLowerCase(); }
  function weightedChoice(counts, random, recent) {
    let total = 0;
    const items = [];
    for (const [value, rawWeight] of counts) {
      const penalty = recent ? (1 + (recent.get(value) || 0) * 0.65) : 1;
      const weight = rawWeight / penalty;
      if (weight > 0) { total += weight; items.push([value, weight]); }
    }
    if (!items.length || total <= 0) return null;
    let target = random() * total;
    for (const [value, weight] of items) {
      target -= weight;
      if (target < 0) return value;
    }
    return items[items.length - 1][0];
  }
  function increment(map, key, amount = 1) { map.set(key, (map.get(key) || 0) + amount); }
  function decay(map) {
    for (const [key, weight] of map) {
      const next = weight * RECENT_DECAY;
      if (next < 0.08) map.delete(key); else map.set(key, next);
    }
  }
  function isCyrillicStyle(style) { return style === "slavic-cyrillic"; }
  function isWord(value, style) { return (isCyrillicStyle(style) ? CYRILLIC_LETTERS : LATIN_LETTERS).test(value); }
  function tokenParts(name, style) {
    return isCyrillicStyle(style)
      ? name.match(/[\p{Script=Cyrillic}]+|[^\p{Script=Cyrillic}]+/gu) || []
      : name.match(/[\p{Script=Latin}]+|[^\p{Script=Latin}]+/gu) || [];
  }

  function ngramLogScore(word, transitions, vocabularySize, totals = null) {
    const chars = [CONTEXT, ...points(word), END];
    let log = 0;
    let count = 0;
    for (let i = 0; i < chars.length - 1; i += 1) {
      const context = chars.slice(Math.max(0, i - 2), i + 1).join("");
      const next = chars[i + 1];
      const counts = transitions.get(context);
      if (!counts) return -Infinity;
      const total = totals?.get(context) ?? Array.from(counts.values()).reduce((sum, value) => sum + value, 0);
      const smoothing = 0.15;
      log += Math.log(((counts.get(next) || 0) + smoothing) / (total + smoothing * (vocabularySize + 1)));
      count += 1;
    }
    return count ? log / count : -Infinity;
  }

  function isVowel(char, style) {
    return isCyrillicStyle(style)
      ? /[аеёиоуыэюяієїў]/iu.test(char)
      : /[aeiouyàáâäãåæèéêëìíîïòóôöõøùúûüýÿ]/iu.test(char);
  }
  function maxRun(word, predicate) {
    let maximum = 0;
    let current = 0;
    for (const char of points(word)) {
      if (predicate(char)) { current += 1; maximum = Math.max(maximum, current); }
      else current = 0;
    }
    return maximum;
  }

  function encodeFrequencyRecords(records) {
    let previous = [];
    let packed = "";
    for (const record of records) {
      const name = normalizeName(typeof record === "string" ? record : record?.rawName);
      if (!name) continue;
      const namePoints = points(name);
      let common = 0;
      while (common < previous.length && common < namePoints.length
        && previous[common] === namePoints[common]) common += 1;
      const frequency = typeof record === "string" ? 1 : Math.max(1, Number(record.frequency) || 1);
      packed += common.toString(36) + namePoints.slice(common).join("") + "/" + frequency + ";";
      previous = namePoints;
    }
    return packed;
  }

  function decodeFrequencyRecords(packed) {
    const records = [];
    let previous = [];
    let start = 0;
    for (let index = 0; index < packed.length; index += 1) {
      if (packed[index] !== ";") continue;
      const token = packed.slice(start, index);
      const slash = token.lastIndexOf("/");
      const common = Number.parseInt(token[0], 36);
      const frequency = Number(token.slice(slash + 1));
      if (slash < 1 || !Number.isInteger(common) || common > previous.length
        || !Number.isFinite(frequency) || frequency < 1) {
        throw new Error("Malformed compact Latin training records.");
      }
      const namePoints = previous.slice(0, common).concat(points(token.slice(1, slash)));
      const rawName = namePoints.join("");
      records.push({ rawName, frequency });
      previous = namePoints;
      start = index + 1;
    }
    if (start !== packed.length) throw new Error("Truncated compact Latin training records.");
    return records;
  }

  function encodeFrontCodedNames(names) {
    const sorted = Array.from(new Set(names)).sort();
    let previous = [];
    let packed = "";
    for (const name of sorted) {
      const current = points(name);
      let common = 0;
      while (common < previous.length && common < current.length
        && previous[common] === current[common]) common += 1;
      packed += common.toString(36) + current.slice(common).join("") + ";";
      previous = current;
    }
    return packed;
  }

  function decodeFrontCodedNames(packed) {
    const names = [];
    let previous = [];
    let start = 0;
    for (let index = 0; index < packed.length; index += 1) {
      if (packed[index] !== ";") continue;
      const token = packed.slice(start, index);
      const common = Number.parseInt(token[0], 36);
      if (!Number.isInteger(common) || common > previous.length) {
        throw new Error("Malformed compact Latin blacklist.");
      }
      previous = previous.slice(0, common).concat(points(token.slice(1)));
      names.push(previous.join(""));
      start = index + 1;
    }
    if (start !== packed.length) throw new Error("Truncated compact Latin blacklist.");
    return names;
  }

  function buildModel(input, style) {
    const records = Array.isArray(input) ? input
      : (input?.packedRecords ? decodeFrequencyRecords(input.packedRecords) : (input?.records || []));
    const deduped = new Map();
    for (const item of records) {
      const rawName = typeof item === "string" ? item : item?.rawName;
      const name = normalizeName(rawName);
      if (!name || !isWord(name, style) || points(name).length > 70) continue;
      const key = name.toLowerCase();
      if (!deduped.has(key)) deduped.set(key, { name, frequency: typeof item === "string" ? 1 : Math.max(1, Number(item.frequency) || 1) });
      else deduped.get(key).frequency += typeof item === "string" ? 1 : Math.max(1, Number(item.frequency) || 1);
    }

    const wordCounts = new Map();
    const sourceWordShapes = [];
    const charTransitions = new Map();
    const charUnigrams = new Map();
    const lengthCounts = new Map();
    const structureCounts = new Map();
    const structureSlotCounts = new Map();
    const wordShapes = new Map();
    const leadingNameCounts = new Map();
    const leadingPlaceFrequencies = new Map();
    const blacklistSource = Array.isArray(input?.blacklist) ? input.blacklist
      : (input?.blacklistExtrasPacked ? decodeFrontCodedNames(input.blacklistExtrasPacked)
        : (input?.blacklistExtras || []));
    const blacklist = new Set(blacklistSource.map(canonical));
    for (const [key, row] of deduped) {
      blacklist.add(key);
      const frequency = row.frequency;
      const tokens = tokenParts(row.name, style);
      // These tokens feed both training passes. Keep the original spelling
      // for fixed particles, and classify/lowercase each token just once.
      row.tokens = tokens.map(token => ({ token, word: isWord(token, style) ? token.toLowerCase() : null }));
      const firstWord = row.tokens.find(item => item.word)?.word;
      if (firstWord) {
        increment(leadingNameCounts, firstWord, 1);
        increment(leadingPlaceFrequencies, firstWord, frequency);
      }
      for (const { word: lower } of row.tokens) {
        if (!lower) continue;
        increment(wordCounts, lower, frequency);
        let shape = wordShapes.get(lower);
        if (!shape) {
          shape = { consonants: maxRun(lower, (char) => !isVowel(char, style)), vowels: maxRun(lower, (char) => isVowel(char, style)) };
          wordShapes.set(lower, shape);
        }
        sourceWordShapes.push(shape);
        const letters = points(lower);
        increment(lengthCounts, letters.length, frequency);
        const chars = [CONTEXT, ...letters, END];
        for (let i = 0; i < chars.length - 1; i += 1) {
          const from = chars.slice(Math.max(0, i - 2), i + 1).join("");
          const to = chars[i + 1];
          if (!charTransitions.has(from)) charTransitions.set(from, new Map());
          increment(charTransitions.get(from), to, frequency);
          if (to !== END) increment(charUnigrams, to, frequency);
        }
      }
    }

    // Only frequently observed, short tokens become fixed grammatical
    // particles. This derives connector inventory from source data.
    const particles = new Set((PARTICLE_HINTS[style] || []).filter((word) => wordCounts.has(word)));
    for (const [word, frequency] of wordCounts) {
      if (points(word).length <= 3 && frequency >= 5) particles.add(word);
    }

    // Learn recurring leading place-name elements from this country corpus.
    // Keeping a frequent first token fixed conditions the following word on
    // the same observed construction (e.g. Santa + attested Santa-name tails)
    // instead of cross-pairing unrelated word forms.
    for (const [word, distinctNames] of leadingNameCounts) {
      if (distinctNames >= 2 && leadingPlaceFrequencies.get(word) >= 2) particles.add(word);
    }

    // Rebuild structures after discovering corpus-wide particle frequencies.
    for (const row of deduped.values()) {
      const variableWords = [];
      const template = row.tokens.map(({ token, word }) => {
        if (!word) return token;
        if (particles.has(word)) return `\u0001${token}`;
        variableWords.push(word);
        return "\u0000";
      }).join("");
      const generatedWordCount = variableWords.length;
      if (generatedWordCount >= 1 && generatedWordCount <= 2) {
        increment(structureCounts, template, row.frequency);
        if (!structureSlotCounts.has(template)) {
          structureSlotCounts.set(template, Array.from({ length: generatedWordCount }, () => new Map()));
        }
        const slots = structureSlotCounts.get(template);
        variableWords.forEach((word, index) => increment(slots[index], word, row.frequency));
      }
    }
    const contextTotals = new Map();
    for (const [context, counts] of charTransitions) {
      let total = 0;
      for (const count of counts.values()) total += count;
      contextTotals.set(context, total);
    }
    const trainingScores = Array.from(wordCounts.keys(), (word) => ngramLogScore(word, charTransitions, charUnigrams.size, contextTotals))
      .filter(Number.isFinite).sort((a, b) => a - b);
    const minimumShapeScore = trainingScores.length
      ? trainingScores[Math.floor((trainingScores.length - 1) * 0.1)]
      : -Infinity;
    const consonantRuns = sourceWordShapes.map((shape) => shape.consonants).sort((a, b) => a - b);
    const vowelRuns = sourceWordShapes.map((shape) => shape.vowels).sort((a, b) => a - b);
    return {
      records: deduped.size,
      style,
      blacklist,
      transitions: charTransitions,
      lengths: lengthCounts,
      structures: structureCounts,
      structureSlots: structureSlotCounts,
      particles,
      minShapeScore: minimumShapeScore,
      vocabularySize: charUnigrams.size,
      maxConsonantRun: consonantRuns.length ? consonantRuns[Math.floor((consonantRuns.length - 1) * 0.98)] : 4,
      maxVowelRun: vowelRuns.length ? vowelRuns[Math.floor((vowelRuns.length - 1) * 0.98)] : 3,
      sourceFrequency: Array.from(deduped.values()).reduce((total, row) => total + row.frequency, 0),
    };
  }

  function sampleChar(model, context, random) {
    const smoothed = new Map();
    const backoffWeights = { 3: 0.12, 2: 6, 1: 0.18 };
    for (let size = 3; size >= 1; size -= 1) {
      const key = context.slice(-size).join("");
      const counts = model.transitions.get(key);
      if (!counts) continue;
      for (const [letter, weight] of counts) increment(smoothed, letter, weight * backoffWeights[size]);
    }
    return weightedChoice(smoothed, random);
  }
  function sampleWord(model, random, recent) {
    const desiredLength = weightedChoice(model.lengths, random, recent.lengths) || 6;
    for (let attempt = 0; attempt < MAX_WORD_ATTEMPTS; attempt += 1) {
      const chars = [CONTEXT];
      for (let step = 0; step < 16; step += 1) {
        const next = sampleChar(model, chars, random);
        if (!next) break;
        if (next === END) break;
        chars.push(next);
      }
      const word = chars.slice(1).join("");
      if (!word || points(word).length < 5 || points(word).length > 14 || !isWord(word, model.style)) continue;
      // Length is a soft match. It prevents Markov chains from collapsing into
      // short fragments while retaining naturally longer compound roots.
      const actualLength = points(word).length;
      if (Math.abs(actualLength - desiredLength) > 2) continue;
      const normalized = word.toLocaleLowerCase("und");
      if (model.particles.has(normalized)
        || ngramLogScore(normalized, model.transitions, model.vocabularySize) < model.minShapeScore) continue;
      const letters = points(normalized);
      const vowels = letters.filter((char) => isVowel(char, model.style)).length;
      if (vowels < 2 || letters.length - vowels < 2
        || maxRun(normalized, (char) => !isVowel(char, model.style)) > model.maxConsonantRun
        || maxRun(normalized, (char) => isVowel(char, model.style)) > model.maxVowelRun) continue;
      return word;
    }
    return null;
  }
  function titleWord(word) {
    const chars = points(word);
    return chars.length ? chars[0].toLocaleUpperCase("und") + chars.slice(1).join("") : word;
  }
  function romanceAgreementClass(word) {
    const lower = canonical(word);
    if (lower.endsWith("as")) return "feminine-plural";
    if (lower.endsWith("os")) return "masculine-plural";
    if (lower.endsWith("a")) return "feminine-singular";
    if (lower.endsWith("o")) return "masculine-singular";
    return null;
  }
  function slavicAdjectiveClass(word) {
    const lower = canonical(word);
    if (/(?:ая|яя|ска|цка)$/.test(lower)) return "feminine";
    if (/(?:ое|ее|ско|цко)$/.test(lower)) return "neuter";
    if (/(?:ые|ие|ски|цки)$/.test(lower)) return "plural";
    if (/(?:ый|ий|ой|ский|цкий)$/.test(lower)) return "masculine";
    return null;
  }
  function slavicNounClass(word) {
    const lower = canonical(word);
    if (/[оеё]$/u.test(lower)) return "neuter";
    if (/[ыиі]$/u.test(lower)) return "plural";
    if (/[ая]$/u.test(lower)) return "feminine";
    if (/[ь]$/u.test(lower)) return null;
    if (/[й]$/u.test(lower)) return "masculine";
    return /\p{Script=Cyrillic}$/u.test(lower) ? "masculine" : null;
  }
  function hasObviousAgreementConflict(style, words) {
    if (style === "slavic-cyrillic") {
      for (let index = 0; index < words.length - 1; index += 1) {
        const adjective = slavicAdjectiveClass(words[index]);
        const noun = slavicNounClass(words[index + 1]);
        if (adjective && noun && adjective !== noun) return true;
      }
      return false;
    }
    if (style !== "spanish-portuguese" && style !== "italian") return false;
    for (let index = 0; index < words.length - 1; index += 1) {
      const left = romanceAgreementClass(words[index]);
      const right = romanceAgreementClass(words[index + 1]);
      if (left && right && left !== right) return true;
    }
    return false;
  }
  function renderStructure(template, model, random, recent) {
    const tokens = template.split(/(\u0000|\u0001[^\u0001\u0000]+)/u);
    let result = "";
    const generatedWords = [];
    const agreementWords = [];
    let slotIndex = 0;
    for (const token of tokens) {
      if (!token) continue;
      if (token === "\u0000") {
        const slotPool = template === "\u0000" ? null : model.structureSlots.get(template)?.[slotIndex];
        const generated = slotPool?.size
          ? weightedChoice(slotPool, random, recent.words)
          : sampleWord(model, random, recent);
        if (!generated) return null;
        result += titleWord(generated);
        generatedWords.push(generated);
        agreementWords.push(generated);
        slotIndex += 1;
      } else if (token.startsWith("\u0001")) {
        const fixed = token.slice(1);
        result += fixed;
        agreementWords.push(...tokenParts(fixed, model.style).filter((word) => isWord(word, model.style)));
      } else {
        result += token;
      }
    }
    return { name: normalizeName(result), words: generatedWords, agreementWords };
  }

  class LatinPlaceNameGenerator {
    constructor(data) {
      if (!data || typeof data !== "object") throw new TypeError("LatinPlaceNameGenerator requires bundled Latin settlement data.");
      this.styles = new Map();
      this.realNameBlacklist = new Set();
      this.diagnostics = [];
      for (const style of STYLE_IDS) {
        const styleData = data[style];
        if (!styleData) continue;
        const rawModels = styleData.models || {};
        const models = new Map();
        for (const [id, value] of Object.entries(rawModels)) {
          const model = buildModel(value, style);
          if (model.records) {
            for (const name of model.blacklist) this.realNameBlacklist.add(name);
            const modelWeight = style === "slavic-cyrillic" ? Math.sqrt(model.sourceFrequency) : model.sourceFrequency;
            models.set(id, { id, model, label: value.label || id, weight: modelWeight });
          }
        }
        if (models.size) this.styles.set(style, models);
      }
    }

    getDiagnostics() {
      return STYLE_IDS.map((style) => ({
        style,
        models: Array.from(this.styles.get(style) || [], ([id, entry]) => ({
          id, label: entry.label, uniqueNames: entry.model.records, sourcePlaceFrequency: entry.model.sourceFrequency,
          particles: entry.model.particles.size,
        })),
      }));
    }

    generate({ style, count = 20, seed } = {}) {
      if (!STYLE_IDS.includes(style)) throw new RangeError(`Unknown Latin style: ${style}`);
      if (!Number.isInteger(count) || count < 0 || count > 50000) throw new RangeError("count must be an integer from 0 to 50,000.");
      if (count === 0) return [];
      const available = this.styles.get(style);
      if (!available?.size) throw new RangeError(`No bundled settlement data for style=${style}.`);
      const random = Random.createRandom(seed == null ? `${Date.now()}-${Math.random()}` : seed);
      const modelEntries = Array.from(available.values());
      // A generated batch uses one source-country submodel throughout, so
      // orthography and grammar do not drift between neighboring names.
      const selected = Random.weightedChoice(modelEntries.map((entry) => ({ value: entry, weight: entry.weight })), random);
      const model = selected.model;
      const recent = { words: new Map(), lengths: new Map(), templates: new Map() };
      const output = [];
      const outputSet = new Set();
      for (let attempt = 0; attempt < count * MAX_NAME_ATTEMPTS && output.length < count; attempt += 1) {
        const template = weightedChoice(model.structures, random, recent.templates);
        if (!template) break;
        const rendered = renderStructure(template, model, random, recent);
        const candidate = rendered?.name;
        if (!candidate || !isWord(candidate, style) || points(candidate).length < 3 || points(candidate).length > 70) continue;
        if (hasObviousAgreementConflict(style, rendered.agreementWords)) continue;
        const key = canonical(candidate);
        if (this.realNameBlacklist.has(key) || outputSet.has(key)) continue;
        output.push(candidate);
        outputSet.add(key);
        for (const word of rendered.words) {
          increment(recent.words, word, 1);
          increment(recent.lengths, points(word).length, 1);
        }
        decay(recent.words);
        decay(recent.lengths);
        increment(recent.templates, template, 1);
        decay(recent.templates);
      }
      if (output.length !== count) {
        throw new Error(`Could only generate ${output.length} unique names for ${style}; source model ${selected.id} needs more varied training data.`);
      }
      return output;
    }
  }

  return {
    LatinPlaceNameGenerator, STYLE_IDS, normalizeName, canonical, buildModel,
    encodeFrequencyRecords, encodeFrontCodedNames, hasObviousAgreementConflict,
  };
});
