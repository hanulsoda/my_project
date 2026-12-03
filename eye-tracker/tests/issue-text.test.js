'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ISSUE_TEXT, issueText, observationLabel, observationState, pressObservation, observationSaved, OBS_GROUPS,
} = require('../public/js/issue-text.js');

test('issueText covers every code reliabilityIssues can produce', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'line-metrics.js'), 'utf8');
  const codes = new Set([...src.matchAll(/issues(?:\.push\(|: \[)\s*'([a-z-]+)'/g)].map((m) => m[1]));
  assert.ok(codes.size >= 13, `found ${[...codes].join(',')}`);
  for (const c of codes) {
    assert.ok(ISSUE_TEXT[c], `no wording for ${c}`);
    const t = issueText([c]);
    assert.equal(t.reason, ISSUE_TEXT[c].reason);
    assert.ok(t.reason && t.tip, c);
    assert.doesNotMatch(`${t.reason}${t.tip}`, /진단|장애|난독|문제가 있|잘못/, c);
  }
});

test('issueText: null for [], unknown wording for missing issues and unknown codes, never throws on odd input', () => {
  assert.equal(issueText([]), null);
  const unknown = { reason: '이유를 알 수 없어요', tip: '"다시 분석"을 누르면 이유가 나와요' };
  assert.deepEqual(issueText(undefined), unknown);
  assert.deepEqual(issueText(null), unknown);
  assert.deepEqual(issueText('quality'), unknown);
  assert.deepEqual(issueText({}), unknown);
  assert.equal(issueText(['nope']).reason, '시선이 안정적으로 잡히지 않았어요', 'unknown code -> general wording');
  assert.equal(issueText(['nope', 'quality']).reason, ISSUE_TEXT.quality.reason, 'first known code wins');
  assert.equal(issueText(['ambiguous', 'quality']).reason, ISSUE_TEXT.ambiguous.reason);
  for (const odd of [[null], [1, {}], [undefined, 'off-text'], [[]], ['__proto__'], ['toString']]) assert.doesNotThrow(() => issueText(odd));
  assert.ok(issueText(['toString']).reason, 'inherited property names are not codes');
  assert.ok(Object.isFrozen(ISSUE_TEXT));
  issueText(['quality']).reason = 'changed';
  assert.notEqual(ISSUE_TEXT.quality.reason, 'changed', 'callers get a copy');
});

test('observationLabel for all 9 combinations, and empty for none', () => {
  const c = { true: '끝까지 읽음', false: '끝까지 읽지 못함', null: '끝까지 읽었는지 못 봄' };
  const j = { none: '건너뜀·되돌아감 없음', some: '건너뜀·되돌아감 있음', null: '건너뜀·되돌아감 못 봄' };
  for (const completed of [true, false, null]) {
    for (const jumps of ['none', 'some', null]) {
      assert.equal(observationLabel({ completed, jumps, at: 1 }), `${c[completed]} · ${j[jumps]}`);
    }
  }
  assert.equal(observationLabel({ completed: true, jumps: 'none' }), '끝까지 읽음 · 건너뜀·되돌아감 없음');
  for (const none of [null, undefined, 5, 'x']) assert.equal(observationLabel(none), '');
  assert.doesNotThrow(() => observationLabel({ completed: 'maybe', jumps: 3 }));
});

test('observation groups use the exact labels', () => {
  assert.deepEqual(OBS_GROUPS.map((g) => [g.label, g.options.map((o) => o[0])]), [
    ['끝까지 읽었나요?', ['예', '아니요', '못 봤어요']],
    ['줄을 건너뛰거나 되돌아갔나요?', ['없었어요', '있었어요', '못 봤어요']],
  ]);
});

test('pressObservation: sets one group, sends both values, ignores repeats and presses while saving', () => {
  let s = observationState({ completed: true, jumps: null, at: 5 });
  assert.deepEqual(s.current, { completed: true, jumps: null });
  assert.equal(pressObservation(s, 'completed', true).send, null, 'pressing the pressed button does nothing');
  const a = pressObservation(s, 'jumps', 'some');
  assert.deepEqual(a.send, { completed: true, jumps: 'some' });
  assert.equal(a.state.saving, true);
  assert.deepEqual(a.state.saved, { completed: true, jumps: null }, 'saved values wait for the server');
  assert.equal(pressObservation(a.state, 'completed', false).send, null, 'ignored while a save is in flight');
  s = observationSaved(a.state, true, { completed: true, jumps: 'some', at: 9 });
  assert.deepEqual(s, { saved: { completed: true, jumps: 'some' }, current: { completed: true, jumps: 'some' }, saving: false, failed: false });
  assert.ok(pressObservation(s, 'completed', false).send, 'presses work again after the save');
});

test('observationSaved: failure restores both groups to the last saved values; success keeps the server values', () => {
  const s0 = observationState({ completed: false, jumps: 'none' });
  const a = pressObservation(s0, 'completed', null);
  const bad = observationSaved(a.state, false);
  assert.deepEqual(bad.current, { completed: false, jumps: 'none' });
  assert.deepEqual(bad.saved, { completed: false, jumps: 'none' });
  assert.equal(bad.failed, true);
  assert.equal(bad.saving, false);
  assert.equal(pressObservation(bad, 'completed', null).state.failed, false, 'a new press clears the message');
  const ok = observationSaved(a.state, true, { completed: null, jumps: null });
  assert.deepEqual(ok.current, { completed: null, jumps: null });
  assert.deepEqual(observationState(null).current, { completed: null, jumps: null });
});
