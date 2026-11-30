'use strict';

// Rule-based reading coach. A pure function: stored session metrics in, findings and progress out
// (no I/O, no DB). The thresholds below are ESTIMATES, to be re-set once real children's records
// accumulate (docs/superpowers/specs/2026-11-30-reading-coach-design.md, 5.2 and 7).
//
// Rules the code must not break:
// - Only `reliable` sessions count. Reference-only (참고용) sessions are ignored everywhere.
// - Only sessions on a similar screen as the newest reliable session are compared.
// - Line level only: nothing here claims to know which word a child struggled with.
// - Speed (wpm) is only compared between reference sessions of the SAME passage: the latest
//   reference session's passage decides (there is one reference passage per grade band, so a band
//   change starts a new baseline; sessions without a `passageId` count as one passage).
// - The "same screen" rule is the one used for reusing a stored posture (width and height each
//   within SCREEN_DIFF_RATIO).

const COACH = Object.freeze({
  MIN_RELIABLE: 3, // fewer comparable reliable sessions than this: no judgement ("need_more")
  RECENT: 3, // how many of the newest comparable sessions a signal looks at
  HOLD_IN: 2, // a signal must hold in this many of those RECENT sessions
  REGRESSION_RATE: 0.35, // regressions per line read
  SKIP_RATE: 0.15, // skipped lines per line in the passage
  SLOW_RATIO: 0.75, // latest reference wpm <= this x median of the earlier reference wpm
  LONG_LINE_RATE: 0.25, // lines with a long dwell per line read
  CHANGE_RATIO: 0.15, // progress: a relative change under this counts as "same"
  MIN_RATE_DELTA: 0.05, // progress, rate parts: an absolute change of this much or less per line counts as "same"
  SCREEN_DIFF_RATIO: 0.15, // width and height each within this of the reference screen
});

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// numerator / max(1, denominator); null when either field is missing, so a record that lacks the
// field never "establishes" a signal.
function rate(numerator, denominator) {
  const n = num(numerator);
  const d = num(denominator);
  if (n === null || d === null) return null;
  return n / Math.max(1, d);
}

const regressionRate = (m) => rate(m.regressions, m.linesRead);
const skipRate = (m) => rate(m.skippedLines, m.totalLines);
const longLineRate = (m) => (Array.isArray(m.longDwellLines) && m.longDwellLines.length > 0
  ? rate(m.longDwellLines.length, m.linesRead) : null);

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const per10 = (r) => Math.round(r * 10);
// The one table of user-facing wording (해요체). `holds(metrics)` is the per-session test, `evidence`
// builds the one-line numbers from the sessions where it held. `slow` has its own rule (see below).
const FINDINGS = [
  {
    id: 'regressions',
    text: '읽다가 앞으로 자주 돌아가요.',
    trainingKey: 'chunk-reading',
    value: regressionRate,
    holds: (m) => { const r = regressionRate(m); return r !== null && r >= COACH.REGRESSION_RATE; },
    evidence: (hit, total, rates) => `최근 ${total}번 중 ${hit}번, 읽은 줄 10줄당 되돌아가기 ${per10(median(rates))}번 안팎`,
  },
  {
    id: 'skips',
    text: '읽는 줄을 놓치기 쉬워요.',
    trainingKey: 'line-tracking',
    value: skipRate,
    holds: (m) => { const r = skipRate(m); return r !== null && r >= COACH.SKIP_RATE; },
    evidence: (hit, total, rates) => `최근 ${total}번 중 ${hit}번, 전체 10줄당 건너뛴 줄 ${per10(median(rates))}줄 안팎`,
  },
  {
    id: 'slow',
    text: '평소보다 천천히 읽어요.',
    trainingKey: 'three-depth-reading',
  },
  {
    id: 'long_lines',
    text: '어떤 줄에서 오래 멈춰요(어느 낱말인지는 알 수 없어요).',
    trainingKey: 'line-review',
    value: longLineRate,
    holds: (m) => { const r = longLineRate(m); return r !== null && r >= COACH.LONG_LINE_RATE; },
    evidence: (hit, total, rates) => `최근 ${total}번 중 ${hit}번, 읽은 줄 10줄당 오래 머문 줄 ${per10(median(rates))}줄 안팎`,
  },
  {
    id: 'incomplete',
    text: '중간에 읽기를 멈춰요.',
    trainingKey: 'short-passages',
    holds: (m) => m.completed === false,
    evidence: (hit, total) => `최근 ${total}번 중 ${hit}번, 끝까지 읽지 않았어요`,
  },
];

function sameScreen(a, b) {
  if (!a || !b) return false;
  const aw = num(a.w); const ah = num(a.h); const bw = num(b.w); const bh = num(b.h);
  if (aw === null || ah === null || bw === null || bh === null || bw <= 0 || bh <= 0) return false;
  return Math.abs(aw - bw) / bw <= COACH.SCREEN_DIFF_RATIO && Math.abs(ah - bh) / bh <= COACH.SCREEN_DIFF_RATIO;
}

// The reference sessions that share the LATEST reference session's passage (wpm differs a lot
// between passages, and a child who moves up a grade band reads a harder reference passage).
function sameRefPassage(comparable) {
  const refs = comparable.filter((s) => s.kind === 'reference');
  if (!refs.length) return [];
  const id = refs[refs.length - 1].passageId ?? null;
  return refs.filter((s) => (s.passageId ?? null) === id);
}

// Only on reference passages, one passage at a time. Not limited to the latest RECENT.
function slowFinding(comparable) {
  const refs = sameRefPassage(comparable);
  if (!refs.length) return null;
  const latest = num(refs[refs.length - 1].metrics.wpm);
  const earlier = refs.slice(0, -1).map((s) => num(s.metrics.wpm)).filter((w) => w !== null);
  if (latest === null || earlier.length < 2) return null;
  const base = median(earlier);
  if (!(base > 0) || latest > COACH.SLOW_RATIO * base) return null;
  const row = FINDINGS.find((f) => f.id === 'slow');
  return {
    id: row.id,
    text: row.text,
    evidence: `기준 지문 최근 ${Math.round(latest)}단어/분, 이전 기준 지문 중앙값 ${Math.round(base)}단어/분`,
    trainingKey: row.trainingKey,
  };
}

function findingsFor(comparable) {
  const recent = comparable.slice(-COACH.RECENT);
  const out = [];
  for (const row of FINDINGS) {
    if (row.id === 'slow') {
      const f = slowFinding(comparable);
      if (f) out.push(f);
      continue;
    }
    const hits = recent.filter((s) => row.holds(s.metrics));
    if (hits.length < COACH.HOLD_IN) continue;
    const values = row.value ? hits.map((s) => row.value(s.metrics)) : [];
    out.push({
      id: row.id,
      text: row.text,
      evidence: row.evidence(hits.length, recent.length, values),
      trainingKey: row.trainingKey,
    });
  }
  return out;
}

// Recent window vs the window before it. `higherIsBetter`: speed; the two rates are the opposite.
// `minDelta` (the rate parts only): an absolute change of this much or less is "same", whatever the
// relative change (this also covers prev === 0: one extra regression in a 20-line passage is noise).
// Only a change strictly above it counts. The 1e-9 only keeps floating point from tipping a change
// of exactly 0.05 (e.g. 3/20 - 2/20 or 4/20 - 3/20) to either side.
function compare(prev, recent, higherIsBetter, minDelta = 0) {
  if (prev === null || recent === null) return 'hold';
  if (minDelta > 0 && Math.abs(recent - prev) <= minDelta + 1e-9) return 'same';
  if (prev === 0) {
    if (recent === 0) return 'same';
    return higherIsBetter ? 'better' : 'worse';
  }
  const change = (recent - prev) / prev;
  if (Math.abs(change) < COACH.CHANGE_RATIO) return 'same';
  return (change > 0) === higherIsBetter ? 'better' : 'worse';
}

const HOLD_PARTS = { speed: 'hold', regressions: 'hold', skips: 'hold' };

function progressFor(comparable) {
  const R = COACH.RECENT;
  if (comparable.length < 2 * R) return { status: 'hold', parts: { ...HOLD_PARTS } };
  const recent = comparable.slice(-R);
  const prev = comparable.slice(-2 * R, -R);

  const medianOf = (sessions, pick) => median(sessions.map((s) => pick(s.metrics)).filter((v) => v !== null));

  // Speed: reference sessions of the latest reference passage only, at least 2 in each window.
  const sharedRefs = new Set(sameRefPassage(comparable));
  const refWpm = (sessions) => sessions.filter((s) => sharedRefs.has(s))
    .map((s) => num(s.metrics.wpm)).filter((w) => w !== null);
  const rw = refWpm(recent);
  const pw = refWpm(prev);
  const speed = rw.length >= 2 && pw.length >= 2 ? compare(median(pw), median(rw), true) : 'hold';

  const parts = {
    speed,
    regressions: compare(medianOf(prev, regressionRate), medianOf(recent, regressionRate), false, COACH.MIN_RATE_DELTA),
    skips: compare(medianOf(prev, skipRate), medianOf(recent, skipRate), false, COACH.MIN_RATE_DELTA),
  };
  const values = Object.values(parts);
  const better = values.includes('better');
  const worse = values.includes('worse');
  let status = 'same';
  if (better && worse) status = 'mixed';
  else if (worse) status = 'worse';
  else if (better) status = 'better';
  else if (values.every((v) => v === 'hold')) status = 'hold';
  return { status, parts };
}

// Progress contract: `{ status: 'better'|'same'|'worse'|'mixed'|'hold', parts: { speed, regressions,
// skips } }`, each part 'better'|'same'|'worse'|'hold'. Status: some part worse and none better is
// 'worse'; some better and none worse is 'better'; one of each is 'mixed' (never 'worse': we do not
// say more than the data supports); every part 'hold' is 'hold'; anything else is 'same'.
//
// sessions: oldest first, `{ id, kind: 'reference'|'new', passageId?, startedAt, screen: {w,h}, metrics }`,
// metrics as returned by applyQualityRule. Returns
// `{ status: 'ok'|'need_more', comparable, excluded, findings, progress }`.
function coachFor(sessions) {
  const reliable = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.metrics && typeof s.metrics === 'object' && s.metrics.reliable === true);
  if (!reliable.length) {
    return { status: 'need_more', comparable: 0, excluded: 0, findings: [], progress: { status: 'hold', parts: { ...HOLD_PARTS } } };
  }
  const refScreen = reliable[reliable.length - 1].screen;
  const comparable = reliable.filter((s) => sameScreen(s.screen, refScreen));
  const excluded = reliable.length - comparable.length;
  if (comparable.length < COACH.MIN_RELIABLE) {
    return { status: 'need_more', comparable: comparable.length, excluded, findings: [], progress: { status: 'hold', parts: { ...HOLD_PARTS } } };
  }
  return {
    status: 'ok',
    comparable: comparable.length,
    excluded,
    findings: findingsFor(comparable),
    progress: progressFor(comparable),
  };
}

module.exports = { coachFor, COACH };
