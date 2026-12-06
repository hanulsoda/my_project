'use strict';
// Defects found in a security read-through of the server (2026-12-06), each reproduced here first.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { startTestServer } = require('./helpers');
const { createLoginLimiter } = require('../server/login-limiter');
const { makeDownloadCopy } = require('../server/backup');

function call(srv, method, p, cookie, body, headers = {}) {
  return fetch(srv.url + p, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// ---- 1. a teacher could push a change out of the director's last 500 audit rows ---------------------
test('audit: older rows are reachable with a cursor, so 500 newer rows cannot hide a change', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const director = await srv.ssoAs('director', 'admin');
  const teacher = await srv.ssoAs('teacher', '2', '0457');
  const made = await (await call(srv, 'POST', '/api/children', teacher, { code: 'A1', initials: 'KJ', gradeBand: 'elementary', consentDate: '2026-03-01' })).json();
  assert.equal((await call(srv, 'PATCH', `/api/children/${made.id}`, teacher, { consentDate: null })).status, 200);
  const flood = srv.db.prepare("INSERT INTO audit_log (at, actor_user_id, action, target) VALUES (?, 1, 'share.create', 'session:1')");
  for (let i = 0; i < 520; i++) flood.run(srv.clock.t + i);

  const first = await (await call(srv, 'GET', '/api/admin/audit?limit=500', director)).json();
  assert.equal(first.length, 500);
  assert.ok(!first.some((r) => r.action === 'child.consent'), 'pushed out of the first page, as reported');
  const next = await (await call(srv, 'GET', `/api/admin/audit?limit=500&before=${first[first.length - 1].id}`, director)).json();
  assert.ok(next.some((r) => r.action === 'child.consent'), 'the cursor reaches it');
  assert.ok(next.every((r) => r.id < first[first.length - 1].id));
  for (const bad of ['0', '-1', 'x', '1.5', '1e3', '']) {
    assert.equal((await call(srv, 'GET', `/api/admin/audit?before=${bad}`, director)).status, 400, JSON.stringify(bad));
  }
});

// ---- 2. a page on a sibling subdomain (same site) could post body-less requests with the cookie ----
test('state changes from another origin of the same site are refused', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const director = await srv.ssoAs('director', 'admin');
  const me = async () => (await call(srv, 'GET', '/api/me', director)).status;
  for (const site of ['same-site', 'cross-site']) {
    const r = await call(srv, 'POST', '/api/logout', director, undefined, { 'sec-fetch-site': site });
    assert.equal(r.status, 403, site);
    assert.equal(await me(), 200, `${site}: the session is still there`);
  }
  // Where the browser says same-origin or none (typed address), and for clients that send nothing.
  assert.equal((await call(srv, 'GET', '/api/me', director, undefined, { 'sec-fetch-site': 'cross-site' })).status, 200, 'reads are not state changes');
  assert.equal((await call(srv, 'POST', '/api/logout', director, undefined, { 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal(await me(), 401);
  const again = await srv.ssoAs('director', 'admin');
  assert.equal((await call(srv, 'POST', '/api/logout', again)).status, 200, 'no header: allowed');
});

// ---- 3. the download copy still held password hashes ------------------------------------------------
test('backup download copy: no password hash is left in it', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  srv.db.prepare("INSERT INTO users (email, pw_hash, role, created_at) VALUES ('x@example.test', 'scrypt$aa$bb', 'admin', 1)").run();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const { dir, file } = await makeDownloadCopy(srv.db, tmp);
  const copy = new Database(file, { readonly: true });
  t.after(() => { copy.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const hashes = copy.prepare('SELECT pw_hash FROM users').all().map((r) => r.pw_hash);
  assert.ok(hashes.length >= 1);
  assert.ok(hashes.every((h) => !h.startsWith('scrypt$')), hashes.join(','));
  assert.equal(srv.db.prepare("SELECT pw_hash FROM users WHERE email = 'x@example.test'").get().pw_hash, 'scrypt$aa$bb', 'the live database is untouched');
});

// ---- 4. junk logins pushed a blocked key out of the limiter -----------------------------------------
test('login limiter: a full table drops the keys that are not blocked, never one that is', () => {
  let t = 0;
  const lim = createLoginLimiter({ now: () => t, max: 3, windowMs: 60_000, cap: 5 });
  for (let i = 0; i < 3; i++) lim.recordFailure('victim');
  assert.equal(lim.check('victim').blocked, true);
  for (let i = 0; i < 50; i++) { t += 1; lim.recordFailure(`junk${i}`); }
  assert.equal(lim.check('victim').blocked, true, 'still blocked after the flood');
  assert.ok(lim.size() <= 5);
  // Only blocked keys left and no room: the newcomer is not recorded, the table does not grow.
  const full = createLoginLimiter({ now: () => t, max: 1, windowMs: 60_000, cap: 2 });
  full.recordFailure('a'); full.recordFailure('b'); full.recordFailure('c');
  assert.equal(full.size(), 2);
  assert.equal(full.check('a').blocked, true);
  assert.equal(full.check('b').blocked, true);
});

// ---- 5. the public report showed the whole initials field ---------------------------------------------
test('public report: only the first characters of the initials leave the server', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const staff = await srv.ssoAs('director', 'admin');
  const child = await (await call(srv, 'POST', '/api/children', staff, { code: 'N1', initials: 'Kim Min-jun (Mr. Park class 3)', gradeBand: 'elementary', consentDate: '2026-03-01' })).json();
  const words = Array.from({ length: 5 }, (_, k) => ({ i: k, line: 0, x: 100 + k * 110, y: 100, w: 100, h: 30 }));
  const samples = words.flatMap((w, k) => Array.from({ length: 25 }, (_, e) => ({ t: (k * 25 + e) * 10, x: w.x + 50, y: w.y + 15 })));
  const up = await call(srv, 'POST', `/api/children/${child.id}/sessions`, staff, { passageId: 'el-ref-sparrow', screen: { w: 1280, h: 720 }, words, samples });
  assert.equal(up.status, 201);
  const share = await (await call(srv, 'POST', `/api/sessions/${(await up.json()).id}/share`, staff, {})).json();
  const rep = await (await fetch(`${srv.url}/api/report/${share.token}`)).json();
  assert.equal(rep.child.initials, 'Kim');
  assert.ok(!JSON.stringify(rep).includes('Park'));
  const kr = await (await call(srv, 'PATCH', `/api/children/${child.id}`, staff, { initials: '김민준' })).json();
  assert.equal(kr.initials, '김민준');
  const rep2 = await (await fetch(`${srv.url}/api/report/${share.token}`)).json();
  assert.equal(rep2.child.initials, '김민준', 'a real set of initials is shown whole');
});

// ---- 6. a second, junk `sid` cookie locked the real owner out -----------------------------------------
test('a planted duplicate sid cookie in front of the real one does not log the user out', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const staff = await srv.ssoAs('director', 'admin');
  const child = await (await call(srv, 'POST', '/api/children', staff, { code: 'D1', initials: 'DK', gradeBand: 'elementary', consentDate: '2026-03-01', externalStudentId: '0789' })).json();
  assert.ok(child.id);
  const student = await srv.ssoAs('student', '0789');
  assert.equal((await call(srv, 'GET', '/api/children', staff)).status, 200);
  assert.equal((await call(srv, 'GET', '/api/children', `sid=junk; ${staff}`)).status, 200, 'staff: junk first');
  assert.equal((await call(srv, 'GET', '/api/children', `${staff}; sid=junk`)).status, 200, 'staff: junk last');
  assert.equal((await call(srv, 'GET', '/api/children', `sid=junk; ${student}`)).status, 403, 'student: still recognised');
  assert.equal((await call(srv, 'GET', '/api/children', 'sid=junk; sid=junk2')).status, 401, 'no valid cookie stays refused');
  // Logout with a duplicate pair must end the real session too.
  assert.equal((await call(srv, 'POST', '/api/logout', `sid=junk; ${staff}`)).status, 200);
  assert.equal((await call(srv, 'GET', '/api/children', staff)).status, 401, 'the real session is gone');
});
