'use strict';
// Defects found in a read-through of the server (2026-12-04), each reproduced here first.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const sim = require('./gaze-sim');
const { startTestServer } = require('./helpers');
const { computeLineMetrics, WORK_BUDGET } = require('../server/line-metrics');
const { STUDENT_DAILY_UPLOADS } = require('../server/routes/sessions');

function call(srv, method, path, cookie, body, headers = {}) {
  return fetch(srv.url + path, {
    method,
    redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

// A simulated reading of an 8-line text; `order` is the lines read (a start below line 1 is 참고용).
function reading(order, seed, passageId = 'el-ref-sparrow') {
  const rng = sim.makeRng(seed);
  const normal = sim.makeNormal(rng);
  const L = sim.simLayout({ nLines: 8 });
  const plan = sim.planLines(L, order, rng, normal, { sy: 10 });
  const r = sim.renderPlan(plan, { offset: () => 0, seed });
  return { passageId, screen: { w: 1280, h: 800 }, words: L.words, samples: sim.nullTail(r) };
}
const ALL = [0, 1, 2, 3, 4, 5, 6, 7];

async function withChild(t, over = {}) {
  const srv = await startTestServer();
  t.after(srv.close);
  const staff = await srv.ssoAs('director', 'admin');
  const res = await call(srv, 'POST', '/api/children', staff, { code: 'S1', initials: 'KJ', gradeBand: 'elementary', consentDate: '2026-03-01', ...over });
  assert.equal(res.status, 201);
  const child = await res.json();
  const up = async (body, cookie = staff) => {
    srv.clock.advance(60_000);
    const r = await call(srv, 'POST', `/api/children/${child.id}/sessions`, cookie, body);
    assert.equal(r.status, 201);
    return r.json();
  };
  return { srv, staff, child, up };
}

// ---- 1. one upload could hold the whole server for many seconds ------------------------------
// pages x lines (one wide word each); `passes` short left-to-right passes on every page.
function flood(pages, linesPerPage, passes) {
  const words = [];
  const samples = [];
  let t = 0;
  for (let p = 0; p < pages; p++) {
    for (let l = 0; l < linesPerPage; l++) {
      const w = { i: words.length, line: p * linesPerPage + l, x: 100, y: 50 + l * 60, w: 1800, h: 40 };
      if (pages > 1) w.page = p;
      words.push(w);
    }
    for (let q = 0; q < passes; q++) {
      for (let f = 0; f < 3; f++) {
        const s = { x: 200 + f * 500, y: 70 + (q % linesPerPage) * 60 };
        for (const dt of [110, 10]) { samples.push(pages > 1 ? { t, ...s, page: p } : { t, ...s }); t += dt; }
      }
    }
  }
  return { words, samples, screen: { w: 2000, h: 100 + linesPerPage * 60 } };
}

test('analysis: an upload whose passes x lines is far beyond any real reading is not analysed', () => {
  assert.equal(WORK_BUDGET, 200000);
  // 200 lines x 3000 passes = 600,000 (a real long reading stays under about 30,000)
  const big = flood(1, 200, 3000);
  const m = computeLineMetrics(big.samples, big.words, big.screen);
  assert.deepEqual(m.issues, ['no-data']);
  assert.equal(m.reliable, false);
  assert.equal(m.quality, 0);
  assert.equal(m.totalLines, 200);
  assert.equal(m.linesRead, 0);

  // Just under the budget it is still analysed (and comes out 참고용 for its own reasons).
  const under = flood(1, 100, 1000);
  const mu = computeLineMetrics(under.samples, under.words, under.screen);
  assert.notDeepEqual(mu.issues, ['no-data']);
  assert.ok(mu.linesRead > 0);
});

test('analysis: the budget is shared by the pages of one upload', () => {
  // 40 pages x 50 lines x 400 passes: each page costs 20,000, so only the first 10 fit.
  const big = flood(40, 50, 400);
  assert.ok(big.samples.length <= 100000 && big.words.length <= 2000, 'a schema-valid upload');
  const m = computeLineMetrics(big.samples, big.words, big.screen);
  assert.equal(m.totalLines, 2000);
  assert.ok(m.linesRead <= 10 * 50, `lines read ${m.linesRead}`);
  assert.equal(m.reliable, false);
});

// ---- 2. the student day limit could be passed by uploads that overlap ---------------------------
test('student day limit: uploads whose bodies arrive together cannot store more than the limit', async (t) => {
  const { srv, child } = await withChild(t, { externalStudentId: '0123' });
  const student = await srv.ssoAs('student', '0123');
  const body = JSON.stringify(reading(ALL, 3));
  const port = new URL(srv.url).port;
  const N = STUDENT_DAILY_UPLOADS + 6;
  // Headers first (the limit is checked then), bodies a moment later.
  const statuses = await Promise.all(Array.from({ length: N }, () => new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: `/api/children/${child.id}/sessions`,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), cookie: student },
    }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.flushHeaders();
    setTimeout(() => req.end(body), 200);
  })));
  const stored = srv.db.prepare('SELECT COUNT(*) AS n FROM read_sessions WHERE child_id = ?').get(child.id).n;
  assert.equal(stored, STUDENT_DAILY_UPLOADS);
  assert.equal(statuses.filter((s) => s === 201).length, STUDENT_DAILY_UPLOADS);
  assert.equal(statuses.filter((s) => s === 429).length, 6);
});

// ---- 3. the public parent report carried figures of a 참고용 reading ----------------------------
test('parent report: a 참고용 reading sends no figures, in the session and in the trend', async (t) => {
  const { srv, staff, up } = await withChild(t);
  const good = await up(reading(ALL, 7));
  assert.equal(good.metrics.reliable, true);
  const weak = await up(reading([2, 3, 4, 5, 6, 7], 5));
  assert.equal(weak.metrics.reliable, false);
  assert.ok(weak.metrics.wpm > 0, 'the stored figure exists; it must not leave through the report');

  const share = await (await call(srv, 'POST', `/api/sessions/${weak.id}/share`, staff, {})).json();
  const rep = await (await fetch(`${srv.url}/api/report/${share.token}`)).json();
  const m = rep.session.metrics;
  assert.equal(m.reliable, false);
  for (const k of ['wpm', 'wordsRead', 'completed', 'durationSec', 'regressions', 'skippedLines', 'linesRead', 'driftPx']) {
    assert.equal(m[k], null, `session.metrics.${k}`);
  }
  assert.equal(m.totalLines, 8);
  assert.ok(m.quality > 0, 'quality stays: the page tells "참고용" from "측정 실패" by it');
  assert.deepEqual([m.lineDwellMs, m.longDwellLines], [[], []]);

  assert.equal(rep.trend.length, 2);
  const [first, second] = rep.trend;
  assert.equal(first.reliable, true);
  assert.ok(first.wpm > 0);
  assert.deepEqual({ reliable: second.reliable, wpm: second.wpm, regressions: second.regressions, skippedLines: second.skippedLines },
    { reliable: false, wpm: null, regressions: null, skippedLines: null });
  assert.ok(second.quality > 0);

  // A reliable reading is unchanged.
  const share2 = await (await call(srv, 'POST', `/api/sessions/${good.id}/share`, staff, {})).json();
  const rep2 = await (await fetch(`${srv.url}/api/report/${share2.token}`)).json();
  assert.ok(rep2.session.metrics.wpm > 0);
  assert.equal(rep2.session.metrics.linesRead, 8);
});

test('parent report: a reading with nothing read still says so (wordsRead 0), so the page shows "측정 실패"', async (t) => {
  const { srv, staff, up } = await withChild(t);
  const words = reading(ALL, 3).words;
  const none = await up({ passageId: 'el-ref-sparrow', screen: { w: 1280, h: 800 }, words, samples: [{ t: 0, x: null, y: null }, { t: 20, x: null, y: null }] });
  const share = await (await call(srv, 'POST', `/api/sessions/${none.id}/share`, staff, {})).json();
  const rep = await (await fetch(`${srv.url}/api/report/${share.token}`)).json();
  assert.equal(rep.session.metrics.wordsRead, 0);
  assert.equal(rep.session.metrics.quality, 0);
});

// ---- 4. the children list showed a pace-band reading's speed as the child's own -------------------
test('children list: the latest reading carries its aid, and no speed when a pace band set it', async (t) => {
  const { srv, staff, up } = await withChild(t);
  await up(reading(ALL, 3));
  let [row] = await (await call(srv, 'GET', '/api/children', staff)).json();
  assert.ok(row.latest.metrics.wpm > 0);
  assert.equal(row.latest.aid, 'none');

  for (const aid of ['pace', 'both']) {
    const paced = await up({ ...reading(ALL, 3), aid });
    assert.ok(paced.metrics.wpm > 0);
    [row] = await (await call(srv, 'GET', '/api/children', staff)).json();
    assert.equal(row.latest.aid, aid);
    assert.equal(row.latest.metrics.wpm, null, aid);
    assert.equal(row.latest.metrics.linesRead, 8, 'the other figures stay');
  }
  await up({ ...reading(ALL, 3), aid: 'chunks' });
  [row] = await (await call(srv, 'GET', '/api/children', staff)).json();
  assert.equal(row.latest.aid, 'chunks');
  assert.ok(row.latest.metrics.wpm > 0, 'chunk marks do not set the speed');
});

// ---- 5. the trend mixed two reference passages after a grade-band change ---------------------------
test('trend: only readings of one reference passage are put side by side', async (t) => {
  const { srv, staff, child, up } = await withChild(t);
  const a1 = await up(reading(ALL, 3));
  await up(reading(ALL, 4));
  assert.equal((await call(srv, 'PATCH', `/api/children/${child.id}`, staff, { gradeBand: 'middle' })).status, 200);
  const b1 = await up(reading(ALL, 5, 'mid-ref-library'));

  // Staff trend: the passage of the latest reference reading.
  let trend = await (await call(srv, 'GET', `/api/children/${child.id}/trend`, staff)).json();
  assert.equal(trend.length, 1);
  await up(reading(ALL, 6, 'mid-ref-library'));
  trend = await (await call(srv, 'GET', `/api/children/${child.id}/trend`, staff)).json();
  assert.equal(trend.length, 2);

  // Parent report: the passage of the reading the report is about.
  const reportOf = async (id) => {
    const share = await (await call(srv, 'POST', `/api/sessions/${id}/share`, staff, {})).json();
    return (await fetch(`${srv.url}/api/report/${share.token}`)).json();
  };
  const oldRep = await reportOf(a1.id);
  assert.equal(oldRep.trend.length, 2, 'the two elementary readings');
  assert.ok(oldRep.trend.some((p) => p.startedAt === oldRep.session.startedAt));
  const newRep = await reportOf(b1.id);
  assert.equal(newRep.trend.length, 2, 'the two middle readings');
  assert.ok(newRep.trend.some((p) => p.startedAt === newRep.session.startedAt));
});

// ---- 6. upload validation let junk screens and empty word boxes in ---------------------------------
test('upload validation: screen size is bounded and word boxes have a size', async (t) => {
  const { srv, staff, child } = await withChild(t);
  const ok = reading(ALL, 3);
  const post = (body) => call(srv, 'POST', `/api/children/${child.id}/sessions`, staff, body);
  for (const screen of [{ w: 0.5, h: 800 }, { w: 1280, h: 1e300 }, { w: 20001, h: 800 }, { w: 1280, h: 0.9 }]) {
    const res = await post({ ...ok, screen });
    assert.equal(res.status, 400, JSON.stringify(screen));
    assert.match((await res.json()).error, /screen/);
  }
  for (const size of [{ w: 0 }, { h: 0 }, { w: -5 }, { h: -1 }]) {
    const words = ok.words.map((w, k) => (k === 3 ? { ...w, ...size } : w));
    const res = await post({ ...ok, words });
    assert.equal(res.status, 400, JSON.stringify(size));
    assert.match((await res.json()).error, /words\[3\]/);
  }
  assert.equal((await post({ ...ok, screen: { w: 20000, h: 1 } })).status, 400, 'the words no longer fit that screen');
  assert.equal((await post(ok)).status, 201);
});

// ---- 7. a client's mistake was answered 500 and logged as a server fault ----------------------------
test('errors: a request the client got wrong is answered 4xx and not logged as a server fault', async (t) => {
  const { srv, staff, child } = await withChild(t);
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a);
  t.after(() => { console.error = orig; });
  const post = (headers) => call(srv, 'POST', `/api/children/${child.id}/sessions`, staff, '{}', headers);
  assert.equal((await post({ 'content-type': 'application/json; charset=euc-kr' })).status, 415);
  assert.equal((await post({ 'content-encoding': 'compress' })).status, 415);
  const bad = await post({ 'content-type': 'application/json; charset=euc-kr' });
  assert.deepEqual(await bad.json(), { error: 'bad request' });
  assert.equal(logged.length, 0);
});

// ---- 8. the children CSV file was named with the UTC date ------------------------------------------------------------
test('children CSV: the file name carries the Korean date, like the backup file', async (t) => {
  const { srv, staff, child } = await withChild(t);
  srv.clock.t = Date.UTC(2026, 11, 3, 23, 30); // 2026-12-04 08:30 in Korea
  assert.equal((await call(srv, 'POST', `/api/children/${child.id}/sessions`, staff, reading(ALL, 7))).status, 201);
  const res = await call(srv, 'GET', '/api/children/export.csv', staff);
  assert.match(res.headers.get('content-disposition'), /children-20261204\.csv/);
  // The time column stays an unambiguous UTC instant.
  assert.match((await res.text()).split('\r\n')[1], /,2026-12-03T23:30:00\.000Z,/);
});

// ---- 9. "다시 저장" after a lost answer stored the same reading twice -------------------------------
test('upload key: the same reading sent again is stored once and answered with the first id', async (t) => {
  const { srv, staff, child } = await withChild(t, { externalStudentId: '0123' });
  const student = await srv.ssoAs('student', '0123');
  const count = () => srv.db.prepare('SELECT COUNT(*) AS n FROM read_sessions WHERE child_id = ?').get(child.id).n;
  const post = (body, cookie) => call(srv, 'POST', `/api/children/${child.id}/sessions`, cookie, body);
  const key = '3f2b8c1e-7d44-4a0b-9c55-0123456789ab';
  const body = { ...reading(ALL, 3), uploadId: key };

  const first = await post(body, student);
  assert.equal(first.status, 201);
  const { id } = await first.json();
  srv.clock.advance(5000);
  const again = await post(body, student);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { id }, 'a student still gets the id only');
  assert.equal(count(), 1);

  // Staff get the stored figures back, as on the first answer.
  const staffAgain = await post(body, staff);
  assert.equal(staffAgain.status, 200);
  const sb = await staffAgain.json();
  assert.equal(sb.id, id);
  assert.equal(sb.metrics.reliable, true);
  assert.equal(count(), 1);

  // Another key, or none (an older page), is a new reading.
  assert.equal((await post({ ...body, uploadId: '00000000-0000-4000-8000-000000000001' }, staff)).status, 201);
  assert.equal((await post(reading(ALL, 3), staff)).status, 201);
  assert.equal((await post(reading(ALL, 3), staff)).status, 201);
  assert.equal(count(), 4);

  // The key belongs to one child: the same key for another child is that child's own reading.
  const other = await (await call(srv, 'POST', '/api/children', staff, { code: 'S2', initials: 'LS', gradeBand: 'elementary', consentDate: '2026-03-01' })).json();
  assert.equal((await call(srv, 'POST', `/api/children/${other.id}/sessions`, staff, body)).status, 201);

  for (const bad of ['', 'x', 42, null, 'a'.repeat(37), '3f2b8c1e-7d44-4a0b-9c55-0123456789a!']) {
    const res = await post({ ...reading(ALL, 3), uploadId: bad }, staff);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.match((await res.json()).error, /uploadId/);
  }
});

// ① left open on 2026-12-04: the owner's own change to the consent date or the student link left no trace.
test('a consent date or a student link changed by anyone is in the audit log', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const teacher = await srv.ssoAs('teacher', '2', '0457');
  const made = await call(srv, 'POST', '/api/children', teacher, { code: 'A1', initials: 'KJ', gradeBand: 'elementary', consentDate: '2026-03-01' });
  assert.equal(made.status, 201);
  const { id } = await made.json();
  const me = srv.db.prepare("SELECT id FROM users WHERE external_id = 'teacher:2'").get().id;
  const patch = async (body) => assert.equal((await call(srv, 'PATCH', `/api/children/${id}`, teacher, body)).status, 200, JSON.stringify(body));
  const rows = (action) => srv.db.prepare('SELECT actor_user_id, target, detail FROM audit_log WHERE action = ? ORDER BY id').all(action).map((r) => ({ ...r }));

  await patch({ note: 'x' });
  await patch({ consentDate: '2026-03-01' }); // the same date again: nothing changed
  assert.deepEqual(rows('child.consent'), []);
  await patch({ consentDate: '2026-04-02' });
  await patch({ consentDate: null });
  await patch({ consentDate: '2026-05-06' });
  assert.deepEqual(rows('child.consent'), [
    { actor_user_id: me, target: `child:${id}`, detail: 'from=2026-03-01 to=2026-04-02' },
    { actor_user_id: me, target: `child:${id}`, detail: 'from=2026-04-02 to=none' },
    { actor_user_id: me, target: `child:${id}`, detail: 'from=none to=2026-05-06' },
  ]);

  // The link: what happened, never the student number itself.
  await patch({ externalStudentId: null }); // was not linked: nothing changed
  assert.deepEqual(rows('child.link'), []);
  await patch({ externalStudentId: '0457' });
  await patch({ externalStudentId: '0457' });
  await patch({ externalStudentId: null });
  assert.deepEqual(rows('child.link'), [
    { actor_user_id: me, target: `child:${id}`, detail: 'set' },
    { actor_user_id: me, target: `child:${id}`, detail: 'cleared' },
  ]);
  const director = await srv.ssoAs('director', 'admin');
  assert.equal((await call(srv, 'PATCH', `/api/children/${id}`, director, { externalStudentId: '0457' })).status, 200);
  assert.equal((await call(srv, 'PATCH', `/api/children/${id}`, director, { externalStudentId: '0999' })).status, 200);
  assert.deepEqual(rows('child.link').slice(2).map((r) => r.detail), ['set', 'changed']);
  assert.ok(!srv.db.prepare("SELECT 1 FROM audit_log WHERE detail LIKE '%0457%' OR detail LIKE '%0999%'").get());

  const { ACTION_LABEL } = require('../public/js/teacher-view.js');
  assert.equal(ACTION_LABEL['child.consent'], '보호자 동의일 바꿈');
  assert.equal(ACTION_LABEL['child.link'], '학생 연결 바꿈');
});
