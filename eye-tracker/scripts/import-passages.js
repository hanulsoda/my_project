#!/usr/bin/env node
'use strict';
// Builds the reading pool from the academy export (deploy/academy-site/reading_passages_export.php,
// mode=export&table=ebs_passages_simplified) and writes it into a passages file next to the
// existing band lists, which are kept exactly as they are (reference passages included).
//
//   node scripts/import-passages.js <export.json> [--out data/passages.json] [--base <file>]
//        [--per-level 300] [--window elem_45=400-800 ...] [--min 200 --max 1100]
//
// Length windows (characters after cleaning) are per level (DEFAULT_WINDOWS); --min/--max set one
// window for every level, and each --window level=min-max then overrides one level.
// --per-level caps how many passages each level keeps (default 300).
//
// --base is the file whose band lists are kept (default: --out when it exists, else
// data/passages.json). Everything is deterministic: the same export gives the same file.
// The cleaning rules and heuristics are described in docs/passages.md.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { GRADE_BANDS, LEVELS, isLevel, primaryBand, fnv1a } = require('../server/passage-levels');

const DEFAULTS = Object.freeze({ perLevel: 300, min: 200, max: 1100 });
// Per-level length windows [min, max], set from the real export's length spread (docs/passages.md).
const DEFAULT_WINDOWS = Object.freeze({
  elem_13: [250, 600], elem_45: [400, 800], elem_6: [400, 900],
  mid_12: [600, 1100], mid3_high1: [700, 1300], high_23: [700, 1700],
});

// The window of every level: the defaults, then --min/--max for all, then --window per level.
function windowsFor({ min, max, windows } = {}) {
  const out = {};
  for (const l of LEVELS) {
    const [dMin, dMax] = DEFAULT_WINDOWS[l.key];
    out[l.key] = [min ?? dMin, max ?? dMax];
    if (windows && windows[l.key]) out[l.key] = [...windows[l.key]];
  }
  return out;
}
const TITLE_CHARS = 14;
const NEAR_DUP_CHARS = 40;
const MAX_MARKERS = 2; // more option/list markers than this: an exercise, not a reading passage

// ---- cleaning -----------------------------------------------------------------------------------
const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', bull: '•',
};

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? ' ';
  });
}

// Option and list markers left over from exam material: ①..⑳, ㉠..㉭, (가)..(하), [A]..[Z], [가],
// <보기>, "ㄱ." / "A." / "1)" after a space or at a line start, and "가." / "나)" at a line start
// only (a one-syllable word can end a sentence: "바로 나.").
const MARKER_PATTERNS = [
  /[①-⑳㉠-㉭ⓐ-ⓩ❶-❿]/g,
  /\([가나다라마바사아자차카타파하]\)/g,
  /\[(?:[A-Z]|[가나다라마바사아자차카타파하])\]/g,
  /<\s*보\s*기\s*>|\[\s*보\s*기\s*\]/g,
  /(?:^|(?<=\s))(?:[ㄱ-ㅎ]|[A-E])[.)](?=\s)/gm,
  /^[ \t]*[가나다라마바사아자차카타파하][.)](?=\s)/gm,
  /(?:^|(?<=\s))\d{1,2}\)(?=\s)/gm,
];

function countMarkers(s) {
  return MARKER_PATTERNS.reduce((n, re) => n + (s.match(re) || []).length, 0);
}
// Hanja glosses such as "기(氣)" or "(性卽理)": children read the passage aloud, so they only get in the way.
// Only brackets that hold nothing but Hanja are removed; "(지)" style brackets are left alone.
const HANJA_GLOSS = /\s?[(（][\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF·,\s]{1,12}[)）]/g;
function stripHanjaGloss(s) {
  return s.replace(HANJA_GLOSS, '');
}
function stripMarkers(s) {
  return MARKER_PATTERNS.reduce((t, re) => t.replace(re, ' '), s);
}

const collapse = (s) => s.replace(/[\s ​-‍⁠﻿]+/g, ' ').trim();

// Text with tags and entities gone but line breaks kept (the verse heuristic needs the lines).
function toPlainLines(raw) {
  let s = String(raw ?? '');
  s = s.replace(/<\s*br\s*\/?>|<\/\s*(?:p|div|li|tr|h\d)\s*>/gi, '\n');
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  s = s.replace(/\r\n?/g, '\n');
  return s;
}

// Sentences: split after . ! ? … (and their closing quotes/brackets) followed by a space.
function sentencesOf(text) {
  return text.split(/(?<=[.!?…。][”’"')\]]?)\s+/).map((x) => x.trim()).filter(Boolean);
}

// Share of the characters that sit inside quotation marks (“…”, "…", 「…」, 『…』).
const DIALOGUE_SHARE = 0.55;
function quotedShare(text) {
  let n = 0;
  for (const m of text.matchAll(/[“"「『]([^”"」』]{0,400})[”"」』]/g)) n += m[1].length;
  return n / Math.max(1, text.length);
}

// Normalised form for duplicate detection: Hangul, letters and digits only.
const dedupeKey = (text) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

// Returns { text } for a usable passage, or { reason } for why it is dropped.
// Order matters: the first rule that fails is the reason reported.
function cleanPassage(raw, { min = DEFAULTS.min, max = DEFAULTS.max } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return { reason: 'empty' };
  const lines = stripHanjaGloss(toPlainLines(raw));
  const markers = countMarkers(lines);
  if (markers > MAX_MARKERS) return { reason: 'markers' };
  const linesClean = stripMarkers(lines);
  const text = collapse(linesClean);
  if (!text) return { reason: 'empty' };
  // Something that still looks like markup or a table after cleaning.
  if (/[<>{}\\]|&[a-z#0-9]+;|https?:\/\//i.test(text)) return { reason: 'markup' };
  const chars = text.length;
  if (chars < min) return { reason: 'too_short' };
  if (chars > max) return { reason: 'too_long' };

  const letters = text.match(/\p{L}/gu) || [];
  const hangul = text.match(/[가-힣]/g) || [];
  if (letters.length === 0 || hangul.length / letters.length < 0.6) return { reason: 'not_korean' };

  // Table-like: many digits, or cells separated by repeated runs of spaces in the original lines.
  const digits = (text.match(/\d/g) || []).length;
  if (digits / chars > 0.15 || /[|\t]/.test(lines) || /\S {3,}\S.* {3,}\S/.test(lines)) return { reason: 'table' };

  // Verse-like: several short lines (a poem or lyrics), or prose without sentence endings.
  const rawLines = linesClean.split('\n').map((l) => collapse(l)).filter(Boolean);
  if (rawLines.length >= 4) {
    const shortLines = rawLines.filter((l) => l.length < 25 && !/[.!?…]$/.test(l)).length;
    if (shortLines / rawLines.length >= 0.5) return { reason: 'verse' };
  }
  const sentences = sentencesOf(text);
  const avg = chars / Math.max(1, sentences.length);
  if (sentences.length < 3 || avg < 15 || avg > 220) return { reason: 'verse' };

  // Dialogue-like: mostly quoted speech (more than DIALOGUE_SHARE of the characters inside quotes),
  // or a script with "이름: 말" lines. Prose with a few quoted words or remarks is kept: in the
  // real export up to about a quarter of a passage is quoted.
  const speakerLines = rawLines.filter((l) => /^[가-힣A-Za-z]{1,6}\s?:\s/.test(l)).length;
  if (quotedShare(text) > DIALOGUE_SHARE || speakerLines >= 3) return { reason: 'dialogue' };

  return { text };
}

function makeTitle(text) {
  const first = (sentencesOf(text)[0] || text).replace(/[.!?…。]+$/, '').trim();
  const chars = Array.from(first);
  if (chars.length <= TITLE_CHARS) return first;
  return `${chars.slice(0, TITLE_CHARS).join('').trimEnd()}…`;
}

// ---- selection ----------------------------------------------------------------------------------
// Up to `n` of `items`, spread evenly over the length range (sorted by length, then every k-th).
function spreadByLength(items, n) {
  const sorted = [...items].sort((a, b) => a.chars - b.chars || a.order - b.order || a.id - b.id);
  if (sorted.length <= n) return sorted;
  const out = [];
  for (let k = 0; k < n; k++) out.push(sorted[Math.floor((k * sorted.length) / n)]);
  return out;
}

const REASONS = ['unknown_level', 'bad_id', 'empty', 'markers', 'markup', 'too_short', 'too_long', 'not_korean',
  'table', 'verse', 'dialogue', 'duplicate', 'near_duplicate', 'over_limit'];

// exportJson: the export page's {"table", "items":[{id, grade_level, simplified_content, ...}]}.
// bandStyle: {band: {fontPx, lineHeight}}. Returns { pool, summary }.
// Lengths: per-level windows (see windowsFor; `min`/`max` set all levels, `windows` single ones).
function buildPool(exportJson, { perLevel = DEFAULTS.perLevel, min, max, windows, bandStyle } = {}) {
  const win = windowsFor({ min, max, windows });
  const items = Array.isArray(exportJson) ? exportJson : exportJson && exportJson.items;
  if (!Array.isArray(items)) throw new Error('the export file has no "items" list');
  const summary = Object.fromEntries(LEVELS.map((l) => [l.key, { input: 0, kept: 0, window: win[l.key], dropped: Object.fromEntries(REASONS.map((r) => [r, 0])) }]));
  summary.other = { input: 0, kept: 0, dropped: Object.fromEntries(REASONS.map((r) => [r, 0])) };
  const drop = (level, reason) => { summary[isLevel(level) ? level : 'other'].dropped[reason]++; };

  // Lowest id first, so the passage kept from a group of duplicates does not depend on export order.
  const sorted = [...items].filter((it) => it && typeof it === 'object')
    .sort((a, b) => Number(a.id) - Number(b.id));
  const seenHash = new Set();
  const seenStart = new Set();
  const seenId = new Set();
  const candidates = Object.fromEntries(LEVELS.map((l) => [l.key, []]));
  for (const it of sorted) {
    const level = it.grade_level;
    summary[isLevel(level) ? level : 'other'].input++;
    if (!isLevel(level)) { drop(level, 'unknown_level'); continue; }
    if (!Number.isSafeInteger(Number(it.id)) || Number(it.id) <= 0 || seenId.has(Number(it.id))) { drop(level, 'bad_id'); continue; }
    seenId.add(Number(it.id));
    const [lo, hi] = win[level];
    const c = cleanPassage(it.simplified_content ?? it.content, { min: lo, max: hi });
    if (c.reason) { drop(level, c.reason); continue; }
    const key = dedupeKey(c.text);
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    if (seenHash.has(hash)) { drop(level, 'duplicate'); continue; }
    const start = key.slice(0, NEAR_DUP_CHARS);
    if (seenStart.has(start)) { drop(level, 'near_duplicate'); continue; }
    seenHash.add(hash);
    seenStart.add(start);
    const id = Number(it.id);
    candidates[level].push({ id, level, text: c.text, chars: c.text.length, order: fnv1a(`ebs-${id}`) });
  }

  const pool = [];
  for (const l of LEVELS) {
    const chosen = spreadByLength(candidates[l.key], perLevel);
    summary[l.key].dropped.over_limit += candidates[l.key].length - chosen.length;
    summary[l.key].kept = chosen.length;
    chosen.sort((a, b) => a.order - b.order || a.id - b.id);
    const style = (bandStyle && bandStyle[primaryBand(l.key)]) || {};
    for (const p of chosen) {
      pool.push({
        id: `ebs-${p.id}`, title: makeTitle(p.text), kind: 'new', level: p.level, chars: p.chars,
        fontPx: style.fontPx, lineHeight: style.lineHeight, text: p.text,
      });
    }
  }
  return { pool, summary };
}

// The reference style of each band: font size and line height of its reference passage.
function bandStyleOf(base) {
  return Object.fromEntries(GRADE_BANDS.map((b) => {
    const list = Array.isArray(base[b]) ? base[b] : [];
    const ref = list.find((p) => p.kind === 'reference') ?? list[0];
    return [b, ref ? { fontPx: ref.fontPx, lineHeight: ref.lineHeight } : null];
  }));
}

// The base file with its band lists untouched and `pool` replaced.
function mergeIntoBase(base, pool) {
  const out = {};
  for (const b of GRADE_BANDS) out[b] = Array.isArray(base[b]) ? base[b] : [];
  out.pool = pool;
  return out;
}

function formatSummary(summary) {
  const rows = [['수준', '길이', '입력', '남김', '버린 이유']];
  for (const [key, s] of Object.entries(summary)) {
    if (key === 'other' && s.input === 0) continue;
    const label = LEVELS.find((l) => l.key === key)?.label ?? '기타';
    const reasons = Object.entries(s.dropped).filter(([, n]) => n > 0).map(([r, n]) => `${r}=${n}`).join(' ');
    const win = s.window ? `${s.window[0]}-${s.window[1]}` : '-';
    rows.push([`${key} (${label})`, win, String(s.input), String(s.kept), reasons || '-']);
  }
  const total = Object.values(summary).reduce((a, s) => ({ input: a.input + s.input, kept: a.kept + s.kept }), { input: 0, kept: 0 });
  rows.push(['합계', '', String(total.input), String(total.kept), '']);
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  ')).join('\n');
}

function parseArgs(argv) {
  const opts = { input: null, out: 'data/passages.json', base: null, perLevel: DEFAULTS.perLevel, min: null, max: null, windows: {} };
  const num = (name, v) => {
    if (!/^\d+$/.test(v || '')) throw new Error(`${name} needs a whole number`);
    return Number(v);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = argv[++i];
    else if (a === '--base') opts.base = argv[++i];
    else if (a === '--per-level') opts.perLevel = num(a, argv[++i]);
    else if (a === '--min') opts.min = num(a, argv[++i]);
    else if (a === '--max') opts.max = num(a, argv[++i]);
    else if (a === '--window') {
      const m = /^([a-z0-9_]+)=(\d+)-(\d+)$/.exec(argv[++i] || '');
      if (!m || !isLevel(m[1])) throw new Error(`--window needs level=min-max with a level of ${LEVELS.map((l) => l.key).join('|')}`);
      if (Number(m[2]) >= Number(m[3])) throw new Error(`--window ${m[1]}: min must be smaller than max`);
      opts.windows[m[1]] = [Number(m[2]), Number(m[3])];
    }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (opts.input === null) opts.input = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!opts.input) throw new Error('usage: node scripts/import-passages.js <export.json> [--out data/passages.json] [--base file] [--per-level 300] [--window level=min-max] [--min 200 --max 1100]');
  if (!opts.out) throw new Error('--out needs a file name');
  for (const l of LEVELS) {
    const [lo, hi] = windowsFor(opts)[l.key];
    if (lo >= hi) throw new Error(`--min must be smaller than --max (level ${l.key}: ${lo}-${hi})`);
  }
  return opts;
}

function main(argv = process.argv.slice(2), { log = console.log, cwd = process.cwd() } = {}) {
  const opts = parseArgs(argv);
  const resolve = (p) => path.resolve(cwd, p);
  const out = resolve(opts.out);
  const basePath = opts.base ? resolve(opts.base)
    : fs.existsSync(out) ? out : path.join(__dirname, '..', 'data', 'passages.json');
  const base = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  const exportJson = JSON.parse(fs.readFileSync(resolve(opts.input), 'utf8'));
  const { pool, summary } = buildPool(exportJson, { ...opts, bandStyle: bandStyleOf(base) });
  // The export of another table, or an empty one: keep the pool on disk rather than write an empty one.
  if (!pool.length) throw new Error(`no passage could be taken from ${opts.input}; is it the export of the passage table? Nothing was written.`);
  const merged = mergeIntoBase(base, pool);
  const tmp = `${out}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`);
  fs.renameSync(tmp, out);
  log(formatSummary(summary));
  log(`wrote ${pool.length} pool passages to ${opts.out}`);
  return { pool, summary };
}

if (require.main === module) {
  try { main(); } catch (err) { console.error(`[import-passages] ${err.message}`); process.exit(1); }
}

module.exports = {
  stripHanjaGloss,
  cleanPassage, makeTitle, buildPool, bandStyleOf, mergeIntoBase, formatSummary, parseArgs, main,
  countMarkers, dedupeKey, quotedShare, spreadByLength, windowsFor, DEFAULTS, DEFAULT_WINDOWS,
};
