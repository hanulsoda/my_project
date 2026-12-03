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
    errPx: 94, vErrPx: 41, hErrPx: 70, passed: true, attempts: 2, screen: { w: 1280, h: 720 }, sizeMode: 'fill', checkedAt: now - 1000, posture: null,
  });
  // extra fields (a picture, landmarks) are dropped, never stored
  const extra = validateCalibration({ ...ok, image: 'data:image/png;base64,AAAA', landmarks: [[1, 2]], screen: { w: 10, h: 10, raw: 'x' } }, now);
  assert.deepEqual(Object.keys(extra).sort(), ['attempts', 'checkedAt', 'errPx', 'hErrPx', 'passed', 'posture', 'screen', 'sizeMode', 'vErrPx']);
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

test('validateCalibration: posture is {faceW, cx, cy}, each 0 < v <= 1, rounded to 3 decimals; a bad posture drops only itself', () => {
  const now = Date.UTC(2026, 10, 29);
  const ok = { errPx: 90, vErrPx: 40, hErrPx: 70, passed: true, attempts: 1, screen: { w: 1280, h: 720 }, sizeMode: 'fill', checkedAt: now };
  assert.deepEqual(validateCalibration({ ...ok, posture: { faceW: 0.26449, cx: 0.5, cy: 1 } }, now).posture, { faceW: 0.264, cx: 0.5, cy: 1 });
  // extra fields (a landmark list, a picture) are dropped
  assert.deepEqual(Object.keys(validateCalibration({ ...ok, posture: { faceW: 0.3, cx: 0.5, cy: 0.5, landmarks: [[1, 2]], image: 'x' } }, now).posture), ['faceW', 'cx', 'cy']);
  const badPostures = [
    { faceW: 0, cx: 0.5, cy: 0.5 }, { faceW: 1.01, cx: 0.5, cy: 0.5 }, { faceW: -0.1, cx: 0.5, cy: 0.5 },
    { faceW: '0.3', cx: 0.5, cy: 0.5 }, { faceW: NaN, cx: 0.5, cy: 0.5 }, { faceW: Infinity, cx: 0.5, cy: 0.5 },
    { faceW: 0.3, cx: 0.5 }, { faceW: 0.3 }, {}, [], [0.3, 0.5, 0.5], 'x', 0.3, true, null,
    { faceW: 0.3, cx: 0.5, cy: 0.0004 }, // rounds to 0: not > 0
  ];
  for (const posture of badPostures) {
    const got = validateCalibration({ ...ok, posture }, now);
    assert.notEqual(got, null, `the calibration is kept: ${JSON.stringify(posture)}`);
    assert.equal(got.posture, null, JSON.stringify(posture));
    assert.equal(got.errPx, 90);
  }
  assert.equal(validateCalibration(ok, now).posture, null, 'no posture sent');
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
    assert.deepEqual(JSON.parse(row(passed)), { errPx: 112, vErrPx: 38, hErrPx: 80, passed: true, attempts: 2, screen: { w: 1280, h: 720 }, sizeMode: 'base', checkedAt: srv.clock.t - DAY, posture: null });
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
      vErrPx: 38, hErrPx: 80, attempts: 2, kind: 'new', level: null, passageId: 'el-new-snail', posture: null,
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

  await t.test('student: only its own child\'s latest, with only errPx/screen/sizeMode/posture/date', async () => {
    const student = await srv.ssoAs('student', '0123');
    const own = await profile(student, linked.id);
    assert.equal(own.status, 200);
    const body = await own.json();
    assert.deepEqual(Object.keys(body).sort(), ['checkedAt', 'errPx', 'posture', 'screen', 'sizeMode', 'stale']);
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
  // Children for the posture tests: one with a posture and a student link, one with an old row.
  const POS = { faceW: 0.264, cx: 0.5, cy: 0.5 };
  const kid = await mk(director, { code: 'S3', initials: 'PO', externalStudentId: '0789' });
  const oldKid = await mk(director, { code: 'S4', initials: 'OL', externalStudentId: '0790' });
  const rowOf = (id) => JSON.parse(srv.db.prepare('SELECT calibration_json FROM read_sessions WHERE id = ?').get(id).calibration_json);

  await t.test('valid posture is stored rounded to 3 decimals and returned by the profile', async () => {
    srv.clock.t += 1000;
    const good = await post(teacherA, childNone.id, upload({ calibration: cal({ posture: { faceW: 0.26449, cx: 0.5004, cy: 0.4996, extra: 1 } }) }));
    assert.deepEqual(rowOf(good).posture, POS);
    assert.deepEqual((await (await profile(teacherA, childNone.id)).json()).posture, POS);
    assert.deepEqual((await (await profile(director, childNone.id)).json()).posture, POS);
    assert.deepEqual((await (await profile(teacherA, childNone.id, `?session=${good}`)).json()).posture, POS);
  });

  await t.test('out-of-range, string, array or partial posture is dropped, the rest of the calibration is kept', async () => {
    for (const bad of [{ faceW: 2, cx: 0.5, cy: 0.5 }, { faceW: '0.3', cx: 0.5, cy: 0.5 }, [0.3, 0.5, 0.5], { faceW: 0.3, cx: 0.5 }, 'x']) {
      srv.clock.t += 1000;
      const id = await post(teacherA, childNone.id, upload({ calibration: cal({ errPx: 91, posture: bad }) }));
      const row = rowOf(id);
      assert.equal(row.posture, null, JSON.stringify(bad));
      assert.equal(row.errPx, 91);
      assert.equal(row.passed, true);
      const pr = await (await profile(teacherA, childNone.id, `?session=${id}`)).json();
      assert.equal(pr.posture, null);
      assert.equal(pr.errPx, 91);
    }
  });

  await t.test('calibration without posture still validates and the profile has posture null', async () => {
    srv.clock.t += 1000;
    const id = await post(teacherA, childNone.id, upload({ calibration: cal({ errPx: 92 }) }));
    assert.equal(rowOf(id).posture, null);
    const pr = await (await profile(teacherA, childNone.id)).json();
    assert.equal(pr.errPx, 92);
    assert.equal(pr.posture, null);
  });

  await t.test('student profile response has posture but still no sessionId, passageId or kind', async () => {
    await post(director, kid.id, upload({ calibration: cal({ errPx: 99, posture: { faceW: 0.3, cx: 0.45, cy: 0.55 } }) }));
    const sres = await profile(await srv.ssoAs('student', '0789'), kid.id);
    assert.equal(sres.status, 200);
    const sbody = await sres.json();
    assert.deepEqual(sbody.posture, { faceW: 0.3, cx: 0.45, cy: 0.55 });
    assert.deepEqual(Object.keys(sbody).sort(), ['checkedAt', 'errPx', 'posture', 'screen', 'sizeMode', 'stale']);
    assert.ok(!('sessionId' in sbody) && !('passageId' in sbody) && !('kind' in sbody));
  });

  await t.test('old rows (calibration_json without posture) are read without error', async () => {
    const oldJson = JSON.stringify({ errPx: 120, vErrPx: 50, hErrPx: null, passed: true, attempts: 1, screen: { w: 1280, h: 720 }, sizeMode: null, checkedAt: srv.clock.t });
    const oldId = await post(director, oldKid.id, upload());
    srv.db.prepare('UPDATE read_sessions SET calibration_json = ? WHERE id = ?').run(oldJson, oldId);
    const oldP = await profile(director, oldKid.id);
    assert.equal(oldP.status, 200);
    assert.equal((await oldP.json()).posture, null);
    const oldS = await profile(await srv.ssoAs('student', '0790'), oldKid.id);
    assert.equal(oldS.status, 200);
    assert.equal((await oldS.json()).posture, null);
    assert.equal((await call(srv, 'GET', `/api/children/${oldKid.id}/sessions`, director)).status, 200);
    assert.equal((await call(srv, 'GET', `/api/sessions/${oldId}`, director)).status, 200);
  });

  await t.test('CSV has no posture column', async () => {
    const text = Buffer.from(await (await call(srv, 'GET', '/api/children/export.csv', teacherA)).arrayBuffer()).toString('utf8');
    assert.doesNotMatch(text, /posture|faceW/i);
  });
});

// The reading aid (읽기 도움) sent with an upload: validated, stored, returned to staff only.
test('reading aid on uploads: validated, stored, staff-only', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  srv.clock.t = Date.UTC(2026, 10, 30, 3, 0, 0);
  const director = await srv.ssoAs('director', 'admin');
  const teacher = await srv.loginAs('teacher');
  const mk = async (cookie, body) => (await call(srv, 'POST', '/api/children', cookie, { gradeBand: 'elementary', consentDate: '2026-03-01', ...body })).json();
  const child = await mk(teacher, { code: 'AD', initials: 'AD' });
  const linked = await mk(director, { code: 'S1', initials: 'ST', externalStudentId: '0123' });
  const post = async (cookie, childId, body) => {
    const res = await call(srv, 'POST', `/api/children/${childId}/sessions`, cookie, body);
    assert.equal(res.status, 201);
    const out = await res.json();
    return { id: out.id, body: out };
  };
  const stored = (id) => srv.db.prepare('SELECT aid FROM read_sessions WHERE id = ?').get(id).aid;

  await t.test('teacher upload stores a valid aid and the session list/detail return it', async () => {
    const ids = {};
    for (const aid of ['none', 'chunks', 'pace', 'both']) {
      srv.clock.t += 1000;
      ids[aid] = (await post(teacher, child.id, upload({ aid }))).id;
      assert.equal(stored(ids[aid]), aid);
    }
    const list = await (await call(srv, 'GET', `/api/children/${child.id}/sessions`, teacher)).json();
    for (const aid of Object.keys(ids)) assert.equal(list.find((s) => s.id === ids[aid]).aid, aid);
    const one = await (await call(srv, 'GET', `/api/sessions/${ids.both}`, teacher)).json();
    assert.equal(one.aid, 'both');
    assert.equal((await (await call(srv, 'GET', `/api/sessions/${ids.pace}`, director)).json()).aid, 'pace');
  });

  await t.test('invalid aid values (x, 1, array, object, CHUNKS, empty, null) are stored as none', async () => {
    for (const bad of ['x', 1, ['chunks'], { aid: 'chunks' }, 'CHUNKS', ' chunks', '', null, true]) {
      srv.clock.t += 1000;
      const { id } = await post(teacher, child.id, upload({ aid: bad }));
      assert.equal(stored(id), 'none', JSON.stringify(bad));
      assert.equal((await (await call(srv, 'GET', `/api/sessions/${id}`, teacher)).json()).aid, 'none');
    }
  });

  await t.test('old rows with NULL aid (and uploads that send none) are treated as none', async () => {
    srv.clock.t += 1000;
    const { id } = await post(teacher, child.id, upload());
    assert.equal(stored(id), null, 'an upload without aid keeps the old behaviour: NULL');
    const one = await (await call(srv, 'GET', `/api/sessions/${id}`, teacher)).json();
    assert.equal(one.aid, 'none');
    const list = await (await call(srv, 'GET', `/api/children/${child.id}/sessions`, teacher)).json();
    assert.equal(list.find((s) => s.id === id).aid, 'none');
  });

  await t.test('student upload ignores aid and stores none', async () => {
    const student = await srv.ssoAs('student', '0123');
    for (const aid of ['chunks', 'both', undefined]) {
      srv.clock.t += 1000;
      const { id } = await post(student, linked.id, upload(aid === undefined ? {} : { aid }));
      assert.equal(stored(id), 'none', String(aid));
    }
  });

  await t.test('aid never appears in the student response or the CSV; the parent report names it once', async () => {
    const student = await srv.ssoAs('student', '0123');
    srv.clock.t += 1000;
    const { body } = await post(student, linked.id, upload({ aid: 'chunks' }));
    assert.deepEqual(Object.keys(body), ['id']);
    assert.doesNotMatch(JSON.stringify(body), /aid/);
    // The student-reachable GETs (calibration profile, passage suggestions) carry no aid either.
    for (const path of [`/api/children/${linked.id}/calibration-profile`, `/api/children/${linked.id}/passage-suggestions`]) {
      const text = await (await call(srv, 'GET', path, student)).text();
      assert.doesNotMatch(text, /"aid"/, path);
    }
    // A staff session with a real aid: the public report and the CSV are built field by field. The
    // report carries the aid as session.aid only (owner decision 2026-12-03: the report says so).
    srv.clock.t += 1000;
    const { id: aided } = await post(teacher, child.id, upload({ aid: 'chunks' }));
    const share = await (await call(srv, 'POST', `/api/sessions/${aided}/share`, teacher, {})).json();
    const reportRes = await call(srv, 'GET', `/api/report/${share.token}`, null);
    assert.equal(reportRes.status, 200);
    const reportText = await reportRes.text();
    assert.equal(JSON.parse(reportText).session.aid, 'chunks');
    assert.equal(reportText.match(/\baid\b|chunks/g).length, 2, 'only the "aid":"chunks" pair');
    const csvRes = await call(srv, 'GET', '/api/children/export.csv', teacher);
    assert.equal(csvRes.status, 200);
    assert.doesNotMatch(Buffer.from(await csvRes.arrayBuffer()).toString('utf8'), /\baid\b|chunks/);
    const trend = await (await call(srv, 'GET', `/api/children/${child.id}/trend`, teacher)).text();
    assert.doesNotMatch(trend, /"aid"/);
  });
});
