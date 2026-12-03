'use strict';
// A copy of the whole database for the director to keep outside the server (routes/admin.js).
// Made with SQLite's online backup, so it is consistent while the app writes. Everything a person
// could sign in with is removed from the copy only: a leaked file must not open a live session,
// and after a restore everyone simply signs in again through the academy site. sso_nonces stay
// (removing them would let a used entry token be replayed after a restore).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const STRIPPED_TABLES = ['auth_sessions', 'student_sessions', 'invites', 'password_resets'];

// -> { dir, file, bytes }. The caller removes `dir` when it is done; on failure nothing is left.
async function makeDownloadCopy(db, tmpRoot = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'reading-backup-')); // 0700: this process only
  const file = path.join(dir, 'backup.db');
  try {
    await db.backup(file);
    const copy = new Database(file, { fileMustExist: true });
    try {
      copy.pragma('journal_mode = DELETE'); // one self-contained file, no -wal beside it
      copy.pragma('secure_delete = ON'); // the removed rows are overwritten, not just unlinked
      for (const table of STRIPPED_TABLES) copy.prepare(`DELETE FROM ${table}`).run();
      const check = copy.pragma('integrity_check', { simple: true });
      if (check !== 'ok') throw new Error(`backup copy failed the integrity check: ${check}`);
    } finally {
      copy.close();
    }
    return { dir, file, bytes: fs.statSync(file).size };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

module.exports = { makeDownloadCopy, STRIPPED_TABLES };
