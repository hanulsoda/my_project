'use strict';
// Phone layouts of the teacher / director screens (design D2 mobile, Figma "12 선생님·원장 화면
// 모바일 (다힘 스킨)"): the 600px measuring rule, the mobile menu's open state, the audit filter
// summary, and the markup / CSS contracts the cards and bottom sheets rely on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const size = require('../public/js/screen-size.js');
const { FILL } = require('../public/js/fill.js');
const sh = require('../public/js/site-header.js');
const tv = require('../public/js/teacher-view.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
// The body of every `@media (max-width: <w>px) { ... }` block in a stylesheet, joined.
function mediaBody(css, w) {
  let out = '';
  const re = new RegExp(`@media \\(max-width: ${w}px\\) \\{`, 'g');
  for (let m = re.exec(css); m; m = re.exec(css)) {
    let depth = 1; let i = re.lastIndex;
    for (; i < css.length && depth; i += 1) { if (css[i] === '{') depth += 1; else if (css[i] === '}') depth -= 1; }
    out += css.slice(re.lastIndex, i - 1);
  }
  return out;
}

test('600px rule: same number as fill.js; under 600 wide or a phone-sized device is refused', () => {
  assert.equal(size.MIN_MEASURE_W, 600);
  assert.equal(size.MIN_MEASURE_W, FILL.MIN_VIEWPORT_W, 'one rule for the teacher screens and the reading screen');
  assert.equal(size.canMeasureAt(599), false);
  assert.equal(size.canMeasureAt(600), true);
  assert.equal(size.canMeasureAt(1024), true);
  assert.equal(size.isPhoneSized(390, 844), true);
  assert.equal(size.isPhoneSized(844, 390), true, 'a phone turned sideways is still a phone');
  assert.equal(size.isPhoneSized(768, 1024), false);
  assert.equal(size.isPhoneSized(0, 0), false, 'unknown screen size is not called a phone');
  assert.equal(size.phoneRefusal({ viewportW: 844, screenW: 844, screenH: 390 }), true);
  assert.equal(size.phoneRefusal({ viewportW: 390, screenW: 390, screenH: 844 }), true);
  assert.equal(size.phoneRefusal({ viewportW: 1200, screenW: 1440, screenH: 900 }), false, 'a laptop keeps the old message');
  assert.equal(size.phoneRefusal({ viewportW: 560, screenW: 1440, screenH: 900 }), true, 'a narrow window under 600 is refused too');
});

test('mobile menu: only 학습관리 and its 독법·읽기 column start open; the tool is the last link there', () => {
  for (const role of ['admin', 'teacher']) {
    const model = sh.menuModel(role);
    assert.deepEqual(model.filter((g) => g.open).map((g) => g.label), ['학습관리']);
    const learning = model.find((g) => g.key === 'learning');
    assert.deepEqual(learning.cols.filter((c) => c.open).map((c) => c.title), ['독법·읽기']);
    const col = learning.cols.find((c) => c.open);
    assert.deepEqual([col.items[col.items.length - 1].label, col.items[col.items.length - 1].tool], ['읽기 시선 기록', true]);
    for (const g of model) if (g.key !== 'learning') assert.ok(g.cols.every((c) => !c.open), g.label);
  }
});

test('mobile menu focus wraps inside the open menu (Tab / Shift+Tab)', () => {
  assert.equal(sh.nextFocusIndex(5, 4, false), 0, 'Tab on the last control goes to the first');
  assert.equal(sh.nextFocusIndex(5, 0, true), 4, 'Shift+Tab on the first goes to the last');
  assert.equal(sh.nextFocusIndex(5, 2, false), 3);
  assert.equal(sh.nextFocusIndex(5, -1, false), 0, 'focus outside the menu comes back to the first');
  assert.equal(sh.nextFocusIndex(5, -1, true), 4);
  assert.equal(sh.nextFocusIndex(0, 0, false), -1);
});

test('mobile menu markup: dialog with a close button, Esc and focus handling, no extra requests', () => {
  const js = read('js/site-header.js');
  assert.match(js, /class: 'dh-m-menu', id: 'dh-m-menu', role: 'dialog', 'aria-modal': 'true'/);
  assert.match(js, /'aria-label': '메뉴 닫기'/);
  assert.match(js, /e\.key === 'Escape'/);
  assert.match(js, /if \(yes\) close\.focus\(\);\s*else if \(restore\) btn\.focus\(\);/, 'focus goes to 닫기, then back to the hamburger');
  assert.match(js, /'aria-expanded'/);
  const css = read('css/dahim-skin.css');
  assert.match(mediaBody(css, 1300), /\.dh-burger \{ display: flex; \}/, 'hamburger at the site\'s 1300px switch');
  assert.match(mediaBody(css, 768), /--header-height: 55px/);
  assert.match(mediaBody(css, 768), /\.dh-pin-lab \{ display: none; \}/);
  assert.match(mediaBody(css, 480), /\.dh-m-nav \{ padding: 0 12px; \}/);
  assert.match(css, /\.dh-pin-inner \{[^}]*overflow-x: auto/, 'the pin bar scrolls sideways inside itself');
});

test('auditFilterSummary: one line for the phone filter bar', () => {
  assert.equal(tv.auditFilterSummary({ from: '2026-11-01', to: '2026-11-28' }), '11-01 ~ 11-28 · 누가 전체 · 종류 전체');
  assert.equal(tv.auditFilterSummary({}, { actorText: '원장', actionText: '계정 비활성화' }), '기간 전체 · 누가 원장 · 종류 계정 비활성화');
  assert.equal(tv.auditFilterSummary({ from: '2026-11-01' }), '11-01부터 · 누가 전체 · 종류 전체');
  assert.equal(tv.auditFilterSummary({ to: '2026-11-28' }), '11-28까지 · 누가 전체 · 종류 전체');
});

test('trendSize: phones (<=640) draw a narrower chart so the labels stay readable', () => {
  assert.equal(tv.PHONE_MAX_W, 640);
  assert.equal(tv.trendSize(390).width, 360);
  assert.equal(tv.trendSize(640).width, 360);
  assert.equal(tv.trendSize(641).width, 760);
  const p = tv.trendPlot([{ startedAt: 1, wpm: 80, reliable: true }, { startedAt: 2, wpm: 93, reliable: true }], tv.trendSize(390));
  assert.ok(p.items.every((i) => i.x >= p.left && i.x <= p.width - p.right));
});

test('children page: the tables keep explicit roles (the rows become cards on phones)', () => {
  const html = read('children.html');
  for (const id of ['child-table', 'audit-table']) assert.match(html, new RegExp(`id="${id}"[^>]*role="table"`), id);
  assert.match(html, /class="cd-table t-teacher-table" role="table"/);
  assert.match(html, /<tbody id="children" role="rowgroup">/);
  assert.match(html, /<script src="\/js\/screen-size\.js"><\/script>/);
  const js = read('js/children.js');
  assert.match(js, /h\('tr', \{ class: child\.consentDate \? 'child-row' : 'child-row row-warn', role: 'row' \}/);
  assert.match(js, /'data-l': child\.consentDate \? '최근 측정' : null/);
  assert.match(js, /'data-l': '맡은 아이'/);
  assert.match(js, /'data-l': '마지막 로그인'/);
  assert.match(js, /btn\('is-soft t-consent-enter', '동의일 입력'/);
});

test('phone CSS (<=640): cards, sideways chips, bottom bar, bottom sheet over the site modal rule', () => {
  const m = mediaBody(read('css/teacher.css'), 640);
  assert.ok(m.length > 1000, 'a phone block exists');
  assert.match(m, /\.child-table tbody tr \{ display: grid;/);
  assert.match(m, /\.child-table tbody tr\.row-warn \{ background: var\(--cd-note-soft\); border-color: var\(--cd-note-line\); \}/);
  assert.match(m, /\.child-table \.cell-consent \.t-consent-enter \{ display: flex; grid-column: 1 \/ -1;/, '동의일 입력 spans the card');
  assert.match(m, /\.t-chips \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;/);
  assert.match(m, /#list-actions:not\(\[hidden\]\) \{ position: fixed;[^}]*bottom: 0;/);
  assert.match(m, /env\(safe-area-inset-bottom\)/);
  assert.match(m, /\.t-dialog\.t-sheet-dialog \{ align-items: flex-end !important;[^}]*margin: auto 0 0;[^}]*padding: 8px 20px calc\(28px \+ env\(safe-area-inset-bottom\)\) !important;/);
  assert.match(m, /\.t-tiles, \.t-info \{ padding: 0; \}/);
  assert.match(m, /\.t-teacher-table tbody tr \{ display: grid;/);
  assert.match(m, /#audit-table tbody tr \{ display: grid;/);
  assert.match(m, /\.t-audit-filters\.is-sheet \{ position: fixed;/);
  // 44px touch targets for this tool's controls on phones
  assert.match(m, /\.cd-btn, \.cd-input, [^{]*\.t-chip, \.cd-check \{ min-height: 44px; \}/);
});

test('delete confirmation: dialog semantics, focus on 취소, the permanent warning line', () => {
  const html = read('children.html');
  assert.match(html, /<dialog id="confirm" class="t-dialog t-sheet-dialog" aria-modal="true" aria-labelledby="confirm-title"/);
  assert.match(html, /id="confirm-warn" class="t-dialog-warn" hidden/);
  const js = read('js/children.js');
  assert.match(js, /dlg\.showModal\(\);\s*\$\('confirm-cancel'\)\.focus\(\);/);
  assert.match(js, /\$\('confirm-warn-text'\)\.textContent = warn \|\| '';/);
});

test('child detail: 측정 시작 is off under 600px with a blue note; the audit filters open as a sheet', () => {
  const js = read('js/children.js');
  assert.match(js, /screenSize\.canMeasureAt\(window\.innerWidth\)/);
  assert.match(js, /측정은 태블릿이나 노트북\(화면 폭 600px 이상\)에서 해요\./);
  assert.match(js, /if \(child\.consentDate && canHere\) return (?:h\('a'|startLink\()/, 'the link exists only when allowed here (startLink makes the same anchor and carries the chosen 읽기 도움)');
  assert.match(js, /disabled: true, 'aria-describedby': why/);
  assert.match(js, /\$\('audit-filter-open'\)\.addEventListener\('click', \(\) => setSheet\(true\)\)/);
  assert.match(read('children.html'), /id="audit-filter-open"[^>]*aria-haspopup="dialog"/);
});

test('accuracy check on a phone: a notice instead of the check, still no server requests', () => {
  const html = read('measure.html');
  assert.match(html, /id="s-small"/);
  assert.match(html, /정확도 점검은 큰 화면에서 해요/);
  assert.match(html, /<script src="\/js\/screen-size\.js"><\/script>/);
  const js = read('js/measure.js');
  assert.match(js, /RA\.screenSize\.canMeasureAt\(window\.innerWidth\)/);
  assert.match(js, /window\.addEventListener\('resize', fit\)/);
  assert.doesNotMatch(js, /api\.(post|patch|del)|fetch\(|sendBeacon|XMLHttpRequest/);
  assert.doesNotMatch(read('js/screen-size.js'), /fetch\(|XMLHttpRequest|sendBeacon|api\./);
});

test('reading screen on a phone: "화면이 작아 측정할 수 없어요" instead of "turn the device"', () => {
  const html = read('read.html');
  const small = html.slice(html.indexOf('id="s-small"'), html.indexOf('id="s-ready"'));
  assert.match(small, /role="alert"/);
  assert.match(small, /화면이 작아 측정할 수 없어요/);
  assert.match(small, /태블릿이나 노트북에서 해 주세요\./);
  assert.match(small, /처음으로 돌아가기/);
  assert.doesNotMatch(small, /가로로/);
  assert.ok(html.indexOf('/js/screen-size.js') > html.indexOf('/js/fill.js') && html.indexOf('/js/screen-size.js') < html.indexOf('/js/read.js'));
  const js = read('js/read.js');
  assert.match(js, /'s-setup', 's-small', 's-ready'/);
  assert.match(js, /screenSize\.phoneRefusal\(\{ viewportW: window\.innerWidth, screenW: window\.screen\.width, screenH: window\.screen\.height \}\)\) return show\('s-small'\)/);
  // the fill-mode 600 px rule is unchanged: read.js plans with planReading, which passes it to planFill
  assert.match(js, /planReading\(\{/);
  assert.match(read('js/fill.js'), /function planReading[\s\S]*minViewportW: MIN_VIEWPORT_W/, 'the fill-mode geometry guard is unchanged');
});

test('reading screen: a phone sees s-small on load and again at the top of 시작 (QA C6)', () => {
  const js = read('js/read.js');
  const init = js.slice(js.indexOf('async function init()'));
  const refuse = init.indexOf("if (phoneRefused()) return show('s-small');");
  assert.ok(refuse > 0, 'init checks the phone rule');
  assert.ok(refuse < init.indexOf("api.get('/api/children')"), 'before any request, so the Start button is never shown');
  const start = js.slice(js.indexOf('async function onStart()'), js.indexOf('// ---- calibration'));
  const first = start.indexOf("if (phoneRefused()) return show('s-small');");
  assert.ok(first > 0 && first < start.indexOf('planText('), 'onStart refuses before planning');
  assert.match(js, /const phoneRefused = \(\) => window\.ReadingApp\.screenSize\.phoneRefusal\(\{ viewportW: window\.innerWidth, screenW: window\.screen\.width, screenH: window\.screen\.height \}\);/);
});

test('meaningful grey text reaches 4.5:1, and long codes wrap on phone cards (QA C7, C8)', () => {
  const skin = read('css/dahim-skin.css');
  const teacher = read('css/teacher.css');
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const lum = (c) => { const [r, g, b] = hex(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const token = (name) => new RegExp(`${name}: (#[0-9a-f]{6})`).exec(skin)[1];
  for (const t of ['--ink-light', '--ink-sub', '--cd-ink-3', '--cd-ink-4']) assert.ok(ratio(token(t), '#ffffff') >= 4.5, `${t} on white`);
  assert.ok(ratio(token('--cd-ink-on-bg'), token('--cd-bg')) >= 4.5, 'text on the page background');
  for (const sel of ['.dh-ph-sub', '.dh-ph-tab {']) assert.match(skin.slice(skin.indexOf(sel), skin.indexOf('}', skin.indexOf(sel))), /var\(--cd-ink-on-bg\)/, sel);
  assert.match(teacher, /\.t-caption \{[^}]*var\(--cd-ink-on-bg\)/);
  assert.match(teacher, /\.cd-muted-2 \{ color: var\(--cd-ink-4\); \}/);
  assert.doesNotMatch(skin, /\.dh-pin-lab[^}]*#94a3b8/);
  const logout = /\.dh-m-logout \{[^}]*color: (#[0-9a-f]{6}); \}/.exec(skin)[1];
  assert.ok(ratio(logout, '#fee2e2') >= 4.5, 'drawer logout');
  assert.match(teacher, /\.child-table \.cd-who \{ white-space: normal; overflow-wrap: anywhere; \}/);
});
