'use strict';
// GET /api/children/:id/coach: teacher/director only, own children only, never reachable by a
// student session or the public, and its text never appears in the parent report or the CSV.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers');
const { TRAININGS } = require('../server/coach-trainings');

function call(srv, method, path, cookie, body) {
  return fetch(srv.url + path, {
    method,
    redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const DAY = 86400000;
// A reliable line-level record; `regressions` is high in every one of them.
const reliable = (over = {}) => ({
  reliable: true, completed: true, linesRead: 10, totalLines: 10, regressions: 6, skippedLines: 0,
  longDwellLines: [], wpm: 100, ...over,
});

test('GET /api/children/:id/coach', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  srv.clock.t = Date.UTC(2026, 10, 30, 3, 0, 0);
  const director = await srv.ssoAs('director', 'admin');
  const teacherA = await srv.loginAs('teacher');
  const teacherB = await srv.loginAs('teacher');
  const mk = async (cookie, body) => (await call(srv, 'POST', '/api/children', cookie, { gradeBand: 'elementary', consentDate: '2026-03-01', ...body })).json();
  const childA = await mk(teacherA, { code: 'CA', initials: 'KJ' });
  const childNew = await mk(teacherA, { code: 'CN', initials: 'NN' });
  const childOld = await mk(teacherA, { code: 'CO', initials: 'OO' });
  const linked = await mk(director, { code: 'S1', initials: 'ST', externalStudentId: '0123' });

  const insert = srv.db.prepare(
    `INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json)
     VALUES (?, 'el-ref-sparrow', ?, ?, 1280, 720, '[]', '[]', ?)`,
  );
  const put = (childId, k, metrics, kind = 'reference') => Number(insert.run(childId, kind, srv.clock.t - (10 - k) * DAY, JSON.stringify(metrics)).lastInsertRowid);
  const sessionsA = [0, 1, 2].map((k) => put(childA.id, k, reliable()));
  for (const k of [0, 1, 2]) put(linked.id, k, reliable());
  const coach = (cookie, childId) => call(srv, 'GET', `/api/children/${childId}/coach`, cookie);

  await t.test('teacher gets the coach for their own child', async () => {
    const res = await coach(teacherA, childA.id);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ['aidEffect', 'aided', 'comparable', 'excluded', 'findings', 'paceBase', 'progress', 'status']);
    assert.equal(body.status, 'ok');
    assert.equal(body.comparable, 3);
    assert.equal(body.findings[0].id, 'regressions');
    assert.equal(typeof body.findings[0].text, 'string');
    assert.equal(typeof body.findings[0].evidence, 'string');
    assert.equal(body.findings[0].trainingKey, undefined, 'the key is resolved, not exposed');
    assert.deepEqual(body.findings[0].training, { name: TRAININGS['chunk-reading'].name, href: TRAININGS['chunk-reading'].href });
    assert.equal(body.findings[0].training.href, '/reading/chunking/slash_practice.php');
  });

  await t.test('coach route passes aid to coachFor and returns aidEffect and paceBase', async () => {
    const childAid = await mk(teacherA, { code: 'CD', initials: 'AD' });
    const putAid = (k, aid) => Number(srv.db.prepare(
      `INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json, aid)
       VALUES (?, 'el-ref-sparrow', 'reference', ?, 1280, 720, '[]', '[]', ?, ?)`,
    ).run(childAid.id, srv.clock.t - (30 - k) * DAY, JSON.stringify(reliable({ regressions: aid === 'chunks' ? 1 : 6 })), aid).lastInsertRowid);
    // alternating, oldest first: an aid is only judged when it was measured alongside plain reads
    for (let k = 0; k < 6; k += 1) putAid(k, k % 2 === 0 ? null : 'chunks'); // old rows: NULL aid is plain
    const body = await (await coach(teacherA, childAid.id)).json();
    assert.equal(body.status, 'ok');
    assert.equal(body.aided, 3, 'the aided count is returned');
    assert.equal(body.comparable, 3, 'aided sessions are not comparable ones');
    assert.equal(body.aidEffect[0].aid, 'chunks');
    assert.equal(body.aidEffect[0].withN, 3);
    assert.equal(body.aidEffect[0].withoutN, 3);
    assert.equal(body.aidEffect[0].parts.regressions, 'better');
    assert.equal(body.paceBase.wpm, 100);
    assert.deepEqual(body.paceBase.screen, { w: 1280, h: 720 });
  });

  await t.test('a child measured only with aids: need_more, but `aided` says how many aided sessions exist', async () => {
    const onlyAids = await mk(teacherA, { code: 'CP', initials: 'OA' });
    for (let k = 0; k < 4; k += 1) {
      srv.db.prepare(
        `INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json, aid)
         VALUES (?, 'el-ref-sparrow', 'reference', ?, 1280, 720, '[]', '[]', ?, 'pace')`,
      ).run(onlyAids.id, srv.clock.t - (10 - k) * DAY, JSON.stringify(reliable()));
    }
    const body = await (await coach(teacherA, onlyAids.id)).json();
    assert.equal(body.status, 'need_more');
    assert.equal(body.comparable, 0);
    assert.equal(body.aided, 4);
    assert.deepEqual(body.aidEffect, []);
  });

  await t.test('old rows with NULL aid are treated as none', async () => {
    const body = await (await coach(teacherA, childA.id)).json();
    assert.equal(body.status, 'ok');
    assert.equal(body.comparable, 3);
    assert.deepEqual(body.aidEffect, []);
    assert.equal(body.paceBase.wpm, 100);
    // an unknown stored value is plain too, never an error
    const odd = await mk(teacherA, { code: 'CX', initials: 'XX' });
    for (let k = 0; k < 3; k += 1) {
      srv.db.prepare(
        `INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json, aid)
         VALUES (?, 'el-ref-sparrow', 'reference', ?, 1280, 720, '[]', '[]', ?, 'weird')`,
      ).run(odd.id, srv.clock.t - (10 - k) * DAY, JSON.stringify(reliable()));
    }
    const oddBody = await (await coach(teacherA, odd.id)).json();
    assert.equal(oddBody.comparable, 3);
    assert.deepEqual(oddBody.aidEffect, []);
  });

  await t.test('fewer than three reliable sessions: need_more, no findings', async () => {
    const body = await (await coach(teacherA, childNew.id)).json();
    assert.equal(body.status, 'need_more');
    assert.deepEqual(body.findings, []);
  });

  await t.test('a finding whose training key is not in the table gets training: null, never an error', async () => {
    const saved = TRAININGS['chunk-reading'];
    delete TRAININGS['chunk-reading'];
    try {
      const res = await coach(teacherA, childA.id);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).findings[0].training, null);
    } finally {
      TRAININGS['chunk-reading'] = saved;
    }
  });

  await t.test('every finding the coach can make has a table entry (href may be null)', () => {
    for (const key of ['chunk-reading', 'line-tracking', 'three-depth-reading', 'line-review', 'short-passages']) {
      assert.equal(typeof TRAININGS[key].name, 'string', key);
      assert.ok(TRAININGS[key].href === null || TRAININGS[key].href.startsWith('/'), key);
    }
    assert.equal(TRAININGS['line-tracking'].href, null);
    assert.equal(TRAININGS['three-depth-reading'].href, '/students/reading3/');
  });

  await t.test('teacher B gets 404 for teacher A\'s child, same body as an unknown id', async () => {
    const other = await coach(teacherB, childA.id);
    assert.equal(other.status, 404);
    const unknown = await coach(teacherB, 999999);
    assert.equal(unknown.status, 404);
    const text = await other.text();
    assert.equal(text, await unknown.text());
    assert.deepEqual(Object.keys(JSON.parse(text)), ['error']);
    assert.equal((await coach(teacherA, 'abc')).status, 404);
  });

  await t.test('director can read any child\'s coach', async () => {
    const res = await coach(director, childA.id);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).findings[0].id, 'regressions');
  });

  await t.test('student session is refused, with no findings in the body', async () => {
    const student = await srv.ssoAs('student', '0123');
    for (const id of [linked.id, childA.id]) {
      const res = await coach(student, id);
      assert.ok([403, 404].includes(res.status), `${id}: ${res.status}`);
      const text = await res.text();
      assert.deepEqual(Object.keys(JSON.parse(text)), ['error']);
      assert.doesNotMatch(text, /findings|evidence|training/);
    }
  });

  await t.test('unauthenticated is 401 like the other child routes', async () => {
    assert.equal((await coach(null, childA.id)).status, 401);
    assert.equal((await call(srv, 'GET', `/api/children/${childA.id}/trend`, null)).status, 401);
  });

  await t.test('old-schema session rows without optional metrics do not break the route', async () => {
    for (let k = 0; k < 3; k += 1) put(childOld.id, k, { reliable: true });
    put(childOld.id, 3, { wpm: 90, detail: 'word' }); // legacy word-level row: no `reliable`
    srv.db.prepare(
      `INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json)
       VALUES (?, 'el-ref-sparrow', 'new', ?, 1280, 720, '[]', '[]', 'not json')`,
    ).run(childOld.id, srv.clock.t);
    const res = await coach(teacherA, childOld.id);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.deepEqual(body.findings, []);
  });

  await t.test('a change of reference passage (grade band) is not read as slower reading', async () => {
    const childBand = await mk(teacherA, { code: 'CB', initials: 'BB' });
    const putOn = (passage, k, wpm) => srv.db.prepare(
      `INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json)
       VALUES (?, ?, 'reference', ?, 1280, 720, '[]', '[]', ?)`,
    ).run(childBand.id, passage, srv.clock.t - (20 - k) * DAY, JSON.stringify(reliable({ regressions: 0, wpm })));
    for (let k = 0; k < 3; k += 1) putOn('el-ref-sparrow', k, 150);
    for (let k = 3; k < 5; k += 1) putOn('mid-ref-other', k, 90);
    const body = await (await coach(teacherA, childBand.id)).json();
    assert.equal(body.status, 'ok');
    assert.ok(!body.findings.some((f) => f.id === 'slow'), 'a harder passage must not look like slow reading');
    // the same child reading the SAME passage clearly slower is still reported
    putOn('mid-ref-other', 5, 40);
    putOn('mid-ref-other', 6, 40);
    const slower = await (await coach(teacherA, childBand.id)).json();
    assert.ok(slower.findings.some((f) => f.id === 'slow'));
    assert.deepEqual(body.progress.parts.speed, 'hold');
  });

  await t.test('an unexpected failure inside the coach gives a safe need_more body, not a crash', async () => {
    const coachModule = require('../server/coach');
    const real = coachModule.coachFor;
    coachModule.coachFor = () => { throw new Error('boom'); };
    const realErr = console.error;
    const logged = [];
    console.error = (...a) => logged.push(a.join(' '));
    try {
      const res = await coach(teacherA, childA.id);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'need_more');
      assert.deepEqual(body.findings, []);
      assert.equal(body.progress.status, 'hold');
      assert.deepEqual(body.aidEffect, []);
      assert.equal(body.aided, 0, 'the fallback carries the same keys');
      assert.deepEqual(body.paceBase, { wpm: null, screen: null });
      assert.ok(logged.some((l) => l.startsWith('[Coach]')));
      assert.ok(!logged.some((l) => l.includes('at ')), 'no stack in the log');
    } finally {
      coachModule.coachFor = real;
      console.error = realErr;
    }
  });

  await t.test('parent report and csv export never contain coach text', async () => {
    const body = await (await coach(teacherA, childA.id)).json();
    assert.ok(body.findings.length > 0);
    const share = await (await call(srv, 'POST', `/api/sessions/${sessionsA[2]}/share`, teacherA, {})).json();
    const reportRes = await call(srv, 'GET', `/api/report/${share.token}`, null);
    assert.equal(reportRes.status, 200);
    const report = await reportRes.text();
    const csvRes = await call(srv, 'GET', '/api/children/export.csv', teacherA);
    assert.equal(csvRes.status, 200);
    const csv = Buffer.from(await csvRes.arrayBuffer()).toString('utf8');
    for (const [name, text] of [['report', report], ['csv', csv]]) {
      assert.doesNotMatch(text, /findings|coach|trainingKey/, name);
      for (const f of body.findings) {
        assert.ok(!text.includes(f.text), `${name} has "${f.text}"`);
        assert.ok(!text.includes(f.evidence), `${name} has "${f.evidence}"`);
        assert.ok(!text.includes(f.training.name), `${name} has "${f.training.name}"`);
      }
    }
  });
});
