'use strict';
// GET /api/children/:id/coach
// The reading coach for one child: findings (what to look at, with the numbers behind them), the
// training each points to, and the progress. TEACHER / DIRECTOR ONLY: ownership as every child
// route (a teacher their own children, the director all, 404 otherwise). The student allow-list in
// app.js deliberately does NOT include it, and nothing here is ever copied into the public parent
// report or the CSV export (reports.js / children.js build those field by field).
const express = require('express');
const coach = require('../coach');
const { TRAININGS } = require('../coach-trainings');
const { applyQualityRule } = require('../metrics');
const { NOT_FOUND, scopeOf } = require('./children');

const parseId = (raw) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

function createCoachRouter({ db }) {
  const q = {
    child: db.prepare('SELECT id FROM children WHERE id = ? AND (teacher_id = ? OR ? = 1)'),
    sessions: db.prepare(
      `SELECT id, kind, passage_id, started_at, screen_w, screen_h, metrics_json, aid FROM read_sessions
       WHERE child_id = ? ORDER BY started_at ASC, id ASC`,
    ),
  };

  // A row whose stored metrics cannot be read is left out: the coach must never fail on old data.
  function toSession(r) {
    try {
      const metrics = JSON.parse(r.metrics_json);
      if (metrics === null || typeof metrics !== 'object' || Array.isArray(metrics)) return null;
      return {
        id: r.id,
        kind: r.kind,
        passageId: r.passage_id,
        startedAt: r.started_at,
        aid: r.aid ?? null,
        screen: { w: r.screen_w, h: r.screen_h },
        metrics: applyQualityRule(metrics),
      };
    } catch {
      return null;
    }
  }

  const router = express.Router({ mergeParams: true });
  router.get('/', (req, res) => {
    const id = parseId(req.params.id);
    const child = id === null ? undefined : q.child.get(id, ...scopeOf(req));
    if (!child) return res.status(404).json(NOT_FOUND);

    let result;
    try {
      result = coach.coachFor(q.sessions.all(child.id).map(toSession).filter(Boolean));
    } catch (err) {
      // Never an unhandled error and never a stack in the log: the panel just says more is needed.
      console.error(`[Coach] could not compute for child ${child.id}: ${err && err.message ? err.message : 'unknown error'}`);
      result = {
        status: 'need_more', comparable: 0, excluded: 0, findings: [],
        progress: { status: 'hold', parts: { speed: 'hold', regressions: 'hold', skips: 'hold' } },
        aidEffect: [], aided: 0, paceBase: { wpm: null, screen: null },
      };
    }
    res.set('Cache-Control', 'no-store');
    res.json({
      ...result,
      findings: result.findings.map(({ trainingKey, ...finding }) => {
        const t = Object.hasOwn(TRAININGS, trainingKey) ? TRAININGS[trainingKey] : null;
        return { ...finding, training: t ? { name: t.name, href: t.href ?? null } : null };
      }),
    });
  });
  return router;
}

module.exports = { createCoachRouter };
