'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startTestServer } = require('./helpers');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (rel) => fs.readFileSync(path.join(PUBLIC, rel), 'utf8');
const jsFiles = () => fs.readdirSync(path.join(PUBLIC, 'js')).filter((f) => f.endsWith('.js'));

const { groupLines, fitFontPx } = require('../public/js/layout.js');
const { ballPosition } = require('../public/js/calibrate.js');
const { startCapture, MAX_SAMPLES } = require('../public/js/capture.js');

// Raw GET that keeps the path exactly as given (fetch would normalise "/../").
function rawGet(baseUrl, rawPath) {
  const u = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    http.get({ host: u.hostname, port: u.port, path: rawPath }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

test('groupLines', async (t) => {
  await t.test('clean 3-line input: lines 0,1,2 and reading-order i', () => {
    const boxes = [];
    for (let line = 0; line < 3; line++) {
      for (let k = 0; k < 4; k++) boxes.push({ x: 40 + k * 90, y: 100 + line * 64, w: 80, h: 32 });
    }
    const out = groupLines(boxes);
    assert.equal(out.length, 12);
    out.forEach((b, idx) => {
      assert.equal(b.i, idx);
      assert.equal(b.line, Math.floor(idx / 4));
    });
  });

  await t.test('shuffled and jittered input still groups by line and orders by x within a line', () => {
    const jitter = [0, 3, -2, 4, -3, 1, 2, -4, 0, 3, -1, 2];
    const boxes = [];
    let n = 0;
    for (let line = 0; line < 3; line++) {
      for (let k = 0; k < 4; k++) {
        boxes.push({ x: 40 + k * 90, y: 100 + line * 64 + jitter[n], w: 80, h: 32, tag: `${line}-${k}` });
        n++;
      }
    }
    const shuffled = [5, 11, 0, 7, 2, 9, 4, 1, 10, 6, 3, 8].map((k) => boxes[k]);
    const out = groupLines(shuffled);
    assert.deepEqual(out.map((b) => b.tag), boxes.map((b) => b.tag));
    out.forEach((b, idx) => {
      assert.equal(b.i, idx);
      assert.equal(b.line, Math.floor(idx / 4));
    });
  });

  await t.test('a short box (punctuation-like) stays on its line; other fields are kept', () => {
    const out = groupLines([
      { x: 0, y: 100, w: 80, h: 32 },
      { x: 90, y: 108, w: 10, h: 16 }, // centre 116 vs 116
      { x: 0, y: 164, w: 80, h: 32 },
    ]);
    assert.deepEqual(out.map((b) => b.line), [0, 0, 1]);
    assert.equal(out[1].w, 10);
  });

  await t.test('does not mutate its input; empty and single inputs are fine', () => {
    const input = [{ x: 5, y: 5, w: 10, h: 10 }];
    const out = groupLines(input);
    assert.deepEqual(input, [{ x: 5, y: 5, w: 10, h: 10 }]);
    assert.deepEqual(out, [{ x: 5, y: 5, w: 10, h: 10, line: 0, i: 0 }]);
    assert.deepEqual(groupLines([]), []);
  });
});

test('fitFontPx', async (t) => {
  // Synthetic layout: one box whose bottom edge is 20x the font size.
  const measureWith = (calls) => (f) => { calls.push(f); return [{ x: 0, y: 0, w: 100, h: f * 20 }]; };

  await t.test('fits at full size: unchanged, measured once', () => {
    const calls = [];
    const r = fitFontPx({ passageFontPx: 32, usableW: 800, usableH: 700, measure: measureWith(calls) });
    assert.deepEqual(r, { ok: true, fontPx: 32 });
    assert.deepEqual(calls, [32]);
  });

  await t.test('does not fit at full size but fits after shrinking: largest size that fits, at least the floor', () => {
    const r = fitFontPx({ passageFontPx: 32, usableW: 800, usableH: 600, measure: measureWith([]) });
    assert.equal(r.ok, true);
    assert.equal(r.fontPx, 30); // 30 * 20 = 600 fits, 31 does not
    assert.ok(r.fontPx < 32 && r.fontPx >= 0.85 * 32 - 1);
  });

  await t.test('cannot fit even at the floor: failure result, never shrinks below the floor', () => {
    const calls = [];
    const r = fitFontPx({ passageFontPx: 32, usableW: 800, usableH: 400, measure: measureWith(calls) });
    assert.equal(r.ok, false);
    assert.equal(Math.min(...calls), 28, 'floor is 85% of 32, rounded up');
    assert.equal(r.fontPx, 28);
  });

  await t.test('floor is never below 16px', () => {
    const calls = [];
    const r = fitFontPx({ passageFontPx: 18, usableW: 800, usableH: 10, measure: measureWith(calls) });
    assert.equal(r.ok, false);
    assert.equal(Math.min(...calls), 16);
    const small = [];
    fitFontPx({ passageFontPx: 14, usableW: 800, usableH: 10, measure: measureWith(small) });
    assert.ok(Math.min(...small) >= 14, 'a passage already below 16px is never shrunk further');
  });

  await t.test('width overflow and off-screen (negative) boxes also count as not fitting', () => {
    assert.equal(fitFontPx({ passageFontPx: 20, usableW: 50, usableH: 9999, measure: measureWith([]) }).ok, false);
    assert.equal(fitFontPx({ passageFontPx: 20, usableW: 800, usableH: 9999, measure: () => [{ x: -3, y: 0, w: 10, h: 10 }] }).ok, false);
  });
});

test('ballPosition stays on screen and sweeps the whole screen', () => {
  const w = 1000;
  const h = 600;
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (let k = 0; k <= 200; k++) {
    const p = ballPosition(k / 200, w, h);
    assert.ok(p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h, `in bounds at ${k}`);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  assert.ok(minX < w * 0.2 && maxX > w * 0.8, 'covers horizontally');
  assert.ok(minY < h * 0.25 && maxY > h * 0.75, 'covers vertically');
  assert.deepEqual(ballPosition(-1, w, h), ballPosition(0, w, h));
  assert.deepEqual(ballPosition(2, w, h), ballPosition(1, w, h));
});

test('startCapture records {t,x,y} relative to start and null for no gaze', () => {
  let listener = null;
  const fake = { setGazeListener(fn) { listener = fn; return this; } };
  let clock = 5000;
  const cap = startCapture(fake, () => clock);
  clock = 5016; listener({ x: 100.5, y: 200.5 }, 16);
  clock = 5033; listener(null, 33);
  clock = 5050; listener({ x: NaN, y: 10 }, 50);
  const original = listener;
  const samples = cap.stop();
  assert.deepEqual(samples, [
    { t: 16, x: 100.5, y: 200.5 },
    { t: 33, x: null, y: null },
    { t: 50, x: null, y: null },
  ]);
  // After stop() the listener is detached: late callbacks are ignored.
  clock = 6000; original({ x: 1, y: 1 });
  assert.equal(cap.stop().length, 3, 'stop is idempotent and recording is closed');
  assert.ok(MAX_SAMPLES <= 100000, 'never exceeds the server upload limit');
});

test('static serving', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);

  await t.test('pages and vendored WebGazer are served', async () => {
    for (const p of ['/read.html', '/children.html', '/report.html', '/invite.html', '/login.html', '/index.html', '/vendor/webgazer.js', '/css/app.css', '/js/layout.js']) {
      const res = await fetch(srv.url + p);
      assert.equal(res.status, 200, p);
      await res.arrayBuffer();
    }
    const root = await fetch(srv.url + '/');
    assert.equal(root.status, 200);
    assert.match(await root.text(), /href="\/academy"/, 'the front page sends people to the academy site');
  });

  await t.test('face-mesh assets resolve under /vendor/mediapipe', async () => {
    const res = await fetch(srv.url + '/vendor/mediapipe/face_mesh/face_mesh.js');
    assert.equal(res.status, 200);
    await res.arrayBuffer();
  });

  await t.test('static does not shadow /api: unknown API path is not the index page, guards still apply', async () => {
    const bad = await fetch(srv.url + '/api/definitely-not-a-route');
    assert.equal(bad.status, 404);
    assert.doesNotMatch(await bad.text(), /<form|로그인/, 'must not fall through to index.html');
    const guarded = await fetch(srv.url + '/api/children');
    assert.equal(guarded.status, 401);
    assert.equal((await guarded.json()).error, 'login required');
  });

  await t.test('dotfiles and traversal are not served; no directory listing', async () => {
    const dot = path.join(PUBLIC, '.frontend-test-secret');
    fs.writeFileSync(dot, 'TOP-SECRET');
    try {
      const res = await fetch(srv.url + '/.frontend-test-secret');
      assert.equal(res.status, 404);
      assert.doesNotMatch(await res.text(), /TOP-SECRET/);
    } finally {
      fs.rmSync(dot, { force: true });
    }
    for (const raw of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/package.json', '/js/../../package.json', '/%2e%2e%2f%2e%2e%2fserver/app.js']) {
      const r = await rawGet(srv.url, raw);
      assert.ok(r.status >= 400, `${raw} -> ${r.status}`);
      assert.doesNotMatch(r.body, /"name": "eye-tracker"|createApp/, raw);
    }
    const listing = await rawGet(srv.url, '/js/');
    assert.doesNotMatch(listing.body, /layout\.js/);
    const vendor = await rawGet(srv.url, '/vendor/');
    assert.doesNotMatch(vendor.body, /webgazer\.js/);
  });
});

test('GET /api/me', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);

  await t.test('401 when not logged in', async () => {
    const res = await fetch(srv.url + '/api/me');
    assert.equal(res.status, 401);
  });

  await t.test('returns email, role and the password-login flag only', async () => {
    for (const role of ['teacher', 'admin']) {
      const cookie = await srv.loginAs(role);
      const res = await fetch(srv.url + '/api/me', { headers: { cookie } });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.role, role);
      assert.match(body.email, new RegExp(`^${role}-\\d+@example\\.test$`));
      assert.deepEqual(Object.keys(body).sort(), ['email', 'launchStudentId', 'passwordLogin', 'role']);
      assert.equal(body.launchStudentId, null, 'no academy launch for a password login');
      assert.equal(body.passwordLogin, true, 'the test harness turns the break-glass flag on');
    }
  });
});

test('report.html is parent-safe', () => {
  const html = read('report.html');
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /선별 지표/);
  assert.match(html, /@media print/);
  assert.match(html, /<html lang="ko">/);
  assert.doesNotMatch(html, /https?:\/\//, 'no absolute URLs at all in the page source');
  // Every external reference is same-origin (root-relative), never protocol-relative.
  for (const m of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    assert.match(m[1], /^\/(?!\/)/, `non-local reference: ${m[1]}`);
  }
  assert.doesNotMatch(html, /@import|url\(\s*['"]?https?:/);
});

test('report script loads nothing third-party and shows the response disclaimer', () => {
  const src = read('js/report.js');
  assert.match(src, /\.disclaimer/, 'disclaimer text comes from the response');
  assert.match(src, /410[\s\S]*만료되었거나 폐기된 링크입니다/);
  assert.match(src, /404[\s\S]*존재하지 않는 링크입니다/);
  assert.doesNotMatch(src, /detail === 'line'/, 'detail is always "line" now: it cannot decide reference-only mode');
  assert.match(src, /view\.referenceOnly/, 'reference-only mode comes from reportDisplay (reliable === false)');
  assert.match(read('report.html'), /참고용/);
  assert.match(src, /no-referrer|credentials/, 'report fetch must not send the teacher cookie');
  assert.doesNotMatch(src, /import\(|new Image|createElement\('script'\)|createElement\("script"\)/);
});

test('the 참고용 note says no line figures are shown', () => {
  const html = read('report.html');
  const note = html.match(/<p id="ref-note"[^>]*>([^<]*)<\/p>/)[1];
  assert.match(note, /건너뛴 줄/);
  assert.match(note, /줄 단위 결과/);
});

test('the per-word dwell strip is gone from the report; long-dwell lines are shown instead', () => {
  const html = read('report.html');
  assert.doesNotMatch(html, /words-card|단어별 머문 시간/);
  assert.doesNotMatch(read('js/report.js'), /dwellStrip|dwellMsByWord/);
  assert.doesNotMatch(read('js/charts.js'), /dwellStrip/);
  assert.match(read('js/metrics-view.js'), /오래 머문 줄/);
});

test('teacher session list has a "다시 분석" button that calls the reanalyze endpoint', () => {
  const src = read('js/children.js');
  assert.match(src, /다시 분석/);
  assert.match(src, /api\.post\(`\/api\/sessions\/\$\{[^}]+\}\/reanalyze`/);
  // the trend on screen is rebuilt from the server after a reanalysis
  const handler = src.slice(src.indexOf('/reanalyze`'));
  assert.match(handler.slice(0, 600), /onReanalyzed\(\)/);
  assert.match(src, /sessionRow\(s, refreshTrend\)/);
  assert.match(src, /async function refreshTrend[\s\S]{0,400}\/trend`/);
  // two reanalyses close together: only the latest trend response may redraw the chart
  const fn = src.slice(src.indexOf('async function refreshTrend'), src.indexOf('async function refreshTrend') + 500);
  assert.match(fn, /const ticket = \+\+trendTicket/);
  assert.match(fn, /if \(ticket !== trendTicket\) return/);
  // the coach reads the same records, so its panel is asked for again too (latest answer only)
  assert.match(fn, /coach\.load\(askCoach\(\)\)/);
  const panel = src.slice(src.indexOf('function coachPanel('), src.indexOf('function coachPanel(') + 1800);
    assert.match(panel, /const ticket = \+\+coachTicket/);
  assert.match(panel, /if \(ticket !== coachTicket \|\| !coach \|\| typeof coach !== 'object'\) return/);
  assert.match(panel, /return \{ panel, load \}/);
});

test('public/js never writes HTML strings (XSS-proof by construction)', () => {
  const files = jsFiles();
  assert.ok(files.length >= 8, 'expected the front-end modules to exist');
  for (const f of files) {
    const src = read(`js/${f}`);
    assert.doesNotMatch(src, /\.(?:inner|outer)HTML\s*(?:\+?=|\))/, `${f}: innerHTML/outerHTML assignment`);
    assert.doesNotMatch(src, /insertAdjacentHTML|document\.write|\beval\(|new Function\(/, `${f}: HTML/code injection API`);
  }
  for (const page of fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html'))) {
    const html = read(page);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[^<]/, `${page}: inline script`);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${page}: inline event handler`);
  }
});

test('read.html wires WebGazer locally and keeps video off the network', () => {
  const html = read('read.html');
  assert.match(html, /src="\/vendor\/webgazer\.js"/);
  assert.doesNotMatch(html, /https?:\/\//);
  const src = read('js/read.js');
  assert.match(src, /saveDataAcrossSessions\(false\)/);
  assert.match(src, /faceMeshSolutionPath/);
  assert.match(src, /pagehide/);
  assert.doesNotMatch(src, /toDataURL|captureStream|MediaRecorder|drawImage/, 'no frame grabbing in the reading flow');
});

// ---- reading aids wired into the reading screen (read.js). Source-level SMOKE checks only: the
// behaviour itself is covered by the pure helpers in tests/pace-band.test.js and tests/chunks.test.js
// and by the browser check of the reading-aids plan.

const readJs = () => read('js/read.js');
const fnBody = (src, head) => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} exists`);
  const next = src.slice(at + head.length).search(/\n  (?:async )?function |\n  \/\/ ----/);
  return src.slice(at, next < 0 ? undefined : at + head.length + next);
};

test('wiring smoke check: read.js reads aid only for staff (via parseAid) and the student never gets it', () => {
  const js = readJs();
  assert.match(js, /aid = parseAid\(location\.search, isStaffRole\(document\.documentElement\.dataset\.role\)\)/);
  assert.doesNotMatch(js, /parseAid\([^;]*!== 'student'/, 'staff is an allow-list of role names, not "anything but student"');
  assert.match(js, /isStaffRole,/, 'read.js takes isStaffRole from window.ReadingApp');
  // the only place the address aid is read is parseAid
  assert.doesNotMatch(js, /get\('aid'\)/);
  assert.match(js, /parseAid,/, 'read.js takes parseAid from window.ReadingApp');
});

test('wiring smoke check: read.js sends the effective aid in the upload payload', () => {
  const body = fnBody(readJs(), 'async function onDone()');
  assert.match(body, /payload = \{ passageId: passage\.id, screen, words, samples, aid, uploadId: crypto\.randomUUID\(\) \}/);
});

test('wiring smoke check: read.js stops the pace band on page change, finish, and every screen change or error', () => {
  const js = readJs();
  const stopBand = fnBody(js, 'function stopBand()');
  assert.match(stopBand, /paceBand\.stop\(\)/);
  assert.match(stopBand, /paceBand = null/);
  const startBand = fnBody(js, 'function startBand(boxes)');
  assert.ok(startBand.indexOf('stopBand()') >= 0 && startBand.indexOf('stopBand()') < startBand.indexOf('startPaceBand('), 'the previous band is stopped before a new one starts');
  // page change: showPage starts the band of the page it shows (which stops the previous one)
  assert.match(fnBody(js, 'function showPage(n)'), /startBand\(boxes\)/);
  assert.match(fnBody(js, 'function onNext()'), /stopBand\(\)/);
  // finish: the band goes before the upload and the result screens
  assert.match(fnBody(js, 'async function onDone()'), /stopBand\(\)/);
  // every screen change (result, failure, error, consent, calibration) and leaving the page
  assert.match(fnBody(js, 'function show(id)'), /stopBand\(\)/);
  assert.match(fnBody(js, 'function stopCamera()'), /stopBand\(\)/);
  assert.match(js, /addEventListener\('pagehide', stopCamera\)/);
  // beginReading starts clean and shows the band for the first page / the base-size passage
  const begin = fnBody(js, 'function beginReading()');
  assert.match(begin, /stopBand\(\)/);
  assert.match(begin, /startBand\(/);
});

test('wiring smoke check: chunk marks are applied per page after the layout and never change the uploaded boxes', () => {
  const js = readJs();
  const marks = fnBody(js, 'function markChunks(words)');
  assert.match(marks, /chunkEnds\(words\)/);
  assert.match(marks, /applyChunkMarks\(/);
  assert.match(fnBody(js, 'function showPage(n)'), /markChunks\(/);
  assert.match(fnBody(js, 'function beginReading()'), /markChunks\(/);
  // marks come after the boxes were measured: layoutPassage / showFillText first, then markChunks
  const page = fnBody(js, 'function showPage(n)');
  assert.ok(page.indexOf('showFillText(') < page.indexOf('markChunks('));
  // the practice text gets neither marks nor band
  const practice = fnBody(js, 'function showPractice()');
  assert.doesNotMatch(practice, /markChunks|startBand/);
});

test('wiring smoke check: a failed coach request leaves the child screen without an error (paceBase null)', () => {
  const js = readJs();
  const load = fnBody(js, 'async function loadPaceBase()');
  assert.match(load, /\/api\/children\/\$\{child\.id\}\/coach/);
  assert.match(load, /catch \{\s*return null;/);
  assert.doesNotMatch(load, /showError|setupError|throw/);
  // only a teacher/director session with a band aid asks at all
  assert.match(js, /usesPace\(\) \? loadPaceBase\(\)/);
  assert.match(js, /paceWpm\(base, \{ w: window\.innerWidth, h: window\.innerHeight \}, child\.gradeBand\)/);
});

test('wiring smoke check: the aid line (ready-aid) exists in read.html, is teacher-only, hidden at first, and is set with textContent', () => {
  const html = read('read.html');
  const m = html.match(/<p id="ready-aid"[^>]*>/);
  assert.ok(m, 'ready-aid paragraph');
  assert.match(m[0], /class="ready-teacher teacher-only"/);
  assert.match(m[0], /\shidden\b/);
  assert.ok(html.indexOf('id="ready-aid"') > html.indexOf('id="ready-profile"'), 'next to ready-profile');
  const js = readJs();
  assert.match(fnBody(js, 'function enterReady()'), /\$\('ready-aid'\)\.textContent = aidLine\(aid, paceInfo\)/);
  assert.match(fnBody(js, 'function enterReady()'), /\$\('ready-aid'\)\.hidden = aid === 'none'/);
});

test('wiring smoke check: onStart bounds the coach wait with PACE.COACH_WAIT_MS and stops if the camera was stopped meanwhile', () => {
  const body = fnBody(readJs(), 'async function onStart()');
  const wait = body.indexOf('await withTimeout(paceBaseReq, PACE.COACH_WAIT_MS, null)');
  assert.ok(wait > 0, 'the saved-record wait is bounded');
  assert.doesNotMatch(body, /await paceBaseReq/);
  const guard = body.indexOf('if (!cameraOn) return;');
  assert.ok(guard > wait && guard < body.indexOf('enterReady()'), 'cameraOn guard after the await, before enterReady');
  // a 401 stays silent: no redirect for the coach request
  assert.match(fnBody(readJs(), 'async function loadPaceBase()'), /\{ noRedirect: true \}/);
});

// ---- 선생님이 본 것 / 참고용 이유 (wiring smoke checks; the logic is unit-tested in issue-text.test.js) ----
test('smoke: children.js sends {observation} via PATCH (no login redirect), only on line-level cards, re-made after 다시 분석', () => {
  const js = read('js/children.js');
  assert.match(js, /buildObservationControl\(s\.observation, async \(values\) => \{[\s\S]*api\.patch\(`\/api\/sessions\/\$\{s\.id\}`, \{ observation: values \}, \{ noRedirect: true \}\)/);
  assert.match(js, /s\.observation = res\.observation/);
  assert.match(js, /issueText\(s\.metrics && s\.metrics\.issues\)/);
  assert.match(js, /sessionState\(s\.metrics\) === 'reference'/, 'the reason line is for 참고용 cards only');
  const row = fnBody(js, 'function observationRow(s)');
  assert.match(row, /if \(!canObserve\(s\.metrics\)\) return h\('div', \{ class: 't-obs-row', hidden: true \}\)/, 'legacy cards get an empty, hidden placeholder');
  const card = fnBody(js, 'function sessionRow(s, onReanalyzed)');
  assert.match(card, /let obsRow = observationRow\(s\);/);
  assert.match(card, /const freshObs = observationRow\(s\);\s*obsRow\.replaceWith\(freshObs\);\s*obsRow = freshObs;/, 're-made after 다시 분석');
  const src = read('js/issue-text.js');
  const dom = fnBody(src, 'function buildObservationControl(');
  assert.match(dom, /createObservationController\(/, 'the DOM builder drives the reducer through the controller');
  assert.match(dom, /ctl\.press\(g\.key, value\)/);
  assert.doesNotMatch(dom, /await|save\(/, 'no save logic in the DOM builder');
  assert.doesNotMatch(src, /innerHTML/);
  assert.match(read('children.html'), /\/js\/issue-text\.js[\s\S]*\/js\/children\.js/);
});

test('smoke: read.html finish screen observation block is teacher-only; PATCH has no login redirect; a 401 gets the record-card hint', () => {
  const html = read('read.html');
  const finish = html.slice(html.indexOf('id="s-finish"'), html.indexOf('id="passage-wrap"'));
  assert.match(finish, /<div id="finish-obs" class="finish-obs teacher-only" hidden><\/div>/);
  assert.ok(html.indexOf('/js/issue-text.js') > html.indexOf('/js/dom.js') && html.indexOf('/js/issue-text.js') < html.indexOf('/js/read.js'));
  const js = read('js/read.js');
  assert.match(js, /isStaffRole\(document\.documentElement\.dataset\.role\)[\s\S]*!res \|\| !res\.id/);
  const fin = fnBody(js, 'function showFinishObservation(res)');
  assert.match(fin, /buildObservationControl\(null, async \(values\) => \(await api\.patch\(`\/api\/sessions\/\$\{res\.id\}`, \{ observation: values \}, \{ noRedirect: true \}\)\)\.observation, \{ failHint: finishFailHint \}\)/);
  assert.match(js, /const finishFailHint = \(err\) => \(err && err\.status === 401 \? '로그인이 끝났으면 아이 기록 카드에서 적을 수 있어요\.' : ''\);/);
  assert.match(read('css/read.css'), /\.obs-btn \{[^}]*min-height: 48px/);
});

test('smoke: the finish screen shows before the staff add-on, and a throw in the add-on only hides it', () => {
  const up = fnBody(readJs(), 'async function upload()');
  const shown = up.indexOf("show('s-finish')");
  const addOn = up.indexOf('showFinishObservation(res)');
  assert.ok(shown > 0 && addOn > shown, 'show first, add-on after');
  assert.match(up, /try \{\s*showFinishObservation\(res\);\s*\} catch \(err\) \{\s*const box = \$\('finish-obs'\);\s*if \(box\) box\.hidden = true;\s*console\.warn\('\[Observation\] /);
});

test('smoke: read.js never shows metrics on the finish screen', () => {
  const js = read('js/read.js');
  const up = js.slice(js.indexOf('async function upload()'), js.indexOf('// ---- saved check'));
  assert.doesNotMatch(up, /res\.metrics|\.issues|wpm|reliable|참고용|issueText/);
  assert.match(up, /show\('s-finish'\)/);
});

test('every page that uses app.css loads the tokens it is written with, first', () => {
  // app.css takes every colour and border from tokens.css; without it inputs and buttons are drawn with no box at all.
  const dir = path.join(__dirname, '..', 'public');
  const pages = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
  const users = pages.filter((f) => read(f).includes('href="/css/app.css"'));
  assert.ok(users.includes('login.html') && users.includes('invite.html'));
  for (const f of users) {
    const html = read(f);
    const tokens = html.indexOf('href="/css/tokens.css"');
    assert.ok(tokens !== -1 && tokens < html.indexOf('href="/css/app.css"'), `${f} loads tokens.css before app.css`);
  }
});

test('the child list draws "최근 측정" and the tiles from the list itself: one request, no per-child session store', () => {
  const src = read('js/children.js');
  assert.equal(fs.existsSync(path.join(PUBLIC, 'js/sessions-store.js')), false);
  assert.doesNotMatch(read('children.html'), /sessions-store/);
  assert.doesNotMatch(src + read('js/teacher-view.js'), /trackLastMeasured|lastMeasuredAt|sessionLists|getSessions|createSessionsStore/);
  const cell = src.slice(src.indexOf('function recentCell'), src.indexOf('function keyFirst'));
  assert.doesNotMatch(cell, /skeleton|api\.get/);
  assert.match(cell, /latestSummary\(child\.latest && \[child\.latest\]\)/);
  assert.match(src, /summaryTiles\(children, Date\.now\(\)\)/);
  // the delete warning counts that one child's sessions when it is asked for
  const del = src.slice(src.indexOf('async function deleteChild'), src.indexOf('function renderChips'));
  assert.match(del, /api\.get\(`\/api\/children\/\$\{child\.id\}\/sessions`\)/);
  // every reload is the same single list request
  assert.doesNotMatch(src, /load\(\{/);
});

// Figma 28:211 (the note at the start) and 28:224 / 28:238 (no note). Seen in a browser: on the bottom
// row the ball ran across the note for about a second, at 1024x768 and at 768x1024.
test('the ball-following note is taken away after 3 seconds, before the ball reaches the bottom row', async (t) => {
  const { runBallCalibration, CALIBRATION_NOTE_MS, CALIBRATION_SECONDS } = require('../public/js/calibrate.js');
  const made = [];
  const el = () => {
    const e = { className: '', style: {}, on: new Set(), kids: [], append(...k) { e.kids.push(...k); }, appendChild(k) { e.kids.push(k); }, remove() { e.removed = true; } };
    e.classList = { add: (c) => e.on.add(c) };
    made.push(e);
    return e;
  };
  const frames = [];
  const before = { document: global.document, window: global.window, raf: global.requestAnimationFrame };
  global.document = { createElement: el, querySelector: () => null, body: el() };
  global.window = { innerWidth: 1024, innerHeight: 768 };
  global.requestAnimationFrame = (fn) => frames.push(fn);
  t.after(() => { global.document = before.document; global.window = before.window; global.requestAnimationFrame = before.raf; });

  const fastest = Math.min(...Object.values(CALIBRATION_SECONDS));
  const t0 = performance.now();
  const done = runBallCalibration({ recordScreenPosition() {} }, { seconds: fastest });
  const note = made.find((e) => e.className === 'calib-note');
  const step = (ms) => frames.shift()(t0 + ms);
  step(100);
  assert.ok(!note.on.has('gone'), 'the note is there at the start');
  step(CALIBRATION_NOTE_MS - 100);
  assert.ok(!note.on.has('gone'));
  step(CALIBRATION_NOTE_MS + 100);
  assert.ok(note.on.has('gone'), 'gone after 3 seconds');
  assert.equal(CALIBRATION_NOTE_MS, 3000);
  // The bottom row starts at waypoint 6 of 10; the fade (0.4s) is over well before that at any speed.
  assert.ok(CALIBRATION_NOTE_MS + 400 < 0.6 * fastest * 1000);
  step(fastest * 1000 + 100);
  await done;

  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
  assert.match(css, /\.calib-note \{[^}]*transition: opacity \.4s;[^}]*\}/);
  assert.match(css, /\.calib-note\.gone \{ opacity: 0; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.calib-note \{ transition: none; \} \}/);
  const map = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'figma-map.json'), 'utf8'));
  const block = map.blocks.find((b) => b.code === 'public/js/calibrate.js#NOTE_MS');
  assert.deepEqual(block && block.figma, ['28:211', '28:224', '28:238', '28:252']);
});

// The vendored WebGazer regression keeps only its newest 50 training points (public/vendor/webgazer.js,
// InitRegression: DataWindow(50), a ring buffer). Training every 60 ms fed it 130-200 points, so only
// the last ~3 seconds of the path survived: nothing from the top-right or the bottom-left corner.
test('ball calibration: the points the tracker keeps cover the whole path, at every speed', async (t) => {
  const { runBallCalibration, CALIBRATION_SECONDS } = require('../public/js/calibrate.js');
  const el = () => ({ className: '', style: {}, classList: { add() {} }, append() {}, appendChild() {}, remove() {} });
  const frames = [];
  const before = { document: global.document, window: global.window, raf: global.requestAnimationFrame };
  const W = 1024;
  const H = 768;
  global.document = { createElement: el, querySelector: () => null, body: el() };
  global.window = { innerWidth: W, innerHeight: H };
  global.requestAnimationFrame = (fn) => frames.push(fn);
  t.after(() => { global.document = before.document; global.window = before.window; global.requestAnimationFrame = before.raf; });

  const KEPT = 50;
  for (const [band, seconds] of Object.entries(CALIBRATION_SECONDS)) {
    const fed = [];
    const t0 = performance.now();
    const done = runBallCalibration({ recordScreenPosition: (x, y) => fed.push([x / W, y / H]) }, { seconds });
    for (let ms = 16; frames.length; ms += 1000 / 60) frames.shift()(t0 + ms);
    await done;
    const kept = fed.slice(-KEPT);
    const near = (px, py) => kept.some(([x, y]) => Math.abs(x - px) < 0.12 && Math.abs(y - py) < 0.12);
    for (const [px, py] of [[0.1, 0.15], [0.5, 0.15], [0.9, 0.15], [0.9, 0.5], [0.5, 0.5], [0.1, 0.5], [0.1, 0.9], [0.5, 0.9], [0.9, 0.9]]) {
      assert.ok(near(px, py), `${band}: nothing kept near (${px}, ${py}); fed ${fed.length}`);
    }
    assert.ok(fed.length >= 40, `${band}: still uses most of the window (${fed.length})`);
  }
});
