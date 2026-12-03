'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  VALIDATION, agreement, isLineSession, screenBucket, fieldSummary, fieldRows,
} = require('../server/validation');

let seq = 0;
// A reliable line session on an 800x1200 bucket; `over` merges over the top level, `metrics` over the metrics.
function mk(over = {}) {
  seq += 1;
  const { metrics, ...top } = over;
  return {
    childId: 1, startedAt: Date.UTC(2026, 10, 1) + seq * 1000, screen: { w: 820, h: 1180 },
    kind: 'new', level: 'elem_13', aid: null, calibration: null, observation: null,
    ...top,
    metrics: {
      detail: 'line', reliable: true, issues: [], completed: true, regressions: 0, skippedLines: 0,
      linesRead: 10, totalLines: 10, quality: 0.9, wpm: 100, durationSec: 60, ...metrics,
    },
  };
}
const obs = (completed, jumps) => ({ completed, jumps });
const unreliable = (issues, extra = {}) => mk({ ...extra, metrics: { reliable: false, issues, ...(extra.metrics || {}) } });

test('VALIDATION is frozen', () => {
  assert.ok(Object.isFrozen(VALIDATION));
  assert.deepEqual({ ...VALIDATION }, { MIN_OBSERVED: 10, MIN_CHILDREN: 3, RULE1_MAX: 0.10, RULE2_MIN: 0.50, BUCKET_PX: 50, TOP_ISSUES: 3 });
});

test('agreement: all combinations of completed x jumps x metrics, nulls skipped, both null gives null, missing metric fields skipped', () => {
  for (const mc of [true, false]) {
    for (const calm of [true, false]) {
      const m = { completed: mc, regressions: calm ? 0 : 2, skippedLines: calm ? 0 : 1 };
      for (const oc of [true, false, null]) {
        for (const oj of ['none', 'some', null]) {
          const o = obs(oc, oj);
          if (oc === null && oj === null) { assert.equal(agreement(m, o), null); continue; }
          let same = true;
          if (oc !== null && oc !== mc) same = false;
          if (oj === 'none' && !calm) same = false;
          if (oj === 'some' && calm) same = false;
          assert.equal(agreement(m, o), same ? 'agree' : 'disagree', JSON.stringify([m, o]));
        }
      }
    }
  }
  // regressions 0 but skipped > 0 is "some"
  assert.equal(agreement({ regressions: 0, skippedLines: 1 }, obs(null, 'none')), 'disagree');
  assert.equal(agreement({ regressions: 0, skippedLines: 1 }, obs(null, 'some')), 'agree');
  assert.equal(agreement({ regressions: 1, skippedLines: 0 }, obs(null, 'some')), 'agree');
  assert.equal(agreement(null, null), null);
  assert.equal(agreement({ completed: true }, undefined), null);
  assert.equal(agreement({ completed: true }, {}), null);
  // missing metric fields: that comparison is skipped
  assert.equal(agreement({ regressions: 0, skippedLines: 0 }, obs(false, 'none')), 'agree');
  assert.equal(agreement({ completed: true }, obs(true, 'some')), 'agree');
  assert.equal(agreement({ completed: true }, obs(false, 'some')), 'disagree');
  assert.equal(agreement({}, obs(true, 'none')), null);
  assert.equal(agreement(null, obs(true, 'none')), null);
});

test('screenBucket rounds to 50 px', () => {
  assert.equal(screenBucket({ w: 820, h: 1180 }), '800×1200');
  assert.equal(screenBucket({ w: 1280, h: 800 }), '1300×800');
  assert.equal(screenBucket({ w: 1274, h: 774 }), '1250×750');
  assert.equal(screenBucket({ w: 390, h: 844 }), '400×850');
  assert.equal(screenBucket(null), 'unknown');
  assert.equal(screenBucket({ w: 'x', h: 5 }), 'unknown');
});

test('isLineSession rejects legacy and missing reliable', () => {
  assert.equal(isLineSession({ detail: 'line', reliable: true }), true);
  assert.equal(isLineSession({ detail: 'line', reliable: false }), true);
  assert.equal(isLineSession({ detail: 'line' }), false);
  assert.equal(isLineSession({ reliable: true }), false);
  assert.equal(isLineSession({ detail: 'word', reliable: true }), false);
  assert.equal(isLineSession(null), false);
  assert.equal(isLineSession('x'), false);
});

test('fieldSummary: legacy rows are counted apart and never enter a group', () => {
  const rows = [mk(), { childId: 2, startedAt: 1, screen: { w: 800, h: 600 }, metrics: { wpm: 80 } },
    { childId: 3, startedAt: 2, metrics: null }, { childId: 4, startedAt: 3, screen: { w: 1, h: 1 }, metrics: { detail: 'line' } }];
  const s = fieldSummary(rows);
  assert.equal(s.legacy, 3);
  assert.equal(s.groups.length, 1);
  assert.equal(s.groups[0].sessions, 1);
});

test('fieldSummary: line session with missing screen goes to bucket unknown, nothing throws', () => {
  const r = mk(); delete r.screen;
  const s = fieldSummary([r, undefined, null, {}]);
  assert.equal(s.groups[0].bucket, 'unknown');
  assert.equal(s.legacy, 3);
});

test('fieldSummary: unreliableRate, topIssues with unknown, checks median and pass rate, aided count', () => {
  const cal = (vErrPx, passed) => ({ vErrPx, passed, errPx: 100, attempts: 1 });
  const rows = [
    mk({ childId: 1, aid: 'chunks', calibration: cal(40, true) }),
    mk({ childId: 2, aid: 'none', calibration: cal(60, false) }),
    unreliable(['quality', 'edge-clamped'], { childId: 2, calibration: cal(100, true) }),
    unreliable(['quality', 'quality'], { childId: 3 }),
    unreliable(['off-text'], { childId: 3 }),
    unreliable([], { childId: 3 }),
    unreliable(undefined, { childId: 4, aid: 'both' }),
  ];
  delete rows[6].metrics.issues;
  const g = fieldSummary(rows).groups[0];
  assert.equal(g.bucket, '800×1200');
  assert.equal(g.sessions, 7);
  assert.equal(g.children, 4);
  assert.equal(g.aided, 2);
  assert.equal(g.unreliableRate, 5 / 7);
  assert.deepEqual(g.topIssues, [{ code: 'quality', count: 2 }, { code: 'unknown', count: 2 }, { code: 'edge-clamped', count: 1 }]);
  assert.deepEqual(g.checks, { n: 3, passRate: 2 / 3, medianVErrPx: 60 });
  const noChecks = fieldSummary([mk()]).groups[0];
  assert.deepEqual(noChecks.checks, { n: 0, passRate: null, medianVErrPx: null });
  assert.equal(noChecks.unreliableRate, 0);
  assert.deepEqual(noChecks.topIssues, []);
  assert.equal(noChecks.observed, 0);
  assert.deepEqual(noChecks.rule1, { n: 0, disagree: 0, rate: null });
  assert.deepEqual(noChecks.rule2, { n: 0, agree: 0, rate: null });
});

// n reliable observed sessions of which `bad` disagree, spread over `kids` children.
function rule1Rows(n, bad, kids = 3) {
  return Array.from({ length: n }, (_, i) => mk({
    childId: (i % kids) + 1, observation: obs(i < bad ? false : true, null),
  }));
}
const adviceOf = (rows) => fieldSummary(rows).groups[0].advice;

test('advice need_data under 10 observed reliable sessions, and with 10 from only 2 children', () => {
  assert.equal(adviceOf(rule1Rows(9, 0)), 'need_data');
  assert.equal(adviceOf(rule1Rows(10, 0, 2)), 'need_data');
  assert.equal(adviceOf(rule1Rows(10, 0, 3)), 'keep');
  // unobserved reliable sessions do not count
  assert.equal(adviceOf([...rule1Rows(9, 0), mk(), mk()]), 'need_data');
  const g = fieldSummary(rule1Rows(10, 0, 2)).groups[0];
  assert.equal(g.rule1.n, 10);
  assert.equal(g.children, 2);
});

test('advice need_data counts children over rule-1 sessions only', () => {
  const rows = [...rule1Rows(10, 0, 2), mk({ childId: 7 }), mk({ childId: 8 })];
  const g = fieldSummary(rows).groups[0];
  assert.equal(g.children, 4);
  assert.equal(g.advice, 'need_data');
});

test('advice raise at 2/10 disagree (20%), not at exactly 1/10 (10%)', () => {
  assert.equal(adviceOf(rule1Rows(10, 2)), 'raise');
  assert.equal(adviceOf(rule1Rows(10, 1)), 'keep');
  const g = fieldSummary(rule1Rows(10, 2)).groups[0];
  assert.deepEqual(g.rule1, { n: 10, disagree: 2, rate: 0.2 });
  assert.equal(g.observed, 10);
});

function quality(n, agreeN, over = {}) {
  return Array.from({ length: n }, (_, i) => unreliable(['quality'], {
    childId: 20 + (i % 3), observation: obs(i < agreeN ? true : false, null), ...over,
  }));
}

test('advice lower_check needs 10 observed quality-only sessions and more than 50% agree; exactly 5/10 is keep; non-quality issues never count toward rule 2; sessions without issues never count', () => {
  const base = rule1Rows(10, 0);
  assert.equal(adviceOf([...base, ...quality(10, 6)]), 'lower_check');
  assert.equal(adviceOf([...base, ...quality(10, 5)]), 'keep');
  assert.equal(adviceOf([...base, ...quality(9, 9)]), 'keep');
  const g = fieldSummary([...base, ...quality(10, 6)]).groups[0];
  assert.deepEqual(g.rule2, { n: 10, agree: 6, rate: 0.6 });
  // other reasons, extra reasons: not counted
  const other = Array.from({ length: 10 }, (_, i) => unreliable(['off-text'], { childId: 30 + i, observation: obs(true, null) }));
  assert.equal(adviceOf([...base, ...other]), 'keep');
  assert.equal(fieldSummary([...base, ...other]).groups[0].rule2.n, 0);
  assert.equal(fieldSummary([...base, ...quality(10, 10, { })].map((r, i) => (i >= 10 ? { ...r, metrics: { ...r.metrics, issues: ['quality', 'edge-clamped'] } } : r))).groups[0].rule2.n, 0);
  const noIssues = Array.from({ length: 10 }, (_, i) => {
    const r = unreliable(undefined, { childId: 40 + i, observation: obs(true, null) });
    delete r.metrics.issues;
    return r;
  });
  const gs = fieldSummary([...base, ...noIssues]).groups[0];
  assert.equal(gs.rule2.n, 0);
  assert.equal(gs.advice, 'keep');
  // unobserved quality-only do not count
  assert.equal(fieldSummary([...base, ...quality(10, 0, { observation: null })]).groups[0].rule2.n, 0);
});

test('advice raise wins over lower_check', () => {
  assert.equal(adviceOf([...rule1Rows(10, 3), ...quality(10, 10)]), 'raise');
});

test('advice need_data wins over lower_check', () => {
  assert.equal(adviceOf([...rule1Rows(5, 0), ...quality(10, 10)]), 'need_data');
});

test('agreement uses raw stored metrics: a reliable session with raw figures', () => {
  const g = fieldSummary([mk({ observation: obs(true, 'none'), metrics: { regressions: 3 } })]).groups[0];
  assert.deepEqual(g.rule1, { n: 1, disagree: 1, rate: 1 });
});

test('groups are sorted by sessions desc, ties by bucket', () => {
  const a = (w, h) => mk({ screen: { w, h } });
  const s = fieldSummary([a(1280, 800), a(390, 844), a(390, 844), a(1280, 800), a(820, 1180), a(300, 300), a(300, 300), a(300, 300)]);
  assert.deepEqual(s.groups.map((g) => [g.bucket, g.sessions]), [
    ['300×300', 3], ['1300×800', 2], ['400×850', 2], ['800×1200', 1],
  ]);
});

test('empty input gives { legacy: 0, groups: [] }', () => {
  assert.deepEqual(fieldSummary([]), { legacy: 0, groups: [] });
  assert.deepEqual(fieldSummary(undefined), { legacy: 0, groups: [] });
});

test('fieldSummary never mutates input', () => {
  const rows = [mk({ observation: obs(true, 'some') }), unreliable(['quality'])];
  const copy = JSON.parse(JSON.stringify(rows));
  fieldSummary(rows); fieldRows(rows);
  assert.deepEqual(rows, copy);
});

const COLUMNS = ['child_no', 'date', 'screen_w', 'screen_h', 'kind', 'level', 'aid', 'quality', 'reliable', 'issues',
  'lines_total', 'lines_read', 'completed', 'regressions', 'skipped', 'wpm', 'duration_sec', 'check_err_px',
  'check_verr_px', 'check_passed', 'check_attempts', 'posture_face_w', 'obs_completed', 'obs_jumps', 'agreement'];

// A seeded rand (mulberry32).
function seeded(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('fieldRows: exact column set from the spec, no identifying keys, child_no is a shuffled 1..n stable inside one call, date is KST day, unreliable sessions keep their figures', () => {
  const kst = Date.UTC(2026, 10, 1, 16, 30); // 2026-11-02 01:30 KST
  const rows = [
    mk({ childId: 11, startedAt: kst, aid: 'pace', observation: obs(true, 'none'),
      calibration: { errPx: 90, vErrPx: 50, passed: true, attempts: 2, posture: { faceW: 0.3, cx: 1, cy: 2 } } }),
    mk({ childId: 12, startedAt: Date.UTC(2026, 10, 1, 14, 59), metrics: { reliable: false, issues: ['quality', 'off-text'], quality: 0.2, wpm: 55 } }),
    mk({ childId: 11, startedAt: kst + 1000, aid: null }),
    { childId: 13, startedAt: Date.UTC(2026, 10, 1, 15, 0), screen: { w: 800, h: 600 }, kind: 'reference', level: null, metrics: { wpm: 70 }, calibration: null, observation: null },
    mk({ childId: 14 }),
  ];
  const out = fieldRows(rows, seeded(7));
  assert.equal(out.length, 5);
  for (const r of out) assert.deepEqual(Object.keys(r), COLUMNS);
  assert.deepEqual(out.map((r) => r.child_no).sort((x, y) => x - y).filter((v, i, a) => a.indexOf(v) === i), [1, 2, 3, 4]);
  const byChild = new Map();
  for (const r of out) byChild.set(r.child_no, (byChild.get(r.child_no) || 0) + 1);
  assert.equal([...byChild.values()].filter((c) => c === 2).length, 1);
  // sorted by child_no then time
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].child_no <= out[i].child_no);
  // deterministic for a seeded rand, and a different seed can give a different numbering
  assert.deepEqual(fieldRows(rows, seeded(7)), out);
  const numberings = new Set();
  for (let s = 1; s < 30; s++) numberings.add(JSON.stringify(fieldRows(rows, seeded(s)).map((r) => r.screen_w + ':' + r.child_no + ':' + r.date + ':' + r.wpm)));
  assert.ok(numberings.size > 1);
  // no identifying key anywhere
  const text = JSON.stringify(out);
  for (const bad of ['childId', 'sessionId', 'memo', 'initial', 'studentNo', 'fingerprint']) assert.ok(!text.includes(bad));

  const a = out.find((r) => r.aid === 'pace');
  assert.equal(a.date, '2026-11-02');
  assert.equal(a.screen_w, 820); assert.equal(a.screen_h, 1180);
  assert.equal(a.kind, 'new'); assert.equal(a.level, 'elem_13');
  assert.equal(a.reliable, 'true'); assert.equal(a.issues, '');
  assert.equal(a.lines_total, 10); assert.equal(a.lines_read, 10);
  assert.equal(a.completed, 'true'); assert.equal(a.regressions, 0); assert.equal(a.skipped, 0);
  assert.equal(a.wpm, 100); assert.equal(a.duration_sec, 60); assert.equal(a.quality, 0.9);
  assert.equal(a.check_err_px, 90); assert.equal(a.check_verr_px, 50);
  assert.equal(a.check_passed, 'true'); assert.equal(a.check_attempts, 2); assert.equal(a.posture_face_w, 0.3);
  assert.equal(a.obs_completed, 'true'); assert.equal(a.obs_jumps, 'none'); assert.equal(a.agreement, 'agree');

  const u = out.find((r) => r.wpm === 55);
  assert.equal(u.date, '2026-11-01'); // 23:59 KST
  assert.equal(u.reliable, 'false'); assert.equal(u.issues, 'quality;off-text'); assert.equal(u.quality, 0.2);
  assert.equal(u.aid, 'none'); assert.equal(u.check_err_px, ''); assert.equal(u.obs_completed, ''); assert.equal(u.obs_jumps, '');
  assert.equal(u.agreement, '');
  const legacy = out.find((r) => r.kind === 'reference');
  assert.equal(legacy.date, '2026-11-02'); // 00:00 KST
  assert.equal(legacy.level, ''); assert.equal(legacy.reliable, ''); assert.equal(legacy.quality, '');
  assert.equal(legacy.lines_total, ''); assert.equal(legacy.completed, ''); assert.equal(legacy.wpm, 70);
  assert.equal(legacy.issues, ''); assert.equal(legacy.agreement, '');
});

test('fieldRows: agreement column is disagree for a mismatch, and empty input / odd rows do not throw', () => {
  const out = fieldRows([mk({ observation: obs(false, null) }), null, {}, { metrics: 5 }], seeded(1));
  assert.equal(out.length, 4);
  assert.ok(out.some((r) => r.agreement === 'disagree'));
  assert.deepEqual(fieldRows([]), []);
  assert.deepEqual(fieldRows(undefined), []);
});
