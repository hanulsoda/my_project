'use strict';
// Entry tokens bound to the browser that asked for them (docs/sso.md, "브라우저 묶기").
// The academy page sets a short-lived cookie and puts its sha256 in a version 2 token; /sso lets
// the token in only with that cookie. Enforcement arms itself: until one bound entry has
// succeeded nothing changes, afterwards an unbound entry (a link opened in someone else's
// browser, or a version 1 token) is refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestServer } = require('./helpers');
const { makePayload, signToken } = require('./sso-helpers');

const FAIL_TEXT = '다힘 사이트에서 다시 들어와 주세요';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newBind = () => crypto.randomBytes(16).toString('hex');
const armed = (srv) => srv.db.prepare('SELECT COUNT(*) AS c FROM sso_binding').get().c === 1;

// A version 2 token for `bind`, entered with the given Cookie header (or none).
function enterBound(srv, bind, cookie, fields = {}) {
  const token = signToken(makePayload({ v: 2, b: sha256(bind), ...fields }, srv.clock.t));
  return srv.ssoEnter({}, { token, cookie });
}

async function assertRefused(r) {
  assert.equal(r.res.status, 403);
  assert.equal(r.cookie, null, 'no session on a refusal');
  assert.match(await r.res.text(), new RegExp(FAIL_TEXT));
}

test('/sso browser binding: nothing changes until one bound entry has succeeded', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);

  await t.test('a version 1 token still enters', async () => {
    const r = await srv.ssoEnter({ role: 'teacher', uid: '12' });
    assert.equal(r.res.status, 302);
    assert.ok(r.cookie);
  });
  await t.test('a version 2 token without its cookie still enters, and does not arm', async () => {
    const r = await enterBound(srv, newBind(), undefined);
    assert.equal(r.res.status, 302);
    assert.ok(r.cookie);
    assert.equal(armed(srv), false);
  });
  await t.test('a version 2 token with the wrong cookie still enters, and does not arm', async () => {
    const r = await enterBound(srv, newBind(), `reading_bind=${newBind()}`);
    assert.equal(r.res.status, 302);
    assert.equal(armed(srv), false);
  });
});

test('/sso browser binding: after the first bound entry, unbound entries are refused', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);

  await t.test('token + matching cookie enters and arms the rule', async () => {
    const bind = newBind();
    const r = await enterBound(srv, bind, `other=1; reading_bind=${bind}; sid=stale`);
    assert.equal(r.res.status, 302);
    assert.equal(r.res.headers.get('location'), '/children.html');
    assert.ok(r.cookie);
    assert.equal(armed(srv), true);
  });
  await t.test('a version 1 token is refused', async () => {
    await assertRefused(await srv.ssoEnter({ role: 'teacher', uid: '12' }));
  });
  await t.test('a version 2 token opened in a browser without the cookie is refused', async () => {
    await assertRefused(await enterBound(srv, newBind(), undefined));
  });
  await t.test('a version 2 token with another browser\'s cookie is refused', async () => {
    await assertRefused(await enterBound(srv, newBind(), `reading_bind=${newBind()}`));
  });
  await t.test('a cookie that is not 32 hex digits is refused', async () => {
    const bind = 'Z'.repeat(32);
    await assertRefused(await enterBound(srv, bind, `reading_bind=${bind}`));
  });
  await t.test('a refusal does not use the token up: its own browser can still enter', async () => {
    const bind = newBind();
    const token = signToken(makePayload({ v: 2, b: sha256(bind) }, srv.clock.t));
    await assertRefused(await srv.ssoEnter({}, { token }));
    const r = await srv.ssoEnter({}, { token, cookie: `reading_bind=${bind}` });
    assert.equal(r.res.status, 302);
  });
  await t.test('a bound token is still single use', async () => {
    const bind = newBind();
    const token = signToken(makePayload({ v: 2, b: sha256(bind) }, srv.clock.t));
    assert.equal((await srv.ssoEnter({}, { token, cookie: `reading_bind=${bind}` })).res.status, 302);
    await assertRefused(await srv.ssoEnter({}, { token, cookie: `reading_bind=${bind}` }));
  });
  await t.test('students are bound the same way', async () => {
    const made = await fetch(`${srv.url}/api/children`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: await srv.loginAs('admin') }, // only the director may link any student number
      body: JSON.stringify({ code: 'B1', initials: 'KJ', gradeBand: 'elementary', consentDate: '2026-03-01', externalStudentId: '0123' }),
    });
    assert.equal(made.status, 201);
    const fields = { role: 'student', uid: '0123', sid: '0123' };
    await assertRefused(await srv.ssoEnter(fields));
    const bind = newBind();
    const r = await enterBound(srv, bind, `reading_bind=${bind}`, fields);
    assert.equal(r.res.status, 302);
    assert.match(r.res.headers.get('location'), /^\/read\.html\?child=\d+$/);
  });
});
