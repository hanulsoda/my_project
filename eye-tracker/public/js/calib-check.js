'use strict';
// 자리 잡기 (posture check) and 보정 확인 (5-dot calibration check): the pure part (Node-testable).
// The DOM side is ready-check.js; read.js wires both into the measurement flow.
//
// Privacy: every decision here is made on this device from numbers only (a face bounding box,
// mean brightness, gaze predictions). No frame, picture or face point is stored or sent. The only
// thing uploaded is the check result built by calibrationRecord() (numbers: error px, pass,
// attempts, screen size, size mode).
//
// Every threshold is in CALIB below. They are ESTIMATES (design handoff, 2026-11-29; webcam field
// of view about 60-70 degrees assumed) to be tuned on real devices and real sessions.
(function (root) {
  const CALIB = Object.freeze({
    // ---- 자리 잡기 ----
    TICK_MS: 500, // posture is judged every 500 ms (<= 5 Hz) ...
    STABLE_TICKS: 2, // ... and the screen changes only when the same result comes twice in a row
    FACE_LOST_MS: 1000, // no new face landmarks for this long -> 얼굴 없음
    POS_X_MIN: 0.38, // mirrored face centre mx = 1 - cx below this -> 조금 오른쪽으로
    POS_X_MAX: 0.62, // above -> 조금 왼쪽으로
    POS_Y_MIN: 0.30, // face centre cy above this (higher in the picture) -> 조금 아래로
    POS_Y_MAX: 0.62, // below -> 조금 위로
    WIDTH_MIN: 0.21, // face width / frame width below this -> 조금 더 가까이 (target 40-50 cm)
    WIDTH_MAX: 0.32, // above -> 조금 더 멀리
    LUMA_W: 64, // brightness is measured on a 64x48 downscaled copy of the frame (local only)
    LUMA_H: 48,
    FACE_DARK_Y: 70, // mean luminance inside the face box below this -> 조금 어두워요
    FRAME_DARK_Y: 60, // without a face: whole-frame mean below this -> 조금 어두워요
    BACKLIGHT_DIFF: 60, // background - face above this ...
    BACKLIGHT_FACE_MAX: 110, // ... with the face below this -> 뒤에서 빛이 들어와요
    // ---- 보정 확인 ----
    DOTS: Object.freeze([[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]),
    // The word the child reads aloud at each of the 5 targets (picked at random, no repeats within one
    // check). Common 2-3 syllable nouns a child reads at a glance; no names, nothing sensitive.
    CHECK_WORDS: Object.freeze([
      '나무', '하늘', '바다', '구름', '사과', '바나나', '우유', '학교', '기차', '자동차',
      '비행기', '고양이', '강아지', '토끼', '사자', '나비', '모자', '가방', '신발', '시계',
      '공원', '과자', '라면', '아기', '두부', '무지개', '노래', '달걀',
    ]),
    DOT_MS: 1200, // each target (dot or word) is shown this long ...
    DISCARD_MS: 400, // ... and its first 400 ms of gaze are discarded (the eyes are still moving)
    MIN_SAMPLES: 5, // a dot with fewer kept predictions is invalid
    MIN_VALID_DOTS: 4, // fewer valid dots -> not passed
    PASS_PITCH_RATIO: 0.5, // passed = median vertical error < 0.5 x planned line pitch
    ROUND_PX: 10, // the teacher line shows the error rounded to 10 px
    LONG_PRESS_MS: 2000, // teacher line: long press (2 s) in the bottom-left corner
    RESET_AFTER: 2, // the 2nd failed check sends the child back to 자리 잡기 (다시 하기)
    // ---- saved value reuse ----
    LAYOUT_ERR_MAX_PX: 400, // the layout accepts an expected error up to this (read.js errPx range)
    SCREEN_DIFF_RATIO: 0.15, // saved vs current screen: more than 15% in width or height -> say so
    PROFILE_STALE_DAYS: 90, // older profiles are still offered, labelled
    POSTURE_NEAR: 0.04, // saved posture: a face width or centre differing by more than this (frame fraction) -> hint
  });

  const DAY_MS = 86400000;

  function median(values) {
    const v = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (!v.length) return null;
    const m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  // ---- 자리 잡기 ----------------------------------------------------------------------------
  // positions: face landmarks [[x, y, z?], ...] in video pixels; frameW/frameH: the video size.
  // -> { cx, cy, w, h, x0, y0, x1, y1 } as 0..1 fractions of the (unmirrored) frame, or null.
  function faceBox(positions, frameW, frameH) {
    if (!Array.isArray(positions) || positions.length < 2 || !(frameW > 0) || !(frameH > 0)) return null;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const p of positions) {
      if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
      y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
    }
    if (!(x1 > x0) || !(y1 > y0)) return null;
    const box = { x0: x0 / frameW, y0: y0 / frameH, x1: x1 / frameW, y1: y1 / frameH };
    return { ...box, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, w: box.x1 - box.x0, h: box.y1 - box.y0 };
  }

  // rgba: ImageData.data of a w x h frame copy; box: faceBox() or null.
  // -> { all, face, back } mean luminance (Y = 0.299R + 0.587G + 0.114B); face/back null without a box.
  function lumaStats(rgba, w, h, box) {
    let all = 0; let face = 0; let back = 0; let nf = 0; let nb = 0;
    const n = w * h;
    if (!rgba || !n) return { all: null, face: null, back: null };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = (y * w + x) * 4;
        const v = 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
        all += v;
        if (!box) continue;
        const fx = (x + 0.5) / w; const fy = (y + 0.5) / h;
        if (fx >= box.x0 && fx <= box.x1 && fy >= box.y0 && fy <= box.y1) { face += v; nf++; } else { back += v; nb++; }
      }
    }
    return { all: all / n, face: box && nf ? face / nf : null, back: box && nb ? back / nb : null };
  }

  const card = (state, text) => ({ state, text });

  // The preview is mirrored, so "move right" is judged on mx = 1 - cx. Horizontal first.
  function positionCard(box, t = CALIB) {
    const mx = 1 - box.cx;
    if (mx < t.POS_X_MIN) return card('adjust', '조금 오른쪽으로');
    if (mx > t.POS_X_MAX) return card('adjust', '조금 왼쪽으로');
    if (box.cy < t.POS_Y_MIN) return card('adjust', '조금 아래로');
    if (box.cy > t.POS_Y_MAX) return card('adjust', '조금 위로');
    return card('good', '가운데에 있어요');
  }

  function distanceCard(box, t = CALIB) {
    if (box.w < t.WIDTH_MIN) return card('adjust', '조금 더 가까이');
    if (box.w > t.WIDTH_MAX) return card('adjust', '조금 더 멀리');
    return card('good', '딱 좋아요');
  }

  // Judged with or without a face. -> card plus `why`: 'dark' | 'backlight' | null.
  function brightnessCard(luma, hasFace, t = CALIB) {
    if (!luma || !Number.isFinite(luma.all)) return { ...card('wait', '잠깐만요'), why: null };
    const faceY = hasFace && Number.isFinite(luma.face) ? luma.face : null;
    if (faceY === null ? luma.all < t.FRAME_DARK_Y : faceY < t.FACE_DARK_Y) return { ...card('adjust', '조금 어두워요'), why: 'dark' };
    if (faceY !== null && Number.isFinite(luma.back) && luma.back - faceY > t.BACKLIGHT_DIFF && faceY < t.BACKLIGHT_FACE_MAX) {
      return { ...card('adjust', '뒤에서 빛이 들어와요'), why: 'backlight' };
    }
    return { ...card('good', '환해요'), why: null };
  }

  const TITLE = {
    starting: '카메라를 켜고 있어요',
    noface: '얼굴이 안 보여요',
    adjust: '자리를 조금 맞춰 볼까요?',
    good: '준비됐어요!',
  };
  const TEACHER = {
    starting: '선생님: ‘카메라 사용’ 허용 창이 뜨면 ‘허용’을 눌러 주세요.',
    noface: '선생님: 얼굴이 보이면 버튼이 켜져요. 방이 어두우면 불을 켜 주세요.',
    adjust: '선생님: 다 맞지 않아도 시작할 수 있어요. 맞출수록 줄 단위 정확도가 좋아져요.',
    backlight: '선생님: 창문이나 밝은 불이 아이 등 뒤에 있지 않게 해 주세요. 다 맞지 않아도 시작할 수 있어요.',
    dark: '선생님: 방이 어두워요. 불을 켜 주세요.',
    good: '선생님: 세 가지가 모두 ‘좋아요’예요. 아이가 준비되면 시작을 눌러 주세요.',
  };
  const CHILD_NOTE = {
    adjust: '시작하면 끝날 때까지 지금 자세 그대로 있어요',
    noface: '화면 앞에 앉아서 카메라를 봐요',
  };

  // The whole 자리 잡기 screen from the local inputs.
  //   cameraReady: the camera and the tracker are running; box: faceBox() of landmarks seen within
  //   FACE_LOST_MS, else null; luma: lumaStats() or null.
  // -> { screen: 'starting' | 'noface' | 'adjust' | 'good', title, cards: {position, distance,
  //      brightness}, startEnabled, childNote (text or null), teacherLine, key }
  //   key: a string that changes exactly when what is shown changes (for the 2-tick stabiliser).
  function readyState({ cameraReady, box, luma }, t = CALIB) {
    let screen; let cards; let teacher;
    if (!cameraReady) {
      screen = 'starting';
      cards = { position: card('wait', '잠깐만요'), distance: card('wait', '잠깐만요'), brightness: card('wait', '잠깐만요') };
      teacher = TEACHER.starting;
    } else {
      const b = brightnessCard(luma, Boolean(box), t);
      const brightness = card(b.state, b.text);
      if (!box) {
        screen = 'noface';
        cards = { position: card('wait', '얼굴을 찾고 있어요'), distance: card('wait', '얼굴을 기다려요'), brightness };
        teacher = TEACHER.noface;
      } else {
        cards = { position: positionCard(box, t), distance: distanceCard(box, t), brightness };
        const firstProblem = ['position', 'distance', 'brightness'].find((k) => cards[k].state === 'adjust');
        screen = firstProblem ? 'adjust' : 'good';
        if (!firstProblem) teacher = TEACHER.good;
        else if (firstProblem === 'brightness') teacher = b.why === 'backlight' ? TEACHER.backlight : TEACHER.dark;
        else teacher = b.why === 'backlight' ? TEACHER.backlight : TEACHER.adjust;
      }
    }
    const key = [screen, cards.position.text, cards.distance.text, cards.brightness.text].join('|');
    return {
      screen,
      title: TITLE[screen],
      cards,
      startEnabled: screen === 'adjust' || screen === 'good',
      childNote: CHILD_NOTE[screen] || null,
      teacherLine: teacher,
      key,
    };
  }

  // Flicker guard: push(key) -> true when the screen should change to `key` (the same key came
  // `n` times in a row and differs from what is shown). The first key is shown at once.
  function createStabilizer(n = CALIB.STABLE_TICKS) {
    let shown = null; let cand = null; let count = 0;
    return {
      push(key) {
        if (shown === null) { shown = key; cand = key; count = n; return true; }
        if (key === cand) count++; else { cand = key; count = 1; }
        if (key !== shown && count >= n) { shown = key; return true; }
        return false;
      },
      get shown() { return shown; },
    };
  }

  // ---- 보정 확인 ----------------------------------------------------------------------------
  // n distinct words from CHECK_WORDS (all of them at most); `rand` is injectable for tests.
  function pickCheckWords(n, rand = Math.random, pool = CALIB.CHECK_WORDS) {
    const left = pool.slice();
    const count = Math.max(0, Math.min(Math.floor(n) || 0, left.length));
    const out = [];
    for (let i = 0; i < count; i++) {
      const j = Math.min(left.length - 1, Math.floor(rand() * left.length));
      out.push(left.splice(j, 1)[0]);
    }
    return out;
  }

  // samples: [{t (ms since the dot appeared), x, y}] gaze predictions for one dot at {x, y} (CSS px).
  // -> { valid, n, mx, my, dx, dy, dist } (median gaze after DISCARD_MS; dx/dy = gaze - dot).
  function dotError(samples, dot, t = CALIB) {
    const kept = (samples || []).filter((s) => s && s.t >= t.DISCARD_MS && s.t <= t.DOT_MS && Number.isFinite(s.x) && Number.isFinite(s.y));
    if (kept.length < t.MIN_SAMPLES) return { valid: false, n: kept.length, mx: null, my: null, dx: null, dy: null, dist: null };
    const mx = median(kept.map((s) => s.x));
    const my = median(kept.map((s) => s.y));
    const dx = mx - dot.x; const dy = my - dot.y;
    return { valid: true, n: kept.length, mx, my, dx, dy, dist: Math.hypot(dx, dy) };
  }

  // perDot: dotError() results; pitchPx: the line pitch of the planned layout (fillDebug.pitchPx in
  // 꽉 채우기, the passage's fontPx x lineHeight otherwise).
  // -> { errPx (median distance), vErrPx (median |dy|, the pass rule), hErrPx (median |dx|, reported
  //      only), validDots, limitPx, passed, shownPx (errPx rounded to ROUND_PX) }; px values rounded.
  function checkResult(perDot, pitchPx, t = CALIB) {
    const valid = (perDot || []).filter((d) => d && d.valid);
    const errPx = median(valid.map((d) => d.dist));
    const vErrPx = median(valid.map((d) => Math.abs(d.dy)));
    const hErrPx = median(valid.map((d) => Math.abs(d.dx)));
    const limitPx = Number.isFinite(pitchPx) && pitchPx > 0 ? t.PASS_PITCH_RATIO * pitchPx : null;
    const passed = valid.length >= t.MIN_VALID_DOTS && limitPx !== null && vErrPx !== null && vErrPx < limitPx;
    const r = (v) => (v === null ? null : Math.round(v));
    return {
      errPx: r(errPx), vErrPx: r(vErrPx), hErrPx: r(hErrPx), validDots: valid.length,
      limitPx: r(limitPx), passed, shownPx: errPx === null ? null : Math.round(errPx / t.ROUND_PX) * t.ROUND_PX,
    };
  }

  // What the result screen shows after attempt `attempts` (1-based).
  // -> 'passed' | 'retry' (다시 공 따라가기) | 'reset' (다시 하기: back to 자리 잡기)
  function resultKind(passed, attempts, t = CALIB) {
    if (passed) return 'passed';
    return attempts >= t.RESET_AFTER ? 'reset' : 'retry';
  }

  // posture = { faceW, cx, cy }: the face-box width and the RAW (unmirrored) face-box centre, each a
  // fraction of the camera frame (faceBox() w, cx, cy). Only these three numbers; else null.
  function cleanPosture(p) {
    if (!p || typeof p !== 'object') return null;
    const { faceW, cx, cy } = p;
    return [faceW, cx, cy].every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1) ? { faceW, cx, cy } : null;
  }

  // The `calibration` field of the session upload: numbers only.
  function calibrationRecord(result, { attempts, screen, sizeMode, checkedAt, posture }) {
    if (!result || !Number.isFinite(result.errPx)) return null;
    return {
      errPx: result.errPx,
      vErrPx: result.vErrPx,
      hErrPx: result.hErrPx,
      passed: Boolean(result.passed),
      attempts,
      screen: { w: Math.round(screen.w), h: Math.round(screen.h) },
      sizeMode,
      checkedAt,
      posture: cleanPosture(posture),
    };
  }

  // ---- saved value reuse --------------------------------------------------------------------
  function screenDiffers(saved, now, ratio = CALIB.SCREEN_DIFF_RATIO) {
    if (!saved || !now || !(saved.w > 0) || !(saved.h > 0)) return false;
    return Math.abs(now.w - saved.w) / saved.w > ratio || Math.abs(now.h - saved.h) / saved.h > ratio;
  }

  // The saved-posture hint on 자리 잡기: one line, or null. An extra to the absolute ranges (CALIB
  // WIDTH_*, POS_*), never against them: it is only offered when the current screen is 'good'
  // (readyScreen from readyState), so the cards and this line cannot contradict each other.
  // saved / now: { faceW, cx, cy } (raw, unmirrored). Needs a saved screen near the current one.
  // Direction words follow positionCard: the preview is mirrored, so the face has to go the way
  // that brings its mirrored centre (1 - cx) back to the saved one.
  function postureHint(saved, now, screenSaved, screenNow, readyScreen, t = CALIB) {
    if (readyScreen !== 'good') return null;
    const s = cleanPosture(saved); const n = cleanPosture(now);
    if (!s || !n) return null;
    if (screenDiffers(screenSaved, screenNow, t.SCREEN_DIFF_RATIO)) return null;
    if (Math.abs(n.faceW - s.faceW) > t.POSTURE_NEAR) {
      return n.faceW < s.faceW ? '지난번보다 조금 더 가까이 앉아 보세요' : '지난번보다 조금 더 멀리 앉아 보세요';
    }
    if (Math.abs(n.cx - s.cx) > t.POSTURE_NEAR) return n.cx > s.cx ? '지난번처럼 조금 오른쪽으로' : '지난번처럼 조금 왼쪽으로';
    if (Math.abs(n.cy - s.cy) > t.POSTURE_NEAR) return n.cy > s.cy ? '지난번처럼 조금 위로' : '지난번처럼 조금 아래로';
    return null;
  }

  // profile: GET /api/children/:id/calibration-profile; screenNow: {w, h} of this window.
  // -> { errPx (for the layout, clamped to 1..LAYOUT_ERR_MAX_PX), stale, screenDiffers, teacherLine }
  function applyProfile(profile, screenNow, now = Date.now(), t = CALIB) {
    if (!profile || !Number.isFinite(profile.errPx) || profile.errPx <= 0) return null;
    const errPx = Math.min(t.LAYOUT_ERR_MAX_PX, Math.max(1, Math.round(profile.errPx)));
    const stale = Number.isFinite(profile.checkedAt) && now - profile.checkedAt > t.PROFILE_STALE_DAYS * DAY_MS;
    const differs = screenDiffers(profile.screen, screenNow, t.SCREEN_DIFF_RATIO);
    const parts = [`${errPx} px 보정값 적용`];
    if (stale) parts.push(`${t.PROFILE_STALE_DAYS}일 지난 값이에요`);
    if (differs) parts.push(`저장할 때 화면(${profile.screen.w}x${profile.screen.h})과 지금 화면 크기가 많이 달라요`);
    return { errPx, stale, screenDiffers: differs, teacherLine: `선생님: ${parts.join(' · ')}` };
  }

  // Teacher record card line, or null without a check result.
  function calibrationSummary(c) {
    if (!c || !Number.isFinite(c.errPx)) return null;
    const shown = Math.round(c.errPx / CALIB.ROUND_PX) * CALIB.ROUND_PX;
    const parts = [`보정: 오차 약 ${shown} px`, c.passed ? '합격' : '다시 함'];
    if (c.attempts > 1) parts.push(`${c.attempts}번째`);
    if (c.screen && c.screen.w && c.screen.h) parts.push(`화면 ${c.screen.w}x${c.screen.h}`);
    return parts.join(' · ');
  }

  const exported = {
    CALIB, median, faceBox, lumaStats, positionCard, distanceCard, brightnessCard, readyState, createStabilizer,
    pickCheckWords, dotError, checkResult, resultKind, calibrationRecord, screenDiffers, postureHint, applyProfile, calibrationSummary,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
