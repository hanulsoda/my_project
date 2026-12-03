'use strict';
// 속도 띠 (public/js/pace-band.js): the schedule, the starting speed (records or grade default) and
// the one overlay element that tints the line being read without moving any word box.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PACE, AIDS, paceSchedule, paceWpm, startPaceBand, withTimeout, parseAid, isStaffRole, lineRects, lineWordCounts, aidLine,
} = require('../public/js/pace-band.js');

const PUBLIC = path.join(__dirname, '..', 'public');

test('PACE is frozen with the spec values', () => {
  assert.equal(Object.isFrozen(PACE), true);
  assert.equal(Object.isFrozen(PACE.DEFAULT_WPM), true);
  assert.equal(PACE.LEAD_MS, 1500);
  assert.equal(PACE.MIN_LINE_MS, 1200);
  assert.equal(PACE.MAX_LINE_MS, 8000);
  assert.equal(PACE.GAIN, 1.0);
  assert.deepEqual({ ...PACE.DEFAULT_WPM }, { elementary: 80, middle: 120, high: 150 });
  assert.equal(PACE.SCREEN_DIFF_RATIO, 0.15);
  assert.equal(PACE.COACH_WAIT_MS, 2500);
  assert.throws(() => { 'use strict'; PACE.LEAD_MS = 1; }, TypeError);
});

test('paceSchedule scales with word count and clamps to min and max', () => {
  // words / wpm * 60000: 10 words at 120 wpm = 5000 ms, 20 words = 10000 -> max
  assert.deepEqual(paceSchedule([10], 120), [5000]);
  assert.deepEqual(paceSchedule([5, 10, 15], 120), [2500, 5000, 7500]);
  assert.deepEqual(paceSchedule([20], 120), [PACE.MAX_LINE_MS]);
  assert.deepEqual(paceSchedule([1], 120), [PACE.MIN_LINE_MS]); // 500 ms -> min
  assert.deepEqual(paceSchedule([0], 120), [PACE.MIN_LINE_MS]);
  assert.deepEqual(paceSchedule([8, 8], 60), [8000, 8000]); // exactly the max
  assert.deepEqual(paceSchedule([4], 120), [2000]);
  assert.deepEqual(paceSchedule([], 120), []);
  assert.deepEqual(paceSchedule(null, 120), []);
  assert.deepEqual(paceSchedule([NaN, -3, 'x'], 120), [PACE.MIN_LINE_MS, PACE.MIN_LINE_MS, PACE.MIN_LINE_MS]);
  // faster wpm, shorter dwell
  const slow = paceSchedule([9], 60)[0];
  const fast = paceSchedule([9], 180)[0];
  assert.ok(fast < slow);
});

test('paceSchedule falls back to the default wpm for 0, NaN, negative', () => {
  const dflt = paceSchedule([10, 6], 120);
  for (const bad of [0, NaN, -50, Infinity, -Infinity, null, undefined, '120', {}]) {
    assert.deepEqual(paceSchedule([10, 6], bad), dflt, String(bad));
  }
});

test('paceWpm uses records when paceBase.wpm is positive and the screen is within 15%', () => {
  const base = { wpm: 100, screen: { w: 1000, h: 800 } };
  assert.deepEqual(paceWpm(base, { w: 1000, h: 800 }, 'middle'), { wpm: 100, source: 'records' });
  assert.deepEqual(paceWpm(base, { w: 1100, h: 700 }, 'high'), { wpm: 100, source: 'records' });
  // exactly 15% is still inside
  assert.equal(paceWpm(base, { w: 1150, h: 680 }, 'elementary').source, 'records');
  // GAIN applies and the result is rounded
  assert.equal(paceWpm({ wpm: 97.6, screen: { w: 1000, h: 800 } }, { w: 1000, h: 800 }, 'middle').wpm, 98);
});

test('paceWpm falls back to the grade default for null wpm, missing screen, a screen more than 15% different, an unknown grade band (middle)', () => {
  const screen = { w: 1000, h: 800 };
  const dflt = (wpm) => ({ wpm, source: 'default' });
  // null / missing / non-positive / non-finite wpm
  for (const wpm of [null, undefined, 0, -10, NaN, Infinity, '100']) {
    assert.deepEqual(paceWpm({ wpm, screen }, screen, 'elementary'), dflt(80), String(wpm));
  }
  // paceBase of an odd shape
  for (const pb of [null, undefined, 5, 'x', [], {}, { wpm: 100 }, { wpm: 100, screen: null }, { wpm: 100, screen: { w: 1000 } },
    { wpm: 100, screen: { w: NaN, h: 800 } }, { wpm: 100, screen: { w: 0, h: 0 } }]) {
    assert.deepEqual(paceWpm(pb, screen, 'high'), dflt(150), JSON.stringify(pb));
  }
  // current screen missing or odd
  for (const now of [null, undefined, {}, { w: 1000 }, { w: NaN, h: 800 }, 3]) {
    assert.deepEqual(paceWpm({ wpm: 100, screen }, now, 'middle'), dflt(120), JSON.stringify(now));
  }
  // more than 15% different in either direction (width or height)
  assert.equal(paceWpm({ wpm: 100, screen }, { w: 1151, h: 800 }, 'middle').source, 'default');
  assert.equal(paceWpm({ wpm: 100, screen }, { w: 849, h: 800 }, 'middle').source, 'default');
  assert.equal(paceWpm({ wpm: 100, screen }, { w: 1000, h: 921 }, 'middle').source, 'default');
  assert.equal(paceWpm({ wpm: 100, screen }, { w: 1000, h: 679 }, 'middle').source, 'default');
  // grade defaults, and an unknown grade band falls back to middle
  assert.equal(paceWpm(null, screen, 'elementary').wpm, 80);
  assert.equal(paceWpm(null, screen, 'middle').wpm, 120);
  assert.equal(paceWpm(null, screen, 'high').wpm, 150);
  for (const g of ['college', '', null, undefined, 7, 'constructor', '__proto__', 'toString']) {
    assert.deepEqual(paceWpm(null, screen, g), dflt(120), String(g));
  }
});

// ---- startPaceBand with a fake document and a fake clock -----------------------------------------

function fakeDocument() {
  const created = [];
  const children = [];
  const doc = {
    createElement(tag) {
      const el = {
        tag, style: {}, attrs: {}, classes: new Set(), parent: null, removed: 0,
        classList: { add: (c) => el.classes.add(c), remove: (c) => el.classes.delete(c), contains: (c) => el.classes.has(c) },
        setAttribute(k, v) { el.attrs[k] = String(v); },
        remove() { el.removed++; if (el.parent) { const i = children.indexOf(el); if (i >= 0) children.splice(i, 1); el.parent = null; } },
      };
      created.push(el);
      return el;
    },
    body: { appendChild(el) { el.parent = doc.body; children.push(el); return el; } },
  };
  return { doc, created, children };
}

function withFakeClock(fn) {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const timers = new Map();
  let now = 0;
  let nextId = 1;
  globalThis.setTimeout = (cb, ms) => { const id = nextId++; timers.set(id, { cb, at: now + (Number(ms) || 0) }); return id; };
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  const clock = {
    pending: () => timers.size,
    // Advance by ms, firing due timers in time order (timers set while firing count too).
    tick(ms) {
      const end = now + ms;
      for (;;) {
        let nextKey = null;
        for (const [k, t] of timers) if (t.at <= end && (nextKey === null || t.at < timers.get(nextKey).at)) nextKey = k;
        if (nextKey === null) break;
        const t = timers.get(nextKey);
        timers.delete(nextKey);
        now = Math.max(now, t.at);
        t.cb();
      }
      now = end;
    },
  };
  try { return fn(clock); } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; }
}

const LINES = [
  { top: 100, left: 40, width: 800, height: 36 },
  { top: 140, left: 40, width: 800, height: 36 },
  { top: 180, left: 40, width: 500, height: 36 },
];

test('startPaceBand with a fake document: appends one band, moves per dwell, stop() removes it and is idempotent, nothing left after the last line', () => {
  withFakeClock((clock) => {
    const { doc, created, children } = fakeDocument();
    const h = startPaceBand(doc, LINES, [2000, 3000, 2500]);
    assert.equal(typeof h.stop, 'function');
    // exactly one element, on the body, an overlay that takes no clicks and is hidden from screen readers
    assert.equal(created.length, 1);
    assert.equal(children.length, 1);
    const band = children[0];
    assert.equal(band.attrs['aria-hidden'], 'true');
    assert.equal(band.style.pointerEvents, 'none');
    assert.equal(band.style.position, 'fixed');
    assert.ok(band.classes.has('pace-band'));
    assert.equal(band.classes.has('pace-band-reduced'), false);
    // before the lead time nothing is shown
    clock.tick(PACE.LEAD_MS - 1);
    assert.equal(band.style.display, 'none');
    clock.tick(1);
    assert.notEqual(band.style.display, 'none');
    assert.equal(band.style.top, '100px');
    assert.equal(band.style.left, '40px');
    assert.equal(band.style.width, '800px');
    assert.equal(band.style.height, '36px');
    // line 1 after dwells[0], line 2 after dwells[1]
    clock.tick(1999);
    assert.equal(band.style.top, '100px');
    clock.tick(1);
    assert.equal(band.style.top, '140px');
    clock.tick(3000);
    assert.equal(band.style.top, '180px');
    assert.equal(band.style.width, '500px');
    // after the last dwell the band is gone and no timer is left
    clock.tick(2500);
    assert.equal(children.length, 0);
    assert.equal(clock.pending(), 0);
    // stop() afterwards (and again) is harmless
    h.stop();
    h.stop();
    assert.equal(children.length, 0);
    assert.equal(clock.pending(), 0);
  });
});

test('startPaceBand: stop() mid-way clears every timer, removes the band, and is idempotent', () => {
  withFakeClock((clock) => {
    const { doc, children } = fakeDocument();
    const h = startPaceBand(doc, LINES, [2000, 3000, 2500]);
    const band = children[0];
    clock.tick(PACE.LEAD_MS + 2500);
    assert.equal(band.style.top, '140px');
    h.stop();
    assert.equal(children.length, 0);
    assert.equal(clock.pending(), 0);
    h.stop();
    assert.equal(band.removed >= 1, true);
    clock.tick(60000); // nothing fires and nothing comes back
    assert.equal(children.length, 0);
    assert.equal(band.style.top, '140px');
    // stop() before the lead time is over cancels the start
    const second = fakeDocument();
    const h2 = startPaceBand(second.doc, LINES, [2000, 3000, 2500]);
    h2.stop();
    assert.equal(second.children.length, 0);
    assert.equal(clock.pending(), 0);
  });
});

test('startPaceBand: opts.reduced marks the band so read.css drops the move animation', () => {
  withFakeClock((clock) => {
    const { doc, children } = fakeDocument();
    startPaceBand(doc, LINES, [2000, 2000, 2000], { reduced: true });
    assert.equal(children[0].classes.has('pace-band-reduced'), true);
    // no inline transition is ever set (the transition lives in read.css)
    clock.tick(PACE.LEAD_MS + 2000);
    assert.equal(children[0].style.transition, undefined);
  });
  withFakeClock((clock) => {
    const { doc, children } = fakeDocument();
    startPaceBand(doc, LINES, [2000, 2000, 2000]);
    clock.tick(PACE.LEAD_MS + 2000);
    assert.equal(children[0].style.transition, undefined);
  });
});

test('startPaceBand: no lines, a missing document or bad dwells never throw and leave nothing behind', () => {
  withFakeClock((clock) => {
    const a = fakeDocument();
    startPaceBand(a.doc, [], []).stop();
    assert.equal(a.children.length, 0);
    assert.doesNotThrow(() => startPaceBand(null, LINES, [1000]).stop());
    assert.doesNotThrow(() => startPaceBand({}, LINES, [1000]).stop());
    // a dwell that is missing or not a number falls back to the minimum line time
    const b = fakeDocument();
    startPaceBand(b.doc, LINES.slice(0, 2), [NaN]);
    clock.tick(PACE.LEAD_MS + PACE.MIN_LINE_MS);
    assert.equal(b.children[0].style.top, '140px');
    clock.tick(PACE.MIN_LINE_MS);
    assert.equal(b.children.length, 0);
    assert.equal(clock.pending(), 0);
  });
});

test('timers and the document are restored after the fake clock (no leaked stubs)', () => {
  const before = globalThis.setTimeout;
  withFakeClock(() => { assert.notEqual(globalThis.setTimeout, before); });
  assert.equal(globalThis.setTimeout, before);
});

// ---- wiring and the "never moves a word box" guarantee --------------------------------------------

test('read.html loads pace-band.js right after chunks.js', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'read.html'), 'utf8');
  const a = html.indexOf('<script src="/js/chunks.js"></script>');
  const b = html.indexOf('<script src="/js/pace-band.js"></script>');
  assert.ok(a > 0 && b > a);
  assert.equal(html.slice(a).split('\n')[1].trim(), '<script src="/js/pace-band.js"></script>');
});

test('the band style lives in read.css on .pace-band and never touches the passage or its words', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'css/read.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.pace-band\s*\{([^}]*)\}/);
  assert.ok(rule, '.pace-band rule');
  assert.match(rule[1], /pointer-events:\s*none/);
  assert.match(rule[1], /transition:[^;]*top[^;]*height/);
  assert.match(rule[1], /z-index:\s*\d+/);
  assert.match(css, /\.pace-band\.pace-band-reduced\s*\{[^}]*transition:\s*none/);
  // no rule mixes the band with #passage / .w
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    if (/pace-band/.test(m[1])) assert.doesNotMatch(m[1], /#passage|\.w\b/, m[1]);
  }
  // the script only ever writes the band's own style, never a word span or #passage
  const js = fs.readFileSync(path.join(PUBLIC, 'js/pace-band.js'), 'utf8');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|outerHTML|getElementById|querySelector/);
  assert.doesNotMatch(js, /\.transition\s*=/);
});

// ---- reading-screen helpers (parseAid, lineRects, lineWordCounts, aidLine) -----------------------

test('parseAid: staff reads ?aid=none|chunks|pace|both, anything else is none', () => {
  assert.deepEqual([...AIDS], ['none', 'chunks', 'pace', 'both']);
  for (const a of AIDS) assert.equal(parseAid(`?child=3&aid=${a}`, true), a);
  assert.equal(parseAid('?child=3&aid=other', true), 'none');
  assert.equal(parseAid('?aid=CHUNKS', true), 'none');
  assert.equal(parseAid('?aid=', true), 'none');
  assert.equal(parseAid('?child=3', true), 'none');
  assert.equal(parseAid('', true), 'none');
  assert.equal(parseAid(undefined, true), 'none');
  assert.equal(parseAid(null, true), 'none');
  assert.equal(parseAid('?aid=both&aid=chunks', true), 'both'); // the first one counts, as URLSearchParams.get
  assert.equal(parseAid('?aid=__proto__', true), 'none');
});

test('parseAid: a student session (or anything not exactly true) always gets none', () => {
  for (const a of AIDS) assert.equal(parseAid(`?aid=${a}`, false), 'none');
  assert.equal(parseAid('?aid=both', undefined), 'none');
  assert.equal(parseAid('?aid=both', null), 'none');
  assert.equal(parseAid('?aid=both', 'yes'), 'none');
});

test('isStaffRole: only the teacher and director roles (as /api/me reports them) are staff; unset or unknown is not', () => {
  assert.equal(isStaffRole('teacher'), true);
  assert.equal(isStaffRole('admin'), true);
  for (const r of ['student', undefined, null, '', 'Teacher', 'ADMIN', ' admin', 'director', 'guest', 0, true, {}, ['admin']]) {
    assert.equal(isStaffRole(r), false, JSON.stringify(r));
  }
  // an unset role (the page has not heard from /api/me) never turns the address aid on
  assert.equal(parseAid('?aid=both', isStaffRole(undefined)), 'none');
  assert.equal(parseAid('?aid=both', isStaffRole('teacher')), 'both');
  assert.equal(parseAid('?aid=both', isStaffRole('admin')), 'both');
  assert.equal(parseAid('?aid=both', isStaffRole('student')), 'none');
});

const BOXES = [
  { i: 0, line: 0, x: 40, y: 100, w: 50, h: 30 },
  { i: 1, line: 0, x: 100, y: 102, w: 60, h: 28 },
  { i: 2, line: 0, x: 170, y: 98, w: 40, h: 32 },
  { i: 3, line: 1, x: 40, y: 150, w: 70, h: 30 },
  { i: 4, line: 1, x: 120, y: 150, w: 90, h: 31 },
];

test('lineRects: one viewport rectangle per line from the word boxes (top=min y, bottom=max y+h, left=min x, right=max x+w)', () => {
  assert.deepEqual(lineRects(BOXES), [
    { top: 98, left: 40, width: 170, height: 32 }, // right 210, bottom 130
    { top: 150, left: 40, width: 170, height: 31 },
  ]);
});

test('lineRects: ordered by line number whatever the box order, leaves its input alone, ignores unusable boxes', () => {
  const input = [BOXES[4], BOXES[0], { line: 0, x: NaN, y: 1, w: 1, h: 1 }, null, BOXES[3], BOXES[1], BOXES[2], { x: 1, y: 1, w: 1, h: 1 }];
  const copy = JSON.stringify(input);
  assert.deepEqual(lineRects(input), lineRects(BOXES));
  assert.equal(JSON.stringify(input), copy);
  assert.deepEqual(lineRects([]), []);
  assert.deepEqual(lineRects(undefined), []);
  assert.deepEqual(lineRects('x'), []);
  // a gap in the line numbers (lines 0 and 2) keeps the order and does not invent a line
  assert.equal(lineRects([{ line: 2, x: 0, y: 50, w: 10, h: 10 }, { line: 0, x: 0, y: 10, w: 10, h: 10 }]).length, 2);
});

test('lineWordCounts matches lineRects line for line and feeds paceSchedule', () => {
  assert.deepEqual(lineWordCounts(BOXES), [3, 2]);
  assert.equal(lineWordCounts(BOXES).length, lineRects(BOXES).length);
  assert.deepEqual(lineWordCounts([]), []);
  assert.deepEqual(lineWordCounts(undefined), []);
  assert.deepEqual(paceSchedule(lineWordCounts(BOXES), 120), [1500, PACE.MIN_LINE_MS]); // 3 words = 1500 ms; 2 words = 1000 ms, raised to the minimum
});

test('aidLine: the one teacher-only line (empty for none)', () => {
  assert.equal(aidLine('none', null), '');
  assert.equal(aidLine('bogus', null), '');
  assert.equal(aidLine('chunks', null), '선생님: 읽기 도움 끊어 읽기 표시');
  assert.equal(aidLine('chunks', { wpm: 90, source: 'records' }), '선생님: 읽기 도움 끊어 읽기 표시');
  assert.equal(aidLine('pace', { wpm: 90, source: 'records' }), '선생님: 속도 띠 90 낱말/분 (기록 기준)');
  assert.equal(aidLine('pace', { wpm: 80, source: 'default' }), '선생님: 속도 띠 80 낱말/분 (기본값)');
  assert.equal(aidLine('both', { wpm: 90, source: 'records' }), '선생님: 표시와 띠 함께 · 90 낱말/분 (기록 기준)');
  assert.equal(aidLine('both', { wpm: 120, source: 'default' }), '선생님: 표시와 띠 함께 · 120 낱말/분 (기본값)');
  // a band aid without a speed (should not happen) still says something true and never throws
  assert.equal(aidLine('pace', null), '선생님: 속도 띠');
  assert.equal(aidLine('both', null), '선생님: 표시와 띠 함께');
});

// ---- withTimeout (bounds the saved-record request in read.js onStart) ---------------------------

// A manual clock for async tests: timers fire only on fireAll(); restored in finally.
async function withAsyncClock(fn) {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const timers = new Map();
  let nextId = 1;
  globalThis.setTimeout = (cb, ms) => { const id = nextId++; timers.set(id, { cb, ms }); return id; };
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  const clock = { pending: () => timers.size, delays: () => [...timers.values()].map((t) => t.ms), fireAll() { for (const [id, t] of [...timers]) { timers.delete(id); t.cb(); } } };
  try { return await fn(clock); } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; }
}
const flush = () => new Promise((r) => { const real = globalThis.setImmediate; real(r); });

test('withTimeout: a fast promise wins with its value and the timer is cleared', async () => {
  await withAsyncClock(async (clock) => {
    const v = await withTimeout(Promise.resolve({ wpm: 90 }), 2500, null);
    assert.deepEqual(v, { wpm: 90 });
    assert.equal(clock.pending(), 0, 'no timer left behind');
  });
});

test('withTimeout: a slow promise gives the fallback after ms; a late resolution changes nothing', async () => {
  await withAsyncClock(async (clock) => {
    let late;
    const slow = new Promise((r) => { late = r; });
    const out = withTimeout(slow, 2500, null);
    assert.deepEqual(clock.delays(), [2500]);
    let settled = false;
    out.then(() => { settled = true; });
    await flush();
    assert.equal(settled, false, 'still waiting before the time is up');
    clock.fireAll();
    assert.equal(await out, null);
    late({ wpm: 90 }); // too late
    await flush();
    assert.equal(await out, null);
    assert.equal(clock.pending(), 0);
  });
});

test('withTimeout: a rejected promise gives the fallback (never rejects) and clears the timer', async () => {
  await withAsyncClock(async (clock) => {
    assert.equal(await withTimeout(Promise.reject(new Error('down')), 2500, 'fb'), 'fb');
    assert.equal(clock.pending(), 0);
    assert.equal(await withTimeout(undefined, 2500, 'x'), undefined); // a non-promise is just a value
  });
});

test('withTimeout: a rejection that comes after the timeout is swallowed too', async () => {
  await withAsyncClock(async (clock) => {
    let fail;
    const slow = new Promise((_, rej) => { fail = rej; });
    const out = withTimeout(slow, 100, 'fb');
    clock.fireAll();
    assert.equal(await out, 'fb');
    fail(new Error('late'));
    await flush(); // an unhandled rejection would fail the run
    assert.equal(await out, 'fb');
  });
});
