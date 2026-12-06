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
// - Reading-aid sessions (`aid` 'chunks' | 'pace' | 'both') are kept apart: findings, progress,
//   need_more, excluded and the reference screen come from plain sessions only (`aid` missing,
//   null, 'none' or anything unknown). Aided sessions only feed `aidEffect`, which compares the
//   latest AID_MIN of one aid kind with the latest AID_MIN plain ones, and only when those two
//   windows interleave in time (else 'hold', reason 'not_interleaved'). That is a difference between
//   records, not a cause (practice, fatigue and passage difficulty are mixed in).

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
  AID_MIN: 3, // aid effect: sessions needed (and compared) per arm, with an aid and without one
  PACE_MIN_REF: 2, // aid speed part / pace base: reference sessions needed per group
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

// Parts -> one status (see the progress contract below).
function rollUp(parts) {
  const values = Object.values(parts);
  const better = values.includes('better');
  const worse = values.includes('worse');
  if (better && worse) return 'mixed';
  if (worse) return 'worse';
  if (better) return 'better';
  return values.every((v) => v === 'hold') ? 'hold' : 'same';
}

const medianOf = (sessions, pick) => median(sessions.map((s) => pick(s.metrics)).filter((v) => v !== null));
const finiteWpm = (sessions) => sessions.map((s) => num(s.metrics.wpm)).filter((w) => w !== null);

function progressFor(comparable) {
  const R = COACH.RECENT;
  if (comparable.length < 2 * R) return { status: 'hold', parts: { ...HOLD_PARTS } };
  const recent = comparable.slice(-R);
  const prev = comparable.slice(-2 * R, -R);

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
  return { status: rollUp(parts), parts };
}

const AIDS = ['chunks', 'pace', 'both'];
// A session with a known aid is "aided"; everything else (missing, null, 'none', unknown) is plain.
const isAided = (s) => AIDS.includes(s.aid);

// The aided sessions of one kind vs the plain ones: the latest AID_MIN of each, both on the
// reference screen. `order` maps a session to its place in the input (oldest first).
// Speed is only judged for 'chunks' (a pace band sets the speed itself, so for 'pace' and 'both' it
// would be circular): on the latest reference passage both arms read, with PACE_MIN_REF+ reads each.
function aidSpeed(aid, withS, without, order) {
  if (aid !== 'chunks') return 'hold';
  const refs = (group) => group.filter((s) => s.kind === 'reference');
  const pid = (s) => s.passageId ?? null;
  const withRefs = refs(withS);
  const withoutRefs = refs(without);
  const inWithout = new Set(withoutRefs.map(pid));
  const shared = new Set(withRefs.map(pid).filter((id) => inWithout.has(id)));
  if (!shared.size) return 'hold';
  let latestId = null;
  let latestAt = -1;
  for (const s of [...withRefs, ...withoutRefs]) {
    const at = order.get(s);
    if (shared.has(pid(s)) && at > latestAt) { latestAt = at; latestId = pid(s); }
  }
  const on = (group) => finiteWpm(group.filter((s) => pid(s) === latestId));
  const w = on(withRefs);
  const o = on(withoutRefs);
  return w.length >= COACH.PACE_MIN_REF && o.length >= COACH.PACE_MIN_REF ? compare(median(o), median(w), true) : 'hold';
}

// comparable: plain sessions on the reference screen. aided: aided reliable sessions on that screen.
// One item per aid kind that has at least one such session, ordered chunks, pace, both.
// An item is judged only when its AID_MIN window INTERLEAVES with the plain window (by input order,
// oldest first): a child measured plain for weeks and then with an aid re-reads the same reference
// passages, and that practice would look like an aid effect. Items that are not judged are 'hold'
// with `reason` 'thin' (too few sessions) or 'not_interleaved'; a judged item has `reason: null`.
function aidEffectFor(comparable, aided, order) {
  const A = COACH.AID_MIN;
  const without = comparable.slice(-A);
  const out = [];
  for (const aid of AIDS) {
    const withS = aided.filter((s) => s.aid === aid).slice(-A);
    if (!withS.length) continue;
    const sizes = { withN: withS.length, withoutN: without.length };
    const held = (reason) => out.push({ aid, status: 'hold', parts: { ...HOLD_PARTS }, ...sizes, reason });
    if (withS.length < A || without.length < A) { held('thin'); continue; }
    const plainAt = without.map((s) => order.get(s));
    const aidedAt = withS.map((s) => order.get(s));
    if (Math.max(...plainAt) < Math.min(...aidedAt) || Math.max(...aidedAt) < Math.min(...plainAt)) {
      held('not_interleaved');
      continue;
    }
    const parts = {
      speed: aidSpeed(aid, withS, without, order),
      regressions: compare(medianOf(without, regressionRate), medianOf(withS, regressionRate), false, COACH.MIN_RATE_DELTA),
      skips: compare(medianOf(without, skipRate), medianOf(withS, skipRate), false, COACH.MIN_RATE_DELTA),
    };
    out.push({ aid, status: rollUp(parts), parts, ...sizes, reason: null });
  }
  return out;
}

// The speed a pace band can start from: median wpm of the latest RECENT plain reference sessions on
// the reference screen, when PACE_MIN_REF or more of them have a wpm; otherwise null.
function paceBaseFor(comparable, refScreen) {
  // One passage only: a child who moved up a band reads a harder reference passage, at another speed.
  const wpms = finiteWpm(sameRefPassage(comparable).slice(-COACH.RECENT));
  const w = refScreen ? num(refScreen.w) : null;
  const h = refScreen ? num(refScreen.h) : null;
  return {
    wpm: wpms.length >= COACH.PACE_MIN_REF ? Math.round(median(wpms)) : null,
    screen: w !== null && h !== null ? { w, h } : null,
  };
}

// Progress contract: `{ status: 'better'|'same'|'worse'|'mixed'|'hold', parts: { speed, regressions,
// skips } }`, each part 'better'|'same'|'worse'|'hold'. Status: some part worse and none better is
// 'worse'; some better and none worse is 'better'; one of each is 'mixed' (never 'worse': we do not
// say more than the data supports); every part 'hold' is 'hold'; anything else is 'same'.
//
// sessions: oldest first, `{ id, kind: 'reference'|'new', passageId?, aid?, startedAt, screen: {w,h}, metrics }`,
// metrics as returned by applyQualityRule. Returns
// `{ status: 'ok'|'need_more', comparable, excluded, findings, progress, aidEffect, paceBase }`;
// `aidEffect` is `[{ aid, status, parts, withN, withoutN, reason }]` (progress-like status; `reason`
// is 'thin' | 'not_interleaved' | null), `paceBase` is `{ wpm: number|null, screen: {w,h}|null }`, and
// `aided` is how many reliable aided sessions (any screen) exist. Everything except `aidEffect` and
// `paceBase` sees plain sessions only.
function coachFor(sessions) {
  const reliable = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.metrics && typeof s.metrics === 'object' && s.metrics.reliable === true);
  const plain = reliable.filter((s) => !isAided(s));
  // `aided`: reliable aided sessions on any screen. A child measured mostly with aids has no plain
  // record to judge from; the panel uses this count to say so instead of a bare "need more".
  const aidedCount = reliable.length - plain.length;
  const base = { findings: [], progress: { status: 'hold', parts: { ...HOLD_PARTS } }, aidEffect: [], aided: aidedCount, paceBase: { wpm: null, screen: null } };
  if (!plain.length) {
    return { status: 'need_more', comparable: 0, excluded: 0, ...base };
  }
  const refScreen = plain[plain.length - 1].screen;
  const comparable = plain.filter((s) => sameScreen(s.screen, refScreen));
  const excluded = plain.length - comparable.length;
  const paceBase = paceBaseFor(comparable, refScreen);
  if (comparable.length < COACH.MIN_RELIABLE) {
    return { status: 'need_more', comparable: comparable.length, excluded, ...base, paceBase };
  }
  const order = new Map(reliable.map((s, i) => [s, i]));
  const aided = reliable.filter((s) => isAided(s) && sameScreen(s.screen, refScreen));
  return {
    status: 'ok',
    comparable: comparable.length,
    excluded,
    findings: findingsFor(comparable),
    progress: progressFor(comparable),
    aidEffect: aidEffectFor(comparable, aided, order),
    aided: aidedCount,
    paceBase,
  };
}

module.exports = { coachFor, COACH };
