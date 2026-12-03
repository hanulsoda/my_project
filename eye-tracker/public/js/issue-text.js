'use strict';
// 참고용 이유 한 줄 (teacher screens only) and the two "선생님이 본 것" toggle groups.
// ISSUE_TEXT: every reason code server/line-metrics.js can produce -> { reason, tip } in everyday
// Korean (what the measurement looked like, one practical thing to try). Never a verdict on the
// child; tests/issue-text.test.js derives the code list from the server source so none is forgotten.
// The observation control is shared by the child record card (children.js) and the staff-only block
// on the measurement finish screen (read.js); its state logic is pure (pressObservation /
// observationSaved) so it is unit-tested without a browser. All text goes in through h() (textContent).
(function (root) {
  const ISSUE_TEXT = Object.freeze({
    quality: Object.freeze({ reason: '시선이 중간중간 불안정하게 잡혔어요', tip: '밝은 곳에서 얼굴이 화면 가운데 오게 앉고, 자세를 고정한 채 다시 측정해 보세요' }),
    ambiguous: Object.freeze({ reason: '아이가 어느 줄을 읽었는지 가려내기 어려웠어요', tip: '화면과 눈 사이를 일정하게 두고 다시 측정해 보세요' }),
    'lines-at-screen-edge': Object.freeze({ reason: '글줄이 화면 맨 위나 맨 아래에 가까웠어요', tip: '기기를 세워 글이 화면 가운데 오게 놓고 다시 측정해 보세요' }),
    'edge-clamped': Object.freeze({ reason: '시선 위치가 화면 가장자리에 자꾸 걸렸어요', tip: '아이가 화면 정면에 앉았는지 보고 다시 측정해 보세요' }),
    'off-text': Object.freeze({ reason: '시선이 글 밖에 머문 시간이 길었어요', tip: '주변이 조용한 곳에서 다시 측정해 보세요' }),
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

  // ---- pure toggle logic --------------------------------------------------------------------
  // state: { saved, current, saving, failed }. A press -> { state, send } where send is the pair of
  // values to PATCH (both groups together) or null when the press is ignored (same value, or a save
  // is still in flight).
  const observationState = (obs) => { const v = observationValues(obs); return { saved: v, current: { ...v }, saving: false, failed: false }; };

  function pressObservation(state, key, value) {
    if (state.saving || state.current[key] === value) return { state, send: null };
    const current = { ...state.current, [key]: value };
    return { state: { ...state, current, saving: true, failed: false }, send: { ...current } };
  }

  // The save finished: ok -> keep the server's values; not ok -> both groups back to the last saved.
  function observationSaved(state, ok, serverObs) {
    if (ok) {
      const v = observationValues(serverObs || state.current);
      return { saved: v, current: { ...v }, saving: false, failed: false };
    }
    return { saved: state.saved, current: { ...state.saved }, saving: false, failed: true };
  }

  // ---- DOM: the two groups of toggle buttons ------------------------------------------------
  // initial: a saved observation (or null); save(values) -> Promise of the server's { completed, jumps }.
  function buildObservationControl(initial, save) {
    const { h } = root.ReadingApp;
    let state = observationState(initial);
    const msg = h('p', { class: 'obs-msg', role: 'status' });
    const buttons = [];
    const render = () => {
      for (const b of buttons) b.el.setAttribute('aria-pressed', String(state.current[b.key] === b.value));
      msg.textContent = state.failed ? SAVE_FAILED : '';
    };
    const press = async (key, value) => {
      const step = pressObservation(state, key, value);
      state = step.state;
      if (!step.send) return;
      render();
      try {
        state = observationSaved(state, true, await save(step.send));
      } catch {
        state = observationSaved(state, false);
      }
      render();
    };
    const groups = OBS_GROUPS.map((g) => {
      const row = h('div', { class: 'obs-options', role: 'group', 'aria-label': g.label });
      for (const [label, value] of g.options) {
        const el = h('button', { type: 'button', class: 'obs-btn', 'aria-pressed': 'false', onclick: () => press(g.key, value) }, label);
        buttons.push({ key: g.key, value, el });
        row.append(el);
      }
      return h('div', { class: 'obs-group' }, h('span', { class: 'obs-q' }, g.label), row);
    });
    render();
    return h('div', { class: 'obs' }, h('p', { class: 'obs-title' }, '선생님이 본 것'), ...groups, msg);
  }

  const exported = { ISSUE_TEXT, issueText, observationLabel, observationValues, OBS_GROUPS, SAVE_FAILED,
    observationState, pressObservation, observationSaved, buildObservationControl };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
