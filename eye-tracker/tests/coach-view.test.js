'use strict';
// The "읽기 코치" panel on the child detail page (teacher / director only): the pure view model
// (public/js/teacher-view.js coachView) and the page wiring and CSS contracts that must not regress.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { coachView, withAid } = require('../public/js/teacher-view.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const NOTE = '숫자는 추정이에요. 선생님이 아이를 보며 함께 판단해 주세요.';
const HOLD = { status: 'hold', parts: { speed: 'hold', regressions: 'hold', skips: 'hold' } };
const finding = (id, extra = {}) => ({ id, text: `${id} 문장`, evidence: `${id} 근거`, training: null, ...extra });

test('coachView: need_more says the numbers are estimates and that more measuring is needed', () => {
  const v = coachView({ status: 'need_more', comparable: 1, excluded: 0, findings: [], progress: HOLD });
  assert.deepEqual(Object.keys(v).sort(), ['aidLines', 'aidNote', 'note', 'partsLine', 'progressLabel', 'rows', 'title']);
  assert.deepEqual(v.aidLines, [], 'no aidEffect: no block');
  assert.equal(v.title, '읽기 코치');
  assert.ok(v.note.startsWith(NOTE));
  assert.ok(v.note.includes('측정이 더 필요해요'));
  assert.doesNotMatch(v.note, /다른 화면 크기/);
  assert.deepEqual(v.rows, []);
  assert.equal(v.progressLabel, '판단하기엔 기록이 부족해요');
});

test('coachView: two findings with progress better; trainings carried over', () => {
  const v = coachView({
    status: 'ok', comparable: 7, excluded: 0,
    findings: [
      finding('regressions', { training: { name: '끊어 읽기', href: '/reading/chunking/slash_practice.php' } }),
      finding('skips', { training: { name: '손가락·자로 줄 따라 읽기', href: null } }),
    ],
    progress: { status: 'better', parts: { speed: 'better', regressions: 'same', skips: 'hold' } },
  });
  assert.ok(v.note.startsWith(NOTE));
  assert.doesNotMatch(v.note, /측정이 더 필요해요/, 'enough sessions: no "need more" line');
  assert.deepEqual(v.rows, [
    { text: 'regressions 문장', evidence: 'regressions 근거', training: { name: '끊어 읽기', href: '/reading/chunking/slash_practice.php' } },
    { text: 'skips 문장', evidence: 'skips 근거', training: { name: '손가락·자로 줄 따라 읽기', href: null } },
  ]);
  assert.equal(v.progressLabel, '나아지고 있어요');
});

test('coachView: other-screen-size records that were left out are mentioned with their count', () => {
  const v = coachView({ status: 'ok', comparable: 4, excluded: 2, findings: [], progress: HOLD });
  assert.ok(v.note.startsWith(NOTE));
  assert.ok(v.note.includes('다른 화면 크기 기록 2건은 비교에 쓰지 않았어요'));
  assert.doesNotMatch(v.note, /측정이 더 필요해요/);
  const both = coachView({ status: 'need_more', comparable: 2, excluded: 1, findings: [], progress: HOLD });
  assert.ok(both.note.includes('측정이 더 필요해요') && both.note.includes('다른 화면 크기 기록 1건은 비교에 쓰지 않았어요'));
  assert.doesNotMatch(coachView({ status: 'ok', comparable: 4, excluded: 0, findings: [], progress: HOLD }).note, /다른 화면 크기/);
});

test('coachView: a finding without a training keeps training null', () => {
  const v = coachView({ status: 'ok', comparable: 3, excluded: 0, findings: [finding('incomplete')], progress: HOLD });
  assert.equal(v.rows.length, 1);
  assert.equal(v.rows[0].training, null);
  const missing = coachView({ status: 'ok', comparable: 3, excluded: 0, findings: [{ id: 'x', text: 't', evidence: 'e' }], progress: HOLD });
  assert.equal(missing.rows[0].training, null);
});

test('coachView: progressLabel for each progress status', () => {
  const label = (status) => coachView({ status: 'ok', comparable: 6, excluded: 0, findings: [], progress: { status, parts: {} } }).progressLabel;
  assert.equal(label('better'), '나아지고 있어요');
  assert.equal(label('same'), '비슷해요');
  assert.equal(label('worse'), '조금 어려워졌어요');
  assert.equal(label('mixed'), '부분마다 달라요');
  assert.equal(label('hold'), '판단하기엔 기록이 부족해요');
  assert.equal(label('surprise'), '판단하기엔 기록이 부족해요', 'an unknown status never shows a made-up verdict');
});

test('coachView: partsLine shows the three parts in words', () => {
  const line = (parts) => coachView({ status: 'ok', comparable: 6, excluded: 0, findings: [], progress: { status: 'mixed', parts } }).partsLine;
  assert.equal(line({ speed: 'better', regressions: 'same', skips: 'hold' }), '속도 나아짐 · 되돌아가기 비슷 · 건너뜀 판단 보류');
  assert.equal(line({ speed: 'worse', regressions: 'better', skips: 'same' }), '속도 어려워짐 · 되돌아가기 나아짐 · 건너뜀 비슷');
  assert.equal(line({ speed: 'hold', regressions: 'hold', skips: 'hold' }), '속도 판단 보류 · 되돌아가기 판단 보류 · 건너뜀 판단 보류');
  // an unknown or missing value for one part reads as "판단 보류", never a made-up word
  assert.equal(line({ speed: 'better', regressions: 'surprise' }), '속도 나아짐 · 되돌아가기 판단 보류 · 건너뜀 판단 보류');
});

test('coachView: partsLine is an empty string, and never throws, without usable parts', () => {
  for (const bad of [null, undefined, {}, 'x', 7, { progress: null }, { progress: {} }, { progress: { status: 'ok' } },
    { progress: { parts: null } }, { progress: { parts: 'nope' } }, { progress: { parts: [] } }, { progress: { parts: [1, 2, 3] } }, { progress: { parts: {} } },
    { progress: { parts: { toString: 1, constructor: 2 } } }]) {
    let v;
    assert.doesNotThrow(() => { v = coachView(bad); });
    assert.equal(v.partsLine, '', JSON.stringify(bad));
  }
});

test('coachView: only an academy path (one leading /) stays a link target', () => {
  const href = (h) => coachView({
    status: 'ok', comparable: 3, excluded: 0, progress: HOLD,
    findings: [finding('a', { training: { name: '훈련', href: h } })],
  }).rows[0].training.href;
  assert.equal(href('/students/reading3/'), '/students/reading3/');
  assert.equal(href('/'), '/');
  for (const bad of ['//evil.example/x', 'http://evil.example', 'https://dahim.kr/x', 'javascript:alert(1)', 'data:text/html,x',
    'reading/x', '', '/\\evil.example', '/\t/evil.example', '/ x', ' /x', '\n/x', 'JavaScript:alert(1)', null, undefined, 7, {}]) {
    assert.equal(href(bad), null, `href ${JSON.stringify(bad)}`);
  }
  const noName = coachView({ status: 'ok', comparable: 3, excluded: 0, progress: HOLD, findings: [finding('a', { training: { href: '/x' } })] });
  assert.equal(noName.rows[0].training, null, 'a training without a name is not shown');
});

test('coachView: never throws on a missing or odd response', () => {
  for (const bad of [null, undefined, {}, 'x', 7, { status: 'ok', findings: 'nope', progress: null }]) {
    const v = coachView(bad);
    assert.ok(v.note.startsWith(NOTE));
    assert.deepEqual(v.rows, []);
    assert.equal(v.progressLabel, '판단하기엔 기록이 부족해요');
  }
  assert.ok(coachView({}).note.includes('측정이 더 필요해요'), 'no reliable sessions yet shows the need-more wording, not an empty box');
});

test('coachView: no medical or diagnostic wording in the fixed texts', () => {
  const src = read('js/teacher-view.js');
  const block = src.slice(src.indexOf('function coachView'), src.indexOf('const exported'));
  assert.ok(block.length > 200);
  assert.doesNotMatch(block, /난독|진단(?!이 아니)|치료|장애|질환|증상/);
});

test('children page: the panel is built in the staff-only detail view, fetched on its own, text via textContent', () => {
  const js = read('js/children.js');
  assert.match(js, /api\.get\(`\/api\/children\/\$\{child\.id\}\/coach`\)/);
  assert.match(js, /function coachPanel\(/);
  assert.match(js, /const \{[^}]*\bcoachView\b[^}]*\} = window\.ReadingApp;/);
  const block = js.slice(js.indexOf('function coachRow('), js.indexOf('async function renderDetail'));
  assert.ok(block.length > 300);
  assert.doesNotMatch(block, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(block, /target: '_blank'/);
  assert.match(block, /rel: 'noopener'/);
  assert.match(block, /siteHeader\.SITE/, 'training paths belong to the academy site (dahim.kr), not this tool\'s host');
  assert.match(block, /v\.partsLine[\s\S]*t-coach-parts/, 'the parts line is drawn under the tag');
  assert.match(block, /console\.warn\('\[Coach\]/, 'a failed render is logged, not silent');
  assert.match(block, /\.filter\(Boolean\)/, 'no null child ever reaches replaceChildren');
  // a failed or slow coach request must not stop or delay the rest of the page
  assert.match(js, /coachPromise[\s\S]*\.catch\(/);
  assert.match(js, /box\.replaceChildren\(\.\.\.\[[\s\S]*coach\.panel/);
});

test('the coach panel exists nowhere a parent or student can reach', () => {
  // read.js asks GET /api/children/:id/coach for the pace base only (reading aids); it has no coach panel
  const readSrc = read('js/read.js').replace(/^\s*\/\/.*$/gm, '').replace(/PACE\.COACH_WAIT_MS/g, 'PACE.WAIT'); // the wait constant is named after the request
  assert.equal((readSrc.match(/coach/gi) || []).length, 1, 'read.js mentions coach only in the one paceBase request');
  assert.match(readSrc, /api\.get\(`\/api\/children\/\$\{child\.id\}\/coach`, \{ noRedirect: true \}\)/);
  assert.doesNotMatch(readSrc, /읽기 코치/);
  for (const f of ['report.html', 'js/report.js', 'read.html', 'index.html', 'login.html', 'invite.html', 'js/invite.js', 'js/practice.js']) {
    assert.doesNotMatch(read(f), /coach|읽기 코치/i, f);
  }
  assert.doesNotMatch(read('children.html'), /읽기 코치/, 'built by children.js, only for the child detail view');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'reports.js'), 'utf8');
  assert.doesNotMatch(server, /coach/i);
});

test('coach panel CSS: site tokens, wraps long text, phone block keeps it in one column', () => {
  const css = read('css/teacher.css');
  const rule = (sel) => { const i = css.indexOf(sel); return i < 0 ? '' : css.slice(i, css.indexOf('}', i)); };
  for (const sel of ['.t-coach-row {', '.t-coach-evidence {', '.t-coach-train {']) assert.ok(rule(sel), sel);
  assert.match(rule('.t-coach-row {'), /overflow-wrap: anywhere/);
  assert.match(rule('.t-coach-evidence {'), /font-size: 12(\.5)?px;[^}]*var\(--cd-ink-3\)|var\(--cd-ink-3\)[^}]*font-size: 12(\.5)?px/);
  const block = css.slice(css.indexOf('/* 읽기 코치'), css.indexOf('.t-records .t-panel-head'));
  assert.ok(block.length > 500, 'the coach block exists');
  assert.match(block, /var\(--cd-ink-3\)/, 'uses the skin tokens');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,6}\b/, 'no hard-coded colours in the coach block');
  // the phone block (<=640) stays what mobile.test.js guards; the panel adds to it
  const m = css.slice(css.indexOf('@media (max-width: 640px)'));
  assert.match(m, /\.t-coach-link \{[^}]*min-height: 44px/, 'the training link is a 44px touch target on phones');
});

// ---- reading aids: the chooser and the "읽기 도움 효과" block (teachers and the director only) ----
const AID_NOTE = '같은 아이의 같은 조건 기록을 비교한 추정이에요. 연습이나 순서의 영향일 수도 있으니 번갈아 측정해 보세요.';
const aidItem = (aid, status, extra = {}) => ({
  aid, status, parts: { speed: 'hold', regressions: 'better', skips: 'same' }, withN: 3, withoutN: 3, ...extra,
});
const okCoach = (aidEffect) => ({ status: 'ok', comparable: 7, excluded: 0, findings: [], progress: HOLD, aidEffect });

test('coachView aidLines labels and counts for chunks/pace/both', () => {
  const v = coachView(okCoach([
    aidItem('chunks', 'better', { parts: { speed: 'same', regressions: 'better', skips: 'hold' }, withN: 3, withoutN: 2 }),
    aidItem('pace', 'same', { withN: 1, withoutN: 3 }),
    aidItem('both', 'hold', { withN: 0, withoutN: 0 }),
  ]));
  assert.deepEqual(v.aidLines.map((l) => [l.aid, l.label]), [['chunks', '끊어 읽기 표시'], ['pace', '속도 띠'], ['both', '표시와 띠 함께']]);
  assert.deepEqual(v.aidLines.map((l) => l.counts), ['도움 있음 3번 · 도움 없음 2번 (최근 비교한 기록)', '도움 있음 1번 · 도움 없음 3번 (최근 비교한 기록)', '도움 있음 0번 · 도움 없음 0번 (최근 비교한 기록)']);
  assert.equal(v.aidLines[0].partsLine, '속도 비슷 · 되돌아가기 나아짐 · 건너뜀 판단 보류', 'reuses coachPartsLine');
  assert.equal(v.aidLines[1].partsLine, '속도 판단 보류 · 되돌아가기 나아짐 · 건너뜀 비슷', 'pace: speed is on hold');
  for (const l of v.aidLines) assert.deepEqual(Object.keys(l).sort(), ['aid', 'counts', 'label', 'partsLine', 'statusLabel']);
});

test('coachView aidLines statusLabel for all five statuses', () => {
  const expected = {
    better: '도움 없음보다 나아 보여요',
    same: '큰 차이가 없어요',
    worse: '도움 없음보다 어려워 보여요',
    mixed: '부분마다 달라요',
    hold: '판단하기엔 기록이 부족해요',
  };
  for (const [status, label] of Object.entries(expected)) {
    assert.equal(coachView(okCoach([aidItem('chunks', status)])).aidLines[0].statusLabel, label, status);
  }
});

test('coachView aidLines: not_interleaved reads as a hold that asks for alternating records; thin and null keep the old hold wording', () => {
  const NEED = '도움 없음과 번갈아 잰 기록이 필요해요';
  const label = (extra) => coachView(okCoach([aidItem('chunks', 'hold', extra)])).aidLines[0].statusLabel;
  assert.equal(label({ reason: 'not_interleaved' }), NEED);
  assert.equal(label({ reason: 'thin' }), '판단하기엔 기록이 부족해요');
  assert.equal(label({ reason: null }), '판단하기엔 기록이 부족해요');
  assert.equal(label({}), '판단하기엔 기록이 부족해요', 'an answer without `reason` (older server) is the plain hold');
  assert.equal(label({ reason: 'bogus' }), '판단하기엔 기록이 부족해요');
  // never a verdict: even a stray non-hold status with that reason is shown as the hold wording
  assert.equal(coachView(okCoach([aidItem('chunks', 'better', { reason: 'not_interleaved' })])).aidLines[0].statusLabel, NEED);
  // a judged item keeps its status wording
  assert.equal(coachView(okCoach([aidItem('chunks', 'better', { reason: null })])).aidLines[0].statusLabel, '도움 없음보다 나아 보여요');
});

test('coachView need_more: with aided records the note says plain records are missing; without, the old wording stays', () => {
  const NEED_PLAIN = '도움 없이 측정한 기록이 더 필요해요. 읽기 도움을 켠 측정은 코치 판단에 쓰지 않아요.';
  const base = { status: 'need_more', comparable: 0, excluded: 0, findings: [], progress: HOLD, aidEffect: [] };
  const aided = coachView({ ...base, aided: 4 });
  assert.ok(aided.note.startsWith(NOTE));
  assert.ok(aided.note.includes(NEED_PLAIN));
  assert.doesNotMatch(aided.note, /측정이 더 필요해요/, 'the generic line is replaced, not repeated');
  for (const c of [{ ...base, aided: 0 }, base, { ...base, aided: 'x' }, { ...base, aided: -1 }, { ...base, aided: 1.5 }]) {
    const v = coachView(c);
    assert.ok(v.note.includes('측정이 더 필요해요.'), JSON.stringify(c.aided));
    assert.doesNotMatch(v.note, /도움 없이 측정한 기록/);
  }
  // with another-screen records both lines show
  const both = coachView({ ...base, aided: 2, excluded: 1 });
  assert.ok(both.note.includes(NEED_PLAIN) && both.note.includes('다른 화면 크기 기록 1건은 비교에 쓰지 않았어요'));
  // status ok: never the need-more note, aided or not
  const ok = coachView({ status: 'ok', comparable: 4, excluded: 0, findings: [], progress: HOLD, aided: 5 });
  assert.doesNotMatch(ok.note, /더 필요해요/);
  assert.deepEqual(Object.keys(aided).sort(), ['aidLines', 'aidNote', 'note', 'partsLine', 'progressLabel', 'rows', 'title']);
});

test('coachView aidNote always present when aidLines non-empty and empty list gives no block', () => {
  assert.equal(coachView(okCoach([aidItem('chunks', 'same')])).aidNote, AID_NOTE);
  assert.equal(coachView(okCoach([aidItem('chunks', 'same'), aidItem('both', 'hold')])).aidNote, AID_NOTE);
  for (const bad of [okCoach([]), okCoach(undefined), okCoach(null), okCoach('x'), { status: 'ok' }, null, undefined]) {
    assert.deepEqual(coachView(bad).aidLines, [], JSON.stringify(bad));
  }
  assert.equal(coachView(okCoach([])).aidNote, AID_NOTE, 'the note text is fixed; the page draws it only with lines');
});

test('coachView unknown aid or status values do not throw and fall back to hold wording', () => {
  const v = coachView(okCoach([
    aidItem('chunks', 'bogus'),
    { aid: 'chunks', status: 'better', parts: null, withN: 'x', withoutN: -2 },
    aidItem('weird', 'better'),
    null, 7, 'x', {},
    { aid: 'pace' },
  ]));
  assert.ok(v.aidLines.length >= 2);
  assert.equal(v.aidLines[0].statusLabel, '판단하기엔 기록이 부족해요');
  assert.equal(v.aidLines[1].partsLine, '');
  assert.equal(v.aidLines[1].counts, '도움 있음 0번 · 도움 없음 0번 (최근 비교한 기록)');
  assert.ok(v.aidLines.every((l) => ['chunks', 'pace', 'both'].includes(l.aid)), 'unknown aid kinds are not drawn');
  assert.equal(v.aidLines.at(-1).aid, 'pace');
  assert.equal(v.aidLines.at(-1).statusLabel, '판단하기엔 기록이 부족해요');
});

test('withAid appends &aid= to a start link, replaces an existing one and leaves none alone', () => {
  assert.equal(withAid('/read.html?child=3', 'chunks'), '/read.html?child=3&aid=chunks');
  assert.equal(withAid('/read.html?child=3&profile=latest', 'both'), '/read.html?child=3&profile=latest&aid=both');
  assert.equal(withAid('/read.html?child=3&profile=12', 'pace'), '/read.html?child=3&profile=12&aid=pace');
  assert.equal(withAid('/read.html?child=3', 'none'), '/read.html?child=3');
  assert.equal(withAid('/read.html?child=3', 'bogus'), '/read.html?child=3', 'an invalid value is none');
  assert.equal(withAid('/read.html?child=3', undefined), '/read.html?child=3');
  assert.equal(withAid('/read.html?child=3&aid=pace', 'chunks'), '/read.html?child=3&aid=chunks', 'replaced, never duplicated');
  assert.equal(withAid('/read.html?aid=pace&child=3', 'both'), '/read.html?child=3&aid=both');
  assert.equal(withAid('/read.html?child=3&aid=pace&profile=latest', 'chunks'), '/read.html?child=3&profile=latest&aid=chunks');
  assert.equal(withAid('/read.html', 'pace'), '/read.html?aid=pace');
  assert.equal(withAid(withAid('/read.html?child=3', 'pace'), 'both').match(/aid=/g).length, 1);
});

test('children.js appends &aid= to the three start links and removes it for none', () => {
  const js = read('js/children.js');
  assert.match(js, /const \{[^}]*\bwithAid\b[^}]*\} = window\.ReadingApp;/);
  // one select, labelled 읽기 도움, with the four choices; not stored anywhere
  assert.match(js, /읽기 도움/);
  for (const t of ['도움 없음', '끊어 읽기 표시', '속도 띠', '둘 다']) assert.ok(js.includes(t), t);
  for (const v of ['none', 'chunks', 'pace', 'both']) assert.ok(js.includes(`'${v}'`), v);
  const block = js.slice(js.indexOf('function aidChooser('), js.indexOf('async function renderDetail'));
  assert.ok(block.length > 200, 'the chooser exists');
  assert.doesNotMatch(block, /localStorage|sessionStorage|api\.(post|put|patch)/);
  assert.doesNotMatch(block, /innerHTML|insertAdjacentHTML|outerHTML/);
  // all three start links go through the same helper, which remembers the plain address
  for (const href of ['/read.html?child=${child.id}`', '/read.html?child=${child.id}&profile=latest`', '/read.html?child=${ctx.childId}&profile=${s.id}`']) {
    assert.ok(js.includes(href), href);
  }
  assert.equal((js.match(/startLink\(/g) || []).length, 4, 'one definition + three links');
  assert.match(js, /dataset\.baseHref/);
  assert.match(js, /withAid\(a\.dataset\.baseHref, readingAid\)/, 'none gives back the plain address');
});

test('children page: the aid-effect block is drawn only from coachView lines, with textContent, and only when there are lines', () => {
  const js = read('js/children.js');
  const block = js.slice(js.indexOf('function aidEffectBlock('), js.indexOf('function coachPanel('));
  assert.ok(block.length > 200, 'the block exists');
  assert.doesNotMatch(block, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(block, /v\.aidLines\.length/);
  assert.match(block, /읽기 도움 효과/);
  assert.match(block, /v\.aidNote/);
  assert.match(js.slice(js.indexOf('function coachPanel(')), /aidEffectBlock\(v\)/);
});

test('aid-effect wording never claims a cause or a diagnosis', () => {
  const src = read('js/teacher-view.js');
  const block = src.slice(src.indexOf('const AID_LABEL'), src.indexOf('const exported'));
  assert.ok(block.length > 300);
  assert.doesNotMatch(block, /때문에|덕분|효과가 있|원인|난독|진단(?!이 아니)|치료|장애|질환|증상/);
});

test('aid chooser and block CSS: wraps on phones, 44px select, site tokens only', () => {
  const css = read('css/teacher.css');
  const rule = (sel) => { const i = css.indexOf(sel); return i < 0 ? '' : css.slice(i, css.indexOf('}', i)); };
  for (const sel of ['.t-aid-field {', '.t-aid-line {', '.t-aid-status {']) assert.ok(rule(sel), sel);
  assert.match(rule('.t-aid-line {'), /overflow-wrap: anywhere/);
  assert.doesNotMatch(css.slice(css.indexOf('/* 읽기 도움'), css.indexOf('.t-records .t-panel-head')), /#[0-9a-fA-F]{3,6}\b/);
  const m = css.slice(css.indexOf('@media (max-width: 640px)'));
  assert.match(m, /\.t-aid-field \{[^}]*grid-column: 1 \/ -1/, 'the chooser takes the full row on phones');
  assert.match(m, /\.t-aid-select \{[^}]*min-height: 44px/);
});
