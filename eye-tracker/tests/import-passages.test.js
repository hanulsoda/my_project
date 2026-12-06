'use strict';
// scripts/import-passages.js against the synthetic export (tests/fixtures/ebs-export.sample.json).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const imp = require('../scripts/import-passages');
const { build } = require('./fixtures/make-ebs-export-sample');
const { BAND_LEVELS, LEVELS } = require('../server/passage-levels');

const FIXTURE = path.join(__dirname, 'fixtures', 'ebs-export.sample.json');
const exportJson = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'passages.json'), 'utf8'));
const bandStyle = imp.bandStyleOf(base);
const run = (opts = {}) => imp.buildPool(exportJson, { bandStyle, ...opts });
const filler = '마을 사람들은 매일 아침 서로 돕는 방법을 찾아냅니다. 그 덕분에 마을이 깨끗하게 유지됩니다. ';
const prose = (n) => filler.repeat(Math.ceil(n / filler.length)).slice(0, n).replace(/\S*$/, '').trim();

test('the fixture is synthetic, deterministic and covers every level and the bad cases', () => {
  assert.deepEqual(build(), exportJson, 'regenerating gives the committed file');
  assert.equal(exportJson.table, 'ebs_passages_simplified');
  assert.equal(exportJson.count, exportJson.items.length);
  assert.ok(exportJson.items.length >= 55 && exportJson.items.length <= 80);
  for (const l of LEVELS) assert.ok(exportJson.items.some((it) => it.grade_level === l.key), l.key);
});

test('cleanPassage: whitespace, HTML and entities', () => {
  const text = `<p>${prose(150)}</p>\n<p>둘째&nbsp;문단에서도&amp; &quot;약속&quot;을 지킵니다. 그래서 모두가 즐겁습니다.&#46;</p>`;
  const c = imp.cleanPassage(text, { min: 100, max: 1100 });
  assert.equal(c.reason, undefined);
  assert.doesNotMatch(c.text, /<|>|&nbsp;|&amp;|&quot;|\s{2}/);
  assert.match(c.text, /둘째 문단에서도& "약속"을 지킵니다/);
  assert.equal(c.text, c.text.trim());
});

test('cleanPassage: Hanja glosses are removed, other brackets stay', () => {
  assert.equal(imp.stripHanjaGloss('조상(祖上)이 기(氣)와 이(理)를 말했다'), '조상이 기와 이를 말했다');
  assert.equal(imp.stripHanjaGloss('성즉리(性卽理)는 (지) 표시와 (3) 쪽'), '성즉리는 (지) 표시와 (3) 쪽');
  const c = imp.cleanPassage(`${prose(200)} 이를 기(氣)라고 합니다.`, { min: 100, max: 1100 });
  assert.equal(c.reason, undefined);
  assert.doesNotMatch(c.text, /[\u4E00-\u9FFF]|\(氣\)/);
  assert.match(c.text, /이를 기라고 합니다/);
});

test('cleanPassage: markers are stripped when few and drop the passage when many', () => {
  const one = imp.cleanPassage(`① ${prose(300)}`);
  assert.ok(one.text && !one.text.includes('①'));
  for (const marked of [
    `① ${prose(100)} ② ${prose(100)} ③ ${prose(100)}`,
    `(가) ${prose(100)} (나) ${prose(100)} (다) ${prose(100)}`,
    `[A] ${prose(100)} [B] ${prose(100)} [C] ${prose(100)}`,
    `ㄱ. ${prose(100)} ㄴ. ${prose(100)} ㄷ. ${prose(100)}`,
  ]) assert.equal(imp.cleanPassage(marked).reason, 'markers', marked.slice(0, 4));
  // a one-syllable word ending a sentence is not a marker
  assert.equal(imp.countMarkers('그 사람은 바로 나. 그리고 너.'), 0);
  assert.equal(imp.countMarkers('(꿈)을 꾸었다'), 0);
});

test('cleanPassage: length window, empty, markup, table, verse, dialogue, not Korean', () => {
  assert.equal(imp.cleanPassage('').reason, 'empty');
  assert.equal(imp.cleanPassage('  \n ').reason, 'empty');
  assert.equal(imp.cleanPassage(null).reason, 'empty');
  assert.equal(imp.cleanPassage(prose(150)).reason, 'too_short');
  assert.equal(imp.cleanPassage(prose(1300)).reason, 'too_long');
  assert.ok(imp.cleanPassage(prose(1300), { min: 200, max: 1400 }).text);
  assert.equal(imp.cleanPassage(`${prose(300)} 주소는 https://example.test 입니다.`).reason, 'markup');
  const table = Array.from({ length: 12 }, (_, k) => `${2010 + k}년 | 인구 ${1200 + k}명 | 학교 ${k}곳`).join('\n');
  assert.equal(imp.cleanPassage(table).reason, 'table');
  const verse = Array.from({ length: 30 }, (_, k) => `봄바람 살랑 ${k}번째 꽃잎`).join('\n');
  assert.equal(imp.cleanPassage(verse).reason, 'verse');
  assert.equal(imp.cleanPassage(`${'하늘 '.repeat(120)}`).reason, 'verse', 'no sentence endings');
  const talk = Array.from({ length: 8 }, (_, k) => `${k % 2 ? '민수' : '지아'}: 오늘 학교에서 있었던 일을 차근차근 이야기해 줄래?`).join('\n');
  assert.equal(imp.cleanPassage(talk).reason, 'dialogue');
  const quoted = Array.from({ length: 8 }, () => '“오늘은 학교 운동장에서 친구들과 함께 줄넘기를 했어요. 정말 재미있었어요!” 하고 말했습니다.').join(' ');
  assert.ok(imp.quotedShare(quoted) > 0.55);
  assert.equal(imp.cleanPassage(quoted).reason, 'dialogue');
  // prose with a few quoted words stays
  const someQuotes = `${prose(200)} 사람들은 이것을 “작은 약속”이라고 부릅니다. 할머니는 “고맙다”라고 하셨습니다. ${prose(150)} “함께”라는 말이 좋습니다. “내일”도 그렇습니다.`;
  assert.ok(imp.cleanPassage(someQuotes).text, 'quoted words are not dialogue');
  assert.equal(imp.cleanPassage('The water boils sooner on a mountain because the air is thin. '.repeat(6)).reason, 'not_korean');
});

test('makeTitle: the first sentence cut to 14 characters with an ellipsis', () => {
  assert.equal(imp.makeTitle('짧은 제목. 다음 문장입니다.'), '짧은 제목');
  assert.equal(imp.makeTitle('바닷가 어부들은 비가 오는 날에도 공책에 적어 둡니다. 다음.'), '바닷가 어부들은 비가 오는…');
  assert.ok(Array.from(imp.makeTitle(prose(300))).length <= 15);
});

test('buildPool on the fixture: what is kept and why the rest is dropped', () => {
  const { pool, summary } = run();
  const reasons = Object.values(summary).flatMap((s) => Object.entries(s.dropped).filter(([, n]) => n).map(([r]) => r));
  for (const r of ['too_short', 'too_long', 'duplicate', 'near_duplicate', 'markers', 'markup', 'table', 'verse', 'dialogue',
    'empty', 'unknown_level', 'not_korean']) {
    assert.ok(reasons.includes(r), `fixture exercises ${r}`);
  }
  assert.equal(summary.other.dropped.unknown_level, 1);
  const kept = Object.values(summary).reduce((n, s) => n + s.kept, 0);
  assert.equal(kept, pool.length);
  const input = Object.values(summary).reduce((n, s) => n + s.input, 0);
  assert.equal(input, exportJson.items.length);
  for (const s of Object.values(summary)) {
    assert.equal(s.input, s.kept + Object.values(s.dropped).reduce((a, b) => a + b, 0), 'every item is kept or has a reason');
  }
  // the HTML passage is cleaned and kept; the one-marker passage is kept without its marker
  assert.ok(pool.some((p) => p.text.includes('"작은 약속"을 지켰습니다.')));
  for (const p of pool) {
    assert.deepEqual(Object.keys(p), ['id', 'title', 'kind', 'level', 'chars', 'fontPx', 'lineHeight', 'text']);
    assert.match(p.id, /^ebs-\d+$/);
    assert.equal(p.kind, 'new');
    assert.equal(p.chars, p.text.length);
    const [lo, hi] = imp.DEFAULT_WINDOWS[p.level];
    assert.ok(p.chars >= lo && p.chars <= hi, `${p.id} ${p.chars} not in ${lo}-${hi}`);
    assert.doesNotMatch(p.text, /[<>①②③]|\(가\)|\[A\]|&[a-z]+;|\s{2}/);
    assert.ok(p.title.length > 0 && Array.from(p.title).length <= 15);
  }
  assert.equal(new Set(pool.map((p) => p.id)).size, pool.length, 'ids are unique');
  // style comes from the reference passage of the level's first band
  const style = (band) => ({ fontPx: bandStyle[band].fontPx, lineHeight: bandStyle[band].lineHeight });
  for (const p of pool) {
    const band = BAND_LEVELS.elementary.includes(p.level) ? 'elementary' : p.level === 'high_23' ? 'high' : 'middle';
    assert.deepEqual({ fontPx: p.fontPx, lineHeight: p.lineHeight }, style(band), p.id);
  }
});

test('buildPool: duplicates keep the lowest id, whatever the export order', () => {
  const reversed = { ...exportJson, items: [...exportJson.items].reverse() };
  assert.deepEqual(imp.buildPool(reversed, { bandStyle }), run());
});

test('buildPool: --per-level spreads the selection over the length range, deterministically', () => {
  const all = run().pool.filter((p) => p.level === 'elem_13');
  const { pool, summary } = run({ perLevel: 4 });
  const some = pool.filter((p) => p.level === 'elem_13');
  assert.equal(some.length, 4);
  assert.equal(summary.elem_13.dropped.over_limit, all.length - 4);
  const lengths = all.map((p) => p.chars).sort((a, b) => a - b);
  assert.equal(Math.min(...some.map((p) => p.chars)), lengths[0], 'the shortest is kept');
  assert.ok(Math.max(...some.map((p) => p.chars)) >= lengths[Math.floor(lengths.length / 2)], 'longer ones are kept too');
  assert.deepEqual(run({ perLevel: 4 }), { pool, summary });
  // order inside a level is by hash of the id, not by length or by id
  const ids = all.map((p) => Number(p.id.slice(4)));
  assert.notDeepEqual(ids, [...ids].sort((a, b) => a - b));
});

test('buildPool: rejects a file without items', () => {
  assert.throws(() => imp.buildPool({ table: 'x' }), /items/);
});

test('parseArgs: defaults, options and errors', () => {
  assert.deepEqual(imp.parseArgs(['x.json']), { input: 'x.json', out: 'data/passages.json', base: null, perLevel: 300, min: null, max: null, windows: {} });
  assert.deepEqual(imp.parseArgs(['x.json', '--out', 'o.json', '--per-level', '5', '--min', '10', '--max', '20']),
    { input: 'x.json', out: 'o.json', base: null, perLevel: 5, min: 10, max: 20, windows: {} });
  assert.deepEqual(imp.parseArgs(['x.json', '--window', 'elem_45=300-900', '--window', 'high_23=800-1800']).windows,
    { elem_45: [300, 900], high_23: [800, 1800] });
  assert.throws(() => imp.parseArgs(['x.json', '--window', 'college=1-2']), /level=min-max/);
  assert.throws(() => imp.parseArgs(['x.json', '--window', 'elem_45=900-300']), /smaller/);
  assert.throws(() => imp.parseArgs(['x.json', '--window', 'elem_45']), /level=min-max/);
  assert.throws(() => imp.parseArgs([]), /usage/);
  assert.throws(() => imp.parseArgs(['x.json', '--per-level', 'many']), /whole number/);
  assert.throws(() => imp.parseArgs(['x.json', '--min', '50', '--max', '20']), /smaller/);
  assert.throws(() => imp.parseArgs(['x.json', '--bogus']), /unknown option/);
});

test('main: an export with nothing usable in it stops, and the pool on disk is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-passages-'));
  try {
    const out = path.join(dir, 'passages.local.json');
    fs.writeFileSync(out, 'KEEP');
    // The export of another table: rows, but no passage text in them.
    const wrong = path.join(dir, 'wrong.json');
    fs.writeFileSync(wrong, JSON.stringify({ table: 'neasin_units', count: 2, items: [{ id: 1, unit_name: 'a' }, { id: 2, unit_name: 'b' }] }));
    const base = path.join(__dirname, '..', 'data', 'passages.json');
    assert.throws(() => imp.main([wrong, '--base', base, '--out', out], { log: () => {} }), /no passage/);
    assert.equal(fs.readFileSync(out, 'utf8'), 'KEEP');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main: writes the pool next to the untouched band lists and prints the summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-passages-'));
  try {
    const out = path.join(dir, 'passages.local.json');
    const logs = [];
    imp.main([FIXTURE, '--out', out], { log: (s) => logs.push(s) });
    const written = JSON.parse(fs.readFileSync(out, 'utf8'));
    for (const band of ['elementary', 'middle', 'high']) assert.deepEqual(written[band], base[band], `${band} untouched`);
    assert.deepEqual(written.pool, run().pool);
    assert.match(logs.join('\n'), /elem_45 \(초4~5\)[\s\S]*합계/);
    assert.match(logs.join('\n'), /near_duplicate=1/);
    // running again on its own output (the base is now --out) gives the same bytes
    const first = fs.readFileSync(out, 'utf8');
    imp.main([FIXTURE, '--out', out], { log: () => {} });
    assert.equal(fs.readFileSync(out, 'utf8'), first);
    assert.ok(!fs.existsSync(`${out}.tmp`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the importer is CommonJS with no new dependencies', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'import-passages.js'), 'utf8');
  for (const m of src.matchAll(/require\('([^']+)'\)/g)) assert.match(m[1], /^(node:|\.\.\/)/, m[1]);
  assert.doesNotMatch(src, /^\s*import\s/m);
});

test('length windows are per level: defaults, --min/--max for all, --window for one', () => {
  assert.deepEqual(imp.windowsFor(), imp.DEFAULT_WINDOWS);
  assert.deepEqual(imp.DEFAULT_WINDOWS, {
    elem_13: [250, 600], elem_45: [400, 800], elem_6: [400, 900],
    mid_12: [600, 1100], mid3_high1: [700, 1300], high_23: [700, 1700],
  });
  const all = imp.windowsFor({ min: 100, max: 2000 });
  for (const w of Object.values(all)) assert.deepEqual(w, [100, 2000]);
  const one = imp.windowsFor({ windows: { mid_12: [500, 1500] } });
  assert.deepEqual(one.mid_12, [500, 1500]);
  assert.deepEqual(one.elem_13, [250, 600]);
  // a 1,400-char mid_12 passage is too long by default, kept with a wider mid_12 window only
  const tooLong = exportJson.items.find((it) => it.grade_level === 'mid_12' && it.char_count > 1300);
  const byDefault = run();
  assert.ok(!byDefault.pool.some((p) => p.id === `ebs-${tooLong.id}`));
  assert.equal(byDefault.summary.mid_12.dropped.too_long, 1);
  assert.deepEqual(byDefault.summary.mid_12.window, [600, 1100]);
  const wider = run({ windows: { mid_12: [600, 1600] } });
  assert.ok(wider.pool.some((p) => p.id === `ebs-${tooLong.id}`));
  // a narrow elem_13 window drops the short ones as too_short, other levels unchanged
  const narrow = run({ windows: { elem_13: [400, 600] } });
  assert.ok(narrow.summary.elem_13.dropped.too_short > byDefault.summary.elem_13.dropped.too_short);
  assert.equal(narrow.summary.elem_45.kept, byDefault.summary.elem_45.kept);
  // the summary shows each window
  assert.match(imp.formatSummary(byDefault.summary), /mid_12 \(중1~2\)\s+600-1100/);
});

test('items need no original_id or title (the real export has neither)', () => {
  for (const it of exportJson.items) assert.deepEqual(Object.keys(it), ['id', 'grade_level', 'simplified_content', 'char_count']);
  assert.ok(run().pool.length > 40);
});

test('deploy wiring: the local pool file is git-ignored, copied into the image and selected by PASSAGES_FILE', () => {
  const root = path.join(__dirname, '..');
  const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(rd('Dockerfile'), /^COPY data\/passages\*\.json \.\/data\/$/m);
  assert.ok(rd('.dockerignore').split('\n').includes('!data/passages.local.json'));
  assert.match(rd('.env.example'), /^# PASSAGES_FILE=\/app\/data\/passages\.local\.json$/m);
  assert.match(rd('server/passages.js'), /process\.env\.PASSAGES_FILE/);
  // the repo's passage set carries no pool (real passages are never committed)
  assert.equal(base.pool, undefined);
  const docs = rd('docs/passages.md');
  for (const word of ['import-passages.js', 'PASSAGES_FILE', 'passages.local.json', '--window', 'mid3_high1']) assert.ok(docs.includes(word), word);
});
