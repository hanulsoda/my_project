'use strict';
// Director "활동 기록": older entries are reachable from the screen (the server's `before` cursor).
// Design: Figma block "묶음/11 활동 기록 — 더 오래된 기록 불러오기" (docs/figma-map.json). The page
// script has no exports, so this checks its source.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const html = read('public/children.html');
const js = read('public/js/children.js');
const css = read('public/css/teacher.css');

test('activity log: the older-entries row exists, hidden until needed, with the four texts of the design', () => {
  assert.match(html, /id="audit-more"[^>]*\bhidden\b/);
  assert.match(html, /id="audit-more-btn"[^>]*class="cd-btn"/);
  for (const text of [
    '건까지 불러왔어요. 더 오래된 기록이 있을 수 있어요.',
    '가장 오래된 기록까지 모두 불러왔어요.',
    '더 오래된 기록을 불러오지 못했어요. 잠시 뒤에 다시 눌러 주세요.',
    '더 오래된 기록 불러오기', '불러오는 중이에요', '다시 불러오기',
  ]) assert.ok(js.includes(text), text);
});

test('activity log: the button asks for the page before the oldest loaded row and appends it', () => {
  assert.match(js, /\/api\/admin\/audit\?limit=\$\{AUDIT_BATCH\}&before=\$\{/);
  assert.match(js, /audit\.rows\.push\(/);
  assert.match(js, /rows\.length < AUDIT_BATCH/, 'a short batch means the end');
});

test('activity log: the page header no longer says the log stops at 500', () => {
  assert.ok(!js.includes('500건까지 보여요'));
  assert.match(css, /\.t-more\b/);
  assert.match(css, /\.t-more\[hidden\]/);
});
