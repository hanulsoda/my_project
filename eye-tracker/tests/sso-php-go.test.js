'use strict';
// The academy entry page itself (deploy/academy-site/reading_go.php), served by a local php, and
// then the real hand-over: the Location it answers with is opened on the Node server with the
// cookie it set. Proves the two sides agree on the browser binding (docs/sso.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { startTestServer } = require('./helpers');
const { TEST_SSO_SECRET } = require('./sso-helpers');

const SITE = path.join(__dirname, '../deploy/academy-site');
const PREPEND = path.join(__dirname, 'php/go/prepend.php');
const hasPhp = spawnSync('php', ['-v']).status === 0;

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// Serves the academy folder with the given logged-in session. Returns { url, stop }.
async function startAcademy(session) {
  const port = await freePort();
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'academy-sess-'));
  const php = spawn('php', ['-d', `auto_prepend_file=${PREPEND}`, '-d', `session.save_path=${sessions}`, '-S', `127.0.0.1:${port}`, '-t', SITE], {
    env: { ...process.env, DAHIM_READING_SECRET: TEST_SSO_SECRET, TEST_SESSION: JSON.stringify(session) }, stdio: 'ignore',
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { await fetch(`${url}/reading_sso_lib.php`); break; } catch (err) {
      if (i > 100) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  return { url, stop() { php.kill(); fs.rmSync(sessions, { recursive: true, force: true }); } };
}

test('reading_go.php binds the entry token to the browser, and the reading server accepts it', { skip: hasPhp ? false : 'no local php' }, async (t) => {
  const academy = await startAcademy({ admin_logged_in: true, admin_teacher_id: 12 });
  t.after(academy.stop);
  const srv = await startTestServer();
  t.after(srv.close);
  // The test server's clock is the real one here: the token's exp comes from PHP's time().

  const go = await fetch(`${academy.url}/reading_go.php`, { redirect: 'manual' });
  assert.equal(go.status, 302);
  const location = new URL(go.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'https://reading.dahim.kr/sso');
  const bindCookie = go.headers.getSetCookie().find((c) => c.startsWith('reading_bind='));
  assert.ok(bindCookie, 'the page sets the binding cookie');
  const [pair, ...attrs] = bindCookie.split('; ');
  const value = pair.split('=')[1];

  await t.test('the cookie is 32 random hex digits, short-lived, and only sent to /sso over https', () => {
    assert.match(value, /^[0-9a-f]{32}$/);
    const lower = attrs.map((a) => a.toLowerCase());
    for (const want of ['path=/sso', 'domain=dahim.kr', 'secure', 'httponly', 'samesite=lax', 'max-age=300']) {
      assert.ok(lower.includes(want), `${want} in ${bindCookie}`);
    }
  });
  await t.test('the token is version 2 and carries only the hash of the cookie', () => {
    const payload = JSON.parse(Buffer.from(location.searchParams.get('t').split('.')[0], 'base64url').toString('utf8'));
    assert.equal(payload.v, 2);
    assert.equal(payload.b, crypto.createHash('sha256').update(value).digest('hex'));
    assert.ok(!location.href.includes(value), 'the cookie value is not in the address');
  });
  await t.test('opened with the cookie it enters; a second link opened without its cookie is then refused', async () => {
    const enter = (loc, cookie) => fetch(srv.url + loc.pathname + loc.search, { redirect: 'manual', headers: cookie ? { cookie } : {} });
    const ok = await enter(location, pair);
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), '/children.html');
    const again = await fetch(`${academy.url}/reading_go.php`, { redirect: 'manual' });
    assert.equal((await enter(new URL(again.headers.get('location')))).status, 403);
  });
});
