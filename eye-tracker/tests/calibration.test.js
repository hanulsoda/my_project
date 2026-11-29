'use strict';
// 보정 확인 results on the server: stored with the upload (numbers only, junk ignored), returned to
// the owner teacher / director, numeric CSV columns, never in the parent report or the trend, and
// GET /api/children/:id/calibration-profile (latest PASSED check) with its authorization matrix.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers');
const { validateCalibration } = require('../server/routes/sessions');

function call(srv, method, path, cookie, body) {
  return fetch(srv.url + path, {
    method,
    redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const WORDS = Array.from({ length: 5 }, (_, k) => ({ i: k, line: 0, x: 100 + k * 110, y: 100, w: 100, h: 30 }));
const SAMPLES = WORDS.flatMap((w, k) => Array.from({ length: 25 }, (_, j) => ({ t: k * 250 + j * 10, x: w.x + 50, y: w.y + 15 })));
const upload = (over = {}) => ({ passageId: 'el-ref-sparrow', screen: { w: 1280, h: 720 }, words: WORDS, samples: SAMPLES, ...over });
const DAY = 86400000;

test('validateCalibration: keeps only known numeric fields; anything malformed -> null', () => {
  const now = Date.UTC(2026, 10, 29);
  const ok = { errPx: 93.6, vErrPx: 41.2, hErrPx: 70, passed: true, attempts: 2, screen: { w: 1280.4, h: 720 }, sizeMode: 'fill', checkedAt: now - 1000 };
  assert.deepEqual(validateCalibration(ok, now), {
    errPx: 94, vErrPx: 41, hErrPx: 70, passed: true, attempts: 2, screen: { w: 1280, h: 720 }, sizeMode: 'fill', checkedAt: now - 1000,
  });
  // extra fields (a picture, landmarks) are dropped, never stored
  const extra = validateCalibration({ ...ok, image: 'data:image/png;base64,AAAA', landmarks: [[1, 2]], screen: { w: 10, h: 10, raw: 'x' } }, now);
  assert.deepEqual(Object.keys(extra).sort(), ['attempts', 'checkedAt', 'errPx', 'hErrPx', 'passed', 'screen', 'sizeMode', 'vErrPx']);
  assert.deepEqual(Object.keys(extra.screen), ['w', 'h']);
  // the client clock is not trusted far off: server time instead
  assert.equal(validateCalibration({ ...ok, checkedAt: now - 2 * DAY }, now).checkedAt, now);
  assert.equal(validateCalibration({ ...ok, checkedAt: 'yesterday' }, now).checkedAt, now);
  assert.equal(validateCalibration({ ...ok, hErrPx: undefined, sizeMode: undefined }, now).hErrPx, null);
  const bad = [
    null, 'x', [], {},
    { ...ok, errPx: -1 }, { ...ok, errPx: 2001 }, { ...ok, errPx: '90' }, { ...ok, errPx: NaN },
    { ...ok, vErrPx: undefined }, { ...ok, hErrPx: 5000 },
    { ...ok, passed: 'true' }, { ...ok, passed: 1 },
    { ...ok, attempts: 0 }, { ...ok, attempts: 10 }, { ...ok, attempts: 1.5 },
    { ...ok, screen: null }, { ...ok, screen: { w: 0, h: 720 } }, { ...ok, screen: { w: 1280, h: 1e9 } },
    { ...ok, sizeMode: 'huge' },
  ];
  for (const b of bad) assert.equal(validateCalibration(b, now), null, JSON.stringify(b));
});

test('calibration on sessions, CSV, report and the calibration profile', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  srv.clock.t = Date.UTC(2026, 10, 29, 3, 0, 0);
  const director = await srv.ssoAs('director', 'admin');
  const teacherA = await srv.loginAs('teacher');
  const teacherB = await srv.loginAs('teacher');
  const mk = async (cookie, body) => (await call(srv, 'POST', '/api/children', cookie, { gradeBand: 'elementary', consentDate: '2026-03-01', ...body })).json();
  const childA = await mk(teacherA, { code: 'CA', initials: 'KJ' });
  const childNone = await mk(teacherA, { code: 'CN', initials: 'NN' });
  const childB = await mk(teacherB, { code: 'CB', initials: 'LS' });
  // Students are linked by the director (a teacher may link only its launch student number).
  const linked = await mk(director, { code: 'S1', initials: 'ST', externalStudentId: '0123' });
  const linkedOther = await mk(director, { code: 'S2', initials: 'SO', externalStudentId: '0456' });

  const cal = (over = {}) => ({ errPx: 96, vErrPx: 38, hErrPx: 80, passed: true, attempts: 1, screen: { w: 1280, h: 720 }, sizeMode: 'fill', checkedAt: srv.clock.t, ...over });
  const post = async (cookie, childId, body) => {
    const res = await call(srv, 'POST', `/api/children/${childId}/sessions`, cookie, body);
    assert.equal(res.status, 201);
    return (await res.json()).id;
  };

  // childA: an old passed check (100 days ago), then a newer passed one, then a newest FAILED one.
  srv.clock.t -= 100 * DAY;
  const oldPassed = await post(teacherA, childA.id, upload({ calibration: cal({ errPx: 150, checkedAt: srv.clock.t }) }));
  srv.clock.t += 99 * DAY;
  const passed = await post(teacherA, childA.id, upload({ passageId: 'el-new-snail', calibration: cal({ errPx: 112, attempts: 2, sizeMode: 'base', checkedAt: srv.clock.t }) }));
  srv.clock.t += DAY;
  const failed = await post(teacherA, childA.id, upload({ calibration: cal({ errPx: 160, vErrPx: 120, passed: false, attempts: 3 }) }));
  const plain = await post(teacherA, childA.id, upload());
  const junk = await post(teacherA, childA.id, upload({ calibration: { errPx: 'lots', passed: true, image: 'x' } }));
  const linkedSession = await post(director, linked.id, upload({ calibration: cal({ errPx: 101 }) }));
  await post(director, linkedOther.id, upload({ calibration: cal({ errPx: 133 }) }));
  await post(teacherB, childB.id, upload({ calibration: cal({ errPx: 77 }) }));

  await t.test('stored as numbers only; a session without (or with junk) calibration stores NULL', () => {
    const row = (id) => srv.db.prepare('SELECT calibration_json FROM read_sessions WHERE id = ?').get(id).calibration_json;
    assert.deepEqual(JSON.parse(row(passed)), { errPx: 112, vErrPx: 38, hErrPx: 80, passed: true, attempts: 2, screen: { w: 1280, h: 720 }, sizeMode: 'base', checkedAt: srv.clock.t - DAY });
    assert.equal(row(plain), null);
    assert.equal(row(junk), null, 'junk is ignored and the reading is still stored');
  });

  await t.test('returned to the owner teacher in the list and the session; the director sees it too', async () => {
    const list = await (await call(srv, 'GET', `/api/children/${childA.id}/sessions`, teacherA)).json();
    const by = Object.fromEntries(list.map((s) => [s.id, s.calibration]));
    assert.equal(by[failed].passed, false);
    assert.equal(by[plain], null);
    const one = await (await call(srv, 'GET', `/api/sessions/${passed}`, teacherA)).json();
    assert.equal(one.calibration.errPx, 112);
    const viaDirector = await (await call(srv, 'GET', `/api/sessions/${passed}`, director)).json();
    assert.equal(viaDirector.calibration.errPx, 112);
    assert.equal((await call(srv, 'GET', `/api/sessions/${passed}`, teacherB)).status, 404);
  });

  await t.test('CSV: the latest check as numeric columns only', async () => {
    const text = Buffer.from(await (await call(srv, 'GET', '/api/children/export.csv', teacherA)).arrayBuffer()).toString('utf8').slice(1);
    const lines = text.trim().split('\r\n').map((l) => l.split(','));
    const head = lines[0];
    const row = lines.find((l) => l[0] === 'CA');
    const col = (name) => row[head.indexOf(name)];
    assert.deepEqual(['calibErrPx', 'calibVErrPx', 'calibPassed', 'calibAttempts'].map(col), ['160', '120', '0', '3']);
    const none = lines.find((l) => l[0] === 'CN');
    assert.deepEqual(head.slice(-4).map((n) => none[head.indexOf(n)]), ['', '', '', '']);
    assert.doesNotMatch(text, /sizeMode|screen|checkedAt|fill|base/);
  });

  await t.test('never in the public parent report nor the trend', async () => {
    const share = await (await call(srv, 'POST', `/api/sessions/${passed}/share`, teacherA, {})).json();
    const text = await (await call(srv, 'GET', `/api/report/${share.token}`, null)).text();
    assert.doesNotMatch(text, /calibration|errPx|vErrPx|attempts|112/);
    const trend = await (await call(srv, 'GET', `/api/children/${childA.id}/trend`, teacherA)).text();
    assert.doesNotMatch(trend, /calibration|errPx/);
  });

  const profile = (cookie, childId, qs = '') => call(srv, 'GET', `/api/children/${childId}/calibration-profile${qs}`, cookie);

  await t.test('profile: the latest PASSED check (a newer failed one is skipped) with the passage prefs', async () => {
    const res = await profile(teacherA, childA.id);
    assert.equal(res.status, 200);
    const p = await res.json();
    assert.deepEqual(p, {
      sessionId: passed, errPx: 112, screen: { w: 1280, h: 720 }, sizeMode: 'base', checkedAt: srv.clock.t - DAY, stale: false,
      vErrPx: 38, hErrPx: 80, attempts: 2, kind: 'new', level: null, passageId: 'el-new-snail',
    });
  });

  await t.test('profile by session: a passed one (older than 90 days is labelled stale); failed or plain ones are 404', async () => {
    const old = await (await profile(teacherA, childA.id, `?session=${oldPassed}`)).json();
    assert.equal(old.errPx, 150);
    assert.equal(old.stale, true);
    assert.equal(old.kind, 'reference');
    for (const id of [failed, plain, junk, 'abc', linkedSession]) assert.equal((await profile(teacherA, childA.id, `?session=${id}`)).status, 404, String(id));
  });

  await t.test('profile: no passed check -> 404; no login -> 401', async () => {
    assert.equal((await profile(teacherA, childNone.id)).status, 404);
    assert.equal((await profile(null, childA.id)).status, 401);
  });

  await t.test('authorization: teacher B cannot read teacher A\'s child; the director can', async () => {
    const res = await profile(teacherB, childA.id);
    assert.equal(res.status, 404);
    assert.deepEqual(Object.keys(await res.json()), ['error']);
    assert.equal((await profile(teacherB, childA.id, `?session=${passed}`)).status, 404);
    assert.equal((await profile(teacherA, childB.id)).status, 404);
    assert.equal((await profile(director, childA.id)).status, 200);
  });

  await t.test('student: only its own child\'s latest, with only errPx/screen/sizeMode/date', async () => {
    const student = await srv.ssoAs('student', '0123');
    const own = await profile(student, linked.id);
    assert.equal(own.status, 200);
    const body = await own.json();
    assert.deepEqual(Object.keys(body).sort(), ['checkedAt', 'errPx', 'screen', 'sizeMode', 'stale']);
    assert.equal(body.errPx, 101);
    for (const [path, ok] of [
      [`/api/children/${linkedOther.id}/calibration-profile`, false],
      [`/api/children/${childA.id}/calibration-profile`, false],
      [`/api/children/${linked.id}/calibration-profile?session=${linkedSession}`, false],
      ['/api/children/999999/calibration-profile', false],
    ]) {
      const res = await call(srv, 'GET', path, student);
      assert.equal(ok, false);
      assert.ok([403, 404].includes(res.status), `${path}: ${res.status}`);
      const text = await res.text();
      assert.deepEqual(Object.keys(JSON.parse(text)), ['error']);
      assert.doesNotMatch(text, /errPx|133|112/);
    }
    // The new allow-list entry opens nothing else: writes and the session list stay closed.
    for (const [method, path] of [
      ['POST', `/api/children/${linked.id}/calibration-profile`],
      ['DELETE', `/api/children/${linked.id}/calibration-profile`],
      ['GET', `/api/children/${linked.id}/calibration-profile/x`],
      ['GET', `/api/children/${linked.id}/sessions`],
      ['GET', `/api/sessions/${linkedSession}`],
      ['GET', `/api/children/${linked.id}`],
    ]) {
      const res = await call(srv, method, path, student, method === 'POST' ? {} : undefined);
      assert.ok([403, 404].includes(res.status), `${method} ${path}: ${res.status}`);
    }
  });

  await t.test('a student upload stores its check too, and still answers with the id only', async () => {
    const student = await srv.ssoAs('student', '0123');
    const res = await call(srv, 'POST', `/api/children/${linked.id}/sessions`, student, upload({ calibration: cal({ errPx: 88 }) }));
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), ['id']);
    assert.equal(JSON.parse(srv.db.prepare('SELECT calibration_json FROM read_sessions WHERE id = ?').get(body.id).calibration_json).errPx, 88);
    assert.equal((await (await profile(student, linked.id)).json()).errPx, 88, 'most recent first');
  });
});
