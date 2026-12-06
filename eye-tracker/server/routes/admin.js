'use strict';
const fs = require('node:fs');
const express = require('express');
const { disableUser, enableUser } = require('../admin-cli');
const { audit } = require('../audit');
const { NOT_FOUND } = require('./children');
const { toCsv } = require('../csv');
const { passageLevel } = require('../passages');
const { fieldSummary, fieldRows } = require('../validation');
const { makeDownloadCopy } = require('../backup');

const AUDIT_DEFAULT_LIMIT = 100;
const AUDIT_MAX_LIMIT = 500;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const parseId = (raw) => (/^\d{1,15}$/.test(raw) ? Number(raw) : null);

function toTeacher(r) {
  return {
    id: r.id,
    email: r.email,
    role: r.role,
    disabled: r.disabled_at !== null,
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at,
    childCount: r.child_count,
    externalId: r.external_id ?? null, // "teacher:12" for accounts made by the academy sign-in
  };
}

// Mounted at /api/admin behind requireAdmin (app.js). Account upkeep reuses the operator CLI's
// helpers so the web and the CLI cannot drift apart. Nothing here returns a hash or a token.
// Listing and disabling/enabling accounts always works (a disabled account is refused at /sso
// too). Invites are the legacy password flow: they exist only with config.allowPasswordLogin
// (ALLOW_PASSWORD_LOGIN=1). A forgotten password is set with the CLI (set-password); there is
// no reset link.
function createAdminRouter({ db, now, config = {} }) {
  const legacy = config.allowPasswordLogin === true;
  const q = {
    teachers: db.prepare(
      `SELECT u.id, u.email, u.role, u.disabled_at, u.created_at, u.last_login_at, u.external_id,
              (SELECT COUNT(*) FROM children c WHERE c.teacher_id = u.id) AS child_count
       FROM users u ORDER BY u.id`),
    teacher: db.prepare(
      `SELECT u.id, u.email, u.role, u.disabled_at, u.created_at, u.last_login_at, u.external_id,
              (SELECT COUNT(*) FROM children c WHERE c.teacher_id = u.id) AS child_count
       FROM users u WHERE u.id = ?`),
    pendingInvites: db.prepare(
      'SELECT id, email, expires_at FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY id'),
    revokeInvite: db.prepare('UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?'),
    audit: db.prepare(
      `SELECT a.id, a.at, a.actor_user_id, u.email AS actor_email, a.action, a.target, a.detail
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.id < ? ORDER BY a.id DESC LIMIT ?`),
    fieldSessions: db.prepare(
      `SELECT child_id, passage_id, kind, started_at, screen_w, screen_h, aid,
              metrics_json, calibration_json, observation_json FROM read_sessions`),
  };

  const router = express.Router();

  router.get('/teachers', (req, res) => {
    res.json(q.teachers.all().map(toTeacher));
  });

  // Unknown or non-numeric ids are the shared 404.
  function loadTeacher(req, res, next) {
    const id = parseId(req.params.id);
    const row = id === null ? undefined : q.teacher.get(id);
    if (!row) return res.status(404).json(NOT_FOUND);
    req.target = row;
    next();
  }

  router.post('/teachers/:id/disable', loadTeacher, (req, res) => {
    const target = req.target;
    if (target.disabled_at === null) {
      try {
        disableUser(db, target.email, { now });
      } catch (err) {
        if (err.cliError) return res.status(409).json({ error: err.message });
        throw err;
      }
      audit(db, now, req.user.id, 'teacher.disable', `user:${target.id}`);
    }
    res.json(toTeacher(q.teacher.get(target.id)));
  });

  router.post('/teachers/:id/enable', loadTeacher, (req, res) => {
    const target = req.target;
    if (target.disabled_at !== null) {
      enableUser(db, target.email);
      audit(db, now, req.user.id, 'teacher.enable', `user:${target.id}`);
    }
    res.json(toTeacher(q.teacher.get(target.id)));
  });

  if (legacy) router.get('/invites', (req, res) => {
    res.json(q.pendingInvites.all(now()).map((i) => ({ id: i.id, email: i.email, expiresAt: i.expires_at })));
  });

  // Revoking retires the invite the way using it would (its link then answers 410) and keeps the
  // row, so an id is never handed out twice.
  if (legacy) router.delete('/invites/:id', (req, res) => {
    const id = parseId(req.params.id);
    const changes = id === null ? 0 : q.revokeInvite.run(now(), id, now()).changes;
    if (!changes) return res.status(404).json(NOT_FOUND);
    audit(db, now, req.user.id, 'invite.revoke', `invite:${id}`);
    res.status(204).end();
  });

  router.get('/audit', (req, res) => {
    const raw = req.query.limit;
    let limit = AUDIT_DEFAULT_LIMIT;
    if (raw !== undefined) {
      if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw) || Number(raw) < 1) {
        return res.status(400).json({ error: `limit must be an integer from 1 to ${AUDIT_MAX_LIMIT}` });
      }
      limit = Math.min(Number(raw), AUDIT_MAX_LIMIT);
    }
    // `before=<id>`: the rows older than that one (the first page is the newest `limit` rows, so a
    // burst of newer rows must not hide an older change from the director).
    let before = Number.MAX_SAFE_INTEGER;
    if (req.query.before !== undefined) {
      const b = req.query.before;
      if (typeof b !== 'string' || !/^[1-9]\d{0,14}$/.test(b)) return res.status(400).json({ error: 'before must be a row id' });
      before = Number(b);
    }
    res.json(q.audit.all(before, limit).map((r) => ({
      id: r.id,
      at: r.at,
      actorUserId: r.actor_user_id,
      actorEmail: r.actor_email,
      action: r.action,
      target: r.target,
      detail: r.detail,
    })));
  });

  // Rows for the field-validation summary and download: every session of every child, raw stored
  // metrics (the director's figures are deliberately not hidden by the quality rule). Unparseable
  // metrics -> null (counted as legacy); no samples, words, ids or notes are read.
  const parse = (json) => {
    if (!json) return null;
    try { return JSON.parse(json); } catch { return null; }
  };
  const fieldInput = () => q.fieldSessions.all().map((r) => ({
    childId: r.child_id,
    startedAt: r.started_at,
    screen: { w: r.screen_w, h: r.screen_h },
    kind: r.kind,
    level: passageLevel(r.passage_id),
    aid: r.aid ?? 'none',
    metrics: parse(r.metrics_json),
    calibration: parse(r.calibration_json),
    observation: parse(r.observation_json),
  }));

  router.get('/field-summary', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(fieldSummary(fieldInput()));
  });

  const FIELD_HEADER = [
    'child_no', 'date', 'screen_w', 'screen_h', 'kind', 'level', 'aid', 'quality', 'reliable', 'issues',
    'lines_total', 'lines_read', 'completed', 'regressions', 'skipped', 'wpm', 'duration_sec',
    'check_err_px', 'check_verr_px', 'check_passed', 'check_attempts', 'posture_face_w',
    'obs_completed', 'obs_jumps', 'agreement',
  ];
  router.get('/field-data.csv', (req, res) => {
    const rows = fieldRows(fieldInput()).map((r) => FIELD_HEADER.map((k) => r[k]));
    // No child, session or passage identifiers in the log: who exported, and how many rows.
    audit(db, now, req.user.id, 'director.field_export', 'field-data', `rows=${rows.length}`);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="field-data.csv"',
      'Cache-Control': 'no-store',
    });
    res.send(toCsv([FIELD_HEADER, ...rows]));
  });

  // The whole database (child codes, initials, gaze samples, share links) without the sign-in rows
  // (server/backup.js). The audit row is written to the live database after the copy is made, so
  // the file does not contain the record of its own download. No identifiers in the log.
  // The page sends X-Backup-Confirmed after the director confirms. A followed link or another
  // site's page cannot add a header to a request that carries the cookie, so neither can start it.
  router.get('/backup.db', async (req, res) => {
    if (req.get('X-Backup-Confirmed') !== '1') return res.status(403).json({ error: 'confirmation_required' });
    let copy;
    try {
      copy = await makeDownloadCopy(db);
    } catch (err) {
      console.error(`[Backup] could not make the copy: ${err && err.message ? err.message : 'unknown error'}`);
      return res.status(500).json({ error: 'backup_failed' });
    }
    try {
      audit(db, now, req.user.id, 'director.backup_download', 'database', `bytes=${copy.bytes}`);
    } catch (err) {
      // Never leave a full copy behind (this is the disk-full case: the copy took the last space).
      fs.rmSync(copy.dir, { recursive: true, force: true });
      console.error(`[Backup] could not record the download: ${err && err.message ? err.message : 'unknown error'}`);
      return res.status(500).json({ error: 'backup_failed' });
    }
    const day = new Date(now() + KST_OFFSET_MS).toISOString().slice(0, 10).replaceAll('-', '');
    res.set('Cache-Control', 'no-store');
    // Sent whole: every request makes a new copy, and a part of one copy must never be joined to a
    // part of another, so a Range is ignored and no date is offered to resume with. (Express still
    // adds its ETag here; with no-store and no ranges nothing uses it.) dotfiles: the copy's
    // temporary folder may sit under a dot-directory, which the default would answer with 404.
    const whole = { acceptRanges: false, lastModified: false, dotfiles: 'allow' };
    res.download(copy.file, `reading-backup-${day}.db`, whole, (err) => {
      fs.rm(copy.dir, { recursive: true, force: true }, () => {});
      if (err && !res.headersSent) res.status(500).json({ error: 'backup_failed' });
    });
  });

  return router;
}

module.exports = { createAdminRouter };
