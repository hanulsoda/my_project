'use strict';

// Field validation: does a teacher's observation agree with the stored metrics, and what do the
// numbers say about the reliability thresholds. Pure functions (no I/O, no DB). The decisions are
// docs/superpowers/specs/2026-12-03-field-validation-design.md 5.5. The output is advice for the
// director; nothing here changes a threshold.
//
// Rules the code must not break:
// - `agreement` is computed from the RAW stored metrics (before applyQualityRule).
// - Only line-level sessions (`detail === 'line'` with a boolean `reliable`) enter a group; the rest
//   are only counted as `legacy`.
// - Rule 2 looks only at reference-only sessions whose reason is exactly `['quality']`.
// - Jumps are compared ASYMMETRICALLY: a teacher beside a silently reading child cannot see a
//   one-line look-back, so "없었어요" means "I noticed nothing". Observation 'some' is compared
//   both ways; 'none' only agrees with an app that found none, and 'none' against an app that found
//   some is not compared (counted per group as `unseenJumps`, advisory only).
// - Inputs are never mutated and odd or missing fields never throw.

const VALIDATION = Object.freeze({
  MIN_OBSERVED: 10, // sessions needed (rule 1 and rule 2) before the numbers say anything
  MIN_CHILDREN: 3, // distinct children among the rule-1 sessions
  RULE1_MAX: 0.10, // reliable sessions that disagree with the observation: more than this -> raise
  RULE2_MIN: 0.50, // quality-only reference sessions that agree: more than this -> lower_check
  BUCKET_PX: 50, // screen width and height are rounded to this
  TOP_ISSUES: 3, // reason codes listed per group
});

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const AIDS = ['chunks', 'pace', 'both'];

const isObj = (v) => v !== null && typeof v === 'object';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const ratio = (n, d) => (d > 0 ? n / d : null);

function isLineSession(metrics) {
  return isObj(metrics) && metrics.detail === 'line' && typeof metrics.reliable === 'boolean';
}

// 'agree' | 'disagree' | null. Only the non-null observation values are compared, and a comparison
// whose metric is missing is skipped. `completed` is symmetric. Jumps (app "some" = regressions > 0
// or skippedLines > 0; a missing one of the two is left out and the other decides):
//   'some' vs app none -> disagree; 'some' vs app some -> agree; 'none' vs app none -> agree;
//   'none' vs app some -> not compared (see unseenJumps). Nothing compared -> null.
function appJumps(metrics) {
  const parts = [num(metrics.regressions), num(metrics.skippedLines)].filter((v) => v !== null);
  return parts.length ? parts.some((v) => v !== 0) : null; // true = some, false = none, null = unknown
}

function agreement(metrics, observation) {
  if (!isObj(metrics) || !isObj(observation)) return null;
  let compared = 0;
  let differs = false;
  if (typeof observation.completed === 'boolean' && typeof metrics.completed === 'boolean') {
    compared += 1;
    if (observation.completed !== metrics.completed) differs = true;
  }
  const app = appJumps(metrics);
  if (app !== null && observation.jumps === 'some') {
    compared += 1;
    if (!app) differs = true;
  } else if (app === false && observation.jumps === 'none') {
    compared += 1;
  }
  if (!compared) return null;
  return differs ? 'disagree' : 'agree';
}

// The teacher said 'none' and the app found some: not a disagreement, only counted.
const unseenJump = (metrics, observation) => isObj(metrics) && isObj(observation)
  && observation.jumps === 'none' && appJumps(metrics) === true;

function screenBucket(screen) {
  const w = isObj(screen) ? num(screen.w) : null;
  const h = isObj(screen) ? num(screen.h) : null;
  if (w === null || h === null) return 'unknown';
  const r = (v) => Math.round(v / VALIDATION.BUCKET_PX) * VALIDATION.BUCKET_PX;
  return `${r(w)}×${r(h)}`;
}

const metricsOf = (row) => (isObj(row) && isObj(row.metrics) ? row.metrics : null);
const agreementOf = (row) => agreement(metricsOf(row), isObj(row) ? row.observation : null);
const issuesOf = (m) => (Array.isArray(m.issues) ? m.issues.filter((c) => typeof c === 'string' && c) : []);

function advice(rule1, rule2, rule1Children, rule2Children) {
  const V = VALIDATION;
  if (rule1.n < V.MIN_OBSERVED || rule1Children < V.MIN_CHILDREN) return 'need_data';
  if (rule1.rate > V.RULE1_MAX) return 'raise';
  if (rule2.n >= V.MIN_OBSERVED && rule2Children >= V.MIN_CHILDREN && rule2.rate > V.RULE2_MIN) return 'lower_check';
  return 'keep';
}

function buildGroup(bucket, sessions) {
  const children = new Set();
  const issueCounts = new Map();
  const vErr = [];
  let unreliable = 0; let aided = 0; let checks = 0; let passed = 0; let observed = 0;
  let r1n = 0; let r1bad = 0; let r2n = 0; let r2agree = 0; let unseenJumps = 0;
  const r1Children = new Set();
  const r2Children = new Set();
  for (const row of sessions) {
    const m = row.metrics;
    children.add(row.childId);
    if (AIDS.includes(row.aid)) aided += 1;
    if (isObj(row.calibration)) {
      checks += 1;
      if (row.calibration.passed === true) passed += 1;
      const v = num(row.calibration.vErrPx);
      if (v !== null) vErr.push(v);
    }
    const ag = agreementOf(row);
    if (ag !== null) observed += 1;
    if (m.reliable) {
      if (ag !== null) { r1n += 1; r1Children.add(row.childId); if (ag === 'disagree') r1bad += 1; }
      if (unseenJump(m, row.observation)) unseenJumps += 1;
      continue;
    }
    unreliable += 1;
    const codes = [...new Set(issuesOf(m))];
    for (const c of codes.length ? codes : ['unknown']) issueCounts.set(c, (issueCounts.get(c) || 0) + 1);
    const raw = Array.isArray(m.issues) ? m.issues : [];
    if (ag !== null && raw.length === 1 && raw[0] === 'quality') {
      r2n += 1; r2Children.add(row.childId); if (ag === 'agree') r2agree += 1;
    }
  }
  const topIssues = [...issueCounts].map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .slice(0, VALIDATION.TOP_ISSUES);
  const rule1 = { n: r1n, disagree: r1bad, rate: ratio(r1bad, r1n) };
  const rule2 = { n: r2n, agree: r2agree, rate: ratio(r2agree, r2n) };
  return {
    bucket,
    sessions: sessions.length,
    children: children.size,
    aided,
    unreliableRate: ratio(unreliable, sessions.length),
    topIssues,
    checks: { n: checks, passRate: ratio(passed, checks), medianVErrPx: median(vErr) },
    observed,
    rule1,
    rule2,
    unseenJumps,
    advice: advice(rule1, rule2, r1Children.size, r2Children.size),
  };
}

function fieldSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const buckets = new Map();
  let legacy = 0;
  for (const row of list) {
    const m = metricsOf(row);
    if (!isLineSession(m)) { legacy += 1; continue; }
    const key = screenBucket(row.screen);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  const groups = [...buckets].map(([bucket, sessions]) => buildGroup(bucket, sessions))
    .sort((a, b) => b.sessions - a.sessions || (a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0));
  return { legacy, groups };
}

// ---- download rows -------------------------------------------------------------------------

// Missing -> '', booleans -> 'true' | 'false', numbers as they are, strings as they are.
const cell = (v) => {
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isFinite(v) ? v : '';
  return typeof v === 'string' ? v : '';
};

// The KST (UTC+9, no DST) calendar day of a millisecond timestamp.
function kstDay(ms) {
  const t = num(ms);
  if (t === null) return '';
  const d = new Date(t + KST_OFFSET_MS);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

// Fisher-Yates over the distinct child ids (taken in ascending order so a seeded `rand` always gives
// the same numbering); the position in the shuffled list + 1 is the number.
function childNumbers(rows, rand) {
  const ids = [...new Set(rows.map((r) => (isObj(r) ? r.childId : undefined)))]
    .sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1));
  for (let i = ids.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rand() * (i + 1)));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return new Map(ids.map((id, i) => [id, i + 1]));
}

function rowOut(row, childNo) {
  const r = isObj(row) ? row : {};
  const m = metricsOf(r) || {};
  const cal = isObj(r.calibration) ? r.calibration : {};
  const obsv = isObj(r.observation) ? r.observation : {};
  const posture = isObj(cal.posture) ? cal.posture : {};
  const screen = isObj(r.screen) ? r.screen : {};
  const aid = typeof r.aid === 'string' && r.aid ? r.aid : 'none';
  return {
    child_no: childNo,
    date: kstDay(r.startedAt),
    screen_w: cell(screen.w),
    screen_h: cell(screen.h),
    kind: cell(r.kind),
    level: cell(r.level),
    aid,
    quality: cell(m.quality),
    reliable: cell(m.reliable),
    issues: issuesOf(m).join(';'),
    lines_total: cell(m.totalLines),
    lines_read: cell(m.linesRead),
    completed: cell(m.completed),
    regressions: cell(m.regressions),
    skipped: cell(m.skippedLines),
    wpm: cell(m.wpm),
    duration_sec: cell(m.durationSec),
    check_err_px: cell(cal.errPx),
    check_verr_px: cell(cal.vErrPx),
    check_passed: cell(cal.passed),
    check_attempts: cell(cal.attempts),
    posture_face_w: cell(posture.faceW),
    obs_completed: typeof obsv.completed === 'boolean' ? cell(obsv.completed) : '',
    obs_jumps: obsv.jumps === 'none' || obsv.jumps === 'some' ? obsv.jumps : '',
    agreement: isLineSession(m) ? agreementOf(r) || '' : '',
  };
}

function fieldRows(rows, rand = Math.random) {
  const list = Array.isArray(rows) ? rows : [];
  const numbers = childNumbers(list, rand);
  return list
    .map((row) => ({ row, no: numbers.get(isObj(row) ? row.childId : undefined), at: isObj(row) ? num(row.startedAt) ?? 0 : 0 }))
    .sort((a, b) => a.no - b.no || a.at - b.at)
    .map(({ row, no }) => rowOut(row, no));
}

module.exports = { VALIDATION, agreement, isLineSession, screenBucket, fieldSummary, fieldRows };
