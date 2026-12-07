'use strict';
// Measurement flow: consent check -> choose passage -> camera -> 자리 잡기 (posture check) -> ball
// calibration -> 보정 확인 (5 dots, result screen) -> (optional "색으로 보기" rehearsal, nothing
// recorded) -> read (one or more pages) -> upload.
// The camera <video> is a local preview only. The only things sent are {passageId, screen,
// words (boxes), samples ({t,x,y}), calibration (numbers: error px, passed, attempts, screen,
// size mode)}; in "fill" mode words and samples also carry `page`.
// ?profile=<session id>|latest (teacher) or a student's own latest passed check: the saved error
// feeds the layout (errPx), kind/level/size are pre-selected and the measurement starts by itself.
// The posture check and the ball calibration are never skipped.
// ?aid=none|chunks|pace|both (teacher/director only; a student session is always 'none'): 끊어 읽기
// 표시 (chunks.js, a class on the word spans) and/or 속도 띠 (pace-band.js, one fixed overlay). Neither
// changes a word box, so the uploaded boxes are the same with and without; the upload carries `aid`.
(function () {
  const {
    api, h, GRADE_LABEL, layoutPassage, fitFontPx, makeMeasure, planReading, fillColumn, FILL, runBallCalibration, startCapture,
    startPractice, PRACTICE_TEXT, CALIBRATION_SECONDS, watchGeometry, geometryOf,
    CALIB, checkResult, resultKind, calibrationRecord, applyProfile, postureHint, startPostureCheck, runDotCheck, longPressToggle,
    chunkEnds, applyChunkMarks, paceSchedule, paceWpm, startPaceBand, withTimeout, PACE, parseAid, isStaffRole, lineRects, lineWordCounts, aidLine,
  } = window.ReadingApp;
  const $ = (id) => document.getElementById(id);
  const SCREENS = ['s-loading', 's-error', 's-consent', 's-camera', 's-setup', 's-small', 's-ready', 's-check', 's-sending', 's-fail', 's-limit', 's-finish'];
  const DONE_BAR_PX = 64; // keep the passage clear of the "다음"/"다 읽었어요" button (fixed, bottom-right)
  const TAP_GUARD_MS = 500; // clicks this soon after a screen/page change are ignored (double tap)
  const DONE_MIN_SHOWN_MS = 1000; // 다 읽었어요 only works once the last page has been shown this long

  let child = null;
  let passages = [];
  let pool = null; // academy pool: the passage-suggestions answer (unread 새 지문 of one level), or null
  let passage = null;
  let capture = null;
  let screenAtStart = null;
  let payload = null;
  let cameraOn = false;
  let startAsked = false; // a start was tapped, or the saved-value start ran
  let fillMode = true; // 글자 크기: 꽉 채우기 (fill.js planReading) or 지문 기본 크기 (fitFontPx)
  let practiceOn = false;
  let plan = null; // fill plan
  let pageIdx = 0;
  let pageWords = []; // word boxes of the pages shown so far (fill mode)
  let practice = null;
  let geometry = null; // watchGeometry() from planning to the end of the measurement
  let shownAt = 0; // when the current screen/page was shown (performance.now)
  let posture = null; // startPostureCheck() while 자리 잡기 is shown
  let attempts = 0; // 보정 확인 runs in this measurement (uploaded, 1..9)
  let round = 0; // failed checks since the last 자리 잡기 (2nd -> back to 자리 잡기)
  let calibration = null; // calibrationRecord() of the latest check, sent with the upload
  let basePitchPx = null; // line pitch of the 지문 기본 크기 layout
  let profile = null; // applyProfile() of a saved check (errPx for the layout), or null
  let savedCheck = null; // the saved passed check as the server sent it (screen, posture): only for the 자리 잡기 hint
  let sittingBox = null; // posture.lastBox() when the child pressed 공 따라가기 start: {cx, cy, w} or null
  let aid = 'none'; // the effective reading aid: none|chunks|pace|both (parseAid; always none for a student)
  let paceBaseReq = null; // Promise of the saved-record paceBase ({wpm, screen} or null), only with a band aid
  let paceInfo = null; // paceWpm() answer {wpm, source} for the band, or null
  let paceBand = null; // startPaceBand() of the page being shown: stopped before any new one, and on every exit
  let baseBoxes = []; // word boxes of the 지문 기본 크기 layout (renderPassage), for its one band

  // A phone (also turned sideways) or a viewport under 600px cannot measure (screen-size.js).
  const phoneRefused = () => window.ReadingApp.screenSize.phoneRefusal({ viewportW: window.innerWidth, screenW: window.screen.width, screenH: window.screen.height });

  function show(id) {
    stopBand(); // no band over a result, failure, error, consent or calibration screen
    for (const s of SCREENS) $(s).hidden = s !== id;
    $('passage-wrap').hidden = true;
  }

  function showError(title, text) {
    $('error-title').textContent = title;
    $('error-text').textContent = text;
    show('s-error');
  }

  function stopCamera() {
    stopBand();
    const wasOn = cameraOn;
    cameraOn = false;
    if (practice) { practice.stop(); practice = null; }
    if (posture) { posture.stop(); posture = null; }
    if (geometry) { geometry.stop(); geometry = null; }
    if (wasOn) { try { window.webgazer.end(); } catch { /* already stopped */ } }
    // Always release, even when the start failed: WebGazer can hold a stream it never attached
    // to a <video>, which would leave the camera light on.
    window.ReadingApp.releaseCamera(document);
  }
  window.addEventListener('pagehide', stopCamera);
  // A page brought back from the back/forward cache has its camera and tracker stopped: start over.
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
  // Leaving during the reading (home button, another app, screen lock) stops the frames while the
  // clock runs on: the gap would be stored as part of an ordinary record. The reading ends instead.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || !capture) return;
    capture.stop();
    capture = null;
    stopCamera();
    showError('측정이 멈췄어요', '읽는 중에 다른 화면으로 나갔다 와서 이 기록은 쓸 수 없어요. 처음부터 다시 시작해 주세요.');
  });

  // ---- setup ------------------------------------------------------------------------------
  // Passage source. 기준 지문: the band's fixed reference passages (full text in the list). 새 지문:
  // with the academy pool, a 수준 select and up to 20 unread suggestions for this child (titles
  // only; the chosen passage's text is fetched at start); without it, the band's sample passages.
  const hasPool = () => Boolean(pool && pool.levels.some((l) => l.count > 0));

  function fillPassageSelect() {
    const kind = document.querySelector('input[name="kind"]:checked').value;
    const fromPool = kind === 'new' && hasPool();
    $('level-field').hidden = !fromPool;
    $('pool-actions').hidden = !fromPool;
    const list = fromPool ? pool.items : passages.filter((p) => p.kind === kind && !p.level);
    $('passage-select').replaceChildren(...list.map((p) => h('option', { value: p.id }, p.title)));
    if (!fromPool) return;
    $('level-select').replaceChildren(...pool.levels.filter((l) => l.count > 0).map((l) => h('option', { value: l.level }, `${l.label} (안 읽은 글 ${l.unread}개)`)));
    $('level-select').value = pool.level;
    $('more-passages').disabled = pool.total <= pool.items.length;
    $('pool-note').textContent = pool.total === 0
      ? '이 수준의 글은 모두 읽었어요. 다른 수준을 골라 주세요.'
      : `안 읽은 글 ${pool.total}개 가운데 ${pool.offset + 1}~${pool.offset + pool.items.length}번째예요.`;
  }

  async function loadSuggestions(level, offset = 0) {
    const qs = new URLSearchParams({ offset: String(offset) });
    if (level) qs.set('level', level);
    return api.get(`/api/children/${child.id}/passage-suggestions?${qs}`);
  }

  async function showSuggestions(level, offset) {
    for (const id of ['level-select', 'more-passages', 'passage-select']) $(id).disabled = true;
    try {
      pool = await loadSuggestions(level, offset);
      setupError('');
    } catch (err) {
      setupError(`지문 목록을 불러오지 못했어요. ${err.message}`);
    }
    for (const id of ['level-select', 'passage-select']) $(id).disabled = false;
    fillPassageSelect();
  }

  // 다른 지문 보기: the next suggestions in this child's order, back to the first after the last.
  function onMorePassages() {
    const next = pool.offset + pool.items.length;
    showSuggestions(pool.level, next >= pool.total ? 0 : next);
  }

  // A student has no choice UI: the first unread suggestion at the band's usual level (the server
  // picks it: elem_45 / mid_12 / mid3_high1, else the first level with unread passages).
  function chooseForStudent() {
    if (document.documentElement.dataset.role !== 'student' || !hasPool() || pool.items.length === 0) return;
    document.querySelector('input[name="kind"][value="new"]').checked = true;
    fillPassageSelect();
    $('passage-select').value = pool.items[0].id;
    for (const id of ['kind-choice', 'level-field', 'passage-field', 'pool-actions']) $(id).hidden = true;
    $('student-passage-title').textContent = pool.items[0].title;
    $('student-passage').hidden = false;
  }

  // The chosen passage with its text: from the list (reference and sample passages), or fetched
  // for this one pool passage, shown with the child's band font size.
  async function chosenPassage(id) {
    const listed = passages.find((p) => p.id === id && typeof p.text === 'string');
    if (listed) return listed;
    if (!id) return null;
    return api.get(`/api/passages/${encodeURIComponent(id)}?gradeBand=${encodeURIComponent(child.gradeBand)}`);
  }

  function setupError(text) {
    $('setup-error').textContent = text || '';
    $('setup-error').hidden = !text;
  }

  // 지문 기본 크기: lays the passage out hidden and checks every word fits in the viewport without
  // scrolling: gaze coordinates are viewport coordinates, so a scrolled page would break the word
  // boxes. If it does not fit at the passage's own size, the font is stepped down (see fitFontPx)
  // to a floor of 85% (never below 16px). The uploaded word boxes always come from the final layout.
  function renderPassage() {
    const el = $('passage');
    setFillStyle(false);
    el.style.lineHeight = String(Number(passage.lineHeight));
    $('passage-wrap').hidden = false;
    $('passage-wrap').classList.add('measuring');
    const fit = fitFontPx({
      passageFontPx: Number(passage.fontPx),
      usableW: window.innerWidth,
      usableH: window.innerHeight - DONE_BAR_PX,
      measure: (px) => {
        el.style.fontSize = `${px}px`;
        return layoutPassage(el, passage.text);
      },
    });
    el.style.fontSize = `${fit.fontPx}px`;
    basePitchPx = fit.fontPx * Number(passage.lineHeight);
    if (fit.ok) baseBoxes = layoutPassage(el, passage.text);
    return fit.ok;
  }

  // ---- 꽉 채우기: big text that fills the screen, pages when needed (fill.js) -----------------
  // col: the text column (fill.js fillColumn / plan.column): centred, at most
  // FILL.TUNE.COLUMN_MAX_PX wide.
  function setFillStyle(on, col = fillColumn(window.innerWidth)) {
    const el = $('passage');
    $('passage-wrap').classList.toggle('fill', on);
    el.style.left = on ? `${col.left}px` : '';
    el.style.width = on ? `${col.width}px` : '';
    el.style.top = on ? '0px' : '';
    el.style.wordSpacing = on ? `${FILL.WORD_SPACING_EM}em` : '';
  }

  // Expected gaze error for the plan, the single input of the saved-calibration reuse: a saved
  // check (?profile=, applyProfile: 1..400 px), else ?errPx=<0-400> in the address (for tuning on a
  // real screen), else FILL.TUNE.ERR_PX. It only changes the layout; the address value is never sent.
  function expectedErrPx() {
    if (profile) return profile.errPx;
    const v = Number(new URLSearchParams(location.search).get('errPx'));
    return Number.isFinite(v) && v > 0 && v <= 400 ? v : FILL.TUNE.ERR_PX;
  }

  // Plans `text` for the current viewport, laid out hidden. Returns the fill.js plan; its `debug`
  // (achieved pitch, column, pages) is kept in window.ReadingApp.fillDebug (fillDebugPractice for
  // the rehearsal text) for checking only; it is not uploaded.
  function planText(text) {
    $('passage-wrap').hidden = false;
    $('passage-wrap').classList.add('measuring');
    const p = planReading({
      measureFor: (col) => {
        setFillStyle(true, col);
        return makeMeasure($('passage'), text);
      },
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      bottomReserve: DONE_BAR_PX,
      gradeBand: child.gradeBand,
      passagePitchPx: Number(passage.fontPx) * Number(passage.lineHeight),
      errPx: expectedErrPx(),
    });
    window.ReadingApp[text === passage.text ? 'fillDebug' : 'fillDebugPractice'] = p.ok ? { ...p.debug } : { ok: false, reason: p.reason };
    return p;
  }

  // Lays out words [firstWord, endWord) with plan p (in its column); returns their viewport boxes.
  function showFillText(p, words, firstWord, endWord) {
    const el = $('passage');
    setFillStyle(true, p.column);
    el.style.fontSize = `${p.fontPx}px`;
    el.style.lineHeight = String(p.lineHeight);
    el.style.top = `${p.top}px`;
    return layoutPassage(el, words.slice(firstWord, endWord).join(' '));
  }

  const wordsOf = (text) => String(text).split(/\s+/).filter(Boolean);

  // ---- reading aids: 끊어 읽기 표시 and 속도 띠 (the aid is cosmetic: a failure here never stops reading)
  const usesChunks = () => aid === 'chunks' || aid === 'both';
  const usesPace = () => aid === 'pace' || aid === 'both';

  // After a page is laid out and its boxes measured: tags the words of that page (a class only).
  function markChunks(words) {
    if (!usesChunks()) return;
    try { applyChunkMarks([...$('passage').querySelectorAll('span.w')], chunkEnds(words)); } catch { /* cosmetic */ }
  }

  function stopBand() {
    if (paceBand) { paceBand.stop(); paceBand = null; }
  }

  // The band of the page being shown, from its own word boxes (viewport coordinates, `line` per page).
  function startBand(boxes) {
    stopBand();
    if (!usesPace() || !paceInfo) return;
    try {
      paceBand = startPaceBand(document, lineRects(boxes), paceSchedule(lineWordCounts(boxes), paceInfo.wpm));
    } catch { paceBand = null; }
  }

  // The coach's paceBase for this child ({wpm, screen} or null). Any failure (404, a student, an
  // older server, no network) is silent: the band then starts at the grade default.
  async function loadPaceBase() {
    try {
      const r = await api.get(`/api/children/${child.id}/coach`, { noRedirect: true }); // a 401 stays silent too
      return r && r.paceBase && typeof r.paceBase === 'object' ? r.paceBase : null;
    } catch {
      return null;
    }
  }

  // Shows page n of the passage; its boxes get the passage-wide i, continuing line ids and `page`.
  function showPage(n) {
    pageIdx = n;
    const pg = plan.pages[n];
    const pageText = wordsOf(passage.text).slice(pg.firstWord, pg.endWord);
    const boxes = showFillText(plan, wordsOf(passage.text), pg.firstWord, pg.endWord);
    markChunks(pageText);
    startBand(boxes); // stops the band of the page before
    const lineBase = pageWords.length ? pageWords[pageWords.length - 1].line + 1 : 0;
    for (const b of boxes) pageWords.push({ ...b, i: pg.firstWord + b.i, line: lineBase + b.line, page: n });
    setButtons(n === plan.pages.length - 1 ? 'done' : 'next');
  }

  // Shows one of the bottom buttons and gives it the keyboard focus (Enter/Space work).
  function setButtons(which) {
    for (const id of ['begin', 'next', 'done']) $(id).hidden = id !== which;
    shownAt = performance.now();
    focusPrimary();
  }

  function focusPrimary() {
    const btn = ['begin', 'next', 'done'].map($).find((b) => !b.hidden);
    if (btn) btn.focus({ preventScroll: true });
  }

  const tooSoon = (ms = TAP_GUARD_MS) => performance.now() - shownAt < ms;

  // The layout, the calibration and the gaze are only valid for the geometry the passage was
  // planned for: any change (even one undone) ends the measurement without upload.
  function geometryBroken() {
    return !geometry || geometry.changed();
  }

  function abortChangedScreen() {
    stopCamera();
    showError('화면이 바뀌었어요', '측정 중에 화면 크기나 방향이 바뀌어 이 기록은 쓸 수 없어요. 처음부터 다시 시작해 주세요.');
  }

  // The card of one camera problem (camera-guard.js cameraProblem; Figma 27:537). Its one button
  // starts again, or reloads the page when starting again cannot help.
  function showCameraProblem(p) {
    $('s-camera').dataset.kind = p.kind;
    $('camera-title').textContent = p.title;
    $('camera-text').textContent = p.text;
    $('camera-code').textContent = p.code || '';
    $('camera-action').textContent = p.button;
    $('camera-action').onclick = p.action === 'reload' ? () => location.reload() : onStart;
    show('s-camera');
  }

  async function startCamera() {
    const wg = window.webgazer;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('카메라는 https 주소 또는 localhost에서만 쓸 수 있어요.');
    }
    wg.params.faceMeshSolutionPath = '/vendor/mediapipe/face_mesh';
    wg.saveDataAcrossSessions(false);
    wg.setGazeListener(() => {});
    cameraOn = true;
    try {
      await wg.begin();
    } catch (err) {
      stopCamera();
      throw Object.assign(new Error('camera'), { problem: window.ReadingApp.cameraProblem(err) });
    }
    // The 자리 잡기 screen shows its own mirrored preview of the same stream (ready-check.js).
    wg.showVideoPreview(false).showPredictionPoints(false);
  }

  async function onStart() {
    startAsked = true;
    setupError('');
    if (phoneRefused()) return show('s-small');
    $('start').disabled = true;
    try {
      passage = await chosenPassage($('passage-select').value);
    } catch (err) {
      passage = null;
      $('start').disabled = false;
      return setupError(`지문을 불러오지 못했어요. 다시 눌러 주세요. (${err.message})`);
    }
    $('start').disabled = false;
    if (!passage) return setupError('지문을 선택해 주세요.');
    fillMode = document.querySelector('input[name="size"]:checked').value === 'fill';
    practiceOn = $('practice').checked;
    if (geometry) geometry.stop();
    geometry = watchGeometry(window); // baseline: the geometry the passage is planned for
    plan = fillMode ? planText(passage.text) : null;
    if (fillMode ? !plan.ok : !renderPassage()) {
      // A phone (also when turned sideways) cannot be fixed by turning it: say so (screen-size.js).
      if (window.ReadingApp.screenSize.phoneRefusal({ viewportW: window.innerWidth, screenW: window.screen.width, screenH: window.screen.height })) return show('s-small');
      show('s-setup');
      return setupError('화면이 작아 지문이 다 들어오지 않아요. 기기를 가로로 돌려 보거나 더 큰 화면에서 측정해 주세요.');
    }
    show('s-setup');
    $('start').disabled = true;
    try {
      await startCamera();
    } catch (err) {
      $('start').disabled = false;
      return err.problem ? showCameraProblem(err.problem) : setupError(err.message);
    }
    attempts = 0;
    calibration = null;
    // A slow saved-record request must not hold the child: after COACH_WAIT_MS the grade default is used.
    const base = usesPace() ? await withTimeout(paceBaseReq, PACE.COACH_WAIT_MS, null) : null;
    if (!cameraOn) return; // the page was left (pagehide/stopCamera) during the wait
    paceInfo = usesPace() ? paceWpm(base, { w: window.innerWidth, h: window.innerHeight }, child.gradeBand) : null;
    enterReady();
  }

  // ---- ① 자리 잡기 ----------------------------------------------------------------------------
  // The saved-posture line (calib-check postureHint): only with a saved passed check that has a
  // posture, a similar screen and a 'good' current screen. It never blocks the start.
  function savedHint(nowPosture, screen) {
    if (!savedCheck) return null;
    return postureHint(savedCheck.posture, nowPosture, savedCheck.screen, { w: window.innerWidth, h: window.innerHeight }, screen);
  }

  function enterReady() {
    round = 0;
    sittingBox = null;
    show('s-ready');
    $('ready-profile').hidden = !profile;
    $('ready-profile').textContent = profile ? profile.teacherLine : '';
    $('ready-aid').textContent = aidLine(aid, paceInfo);
    $('ready-aid').hidden = aid === 'none';
    if (posture) posture.stop();
    const card = (k) => $(`card-${k}`);
    posture = startPostureCheck(window.webgazer, {
      root: $('s-ready'), title: $('ready-title'), preview: $('ready-preview'), start: $('calibrate'),
      cards: { position: card('position'), distance: card('distance'), brightness: card('brightness') },
      childNote: $('ready-child-note'), childNoteText: $('ready-child-text'), teacherLine: $('ready-teacher'), hint: $('ready-hint'),
    }, { savedHint });
  }

  // ---- calibration, rehearsal and reading -------------------------------------------------
  async function onCalibrate() {
    if ($('calibrate').disabled) return;
    if (posture) { sittingBox = posture.lastBox(); posture.stop(); posture = null; }
    await calibrateAndCheck();
  }

  // Ball, then the 5-dot check (the tracker is not trained during the dots), then the result.
  async function calibrateAndCheck() {
    show(null); // the calibration overlay takes the whole screen
    await runBallCalibration(window.webgazer, { seconds: CALIBRATION_SECONDS[child.gradeBand] });
    window.webgazer.showVideoPreview(false); // no camera picture on top of the text
    const { perDot } = await runDotCheck(window.webgazer);
    attempts = Math.min(9, attempts + 1);
    // Pass rule: vertical error under half the planned line pitch (fill.js fillDebug.pitchPx).
    const pitch = fillMode ? (window.ReadingApp.fillDebug || {}).pitchPx : basePitchPx;
    const result = checkResult(perDot, pitch);
    if (!result.passed) round++;
    const sizeMode = fillMode ? 'fill' : 'base';
    const sat = sittingBox ? { faceW: sittingBox.w, cx: sittingBox.cx, cy: sittingBox.cy } : null; // raw (unmirrored) numbers
    calibration = calibrationRecord(result, { attempts, screen: { w: window.innerWidth, h: window.innerHeight }, sizeMode, checkedAt: Date.now(), posture: sat });
    window.ReadingApp.checkDebug = { ...result, pitchPx: pitch, perDot }; // for checking only; not uploaded
    showCheck(resultKind(result.passed, round), result);
  }

  // ---- ② 보정 확인 결과 -----------------------------------------------------------------------
  const CHECK_TEXT = {
    passed: { title: '잘 맞았어요!', sub: '이제 이야기를 읽어 볼까요?', go: '읽기 시작', teacher: '' },
    retry: {
      title: '한 번 더 해 볼까요?', sub: '공을 한 번 더 따라가면 더 잘 맞을 거예요', go: '다시 공 따라가기',
      teacher: '선생님: ‘그래도 읽기’를 누르면 바로 읽어요. 다만 줄 위치가 덜 정확할 수 있어요.',
    },
    reset: {
      title: '선생님과 자세를 맞춰 봐요', sub: '화면을 눈높이 가까이 세우고 다시 해 봐요', go: '다시 하기',
      teacher: '선생님: 두 번 모두 잘 맞지 않았어요. 받침대 각도·조명·거리를 확인해 주세요. ‘다시 하기’는 자리 잡기부터 다시 시작해요.',
    },
  };

  function showCheck(kind, result) {
    const t = CHECK_TEXT[kind];
    $('s-check').dataset.kind = kind;
    $('check-title').textContent = t.title;
    $('check-sub').textContent = t.sub;
    $('check-go').textContent = t.go;
    $('check-teacher').textContent = t.teacher;
    $('check-err').textContent = result.shownPx === null ? '오차를 잴 수 없었어요' : `오차 약 ${result.shownPx} px`;
    $('check-pill').hidden = true; // teacher only: long press bottom-left
    show('s-check');
    shownAt = performance.now();
    $('check-go').focus({ preventScroll: true });
  }

  function afterCheck() {
    if (practiceOn) showPractice(); else beginReading();
  }

  function onCheckGo() {
    if (tooSoon()) return;
    const kind = $('s-check').dataset.kind;
    if (kind === 'passed') return afterCheck();
    if (kind === 'retry') return calibrateAndCheck();
    window.webgazer.showVideoPreview(false);
    enterReady(); // 다시 하기: from 자리 잡기
  }

  function onCheckAnyway() {
    if (tooSoon()) return;
    afterCheck();
  }

  // "연습해 보기": a short practice text (not the passage, so the child does not pre-read it) with
  // the looked-at word coloured. Its gaze goes to the highlighter only and is never stored.
  function showPractice() {
    show(null); // the 보정 확인 screen must not stay (focusable) under the text
    // Laid out while displayed (hidden boxes measure 0x0), then revealed.
    $('passage-wrap').hidden = false;
    $('passage-wrap').classList.add('measuring');
    let boxes;
    if (fillMode) {
      const p = planText(PRACTICE_TEXT);
      const words = wordsOf(PRACTICE_TEXT);
      const pg = p.ok ? p.pages[0] : { firstWord: 0, endWord: words.length };
      boxes = showFillText(p.ok ? p : plan, words, pg.firstWord, pg.endWord);
    } else {
      boxes = layoutPassage($('passage'), PRACTICE_TEXT);
    }
    const spans = [...$('passage').querySelectorAll('span.w')];
    const maxDist = 2 * Math.max(...boxes.map((b) => b.h), 1);
    $('passage-wrap').classList.remove('measuring');
    setButtons('begin');
    practice = startPractice(window.webgazer, spans, boxes, { maxDist });
  }

  function onBegin() {
    if (!practice || tooSoon()) return;
    practice.stop();
    practice = null;
    beginReading();
  }

  function beginReading() {
    stopBand();
    show(null); // the 보정 확인 screen must not stay (focusable) under the text
    if (geometryBroken()) return abortChangedScreen();
    screenAtStart = geometryOf(window); // before the layout: the layout must be for this geometry
    pageWords = [];
    // Laid out while displayed (hidden boxes measure 0x0), then revealed.
    $('passage-wrap').hidden = false;
    $('passage-wrap').classList.add('measuring');
    if (fillMode) showPage(0);
    else {
      if (!renderPassage()) return abortChangedScreen();
      markChunks(wordsOf(passage.text));
      startBand(baseBoxes);
      setButtons('done');
    }
    $('passage-wrap').classList.remove('measuring');
    focusPrimary(); // could not take focus while the page was hidden for layout
    capture = startCapture(window.webgazer, undefined, { paged: fillMode });
  }

  function onNext() {
    if (!plan || !capture || pageIdx >= plan.pages.length - 1 || tooSoon()) return;
    if (geometryBroken()) { stopBand(); capture.stop(); return abortChangedScreen(); }
    capture.setPage(pageIdx + 1);
    showPage(pageIdx + 1);
  }

  // crypto.randomUUID is missing on iOS before 15.4; a version 4 UUID from getRandomValues is the same thing.
  function newUploadId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  async function onDone() {
    if (!capture || tooSoon(DONE_MIN_SHOWN_MS)) return;
    const samples = capture.stop();
    capture = null;
    stopBand();
    const now = geometryOf(window);
    const screen = { w: now.w, h: now.h };
    if (geometryBroken() || screen.w !== screenAtStart.w || screen.h !== screenAtStart.h) return abortChangedScreen();
    const words = fillMode ? pageWords : layoutPassage($('passage'), passage.text);
    // One key per finished reading: "다시 저장" sends the same key, so the server stores it once.
    payload = { passageId: passage.id, screen, words, samples, aid, uploadId: newUploadId() };
    if (calibration) payload.calibration = calibration;
    stopCamera(); // nothing more is recorded: the light goes off before the record is sent
    await upload();
  }

  const UPLOAD_TIMEOUT_MS = 60000; // a stalled connection must not leave the child on "저장하는 중"
  const SIGNED_OUT_TEXT = '로그인 시간이 끝났어요. 다른 탭에서 다힘 사이트로 다시 들어온 뒤 ‘다시 저장’을 눌러 주세요.';
  async function upload() {
    show('s-sending');
    let res = null;
    try {
      res = await api.post(`/api/children/${child.id}/sessions`, payload, { noRedirect: true, timeoutMs: UPLOAD_TIMEOUT_MS });
    } catch (err) {
      if (err.status === 403) return show('s-consent');
      // A student over the day's limit (server/routes/sessions.js): trying again cannot work.
      if (err.status === 429) { payload = null; return show('s-limit'); }
      // Signed out while reading: the reading stays here; after signing in again in another tab
      // (the cookie is shared) "다시 저장" sends it.
      if (err.status === 401) { $('fail-text').textContent = SIGNED_OUT_TEXT; return show('s-fail'); }
      $('fail-text').textContent = err.message; // the fixed explanation is in read.html
      return show('s-fail');
    }
    payload = null;
    show('s-finish'); // deliberately no scores for the child
    // The staff add-on comes after the screen is shown: a throw in it must never strand the
    // child on "보내는 중" after a successful upload.
    try {
      showFinishObservation(res);
    } catch (err) {
      const box = $('finish-obs');
      if (box) box.hidden = true;
      console.warn('[Observation] the finish-screen observation could not be shown', err);
    }
  }

  // Staff only: the two "선생님이 본 것" groups, once the upload gave the new session's id.
  // Nothing from the response except the id is read here. The PATCH never redirects to the login
  // page (a 401 is an ordinary failure: the buttons revert, the message and this hint show).
  const finishFailHint = (err) => (err && err.status === 401 ? '로그인이 끝났으면 아이 기록 카드에서 적을 수 있어요.' : '');
  function showFinishObservation(res) {
    const box = $('finish-obs');
    if (!box || !isStaffRole(document.documentElement.dataset.role) || !res || !res.id) return;
    box.replaceChildren(window.ReadingApp.buildObservationControl(null, async (values) => (await api.patch(`/api/sessions/${res.id}`, { observation: values }, { noRedirect: true })).observation, { failHint: finishFailHint }));
    box.hidden = false;
  }

  // ---- saved check (보정값) ------------------------------------------------------------------
  // Teacher: ?profile=<session id> or ?profile=latest (from the record card / child page).
  // Student: always its own child's latest passed check, when there is one (no choice UI).
  // -> { asked, data } (data null when there is none), or null when nothing was asked for.
  async function loadProfile() {
    const student = document.documentElement.dataset.role === 'student';
    const raw = new URLSearchParams(location.search).get('profile');
    const want = student ? 'latest' : (raw === 'latest' || /^\d{1,15}$/.test(raw || '') ? raw : null);
    if (!want) return null;
    const qs = want === 'latest' ? '' : `?session=${want}`;
    try {
      return { asked: !student, data: await api.get(`/api/children/${child.id}/calibration-profile${qs}`) };
    } catch {
      return { asked: !student, data: null };
    }
  }

  // The child's latest passed check, for the 자리 잡기 hint only; 404 (none) or any failure -> null.
  async function loadLatestCheck() {
    try { return await api.get(`/api/children/${child.id}/calibration-profile`); } catch { return null; }
  }

  // Pre-selects the saved size mode and (teacher) passage kind, level and reference passage.
  async function applyPrefs(p) {
    const size = document.querySelector(`input[name="size"][value="${p.sizeMode === 'base' ? 'base' : 'fill'}"]`);
    if (size) size.checked = true;
    if (document.documentElement.dataset.role === 'student') return;
    const kind = document.querySelector(`input[name="kind"][value="${p.kind === 'new' ? 'new' : 'reference'}"]`);
    if (kind) kind.checked = true;
    if (p.kind === 'new' && hasPool() && p.level && p.level !== pool.level
      && pool.levels.some((l) => l.level === p.level && l.count > 0)) await showSuggestions(p.level, 0);
    else fillPassageSelect();
    if (p.passageId && [...$('passage-select').options].some((o) => o.value === p.passageId)) $('passage-select').value = p.passageId;
  }

  // ---- init -------------------------------------------------------------------------------
  async function init() {
    const id = new URLSearchParams(location.search).get('child');
    if (!/^\d{1,15}$/.test(id || '')) return showError('아이를 찾을 수 없어요', '아이 목록에서 측정 시작을 눌러 주세요.');
    // Say it right away on a phone, before the setup screen and its Start button.
    if (phoneRefused()) return show('s-small');
    try {
      const list = await api.get('/api/children');
      child = list.find((c) => String(c.id) === id);
      if (!child) return showError('아이를 찾을 수 없어요', '아이 목록에서 다시 선택해 주세요.');
      // After the list call: it tells the page whether this is a student session (data-role).
      aid = parseAid(location.search, isStaffRole(document.documentElement.dataset.role));
      paceBaseReq = usesPace() ? loadPaceBase() : null; // started now, awaited at 시작; never rejects
      if (!child.consentDate) return show('s-consent');
      passages = await api.get(`/api/passages?gradeBand=${encodeURIComponent(child.gradeBand)}`);
      pool = await loadSuggestions().catch(() => null); // no pool (or an older server): sample passages
    } catch (err) {
      return showError('불러오지 못했어요', err.message);
    }
    $('child-code').textContent = child.code;
    $('child-line').textContent = `이니셜 ${child.initials} · ${GRADE_LABEL[child.gradeBand] || ''} · 동의일 ${child.consentDate}`;
    fillPassageSelect();
    chooseForStudent();
    for (const r of document.querySelectorAll('input[name="kind"]')) r.addEventListener('change', fillPassageSelect);
    $('level-select').addEventListener('change', () => showSuggestions($('level-select').value, 0));
    $('more-passages').addEventListener('click', onMorePassages);
    $('start').addEventListener('click', onStart);
    $('calibrate').addEventListener('click', onCalibrate);
    $('begin').addEventListener('click', onBegin);
    $('next').addEventListener('click', onNext);
    $('done').addEventListener('click', onDone);
    $('retry').addEventListener('click', upload);
    $('check-go').addEventListener('click', onCheckGo);
    $('check-anyway').addEventListener('click', onCheckAnyway);
    longPressToggle($('check-corner'), $('check-pill'), CALIB.LONG_PRESS_MS);
    show('s-setup');
    const saved = await loadProfile();
    if (!saved) { savedCheck = await loadLatestCheck(); return; } // a teacher's plain start: the hint only, no layout value
    // The start was tapped before the saved value answered: that plain start stands. Starting again
    // here would open the camera a second time and change the layout under the running flow.
    if (startAsked) return;
    savedCheck = saved.data;
    profile = applyProfile(saved.data, { w: window.innerWidth, h: window.innerHeight });
    if (!profile) {
      if (saved.asked) setupError('저장된 보정값을 찾지 못했어요. 보통 방법으로 시작해 주세요.');
      return;
    }
    await applyPrefs(saved.data);
    onStart(); // starts by itself with the saved value; 자리 잡기 and the ball still come first
  }

  init();
})();
