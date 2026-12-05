'use strict';
// The passage set, loaded once at start-up.
//   data/passages.json (or the file named by PASSAGES_FILE) has one list per grade band
//   ({elementary|middle|high: [{id,title,kind,fontPx,lineHeight,text}]}: the fixed reference
//   passages and the original sample passages) and, once the academy pool has been imported
//   (scripts/import-passages.js, docs/passages.md), a "pool" list of kind 'new' passages
//   [{id,title,kind,level,chars,fontPx,lineHeight,text}] stored once each. A pool passage is
//   offered in every band of its level (server/passage-levels.js), shown with that band's font
//   size and line height.
// Lists never carry pool text (metadata only); one passage's text comes from getPassage(id, band).
const fs = require('node:fs');
const path = require('node:path');
const { GRADE_BANDS, BAND_LEVELS, isLevel, levelBands, levelLabel } = require('./passage-levels');

const DEFAULT_FILE = path.join(__dirname, '..', 'data', 'passages.json');
const META_FIELDS = ['id', 'title', 'kind', 'level', 'chars'];

function createPassageStore(data) {
  if (!data || typeof data !== 'object') throw new Error('passages: the file must hold a JSON object');
  const bandLists = {};
  const style = {};
  const byId = new Map(); // id -> { passage, bands }
  for (const band of GRADE_BANDS) {
    const list = Array.isArray(data[band]) ? data[band] : [];
    bandLists[band] = list;
    const ref = list.find((p) => p.kind === 'reference') ?? list[0];
    style[band] = ref ? { fontPx: ref.fontPx, lineHeight: ref.lineHeight } : null;
    for (const p of list) {
      const seen = byId.get(p.id);
      if (seen) seen.bands.push(band);
      else byId.set(p.id, { passage: p, bands: [band] });
    }
  }

  const pool = Array.isArray(data.pool) ? data.pool : [];
  const poolByLevel = new Map(Object.values(BAND_LEVELS).flat().map((l) => [l, []]));
  for (const p of pool) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.text !== 'string' || !isLevel(p.level)) {
      throw new Error(`passages: pool entry ${p && p.id} needs a string id, a text and a known level`);
    }
    if (byId.has(p.id)) throw new Error(`passages: duplicate id ${p.id}`);
    const entry = { passage: p, bands: [...levelBands(p.level)], pool: true };
    byId.set(p.id, entry);
    poolByLevel.get(p.level).push(entry);
  }
  const meta = (p) => Object.fromEntries(META_FIELDS.filter((f) => p[f] !== undefined).map((f) => [f, p[f]]));

  return {
    GRADE_BANDS,
    poolSize: pool.length,
    // The band list as before (full sample/reference passages) plus the band's pool passages as
    // metadata only. Copies, so callers can't mutate the shared data.
    listPassages(gradeBand) {
      if (!GRADE_BANDS.includes(gradeBand)) return [];
      const own = bandLists[gradeBand].map((p) => ({ ...p }));
      const fromPool = BAND_LEVELS[gradeBand].flatMap((l) => poolByLevel.get(l).map((e) => meta(e.passage)));
      return own.concat(fromPool);
    },
    // One passage with its text. With a band: null unless the passage is offered in that band, and
    // a pool passage takes that band's font size and line height.
    getPassage(id, gradeBand) {
      const e = typeof id === 'string' ? byId.get(id) : undefined;
      if (!e) return null;
      if (gradeBand !== undefined && !e.bands.includes(gradeBand)) return null;
      const p = { ...e.passage };
      const s = e.pool && gradeBand !== undefined ? style[gradeBand] : null;
      if (s) Object.assign(p, s);
      return p;
    },
    inBand(id, gradeBand) {
      const e = typeof id === 'string' ? byId.get(id) : undefined;
      return Boolean(e && e.bands.includes(gradeBand));
    },
    // Pool passage ids of a level, in the stored order.
    poolIds(level) {
      return isLevel(level) ? poolByLevel.get(level).map((e) => e.passage.id) : [];
    },
    // The reading level of a passage for reports: a pool passage's level (elem_13 ...), otherwise
    // the grade band its list belongs to (reference and sample passages); unknown id -> null.
    passageLevel(id) {
      const e = typeof id === 'string' ? byId.get(id) : undefined;
      if (!e) return null;
      return e.pool ? e.passage.level : e.bands[0] ?? null;
    },
    poolMeta(id) {
      const e = typeof id === 'string' ? byId.get(id) : undefined;
      return e && e.pool ? meta(e.passage) : null;
    },
    levelsOf(gradeBand) {
      return (BAND_LEVELS[gradeBand] || []).map((l) => ({ level: l, label: levelLabel(l), count: poolByLevel.get(l).length }));
    },
  };
}

// A file in use must hold our passage set: every grade band has its reference passage. Any other
// JSON (the academy export saved under the pool's name) would start the app with nothing to read.
function loadPassageFile(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const band of GRADE_BANDS) {
    if (!data || !Array.isArray(data[band]) || !data[band].some((p) => p && p.kind === 'reference')) {
      throw new Error(`passages: ${file} has no reference passage for ${band}; is it a passage set made by scripts/import-passages.js?`);
    }
  }
  return createPassageStore(data);
}

const store = loadPassageFile(process.env.PASSAGES_FILE || DEFAULT_FILE);

module.exports = {
  GRADE_BANDS,
  listPassages: store.listPassages,
  getPassage: store.getPassage,
  inBand: store.inBand,
  poolIds: store.poolIds,
  poolMeta: store.poolMeta,
  passageLevel: store.passageLevel,
  levelsOf: store.levelsOf,
  poolSize: store.poolSize,
  createPassageStore,
  loadPassageFile,
};
