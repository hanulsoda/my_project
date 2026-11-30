'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { coachFor, COACH } = require('../server/coach');

let seq = 0;
// A reliable, unremarkable session. `over` may set kind, screen, id, startedAt, and `metrics`
// (merged over the defaults).
function mk(over = {}) {
  seq += 1;
  const { metrics, ...top } = over;
  return {
    id: seq,
    kind: 'new',
    startedAt: seq * 1000,
    screen: { w: 1280, h: 800 },
    ...top,
    metrics: {
      reliable: true, wpm: 120, completed: true, regressions: 0, skippedLines: 0,
      linesRead: 10, totalLines: 10, longDwellLines: [],
      ...metrics,
    },
  };
}
const ids = (r) => r.findings.map((f) => f.id);
const many = (n, over) => Array.from({ length: n }, () => mk(over));

test('need_more with fewer than 3 reliable comparable sessions', () => {
  const sessions = [
    ...many(5, { metrics: { reliable: false, regressions: 9 } }),
    ...many(2),
  ];
  const r = coachFor(sessions);
  assert.equal(r.status, 'need_more');
  assert.equal(r.comparable, 2);
  assert.equal(r.findings.length, 0);
  assert.equal(r.progress.status, 'hold');
});

test('unreliable sessions never produce findings', () => {
  const sessions = [
    ...many(4, { metrics: { reliable: false, regressions: 9, skippedLines: 9, completed: false, longDwellLines: [1, 2, 3] } }),
    ...many(3),
  ];
  const r = coachFor(sessions);
  assert.equal(r.status, 'ok');
  assert.equal(r.findings.length, 0);
  assert.equal(r.excluded, 0, 'unreliable sessions are not "other screen" and are not counted');
});

test('regressions finding needs 2 of the latest 3', () => {
  const bad = { metrics: { regressions: 4, linesRead: 10 } };
  const two = coachFor([mk(), mk(bad), mk(bad)]);
  assert.ok(ids(two).includes('regressions'));
  const f = two.findings.find((x) => x.id === 'regressions');
  assert.equal(typeof f.text, 'string');
  assert.equal(typeof f.evidence, 'string');
  assert.equal(typeof f.trainingKey, 'string');
  assert.match(f.evidence, /3번 중 2번/);
  const one = coachFor([mk(), mk(), mk(bad)]);
  assert.ok(!ids(one).includes('regressions'));
  // older sessions outside the latest 3 do not count
  const old = coachFor([mk(bad), mk(bad), mk(), mk(), mk(bad)]);
  assert.ok(!ids(old).includes('regressions'));
});

test('skips finding needs 2 of the latest 3', () => {
  const bad = { metrics: { skippedLines: 2, totalLines: 10 } };
  assert.ok(ids(coachFor([mk(), mk(bad), mk(bad)])).includes('skips'));
  assert.ok(!ids(coachFor([mk(), mk(), mk(bad)])).includes('skips'));
});

test('long_lines finding needs 2 of the latest 3', () => {
  const bad = { metrics: { longDwellLines: [{ line: 1 }, { line: 4 }, { line: 5 }], linesRead: 10 } };
  assert.ok(ids(coachFor([mk(), mk(bad), mk(bad)])).includes('long_lines'));
  assert.ok(!ids(coachFor([mk(), mk(), mk(bad)])).includes('long_lines'));
});

test('incomplete finding needs 2 of the latest 3', () => {
  const bad = { metrics: { completed: false } };
  assert.ok(ids(coachFor([mk(), mk(bad), mk(bad)])).includes('incomplete'));
  assert.ok(!ids(coachFor([mk(), mk(), mk(bad)])).includes('incomplete'));
});

test('slow compares reference sessions only', () => {
  const ref = (wpm) => mk({ kind: 'reference', metrics: { wpm } });
  const r = coachFor([ref(120), ref(120), ref(80)]);
  assert.ok(ids(r).includes('slow'));
  assert.match(r.findings.find((f) => f.id === 'slow').evidence, /80/);
  // only 1 earlier reference session: not enough to judge
  assert.ok(!ids(coachFor([mk({ kind: 'new', metrics: { wpm: 120 } }), ref(120), ref(80)])).includes('slow'));
  // slow wpm on new passages only
  const newOnly = coachFor([ref(120), ref(120), ref(120), mk({ metrics: { wpm: 40 } }), mk({ metrics: { wpm: 40 } })]);
  assert.ok(!ids(newOnly).includes('slow'));
  // not slow enough (80 > 0.75 * 100)
  assert.ok(!ids(coachFor([ref(100), ref(100), ref(80)])).includes('slow'));
});

test('other-screen sessions are excluded and counted', () => {
  const tablet = { screen: { w: 820, h: 1180 } };
  const sessions = [...many(3, { screen: { w: 1280, h: 800 } }), ...many(2, tablet)];
  // the latest reliable session decides the reference screen: put the laptop ones last
  const r = coachFor([...many(2, tablet), ...many(3)]);
  assert.equal(r.comparable, 3);
  assert.equal(r.excluded, 2);
  assert.equal(r.status, 'ok');
  // a near-same screen (within 15%) is still comparable
  const near = coachFor([mk({ screen: { w: 1366, h: 768 } }), ...many(3)]);
  assert.equal(near.comparable, 4);
  assert.equal(near.excluded, 0);
  // when the newest session is on the other screen, that screen is the reference
  const flipped = coachFor(sessions);
  assert.equal(flipped.comparable, 2);
  assert.equal(flipped.status, 'need_more');
  assert.equal(flipped.excluded, 3);
});

test('other-screen sessions never feed findings', () => {
  const tablet = { screen: { w: 820, h: 1180 }, metrics: { regressions: 9, completed: false } };
  const r = coachFor([...many(3, tablet), ...many(3)]);
  assert.equal(r.findings.length, 0);
  assert.equal(r.excluded, 3);
});

test('metrics without optional fields do not throw', () => {
  const bare = (m) => ({ id: ++seq, kind: 'new', startedAt: seq, screen: { w: 1280, h: 800 }, metrics: { reliable: true, ...m } });
  assert.doesNotThrow(() => coachFor([bare({}), bare({ wpm: 100 }), bare({ regressions: 3 })]));
  const noLong = coachFor([mk({ metrics: { longDwellLines: undefined } }), mk({ metrics: { longDwellLines: undefined } }), mk({ metrics: { longDwellLines: undefined } })]);
  assert.ok(!ids(noLong).includes('long_lines'));
  const noTotal = coachFor(many(3, { metrics: { totalLines: undefined, skippedLines: 5 } }));
  assert.ok(!ids(noTotal).includes('skips'));
  assert.doesNotThrow(() => coachFor(many(7, { metrics: { totalLines: undefined, linesRead: undefined, wpm: undefined } })));
  assert.doesNotThrow(() => coachFor([]));
  assert.equal(coachFor([]).status, 'need_more');
});

test('progress is hold below 6 comparable sessions; better when speed and regressions improve over 6', () => {
  assert.equal(coachFor(many(5)).progress.status, 'hold');

  const ref = (wpm, regressions) => mk({ kind: 'reference', metrics: { wpm, regressions } });
  const better = coachFor([ref(80, 5), ref(80, 5), ref(80, 5), ref(120, 1), ref(120, 1), ref(120, 1)]);
  assert.equal(better.progress.status, 'better');
  assert.equal(better.progress.parts.speed, 'better');
  assert.equal(better.progress.parts.regressions, 'better');
  assert.equal(better.progress.parts.skips, 'same');

  const worse = coachFor([ref(120, 1), ref(120, 1), ref(120, 1), ref(80, 5), ref(80, 5), ref(80, 5)]);
  assert.equal(worse.progress.status, 'worse');
  assert.equal(worse.progress.parts.speed, 'worse');
  assert.equal(worse.progress.parts.regressions, 'worse');

  const same = coachFor(many(6, { kind: 'reference' }));
  assert.equal(same.progress.status, 'same');
  assert.deepEqual(same.progress.parts, { speed: 'same', regressions: 'same', skips: 'same' });
});

test('progress speed part holds without 2 reference sessions in each window', () => {
  const r = coachFor([...many(3, { kind: 'new' }), ...many(3, { kind: 'new', metrics: { regressions: 0 } })]);
  assert.equal(r.progress.parts.speed, 'hold');
  assert.equal(r.progress.status, 'same');
  const oneRef = coachFor([mk({ kind: 'reference' }), mk(), mk(), mk({ kind: 'reference' }), mk({ kind: 'reference' }), mk()]);
  assert.equal(oneRef.progress.parts.speed, 'hold', 'only 1 reference session in the earlier window');
});

test('progress change under 15% counts as same; one better and one worse part is mixed', () => {
  const ref = (wpm, regressions) => mk({ kind: 'reference', metrics: { wpm, regressions } });
  const small = coachFor([ref(100, 2), ref(100, 2), ref(100, 2), ref(110, 2), ref(110, 2), ref(110, 2)]);
  assert.equal(small.progress.parts.speed, 'same');
  const mixed = coachFor([ref(80, 1), ref(80, 1), ref(80, 1), ref(120, 5), ref(120, 5), ref(120, 5)]);
  assert.equal(mixed.progress.parts.speed, 'better');
  assert.equal(mixed.progress.parts.regressions, 'worse');
  assert.equal(mixed.progress.status, 'mixed', 'one part better and one worse is "mixed", not "worse"');
});

test('every finding carries text, evidence and a training key; text never claims a word', () => {
  const all = { metrics: { regressions: 5, skippedLines: 3, completed: false, longDwellLines: [1, 2, 3] } };
  const ref = (wpm, over) => mk({ kind: 'reference', ...over, metrics: { wpm, ...(over && over.metrics) } });
  const r = coachFor([ref(120), ref(120), ref(60, all), ref(60, all)]);
  assert.deepEqual(ids(r).sort(), ['incomplete', 'long_lines', 'regressions', 'skips', 'slow']);
  for (const f of r.findings) {
    assert.ok(f.text.length > 0 && f.evidence.length > 0 && f.trainingKey.length > 0, f.id);
    assert.match(f.text, /요[.)]*$/, `${f.id} should be 해요체`);
  }
});

test('coachFor does not mutate its input', () => {
  const sessions = many(6, { metrics: { regressions: 4 } });
  const before = JSON.stringify(sessions);
  coachFor(sessions);
  assert.equal(JSON.stringify(sessions), before);
});

test('COACH is frozen', () => {
  assert.ok(Object.isFrozen(COACH));
  assert.deepEqual({ ...COACH }, {
    MIN_RELIABLE: 3, RECENT: 3, HOLD_IN: 2, REGRESSION_RATE: 0.35, SKIP_RATE: 0.15,
    SLOW_RATIO: 0.75, LONG_LINE_RATE: 0.25, CHANGE_RATIO: 0.15, MIN_RATE_DELTA: 0.05, SCREEN_DIFF_RATIO: 0.15,
  });
});

// ---- F1: the rate parts need an absolute change of MIN_RATE_DELTA per line, not only a relative one.
// 20-line passages: one regression = 0.05 per line.
const probe = (reg, skip = 0, over = {}) => mk({ kind: 'reference', metrics: { linesRead: 20, totalLines: 20, regressions: reg, skippedLines: skip, ...over } });
const win = (n, reg, skip) => Array.from({ length: n }, () => probe(reg, skip));
const sixOf = (prevReg, recentReg, prevSkip = 0, recentSkip = 0) => coachFor([...win(3, prevReg, prevSkip), ...win(3, recentReg, recentSkip)]);

test('MIN_RATE_DELTA is 0.05', () => {
  assert.equal(COACH.MIN_RATE_DELTA, 0.05);
});

test('progress: one extra regression in a single recent session never moves the median (stays same)', () => {
  const r = coachFor([probe(0), probe(0), probe(0), probe(0), probe(0), probe(1)]);
  assert.equal(r.progress.parts.regressions, 'same');
  assert.equal(r.progress.status, 'same');
});

test('progress rate floor is inclusive: a change of 0.05 or less per line is same, strictly more counts', () => {
  const lines = (n, extra) => Array.from({ length: 3 }, () => mk({ kind: 'reference', metrics: { linesRead: n, totalLines: n, ...extra } }));
  // previous 0 (the old rule said "any rise is worse"): 1/21 = 0.0476 is under the floor
  const under = coachFor([...win(3, 0), ...lines(21, { regressions: 1 })]);
  assert.equal(under.progress.parts.regressions, 'same');
  assert.equal(under.progress.status, 'same');
  // exactly 0.05 (one extra regression per 20 lines) is same, in both directions
  const at = sixOf(0, 1);
  assert.equal(at.progress.parts.regressions, 'same');
  assert.equal(at.progress.status, 'same');
  assert.equal(sixOf(1, 0).progress.parts.regressions, 'same');
  // 1/20 -> 2/20 is +100% relative but still exactly 0.05
  assert.equal(sixOf(1, 2).progress.parts.regressions, 'same');
  assert.equal(sixOf(1, 2).progress.status, 'same');
  // floating point: 3/20 - 2/20 is 0.04999999999999999 and 4/20 - 3/20 is 0.05000000000000002, both a 0.05 change
  assert.equal(sixOf(2, 3).progress.parts.regressions, 'same');
  assert.equal(sixOf(3, 4).progress.parts.regressions, 'same');
  assert.equal(sixOf(1, 1).progress.parts.regressions, 'same');
  // just above: 1/19 = 0.0526, and two extra per 20 lines = 0.10, in both directions
  const above = coachFor([...win(3, 0), ...lines(19, { regressions: 1 })]);
  assert.equal(above.progress.parts.regressions, 'worse');
  assert.equal(above.progress.status, 'worse');
  assert.equal(sixOf(0, 2).progress.parts.regressions, 'worse');
  assert.equal(sixOf(2, 0).progress.parts.regressions, 'better');
  assert.equal(sixOf(2, 4).progress.parts.regressions, 'worse');
});

test('progress: regressions 0,0,0 -> 0,1,1 on 20-line passages is noise, not "worse"', () => {
  const r = coachFor([probe(0), probe(0), probe(0), probe(0), probe(1), probe(1)]);
  assert.equal(r.progress.parts.regressions, 'same');
  assert.equal(r.progress.status, 'same');
  // the same with a better speed: the label is better, not mixed
  const faster = coachFor([...[0, 0, 0].map((n) => probe(n, 0, { wpm: 80 })), ...[0, 1, 1].map((n) => probe(n, 0, { wpm: 120 }))]);
  assert.equal(faster.progress.parts.speed, 'better');
  assert.equal(faster.progress.status, 'better');
});

test('progress rate floor: a relative jump on a tiny rate stays same, a change over the floor needs the 15% too', () => {
  // 1/40 -> 2/40 is +100% relative but only 0.025 per line
  const tiny = (reg) => Array.from({ length: 3 }, () => mk({ kind: 'reference', metrics: { linesRead: 40, totalLines: 40, regressions: reg } }));
  const r = coachFor([...tiny(1), ...tiny(2)]);
  assert.equal(r.progress.parts.regressions, 'same');
  // a change over the floor but under 15% relative is still same (rate 0.5 -> 0.56: +0.06, 12% of 0.5)
  const near = coachFor([...win(3, 10), ...Array.from({ length: 3 }, () => mk({ kind: 'reference', metrics: { linesRead: 50, totalLines: 50, regressions: 28 } }))]);
  assert.equal(near.progress.parts.regressions, 'same');
});

test('progress rate floor applies to skips too', () => {
  assert.equal(sixOf(0, 0, 0, 1).progress.parts.skips, 'same', '0 -> 1/20 skipped lines is exactly 0.05');
  assert.equal(sixOf(0, 0, 0, 1).progress.status, 'same');
  assert.equal(sixOf(0, 0, 1, 0).progress.parts.skips, 'same');
  assert.equal(sixOf(0, 0, 0, 2).progress.parts.skips, 'worse', 'two skipped lines per 20 = 0.10');
  assert.equal(sixOf(0, 0, 2, 0).progress.parts.skips, 'better');
  const under = coachFor([...win(3, 0, 0), ...Array.from({ length: 3 }, () => mk({ kind: 'reference', metrics: { linesRead: 21, totalLines: 21, skippedLines: 1 } }))]);
  assert.equal(under.progress.parts.skips, 'same');
  // one skipped line in 2 of the last 3 sessions: the median is 1/20 = 0.05, and a lone one is nothing
  const lone = coachFor([...win(3, 0, 0), probe(0, 0), probe(0, 0), probe(0, 1)]);
  assert.equal(lone.progress.parts.skips, 'same');
  assert.equal(lone.progress.status, 'same');
});

test('progress status: better + worse parts is "mixed"; worse alone is worse; better alone is better', () => {
  // speed better (80 -> 120), regressions worse (0 -> 0.2 per line)
  const mixed = coachFor([
    probe(0, 0, { wpm: 80 }), probe(0, 0, { wpm: 80 }), probe(0, 0, { wpm: 80 }),
    probe(4, 0, { wpm: 120 }), probe(4, 0, { wpm: 120 }), probe(4, 0, { wpm: 120 }),
  ]);
  assert.equal(mixed.progress.parts.speed, 'better');
  assert.equal(mixed.progress.parts.regressions, 'worse');
  assert.equal(mixed.progress.status, 'mixed');
  // regressions worse alone
  const worse = sixOf(0, 4);
  assert.equal(worse.progress.parts.speed, 'same');
  assert.equal(worse.progress.status, 'worse');
  // speed better alone
  const better = coachFor([...Array.from({ length: 3 }, () => probe(0, 0, { wpm: 80 })), ...Array.from({ length: 3 }, () => probe(0, 0, { wpm: 120 }))]);
  assert.equal(better.progress.status, 'better');
});

// ---- F3: one reference passage per grade band; only the latest reference passage is compared.
const refOn = (passageId, wpm, over = {}) => mk({ kind: 'reference', passageId, metrics: { wpm, ...over } });

test('slow: a band change (new reference passage) is not a slow finding', () => {
  // 3 elementary reads at 150 wpm, then the first read of the harder middle passage at 90 wpm
  const r = coachFor([refOn('el-ref', 150), refOn('el-ref', 150), refOn('el-ref', 150), refOn('mid-ref', 90)]);
  assert.ok(!ids(r).includes('slow'));
  // two reads on the new passage: still only 1 earlier on it, so no judgement
  const two = coachFor([refOn('el-ref', 150), refOn('el-ref', 150), refOn('el-ref', 150), refOn('mid-ref', 120), refOn('mid-ref', 90)]);
  assert.ok(!ids(two).includes('slow'));
  // 3 on the new passage and the latest is clearly slower than the two before it: judged on that passage only
  const three = coachFor([refOn('el-ref', 300), refOn('el-ref', 300), refOn('mid-ref', 120), refOn('mid-ref', 120), refOn('mid-ref', 80)]);
  const f = three.findings.find((x) => x.id === 'slow');
  assert.ok(f);
  assert.match(f.evidence, /80/);
  assert.match(f.evidence, /120/);
  assert.doesNotMatch(f.evidence, /300/);
});

test('slow: sessions without a passageId are still comparable to each other', () => {
  const ref = (wpm) => mk({ kind: 'reference', metrics: { wpm } });
  assert.ok(ids(coachFor([ref(120), ref(120), ref(80)])).includes('slow'));
  // an id on some and none on others are different passages
  assert.ok(!ids(coachFor([ref(120), ref(120), refOn('x', 80)])).includes('slow'));
});

test('progress speed: a band change holds the speed part instead of calling it worse', () => {
  const r = coachFor([
    refOn('el-ref', 150), refOn('el-ref', 150), refOn('el-ref', 150),
    refOn('mid-ref', 90), refOn('mid-ref', 90), refOn('mid-ref', 90),
  ]);
  assert.equal(r.progress.parts.speed, 'hold');
  assert.equal(r.progress.status, 'same');
  // after the change, once the new passage fills both windows, speed is judged again
  const later = coachFor([
    refOn('mid-ref', 90), refOn('mid-ref', 90), refOn('mid-ref', 90),
    refOn('mid-ref', 120), refOn('mid-ref', 120), refOn('mid-ref', 120),
  ]);
  assert.equal(later.progress.parts.speed, 'better');
  // an older passage in the earlier window is ignored; only the shared one counts (1 left: hold)
  const mixedWindow = coachFor([
    refOn('el-ref', 150), refOn('el-ref', 150), refOn('mid-ref', 90),
    refOn('mid-ref', 120), refOn('mid-ref', 120), refOn('mid-ref', 120),
  ]);
  assert.equal(mixedWindow.progress.parts.speed, 'hold');
  // two on the shared passage in the earlier window is enough
  const enough = coachFor([
    refOn('el-ref', 150), refOn('mid-ref', 90), refOn('mid-ref', 90),
    refOn('mid-ref', 120), refOn('mid-ref', 120), refOn('mid-ref', 120),
  ]);
  assert.equal(enough.progress.parts.speed, 'better');
});
