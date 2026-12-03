'use strict';
// read.html design layer (public/css/read.css): the styles must stay colour/decoration-only on the
// reading text, and the markup the scripts rely on must stay in place.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (rel) => fs.readFileSync(path.join(PUBLIC, rel), 'utf8');

test('read.html loads read.css after app.css and keeps the ids the scripts use', () => {
  const html = read('read.html');
  const app = html.indexOf('/css/app.css');
  const own = html.indexOf('/css/read.css');
  assert.ok(app > 0 && own > app, 'read.css comes after app.css');
  for (const id of ['s-loading', 's-error', 'error-title', 'error-text', 's-consent', 's-setup', 'child-code', 'child-line',
    'kind-choice', 'passage-select', 'size-choice', 'practice', 'setup-error', 'start', 's-ready', 'calibrate',
    's-sending', 's-fail', 'fail-text', 'retry', 's-finish', 'passage-wrap', 'passage', 'done-bar', 'begin', 'next', 'done']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  // the practice note is shown by a sibling selector, so it must follow #begin
  assert.ok(html.indexOf('id="practice-note"') > html.indexOf('id="begin"'));
  // the child sees no scores on the finish screen
  const finish = html.slice(html.indexOf('id="s-finish"'), html.indexOf('id="passage-wrap"'));
  assert.doesNotMatch(finish, /점수|\d+\s*(?:%|점|wpm)/i);
});

test('read.css does not change the geometry of the passage or its words', () => {
  const css = read('css/read.css');
  const geometry = /\b(?:font(?:-size|-family)?|line-height|letter-spacing|word-spacing|padding|margin|width|height|top|left|border(?:-width)?)\s*:/;
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const sel = m[1].trim();
    if (!/#passage(?![-\w])|#passage-wrap|span\.w|\.w\b/.test(sel)) continue;
    assert.doesNotMatch(m[2], geometry, `${sel} sets a layout property`);
  }
  // the bottom bar stays inside the 64px read.js keeps free under the text
  assert.match(read('js/read.js'), /DONE_BAR_PX = 64/);
  assert.match(css, /#done-bar button \{[^}]*white-space: nowrap/);
});

test('read.html: 새 지문 from the academy pool (수준, suggestions, 다른 지문 보기, the student title line)', () => {
  const html = read('read.html');
  for (const id of ['level-field', 'level-select', 'passage-field', 'pool-actions', 'more-passages', 'pool-note',
    'student-passage', 'student-passage-title']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  // the pool controls start hidden (기준 지문 is the default kind) and sit in the first setup card
  assert.match(html, /id="level-field"[^>]*hidden/);
  assert.match(html, /id="pool-actions"[^>]*hidden/);
  assert.match(html, /id="student-passage"[^>]*hidden/);
  const card = html.slice(html.indexOf('id="kind-choice"'), html.indexOf('id="size-choice"'));
  for (const id of ['level-select', 'passage-select', 'more-passages', 'student-passage']) assert.ok(card.includes(`id="${id}"`), id);
  assert.ok(card.indexOf('id="level-select"') < card.indexOf('id="passage-select"'), '수준 before 지문');
  assert.match(card, />수준 </);
  assert.match(card, />다른 지문 보기</);
  assert.match(card, /오늘 읽을 글/);
});

test('read.js: pool passages come from the suggestions API and only the chosen one is fetched in full', () => {
  const js = read('js/read.js');
  assert.match(js, /\/api\/children\/\$\{child\.id\}\/passage-suggestions\?/);
  assert.match(js, /\/api\/passages\/\$\{encodeURIComponent\(id\)\}\?gradeBand=/);
  // the full text is asked for in one place only: when 시작 is pressed for the selected passage
  assert.equal(js.match(/\/api\/passages\/\$\{/g).length, 1);
  assert.match(js, /passage = await chosenPassage\(\$\('passage-select'\)\.value\)/);
  // a student gets no choice UI
  assert.match(js, /dataset\.role !== 'student'/);
  for (const id of ['kind-choice', 'level-field', 'passage-field', 'pool-actions']) assert.ok(js.includes(`'${id}'`), id);
  // text goes in with textContent / h() only
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|outerHTML/);
  // 해요체 copy
  assert.match(js, /다른 수준을 골라 주세요\./);
  assert.match(js, /지문을 불러오지 못했어요/);
});
