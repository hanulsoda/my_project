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

// Figma 133:771 (20 Measurement flow, 묶음/8). A student whose child already has the day's 20
// readings gets 429 from the upload; trying again cannot work, so there is no retry button.
test('a student over the day\'s upload limit sees a plain notice, not the retry screen', () => {
  const html = read('read.html');
  const from = html.indexOf('id="s-limit"');
  assert.ok(from > html.indexOf('id="s-fail"') && from < html.indexOf('id="s-finish"'), 's-limit sits between s-fail and s-finish');
  const limit = html.slice(from, html.indexOf('id="s-finish"'));
  assert.match(limit, /<h1 class="heading">오늘은 더 저장할 수 없어요<\/h1>/);
  assert.match(limit, /<p class="lead">오늘 저장할 수 있는 횟수를 모두 썼어요\. 방금 읽은 기록은 저장되지 않았어요\.<\/p>/);
  assert.match(limit, /<p class="muted">선생님께 이 화면을 보여 주세요\.<\/p>/);
  assert.doesNotMatch(limit, /<button/);

  const js = read('js/read.js');
  assert.match(js, /const SCREENS = \[[^\]]*'s-limit'[^\]]*\]/, 'show() can hide it again');
  const up = js.slice(js.indexOf('async function upload()'), js.indexOf('// Staff only: the two'));
  const limitAt = up.indexOf("err.status === 429");
  assert.ok(limitAt > 0 && limitAt < up.indexOf("show('s-fail')"), '429 is decided before the retry screen');
  assert.match(up, /if \(err\.status === 429\) \{ payload = null; stopCamera\(\); return show\('s-limit'\); \}/);

  const css = read('css/read.css');
  assert.match(css, /#s-fail, #s-limit, #s-finish \{ background: var\(--reading-bg\)/);
  assert.match(css, /#s-fail \.lead, #s-limit \.lead \{ max-width: 560px; \}/);
  // the closing line of both screens is 16px/1.6 with no paragraph margins in Figma (32:2221, 133:771)
  assert.match(css, /#s-fail \.muted, #s-limit \.muted \{ font-size: 16px; line-height: 1\.6; margin: 0; \}/);

  const map = JSON.parse(fs.readFileSync(path.join(PUBLIC, '..', 'docs', 'figma-map.json'), 'utf8'));
  const block = map.blocks.find((b) => b.code === 'public/read.html#s-limit');
  assert.deepEqual(block && block.figma, ['133:771']);
});
