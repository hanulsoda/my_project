'use strict';
// Defects found in a read-through of the page scripts (2026-12-04). read.js and children.js are
// page scripts without exports, so most checks here are on their source; the behaviour was
// checked in a real browser (docs/operations.md 11절).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = (rel) => fs.readFileSync(path.join(__dirname, '..', 'public', rel), 'utf8');
// The body of `function name(...) { ... }` (up to the first line that closes it at the same indent).
function body(source, head) {
  const at = source.indexOf(head);
  assert.ok(at >= 0, `missing: ${head}`);
  const indent = source.slice(source.lastIndexOf('\n', at) + 1, at);
  const end = source.indexOf(`\n${indent}}`, at);
  return source.slice(at, end);
}

// A 401 on the upload (a session that ran out while the child read) sent the page to the entry
// page and the reading in memory was lost, although the screen promises it is kept.
test('upload: a signed-out answer keeps the reading on the "저장하지 못했어요" screen', () => {
  const up = body(src('js/read.js'), 'async function upload() {');
  assert.match(up, /api\.post\(`\/api\/children\/\$\{child\.id\}\/sessions`, payload, \{ noRedirect: true, timeoutMs: UPLOAD_TIMEOUT_MS \}\)/);
  const on401 = up.slice(up.indexOf('err.status === 401'));
  assert.ok(up.includes('err.status === 401'), 'the 401 is handled here');
  assert.doesNotMatch(on401.slice(0, on401.indexOf('show(\'s-fail\')')), /payload = null/, 'the reading is kept');
  assert.match(src('js/read.js'), /SIGNED_OUT_TEXT = '로그인 시간이 끝났어요\. 다른 탭에서 다힘 사이트로 다시 들어온 뒤 ‘다시 저장’을 눌러 주세요\.'/);
});

test('api.js: noRedirect leaves the page where it is on a 401, and a request can be given a time limit', async (t) => {
  delete require.cache[require.resolve('../public/js/api.js')];
  const { api } = require('../public/js/api.js');
  const before = { fetch: global.fetch, location: global.location };
  t.after(() => { global.fetch = before.fetch; global.location = before.location; });
  global.location = { href: '/read.html?child=1' };
  global.fetch = async () => ({ status: 401, ok: false, json: async () => ({ error: 'login required' }) });
  await assert.rejects(api.post('/api/children/1/sessions', {}, { noRedirect: true }), (err) => err.status === 401);
  assert.equal(global.location.href, '/read.html?child=1');

  // A request that never answers is given up after timeoutMs, as "cannot reach the server".
  let aborted = false;
  global.fetch = (p, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
  });
  const t0 = Date.now();
  await assert.rejects(api.post('/api/x', {}, { timeoutMs: 50 }), (err) => err.status === 0 && /연결/.test(err.message));
  assert.ok(aborted && Date.now() - t0 < 2000);

  // Without a limit nothing is aborted, and an answer in time is returned as usual.
  global.fetch = async (p, init) => { assert.equal(init.signal, undefined); return { status: 200, ok: true, json: async () => ({ ok: 1 }) }; };
  assert.deepEqual(await api.post('/api/x', {}), { ok: 1 });
  global.fetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: 2 }) });
  assert.deepEqual(await api.post('/api/x', {}, { timeoutMs: 1000 }), { ok: 2 });
});

// "다시 저장" after a lost answer stored the reading twice: the reading now carries one key, made once.
test('upload: the reading gets one upload key when it is finished, not one per attempt', () => {
  const read = src('js/read.js');
  const done = body(read, 'async function onDone() {');
  assert.match(done, /payload = \{ passageId: passage\.id, screen, words, samples, aid, uploadId: newUploadId\(\) \}/);
  assert.doesNotMatch(body(read, 'async function upload() {'), /randomUUID/);
});

// One delete confirmation could delete two children: a second tap on 삭제 (another row) while the
// first was still asking for its record count re-used the open dialog and stacked its listeners.
test('children page: a confirmation that is already open cannot be opened again', () => {
  const dialog = body(src('js/children.js'), 'function confirmDialog({ title, body, ok, items, warn }) {');
  const guard = dialog.indexOf('if (dlg.open) return Promise.resolve(false);');
  assert.ok(guard > 0, 'guard present');
  assert.ok(guard < dialog.indexOf("$('confirm-title').textContent"), 'before the open dialog is rewritten');
});

// The saved-value start ran on top of a start the user had already tapped (two camera starts).
test('reading page: the saved-value start does not run when a start was already asked', () => {
  const read = src('js/read.js');
  assert.match(body(read, 'async function onStart() {'), /^async function onStart\(\) \{\n\s+startAsked = true;/);
  const init = read.slice(read.indexOf('const saved = await loadProfile();'));
  const guard = init.indexOf('if (startAsked) return;');
  assert.ok(guard > 0 && guard < init.indexOf('profile = applyProfile('), 'checked before the saved value is applied');
});

// "색으로 보기 연습" never coloured a word with 지문 기본 크기: the practice text was measured while
// its box was hidden (0x0 word boxes). And the 보정 확인 screen stayed live under practice and reading.
test('reading page: practice measures a displayed text, and no other screen stays under the text', () => {
  const read = src('js/read.js');
  const practice = body(read, 'function showPractice() {');
  assert.ok(practice.indexOf('show(null);') > 0 && practice.indexOf('show(null);') < practice.indexOf('let boxes;'));
  const shown = practice.indexOf("$('passage-wrap').hidden = false;");
  assert.ok(shown > 0 && shown < practice.indexOf('layoutPassage($(\'passage\'), PRACTICE_TEXT)'), 'displayed before it is measured');
  assert.ok(practice.indexOf("classList.add('measuring')") < practice.indexOf('layoutPassage('));
  const begin = body(read, 'function beginReading() {');
  assert.ok(begin.indexOf('show(null);') > 0 && begin.indexOf('show(null);') < begin.indexOf("$('passage-wrap').hidden = false;"));
});

// Leaving the page during the reading (home button, another app, screen lock) left a gap that was
// uploaded as part of an ordinary record; a page restored from the back/forward cache showed the
// text with tracking dead.
test('reading page: leaving during the reading ends it, and a restored page starts over', () => {
  const read = src('js/read.js');
  assert.match(read, /document\.addEventListener\('visibilitychange', \(\) => \{\n\s+if \(document\.visibilityState !== 'hidden' \|\| !capture\) return;/);
  assert.match(read, /showError\('측정이 멈췄어요', '읽는 중에 다른 화면으로 나갔다 와서 이 기록은 쓸 수 없어요\. 처음부터 다시 시작해 주세요\.'\)/);
  assert.match(read, /window\.addEventListener\('pageshow', \(e\) => \{ if \(e\.persisted\) location\.reload\(\); \}\);/);
  assert.match(src('js/measure.js'), /window\.addEventListener\('pageshow', \(e\) => \{ if \(e\.persisted\) location\.reload\(\); \}\);/);
});

// crypto.randomUUID is missing on iOS before 15.4: the key was made in onDone, so a finished reading
// threw there and was lost. The key now comes from newUploadId, which falls back to getRandomValues.
test('upload key: made without crypto.randomUUID too, and the server accepts its shape', () => {
  const vm = require('node:vm');
  const fnSrc = body(src('js/read.js'), 'function newUploadId() {') + '\n}'; // body() stops before the closing brace
  const make = (cryptoObj) => vm.runInNewContext(`(${fnSrc.replace(/^function newUploadId/, 'function')})`, { crypto: cryptoObj, Uint8Array });
  const fallback = make({ getRandomValues: (a) => a.fill(0xab) });
  const id = fallback();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(make({ randomUUID: () => 'native', getRandomValues: () => assert.fail('native one is used') })(), 'native');
});
