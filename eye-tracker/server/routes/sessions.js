'use strict';
const express = require('express');
const { applyQualityRule } = require('../metrics');
const { computeLineMetrics, MAX_PAGE } = require('../line-metrics');
const { getPassage } = require('../passages');
const { NOT_FOUND, scopeOf, auditCrossWrite } = require('./children');

const MAX_WORDS = 2000;
const MAX_SAMPLES = 100000;
const EDGE_TOLERANCE_PX = 4;
const UPLOAD_LIMIT = '10mb';
const MAX_NOTE_LEN = 500;
const UPLOAD_ID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// A student session may store a reading only while its child has fewer than this many readings in
// the last 24 hours (whoever stored them). Staff are not limited. An assumed value: far above a
// class day's real use, low enough that a looping script cannot fill the disk (each is up to 10 MB).
const STUDENT_DAILY_UPLOADS = 20;
const DAY_MS = 24 * 3600 * 1000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPage = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_PAGE;
const parseId = (raw) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

// 보정 확인 result sent with an upload (read.js, calib-check.js calibrationRecord). Numbers only:
// no picture, landmark or eye patch can be carried. Never trusted: anything malformed makes the
// whole field null (ignored) and the reading itself is still stored. checkedAt outside the last
// day (or more than 5 minutes ahead) is replaced by the server time.
const CALIB_MAX_PX = 2000;
const CALIB_MAX_ATTEMPTS = 9;
const CALIB_MAX_SCREEN = 20000;
const SIZE_MODES = ['fill', 'base'];
// posture = { faceW, cx, cy }: the face-box width and the RAW (unmirrored) face-box centre, each a
// fraction of the camera frame, 0 < v <= 1, 3 decimals. Extra keys are dropped; anything else (a
// string, an array, a partial object, a value out of range) makes only the posture null.
const POSTURE_KEYS = ['faceW', 'cx', 'cy'];
function validatePosture(p) {
  if (!isObj(p)) return null;
  const out = {};
  for (const k of POSTURE_KEYS) {
    const v = p[k];
    if (!isNum(v) || v <= 0 || v > 1) return null;
    out[k] = Math.round(v * 1000) / 1000;
    if (out[k] <= 0) return null;
  }
  return out;
}
function validateCalibration(c, nowMs) {
  if (!isObj(c)) return null;
  const px = (v) => isNum(v) && v >= 0 && v <= CALIB_MAX_PX;
  if (!px(c.errPx) || !px(c.vErrPx)) return null;
  if (c.hErrPx !== undefined && c.hErrPx !== null && !px(c.hErrPx)) return null;
  if (typeof c.passed !== 'boolean') return null;
  if (!Number.isInteger(c.attempts) || c.attempts < 1 || c.attempts > CALIB_MAX_ATTEMPTS) return null;
  const dim = (v) => isNum(v) && v >= 1 && v <= CALIB_MAX_SCREEN;
  if (!isObj(c.screen) || !dim(c.screen.w) || !dim(c.screen.h)) return null;
  if (c.sizeMode !== undefined && c.sizeMode !== null && !SIZE_MODES.includes(c.sizeMode)) return null;
  const at = isNum(c.checkedAt) && c.checkedAt >= nowMs - 86400000 && c.checkedAt <= nowMs + 300000 ? Math.round(c.checkedAt) : nowMs;
  return {
    errPx: Math.round(c.errPx),
    vErrPx: Math.round(c.vErrPx),
    hErrPx: px(c.hErrPx) ? Math.round(c.hErrPx) : null,
    passed: c.passed,
    attempts: c.attempts,
    screen: { w: Math.round(c.screen.w), h: Math.round(c.screen.h) },
    sizeMode: c.sizeMode ?? null,
    checkedAt: at,
    posture: validatePosture(c.posture),
  };
}
const parseCalibration = (json) => (json ? JSON.parse(json) : null);

// 읽기 도움 used for a reading. Only the exact lowercase strings below are accepted (a string
// primitive: no object, array, other case or padding); anything else, and every student upload
// (a student never chooses an aid), is stored as 'none'. A staff upload that sends no `aid` at all
// is stored as NULL by the route (the old behaviour), and NULL is read back as 'none'.
const AIDS = ['none', 'chunks', 'pace', 'both'];
function validateAid(raw, isStudent) {
  if (isStudent || typeof raw !== 'string') return 'none';
  return AIDS.includes(raw) ? raw : 'none';
}

// Teacher's observation of one reading: null (clear) or exactly {completed: true|false|null,
// jumps: 'none'|'some'|null}. A missing key counts as null only when the other key is present; any
// other key or value type is an error. Returns {value} (null when nothing is left to store) or {error}.
const OBS_KEYS = ['completed', 'jumps'];
function validateObservation(raw) {
  if (raw === null) return { value: null };
  const bad = { error: "observation must be null or {completed: true|false|null, jumps: 'none'|'some'|null}" };
  if (!isObj(raw)) return bad;
  const keys = Object.keys(raw);
  if (!keys.length || !keys.every((k) => OBS_KEYS.includes(k))) return bad;
  const completed = raw.completed === undefined ? null : raw.completed;
  const jumps = raw.jumps === undefined ? null : raw.jumps;
  if (completed !== null && typeof completed !== 'boolean') return bad;
  if (jumps !== null && jumps !== 'none' && jumps !== 'some') return bad;
  return { value: completed === null && jumps === null ? null : { completed, jumps } };
}
const parseObservation = (json) => (json ? JSON.parse(json) : null);

// Returns {error} for a malformed upload, else the normalised values (only known fields are kept).
// A passage shown as pages sends `page` (0..MAX_PAGE, default 0) on words and samples: words in
// page order, every line of a later page after the lines of earlier pages, samples only on pages
// that have words. `page` is stored only when it was sent.
function validateUpload(body) {
  if (!isObj(body)) return { error: 'body must be a JSON object' };
  const { passageId, screen, words, samples, uploadId } = body;
  if (uploadId !== undefined && !(typeof uploadId === 'string' && UPLOAD_ID_RE.test(uploadId))) {
    return { error: 'uploadId must be a UUID' };
  }

  const passage = typeof passageId === 'string' ? getPassage(passageId) : null;
  if (!passage) return { error: 'unknown passageId' };
  const dim = (v) => isNum(v) && v >= 1 && v <= CALIB_MAX_SCREEN;
  if (!isObj(screen) || !dim(screen.w) || !dim(screen.h)) {
    return { error: `screen.w and screen.h must be numbers from 1 to ${CALIB_MAX_SCREEN}` };
  }

  if (!Array.isArray(words) || words.length === 0 || words.length > MAX_WORDS) {
    return { error: `words must be a non-empty array of at most ${MAX_WORDS}` };
  }
  const cleanWords = [];
  let lastPage = 0;
  let maxLineBefore = -Infinity; // largest line id on the pages before the current one
  let maxLineHere = -Infinity;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (!isObj(w) || !['i', 'line', 'x', 'y', 'w', 'h'].every((f) => isNum(w[f]))) {
      return { error: `words[${k}] must have finite numeric i, line, x, y, w, h` };
    }
    if (w.i !== k) return { error: `words[${k}].i must equal ${k}` };
    if (!(w.w > 0 && w.h > 0)) return { error: `words[${k}] must have a positive w and h` };
    // Gaze is in viewport coordinates: a word box off the screen cannot have been read there
    // (e.g. a layout made for a larger window). Small rounding at the edge is tolerated.
    if (w.x < -EDGE_TOLERANCE_PX || w.y < -EDGE_TOLERANCE_PX
      || w.x + w.w > screen.w + EDGE_TOLERANCE_PX || w.y + w.h > screen.h + EDGE_TOLERANCE_PX) {
      return { error: `words[${k}] lies outside the screen` };
    }
    const clean = { i: w.i, line: w.line, x: w.x, y: w.y, w: w.w, h: w.h };
    if (w.page !== undefined) {
      if (!isPage(w.page)) return { error: `words[${k}].page must be an integer 0..${MAX_PAGE}` };
      clean.page = w.page;
    }
    const page = clean.page ?? 0;
    if (page < lastPage) return { error: `words[${k}].page must not go back to an earlier page` };
    if (page > lastPage) { maxLineBefore = Math.max(maxLineBefore, maxLineHere); maxLineHere = -Infinity; lastPage = page; }
    if (w.line <= maxLineBefore) return { error: `words[${k}].line must come after the lines of earlier pages (page ${page})` };
    maxLineHere = Math.max(maxLineHere, w.line);
    cleanWords.push(clean);
  }
  const wordPages = new Set(cleanWords.map((w) => w.page ?? 0));

  if (!Array.isArray(samples)) return { error: 'samples must be an array' };
  if (samples.length > MAX_SAMPLES) return { status: 413, error: `at most ${MAX_SAMPLES} samples` };
  const cleanSamples = [];
  for (let k = 0; k < samples.length; k++) {
    const s = samples[k];
    const coord = (v) => isNum(v) || v === null;
    if (!isObj(s) || !isNum(s.t) || !coord(s.x) || !coord(s.y)) {
      return { error: `samples[${k}] must be {t: number, x: number|null, y: number|null}` };
    }
    const clean = { t: s.t, x: s.x, y: s.y };
    if (s.page !== undefined) {
      if (!isPage(s.page)) return { error: `samples[${k}].page must be an integer 0..${MAX_PAGE}` };
      if (!wordPages.has(s.page)) return { error: `samples[${k}].page ${s.page} has no words` };
      clean.page = s.page;
    }
    cleanSamples.push(clean);
  }
  cleanSamples.sort((a, b) => a.t - b.t);

  return { passage, screen: { w: screen.w, h: screen.h }, words: cleanWords, samples: cleanSamples, uploadId: uploadId ?? null };
}

// Two routers: `childSessions` for /api/children/:id/sessions (upload and list) and `sessions`
// for /api/sessions. Both scope every query through scopeOf(req) (own children; the director all).
// A student session (req.student) reaches only the upload, for its own child (guard in app.js).
function createSessionsRouters({ db, now }) {
  const q = {
    child: db.prepare('SELECT id, consent_date, teacher_id FROM children WHERE id = ? AND (teacher_id = ? OR ? = 1)'),
    studentChild: db.prepare('SELECT id, consent_date, teacher_id FROM children WHERE id = ?'),
    recentCount: db.prepare('SELECT COUNT(*) AS n FROM read_sessions WHERE child_id = ? AND started_at > ?'),
    insert: db.prepare(
      `INSERT INTO read_sessions
         (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json, calibration_json, aid, upload_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    byUpload: db.prepare('SELECT id, metrics_json FROM read_sessions WHERE child_id = ? AND upload_id = ?'),
    listByChild: db.prepare(
      'SELECT id, passage_id, kind, started_at, metrics_json, note, calibration_json, aid, observation_json FROM read_sessions WHERE child_id = ? ORDER BY started_at, id',
    ),
    get: db.prepare(
      `SELECT s.*, c.teacher_id FROM read_sessions s JOIN children c ON c.id = s.child_id
       WHERE s.id = ? AND (c.teacher_id = ? OR ? = 1)`,
    ),
    getObservation: db.prepare('SELECT note, observation_json FROM read_sessions WHERE id = ?'),
    setObservation: db.prepare(
      `UPDATE read_sessions SET observation_json = ?
       WHERE id = ? AND child_id IN (SELECT id FROM children WHERE (teacher_id = ? OR ? = 1))`,
    ),
    setNote: db.prepare(
      `UPDATE read_sessions SET note = ?
       WHERE id = ? AND child_id IN (SELECT id FROM children WHERE (teacher_id = ? OR ? = 1))`,
    ),
    ownSession: db.prepare(
      `SELECT s.id, c.teacher_id FROM read_sessions s JOIN children c ON c.id = s.child_id
       WHERE s.id = ? AND (c.teacher_id = ? OR ? = 1)`,
    ),
    updateMetrics: db.prepare(
      `UPDATE read_sessions SET metrics_json = ?
       WHERE id = ? AND child_id IN (SELECT id FROM children WHERE (teacher_id = ? OR ? = 1))`,
    ),
  };

  const childSessions = express.Router({ mergeParams: true });

  // Ownership (404) and consent (403) are decided before the body is parsed or validated.
  function loadChild(req, res, next) {
    const id = parseId(req.params.id);
    let child;
    if (req.user) child = id === null ? undefined : q.child.get(id, ...scopeOf(req));
    else if (req.student && id === req.student.childId) child = q.studentChild.get(id);
    if (!child) return res.status(404).json(NOT_FOUND);
    req.child = child;
    next();
  }
  function requireConsent(req, res, next) {
    if (!req.child.consent_date) return res.status(403).json({ error: 'consent_required' });
    next();
  }

  // Also before the body is read: a refused upload costs no parsing. Asked again right before the
  // insert, because uploads whose bodies were still on the way all passed this first check.
  const overStudentCap = (req) => !req.user && q.recentCount.get(req.child.id, now() - DAY_MS).n >= STUDENT_DAILY_UPLOADS;
  const TOO_MANY = { error: 'too_many_uploads' };
  function studentCap(req, res, next) {
    if (overStudentCap(req)) return res.status(429).json(TOO_MANY);
    next();
  }

  // Own, larger parser: applies to this route only, the app-wide limit stays 1mb.
  childSessions.post('/', loadChild, requireConsent, studentCap, express.json({ limit: UPLOAD_LIMIT }), (req, res) => {
    const v = validateUpload(req.body);
    // The same reading again ("다시 저장" after its answer was lost): the stored one is the answer.
    const stored = !v.error && v.uploadId ? q.byUpload.get(req.child.id, v.uploadId) : undefined;
    if (stored) {
      const id = stored.id;
      return res.status(200).json(req.user ? { id, metrics: applyQualityRule(JSON.parse(stored.metrics_json)) } : { id });
    }
    if (overStudentCap(req)) return res.status(429).json(TOO_MANY);
    if (v.error) return res.status(v.status ?? 400).json({ error: v.error });

    const metrics = computeLineMetrics(v.samples, v.words, v.screen);
    const calibration = validateCalibration(req.body.calibration, now());
    // Staff: absent -> NULL (as before), present -> validated. Student: always 'none'.
    const aid = req.user && req.body.aid === undefined ? null : validateAid(req.body.aid, !req.user);
    const { lastInsertRowid } = q.insert.run(
      req.child.id, v.passage.id, v.passage.kind, now(), v.screen.w, v.screen.h,
      JSON.stringify(v.words), JSON.stringify(v.samples), JSON.stringify(metrics),
      calibration === null ? null : JSON.stringify(calibration), aid, v.uploadId,
    );
    // A student sees no scores anywhere: their upload answers with the new id only.
    if (!req.user) return res.status(201).json({ id: Number(lastInsertRowid) });
    auditCrossWrite(db, now, req, req.child.teacher_id, 'session.create', `child:${req.child.id}`);
    // Raw metrics are stored; every response goes through the quality rule.
    res.status(201).json({ id: Number(lastInsertRowid), metrics: applyQualityRule(metrics) });
  });

  // Staff only from here on (a student session never gets this far: guard in app.js).
  const staffOnly = (req, res, next) => (req.user ? next() : res.status(403).json({ error: 'student_session' }));

  childSessions.get('/', staffOnly, loadChild, (req, res) => {
    res.json(q.listByChild.all(req.child.id).map((r) => ({
      id: r.id,
      passageId: r.passage_id,
      kind: r.kind,
      startedAt: r.started_at,
      metrics: applyQualityRule(JSON.parse(r.metrics_json)),
      note: r.note ?? null,
      calibration: parseCalibration(r.calibration_json),
      aid: r.aid ?? 'none',
      observation: parseObservation(r.observation_json),
    })));
  });

  const sessions = express.Router();
  sessions.use(staffOnly);
  sessions.get('/:id', (req, res) => {
    const id = parseId(req.params.id);
    const r = id === null ? undefined : q.get.get(id, ...scopeOf(req));
    if (!r) return res.status(404).json(NOT_FOUND);
    res.json({
      id: r.id,
      childId: r.child_id,
      passageId: r.passage_id,
      kind: r.kind,
      title: getPassage(r.passage_id)?.title ?? null,
      startedAt: r.started_at,
      screen: { w: r.screen_w, h: r.screen_h },
      words: JSON.parse(r.words_json),
      samples: JSON.parse(r.samples_json),
      metrics: applyQualityRule(JSON.parse(r.metrics_json)),
      note: r.note ?? null,
      calibration: parseCalibration(r.calibration_json),
      aid: r.aid ?? 'none',
      observation: parseObservation(r.observation_json),
    });
  });

  // Teacher's private note on one session ("오전, 안경 벗고 읽음"). Only the teacher routes return
  // it; the public parent report builds its payload from a whitelist that does not include it.
  sessions.patch('/:id', (req, res) => {
    const id = parseId(req.params.id);
    const r = id === null ? undefined : q.ownSession.get(id, ...scopeOf(req)); // ownership only, no payload load
    if (!r) return res.status(404).json(NOT_FOUND);
    const body = req.body ?? {};
    const hasNote = Object.hasOwn(body, 'note');
    const hasObs = Object.hasOwn(body, 'observation');
    if (!hasNote && !hasObs) return res.status(400).json({ error: 'note or observation is required (note: a string, observation: an object; null clears either)' });
    // Validate everything before writing anything.
    let noteValue;
    if (hasNote) {
      const { note } = body;
      if (note !== null && (typeof note !== 'string' || note.length > MAX_NOTE_LEN)) {
        return res.status(400).json({ error: `note must be a string up to ${MAX_NOTE_LEN} chars, or null to clear` });
      }
      noteValue = note === null || note.trim() === '' ? null : note;
    }
    let obsValue;
    if (hasObs) {
      const v = validateObservation(body.observation);
      if (v.error) return res.status(400).json({ error: v.error });
      obsValue = v.value === null ? null : { ...v.value, at: now() };
    }
    if (hasNote) q.setNote.run(noteValue, r.id, ...scopeOf(req));
    if (hasObs) q.setObservation.run(obsValue === null ? null : JSON.stringify(obsValue), r.id, ...scopeOf(req));
    if (hasNote) auditCrossWrite(db, now, req, r.teacher_id, 'session.note', `session:${r.id}`);
    if (hasObs) auditCrossWrite(db, now, req, r.teacher_id, 'session.observation', `session:${r.id}`);
    const cur = q.getObservation.get(r.id);
    res.json({ id: r.id, note: cur.note ?? null, observation: parseObservation(cur.observation_json) });
  });

  // Recomputes the metrics of a stored session with the current analysis (e.g. rows stored with the
  // old word-level metrics). Samples were validated and sorted at upload; they are used as stored.
  sessions.post('/:id/reanalyze', (req, res) => {
    const id = parseId(req.params.id);
    const r = id === null ? undefined : q.get.get(id, ...scopeOf(req));
    if (!r) return res.status(404).json(NOT_FOUND);
    const metrics = computeLineMetrics(
      JSON.parse(r.samples_json), JSON.parse(r.words_json), { w: r.screen_w, h: r.screen_h },
    );
    q.updateMetrics.run(JSON.stringify(metrics), r.id, ...scopeOf(req));
    auditCrossWrite(db, now, req, r.teacher_id, 'session.reanalyze', `session:${r.id}`);
    res.json({ id: r.id, metrics: applyQualityRule(metrics) });
  });

  return { childSessions, sessions };
}

module.exports = { createSessionsRouters, validateCalibration, validateAid, validateObservation, STUDENT_DAILY_UPLOADS };
