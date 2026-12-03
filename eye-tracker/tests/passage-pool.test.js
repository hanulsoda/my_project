'use strict';
// The academy passage pool on the server: lightweight lists, one passage by id (band-checked),
// unread suggestions per child, and the student allow-list. Runs the app on a passages file built
// from the synthetic export (PASSAGES_FILE is read when server/passages.js loads, so it is set
// before anything requires it).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const imp = require('../scripts/import-passages');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passage-pool-'));
const POOL_FILE = path.join(dir, 'passages.local.json');
imp.main([path.join(__dirname, 'fixtures', 'ebs-export.sample.json'), '--out', POOL_FILE,
  '--base', path.join(__dirname, '..', 'data', 'passages.json')], { log: () => {} });
process.env.PASSAGES_FILE = POOL_FILE;

const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers');
const passages = require('../server/passages');
const { childOrder, defaultLevel } = require('../server/routes/passage-suggestions');

const written = JSON.parse(fs.readFileSync(POOL_FILE, 'utf8'));
const poolOf = (level) => written.pool.filter((p) => p.level === level);
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function call(srv, method, p, cookie, body) {
  return fetch(srv.url + p, {
    method,
    redirect: 'manual',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
const WORDS = Array.from({ length: 5 }, (_, k) => ({ i: k, line: 0, x: 100 + k * 110, y: 100, w: 100, h: 30 }));
const SAMPLES = WORDS.flatMap((w, k) => Array.from({ length: 25 }, (_, j) => ({ t: k * 250 + j * 10, x: w.x + 50, y: w.y + 15 })));
const upload = (passageId) => ({ passageId, screen: { w: 1280, h: 720 }, words: WORDS, samples: SAMPLES });

test('passage store with the pool', async (t) => {
  await t.test('loads the pool once, keeps the band lists, lists pool passages as metadata only', () => {
    assert.equal(passages.poolSize, written.pool.length);
    const el = passages.listPassages('elementary');
    const full = el.filter((p) => !p.level);
    assert.deepEqual(full, written.elementary, 'reference and sample passages unchanged, in full');
    const meta = el.filter((p) => p.level);
    assert.equal(meta.length, written.pool.filter((p) => ['elem_13', 'elem_45', 'elem_6'].includes(p.level)).length);
    for (const p of meta) assert.deepEqual(Object.keys(p), ['id', 'title', 'kind', 'level', 'chars']);
  });

  await t.test('a 중3~고1 passage is stored once and listed in middle and high, with each band font', () => {
    const p = poolOf('mid3_high1')[0];
    assert.ok(passages.listPassages('middle').some((x) => x.id === p.id));
    assert.ok(passages.listPassages('high').some((x) => x.id === p.id));
    assert.ok(!passages.listPassages('elementary').some((x) => x.id === p.id));
    const mid = passages.getPassage(p.id, 'middle');
    const high = passages.getPassage(p.id, 'high');
    assert.equal(mid.text, p.text);
    assert.equal(mid.fontPx, written.middle[0].fontPx);
    assert.equal(high.fontPx, written.high[0].fontPx);
    assert.equal(passages.getPassage(p.id, 'elementary'), null);
    assert.equal(passages.inBand(p.id, 'high'), true);
    assert.equal(passages.inBand(p.id, 'elementary'), false);
  });

  await t.test('createPassageStore refuses duplicate ids and unknown levels', () => {
    const ok = { id: 'ebs-1', title: 't', kind: 'new', level: 'elem_13', chars: 1, text: 'x' };
    assert.throws(() => passages.createPassageStore({ elementary: [], pool: [ok, ok] }), /duplicate/);
    assert.throws(() => passages.createPassageStore({ elementary: [], pool: [{ ...ok, level: 'college' }] }), /level/);
    assert.equal(passages.createPassageStore({ elementary: [] }).poolSize, 0);
  });

  await t.test('passageLevel: a pool passage gives its level, a band-list passage its grade band, unknown null', () => {
    const p = poolOf('mid3_high1')[0];
    assert.equal(passages.passageLevel(p.id), 'mid3_high1');
    assert.equal(passages.passageLevel('el-ref-sparrow'), 'elementary');
    assert.equal(passages.passageLevel('mid-new-market'), 'middle');
    assert.equal(passages.passageLevel('high-ref-memory'), 'high');
    assert.equal(passages.passageLevel('nope'), null);
    assert.equal(passages.passageLevel(undefined), null);
    const s = passages.createPassageStore({ middle: [{ id: 'x', kind: 'reference' }], high: [{ id: 'x', kind: 'reference' }] });
    assert.equal(s.passageLevel('x'), 'middle', 'a passage listed in two bands takes the first');
  });

  await t.test('loading ~1,800 passages stays fast', () => {
    const big = { ...written, pool: Array.from({ length: 1800 }, (_, k) => ({ ...written.pool[k % written.pool.length], id: `ebs-${k + 1}` })) };
    const t0 = process.hrtime.bigint();
    const s = passages.createPassageStore(JSON.parse(JSON.stringify(big)));
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.equal(s.poolSize, 1800);
    assert.ok(ms < 500, `${ms} ms`);
  });
});

test('suggestion order and default level', () => {
  const ids = poolOf('elem_45').map((p) => p.id);
  assert.deepEqual(childOrder(7, ids), childOrder(7, [...ids].reverse()), 'independent of the stored order');
  assert.notDeepEqual(childOrder(7, ids), childOrder(8, ids), 'different children, different orders');
  assert.deepEqual([...childOrder(7, ids)].sort(), [...ids].sort());
  const lv = (level, count, unread) => ({ level, count, unread });
  assert.equal(defaultLevel('elementary', [lv('elem_13', 5, 5), lv('elem_45', 5, 2), lv('elem_6', 1, 1)]), 'elem_45');
  assert.equal(defaultLevel('elementary', [lv('elem_13', 5, 5), lv('elem_45', 0, 0), lv('elem_6', 1, 1)]), 'elem_13');
  assert.equal(defaultLevel('elementary', [lv('elem_13', 5, 0), lv('elem_45', 5, 0), lv('elem_6', 1, 1)]), 'elem_6');
  assert.equal(defaultLevel('middle', [lv('mid_12', 3, 3), lv('mid3_high1', 3, 3)]), 'mid_12');
  assert.equal(defaultLevel('high', [lv('mid3_high1', 3, 3), lv('high_23', 3, 3)]), 'mid3_high1');
  assert.equal(defaultLevel('high', [lv('mid3_high1', 3, 0), lv('high_23', 3, 0)]), 'mid3_high1', 'all read: the usual level');
});

test('pool routes', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const director = await srv.ssoAs('director', 'admin');
  const teacherA = await srv.loginAs('teacher');
  const teacherB = await srv.loginAs('teacher');
  const mk = async (cookie, body) => (await call(srv, 'POST', '/api/children', cookie, body)).json();
  const elem = await mk(teacherA, { code: 'E1', initials: 'KJ', gradeBand: 'elementary', consentDate: '2026-03-01' });
  const elem2 = await mk(teacherA, { code: 'E2', initials: 'KK', gradeBand: 'elementary', consentDate: '2026-03-01' });
  const high = await mk(teacherA, { code: 'H1', initials: 'PH', gradeBand: 'high', consentDate: '2026-03-01' });
  const other = await mk(teacherB, { code: 'B1', initials: 'LS', gradeBand: 'elementary', consentDate: '2026-03-01' });
  const sug = (cookie, id, qs = '') => call(srv, 'GET', `/api/children/${id}/passage-suggestions${qs}`, cookie);

  await t.test('GET /api/passages stays an array and carries no pool text', async () => {
    const res = await call(srv, 'GET', '/api/passages?gradeBand=elementary', teacherA);
    const list = await res.json();
    assert.ok(Array.isArray(list));
    assert.deepEqual(list, passages.listPassages('elementary'));
    const body = JSON.stringify(list);
    for (const p of poolOf('elem_45')) assert.ok(!body.includes(p.text.slice(20, 60)), 'no pool text in the list');
  });

  await t.test('GET /api/passages/:id: a teacher reads any band; bad band 400; unknown 404', async () => {
    const p = poolOf('mid3_high1')[0];
    const res = await call(srv, 'GET', `/api/passages/${p.id}?gradeBand=high`, teacherA);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), passages.getPassage(p.id, 'high'));
    assert.equal((await call(srv, 'GET', `/api/passages/${p.id}`, teacherA)).status, 200);
    assert.equal((await call(srv, 'GET', `/api/passages/${p.id}?gradeBand=elementary`, teacherA)).status, 404);
    assert.equal((await call(srv, 'GET', `/api/passages/${p.id}?gradeBand=college`, teacherA)).status, 400);
    assert.equal((await call(srv, 'GET', '/api/passages/ebs-999999', teacherA)).status, 404);
    assert.equal((await call(srv, 'GET', '/api/passages/el-ref-sparrow', teacherA)).status, 200, 'reference passages too');
    assert.equal((await call(srv, 'GET', `/api/passages/${p.id}`)).status, 401);
  });

  await t.test('suggestions: default level, 20 at most, metadata only, fixed order per child', async () => {
    const res = await sug(teacherA, elem.id);
    assert.equal(res.status, 200);
    const s = await res.json();
    assert.equal(s.gradeBand, 'elementary');
    assert.equal(s.level, 'elem_45');
    assert.deepEqual(s.levels.map((l) => l.level), ['elem_13', 'elem_45', 'elem_6']);
    assert.deepEqual(s.levels.map((l) => l.label), ['초1~3', '초4~5', '초6']);
    const ids = poolOf('elem_45').map((p) => p.id);
    assert.equal(s.total, ids.length);
    assert.deepEqual(s.items.map((p) => p.id), childOrder(elem.id, ids).slice(0, 20));
    for (const p of s.items) assert.deepEqual(Object.keys(p), ['id', 'title', 'kind', 'level', 'chars']);
    const again = await (await sug(teacherA, elem.id)).json();
    assert.deepEqual(again, s, 'same answer every time');
    const two = await (await sug(teacherA, elem2.id)).json();
    assert.notDeepEqual(two.items.map((p) => p.id), s.items.map((p) => p.id), 'another child, another order');
    const hs = await (await sug(teacherA, high.id)).json();
    assert.equal(hs.level, 'mid3_high1');
    assert.deepEqual(hs.levels.map((l) => l.level), ['mid3_high1', 'high_23']);
  });

  await t.test('suggestions: level, limit and offset; bad values 400', async () => {
    const s = await (await sug(teacherA, elem.id, '?level=elem_13&limit=5&offset=3')).json();
    assert.equal(s.level, 'elem_13');
    assert.equal(s.offset, 3);
    assert.deepEqual(s.items.map((p) => p.id), childOrder(elem.id, poolOf('elem_13').map((p) => p.id)).slice(3, 8));
    for (const qs of ['?level=mid_12', '?level=x', '?limit=0', '?limit=51', '?limit=abc', '?offset=-1', '?level=elem_13&level=elem_45']) {
      assert.equal((await sug(teacherA, elem.id, qs)).status, 400, qs);
    }
  });

  await t.test('suggestions leave out what the child has read (pool passageId upload works)', async () => {
    const before = await (await sug(teacherA, elem.id, '?level=elem_45')).json();
    const read = before.items[0];
    const up = await call(srv, 'POST', `/api/children/${elem.id}/sessions`, teacherA, upload(read.id));
    assert.equal(up.status, 201);
    const row = srv.db.prepare('SELECT passage_id, kind FROM read_sessions WHERE child_id = ?').get(elem.id);
    assert.deepEqual({ ...row }, { passage_id: read.id, kind: 'new' });
    const after = await (await sug(teacherA, elem.id, '?level=elem_45')).json();
    assert.equal(after.total, before.total - 1);
    assert.ok(!after.items.some((p) => p.id === read.id));
    assert.deepEqual(after.items.slice(0, 5).map((p) => p.id), before.items.slice(1, 6).map((p) => p.id), 'the rest keeps its order');
    assert.equal(after.levels.find((l) => l.level === 'elem_45').unread, before.total - 1);
    // the session view names the pool passage
    const sid = srv.db.prepare('SELECT id FROM read_sessions WHERE child_id = ?').get(elem.id).id;
    assert.equal((await (await call(srv, 'GET', `/api/sessions/${sid}`, teacherA)).json()).title, read.title);
    // other children are not affected
    assert.equal((await (await sug(teacherA, elem2.id, '?level=elem_45')).json()).total, before.total);
  });

  await t.test('all read at a level: an empty list, and the default moves to a level with unread passages', async () => {
    const ids = poolOf('elem_45').map((p) => p.id);
    const ins = srv.db.prepare(`INSERT INTO read_sessions (child_id, passage_id, kind, started_at, screen_w, screen_h, words_json, samples_json, metrics_json)
      VALUES (?, ?, 'new', 0, 1, 1, '[]', '[]', '{}')`);
    for (const id of ids) ins.run(elem2.id, id);
    const at = await (await sug(teacherA, elem2.id, '?level=elem_45')).json();
    assert.equal(at.total, 0);
    assert.deepEqual(at.items, []);
    assert.equal((await (await sug(teacherA, elem2.id)).json()).level, 'elem_13');
  });

  await t.test('field-data.csv: every row has a level from the DB rows (pool level, reference passage band)', async () => {
    assert.equal((await call(srv, 'POST', `/api/children/${high.id}/sessions`, teacherA, upload('high-ref-memory'))).status, 201);
    const text = (await (await call(srv, 'GET', '/api/admin/field-data.csv', director)).text()).replace(/^\uFEFF/, '');
    const [head, ...lines] = text.trim().split('\r\n').map((l) => l.split(','));
    const kind = head.indexOf('kind');
    const level = head.indexOf('level');
    const total = srv.db.prepare('SELECT COUNT(*) AS n FROM read_sessions').get().n;
    assert.equal(lines.length, total);
    const pairs = new Set(lines.map((l) => `${l[kind]}:${l[level]}`));
    assert.ok(pairs.has('reference:high'), [...pairs].join(' '));
    assert.ok(pairs.has('new:elem_45'), [...pairs].join(' '));
    assert.ok(lines.every((l) => l[level] !== ''), 'no blank level');
  });

  await t.test('ownership: another teacher gets 404, the director sees every child', async () => {
    const res = await sug(teacherB, elem.id);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'not found' });
    assert.equal((await sug(teacherA, other.id)).status, 404);
    assert.equal((await sug(teacherA, 999999)).status, 404);
    assert.equal((await sug(teacherA, 'abc')).status, 404);
    assert.equal((await sug(director, elem.id)).status, 200);
    assert.equal((await sug(director, other.id)).status, 200);
    assert.equal((await sug(null, elem.id)).status, 401);
  });
});

test('student session and the pool', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const director = await srv.ssoAs('director', 'admin');
  const mk = async (body) => (await call(srv, 'POST', '/api/children', director, body)).json();
  const own = await mk({ code: 'S1', initials: 'KJ', gradeBand: 'elementary', consentDate: '2026-03-01', externalStudentId: '0123' });
  const other = await mk({ code: 'S2', initials: 'LS', gradeBand: 'elementary', consentDate: '2026-03-01', externalStudentId: '0456' });
  const mid = await mk({ code: 'S3', initials: 'PH', gradeBand: 'middle', consentDate: '2026-03-01', externalStudentId: '0789' });
  const student = await srv.ssoAs('student', '0123');
  const midStudent = await srv.ssoAs('student', '0789');
  const elemP = poolOf('elem_45')[0];
  const midP = poolOf('mid_12')[0];
  const both = poolOf('mid3_high1')[0];

  await t.test('allowed: own child suggestions, own-band passage by id, upload of a pool passage', async () => {
    const res = await call(srv, 'GET', `/api/children/${own.id}/passage-suggestions`, student);
    assert.equal(res.status, 200);
    const s = await res.json();
    assert.equal(s.level, 'elem_45');
    assert.equal(s.items.length, 20 < s.total ? 20 : s.total);
    const first = s.items[0];
    const p = await call(srv, 'GET', `/api/passages/${first.id}?gradeBand=elementary`, student);
    assert.equal(p.status, 200);
    assert.equal((await p.json()).text, passages.getPassage(first.id).text);
    assert.equal((await call(srv, 'GET', `/api/passages/${first.id}`, student)).status, 200);
    const up = await call(srv, 'POST', `/api/children/${own.id}/sessions`, student, upload(first.id));
    assert.equal(up.status, 201);
    assert.deepEqual(Object.keys(await up.json()), ['id']);
    const after = await (await call(srv, 'GET', `/api/children/${own.id}/passage-suggestions`, student)).json();
    assert.equal(after.items[0].id, s.items[1].id, 'the next unread one comes first');
    // a middle student reads a 중3~고1 passage with the middle font
    const m = await call(srv, 'GET', `/api/passages/${both.id}`, midStudent);
    assert.equal(m.status, 200);
    assert.equal((await m.json()).fontPx, passages.getPassage(both.id, 'middle').fontPx);
  });

  const denied = [
    ['GET', () => `/api/children/${other.id}/passage-suggestions`],
    ['GET', () => `/api/children/${mid.id}/passage-suggestions`],
    ['GET', () => '/api/children/999999/passage-suggestions'],
    ['POST', () => `/api/children/${own.id}/passage-suggestions`, {}],
    ['GET', () => `/api/children/${own.id}/passage-suggestions/x`],
    ['GET', () => `/api/children/${own.id}/sessions`],
    ['GET', () => `/api/children/${own.id}`],
    ['GET', () => '/api/children'],
    ['GET', () => `/api/passages/${midP.id}`],
    ['GET', () => `/api/passages/${both.id}`],
    ['GET', () => `/api/passages/${elemP.id}?gradeBand=middle`],
    ['GET', () => `/api/passages/${elemP.id}?gradeBand=elementary&gradeBand=middle`],
    ['GET', () => '/api/passages/mid-ref-library'],
    ['GET', () => '/api/passages/ebs-999999'],
    ['GET', () => `/api/passages/${elemP.id}/x`],
    ['POST', () => `/api/passages/${elemP.id}`, {}],
    ['GET', () => '/api/passages?gradeBand=middle'],
    ['GET', () => '/api/sessions/1'],
    ['GET', () => '/api/admin/teachers'],
  ];
  for (const [method, p, body] of denied) {
    await t.test(`denied: ${method} ${p()}`, async () => {
      const res = await call(srv, method, p(), student, body);
      assert.ok([401, 403, 404].includes(res.status), `${res.status}`);
      const text = await res.text();
      assert.deepEqual(Object.keys(JSON.parse(text)), ['error'], 'an error and nothing else');
      for (const leak of ['S2', 'LS', midP.text.slice(0, 30), both.text.slice(0, 30), 'ebs-']) assert.ok(!text.includes(leak), `leaked ${leak}`);
    });
  }

  await t.test('the middle student cannot read an elementary pool passage', async () => {
    assert.ok([403, 404].includes((await call(srv, 'GET', `/api/passages/${elemP.id}`, midStudent)).status));
    assert.ok([403, 404].includes((await call(srv, 'GET', `/api/children/${own.id}/passage-suggestions`, midStudent)).status));
  });
});
