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
    AID_MIN: 3, PACE_MIN_REF: 2,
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

// ---- Reading aids: aided sessions are kept apart; aidEffect compares the latest AID_MIN of an aid
// kind with the latest AID_MIN plain sessions; paceBase is the plain reference-passage speed.
const tablet = { screen: { w: 820, h: 1180 } };
// 20-line sessions: one regression = 0.05 per line.
const aidMk = (aid, reg, over = {}) => mk({ aid, ...over, metrics: { linesRead: 20, totalLines: 20, regressions: reg, ...over.metrics } });
const plainN = (n, reg, over) => Array.from({ length: n }, () => aidMk('none', reg, over));
const aidN = (aid, n, reg, over) => Array.from({ length: n }, () => aidMk(aid, reg, over));
const effect = (r, aid) => r.aidEffect.find((x) => x.aid === aid);
// Round-robin merge, oldest first: weave([p1,p2,p3], [a1,a2,a3]) is p1,a1,p2,a2,p3,a3. An aid effect is
// only judged when the aided and plain windows INTERLEAVE, so most judged cases are built with this.
const weave = (...groups) => {
  const out = [];
  for (let k = 0; k < Math.max(...groups.map((g) => g.length)); k++) for (const g of groups) if (k < g.length) out.push(g[k]);
  return out;
};

test('COACH has AID_MIN and PACE_MIN_REF', () => {
  assert.equal(COACH.AID_MIN, 3);
  assert.equal(COACH.PACE_MIN_REF, 2);
});

test('aid sessions never create findings or change need_more', () => {
  const r = coachFor([...many(2), ...many(5, { aid: 'chunks', metrics: { regressions: 5, linesRead: 10 } })]);
  assert.equal(r.status, 'need_more');
  assert.equal(r.comparable, 2);
  assert.deepEqual(r.findings, []);
  assert.equal(r.excluded, 0);
  assert.deepEqual(r.aidEffect, []);
  // with enough plain sessions the aided ones still produce no finding
  const ok = coachFor([...many(3), ...many(5, { aid: 'both', metrics: { regressions: 5, linesRead: 10, completed: false } })]);
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.comparable, 3);
});

test('aid null, undefined, none and an unknown string all count as plain', () => {
  const r = coachFor([mk({ aid: null }), mk(), mk({ aid: 'none' }), mk({ aid: 'laser' }), mk({ aid: undefined })]);
  assert.equal(r.status, 'ok');
  assert.equal(r.comparable, 5);
  assert.deepEqual(r.aidEffect, []);
});

test('aid sessions do not count in excluded; the reference screen is the latest plain session', () => {
  const r = coachFor([...many(2, { aid: 'chunks', ...tablet }), ...many(3)]);
  assert.equal(r.excluded, 0);
  assert.equal(r.comparable, 3);
  // the newest session is aided on another screen: it does not move the reference screen
  const newest = coachFor([...many(3), ...many(2, { aid: 'pace', ...tablet })]);
  assert.equal(newest.comparable, 3);
  assert.equal(newest.excluded, 0);
  // plain sessions on another screen still count as excluded
  const mixed = coachFor([mk(tablet), ...many(2, { aid: 'chunks', ...tablet }), ...many(3)]);
  assert.equal(mixed.excluded, 1);
});

test('aidEffect is hold with fewer than 3 aid or 3 plain sessions', () => {
  const fewAid = coachFor([...plainN(3, 2), ...aidN('chunks', 2, 0)]);
  assert.equal(fewAid.aidEffect.length, 1);
  assert.deepEqual(effect(fewAid, 'chunks'), {
    aid: 'chunks', status: 'hold', parts: { speed: 'hold', regressions: 'hold', skips: 'hold' }, withN: 2, withoutN: 3, reason: 'thin',
  });
  // plain count is MIN_RELIABLE = AID_MIN = 3, so a short plain arm is need_more and aidEffect is []
  const fewPlain = coachFor([...plainN(2, 2), ...aidN('chunks', 3, 0)]);
  assert.deepEqual(fewPlain.aidEffect, []);
  const enough = coachFor(weave(plainN(3, 2), aidN('chunks', 3, 0)));
  assert.equal(effect(enough, 'chunks').status, 'better');
  assert.equal(effect(enough, 'chunks').reason, null);
  assert.equal(effect(enough, 'chunks').withN, 3);
  assert.equal(effect(enough, 'chunks').withoutN, 3);
  // aided sessions on another screen do not count toward the minimum
  const otherScreen = coachFor([...plainN(3, 2), ...aidN('chunks', 2, 0), ...aidN('chunks', 1, 0, tablet)]);
  assert.equal(effect(otherScreen, 'chunks').status, 'hold');
  assert.equal(effect(otherScreen, 'chunks').withN, 2);
  // unreliable aided sessions are excluded
  const unreliable = coachFor([...plainN(3, 2), ...aidN('chunks', 2, 0), ...aidN('chunks', 3, 0, { metrics: { reliable: false } })]);
  assert.equal(effect(unreliable, 'chunks').withN, 2);
});

test('aidEffect compares the latest 3 of each arm (not the whole history)', () => {
  // older plain sessions are bad (0.5 per line); the latest 3 plain are 0.2, same as the chunks sessions
  const r = coachFor([...plainN(3, 10), ...weave(plainN(3, 4), aidN('chunks', 3, 4))]);
  const e = effect(r, 'chunks');
  assert.equal(e.parts.regressions, 'same');
  assert.equal(e.status, 'same');
  assert.equal(e.withoutN, 3);
  // and older aided sessions do not count either: 3 old good ones then 3 recent equal ones
  const r2 = coachFor([...aidN('chunks', 3, 0), ...weave(plainN(3, 4), aidN('chunks', 3, 4))]);
  assert.equal(effect(r2, 'chunks').parts.regressions, 'same');
});

test('chunks better when regressions fall by more than 0.05; same at or under the floor', () => {
  // plain 2/20 = 0.10
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 1))), 'chunks').parts.regressions, 'same', 'exactly 0.05 lower');
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 1))), 'chunks').status, 'same');
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 3))), 'chunks').parts.regressions, 'same', 'exactly 0.05 higher');
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 0))), 'chunks').parts.regressions, 'better', '0.10 lower');
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 4))), 'chunks').parts.regressions, 'worse', '0.10 higher');
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 0))), 'chunks').status, 'better');
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 4))), 'chunks').status, 'worse');
  // floating point: 3/20 - 2/20 and 4/20 - 3/20 are both a 0.05 change
  assert.equal(effect(coachFor(weave(plainN(3, 2), aidN('chunks', 3, 3))), 'chunks').parts.regressions, 'same');
  assert.equal(effect(coachFor(weave(plainN(3, 3), aidN('chunks', 3, 4))), 'chunks').parts.regressions, 'same');
  // skips use the same rule
  const skipsWorse = coachFor(weave(plainN(3, 0), aidN('chunks', 3, 0, { metrics: { skippedLines: 2 } })));
  assert.equal(effect(skipsWorse, 'chunks').parts.skips, 'worse');
  assert.equal(effect(skipsWorse, 'chunks').parts.regressions, 'same');
  assert.equal(effect(skipsWorse, 'chunks').status, 'worse');
  const skipsAtFloor = coachFor(weave(plainN(3, 0), aidN('chunks', 3, 0, { metrics: { skippedLines: 1 } })));
  assert.equal(effect(skipsAtFloor, 'chunks').parts.skips, 'same');
  // one better and one worse part is mixed
  const mixed = coachFor(weave(plainN(3, 4), aidN('chunks', 3, 0, { metrics: { skippedLines: 3 } })));
  assert.equal(effect(mixed, 'chunks').parts.regressions, 'better');
  assert.equal(effect(mixed, 'chunks').parts.skips, 'worse');
  assert.equal(effect(mixed, 'chunks').status, 'mixed');
});

test('pace and both keep speed hold, status from regressions and skips only', () => {
  const refs = (aid, wpm, reg, over) => Array.from({ length: 3 }, () => aidMk(aid, reg, { kind: 'reference', passageId: 'p', ...over, metrics: { wpm, ...(over && over.metrics) } }));
  const r = coachFor(weave(refs('none', 100, 2), refs('pace', 200, 0), refs('both', 50, 4)));
  const pace = effect(r, 'pace');
  assert.equal(pace.parts.speed, 'hold');
  assert.equal(pace.parts.regressions, 'better');
  assert.equal(pace.status, 'better');
  const both = effect(r, 'both');
  assert.equal(both.parts.speed, 'hold');
  assert.equal(both.parts.regressions, 'worse');
  assert.equal(both.status, 'worse');
  // with nothing else to judge by (all parts hold or same), a speed-only change gives same, never better
  const same = coachFor(weave(refs('none', 100, 2), refs('pace', 200, 2)));
  assert.equal(effect(same, 'pace').status, 'same');
});

test('chunks speed uses one shared latest reference passage with 2+ per arm, else hold', () => {
  const ref = (aid, pid, wpm) => aidMk(aid, 0, { kind: 'reference', passageId: pid, metrics: { wpm } });
  const run = (plain, chunks) => effect(coachFor(weave(plain, chunks)), 'chunks');
  // 3 shared reads each: speed is judged with the 15% rule
  const base = [ref('none', 'a', 100), ref('none', 'a', 100), ref('none', 'a', 100)];
  assert.equal(run(base, [ref('chunks', 'a', 150), ref('chunks', 'a', 150), ref('chunks', 'a', 150)]).parts.speed, 'better');
  assert.equal(run(base, [ref('chunks', 'a', 70), ref('chunks', 'a', 70), ref('chunks', 'a', 70)]).parts.speed, 'worse');
  assert.equal(run(base, [ref('chunks', 'a', 110), ref('chunks', 'a', 110), ref('chunks', 'a', 110)]).parts.speed, 'same');
  assert.equal(run(base, [ref('chunks', 'a', 110), ref('chunks', 'a', 110), ref('chunks', 'a', 110)]).status, 'same');
  // exactly 2 per arm is enough (the third session of each is a new passage)
  const two = run([ref('none', 'a', 100), ref('none', 'a', 100), aidMk('none', 0)], [ref('chunks', 'a', 150), ref('chunks', 'a', 150), aidMk('chunks', 0)]);
  assert.equal(two.parts.speed, 'better');
  // only 1 reference read on one side: hold
  const one = run([ref('none', 'a', 100), aidMk('none', 0), aidMk('none', 0)], [ref('chunks', 'a', 150), ref('chunks', 'a', 150), aidMk('chunks', 0)]);
  assert.equal(one.parts.speed, 'hold');
  // the arms read different passages: hold
  const apart = run(base, [ref('chunks', 'b', 150), ref('chunks', 'b', 150), ref('chunks', 'b', 150)]);
  assert.equal(apart.parts.speed, 'hold');
  // only the latest shared passage counts: 'b' is the latest one both arms read, with 1 read each, so hold even though 'a' has 2 each
  const latest = run(
    [ref('none', 'a', 100), ref('none', 'a', 100), ref('none', 'b', 100)],
    [ref('chunks', 'a', 150), ref('chunks', 'a', 150), ref('chunks', 'b', 150)],
  );
  assert.equal(latest.parts.speed, 'hold');
  // a mixed arm uses the shared passage only: 'a' has 2 each, 'b' was read by the aided arm only
  const shared = run(
    [ref('none', 'a', 100), ref('none', 'a', 100), aidMk('none', 0)],
    [ref('chunks', 'a', 150), ref('chunks', 'a', 150), ref('chunks', 'b', 40)],
  );
  assert.equal(shared.parts.speed, 'better');
  // all parts hold: status hold
  const none = run([aidMk('none', 0), aidMk('none', 0), aidMk('none', 0)], [aidMk('chunks', 0), aidMk('chunks', 0), aidMk('chunks', 0)]);
  assert.equal(none.parts.speed, 'hold');
});

// An aid is only judged when its window INTERLEAVES with the plain window (by input order): a teacher
// who measured plain for weeks and then switched to an aid would otherwise see practice (the same
// reference passages re-read) as an "aid effect".
const HOLD3 = { speed: 'hold', regressions: 'hold', skips: 'hold' };

test('aidEffect: plain history then aided history is hold / not_interleaved, never "better"', () => {
  // 3 plain at 6/20 regressions, then 3 chunks at 2/20: a big drop, but nothing was measured side by side
  const r = coachFor([...plainN(3, 6), ...aidN('chunks', 3, 2)]);
  assert.deepEqual(effect(r, 'chunks'), { aid: 'chunks', status: 'hold', parts: HOLD3, withN: 3, withoutN: 3, reason: 'not_interleaved' });
  // the same data the other way round (aided first, plain after) is not interleaved either
  const back = coachFor([...aidN('chunks', 3, 2), ...plainN(3, 6)]);
  assert.deepEqual(effect(back, 'chunks'), { aid: 'chunks', status: 'hold', parts: HOLD3, withN: 3, withoutN: 3, reason: 'not_interleaved' });
  // each aid kind is judged on its own windows: pace is interleaved here, chunks is not
  const both = coachFor([...aidN('chunks', 3, 2), ...weave(plainN(3, 6), aidN('pace', 3, 2))]);
  assert.equal(effect(both, 'chunks').reason, 'not_interleaved');
  assert.equal(effect(both, 'pace').reason, null);
  assert.equal(effect(both, 'pace').status, 'better');
});

test('aidEffect: alternating plain and aided sessions is judged (reason null)', () => {
  const r = coachFor(weave(plainN(3, 6), aidN('chunks', 3, 2)));
  const e = effect(r, 'chunks');
  assert.equal(e.reason, null);
  assert.equal(e.status, 'better');
  assert.equal(e.parts.regressions, 'better');
  assert.equal(e.withN, 3);
  assert.equal(e.withoutN, 3);
});

test('aidEffect: one overlap point is enough; none is not', () => {
  const [p0, p1, p2] = plainN(3, 6);
  const [a0, a1, a2] = aidN('chunks', 3, 2);
  // one plain session after every aided one: the windows touch once, so it is judged
  assert.equal(effect(coachFor([p0, p1, a0, a1, a2, p2]), 'chunks').reason, null);
  // one aided session before every plain one... and the rest after: judged
  assert.equal(effect(coachFor([a0, p0, p1, p2, a1, a2]), 'chunks').reason, null);
  assert.equal(effect(coachFor([a0, p0, p1, p2, a1, a2]), 'chunks').status, 'better');
  // no overlap: all plain, then all aided (and the mirror image)
  assert.equal(effect(coachFor([p0, p1, p2, a0, a1, a2]), 'chunks').reason, 'not_interleaved');
  assert.equal(effect(coachFor([a0, a1, a2, p0, p1, p2]), 'chunks').reason, 'not_interleaved');
  // only the latest windows matter: older plain sessions before the aided ones do not make it interleaved
  const [q0, q1, q2] = plainN(3, 6);
  const [o0, o1, o2] = plainN(3, 6);
  assert.equal(effect(coachFor([q0, q1, q2, o0, o1, o2, a0, a1, a2]), 'chunks').reason, 'not_interleaved');
});

test('aidEffect reason: thin data says "thin", separated windows say "not_interleaved", a judged item has null', () => {
  const thin = coachFor([...plainN(3, 6), ...aidN('chunks', 2, 2)]);
  assert.equal(effect(thin, 'chunks').reason, 'thin');
  // thin wins over not_interleaved when both are true
  assert.equal(effect(thin, 'chunks').status, 'hold');
  const apart = coachFor([...plainN(3, 6), ...aidN('chunks', 3, 2)]);
  assert.equal(effect(apart, 'chunks').reason, 'not_interleaved');
  const judged = coachFor(weave(plainN(3, 6), aidN('chunks', 3, 6)));
  assert.equal(effect(judged, 'chunks').reason, null);
  assert.equal(effect(judged, 'chunks').status, 'same');
  for (const e of [effect(thin, 'chunks'), effect(apart, 'chunks'), effect(judged, 'chunks')]) {
    assert.ok(['thin', 'not_interleaved', null].includes(e.reason));
  }
});

test('aided counts the reliable aided sessions of any screen, in every branch', () => {
  assert.equal(coachFor([]).aided, 0);
  assert.equal(coachFor(plainN(4, 2)).aided, 0, 'ok branch, no aided session');
  assert.equal(coachFor(plainN(2, 2)).aided, 0, 'need_more branch, no aided session');
  // aided only: no plain session at all, still counted (this is the "measured mostly with aids" child)
  assert.equal(coachFor(aidN('chunks', 4, 0)).aided, 4);
  assert.equal(coachFor(aidN('chunks', 4, 0)).status, 'need_more');
  // need_more with some plain and some aided sessions
  assert.equal(coachFor([...plainN(2, 2), ...aidN('pace', 2, 0), ...aidN('both', 1, 0)]).aided, 3);
  // ok branch: every aid kind and every screen counts; unreliable ones do not
  const ok = coachFor([...plainN(3, 2), ...aidN('chunks', 2, 0), ...aidN('pace', 1, 0, tablet), ...aidN('both', 2, 0, { metrics: { reliable: false } })]);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.aided, 3);
  // unknown aid values are plain, not aided
  assert.equal(coachFor([mk({ aid: 'laser' }), mk({ aid: null }), mk({ aid: 'none' })]).aided, 0);
});

test('aidEffect only lists aid kinds that have sessions, ordered chunks, pace, both', () => {
  const plain = plainN(3, 2);
  assert.deepEqual(coachFor(plain).aidEffect, []);
  const one = coachFor([...plain, ...aidN('pace', 1, 0)]);
  assert.deepEqual(one.aidEffect.map((e) => e.aid), ['pace']);
  assert.equal(one.aidEffect[0].status, 'hold');
  const all = coachFor(weave(plain, aidN('both', 3, 0), aidN('pace', 1, 0), aidN('chunks', 3, 0)));
  assert.deepEqual(all.aidEffect.map((e) => e.aid), ['chunks', 'pace', 'both']);
  assert.deepEqual(all.aidEffect.map((e) => e.status), ['better', 'hold', 'better']);
  // aid kinds are not mixed: chunks sessions never feed the pace item
  const split = coachFor([...plain, ...aidN('chunks', 2, 0), ...aidN('pace', 2, 0)]);
  assert.deepEqual(split.aidEffect.map((e) => [e.aid, e.withN, e.status]), [['chunks', 2, 'hold'], ['pace', 2, 'hold']]);
});

test('aidEffect is [] when need_more, and for an empty or all-unreliable input', () => {
  assert.deepEqual(coachFor(plainN(2, 2)).aidEffect, []);
  assert.deepEqual(coachFor([...plainN(2, 2), ...aidN('chunks', 4, 0)]).aidEffect, []);
  assert.deepEqual(coachFor([]).aidEffect, []);
  assert.deepEqual(coachFor(aidN('chunks', 4, 0)).aidEffect, []);
  assert.equal(coachFor(aidN('chunks', 4, 0)).status, 'need_more');
});

test('paceBase.wpm is the median of the last 3 plain reference sessions, null under 2, screen is the reference screen', () => {
  const ref = (wpm, over = {}) => mk({ kind: 'reference', ...over, metrics: { wpm, ...over.metrics } });
  // last 3 of 4 reference sessions: [100, 110, 121] -> 110 (the 200 is too old)
  const r = coachFor([ref(200), ref(100), mk(), ref(110), ref(121)]);
  assert.equal(r.paceBase.wpm, 110);
  assert.deepEqual(r.paceBase.screen, { w: 1280, h: 800 });
  // even count rounds: (100 + 111) / 2 = 105.5 -> 106
  assert.equal(coachFor([ref(100), ref(111), mk()]).paceBase.wpm, 106);
  // under PACE_MIN_REF reference sessions: null, but the screen is still known
  const one = coachFor([ref(100), mk(), mk()]);
  assert.equal(one.paceBase.wpm, null);
  assert.deepEqual(one.paceBase.screen, { w: 1280, h: 800 });
  // aided, other-screen, unreliable and new-passage sessions do not count
  const filtered = coachFor([
    ref(100), mk(),
    ref(300, { aid: 'chunks' }), ref(300, tablet), ref(300, { metrics: { reliable: false } }),
    mk({ metrics: { wpm: 300 } }),
  ]);
  assert.equal(filtered.paceBase.wpm, null);
  assert.equal(coachFor([ref(100), ref(120), ref(300, { aid: 'pace' })]).paceBase.wpm, 110);
  // computed even when the coach is need_more
  const early = coachFor([ref(90), ref(110)]);
  assert.equal(early.status, 'need_more');
  assert.equal(early.paceBase.wpm, 100);
  // no plain reliable session at all
  assert.deepEqual(coachFor([]).paceBase, { wpm: null, screen: null });
  assert.deepEqual(coachFor(aidN('chunks', 3, 0)).paceBase, { wpm: null, screen: null });
  // the reference screen follows the latest plain session, not an aided one
  assert.deepEqual(coachFor([ref(100), ref(100), mk(tablet), mk({ aid: 'both' })]).paceBase.screen, { w: 820, h: 1180 });
});

test('coachFor with aided sessions does not mutate its input', () => {
  const sessions = [...plainN(3, 2), ...aidN('chunks', 3, 0), ...aidN('pace', 3, 1)];
  const before = JSON.stringify(sessions);
  coachFor(sessions);
  assert.equal(JSON.stringify(sessions), before);
});
