'use strict';
// DOM side of 자리 잡기 (posture check, s-ready) and 보정 확인 (5 dots after the ball). The rules and
// every threshold are in calib-check.js. Local only: the camera picture is drawn into a small
// canvas on this device for its mean brightness; nothing is stored or sent from here.
//
// Test hook: ReadingApp.postureHook = () => ({ cameraReady, box, luma }) replaces the camera inputs
// (box: calib-check faceBox() shape or null; luma: lumaStats() shape or null).
(function (root) {
  const RA = () => root.ReadingApp;

  // The camera inputs: face landmarks (new array only when a face was found in that frame) and a
  // 64x48 copy of the frame for brightness.
  function createPostureReader(webgazer, doc, now) {
    const { faceBox, lumaStats, CALIB } = RA();
    const canvas = doc.createElement('canvas');
    canvas.width = CALIB.LUMA_W;
    canvas.height = CALIB.LUMA_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let lastRef = null;
    let lastSeen = -Infinity;
    let lastBox = null;
    return function read() {
      const video = doc.getElementById('webgazerVideoFeed');
      const frame = webgazer.getVideoElementCanvas ? webgazer.getVideoElementCanvas() : null;
      const cameraReady = Boolean(video && video.videoWidth > 0 && frame && frame.width > 0);
      if (!cameraReady) return { cameraReady, box: null, luma: null };
      let positions = null;
      try { positions = webgazer.getTracker().getPositions(); } catch { positions = null; }
      if (positions && positions !== lastRef) {
        lastRef = positions;
        lastSeen = now();
        lastBox = faceBox(positions, frame.width, frame.height);
      }
      const box = now() - lastSeen <= CALIB.FACE_LOST_MS ? lastBox : null;
      let luma = null;
      try {
        ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
        luma = lumaStats(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, box);
      } catch { luma = null; }
      return { cameraReady, box, luma };
    };
  }

  const PILL = { good: '좋아요', adjust: '맞춰 봐요', wait: '확인하고 있어요' };

  // els: { title, preview, guide, cards: {position, distance, brightness}, childNote, teacherLine, start,
  //         hint (optional: the saved-posture line) }
  // Each card element holds [data-hint] and [data-pill].
  // savedHint(nowPosture {faceW, cx, cy} | null, shownScreen) -> text | null: the saved-posture hint
  // (calib-check postureHint); asked every tick, shown only while the shown screen is 'good', and
  // changed only when the same text comes twice in a row (like the cards).
  // Returns { stop(), lastBox() }: lastBox() is the last face box {cx, cy, w} seen while the shown
  // screen was stable (what the child sat like when pressing start), or null.
  function startPostureCheck(webgazer, els, { doc = document, now = () => performance.now(), onState, savedHint } = {}) {
    const { readyState, createStabilizer, CALIB } = RA();
    const reader = createPostureReader(webgazer, doc, now);
    const stable = createStabilizer(CALIB.STABLE_TICKS);
    let timer = null;
    let shownCards = {};
    let shownScreen = null;
    let stableBox = null;
    let hintStable = createStabilizer(CALIB.STABLE_TICKS);

    function setHint(text) {
      if (!els.hint) return;
      els.hint.textContent = text || '';
      els.hint.hidden = !text;
    }

    function attachPreview() {
      const feed = doc.getElementById('webgazerVideoFeed');
      if (feed && feed.srcObject && els.preview.srcObject !== feed.srcObject) {
        els.preview.srcObject = feed.srcObject;
        const p = els.preview.play();
        if (p && p.catch) p.catch(() => {});
      }
    }

    function render(st) {
      els.title.textContent = st.title;
      for (const k of ['position', 'distance', 'brightness']) {
        const c = st.cards[k];
        const prev = shownCards[k];
        if (prev && prev.state === c.state && prev.text === c.text) continue; // only changed cards are announced
        const el = els.cards[k];
        el.dataset.state = c.state;
        el.querySelector('[data-hint]').textContent = c.text;
        el.querySelector('[data-pill]').textContent = PILL[c.state];
      }
      shownCards = st.cards;
      // The saved-posture hint never outlives a screen that asks for an adjustment.
      if (st.screen !== 'good' && shownScreen === 'good') { setHint(null); hintStable = createStabilizer(CALIB.STABLE_TICKS); }
      shownScreen = st.screen;
      els.root.dataset.screen = st.screen;
      els.start.disabled = !st.startEnabled;
      els.childNote.hidden = !st.childNote;
      els.childNote.dataset.kind = st.screen;
      els.childNoteText.textContent = st.childNote || '';
      els.teacherLine.textContent = st.teacherLine;
      if (onState) onState(st);
    }

    function tick() {
      const hook = RA().postureHook;
      const inputs = typeof hook === 'function' ? hook() : reader();
      if (inputs.cameraReady) attachPreview();
      const st = readyState(inputs);
      if (stable.push(st.key)) render(st);
      if (inputs.box && st.key === stable.shown) stableBox = { cx: inputs.box.cx, cy: inputs.box.cy, w: inputs.box.w };
      if (savedHint && shownScreen === 'good') {
        const b = inputs.box;
        // Both the shown screen and this tick's own reading must be 'good'.
        const text = st.screen === 'good' ? savedHint(b ? { faceW: b.w, cx: b.cx, cy: b.cy } : null, 'good') : null;
        if (hintStable.push(text || '')) setHint(text);
      }
    }

    tick();
    timer = setInterval(tick, CALIB.TICK_MS);
    return {
      lastBox() { return stableBox ? { ...stableBox } : null; },
      stop() {
        if (timer !== null) clearInterval(timer);
        timer = null;
        // The stream belongs to WebGazer (still tracking): only detach it from the preview.
        els.preview.pause();
        els.preview.srcObject = null;
      },
    };
  }

  // 보정 확인: 5 targets, DOT_MS each. Each target is a short word the child reads aloud (nothing is
  // recorded; there is no microphone use). The gaze target of a word is the CENTRE of its text box,
  // placed exactly where the dot used to be. The tracker is NOT trained meanwhile: no recordScreenPosition,
  // and WebGazer's own click/mousemove training listeners (added by begin()) are removed for the
  // check and put back afterwards. Resolves { dots: [{x, y}], perDot: dotError() results }.
  // runDotCheckWith(lib, ...): the same with the rules taken from lib.ReadingApp (Node tests).
  function runDotCheck(webgazer, opts) {
    return runDotCheckWith(root, webgazer, opts);
  }
  function runDotCheckWith(lib, webgazer, { doc = document, win = window, now = () => performance.now(), rand = Math.random } = {}) {
    const { CALIB, dotError, pickCheckWords } = lib.ReadingApp;
    const words = pickCheckWords(CALIB.DOTS.length, rand);
    const reduced = Boolean(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    return new Promise((resolve) => {
      const overlay = doc.createElement('div');
      overlay.className = 'calib-overlay check-overlay';
      // dot: a zero-size anchor moved to the target coordinate; the word box inside is centred on it.
      const dot = doc.createElement('div');
      dot.className = reduced ? 'check-word still' : 'check-word';
      const wordEl = doc.createElement('span');
      wordEl.className = 'check-word-text';
      dot.append(wordEl);
      const foot = doc.createElement('div');
      foot.className = 'check-foot';
      const note = doc.createElement('p');
      note.className = 'check-note';
      note.textContent = '단어를 소리 내어 읽어요';
      const prog = doc.createElement('p');
      prog.className = 'check-progress';
      const count = doc.createElement('span');
      const pips = CALIB.DOTS.map(() => doc.createElement('span'));
      for (const p of pips) p.className = 'check-pip';
      prog.append(count, ...pips);
      foot.append(note, prog);
      overlay.append(dot, foot);
      doc.body.appendChild(overlay);

      const trained = typeof webgazer.removeMouseEventListeners === 'function';
      if (trained) webgazer.removeMouseEventListeners();
      const W = win.innerWidth; const H = win.innerHeight;
      const dots = CALIB.DOTS.map(([fx, fy]) => ({ x: Math.round(fx * W), y: Math.round(fy * H) }));
      const perDot = [];
      let k = -1;
      let t0 = 0;
      let samples = [];
      webgazer.setGazeListener((data) => {
        if (k < 0 || !data) return;
        samples.push({ t: now() - t0, x: data.x, y: data.y });
      });

      function next() {
        if (k >= 0) perDot.push(dotError(samples, dots[k]));
        k++;
        if (k >= dots.length) {
          webgazer.setGazeListener(() => {});
          if (trained && typeof webgazer.addMouseEventListeners === 'function') webgazer.addMouseEventListeners();
          overlay.remove();
          return resolve({ dots, perDot });
        }
        samples = [];
        t0 = now();
        dot.style.transform = `translate(${dots[k].x}px, ${dots[k].y}px)`;
        wordEl.textContent = words[k] || '';
        dot.dataset.n = String(k + 1);
        // restart the shrinking ring
        dot.classList.remove('run');
        void dot.offsetWidth; // eslint-disable-line no-void
        dot.classList.add('run');
        count.textContent = `${k + 1} / ${dots.length}`;
        pips.forEach((p, j) => p.classList.toggle('on', j <= k));
        setTimeout(next, CALIB.DOT_MS);
      }
      next();
    });
  }

  // Long press (LONG_PRESS_MS) on `zone` toggles `pill` (teacher-only error line). Returns detach().
  function longPressToggle(zone, pill, ms) {
    let timer = null;
    const cancel = () => { if (timer !== null) clearTimeout(timer); timer = null; };
    const down = (e) => {
      cancel();
      if (e && e.preventDefault) e.preventDefault();
      timer = setTimeout(() => { timer = null; pill.hidden = !pill.hidden; }, ms);
    };
    zone.addEventListener('pointerdown', down);
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) zone.addEventListener(ev, cancel);
    zone.addEventListener('contextmenu', (e) => e.preventDefault());
    return cancel;
  }

  const exported = { createPostureReader, startPostureCheck, runDotCheck, runDotCheckWith, longPressToggle };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
