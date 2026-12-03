'use strict';
// GET /api/children/:id/calibration-profile[?session=<id>]
// The saved 보정 확인 result to measure with again ("이 값으로 측정"): the latest PASSED check of
// the child (or that one session's check, when it passed). Failed checks are never offered.
// Ownership as every child route: a teacher their own children, the director all, 404 otherwise.
// A student session (guard in app.js) gets only its own child's latest, with only what read.js
// needs for it (errPx, screen, size mode, posture numbers, date): no session id, passage or other fields.
const express = require('express');
const { getPassage } = require('../passages');
const { NOT_FOUND, scopeOf } = require('./children');

const STALE_MS = 90 * 86400000; // older profiles are still offered, labelled `stale`
const parseId = (raw) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

function createCalibrationRouter({ db, now }) {
  const PASSED = "calibration_json IS NOT NULL AND json_extract(calibration_json, '$.passed') = 1";
  const q = {
    child: db.prepare('SELECT id FROM children WHERE id = ? AND (teacher_id = ? OR ? = 1)'),
    studentChild: db.prepare('SELECT id FROM children WHERE id = ?'),
    latest: db.prepare(
      `SELECT id, kind, passage_id, calibration_json FROM read_sessions
       WHERE child_id = ? AND ${PASSED} ORDER BY started_at DESC, id DESC LIMIT 1`,
    ),
    one: db.prepare(
      `SELECT id, kind, passage_id, calibration_json FROM read_sessions
       WHERE id = ? AND child_id = ? AND ${PASSED}`,
    ),
  };

  const router = express.Router({ mergeParams: true });
  router.get('/', (req, res) => {
    const id = parseId(req.params.id);
    let child;
    if (req.user) child = id === null ? undefined : q.child.get(id, ...scopeOf(req));
    else if (req.student && id === req.student.childId) child = q.studentChild.get(id);
    if (!child) return res.status(404).json(NOT_FOUND);

    let row;
    if (req.query.session !== undefined) {
      const sid = typeof req.query.session === 'string' ? parseId(req.query.session) : null;
      if (!req.user || sid === null) return res.status(404).json(NOT_FOUND);
      row = q.one.get(sid, child.id);
    } else {
      row = q.latest.get(child.id);
    }
    if (!row) return res.status(404).json(NOT_FOUND);

    const c = JSON.parse(row.calibration_json);
    const base = {
      errPx: c.errPx,
      screen: c.screen,
      sizeMode: c.sizeMode ?? null,
      checkedAt: c.checkedAt,
      posture: c.posture ?? null, // numbers only; rows stored before posture existed have none
      stale: now() - c.checkedAt > STALE_MS,
    };
    if (!req.user) return res.json(base);
    res.json({
      sessionId: row.id,
      ...base,
      vErrPx: c.vErrPx,
      hErrPx: c.hErrPx ?? null,
      attempts: c.attempts,
      kind: row.kind,
      level: getPassage(row.passage_id)?.level ?? null,
      passageId: row.passage_id,
    });
  });
  return router;
}

module.exports = { createCalibrationRouter, STALE_MS };
