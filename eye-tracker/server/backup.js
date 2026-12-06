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

// password_resets is no longer written (reset links were removed); rows from older releases are still stripped.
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
      // A password hash can be cracked offline: the copy keeps accounts, not what signs them in.
      copy.prepare("UPDATE users SET pw_hash = '!removed'").run();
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

// A crash while a copy is being sent leaves its folder (child data) behind; the real start removes
// them. Not called from createApp: a second process on the machine could be mid-download. -> how many
function removeLeftoverCopies(tmpRoot = os.tmpdir()) {
  let entries;
  try { entries = fs.readdirSync(tmpRoot, { withFileTypes: true }); } catch { return 0; }
  const left = entries.filter((e) => e.isDirectory() && e.name.startsWith('reading-backup-'));
  for (const e of left) fs.rmSync(path.join(tmpRoot, e.name), { recursive: true, force: true });
  return left.length;
}

module.exports = { makeDownloadCopy, removeLeftoverCopies, STRIPPED_TABLES };
