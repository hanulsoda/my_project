'use strict';
// GET /api/children/:id/passage-suggestions?level=&limit=&offset=
// Pool passages (metadata only) of one level that the child has not read yet, in an order that is
// fixed per child (a seeded shuffle: the same child always sees the same sequence, two children
// different ones). Passages already in the child's read_sessions are left out. Ownership as for
// every child route (own children, the director all, 404 otherwise); a student session reaches it
// only for its own child (guard in app.js).
const express = require('express');
const { levelsOf, poolIds, poolMeta } = require('../passages');
const { BAND_LEVELS, DEFAULT_LEVEL, fnv1a } = require('../passage-levels');
const { NOT_FOUND, scopeOf } = require('./children');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const parseId = (raw) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

// The pool ids of a level in this child's order.
function childOrder(childId, ids) {
  return ids
    .map((id) => ({ id, k: fnv1a(`${childId}:${id}`) }))
    .sort((a, b) => a.k - b.k || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e) => e.id);
}

// The level shown when none is asked for: the band's usual level while it has unread passages,
// else the first level that has some, else the first level that has passages at all.
function defaultLevel(band, levels) {
  const usual = levels.find((l) => l.level === DEFAULT_LEVEL[band]);
  if (usual && usual.unread > 0) return usual.level;
  const unread = levels.find((l) => l.unread > 0);
  if (unread) return unread.level;
  if (usual && usual.count > 0) return usual.level;
  return (levels.find((l) => l.count > 0) ?? usual ?? levels[0] ?? { level: null }).level;
}

function createPassageSuggestionsRouter({ db }) {
  const q = {
    child: db.prepare('SELECT id, grade_band FROM children WHERE id = ? AND (teacher_id = ? OR ? = 1)'),
    studentChild: db.prepare('SELECT id, grade_band FROM children WHERE id = ?'),
    read: db.prepare('SELECT DISTINCT passage_id FROM read_sessions WHERE child_id = ?'),
  };
  const router = express.Router({ mergeParams: true });

  router.get('/', (req, res) => {
    const id = parseId(req.params.id);
    let child;
    if (req.user) child = id === null ? undefined : q.child.get(id, ...scopeOf(req));
    else if (req.student && id === req.student.childId) child = q.studentChild.get(id);
    if (!child) return res.status(404).json(NOT_FOUND);

    const { level, limit, offset } = req.query;
    const band = child.grade_band;
    if (level !== undefined && (typeof level !== 'string' || !BAND_LEVELS[band].includes(level))) {
      return res.status(400).json({ error: `level must be one of ${BAND_LEVELS[band].join('|')}` });
    }
    const n = limit === undefined ? DEFAULT_LIMIT : (typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : NaN);
    if (!(n >= 1 && n <= MAX_LIMIT)) return res.status(400).json({ error: `limit must be 1..${MAX_LIMIT}` });
    const skip = offset === undefined ? 0 : (typeof offset === 'string' && /^\d{1,6}$/.test(offset) ? Number(offset) : NaN);
    if (!Number.isInteger(skip)) return res.status(400).json({ error: 'offset must be a whole number' });

    const read = new Set(q.read.all(child.id).map((r) => r.passage_id));
    const unreadOf = (l) => poolIds(l).filter((pid) => !read.has(pid));
    const levels = levelsOf(band).map((l) => ({ ...l, unread: unreadOf(l.level).length }));
    const chosen = level ?? defaultLevel(band, levels);
    const unread = chosen ? childOrder(child.id, unreadOf(chosen)) : [];
    res.set('Cache-Control', 'no-store');
    res.json({
      gradeBand: band,
      levels,
      level: chosen,
      total: unread.length,
      offset: skip,
      items: unread.slice(skip, skip + n).map(poolMeta),
    });
  });
  return router;
}

module.exports = { createPassageSuggestionsRouter, childOrder, defaultLevel, DEFAULT_LIMIT };
