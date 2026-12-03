'use strict';
// What the style sheets and pages declare for press sizes, two text colours and page regions.
// The measured check is the browser audit recorded in docs/design-audit.md; these keep its fixes from sliding back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

// Rules outside any @media/@supports block: selector -> declarations (a later rule for the same selector adds to it).
function baseRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = new Map();
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open === -1) break;
    const head = text.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    for (; j < text.length && depth > 0; j += 1) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}') depth -= 1;
    }
    if (!head.startsWith('@')) {
      const body = text.slice(open + 1, j - 1);
      for (const sel of head.split(',').map((s) => s.trim().replace(/\s+/g, ' '))) rules.set(sel, `${rules.get(sel) || ''};${body}`);
    }
    i = j;
  }
  return rules;
}
const px = (rules, selector, prop) => {
  const body = rules.get(selector);
  assert.ok(body, `no rule for ${selector}`);
  const all = [...body.matchAll(new RegExp(`(?:^|[;\\s])${prop}:\\s*([\\d.]+)px`, 'g'))];
  assert.ok(all.length, `${selector} declares no ${prop} in px`);
  return Number(all[all.length - 1][1]);
};

const skin = baseRules(read('css/dahim-skin.css'));
const teacher = baseRules(read('css/teacher.css'));
const app = baseRules(read('css/app.css'));
const reading = baseRules(read('css/read.css'));
const measure = baseRules(read('css/measure.css'));

test('teacher and director screens: everything pressed is at least 44px tall at every width', () => {
  const sizes = {
    '.cd-btn min-height': px(skin, '.cd-btn', 'min-height'),
    '.cd-input height': px(skin, '.cd-input', 'height'),
    '.cd-check min-height': px(skin, '.cd-check', 'min-height'),
    '.dh-burger width': px(skin, '.dh-burger', 'width'),
    '.dh-burger height': px(skin, '.dh-burger', 'height'),
    '.dh-brand min-height': px(skin, '.dh-brand', 'min-height'),
    '.t-chip min-height': px(teacher, '.t-chip', 'min-height'),
    '.t-back min-height': px(teacher, '.t-back', 'min-height'),
    '.t-tile-link min-height': px(teacher, '.t-tile-link', 'min-height'),
    '.t-obs-row .obs-btn min-height': px(teacher, '.t-obs-row .obs-btn', 'min-height'),
    '.t-obs-row .obs-btn min-width (예)': px(teacher, '.t-obs-row .obs-btn', 'min-width'),
    'login/invite input min-height': px(app, 'input', 'min-height'),
    'login/invite button min-height': px(app, 'button', 'min-height'),
  };
  for (const [what, size] of Object.entries(sizes)) assert.ok(size >= 44, `${what} is ${size}px`);
});

test('the reading screen: choices and answer buttons are at least 48px tall', () => {
  const sizes = {
    'label.choice min-height': px(reading, 'label.choice', 'min-height'),
    '.obs-btn min-height': px(reading, '.obs-btn', 'min-height'),
    '.pool-actions button min-height': px(reading, '.pool-actions button', 'min-height'),
  };
  for (const [what, size] of Object.entries(sizes)) assert.ok(size >= 48, `${what} is ${size}px`);
});

test('the site header keeps the academy look, but its small links can be pressed over a 44px-tall area', () => {
  // A pin is 28px tall and a breadcrumb link 19px; an invisible ::after stretches what can be pressed.
  const reach = (selector) => {
    const m = /inset:\s*-([\d.]+)px (?:0|-[\d.]+px)\b/.exec(skin.get(selector) || '');
    assert.ok(m, `${selector} has no stretched press area`);
    return Number(m[1]) * 2;
  };
  assert.match(skin.get('.dh-pin'), /position:\s*relative/);
  assert.match(skin.get('.dh-crumb a'), /position:\s*relative/);
  // The layer is placed from inside the pin's 1px border, so it starts from 26px, not 28px (found by pressing it in a browser).
  assert.match(skin.get('.dh-pin'), /border:\s*1px solid/);
  assert.ok(26 + reach('.dh-pin::after') >= 44);
  assert.ok(19 + reach('.dh-crumb a::after') >= 44);
  assert.match(skin.get('.dh-crumb a::after'), /inset:\s*-12\.5px -1px/, '홈 is 42px wide: one more pixel each side');
  // The pin strip scrolls sideways, so the stretched area has to fit inside its padding or it is cut off.
  assert.ok(/padding:\s*8px /.test(skin.get('.dh-pin-inner')), 'the strip leaves 8px above and below a pin');
  assert.doesNotMatch(read('css/dahim-skin.css'), /\.dh-pin-inner \{ padding: [0-7]px/, 'no narrower strip padding at phone width');
});

function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('small grey text on the grey page background reaches 4.5:1', () => {
  // The skin's :root comes after tokens.css on these pages, so its value wins where both define a name.
  const roots = [skin.get(':root'), baseRules(read('css/tokens.css')).get(':root')];
  const token = (name) => roots.map((root) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`).exec(root)).find(Boolean)[1];
  const colourOf = (rules, selector) => {
    const m = /(?:^|[;\s])color:\s*var\((--[a-z0-9-]+)\)/.exec(rules.get(selector) || '');
    assert.ok(m, `${selector} takes its colour from a token`);
    return token(m[1]);
  };
  const bg = token('--cd-bg');
  assert.equal(contrast('#000000', '#ffffff'), 21);
  const onPage = [
    ['읽기 도움 label', colourOf(teacher, '.t-aid-field label')],
    ['정확도 점검 help line', colourOf(measure, '.help-sub')],
    ['정확도 점검 result sub line', colourOf(measure, '.muted-text')],
    ['정확도 점검 "복사할 결과 보기"', colourOf(measure, '.copy-details')],
    ['정확도 점검 "자동 복사가 막혔어요" line', colourOf(measure, '.copy-msg')],
  ];
  // The 지점별 오차 table head sits on its own tint.
  const th = colourOf(measure, '#per-target th');
  const tint = token('--surface-muted');
  assert.ok(contrast(th, tint) >= 4.5, `table head: ${th} on ${tint} is ${contrast(th, tint).toFixed(2)}:1`);
  // The verdict sentence sits on white or, for the current verdict, on one of three tints.
  const verdict = colourOf(measure, '.verdict p');
  for (const name of ['--success-subtle', '--warning-subtle', '--danger-subtle']) {
    assert.ok(contrast(verdict, token(name)) >= 4.5, `verdict text: ${verdict} on ${name} ${token(name)} is ${contrast(verdict, token(name)).toFixed(2)}:1`);
  }
  for (const [what, colour] of onPage) {
    assert.ok(contrast(colour, bg) >= 4.5, `${what}: ${colour} on ${bg} is ${contrast(colour, bg).toFixed(2)}:1`);
  }
});

test('the reading page has one main region and no heading doubles as a status message', () => {
  const html = read('read.html');
  const start = html.indexOf('<main');
  const end = html.indexOf('</main>');
  assert.ok(start !== -1 && end > start, 'read.html has a <main>');
  assert.equal(html.split('<main').length - 1, 1);
  const outside = html.slice(0, start) + html.slice(end);
  assert.doesNotMatch(outside, /<section|id="passage-wrap"/, 'every screen and the passage sit inside <main>');
  assert.doesNotMatch(html, /<h1[^>]*role=/, 'an h1 with role="status" is no longer a heading');
  assert.match(html, /<div class="check-text" role="status">\s*<h1 id="check-title" class="heading"><\/h1>/);
  assert.match(html, /<section id="s-sending" class="screen" role="status" hidden>/);
  // The follow-the-ball layer carries a sentence, so it goes inside <main> too.
  assert.match(read('js/calibrate.js'), /\(doc\.querySelector\('main'\) \|\| doc\.body\)\.appendChild\(overlay\)/);
});

test('the pin strip and the 정확도 점검 page head are named regions', () => {
  assert.match(read('js/site-header.js'), /el\('nav', \{ class: 'dh-pin-bar', 'aria-label': '자주 쓰는 메뉴', hidden: true \}/);
  assert.match(read('measure.html'), /<section class="cd-wrap measure-head" aria-label="읽기 시선 기록">/);
});

test('a name is only given to elements that can carry one', () => {
  // aria-labelledby/aria-label on a plain <div> is ignored or prohibited; the element needs a role.
  assert.match(read('children.html'), /<div id="audit-filters" class="cd-form t-audit-filters" role="group" aria-labelledby="audit-filters-title">/);
  const js = read('js/children.js');
  assert.match(js, /sheet\.setAttribute\('role', 'group'\);/, 'closing the phone sheet puts the group role back');
  assert.doesNotMatch(js, /sheet\.removeAttribute\('role'\)/);
  assert.match(read('measure.html'), /<div class="ref-tile-value" role="img" aria-label="수치 없음">—<\/div>/);
});

test('정확도 점검: the running and result screens found by the second browser audit', () => {
  const html = read('measure.html');
  const js = read('js/measure.js');
  // "복사할 결과 보기" is one line of 14px text: its line is made 44px tall so it can be pressed.
  assert.ok(px(measure, '.copy-details summary', 'line-height') >= 44);
  assert.match(html, /<textarea id="result-text" readonly rows="14" aria-label="복사할 결과"><\/textarea>/);
  // "준비됐나요?" sits outside <main> (the camera preview must not cover it), so it is a named region of its own.
  assert.match(html, /<section id="s-ready" class="screen" aria-labelledby="ready-title" hidden>\s*<div class="card">\s*<h1 id="ready-title">준비됐나요\?<\/h1>/);
  // The nine-dot layer carries sentences and a progress bar: inside <main>, and the bar has a name.
  assert.match(js, /\(document\.querySelector\('main'\) \|\| document\.body\)\.appendChild\(overlay\)/);
  assert.match(js, /role: 'progressbar', 'aria-label': '점검 진행'/);
  // The camera preview the gaze library puts on <body> is a picture only: kept out of the reading order.
  assert.match(js, /getElementById\('webgazerVideoContainer'\)[\s\S]{0,80}setAttribute\('aria-hidden', 'true'\)/);
});

test('비상 로그인·초대: the Figma lg button, and a sentence instead of a code when there were too many tries', () => {
  assert.ok(px(app, 'button.lg', 'min-height') >= 48);
  // Figma's lg button is exactly 48px: one line of text, its padding and the 1px border must not push it past that.
  const lg = app.get('button.lg');
  const rem = Number(/font-size:\s*([\d.]+)rem/.exec(lg)[1]);
  const padV = Number(/padding:\s*([\d.]+)px [\d.]+px/.exec(lg)[1]);
  assert.match(app.get('body'), /line-height:\s*1\.5/);
  assert.ok(rem * 16 * 1.5 + 2 * padV + 2 <= 48, `a one-line lg button is ${rem * 16 * 1.5 + 2 * padV + 2}px tall`);
  assert.match(read('login.html'), /<button type="submit" class="lg">로그인<\/button>/);
  assert.match(read('invite.html'), /<button type="submit" class="lg">계정 만들기<\/button>/);
  // The server answers 429 { error: 'too_many_attempts' }; the page used to print that word as it came.
  const sentence = /err\.status === 429\) [^;]*'시도가 너무 많아요\. 잠시 뒤 다시 해 주세요\.'/;
  assert.match(read('js/login.js'), sentence);
  assert.match(read('js/invite.js'), sentence);
});

test('고대비(강제 색): shapes drawn only with a background colour or gradient are redrawn in system colours', () => {
  // The browser removes background colours, gradients and shadows in this mode. Found by the browser
  // pass of 2026-12-03 (docs/design-audit.md 8절): the calibration ball and the accuracy-check marks vanished.
  const need = {
    'read.css': ['.calib-ball', '.pace-band', '.pill-icon'],
    'measure.css': ['.target.done', '.target.current', '.step-bar-fill', '.lg-done', '.lg-current', '.verdict-shape'],
    'report.css': ['.line-ink'],
    'app.css': ['.badge.dot::before', '.dot-list li::before'],
    'teacher.css': ['.dh-status-chip::before'],
  };
  for (const [file, selectors] of Object.entries(need)) {
    const css = read(`css/${file}`);
    const at = css.indexOf('@media (forced-colors: active) {');
    assert.ok(at >= 0, `${file} has a forced-colours block`);
    const block = css.slice(at, css.indexOf('\n}', at));
    for (const s of selectors) assert.ok(block.includes(s), `${file}: ${s}`);
    assert.match(block, /forced-color-adjust: none/, file);
    assert.doesNotMatch(block, /var\(--|#[0-9a-f]{3,8}\b|rgba?\(/i, `${file}: system colours only`);
  }
  // the ball keeps its centre mark, and the band becomes a frame so the words under it stay readable
  assert.match(read('css/read.css'), /\.calib-ball \{ forced-color-adjust: none; background: radial-gradient\(circle, Canvas 0 6px, CanvasText 6\.5px\); \}/);
  assert.match(read('css/read.css'), /\.pace-band \{[^}]*background: none;[^}]*outline: 3px solid Highlight;/);
});
