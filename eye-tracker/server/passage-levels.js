'use strict';
// Reading levels of the academy's passage pool (ebs_passages_simplified.grade_level) and the grade
// bands each level is offered in. One level may belong to two bands (중3~고1 is read in middle and
// high school); the passage is stored once and listed in both. Shared by the importer
// (scripts/import-passages.js), the server (server/passages.js) and the reading page (via the API).

const GRADE_BANDS = Object.freeze(['elementary', 'middle', 'high']);

const LEVELS = Object.freeze([
  { key: 'elem_13', label: '초1~3', bands: ['elementary'] },
  { key: 'elem_45', label: '초4~5', bands: ['elementary'] },
  { key: 'elem_6', label: '초6', bands: ['elementary'] },
  { key: 'mid_12', label: '중1~2', bands: ['middle'] },
  { key: 'mid3_high1', label: '중3~고1', bands: ['middle', 'high'] },
  { key: 'high_23', label: '고2~3', bands: ['high'] },
].map((l) => Object.freeze({ ...l, bands: Object.freeze(l.bands) })));

const LEVEL_BY_KEY = new Map(LEVELS.map((l) => [l.key, l]));

// Levels of a band, easiest first.
const BAND_LEVELS = Object.freeze(Object.fromEntries(GRADE_BANDS.map((b) => [
  b, Object.freeze(LEVELS.filter((l) => l.bands.includes(b)).map((l) => l.key)),
])));

// The level a student of the band reads when nobody chooses (the band's usual level).
const DEFAULT_LEVEL = Object.freeze({ elementary: 'elem_45', middle: 'mid_12', high: 'mid3_high1' });

const isLevel = (key) => typeof key === 'string' && LEVEL_BY_KEY.has(key);
const levelLabel = (key) => (isLevel(key) ? LEVEL_BY_KEY.get(key).label : null);
const levelBands = (key) => (isLevel(key) ? LEVEL_BY_KEY.get(key).bands : []);
// The band whose font size and line height a passage of this level is stored with.
const primaryBand = (key) => levelBands(key)[0] ?? null;

// FNV-1a 32-bit: a small, stable string hash for deterministic orderings (not for security).
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

module.exports = {
  GRADE_BANDS, LEVELS, BAND_LEVELS, DEFAULT_LEVEL, isLevel, levelLabel, levelBands, primaryBand, fnv1a,
};
