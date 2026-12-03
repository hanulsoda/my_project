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
  assert.match(up, /if \(err\.status === 429\) \{ payload = null; return show\('s-limit'\); \}/);

  const css = read('css/read.css');
  assert.match(css, /#s-fail, #s-limit, #s-finish \{ background: var\(--reading-bg\)/);
  assert.match(css, /#s-fail \.lead, #s-limit \.lead \{ max-width: 560px; \}/);
  // the closing line of both screens is 16px/1.6 with no paragraph margins in Figma (32:2221, 133:771)
  assert.match(css, /#s-fail \.muted, #s-limit \.muted \{ font-size: 16px; line-height: 1\.6; margin: 0; \}/);

  const map = JSON.parse(fs.readFileSync(path.join(PUBLIC, '..', 'docs', 'figma-map.json'), 'utf8'));
  const block = map.blocks.find((b) => b.code === 'public/read.html#s-limit');
  assert.deepEqual(block && block.figma, ['133:771']);
});

// Figma 27:537 (묶음/2): 27:547 허용되지 않음, 27:563 카메라 없음, 27:575 다른 앱 사용 중,
// 27:587 부품 불러오기 실패. Before, the cause was one red line on the setup screen.
test('a camera that cannot start gets the card of its cause, with one button', () => {
  const html = read('read.html');
  const from = html.indexOf('id="s-camera"');
  assert.ok(from > html.indexOf('id="s-consent"') && from < html.indexOf('id="s-setup"'), 's-camera sits with the other problem cards');
  const card = html.slice(from, html.indexOf('id="s-setup"'));
  assert.match(html, /<section id="s-camera" class="screen" data-kind="denied" hidden>\s*<div class="problem-card">/);
  for (const kind of ['denied', 'missing', 'busy', 'failed']) assert.match(card, new RegExp(`<svg class="ic-${kind}" viewBox="0 0 40 40"`), kind);
  assert.match(card, /<h1 id="camera-title" class="heading"><\/h1>/);
  assert.match(card, /<p id="camera-text" class="lead"><\/p>/);
  assert.match(card, /<div class="camera-steps">\s*<p class="steps-title">허용하는 방법<\/p>\s*<ol>\s*<li>주소창 왼쪽의 카메라 또는 자물쇠 아이콘을 눌러요\.<\/li>\s*<li>카메라를 ‘허용’으로 바꿔요\.<\/li>\s*<li>아래 ‘다시 시도’를 눌러요\.<\/li>\s*<\/ol>\s*<p class="steps-hint">iPad는 설정 › Safari › 카메라 › 허용<\/p>/);
  assert.match(card, /<p class="camera-code"><span id="camera-code"><\/span><span>계속 같으면 이 코드를 관리자에게 알려 주세요\.<\/span><\/p>/);
  assert.match(card, /<button id="camera-action" type="button" class="xl"><\/button>/);
  assert.equal((card.match(/<button|<a /g) || []).length, 1, 'one button, and no link back to the list (Figma 27:544)');

  const js = read('js/read.js');
  assert.match(js, /const SCREENS = \[[^\]]*'s-camera'[^\]]*\]/, 'show() can hide it again');
  assert.match(js, /stopCamera\(\);\s*throw Object\.assign\(new Error\('camera'\), \{ problem: window\.ReadingApp\.cameraProblem\(err\) \}\);/);
  assert.doesNotMatch(js, /cameraErrorMessage/, 'the one-line message is no longer used on this page');
  assert.match(js, /return err\.problem \? showCameraProblem\(err\.problem\) : setupError\(err\.message\);/);
  const showIt = js.slice(js.indexOf('function showCameraProblem(p)'), js.indexOf('async function startCamera()'));
  assert.match(showIt, /\$\('s-camera'\)\.dataset\.kind = p\.kind;/);
  assert.match(showIt, /\$\('camera-title'\)\.textContent = p\.title;/);
  assert.match(showIt, /\$\('camera-text'\)\.textContent = p\.text;/);
  assert.match(showIt, /\$\('camera-code'\)\.textContent = p\.code \|\| '';/);
  assert.match(showIt, /\$\('camera-action'\)\.textContent = p\.button;/);
  assert.match(showIt, /\$\('camera-action'\)\.onclick = p\.action === 'reload' \? \(\) => location\.reload\(\) : onStart;/);
  assert.match(showIt, /show\('s-camera'\);/);

  const css = read('css/read.css');
  assert.match(css, /#s-error, #s-consent, #s-camera \{ padding: var\(--space-48\) var\(--space-24\); \}/);
  assert.match(css, /#s-camera \.icon-circle svg, #s-camera \.camera-steps, #s-camera \.camera-code \{ display: none; \}/);
  assert.match(css, /#s-camera\[data-kind="denied"\] \.ic-denied, #s-camera\[data-kind="missing"\] \.ic-missing, #s-camera\[data-kind="busy"\] \.ic-busy, #s-camera\[data-kind="failed"\] \.ic-failed \{ display: block; \}/);
  assert.match(css, /#s-camera\[data-kind="denied"\] \.camera-steps \{[^}]*display: flex;[^}]*padding: var\(--space-20\) var\(--space-24\);[^}]*background: var\(--surface-sunken\);[^}]*border-radius: var\(--radius-md\);[^}]*text-align: left;/);
  assert.match(css, /#s-camera\[data-kind="failed"\] \.camera-code \{ display: block; \}/);
  assert.match(css, /\.camera-code \{[^}]*font-size: 14px; line-height: 1\.5;[^}]*overflow-wrap: anywhere;/);

  const map = JSON.parse(fs.readFileSync(path.join(PUBLIC, '..', 'docs', 'figma-map.json'), 'utf8'));
  const block = map.blocks.find((b) => b.code === 'public/read.html#s-camera');
  assert.deepEqual(block && block.figma, ['27:547', '27:563', '27:575', '27:587']);
});

// Figma 32:2213 "저장 중": the camera is already off while the record is sent (annotation 32:2208).
test('the camera goes off when the child presses 다 읽었어요, before the record is sent', () => {
  const html = read('read.html');
  assert.match(html, /<h1 class="heading">기록을 저장하는 중…<\/h1>\s*<p class="lead">카메라는 이미 꺼졌어요\. 잠깐만 기다려 주세요\.<\/p>/);
  const js = read('js/read.js');
  const done = js.slice(js.indexOf('async function onDone()'), js.indexOf('async function upload()'));
  assert.match(done, /if \(calibration\) payload\.calibration = calibration;\s*stopCamera\(\);[^\n]*\n\s*await upload\(\);/);
  const up = js.slice(js.indexOf('async function upload()'), js.indexOf('// Staff only: the two'));
  assert.doesNotMatch(up, /stopCamera/, 'upload() is also the retry: the camera is off before it is ever called');
  assert.match(up, /if \(err\.status === 403\) return show\('s-consent'\);/);
});

// Figma 100:2987 (teacher, with 선생님이 본 것) and 32:2233 (the same screen without it).
test('the finish screen with the teacher observation fits a 768px-high screen', () => {
  const css = read('css/read.css');
  assert.match(css, /#s-finish \.btn\.ghost \{ margin-top: var\(--space-40\); \}/);
  assert.match(css, /#s-finish:has\(#finish-obs:not\(\[hidden\]\)\) \{ gap: var\(--space-24\); \}/);
  assert.match(css, /#s-finish:has\(#finish-obs:not\(\[hidden\]\)\) \.btn\.ghost \{ margin-top: 0; \}/);
  const map = JSON.parse(fs.readFileSync(path.join(PUBLIC, '..', 'docs', 'figma-map.json'), 'utf8'));
  const detail = map.blocks.find((b) => b.code === 'public/read.html#fail-text');
  assert.deepEqual(detail && detail.figma, ['140:769']);
});

// Found at 1024x768 (two columns): "AUD-1" was squeezed into "AUD-" / "1". The line beside it wraps instead.
test('the child code in the setup summary is never broken across lines', () => {
  const css = read('css/read.css');
  assert.match(css, /\.child-summary strong \{ font-size: 20px; line-height: 1\.4; white-space: nowrap; \}/);
});

// Figma 153:394 (upright tablet, four states). Three 288px cards need 1024px; below that they wrapped
// into two and one. The academy stands its tablets upright, so this is the screen most children see.
test('below 1024px the three ready cards are rows, one under the other', () => {
  const css = read('css/read.css');
  const block = (css.match(/@media \(max-width: 1023px\) \{\n([\s\S]*?)\n\}\n/) || [])[1] || '';
  assert.match(block, /\.ready-cards \{ flex-direction: column; flex-wrap: nowrap; align-self: stretch; gap: var\(--space-12\); \}/);
  assert.match(block, /\.ready-card \{ flex-direction: row; align-items: center; gap: var\(--space-16\); width: auto; padding: var\(--space-16\) var\(--space-20\); \}/);
  assert.match(block, /\.ready-card\[data-state="adjust"\] \{ padding: calc\(var\(--space-16\) - 1px\) calc\(var\(--space-20\) - 1px\); \}/);
  assert.match(block, /\.ready-card-label \{ flex: none; width: 112px; \}/);
  assert.match(block, /\.ready-card-hint \{ flex: 1; \}/);
  assert.ok(css.indexOf('@media (max-width: 1023px)') > css.indexOf('.ready-card[data-state="adjust"] { border'), 'the rows come after the card rules they change');
  const map = JSON.parse(fs.readFileSync(path.join(PUBLIC, '..', 'docs', 'figma-map.json'), 'utf8'));
  const rows = map.blocks.find((b) => b.code === 'public/css/read.css#Upright tablet');
  assert.deepEqual(rows && rows.figma, ['153:409', '153:427', '153:448', '153:467']);
  assert.ok(!map.pages['read.html'].includes('27:600'), 'the old 준비됐나요 group is no longer a source of the page');
});
