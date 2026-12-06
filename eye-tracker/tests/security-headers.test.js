'use strict';
// Content-Security-Policy on every response: scripts only from this site, no inline script, no
// plugins, no framing. The two pages that load the eye tracker (read.html, measure.html) also
// allow eval, because the MediaPipe loader in public/vendor needs it; no other page does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helpers');

const directives = (res) => Object.fromEntries(
  res.headers.get('content-security-policy').split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

test('Content-Security-Policy', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const get = (p) => fetch(srv.url + p, { redirect: 'manual' });

  await t.test('a staff page: scripts from this site only, nothing inline, no eval', async () => {
    const res = await get('/children.html');
    assert.equal(res.status, 200);
    const d = directives(res);
    assert.deepEqual(d['default-src'], ["'self'"]);
    assert.deepEqual(d['script-src'], ["'self'"]);
    assert.deepEqual(d['object-src'], ["'none'"]);
    assert.deepEqual(d['base-uri'], ["'self'"]);
    assert.deepEqual(d['form-action'], ["'self'"]);
    assert.deepEqual(d['frame-ancestors'], ["'none'"]);
    assert.deepEqual(d['connect-src'], ["'self'"]);
    assert.ok(d['style-src'].includes('https://cdn.jsdelivr.net'), 'the Pretendard style sheet');
    assert.ok(d['font-src'].includes('https://cdn.jsdelivr.net'), 'the Pretendard font files');
  });
  for (const page of ['/read.html', '/read.html?child=1', '/measure.html']) {
    await t.test(`${page} loads the eye tracker: eval is allowed there`, async () => {
      const d = directives(await get(page));
      assert.deepEqual(d['script-src'], ["'self'", "'unsafe-eval'", "'wasm-unsafe-eval'"]);
      assert.ok(d['media-src'].includes('blob:') && d['worker-src'].includes('blob:'));
    });
  }
  for (const p of ['/', '/index.html', '/report.html', '/api/me', '/api/children', '/sso?t=x', '/js/read.js']) {
    await t.test(`${p}: policy present, no eval`, async () => {
      const d = directives(await get(p));
      assert.deepEqual(d['script-src'], ["'self'"]);
    });
  }
  for (const p of ['/no-such-page.html', '/READ.HTML/x']) {
    await t.test(`${p}: Express's own not-found page allows nothing at all`, async () => {
      const res = await get(p);
      assert.equal(res.status, 404);
      assert.deepEqual(directives(res), { 'default-src': ["'none'"] });
    });
  }
  await t.test('no page has an inline script or inline event handler the policy would block', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const dir = path.join(__dirname, '../public');
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.html'))) {
      const html = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${f}: inline <script>`);
      assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${f}: inline event handler`);
      for (const m of html.matchAll(/<(?:script|link)[^>]*(?:src|href)="(https?:\/\/[^"]+)"/gi)) {
        assert.match(m[1], /^https:\/\/cdn\.jsdelivr\.net\//, `${f}: ${m[1]} is not allowed by the policy`);
      }
    }
  });
});
