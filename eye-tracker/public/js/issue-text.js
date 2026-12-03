'use strict';
// 참고용 이유 한 줄 (teacher screens only) and the two "선생님이 본 것" toggle groups.
// ISSUE_TEXT: every reason code server/line-metrics.js can produce -> { reason, tip } in everyday
// Korean (what the measurement looked like, one practical thing to try). Never a verdict on the
// child; tests/issue-text.test.js derives the code list from the server source so none is forgotten.
// The observation control is shared by the child record card (children.js) and the staff-only block
// on the measurement finish screen (read.js). Its state logic is a pure reducer (observationInit /
// observationStep) driven by a small controller (createObservationController) that owns the one
// save in flight, so both are unit-tested without a browser; the DOM builder only renders the
// reducer's state and forwards presses. All text goes in through h() (textContent).
(function (root) {
  const ISSUE_TEXT = Object.freeze({
    quality: Object.freeze({ reason: '시선이 중간중간 불안정하게 잡혔어요', tip: '밝은 곳에서 얼굴이 화면 가운데 오게 앉고, 자세를 고정한 채 다시 측정해 보세요' }),
    ambiguous: Object.freeze({ reason: '아이가 어느 줄을 읽었는지 가려내기 어려웠어요', tip: '화면과 눈 사이를 일정하게 두고 다시 측정해 보세요' }),
    'lines-at-screen-edge': Object.freeze({ reason: '글줄이 화면 맨 위나 맨 아래에 가까웠어요', tip: '글이 화면 맨 위·아래에 붙지 않게 조금 멀리 앉거나 기기 높이를 맞추고 다시 측정해 보세요' }),
    'edge-clamped': Object.freeze({ reason: '시선 위치가 화면 가장자리에 자꾸 걸렸어요', tip: '아이가 화면 정면에 앉았는지 보고 다시 측정해 보세요' }),
    'off-text': Object.freeze({ reason: '시선이 글 밖에 머문 시간이 길었어요', tip: '보정 확인을 다시 하고, 얼굴이 화면 가운데 오게 앉아 다시 측정해 보세요' }),
    'no-sweep': Object.freeze({ reason: '왼쪽에서 오른쪽으로 훑는 움직임이 뚜렷하지 않았어요', tip: '눈 높이를 화면에 맞추고 다시 측정해 보세요' }),
    'no-progression': Object.freeze({ reason: '시선이 줄을 따라 아래로 내려가는 모습이 뚜렷하지 않았어요', tip: '머리를 가만히 두고 읽도록 안내한 뒤 다시 측정해 보세요' }),
    'thin-passes': Object.freeze({ reason: '한 줄을 훑은 시선 기록이 너무 적었어요', tip: '밝은 곳에서 카메라가 얼굴을 잘 보게 하고 다시 측정해 보세요' }),
    'passes-per-line': Object.freeze({ reason: '한 줄을 여러 번 오간 것처럼 기록되었어요', tip: '화면 거리를 일정하게 두고 다시 측정해 보세요' }),
    'regressions-incomplete': Object.freeze({ reason: '앞 줄로 여러 번 돌아가고 끝까지 읽지 않은 것처럼 기록되었어요', tip: '중간에 자세가 바뀌지 않게 하고 다시 측정해 보세요' }),
    'unsupported-anomaly': Object.freeze({ reason: '건너뜀이나 되돌아감이 있었는지 확실하게 가리기 어려웠어요', tip: '보정 확인을 다시 하고 측정해 보세요' }),
    'nothing-read': Object.freeze({ reason: '읽은 줄이 잡히지 않았어요', tip: '카메라가 얼굴을 잘 보는지 확인하고 다시 측정해 보세요' }),
    'no-data': Object.freeze({ reason: '시선 기록이 거의 없었어요', tip: '카메라 허용과 조명을 확인하고 다시 측정해 보세요' }),
  });
  const UNKNOWN_CODE = Object.freeze({ reason: '시선이 안정적으로 잡히지 않았어요', tip: '자세와 밝기를 확인하고 다시 측정해 보세요' });
  const NO_ISSUES = Object.freeze({ reason: '이유를 알 수 없어요', tip: '"다시 분석"을 누르면 이유가 나와요' });

  // issues: the session's metrics.issues. [] (reliable) -> null; missing -> the "unknown" wording;
  // otherwise the first code that has an entry (a code nobody wrote words for -> a general line).
  function issueText(issues) {
    if (!Array.isArray(issues)) return { ...NO_ISSUES };
    if (issues.length === 0) return null;
    for (const code of issues) {
      if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(ISSUE_TEXT, code)) return { ...ISSUE_TEXT[code] };
    }
    return { ...UNKNOWN_CODE };
  }

  const COMPLETED_TEXT = Object.freeze({ true: '끝까지 읽음', false: '끝까지 읽지 못함' });
  const JUMPS_TEXT = Object.freeze({ none: '건너뜀·되돌아감 없음', some: '건너뜀·되돌아감 있음' });
  const OBS_COMPLETED = [true, false, null];
  const OBS_JUMPS = ['none', 'some', null];

  // The two saved values of an observation, each normalised to a known value or null.
  function observationValues(obs) {
    const o = obs && typeof obs === 'object' ? obs : {};
    return {
      completed: OBS_COMPLETED.includes(o.completed) ? o.completed : null,
      jumps: OBS_JUMPS.includes(o.jumps) ? o.jumps : null,
    };
  }

  // One line for a saved observation; '' when there is none.
  function observationLabel(obs) {
    if (!obs || typeof obs !== 'object') return '';
    const v = observationValues(obs);
    const completed = v.completed === null ? '끝까지 읽었는지 못 봄' : COMPLETED_TEXT[v.completed];
    const jumps = v.jumps === null ? '건너뜀·되돌아감 못 봄' : JUMPS_TEXT[v.jumps];
    return `${completed} · ${jumps}`;
  }

  const OBS_GROUPS = Object.freeze([
    Object.freeze({ key: 'completed', label: '끝까지 읽었나요?', options: Object.freeze([['예', true], ['아니요', false], ['못 봤어요', null]]) }),
    Object.freeze({ key: 'jumps', label: '줄을 건너뛰거나 되돌아갔나요?', options: Object.freeze([['없었어요', 'none'], ['있었어요', 'some'], ['못 봤어요', null]]) }),
  ]);
  const SAVE_FAILED = '저장하지 못했어요. 다시 눌러 주세요.';

  // Only line-level records (the ones the director's summary counts) get the control; a failed
  // line-level record keeps it. Legacy (word-level) records and records without `reliable` do not.
  const canObserve = (m) => Boolean(m && typeof m === 'object' && m.detail === 'line' && typeof m.reliable === 'boolean');

  // ---- pure reducer -------------------------------------------------------------------------
  // The server stores one value per group: true/false ('none'/'some') or null, and null means both
  // "never answered" and "못 봤어요". So each group shows three states:
  //   nothing pressed (view null, unseen false) - unanswered, or a stored null after a reload;
  //   a value pressed (view = that value);
  //   못 봤어요 pressed (view null, unseen true) - only after a press in this view (view-only flag).
  // State (never mutated; every step returns a new object or the same one when nothing changes):
  //   confirmed { completed, jumps }  the last values the server confirmed (the revert target)
  //   view      { completed, jumps }  what the buttons show
  //   unseen    { completed, jumps }  booleans: 못 봤어요 pressed in this view
  //   inFlight  pair | null           the pair being PATCHed (at most one at a time)
  //   pending   pair | null           a newer pair to send once inFlight settles (latest press wins)
  //   failed    boolean, hint string  the save message (and an optional extra line)
  // Events -> { state, send } (send: the pair to PATCH now, or null):
  //   press  {key, value}  same as shown -> unchanged, no send. Otherwise view/unseen updated,
  //                        message cleared; nothing in flight -> inFlight = pair, send it;
  //                        in flight -> pending = pair (coalesced), no send.
  //   saved  {obs}         confirmed = obs (undefined -> the inFlight pair). pending -> it becomes
  //                        inFlight and is sent; the view keeps the newer selection. No pending ->
  //                        view = confirmed, unseen kept only where confirmed is null.
  //   failed {hint}        pending -> it becomes inFlight and is sent (it carries both groups), no
  //                        message yet. No pending -> view = confirmed, unseen cleared, failed = true.
  const NO_UNSEEN = Object.freeze({ completed: false, jumps: false });
  const samePair = (a, b) => a.completed === b.completed && a.jumps === b.jumps;

  function observationInit(obs) {
    const v = observationValues(obs);
    return { confirmed: v, view: { ...v }, unseen: { ...NO_UNSEEN }, inFlight: null, pending: null, failed: false, hint: '' };
  }

  function observationPressed(state, key, value) {
    return value === null ? state.unseen[key] === true : state.view[key] === value;
  }

  function observationStep(state, event) {
    const e = event && typeof event === 'object' ? event : {};
    if (e.type === 'press') {
      if (!Object.hasOwn(state.view, e.key) || observationPressed(state, e.key, e.value)) return { state, send: null };
      const view = { ...state.view, [e.key]: e.value };
      const unseen = { ...state.unseen, [e.key]: e.value === null };
      const next = { ...state, view, unseen, failed: false, hint: '' };
      if (state.inFlight) return { state: { ...next, pending: { ...view } }, send: null };
      return { state: { ...next, inFlight: { ...view } }, send: { ...view } };
    }
    if (!state.inFlight) return { state, send: null }; // a settle with nothing in flight: ignore
    if (e.type === 'saved') {
      const confirmed = observationValues(e.obs === undefined ? state.inFlight : e.obs);
      if (state.pending) return { state: { ...state, confirmed, inFlight: state.pending, pending: null }, send: { ...state.pending } };
      const unseen = { completed: state.unseen.completed && confirmed.completed === null, jumps: state.unseen.jumps && confirmed.jumps === null };
      const view = samePair(state.view, confirmed) ? state.view : { ...confirmed };
      return { state: { ...state, confirmed, view, unseen, inFlight: null }, send: null };
    }
    if (e.type === 'failed') {
      if (state.pending) return { state: { ...state, inFlight: state.pending, pending: null }, send: { ...state.pending } };
      return {
        state: { ...state, view: { ...state.confirmed }, unseen: { ...NO_UNSEEN }, inFlight: null, failed: true, hint: typeof e.hint === 'string' ? e.hint : '' },
        send: null,
      };
    }
    return { state, send: null };
  }

  // ---- controller: runs the reducer and the one save in flight (no DOM) ------------------------
  // save(pair) -> Promise of the server's observation; failHint(err) -> an extra line or ''.
  // onChange() is called after every state change.
  function createObservationController({ initial, save, failHint, onChange } = {}) {
    let state = observationInit(initial);
    const run = (event) => {
      const step = observationStep(state, event);
      const changed = step.state !== state;
      state = step.state;
      if (changed && onChange) onChange();
      if (step.send) send(step.send);
    };
    async function send(pair) {
      let obs;
      try {
        obs = await save(pair);
      } catch (err) {
        let hint = '';
        try { hint = failHint ? failHint(err) || '' : ''; } catch { hint = ''; }
        return run({ type: 'failed', hint });
      }
      return run({ type: 'saved', obs });
    }
    return {
      press: (key, value) => run({ type: 'press', key, value }),
      state: () => state,
      pressed: (key, value) => observationPressed(state, key, value),
      message: () => (state.failed ? SAVE_FAILED : ''),
      hint: () => (state.failed ? state.hint : ''),
    };
  }

  // ---- DOM: the two groups of toggle buttons ------------------------------------------------
  // initial: a saved observation (or null); save(values) -> Promise of the server's { completed, jumps }.
  // opts.failHint(err): an extra line shown under the failure message (finish screen: a 401).
  function buildObservationControl(initial, save, opts = {}) {
    const { h } = root.ReadingApp;
    const msg = h('p', { class: 'obs-msg', role: 'status' });
    const hint = h('p', { class: 'obs-hint', hidden: true });
    const buttons = [];
    const render = () => {
      for (const b of buttons) b.el.setAttribute('aria-pressed', String(ctl.pressed(b.key, b.value)));
      msg.textContent = ctl.message();
      hint.textContent = ctl.hint();
      hint.hidden = !ctl.hint();
    };
    const ctl = createObservationController({ initial, save, failHint: opts.failHint, onChange: render });
    const groups = OBS_GROUPS.map((g) => {
      const row = h('div', { class: 'obs-options', role: 'group', 'aria-label': g.label });
      for (const [label, value] of g.options) {
        const el = h('button', { type: 'button', class: 'obs-btn', 'aria-pressed': 'false', onclick: () => ctl.press(g.key, value) }, label);
        buttons.push({ key: g.key, value, el });
        row.append(el);
      }
      return h('div', { class: 'obs-group' }, h('span', { class: 'obs-q' }, g.label), row);
    });
    render();
    return h('div', { class: 'obs' }, h('p', { class: 'obs-title' }, '선생님이 본 것'), ...groups, msg, hint);
  }

  const exported = { ISSUE_TEXT, issueText, observationLabel, observationValues, OBS_GROUPS, SAVE_FAILED,
    canObserve, observationInit, observationStep, observationPressed, createObservationController, buildObservationControl };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
