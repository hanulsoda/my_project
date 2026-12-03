'use strict';
// Teacher observations on sessions (PATCH /api/sessions/:id), their visibility, and the director-only
// field summary / field data export.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers');
const { validateObservation } = require('../server/routes/sessions');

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
const bom = (s) => s.replace(/^﻿/, '');

test('validateObservation: null clears, exact keys, missing key = null only with the other present', () => {
  assert.deepEqual(validateObservation(null), { value: null });
  assert.deepEqual(validateObservation({ completed: true, jumps: 'none' }), { value: { completed: true, jumps: 'none' } });
  assert.deepEqual(validateObservation({ completed: false }), { value: { completed: false, jumps: null } });
  assert.deepEqual(validateObservation({ jumps: 'some' }), { value: { completed: null, jumps: 'some' } });
  assert.deepEqual(validateObservation({ completed: null, jumps: null }), { value: null });
  for (const bad of [{}, { completed: true, extra: 1 }, { completed: 'yes' }, { jumps: 'x' }, { completed: 1 }, [], 5, 'x', true, { jumps: null, other: null }]) {
    assert.ok(validateObservation(bad).error, JSON.stringify(bad));
  }
});

test('observations and the director field routes', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  srv.clock.t = Date.UTC(2026, 11, 3, 3, 0, 0);
  const director = await srv.ssoAs('director', 'admin');
  const teacherA = await srv.loginAs('teacher');
  const teacherB = await srv.loginAs('teacher');
  const mk = async (cookie, body) => (await call(srv, 'POST', '/api/children', cookie, { gradeBand: 'elementary', consentDate: '2026-03-01', ...body })).json();
  const childA = await mk(teacherA, { code: 'SECRETCODE', initials: 'QZ' });
  const linked = await mk(director, { code: 'S1', initials: 'ST', externalStudentId: '0987654' });
  const post = async (cookie, childId, body) => {
    const res = await call(srv, 'POST', `/api/children/${childId}/sessions`, cookie, body);
    assert.equal(res.status, 201);
    return (await res.json()).id;
  };
  const sid = await post(teacherA, childA.id, upload());
  const sid2 = await post(teacherA, childA.id, upload({ passageId: 'el-new-snail' }));
  const patch = (cookie, id, body) => call(srv, 'PATCH', `/api/sessions/${id}`, cookie, body);
  const stored = (id) => srv.db.prepare('SELECT observation_json, note FROM read_sessions WHERE id = ?').get(id);
  const audits = (action) => srv.db.prepare('SELECT * FROM audit_log WHERE action = ?').all(action);

  await t.test('teacher saves an observation; list and detail return it; both-null clears it; null clears it', async () => {
    const res = await patch(teacherA, sid, { observation: { completed: true, jumps: 'none' } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id: sid, note: null, observation: { completed: true, jumps: 'none', at: srv.clock.t } });
    assert.deepEqual(JSON.parse(stored(sid).observation_json), { completed: true, jumps: 'none', at: srv.clock.t });
    const list = await (await call(srv, 'GET', `/api/children/${childA.id}/sessions`, teacherA)).json();
    assert.deepEqual(list.find((s) => s.id === sid).observation, { completed: true, jumps: 'none', at: srv.clock.t });
    assert.equal(list.find((s) => s.id === sid2).observation, null);
    const one = await (await call(srv, 'GET', `/api/sessions/${sid}`, teacherA)).json();
    assert.deepEqual(one.observation, { completed: true, jumps: 'none', at: srv.clock.t });
    // a partial object keeps the other value null
    const part = await (await patch(teacherA, sid, { observation: { jumps: 'some' } })).json();
    assert.deepEqual(part.observation, { completed: null, jumps: 'some', at: srv.clock.t });
    // both null -> NULL
    const both = await (await patch(teacherA, sid, { observation: { completed: null, jumps: null } })).json();
    assert.equal(both.observation, null);
    assert.equal(stored(sid).observation_json, null);
    await patch(teacherA, sid, { observation: { completed: false, jumps: null } });
    assert.ok(stored(sid).observation_json);
    const cleared = await (await patch(teacherA, sid, { observation: null })).json();
    assert.equal(cleared.observation, null);
    assert.equal(stored(sid).observation_json, null);
  });

  await t.test('bad observation shapes are 400 (extra key, string completed, jumps x, array, number)', async () => {
    await patch(teacherA, sid, { observation: { completed: true, jumps: 'some' } });
    const before = stored(sid).observation_json;
    for (const bad of [{ completed: true, jumps: 'none', extra: 1 }, { completed: 'yes', jumps: null }, { completed: null, jumps: 'x' }, [], 5, 'x', {}, { completed: 1 }]) {
      const res = await patch(teacherA, sid, { observation: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal(stored(sid).observation_json, before, 'unchanged');
    await patch(teacherA, sid, { observation: null });
  });

  await t.test('a body with neither note nor observation is 400; note-only PATCH keeps working unchanged', async () => {
    assert.equal((await patch(teacherA, sid, {})).status, 400);
    assert.equal((await patch(teacherA, sid, { other: 1 })).status, 400);
    await patch(teacherA, sid, { observation: { completed: true, jumps: 'none' } });
    const res = await patch(teacherA, sid, { note: '오전' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, sid);
    assert.equal(body.note, '오전');
    assert.equal(body.observation.completed, true, 'a note-only patch leaves the observation');
    assert.equal(stored(sid).note, '오전');
    // both at once
    const both = await (await patch(teacherA, sid, { note: null, observation: { completed: false, jumps: 'some' } })).json();
    assert.equal(both.note, null);
    assert.equal(both.observation.completed, false);
    assert.equal((await patch(teacherA, sid, { note: 5 })).status, 400);
    assert.equal((await patch(teacherA, sid, { note: 'ok', observation: 5 })).status, 400);
    assert.equal(stored(sid).note, null, 'a bad observation stores nothing from the same body');
  });

  await t.test('teacher B gets 404 for teacher A\'s session; a director write leaves an audit row; a student session is refused', async () => {
    assert.equal((await patch(teacherB, sid, { observation: { completed: true, jumps: 'none' } })).status, 404);
    assert.equal((await patch(null, sid, { observation: null })).status, 401);
    const before = audits('director.cross_write').length;
    assert.equal((await patch(director, sid, { observation: { completed: true, jumps: 'none' } })).status, 200);
    const rows = audits('director.cross_write');
    assert.equal(rows.length, before + 1);
    assert.match(rows.at(-1).detail, /^session\.observation owner=user:/);
    assert.equal(rows.at(-1).target, `session:${sid}`);
    const student = await srv.ssoAs('student', '0987654');
    const res = await patch(student, sid, { observation: { completed: true, jumps: 'none' } });
    assert.ok([401, 403].includes(res.status), String(res.status));
  });

  await t.test('observation never appears in the student upload response, the public report, the trend or the children CSV', async () => {
    await patch(teacherA, sid, { observation: { completed: true, jumps: 'none' } });
    assert.ok(stored(sid).observation_json);
    const student = await srv.ssoAs('student', '0987654');
    const up = await call(srv, 'POST', `/api/children/${linked.id}/sessions`, student, upload());
    assert.equal(up.status, 201);
    assert.deepEqual(Object.keys(await up.json()), ['id']);
    const share = await (await call(srv, 'POST', `/api/sessions/${sid}/share`, teacherA, {})).json();
    const report = await (await call(srv, 'GET', `/api/report/${share.token}`, null)).text();
    const trend = await (await call(srv, 'GET', `/api/children/${childA.id}/trend`, teacherA)).text();
    const csv = await (await call(srv, 'GET', '/api/children/export.csv', teacherA)).text();
    for (const [name, text] of [['report', report], ['trend', trend], ['csv', csv]]) {
      assert.ok(text.length > 20, name);
      assert.doesNotMatch(text, /observation|jumps/i, name);
    }
    // the staff upload response has none either
    const staffUp = await (await call(srv, 'POST', `/api/children/${childA.id}/sessions`, teacherA, upload())).json();
    assert.ok(!('observation' in staffUp));
  });

  await t.test('field-summary and field-data.csv are director-only (teacher 403, student refused, anonymous 401)', async () => {
    const student = await srv.ssoAs('student', '0987654');
    for (const path of ['/api/admin/field-summary', '/api/admin/field-data.csv']) {
      assert.equal((await call(srv, 'GET', path, null)).status, 401, path);
      assert.equal((await call(srv, 'GET', path, teacherA)).status, 403, path);
      const s = await call(srv, 'GET', path, student);
      assert.ok([401, 403].includes(s.status), `${path} student ${s.status}`);
      assert.equal((await call(srv, 'GET', path, director)).status, 200, path);
    }
  });

  await t.test('field-summary reflects stored sessions (one group, counts) and legacy rows', async () => {
    const legacyId = await post(teacherA, childA.id, upload());
    srv.db.prepare("UPDATE read_sessions SET metrics_json = '{}' WHERE id = ?").run(legacyId);
    const broken = await post(teacherA, childA.id, upload());
    srv.db.prepare("UPDATE read_sessions SET metrics_json = 'not json' WHERE id = ?").run(broken);
    const total = srv.db.prepare('SELECT COUNT(*) AS n FROM read_sessions').get().n;
    const res = await call(srv, 'GET', '/api/admin/field-summary', director);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.legacy, 2);
    assert.equal(body.groups.length, 1);
    assert.equal(body.groups[0].bucket, '1300×700');
    assert.equal(body.groups[0].sessions, total - 2);
    assert.equal(body.groups[0].children, 2);
    assert.ok(body.groups[0].observed >= 1);
  });

  await t.test('field-summary gives a concrete rule-1 count, unseenJumps and advice from DB rows', async () => {
    const kids = [];
    for (const code of ['FS1', 'FS2', 'FS3']) kids.push(await mk(teacherA, { code, initials: 'FS' }));
    const ins = srv.db.prepare(`INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json, observation_json)
      VALUES (?, 'el-ref-sparrow', 'reference', ?, 1000, 600, '[]', '[]', ?, ?)`);
    const line = (over) => JSON.stringify({ detail: 'line', reliable: true, issues: [], completed: true, regressions: 0, skippedLines: 0, ...over });
    for (let i = 0; i < 12; i++) {
      // 0-1: teacher saw the child stop early, the app says completed -> disagree
      // 2: teacher saw no jumps, the app found one -> not compared for jumps, counted as unseen
      // 3: teacher saw jumps, the app found none -> disagree
      // 10-11: no observation
      const obsv = i < 2 ? { completed: false, jumps: null } : i === 2 ? { completed: true, jumps: 'none' }
        : i === 3 ? { completed: null, jumps: 'some' } : i < 10 ? { completed: true, jumps: 'none' } : null;
      ins.run(kids[i % 3].id, 1000 + i, line(i === 2 ? { regressions: 1 } : {}), obsv ? JSON.stringify({ ...obsv, at: 1 }) : null);
    }
    const body = await (await call(srv, 'GET', '/api/admin/field-summary', director)).json();
    const g = body.groups.find((x) => x.bucket === '1000×600');
    assert.ok(g, body.groups.map((x) => x.bucket).join(' '));
    assert.equal(g.sessions, 12);
    assert.equal(g.children, 3);
    assert.equal(g.observed, 10);
    assert.deepEqual(g.rule1, { n: 10, disagree: 3, rate: 0.3 });
    assert.equal(g.unseenJumps, 1);
    assert.equal(g.advice, 'raise');
    // the other bucket is not touched by these rows
    assert.ok(body.groups.find((x) => x.bucket === '1300×700').advice === 'need_data');
  });

  await t.test('field-data.csv has exactly the spec header, one row per session, no identifying value anywhere, and writes an audit row', async () => {
    await patch(teacherA, sid, { note: 'PRIVATENOTE-xyz', observation: { completed: true, jumps: 'none' } });
    const before = audits('director.field_export').length;
    const res = await call(srv, 'GET', '/api/admin/field-data.csv', director);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(res.headers.get('content-disposition'), 'attachment; filename="field-data.csv"');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const text = bom(await res.text());
    const lines = text.trim().split('\r\n');
    assert.equal(lines[0], 'child_no,date,screen_w,screen_h,kind,level,aid,quality,reliable,issues,lines_total,lines_read,completed,regressions,skipped,wpm,duration_sec,check_err_px,check_verr_px,check_passed,check_attempts,posture_face_w,obs_completed,obs_jumps,agreement');
    const total = srv.db.prepare('SELECT COUNT(*) AS n FROM read_sessions').get().n;
    assert.equal(lines.length - 1, total);
    assert.ok(lines.slice(1).every((l) => l.split(',').length === 25));
    const ids = srv.db.prepare('SELECT passage_id FROM read_sessions').all().map((r) => r.passage_id);
    for (const secret of ['SECRETCODE', 'QZ', '0987654', 'PRIVATENOTE', 'el-ref-sparrow', 'el-new-snail', ...ids]) {
      assert.ok(!text.includes(secret), `leaked ${secret}`);
    }
    // level from the real rows: every session here read an elementary band passage (reference or band sample)
    const levelAt = lines[0].split(',').indexOf('level');
    assert.ok(lines.slice(1).every((l) => l.split(',')[levelAt] === 'elementary'), lines.slice(1).map((l) => l.split(',')[levelAt]).join(' '));
    const rows = audits('director.field_export');
    assert.equal(rows.length, before + 1);
    assert.equal(rows.at(-1).target, 'field-data');
    assert.ok(!/child|SECRET|QZ|0987654/i.test(`${rows.at(-1).detail ?? ''}`));
    assert.ok(Number.isInteger(rows.at(-1).actor_user_id));
  });
});
