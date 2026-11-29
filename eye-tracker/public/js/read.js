'use strict';
// Measurement flow: consent check -> choose passage -> camera -> ball calibration -> (optional
// "색으로 보기" rehearsal, nothing recorded) -> read (one or more pages) -> upload.
// The camera <video> is a local preview only. The only things sent are {passageId, screen,
// words (boxes), samples ({t,x,y})}; in "fill" mode words and samples also carry `page`.
(function () {
  const {
    api, h, GRADE_LABEL, layoutPassage, fitFontPx, makeMeasure, planReading, fillColumn, FILL, runBallCalibration, startCapture,
    startPractice, PRACTICE_TEXT, CALIBRATION_SECONDS, watchGeometry, geometryOf,
  } = window.ReadingApp;
  const $ = (id) => document.getElementById(id);
  const SCREENS = ['s-loading', 's-error', 's-consent', 's-setup', 's-small', 's-ready', 's-sending', 's-fail', 's-finish'];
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
  let fillMode = true; // 글자 크기: 꽉 채우기 (fill.js planReading) or 지문 기본 크기 (fitFontPx)
  let practiceOn = false;
  let plan = null; // fill plan
  let pageIdx = 0;
  let pageWords = []; // word boxes of the pages shown so far (fill mode)
  let practice = null;
  let geometry = null; // watchGeometry() from planning to the end of the measurement
  let shownAt = 0; // when the current screen/page was shown (performance.now)

  // A phone (also turned sideways) or a viewport under 600px cannot measure (screen-size.js).
  const phoneRefused = () => window.ReadingApp.screenSize.phoneRefusal({ viewportW: window.innerWidth, screenW: window.screen.width, screenH: window.screen.height });

  function show(id) {
    for (const s of SCREENS) $(s).hidden = s !== id;
    $('passage-wrap').hidden = true;
  }

  function showError(title, text) {
    $('error-title').textContent = title;
    $('error-text').textContent = text;
    show('s-error');
  }

  function stopCamera() {
    const wasOn = cameraOn;
    cameraOn = false;
    if (practice) { practice.stop(); practice = null; }
    if (geometry) { geometry.stop(); geometry = null; }
    if (wasOn) { try { window.webgazer.end(); } catch { /* already stopped */ } }
    // Always release, even when the start failed: WebGazer can hold a stream it never attached
    // to a <video>, which would leave the camera light on.
    window.ReadingApp.releaseCamera(document);
  }
  window.addEventListener('pagehide', stopCamera);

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
    if (fit.ok) layoutPassage(el, passage.text);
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

  // Expected gaze error for the plan: FILL.TUNE.ERR_PX, or ?errPx=<0-400> in the address (for
  // tuning on a real screen; it only changes the layout and is never sent).
  function expectedErrPx() {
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

  // Shows page n of the passage; its boxes get the passage-wide i, continuing line ids and `page`.
  function showPage(n) {
    pageIdx = n;
    const pg = plan.pages[n];
    const boxes = showFillText(plan, wordsOf(passage.text), pg.firstWord, pg.endWord);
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
    showError('화면이 바뀌었어요', '측정 중에 화면 크기나 방향이 바뀌어 이 기록은 쓸 수 없습니다. 처음부터 다시 시작해 주세요.');
  }

  async function startCamera() {
    const wg = window.webgazer;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('카메라는 https 주소 또는 localhost에서만 쓸 수 있습니다.');
    }
    wg.params.faceMeshSolutionPath = '/vendor/mediapipe/face_mesh';
    wg.saveDataAcrossSessions(false);
    wg.setGazeListener(() => {});
    cameraOn = true;
    try {
      await wg.begin();
    } catch (err) {
      stopCamera();
      throw new Error(window.ReadingApp.cameraErrorMessage(err));
    }
    wg.showVideoPreview(true).showPredictionPoints(false);
  }

  async function onStart() {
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
      return setupError('화면이 작아 지문이 다 들어오지 않습니다. 기기를 가로로 돌려 보거나 더 큰 화면에서 측정해 주세요.');
    }
    show('s-setup');
    $('start').disabled = true;
    try {
      await startCamera();
    } catch (err) {
      $('start').disabled = false;
      return setupError(err.message);
    }
    show('s-ready');
  }

  // ---- calibration, rehearsal and reading -------------------------------------------------
  async function onCalibrate() {
    show(null); // the calibration overlay takes the whole screen
    await runBallCalibration(window.webgazer, { seconds: CALIBRATION_SECONDS[child.gradeBand] });
    window.webgazer.showVideoPreview(false); // no camera picture on top of the text
    if (practiceOn) showPractice(); else beginReading();
  }

  // "연습해 보기": a short practice text (not the passage, so the child does not pre-read it) with
  // the looked-at word coloured. Its gaze goes to the highlighter only and is never stored.
  function showPractice() {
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
    $('passage-wrap').hidden = false;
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
    if (geometryBroken()) return abortChangedScreen();
    screenAtStart = geometryOf(window); // before the layout: the layout must be for this geometry
    pageWords = [];
    // Laid out while displayed (hidden boxes measure 0x0), then revealed.
    $('passage-wrap').hidden = false;
    $('passage-wrap').classList.add('measuring');
    if (fillMode) showPage(0);
    else {
      if (!renderPassage()) return abortChangedScreen();
      setButtons('done');
    }
    $('passage-wrap').classList.remove('measuring');
    focusPrimary(); // could not take focus while the page was hidden for layout
    capture = startCapture(window.webgazer, undefined, { paged: fillMode });
  }

  function onNext() {
    if (!plan || !capture || pageIdx >= plan.pages.length - 1 || tooSoon()) return;
    if (geometryBroken()) { capture.stop(); return abortChangedScreen(); }
    capture.setPage(pageIdx + 1);
    showPage(pageIdx + 1);
  }

  async function onDone() {
    if (!capture || tooSoon(DONE_MIN_SHOWN_MS)) return;
    const samples = capture.stop();
    capture = null;
    const now = geometryOf(window);
    const screen = { w: now.w, h: now.h };
    if (geometryBroken() || screen.w !== screenAtStart.w || screen.h !== screenAtStart.h) return abortChangedScreen();
    const words = fillMode ? pageWords : layoutPassage($('passage'), passage.text);
    payload = { passageId: passage.id, screen, words, samples };
    await upload();
  }

  async function upload() {
    show('s-sending');
    try {
      await api.post(`/api/children/${child.id}/sessions`, payload);
    } catch (err) {
      if (err.status === 403) { stopCamera(); return show('s-consent'); }
      $('fail-text').textContent = err.message; // the fixed explanation is in read.html
      return show('s-fail');
    }
    payload = null;
    stopCamera();
    show('s-finish'); // deliberately no scores for the child
  }

  // ---- init -------------------------------------------------------------------------------
  async function init() {
    const id = new URLSearchParams(location.search).get('child');
    if (!/^\d{1,15}$/.test(id || '')) return showError('아이를 찾을 수 없습니다', '아이 목록에서 측정 시작을 눌러 주세요.');
    // Say it right away on a phone, before the setup screen and its Start button.
    if (phoneRefused()) return show('s-small');
    try {
      const list = await api.get('/api/children');
      child = list.find((c) => String(c.id) === id);
      if (!child) return showError('아이를 찾을 수 없습니다', '아이 목록에서 다시 선택해 주세요.');
      if (!child.consentDate) return show('s-consent');
      passages = await api.get(`/api/passages?gradeBand=${encodeURIComponent(child.gradeBand)}`);
      pool = await loadSuggestions().catch(() => null); // no pool (or an older server): sample passages
    } catch (err) {
      return showError('불러오지 못했습니다', err.message);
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
    show('s-setup');
  }

  init();
})();
