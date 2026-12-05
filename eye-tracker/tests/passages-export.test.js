'use strict';
// deploy/academy-site/reading_passages_export.php, run with a local php against SQLite
// (tests/php/export/db.php translates SHOW TABLES / SHOW COLUMNS). Checks: director only,
// a fixed table allowlist, no schema listing, bounded SQL, streaming, invalid UTF-8 handled.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PAGE = path.join(ROOT, 'deploy/academy-site/reading_passages_export.php');
const FIX = path.join(__dirname, 'php/export');

const hasPhp = spawnSync('php', ['-r', 'exit(extension_loaded("pdo_sqlite") && extension_loaded("mbstring") ? 0 : 1);']).status === 0;
const DIRECTOR = { admin_logged_in: true, admin_teacher_id: 0 };

function site(n = 3, bad = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-'));
  fs.mkdirSync(path.join(dir, 'api'));
  fs.mkdirSync(path.join(dir, 'include'));
  fs.mkdirSync(path.join(dir, 'sess'));
  fs.copyFileSync(PAGE, path.join(dir, 'api/reading_passages_export.php'));
  fs.copyFileSync(path.join(FIX, 'db.php'), path.join(dir, 'include/db.php'));
  const db = path.join(dir, 'academy.db');
  const s = spawnSync('php', [path.join(FIX, 'seed.php'), db, String(n), bad ? '1' : ''], { encoding: 'utf8' });
  assert.equal(s.status, 0, s.stderr);
  return { dir, db };
}

function run(st, session, query, { memory = '64M' } = {}) {
  const log = path.join(st.dir, `sql-${Math.random().toString(36).slice(2)}.log`);
  const r = spawnSync('php', ['-d', `memory_limit=${memory}`, '-d', `auto_prepend_file=${path.join(FIX, 'prepend.php')}`,
    '-d', 'display_errors=stderr', path.join(st.dir, 'api/reading_passages_export.php')], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, EXP_DB: st.db, EXP_SESS: path.join(st.dir, 'sess'), EXP_SESSION: JSON.stringify(session), EXP_QUERY: query, EXP_SQL_LOG: log },
  });
  const m = /\[status=(\d+) session=(\d) peakMB=([\d.]+)\]/.exec(r.stderr) || [];
  const sql = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return { status: Number(m[1]), session: Number(m[2]), peakMB: Number(m[3]), body: r.stdout, stderr: r.stderr, sql };
}

test('passages export page', { skip: hasPhp ? false : 'no local php with pdo_sqlite' }, async (t) => {
  const st = site(3, true);
  t.after(() => fs.rmSync(st.dir, { recursive: true, force: true }));

  await t.test('no session and a teacher get 403', () => {
    assert.equal(run(st, {}, 'mode=tables').status, 403);
    assert.equal(run(st, { admin_logged_in: true, admin_teacher_id: 5 }, 'mode=export&table=neasin_passages').status, 403);
  });

  await t.test('the session lock is released right after the auth check', () => {
    const r = run(st, DIRECTOR, 'mode=export&table=neasin_passages');
    assert.equal(r.status, 200, r.stderr);
    assert.equal(r.session, 1, 'PHP_SESSION_NONE: session_write_close() was called');
  });

  await t.test('a table outside the allowlist is refused with 400, even with a content column', () => {
    for (const table of ['consultation_notes', 'staff_passage_notes', 'nope', 'neasin_passages` UNION SELECT 1--']) {
      const r = run(st, DIRECTOR, `mode=export&table=${encodeURIComponent(table)}`);
      assert.equal(r.status, 400, table);
      assert.doesNotMatch(r.body, /PRIVATE|SECRETNOTE/);
    }
  });

  await t.test('mode=tables lists only allowlisted passage tables, never the whole schema', () => {
    const r = run(st, DIRECTOR, 'mode=tables');
    assert.equal(r.status, 200, r.stderr);
    const j = JSON.parse(r.body);
    assert.equal('all_tables' in j, false);
    assert.deepEqual(j.passage_tables.map((x) => x.table).sort(), ['ebs_passages_simplified', 'neasin_passages']);
    assert.doesNotMatch(r.body, /consultation|staff_passage/);
  });

  await t.test('export keeps the format: table, count, items[] with stripped text and char_count', () => {
    const r = run(st, DIRECTOR, 'mode=export&table=neasin_passages');
    assert.equal(r.status, 200, r.stderr);
    const j = JSON.parse(r.body);
    assert.equal(j.table, 'neasin_passages');
    assert.equal(j.count, j.items.length);
    const plain = j.items.filter((i) => /^t\d$/.test(i.title));
    assert.equal(plain.length, 3);
    for (const i of plain) {
      assert.doesNotMatch(i.content, /</);
      assert.equal(i.char_count, [...i.content].length);
      assert.ok(i.char_count >= 150 && i.char_count <= 1500);
    }
    assert.ok(!j.items.some((i) => i.title === 'short'), 'under min is filtered');
    assert.ok(j.items.some((i) => i.title === 'tagged'), 'long markup is still within the SQL safety margin');
    const ebs = JSON.parse(run(st, DIRECTOR, 'mode=export&table=ebs_passages_simplified&min=10').body);
    assert.equal(ebs.count, 1);
    assert.match(ebs.items[0].simplified_content, /쉬운 문장입니다/);
  });

  await t.test('invalid UTF-8 in title and body: 200, valid JSON, body kept (not blanked)', () => {
    const r = run(st, DIRECTOR, 'mode=export&table=neasin_passages');
    assert.ok(r.body.length > 0);
    const j = JSON.parse(r.body);
    const bad = j.items.find((i) => i.title.startsWith('bad'));
    assert.ok(bad, 'the row with invalid bytes is exported');
    assert.ok(bad.char_count >= 200, `body survived (${bad.char_count})`);
    assert.match(bad.content, /^가+/);
  });

  await t.test('the default length range reaches the importer\'s widest window (1800), as the documented address has no max', () => {
    const j = JSON.parse(run(st, DIRECTOR, 'mode=export&table=neasin_passages').body);
    const long = j.items.find((i) => i.title === 'long');
    assert.ok(long, 'a passage of about 1640 characters was left out');
    assert.ok(long.char_count > 1500 && long.char_count <= 1800);
  });

  await t.test('an empty teacher number is not the director (as in reading_go.php)', () => {
    assert.equal(run(st, { admin_logged_in: true, admin_teacher_id: '' }, 'mode=tables').status, 403);
    for (const tid of [0, '0', null]) assert.equal(run(st, { admin_logged_in: true, admin_teacher_id: tid }, 'mode=tables').status, 200, JSON.stringify(tid));
    assert.equal(run(st, { admin_logged_in: true }, 'mode=tables').status, 200, 'no teacher number at all');
  });

  await t.test('length bound and LIMIT are pushed into SQL', () => {
    const r = run(st, DIRECTOR, 'mode=export&table=neasin_passages&min=150&max=1500&limit=10');
    const q = r.sql.split('\n').find((l) => /neasin_passages/.test(l));
    assert.match(q, /LENGTH\(`content`\) BETWEEN \? AND \?/);
    assert.match(q, /LIMIT \d+/);
    assert.equal(JSON.parse(r.body).count <= 10, true);
  });
});

test('passages export: limit cap and flat memory', { skip: hasPhp ? false : 'no local php with pdo_sqlite' }, async (t) => {
  const st = site(6000, false);
  t.after(() => fs.rmSync(st.dir, { recursive: true, force: true }));

  await t.test('default limit is 3000', () => {
    const j = JSON.parse(run(st, DIRECTOR, 'mode=export&table=neasin_passages').body);
    assert.equal(j.count, 3000);
  });

  await t.test('limit is capped at 5000 and memory stays flat under a 16M limit', () => {
    const r = run(st, DIRECTOR, 'mode=export&table=neasin_passages&limit=20000', { memory: '16M' });
    assert.equal(r.status, 200, r.stderr);
    const j = JSON.parse(r.body);
    assert.equal(j.count, 5000);
    assert.equal(j.items.length, 5000);
    assert.ok(r.peakMB < 16, `peak ${r.peakMB} MB`);
  });
});
