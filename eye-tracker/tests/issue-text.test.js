'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ISSUE_TEXT, issueText, observationLabel, OBS_GROUPS, SAVE_FAILED,
  observationInit, observationStep, observationPressed, createObservationController, canObserve,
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

test('tips for screen-edge and off-text point at the setup, never at the child', () => {
  assert.equal(ISSUE_TEXT['lines-at-screen-edge'].tip, '글이 화면 맨 위·아래에 붙지 않게 조금 멀리 앉거나 기기 높이를 맞추고 다시 측정해 보세요');
  assert.equal(ISSUE_TEXT['off-text'].tip, '보정 확인을 다시 하고, 얼굴이 화면 가운데 오게 앉아 다시 측정해 보세요');
  for (const t of Object.values(ISSUE_TEXT)) assert.doesNotMatch(t.tip, /조용한|집중|딴/, t.tip);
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

// ---- the observation control: pure reducer + controller with a hand-driven fake save ------------
const PAIRS = [['completed', true], ['completed', false], ['completed', null], ['jumps', 'none'], ['jumps', 'some'], ['jumps', null]];
// Which of the six buttons are pressed, as 'key:value' strings.
const pressed = (state) => PAIRS.filter(([k, v]) => observationPressed(state, k, v)).map(([k, v]) => `${k}:${v}`);

// A save whose promises are resolved/rejected by the test; records calls and the most in flight at once.
function fakeSave() {
  const calls = [];
  let open = 0;
  let maxOpen = 0;
  const save = (pair) => new Promise((resolve, reject) => {
    open += 1; maxOpen = Math.max(maxOpen, open);
    calls.push({
      pair,
      ok: (obs) => { open -= 1; resolve(obs === undefined ? { ...pair, at: 1 } : obs); },
      fail: (err) => { open -= 1; reject(err || new Error('x')); },
    });
  });
  return { save, calls, maxOpen: () => maxOpen };
}
const tick = () => new Promise((r) => setImmediate(r));
function controller(initial, opts = {}) {
  const f = fakeSave();
  let changes = 0;
  const c = createObservationController({ initial, save: f.save, onChange: () => { changes += 1; }, ...opts });
  return { c, f, changes: () => changes };
}

test('reducer: untouched control has nothing pressed and sends nothing', () => {
  const s = observationInit(null);
  assert.deepEqual(pressed(s), []);
  assert.equal(s.inFlight, null);
  assert.equal(s.pending, null);
  const { c, f } = controller(null);
  assert.deepEqual(pressed(c.state()), []);
  assert.equal(f.calls.length, 0);
});

test('reducer: reload with a stored null shows nothing pressed in that group; stored values show pressed', () => {
  assert.deepEqual(pressed(observationInit({ completed: null, jumps: 'some', at: 3 })), ['jumps:some']);
  assert.deepEqual(pressed(observationInit({ completed: false, jumps: null })), ['completed:false']);
  assert.deepEqual(pressed(observationInit({ completed: 'odd', jumps: 7 })), []);
});

test('reducer: explicit 못 봤어요 on an unanswered group is pressed and sends the pair with null', async () => {
  const s0 = observationInit(null);
  const a = observationStep(s0, { type: 'press', key: 'completed', value: null });
  assert.deepEqual(a.send, { completed: null, jumps: null });
  assert.deepEqual(pressed(a.state), ['completed:null']);
  assert.deepEqual(a.state.inFlight, { completed: null, jumps: null });
  const { c, f } = controller(null);
  c.press('completed', null);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].pair, { completed: null, jumps: null });
  f.calls[0].ok(null); // the server stores both-null as no observation
  await tick();
  assert.deepEqual(pressed(c.state()), ['completed:null'], 'stays pressed after the save in this view');
  assert.deepEqual(c.state().confirmed, { completed: null, jumps: null });
});

test('reducer: 못 봤어요 on a group with a stored value clears it (PATCH with null for that group)', async () => {
  const { c, f } = controller({ completed: true, jumps: 'none' });
  c.press('jumps', null);
  assert.deepEqual(f.calls[0].pair, { completed: true, jumps: null });
  assert.deepEqual(pressed(c.state()), ['completed:true', 'jumps:null']);
  f.calls[0].ok({ completed: true, jumps: null, at: 2 });
  await tick();
  assert.deepEqual(c.state().confirmed, { completed: true, jumps: null });
  assert.deepEqual(pressed(c.state()), ['completed:true', 'jumps:null']);
});

test('reducer: pressing the pressed value sends nothing (a value, and 못 봤어요 once pressed)', async () => {
  const s = observationInit({ completed: true, jumps: null });
  const same = observationStep(s, { type: 'press', key: 'completed', value: true });
  assert.equal(same.send, null);
  assert.equal(same.state, s, 'state unchanged');
  const { c, f } = controller({ completed: true, jumps: null });
  c.press('completed', true);
  assert.equal(f.calls.length, 0);
  c.press('jumps', null); // explicit 못 봤어요 on an unanswered group: one save
  assert.equal(f.calls.length, 1);
  f.calls[0].ok();
  await tick();
  c.press('jumps', null); // now pressed: nothing
  assert.equal(f.calls.length, 1);
});

test('reducer: presses during a save are coalesced into exactly one follow-up PATCH with the latest pair', async () => {
  const { c, f } = controller(null);
  c.press('completed', true);
  c.press('jumps', 'some');
  c.press('jumps', 'none');
  assert.equal(f.calls.length, 1, 'never a second PATCH while one is in flight');
  assert.deepEqual(pressed(c.state()), ['completed:true', 'jumps:none'], 'the view follows every press at once');
  assert.deepEqual(c.state().pending, { completed: true, jumps: 'none' });
  f.calls[0].ok({ completed: true, jumps: null, at: 1 }); // the older pair's success
  await tick();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[1].pair, { completed: true, jumps: 'none' });
  assert.deepEqual(pressed(c.state()), ['completed:true', 'jumps:none'], 'an older success does not overwrite the newer selection');
  assert.deepEqual(c.state().confirmed, { completed: true, jumps: null });
  f.calls[1].ok();
  await tick();
  assert.equal(f.calls.length, 2, 'nothing more to send');
  assert.deepEqual(c.state().confirmed, { completed: true, jumps: 'none' });
  assert.equal(c.state().inFlight, null);
  assert.equal(f.maxOpen(), 1);
});

test('reducer: failure of the final (coalesced) save reverts both groups to the last confirmed values and shows the message', async () => {
  const { c, f } = controller({ completed: false, jumps: 'some' });
  c.press('completed', true);
  c.press('jumps', 'none');
  f.calls[0].ok({ completed: true, jumps: 'some', at: 1 });
  await tick();
  assert.deepEqual(f.calls[1].pair, { completed: true, jumps: 'none' });
  f.calls[1].fail();
  await tick();
  assert.deepEqual(pressed(c.state()), ['completed:true', 'jumps:some'], 'back to what the server last confirmed');
  assert.equal(c.state().failed, true);
  assert.equal(c.message(), SAVE_FAILED);
  // a new press clears the message
  c.press('jumps', 'none');
  assert.equal(c.state().failed, false);
  assert.equal(c.message(), '');
});

test('reducer: a failed older save with a newer pending pair sends the pending pair; if that fails too, revert to the original', async () => {
  const { c, f } = controller({ completed: false, jumps: null });
  c.press('completed', true);
  c.press('jumps', null); // explicit 못 봤어요 while saving
  f.calls[0].fail();
  await tick();
  assert.equal(f.calls.length, 2, 'the latest pair is still sent once');
  assert.deepEqual(f.calls[1].pair, { completed: true, jumps: null });
  assert.equal(c.state().failed, false, 'no message while the latest pair is still being saved');
  f.calls[1].fail();
  await tick();
  assert.deepEqual(pressed(c.state()), ['completed:false'], '못 봤어요 is not left pressed after a revert');
  assert.equal(c.state().failed, true);
  assert.equal(f.maxOpen(), 1);
});

test('reducer: an explicit 못 봤어요 that was pressed survives a save; a revert clears view-only flags', () => {
  let s = observationInit({ completed: true, jumps: 'none' });
  s = observationStep(s, { type: 'press', key: 'completed', value: null }).state;
  assert.deepEqual(pressed(s), ['completed:null', 'jumps:none']);
  s = observationStep(s, { type: 'saved', obs: { completed: null, jumps: 'none' } }).state;
  assert.deepEqual(pressed(s), ['completed:null', 'jumps:none']);
  s = observationStep(s, { type: 'press', key: 'completed', value: false }).state;
  assert.deepEqual(pressed(s), ['completed:false', 'jumps:none']);
  s = observationStep(s, { type: 'failed', hint: '' }).state;
  assert.deepEqual(pressed(s), ['jumps:none'], 'revert: the stored null shows nothing pressed');
});

test('reducer: the failure hint (finish screen, 401) is shown with the message and cleared by the next press', async () => {
  const hint = '로그인이 끝났으면 아이 기록 카드에서 적을 수 있어요.';
  const { c, f } = controller(null, { failHint: (err) => (err && err.status === 401 ? hint : '') });
  c.press('completed', true);
  f.calls[0].fail(Object.assign(new Error('login required'), { status: 401 }));
  await tick();
  assert.equal(c.message(), SAVE_FAILED);
  assert.equal(c.hint(), hint);
  c.press('completed', true);
  assert.equal(c.hint(), '');
  f.calls[1].fail(Object.assign(new Error('x'), { status: 500 }));
  await tick();
  assert.equal(c.message(), SAVE_FAILED);
  assert.equal(c.hint(), '', 'other failures get no hint');
});

test('reducer: never mutates its input state; a save that throws synchronously is a failure', async () => {
  const s = observationInit({ completed: true, jumps: 'some' });
  const copy = JSON.parse(JSON.stringify(s));
  observationStep(s, { type: 'press', key: 'jumps', value: 'none' });
  observationStep(s, { type: 'saved', obs: null });
  observationStep(s, { type: 'failed' });
  assert.deepEqual(s, copy);
  const c = createObservationController({ initial: null, save: () => { throw new Error('boom'); } });
  c.press('completed', false);
  await tick();
  assert.equal(c.state().failed, true);
  assert.deepEqual(pressed(c.state()), []);
});

test('canObserve: only line-level records with a boolean reliable', () => {
  assert.equal(canObserve({ detail: 'line', reliable: true }), true);
  assert.equal(canObserve({ detail: 'line', reliable: false, linesRead: 0 }), true, 'a failed line-level record keeps it');
  assert.equal(canObserve({ detail: 'line' }), false);
  assert.equal(canObserve({ wpm: 80 }), false);
  assert.equal(canObserve({ detail: 'word', reliable: true }), false);
  assert.equal(canObserve(null), false);
  assert.equal(canObserve(undefined), false);
});
