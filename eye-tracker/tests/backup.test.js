'use strict';
// Director's backup download: a consistent copy of the database with the sign-in rows removed.
const { startTestServer } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeDownloadCopy, removeLeftoverCopies, STRIPPED_TABLES } = require('../server/backup');
const { ACTION_LABEL } = require('../public/js/teacher-view.js');

// The page sends this header after the director confirms; a link or an address bar cannot.
const CONFIRMED = { 'x-backup-confirmed': '1' };
const call = (srv, method, p, cookie, body, extra = p === '/api/admin/backup.db' ? CONFIRMED : {}) => fetch(srv.url + p, {
  method,
  headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...extra },
  body: body !== undefined ? JSON.stringify(body) : undefined,
});

const WORDS = Array.from({ length: 5 }, (_, k) => ({ i: k, line: 0, x: 100 + k * 110, y: 100, w: 100, h: 30 }));
const SAMPLES = WORDS.flatMap((w, k) => Array.from({ length: 25 }, (_, e) => ({ t: (k * 25 + e) * 10, x: w.x + 50, y: w.y + 15 })));
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const tmpCopies = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('reading-backup-')).length;
const audits = (db) => db.prepare("SELECT detail FROM audit_log WHERE action = 'director.backup_download'").all();

test('backup download', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const director = await srv.loginAs('admin');
  const teacher = await srv.loginAs('teacher');
  const child = (await (await call(srv, 'POST', '/api/children', director, {
    code: 'B-1', initials: 'BK', gradeBand: 'elementary', consentDate: '2026-03-02', externalStudentId: '0456',
  })).json()).id;
  const student = await srv.ssoAs('student', '0456');
  const up = await call(srv, 'POST', `/api/children/${child}/sessions`, director,
    { passageId: 'el-ref-sparrow', screen: { w: 1280, h: 720 }, words: WORDS, samples: SAMPLES });
  assert.equal(up.status, 201);
  assert.ok((await call(srv, 'POST', '/api/admin/invites', director, { email: 'new@example.test' })).ok);
  // Nothing writes password_resets any more; a row from an older release must still be stripped.
  srv.db.prepare("INSERT INTO password_resets (user_id, token_hash, created_at, expires_at) VALUES ((SELECT id FROM users WHERE role = 'teacher'), ?, 1, 2)")
    .run('f'.repeat(64));
  for (const table of STRIPPED_TABLES) assert.ok(count(srv.db, table) > 0, `the live ${table} has rows to strip`);
  const before = tmpCopies();

  await t.test('director gets a self-contained SQLite file with the data and without sign-in rows', async () => {
    const res = await call(srv, 'GET', '/api/admin/backup.db', director);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="?reading-backup-\d{8}\.db"?$/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 16).toString('latin1'), 'SQLite format 3\0');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'copy.db');
    fs.writeFileSync(file, bytes);
    const copy = new Database(file, { readonly: true });
    try {
      for (const table of ['children', 'read_sessions', 'users', 'audit_log', 'sso_nonces']) {
        assert.equal(count(copy, table), count(srv.db, table) - (table === 'audit_log' ? 1 : 0), table);
      }
      for (const table of STRIPPED_TABLES) assert.equal(count(copy, table), 0, `${table} is empty in the copy`);
      assert.equal(copy.pragma('journal_mode', { simple: true }), 'delete');
      assert.equal(copy.pragma('integrity_check', { simple: true }), 'ok');
      assert.ok(copy.prepare('SELECT samples_json FROM read_sessions').get().samples_json.length > 100, 'gaze samples are in the backup');
    } finally { copy.close(); }

    // The live database is untouched: every sign-in still works and the invite is still pending.
    for (const table of STRIPPED_TABLES) assert.ok(count(srv.db, table) > 0, `live ${table} kept`);
    assert.equal((await call(srv, 'GET', '/api/admin/teachers', director)).status, 200);
    assert.deepEqual(audits(srv.db), [{ detail: `bytes=${bytes.length}` }]);
  });

  await t.test('no sign-in token of the live database is anywhere in the file', async () => {
    const bytes = Buffer.from(await (await call(srv, 'GET', '/api/admin/backup.db', director)).arrayBuffer());
    const secrets = [
      ...srv.db.prepare('SELECT token FROM auth_sessions').all().map((r) => r.token),
      ...srv.db.prepare('SELECT token FROM invites').all().map((r) => r.token),
      ...srv.db.prepare('SELECT token_hash FROM student_sessions').all().map((r) => r.token_hash),
      ...srv.db.prepare('SELECT token_hash FROM password_resets').all().map((r) => r.token_hash),
    ];
    assert.ok(secrets.length >= 4);
    for (const s of secrets) assert.equal(bytes.indexOf(Buffer.from(s)), -1, 'a stripped value is still in the file bytes');
  });

  await t.test('teacher 403, student refused, anonymous 401; none of them is audited', async () => {
    const n = audits(srv.db).length;
    assert.equal((await call(srv, 'GET', '/api/admin/backup.db', teacher)).status, 403);
    assert.equal((await call(srv, 'GET', '/api/admin/backup.db', null)).status, 401);
    assert.ok([401, 403].includes((await call(srv, 'GET', '/api/admin/backup.db', student)).status));
    assert.equal(audits(srv.db).length, n);
  });

  await t.test('a request without the page\'s confirmation header is refused before any copy is made', async () => {
    const n = audits(srv.db).length;
    let copies = 0;
    const real = srv.db.backup.bind(srv.db);
    srv.db.backup = (...a) => { copies += 1; return real(...a); };
    t.after(() => { delete srv.db.backup; });
    // What a followed link sends: the director's cookie, no custom header.
    const linked = await call(srv, 'GET', '/api/admin/backup.db', director, undefined, {});
    const head = await call(srv, 'HEAD', '/api/admin/backup.db', director, undefined, {});
    delete srv.db.backup;
    assert.equal(linked.status, 403);
    assert.deepEqual(await linked.json(), { error: 'confirmation_required' });
    assert.equal(head.status, 403);
    assert.equal(copies, 0, 'no copy of the database was made');
    assert.equal(audits(srv.db).length, n);
  });

  await t.test('when the audit row cannot be written the copy is removed and nothing is sent', async () => {
    const n = audits(srv.db).length;
    srv.db.exec(`CREATE TRIGGER audit_full BEFORE INSERT ON audit_log WHEN NEW.action = 'director.backup_download'
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    let res;
    try { res = await call(srv, 'GET', '/api/admin/backup.db', director); } finally { srv.db.exec('DROP TRIGGER audit_full'); }
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'backup_failed' });
    assert.equal(audits(srv.db).length, n);
    for (let i = 0; i < 20 && tmpCopies() > before; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(tmpCopies(), before, 'the full copy is not left in the temporary folder');
  });

  await t.test('a failed backup answers 500, is not audited and leaves no temporary copy', async () => {
    const n = audits(srv.db).length;
    srv.db.backup = () => Promise.reject(new Error('disk full'));
    t.after(() => { delete srv.db.backup; });
    const res = await call(srv, 'GET', '/api/admin/backup.db', director);
    delete srv.db.backup;
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: 'backup_failed' });
    assert.equal(audits(srv.db).length, n);
  });

  // Every request makes a fresh copy, so a part of one cannot be joined to a part of another.
  await t.test('the file is always sent whole: a Range is ignored and no date is offered to resume with', async () => {
    const whole = await call(srv, 'GET', '/api/admin/backup.db', director);
    await whole.arrayBuffer();
    for (const h of ['accept-ranges', 'last-modified']) assert.equal(whole.headers.get(h), null, `${h} is not sent`);
    const part = await call(srv, 'GET', '/api/admin/backup.db', director, undefined, { ...CONFIRMED, range: 'bytes=0-99' });
    assert.equal(part.status, 200, 'a Range request is answered with the whole file');
    assert.equal(part.headers.get('content-range'), null);
    assert.ok((await part.arrayBuffer()).byteLength > 100, 'more than the 100 bytes asked for');
  });

  await t.test('no temporary copy is left behind after the responses', async () => {
    for (let i = 0; i < 20 && tmpCopies() > before; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(tmpCopies(), before);
  });
});

test('makeDownloadCopy cleans up after itself when the copy cannot be made', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-root-'));
  try {
    await assert.rejects(makeDownloadCopy({ backup: () => Promise.reject(new Error('disk full')) }, root), /disk full/);
    assert.deepEqual(fs.readdirSync(root), []);
    await assert.rejects(makeDownloadCopy({ backup: () => Promise.resolve() }, path.join(root, 'missing')));
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('copies left behind by a crash mid-download are removed at start-up, and nothing else is', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-root-'));
  try {
    fs.mkdirSync(path.join(root, 'reading-backup-Ab12Cd'));
    fs.writeFileSync(path.join(root, 'reading-backup-Ab12Cd', 'backup.db'), 'child data');
    fs.mkdirSync(path.join(root, 'reading-backup-Zz99Yy'));
    fs.mkdirSync(path.join(root, 'someone-else'));
    fs.writeFileSync(path.join(root, 'reading-backup-notes.txt'), 'a file, not one of our folders');
    assert.equal(removeLeftoverCopies(root), 2);
    assert.deepEqual(fs.readdirSync(root).sort(), ['reading-backup-notes.txt', 'someone-else']);
    assert.equal(removeLeftoverCopies(root), 0);
    assert.equal(removeLeftoverCopies(path.join(root, 'missing')), 0, 'no temp folder is not an error');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  // Only the real start does this: an app made inside a test must not delete another test's copy in flight.
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'server', f), 'utf8');
  const main = read('index.js').slice(read('index.js').indexOf('async function main()'));
  assert.match(main, /removeLeftoverCopies\(\)[\s\S]*\.listen\(/);
  assert.doesNotMatch(read('app.js') + read('routes/admin.js'), /removeLeftoverCopies/);
});

test('an expired login during the backup goes to the sign-in page, like every other request', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'children.js'), 'utf8');
  const handler = js.slice(js.indexOf("fetch('/api/admin/backup.db'"));
  assert.match(handler.slice(0, 400), /if \(res\.status === 401\) \{ location\.href = '\/index\.html'; return; \}\s*if \(!res\.ok\) throw/);
});

test('the director screen offers the backup behind a confirmation, and 활동 기록 names it', () => {
  assert.equal(ACTION_LABEL['director.backup_download'], '전체 백업 내려받음');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const html = read('children.html');
  const view = html.slice(html.indexOf('id="view-teachers"'), html.indexOf('id="view-audit"'));
  assert.match(view, /<button id="backup-download" type="button"[^>]*>백업 내려받기<\/button>/);
  assert.match(view, /<div id="backup-error" class="cd-error" role="alert" hidden>[\s\S]*?백업을 만들지 못했어요\. 잠시 뒤 다시 눌러 주세요\./);
  assert.doesNotMatch(html, /href="\/api\/admin\/backup\.db"/, 'never a plain link: the confirmation comes first');
  const js = read('js/children.js');
  assert.match(js, /fetch\('\/api\/admin\/backup\.db', \{[^}]*headers: \{ 'X-Backup-Confirmed': '1' \}/, 'the page sends the confirmation header');
  assert.match(js, /filename="\?\(\[\^";\]\+\)/, 'reads the file name with or without quotes');
  assert.match(js, /모든 기록을 이 기기에 내려받을까요\?/);
  assert.match(js, /교실 태블릿 말고 원장님 컴퓨터에서 받아 주세요\./);
  assert.match(js, /받은 파일은 다른 사람이 볼 수 없는 곳에 보관해 주세요\./);
});
