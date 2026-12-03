'use strict';
// Copy tone (owner's rule): screens for children, teachers and the director speak 해요체;
// the parent report speaks 합니다체. This scans the text people see, not comments or code.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(pub, f), 'utf8');
const HANGUL = /[가-힣]/;

// Visible text of a page: no comments, scripts, styles or tags.
function htmlTexts(src) {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/g, '')
    .split(/<[^>]+>/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => HANGUL.test(s));
}
// String literals of a script that contain Korean (comments removed first).
function jsTexts(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([;,{}()]\s*)\/\/.*$/gm, '$1');
  const out = [];
  for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const s = m[1] ?? m[2] ?? m[3];
    if (HANGUL.test(s)) out.push(s);
  }
  return out;
}
const texts = (f) => (f.endsWith('.html') ? htmlTexts(read(f)) : jsTexts(read(f)));

const FORMAL = /[가-힣]니다|십시오/; // 합니다체
const CASUAL = /(어요|아요|예요|에요|해요|네요|지요|군요|까요|돼요|와요|워요|져요|려요)(?=[.!?,"')\s]|$)/; // 해요체 statements (해 주세요 is fine in both)

// The report page and its script; metrics-view.js and charts.js serve both sides and are pinned by
// their own tests (tests/metrics-view.test.js).
const FORMAL_FILES = ['report.html', 'js/report.js'];
const SHARED = ['js/metrics-view.js', 'js/charts.js'];
const HAEYO_FILES = [
  ...fs.readdirSync(pub).filter((f) => f.endsWith('.html')),
  ...fs.readdirSync(path.join(pub, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`),
].filter((f) => !FORMAL_FILES.includes(f) && !SHARED.includes(f)).sort();
// A sentence quoted from the other side (‘…’) keeps its own tone.
const unquoted = (s) => s.replace(/‘[^’]*’/g, '');

test('child, teacher and director screens use 해요체', () => {
  const found = [];
  for (const f of HAEYO_FILES) for (const s of texts(f)) if (FORMAL.test(unquoted(s))) found.push(`${f}: ${s}`);
  assert.deepEqual(found, []);
});

test('the parent report uses 합니다체', () => {
  const found = [];
  for (const f of FORMAL_FILES) for (const s of texts(f)) if (CASUAL.test(unquoted(s))) found.push(`${f}: ${s}`);
  assert.deepEqual(found, []);
});

test('a failed measurement is announced on the parent report in the report\'s own tone', () => {
  // metrics-view.js keeps the 해요체 sentence for the teacher's card; the report must not print it.
  const js = read('js/report.js');
  assert.match(js, /\$\('fail-banner'\)\.textContent = view\.banner \? '측정이 제대로 되지 않았습니다\.' : '';/);
  assert.doesNotMatch(js, /textContent = view\.banner \|\|/);
});
