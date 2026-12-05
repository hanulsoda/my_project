'use strict';
// Pure display logic for the "참고용" rule: line-mode and failed measurements must never show
// word-derived figures as if they were reliable. The DOM code in report.js/children.js stays thin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { reportDisplay, sessionSummary } = require('../public/js/metrics-view.js');
const { splitTrend } = require('../public/js/charts.js');

const word = {
  wpm: 123.4, wordsRead: 40, completed: true, durationSec: 19.5, regressions: 3, skippedLines: 1,
  dwellMsByWord: [200, 300], longDwellWords: [1], quality: 0.9, detail: 'word',
};
const line = { ...word, wpm: 310, completed: true, regressions: 7, skippedLines: 2, quality: 0.4, detail: 'line', dwellMsByWord: [], longDwellWords: [] };
const failed = { ...line, wpm: 0, wordsRead: 0, completed: false, regressions: 0, skippedLines: 0, quality: 0 };

const byLabel = (view, re) => view.cards.find((c) => re.test(c.label));

test('reportDisplay: a word-level measurement shows every figure', () => {
  const v = reportDisplay(word);
  assert.equal(v.referenceOnly, false);
  assert.equal(v.banner, null);
  assert.equal(byLabel(v, /WPM/).value, 123);
  assert.equal(byLabel(v, /^읽은 시간$/).value, '20초');
  assert.equal(byLabel(v, /^읽은 어절 수$/).value, 40);
  assert.equal(byLabel(v, /끝까지/).value, '예');
  assert.equal(byLabel(v, /되돌아/).value, 3);
  assert.equal(byLabel(v, /건너뛴/).value, 1);
});

test('reportDisplay: a partly read word-level measurement says so', () => {
  assert.equal(byLabel(reportDisplay({ ...word, completed: false }), /끝까지/).value, '일부만 읽음');
});

test('reportDisplay: line mode shows no WPM, no completion verdict, no regressions, no skipped lines', () => {
  const v = reportDisplay(line);
  assert.equal(v.referenceOnly, true);
  assert.equal(v.banner, null);
  const wpm = byLabel(v, /WPM/);
  assert.equal(wpm.value, '—');
  assert.equal(wpm.caption, '참고 수치 없음');
  assert.equal(byLabel(v, /끝까지/).value, '판단 불가');
  assert.equal(byLabel(v, /되돌아/).value, '—');
  assert.equal(byLabel(v, /건너뛴/).value, '—', 'skipped lines depend on the line assignment too');
  assert.equal(byLabel(v, /^읽은 시간$/), undefined, 'reading time is word-derived: not shown');
  assert.equal(byLabel(v, /^읽은 어절 수$/), undefined);
  const text = JSON.stringify(v);
  for (const leaked of ['310', '"7"', '예']) assert.ok(!text.includes(leaked), `leaked ${leaked}`);
});

test('reportDisplay: quality 0 shows the failure banner instead of any numbers', () => {
  const v = reportDisplay(failed);
  assert.equal(v.banner, '측정이 제대로 되지 않았어요. 다시 측정해 주세요.');
  assert.deepEqual(v.cards, []);
  assert.equal(v.referenceOnly, true);
});

test('reportDisplay: zero words read is also a failed measurement, even at word detail', () => {
  const v = reportDisplay({ ...word, wordsRead: 0, wpm: 0, completed: false });
  assert.equal(v.banner, '측정이 제대로 되지 않았어요. 다시 측정해 주세요.');
  assert.deepEqual(v.cards, []);
});

test('sessionSummary: reference-only sessions in the teacher list carry the 참고용 badge and no WPM', () => {
  const s = sessionSummary(line);
  assert.equal(s.badge, true);
  assert.doesNotMatch(s.text, /\d+ WPM/);
  assert.match(s.text, /참고 수치 없음/);
  assert.doesNotMatch(s.text, /끝까지 읽음/);
  assert.match(s.text, /0\.40/);

  const w = sessionSummary(word);
  assert.equal(w.badge, false);
  assert.match(w.text, /123 WPM/);
  assert.match(w.text, /끝까지 읽음/);
  assert.match(w.text, /0\.90/);

  const f = sessionSummary(failed);
  assert.equal(f.badge, true);
  assert.match(f.text, /측정이 제대로 되지 않았어요/);
  assert.doesNotMatch(f.text, /WPM/);
});

// Line metrics (server/line-metrics.js): detail is always 'line'; `reliable` decides 참고용.
const lineOk = {
  wpm: 98.6, wordsRead: 52, completed: false, durationSec: 31.6, regressions: 2, skippedLines: 1, quality: 0.72,
  reliable: true, detail: 'line', linesRead: 6, totalLines: 8, lineDwellMs: [1, 2, 3, 4, 5, 6, 0, 0],
  longDwellLines: [1, 4], driftPx: 120, dwellMsByWord: [], longDwellWords: [],
};
const lineLow = { ...lineOk, quality: 0.31, reliable: false, lineDwellMs: [], longDwellLines: [] };

test('reportDisplay: reliable line metrics show line-level facts, not reference only despite detail "line"', () => {
  const v = reportDisplay(lineOk);
  assert.equal(v.referenceOnly, false);
  assert.equal(v.banner, null);
  assert.equal(byLabel(v, /WPM/).value, 99);
  assert.equal(byLabel(v, /읽은 줄 수/).value, '6 / 8');
  assert.equal(byLabel(v, /끝까지/).value, '일부만 읽음');
  assert.equal(byLabel(v, /앞 줄로 되돌아간 횟수/).value, 2);
  assert.equal(byLabel(v, /건너뛴/).value, 1);
  assert.equal(byLabel(v, /오래 머문 줄/).value, '2, 5번째 줄', 'line numbers are 1-based');
  assert.equal(byLabel(reportDisplay({ ...lineOk, longDwellLines: [] }), /오래 머문 줄/).value, '없음');
  assert.equal(byLabel(reportDisplay({ ...lineOk, completed: true }), /끝까지/).value, '예');
});

test('reportDisplay: line metrics with reliable === false are reference only and show no line figures', () => {
  const v = reportDisplay(lineLow);
  assert.equal(v.referenceOnly, true);
  assert.equal(byLabel(v, /WPM/).value, '—');
  assert.equal(byLabel(v, /끝까지/).value, '판단 불가');
  assert.equal(byLabel(v, /되돌아/).value, '—');
  assert.equal(byLabel(v, /건너뛴/).value, '—');
  assert.equal(byLabel(v, /읽은 줄 수/), undefined, 'lines read is not shown either');
  assert.equal(byLabel(v, /오래 머문 줄/), undefined);
  assert.ok(!JSON.stringify(v).includes('99'), 'no WPM leaks');
});

test('sessionSummary: reliable line metrics list the line-level facts; unreliable ones get the badge', () => {
  const s = sessionSummary(lineOk);
  assert.equal(s.badge, false);
  for (const re of [/99 WPM/, /읽은 줄 6\/8/, /일부만 읽음/, /앞 줄로 되돌아감 2회/, /건너뛴 줄 1/, /오래 머문 줄 2, 5/, /0\.72/]) {
    assert.match(s.text, re);
  }
  assert.doesNotMatch(sessionSummary({ ...lineOk, longDwellLines: [] }).text, /오래 머문/);
  const low = sessionSummary(lineLow);
  assert.equal(low.badge, true);
  assert.doesNotMatch(low.text, /WPM/);
  assert.match(low.text, /참고 수치 없음/);
});

const pt = (k, wpm, quality, extra = {}) => ({ startedAt: 1000 * k, wpm, quality, ...extra });

test('splitTrend: a `reliable` flag decides when present; points without it keep the old rule', () => {
  const s = splitTrend([pt(0, 100, 0.55, { reliable: true }), pt(1, 100, 0.9, { reliable: false }), pt(2, 90, 0.9), pt(3, 80, 0.5)]);
  assert.deepEqual(s.hollow.map((e) => e.k), [1, 3]);
  assert.deepEqual(s.segments.map((seg) => seg.map((e) => e.k)), [[0], [2]]);
});

test('splitTrend: low-quality points are hollow, break the polyline and stay out of the y scale', () => {
  const pts = [pt(0, 100, 0.9), pt(1, 110, 0.8), pt(2, 5000, 0.3), pt(3, 120, 0.9), pt(4, 130, 0.7)];
  const s = splitTrend(pts);
  assert.deepEqual(s.segments.map((seg) => seg.map((e) => e.k)), [[0, 1], [3, 4]]);
  assert.deepEqual(s.hollow.map((e) => e.k), [2]);
  assert.equal(s.maxWpm, 130, 'the 5000 outlier from a low-quality session does not stretch the axis');
});

test('splitTrend: detail === "line" is hollow even when quality is high; quality 0 points too', () => {
  const s = splitTrend([pt(0, 100, 0.9), pt(1, 100, 0.9, { detail: 'line' }), pt(2, 0, 0), pt(3, 90, 0.9)]);
  assert.deepEqual(s.hollow.map((e) => e.k), [1, 2]);
  assert.deepEqual(s.segments.map((seg) => seg.map((e) => e.k)), [[0], [3]]);
});

test('splitTrend: the quality threshold is 0.6 inclusive; empty and all-hollow inputs are fine', () => {
  assert.deepEqual(splitTrend([pt(0, 80, 0.6)]).hollow, []);
  assert.equal(splitTrend([pt(0, 80, 0.59)]).hollow.length, 1);
  const none = splitTrend([]);
  assert.deepEqual(none.segments, []);
  assert.deepEqual(none.hollow, []);
  const allLow = splitTrend([pt(0, 80, 0.2), pt(1, 90, 0.1)]);
  assert.deepEqual(allLow.segments, []);
  assert.equal(allLow.maxWpm, 0);
});

test('report.js and children.js route their figures through the view helpers', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  assert.match(read('js/report.js'), /reportDisplay\(/);
  assert.match(read('js/children.js'), /sessionSummary\(/);
  for (const page of ['report.html', 'children.html']) {
    assert.match(read(page), /<script src="\/js\/metrics-view\.js"><\/script>/, `${page} loads metrics-view.js`);
  }
});

const { reportTiles, glanceSentence, lineMap, longDwellSentence, aidNote } = require('../public/js/metrics-view.js');
const { reportTrend, previousReliableWpm, trendSentence } = require('../public/js/charts.js');

test('reportTiles: reliable line metrics -> five tiles with units; previous WPM or "첫 번째 측정"', () => {
  const tiles = reportTiles(lineOk, 91.6);
  assert.deepEqual(tiles.map((t) => t.area), ['wpm', 'done', 'lines', 'reg', 'skip']);
  assert.equal(tiles[0].value, 99);
  assert.equal(tiles[0].unit, '어절/분');
  assert.equal(tiles[0].caption, '지난 측정 92');
  assert.equal(tiles[1].value, '아니요');
  assert.equal(tiles[2].value, '6 / 8');
  assert.equal(tiles[3].value, 2);
  assert.equal(tiles[4].value, 1);
  assert.equal(reportTiles(lineOk, null)[0].caption, '첫 번째 측정');
});

test('reportTiles: never for 참고용, failed or legacy word-level sessions', () => {
  assert.equal(reportTiles(lineLow, 90), null);
  assert.equal(reportTiles({ ...lineOk, quality: 0 }, 90), null);
  assert.equal(reportTiles(word, 90), null);
});

test('glanceSentence / longDwellSentence / lineMap', () => {
  const done = { ...lineOk, completed: true, linesRead: 8 };
  assert.equal(glanceSentence(done, false), '이번에는 전체 8줄을 끝까지 읽었고, 1분에 약 99어절을 읽었습니다. 앞 줄로 되돌아간 횟수는 2번, 건너뛴 줄은 1줄이었습니다.');
  assert.match(glanceSentence(lineOk, true), /^첫 번째 측정에서 전체 8줄 중 6줄을 읽었고, .*다음 측정부터/);
  assert.equal(longDwellSentence(lineOk), '시선이 다른 줄보다 오래 머문 줄은 2번째, 5번째 줄입니다.');
  assert.match(longDwellSentence({ ...lineOk, longDwellLines: [] }), /없었습니다/);
  const map = lineMap(lineOk);
  assert.equal(map.length, 8);
  assert.deepEqual(map.filter((r) => r.long).map((r) => r.line), [2, 5]);
  assert.deepEqual(lineMap({ ...word }), [], 'no line count -> no map');
});

test('reportTrend: the current 참고용 session is not plotted; a reliable one stays', () => {
  const trend = [pt(1, 98, 0.8, { reliable: true }), pt(2, 300, 0.3, { reliable: false }), pt(3, 400, 0.3, { reliable: false })];
  assert.deepEqual(reportTrend(trend, { startedAt: 3000, referenceOnly: true }).map((p) => p.startedAt), [1000, 2000],
    'earlier 참고용 records stay as hollow points; only the current one is dropped');
  assert.equal(reportTrend(trend, { startedAt: 3000, referenceOnly: false }).length, 3);
});

test('previousReliableWpm: latest earlier reliable record, skipping 참고용 ones and the current session', () => {
  const trend = [pt(1, 98, 0.8, { reliable: true }), pt(2, 104, 0.8, { reliable: true }), pt(3, 300, 0.3, { reliable: false }), pt(4, 128, 0.8, { reliable: true })];
  assert.equal(previousReliableWpm(trend, 4000), 104);
  assert.equal(previousReliableWpm(trend, 1000), null);
});

test('trendSentence: text alternative for each report state', () => {
  const r = (k, w) => pt(k, w, 0.8, { reliable: true });
  assert.equal(trendSentence([r(1, 98), r(2, 104), pt(3, 9, 0.2, { reliable: false }), r(4, 117), r(5, 128)], { referenceOnly: false }),
    '기록 5회 중 4회가 신뢰 측정입니다. 분당 읽은 어절 수는 98에서 128로 늘었습니다.');
  assert.match(trendSentence([r(1, 120), r(2, 90)], { referenceOnly: false }), /120에서 90으로 줄었습니다/);
  assert.match(trendSentence([r(1, 90), r(2, 90)], { referenceOnly: false }), /처음과 같은 90입니다/);
  assert.match(trendSentence([r(1, 96)], { referenceOnly: false }), /점 하나만/);
  assert.equal(trendSentence([r(1, 98), r(2, 104), r(3, 117)], { referenceOnly: true }),
    '이번 측정은 참고용이라 추이에 넣지 않았습니다. 이전 신뢰 측정 3건만 표시합니다.');
  assert.match(trendSentence([], { referenceOnly: true }), /기록이 없습니다/);
});

test('report page: new layout keeps the parent-safety rules', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const html = read('report.html');
  assert.match(html, /href="\/css\/report\.css"/);
  assert.match(html, /선별 지표이며 진단이 아닙니다/);
  const js = read('js/report.js');
  assert.match(js, /reportTrend\(data\.trend, \{ startedAt, referenceOnly: ref \}\)/, 'the current 참고용 session is dropped from the trend');
  assert.match(js, /const tiles = ref \? null/, '참고용 never builds stat tiles');
  assert.doesNotMatch(js, /\.name\b|passage|textContent\s*=\s*data\.session\.metrics/, 'no names, no passage text');
});

// ---- reading aids on the parent report ---------------------------------------------------------
const AID_TAIL = '띠가 읽는 속도를 정하므로 읽기 속도는 표시하지 않고, 속도 추이에도 넣지 않습니다.';

test('aidNote: nothing for a plain session, one paragraph per aid', () => {
  assert.equal(aidNote('none'), null);
  assert.equal(aidNote(undefined), null);
  assert.equal(aidNote('chunks'), '끊어 읽기 표시(/)를 켜고 읽었습니다. 도움 없이 읽은 기록과 조건이 달라 속도 추이에는 넣지 않습니다.');
  assert.equal(aidNote('pace'), `속도 띠를 켜고 읽었습니다. ${AID_TAIL}`);
  assert.equal(aidNote('both'), `끊어 읽기 표시(/)와 속도 띠를 켜고 읽었습니다. ${AID_TAIL}`);
});

test('reportTiles: a plain session is unchanged by the aid argument', () => {
  assert.deepEqual(reportTiles(lineOk, 91.6, 'none'), reportTiles(lineOk, 91.6));
  assert.deepEqual(reportTiles(lineOk, null, 'none'), reportTiles(lineOk, null));
});

test('reportTiles: 끊어 읽기 keeps the speed but does not compare it with a plain record', () => {
  const [wpm, ...rest] = reportTiles(lineOk, 91.6, 'chunks');
  assert.equal(wpm.value, 99);
  assert.equal(wpm.unit, '어절/분');
  assert.equal(wpm.caption, '읽기 도움을 켠 기록');
  assert.deepEqual(rest, reportTiles(lineOk, 91.6).slice(1));
});

test('reportTiles: a pace band session shows no speed (the server sends wpm null)', () => {
  for (const aid of ['pace', 'both']) {
    const [wpm, ...rest] = reportTiles({ ...lineOk, wpm: null }, 91.6, aid);
    assert.equal(wpm.value, '—');
    assert.equal(wpm.unit, undefined);
    assert.equal(wpm.caption, '속도 띠를 켜서 표시하지 않습니다');
    assert.equal(wpm.area, 'wpm');
    assert.deepEqual(rest, reportTiles(lineOk, 91.6).slice(1));
  }
});

test('glanceSentence: an aided session says so, never "첫 번째 측정", and a paced one has no speed', () => {
  const done = { ...lineOk, completed: true, linesRead: 8 };
  const chunks = '읽기 도움을 켜고 전체 8줄을 끝까지 읽었고, 1분에 약 99어절을 읽었습니다. 앞 줄로 되돌아간 횟수는 2번, 건너뛴 줄은 1줄이었습니다.';
  assert.equal(glanceSentence(done, false, 'chunks'), chunks);
  assert.equal(glanceSentence(done, true, 'chunks'), chunks);
  for (const aid of ['pace', 'both']) {
    assert.equal(glanceSentence({ ...done, wpm: null }, true, aid),
      '읽기 도움을 켜고 전체 8줄을 끝까지 읽었습니다. 앞 줄로 되돌아간 횟수는 2번, 건너뛴 줄은 1줄이었습니다.');
    const partial = glanceSentence({ ...lineOk, wpm: null }, false, aid);
    assert.equal(partial, '읽기 도움을 켜고 전체 8줄 중 6줄을 읽었습니다. 앞 줄로 되돌아간 횟수는 2번, 건너뛴 줄은 1줄이었습니다.');
    assert.doesNotMatch(partial, /NaN|null|어절/);
  }
  assert.equal(glanceSentence(done, false, 'none'), glanceSentence(done, false));
});

test('trendSentence: an aided session is not in the trend and the sentence says so', () => {
  const r = (k, w) => pt(k, w, 0.8, { reliable: true });
  assert.equal(trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false, aided: true }),
    '이번 측정은 읽기 도움을 켠 기록이라 추이에 넣지 않았습니다. 도움 없이 기준 지문을 읽은 기록 2건만 표시합니다.');
  assert.equal(trendSentence([], { referenceOnly: false, aided: true }),
    '이번 측정은 읽기 도움을 켠 기록이라 추이에 넣지 않았습니다. 도움 없이 기준 지문을 읽은 기록이 아직 없습니다.');
  assert.equal(trendSentence([r(1, 98)], { referenceOnly: true, aided: true }), trendSentence([r(1, 98)], { referenceOnly: true }));
  assert.equal(trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false, aided: false }), trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false }));
});

test('report page: the aid banner exists and report.js fills it from aidNote', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const html = read('report.html');
  assert.match(html, /<div id="aid-banner"[^>]* hidden>[\s\S]*?<p class="banner-title">읽기 도움을 켜고 읽은 기록입니다<\/p>\s*<p id="aid-note" class="banner-body"><\/p>/);
  assert.ok(html.indexOf('id="aid-banner"') > html.indexOf('id="ref-banner"'), 'after the 참고용 banner');
  const js = read('js/report.js');
  assert.match(js, /aidNote\(aid\)/);
  assert.match(js, /reportTiles\(m, [^)]*aid, other\)/);
  assert.match(js, /glanceSentence\(m, [^)]*aid\)/);
  assert.match(js, /aided:/);
});

test('trendSentence: a session on a passage outside the trend says it is not one of the points', () => {
  const r = (i, wpm) => ({ startedAt: i, wpm, regressionRate: 0.1, reliable: true });
  assert.equal(trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false, aided: false, otherPassage: true }),
    '이번 측정은 기준 지문이 아닌 글을 읽은 기록이라 추이에 넣지 않았습니다. 기준 지문을 읽은 기록 2건만 표시합니다.');
  assert.equal(trendSentence([], { referenceOnly: false, aided: false, otherPassage: true }),
    '이번 측정은 기준 지문이 아닌 글을 읽은 기록이라 추이에 넣지 않았습니다. 기준 지문을 읽은 기록이 아직 없습니다.');
  // The more specific reasons keep their own sentence.
  assert.equal(trendSentence([r(1, 98)], { referenceOnly: false, aided: true, otherPassage: true }), trendSentence([r(1, 98)], { referenceOnly: false, aided: true }));
  assert.equal(trendSentence([r(1, 98)], { referenceOnly: true, otherPassage: true }), trendSentence([r(1, 98)], { referenceOnly: true }));
  // A session that is one of the points is unchanged.
  assert.equal(trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false, otherPassage: false }), trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false }));
  const js = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'report.js'), 'utf8');
  assert.match(js, /const other = !data\.trend\.some\(\(p\) => p\.startedAt === startedAt\);[\s\S]*otherPassage: other,/, 'report.js tells the sentence when this session is not in the trend');
});

test('reportTiles: a record of another passage is not set beside the reference passage speed', () => {
  for (const previous of [91.6, null]) {
    const [wpm, ...rest] = reportTiles(lineOk, previous, 'none', true);
    assert.equal(wpm.value, 99);
    assert.equal(wpm.caption, '기준 지문이 아닌 글');
    assert.deepEqual(rest, reportTiles(lineOk, previous).slice(1));
  }
  // A reading aid still says the aid: that is the stronger reason the record stands apart.
  assert.equal(reportTiles(lineOk, 91.6, 'chunks', true)[0].caption, '읽기 도움을 켠 기록');
  assert.deepEqual(reportTiles(lineOk, 91.6, 'none', false), reportTiles(lineOk, 91.6));
});

test('report.js: another passage is never called the first measurement, and its tile is told so', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'report.js'), 'utf8');
  assert.match(src, /const other = !data\.trend\.some\(\(p\) => p\.startedAt === startedAt\);/);
  assert.match(src, /reportTiles\(m, previous, aid, other\)/);
  assert.match(src, /glanceSentence\(m, previous === null && !other, aid\)/);
  assert.match(src, /otherPassage: other,/);
});

test('print: a report a little taller than one A4 page is shrunk to fit; one that would become unreadable is left alone', () => {
  const { printFit, PRINT_PAGE } = require('../public/js/metrics-view.js');
  // A4 (210 x 297mm) less the 12.7mm margin on each side, in CSS px (96 per inch), rounded down in height.
  const html = fs.readFileSync(path.join(__dirname, '../public/report.html'), 'utf8');
  assert.match(html, /@page \{ size: A4; margin: 12\.7mm; \}/);
  assert.deepEqual(PRINT_PAGE, { w: Math.round((210 - 25.4) * 96 / 25.4), h: Math.floor((297 - 25.4) * 96 / 25.4) });
  assert.deepEqual(PRINT_PAGE, { w: 698, h: 1026 });
  // fitsAt(zoom) lays the report out at that zoom and says whether it is one page. The measured
  // height of a report that does not fit includes the gap before the next page, so it is tried, not computed.
  const tried = [];
  const need = (max) => (z) => { tried.push(z); return z <= max; };
  assert.equal(printFit(need(1)), 1);
  assert.deepEqual(tried, [1], 'a report that fits is not touched');
  assert.equal(printFit(need(0.93)), 0.9, 'the largest step that fits');
  assert.equal(printFit(need(0.8)), 0.8);
  tried.length = 0;
  assert.equal(printFit(need(0.79)), 1, 'below 80% the text is too small: two pages at full size instead');
  assert.deepEqual(tried, [1, 0.95, 0.9, 0.85, 0.8]);

  // The number of pages is fixed before the print layout exists (a zoom set from the print media
  // listener leaves an empty second page), so the zoom is chosen in beforeprint, with the print rules
  // switched on for a moment at the printable width, and removed in afterprint.
  const js = fs.readFileSync(path.join(__dirname, '../public/js/report.js'), 'utf8');
  assert.doesNotMatch(js, /matchMedia\('print'\)/);
  const before = js.slice(js.indexOf("addEventListener('beforeprint'"), js.indexOf("addEventListener('afterprint'"));
  assert.match(before, /r\.media\.mediaText = 'all'[\s\S]*style\.width = `\$\{PRINT_PAGE\.w\}px`[\s\S]*setZoom\(printFit\([\s\S]*style\.width = ''[\s\S]*r\.media\.mediaText = 'print'/);
  assert.match(before, /main\.getBoundingClientRect\(\)\.height <= PRINT_PAGE\.h/);
  assert.match(js, /addEventListener\('afterprint', \(\) => setZoom\(1\)\)/);
});
