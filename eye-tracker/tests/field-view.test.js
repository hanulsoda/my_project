'use strict';
// The director's "측정 현황" tab: the pure view model (public/js/teacher-view.js fieldView) and
// the page wiring contracts (source-level smoke tests, named as such).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fieldView, actionLabel, ACTION_LABEL } = require('../public/js/teacher-view.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const TEXT = { quality: { reason: '시선이 중간중간 불안정하게 잡혔어요' }, 'off-text': { reason: '시선이 글 밖에 머문 시간이 길었어요' } };
const group = (extra = {}) => ({
  bucket: '800×1200', sessions: 20, children: 5, aided: 4, unreliableRate: 0.25,
  topIssues: [{ code: 'quality', count: 3 }, { code: 'off-text', count: 2 }],
  checks: { n: 8, passRate: 0.875, medianVErrPx: 41.6 },
  observed: 12, rule1: { n: 10, disagree: 1, rate: 0.1 }, rule2: { n: 4, agree: 3, rate: 0.75 }, advice: 'keep', ...extra,
});
const one = (g, text = TEXT) => fieldView({ legacy: 0, groups: [g] }, text).groups[0];

test('fieldView labels for each advice', () => {
  const want = {
    need_data: ['아직 자료가 부족해요 (관찰을 적은 믿을 만한 측정 10번·아이 3명이 필요해요)', 'muted'],
    keep: ['지금 자료(관찰 10번)로는 기준을 바꿀 이유가 없어요', 'muted'],
    raise: ['기준을 올리는 것을 검토해 주세요 (믿을 만하다고 나온 측정 중 관찰과 다른 것이 10%를 넘어요)', 'warn'],
    lower_check: ['기준을 내릴 수 있는지 실측 자료로 확인해 주세요 (참고용 중 관찰과 맞은 것이 절반을 넘어요)', 'info'],
  };
  for (const [advice, [label, tone]] of Object.entries(want)) {
    const g = one(group({ advice }));
    assert.equal(g.adviceLabel, label, advice);
    assert.equal(g.adviceTone, tone, advice);
    assert.doesNotMatch(g.adviceLabel, /자동으로|바뀌었|바뀌어요|바꿨/, 'guidance only');
  }
  assert.equal(one(group({ advice: 'keep', rule1: { n: 23, disagree: 1, rate: 1 / 23 } })).adviceLabel, '지금 자료(관찰 23번)로는 기준을 바꿀 이유가 없어요');
  assert.notEqual(one(group({ advice: 'keep' })).adviceTone, 'ok', 'keep is neutral, not green');
});

test('fieldView: mostly 참고용 with need_data adds the setup hint; otherwise not', () => {
  const hint = ' 참고용이 대부분이라 자리·조명·거리부터 확인해 주세요.';
  const base = '아직 자료가 부족해요 (관찰을 적은 믿을 만한 측정 10번·아이 3명이 필요해요)';
  assert.equal(one(group({ advice: 'need_data', unreliableRate: 0.8 })).adviceLabel, base + hint);
  assert.equal(one(group({ advice: 'need_data', unreliableRate: 0.95 })).adviceLabel, base + hint);
  assert.equal(one(group({ advice: 'need_data', unreliableRate: 0.79 })).adviceLabel, base);
  assert.equal(one(group({ advice: 'raise', unreliableRate: 0.9 })).adviceLabel.endsWith(hint), false);
  assert.equal(one(group({ advice: 'need_data', unreliableRate: null })).adviceLabel, base);
});

test('fieldView: unseenJumps advisory line only when N > 0', () => {
  assert.equal(one(group({ unseenJumps: 2 })).unseenJumps, '선생님은 못 봤지만 기록에는 건너뜀·되돌아감이 있는 측정 2번 (판정에 넣지 않아요)');
  assert.equal(one(group({ unseenJumps: 0 })).unseenJumps, '');
  assert.equal(one(group()).unseenJumps, '');
  assert.equal(one(group({ unseenJumps: 'x' })).unseenJumps, '');
});

test('fieldView: three different buckets keep three different titles', () => {
  const v = fieldView({ legacy: 0, groups: [group({ bucket: '800×1200' }), group({ bucket: '1300×800' }), group({ bucket: '400×850' }), group({ bucket: 'unknown' })] }, TEXT);
  assert.deepEqual(v.groups.map((g) => g.title), ['화면 800×1200', '화면 1300×800', '화면 400×850', '화면 크기 모름']);
});

test('활동 기록 names the field-data download', () => {
  assert.equal(ACTION_LABEL['director.field_export'], '실측 자료 내려받음');
  assert.equal(actionLabel('director.field_export'), '실측 자료 내려받음');
});

test('fieldView: title, counts and the exact key set', () => {
  const g = one(group());
  assert.deepEqual(Object.keys(g).sort(), ['adviceLabel', 'adviceTone', 'checks', 'counts', 'issues', 'observed', 'rule1', 'rule2', 'title', 'unreliable', 'unseenJumps']);
  assert.equal(g.title, '화면 800×1200');
  assert.equal(g.counts, '측정 20번 · 아이 5명 · 읽기 도움 켠 측정 4번');
  assert.equal(one(group({ bucket: 'unknown' })).title, '화면 크기 모름');
  // every real bucket gets its own title (a hard-coded one-size label once hid all the other screens)
  assert.equal(one(group({ bucket: '1300×800' })).title, '화면 1300×800');
  assert.equal(one(group({ bucket: '1200×800' })).title, '화면 1200×800');
  assert.equal(one(group({ bucket: '12x80' })).title, '화면 크기 모름');
});

test('fieldView ratios and zero denominators', () => {
  const g = one(group());
  assert.equal(g.unreliable, '측정 20번 중 참고용 5번 (25%)');
  assert.equal(g.checks, '점검 8번 · 합격 88% · 세로 오차 가운데값 약 42 px');
  assert.equal(g.observed, '관찰을 적은 측정 12번');
  assert.equal(g.rule1, '믿을 만한 측정 10번 중 관찰과 다른 것 1번 (10%)');
  assert.equal(g.rule2, '품질 때문에 참고용인 측정 4번 중 관찰과 맞은 것 3번 (75%)');
  const z = one(group({ checks: { n: 0, passRate: null, medianVErrPx: null }, rule1: { n: 0, disagree: 0, rate: null }, rule2: { n: 0, agree: 0, rate: null }, unreliableRate: null, sessions: 0 }));
  assert.equal(z.checks, '아직 없음');
  assert.equal(z.rule1, '믿을 만한 측정 중 관찰과 비교한 것: 아직 없음');
  assert.equal(z.rule2, '품질 때문에 참고용인 측정 중 관찰과 비교한 것: 아직 없음');
  assert.equal(z.unreliable, '측정 0번 중 참고용 0번 (0%)');
  const noMedian = one(group({ checks: { n: 3, passRate: 1, medianVErrPx: null } }));
  assert.equal(noMedian.checks, '점검 3번 · 합격 100%');
});

test('fieldView legacy note', () => {
  assert.equal(fieldView({ legacy: 7, groups: [] }, TEXT).legacyNote, '예전 방식 기록 7건은 빼고 셌어요. "다시 분석"하면 들어와요.');
  assert.equal(fieldView({ legacy: 0, groups: [] }, TEXT).legacyNote, '');
  assert.equal(fieldView({ groups: [] }, TEXT).legacyNote, '');
});

test('fieldView issue names use the plain wording', () => {
  assert.equal(one(group()).issues, '시선이 중간중간 불안정하게 잡혔어요 3번 · 시선이 글 밖에 머문 시간이 길었어요 2번');
  assert.equal(one(group({ topIssues: [{ code: 'unknown', count: 4 }] })).issues, '이유 모름 (다시 분석하면 나와요) 4번');
  assert.equal(one(group({ topIssues: [{ code: 'brand-new', count: 1 }] })).issues, 'brand-new 1번');
  const many = one(group({ topIssues: [1, 2, 3, 4].map((n) => ({ code: `c${n}`, count: n })) })).issues;
  assert.equal(many.split(' · ').length, 3, 'up to three');
  assert.equal(one(group({ topIssues: [] })).issues, '');
});

test('fieldView unknown advice or odd summary never throws', () => {
  for (const bad of [undefined, null, 5, 'x', {}, { groups: null }, { groups: [null, 3, {}] }, { legacy: 'a', groups: [{ bucket: 7, topIssues: 'x', checks: null, rule1: 4, advice: {} }] }]) {
    assert.doesNotThrow(() => fieldView(bad), JSON.stringify(bad));
    assert.doesNotThrow(() => fieldView(bad, null));
  }
  assert.deepEqual(fieldView(null).groups, []);
  const g = one(group({ advice: 'something-new' }));
  assert.equal(g.adviceLabel, '아직 자료가 부족해요 (관찰을 적은 믿을 만한 측정 10번·아이 3명이 필요해요)');
  assert.equal(g.adviceTone, 'muted');
  assert.match(one({ advice: 'keep' }).adviceLabel, /관찰 0번/);
  assert.equal(one({}).title, '화면 크기 모름');
});

// ---- wiring (source-level smoke tests) -------------------------------------------------------
test('smoke: the field tab is admin-only and the download link points to /api/admin/field-data.csv', () => {
  const html = read('children.html');
  assert.match(html, /<a class="dh-ph-tab tab" href="#field" data-view="field" hidden data-admin-only>측정 현황<\/a>/);
  assert.match(html, /<a [^>]*href="\/api\/admin\/field-data\.csv"[^>]* download[^>]*>실측 자료 내려받기 \(숫자만\)<\/a>/);
  assert.match(html, /아직 줄 단위로 분석된 측정이 없어요\./);
  assert.match(html, /이 숫자는 안내예요\. 기준값은 자동으로 바뀌지 않아요\./);
  assert.match(html, /id="view-field"/);
  assert.match(html, /id="field-error"[^>]*>.*현황을 불러오지 못했어요\. 잠시 뒤 다시 열어 주세요\./);
  const js = read('js/children.js');
  assert.match(js, /hash === 'field' && isAdmin/);
  assert.match(js, /data-view="field"/);
  assert.match(js, /\/api\/admin\/field-summary/);
  assert.doesNotMatch(js.slice(js.indexOf('async function renderField')), /innerHTML/);
  assert.match(js, /g\.unseenJumps \? h\('span', \{ class: 'f-unseen' \}, g\.unseenJumps\) : null/);
});
