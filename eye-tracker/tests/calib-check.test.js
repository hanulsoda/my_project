'use strict';
// 자리 잡기 / 보정 확인 rules (public/js/calib-check.js), the 5-dot runner's no-training guarantee
// (public/js/ready-check.js) and the read.html / read.js wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../public/js/calib-check.js');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (rel) => fs.readFileSync(path.join(PUBLIC, rel), 'utf8');
const { CALIB } = C;

// A face box centred at (cx, cy) of width w (fractions of the unmirrored frame).
const box = (cx, cy, w = 0.26, h = 0.4) => ({ cx, cy, w, h, x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 });
const bright = { all: 140, face: 150, back: 135 };

test('every threshold lives in one frozen CALIB object', () => {
  assert.ok(Object.isFrozen(CALIB));
  for (const k of ['TICK_MS', 'WIDTH_MIN', 'WIDTH_MAX', 'FACE_DARK_Y', 'BACKLIGHT_DIFF', 'DOT_MS', 'DISCARD_MS', 'PASS_PITCH_RATIO', 'SCREEN_DIFF_RATIO', 'PROFILE_STALE_DAYS']) {
    assert.ok(Number.isFinite(CALIB[k]), k);
  }
  assert.ok(CALIB.TICK_MS >= 200, 'throttled to <= 5 Hz');
  assert.deepEqual(CALIB.DOTS.map((d) => [...d]), [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]);
});

test('faceBox: bounding box of the landmarks as frame fractions', () => {
  const b = C.faceBox([[100, 60], [260, 60], [180, 240], [NaN, 5]], 640, 480);
  assert.deepEqual(b, { x0: 100 / 640, y0: 0.125, x1: 260 / 640, y1: 0.5, cx: 180 / 640, cy: 0.3125, w: 160 / 640, h: 0.375 });
  assert.equal(C.faceBox(null, 640, 480), null);
  assert.equal(C.faceBox([[1, 1]], 640, 480), null);
  assert.equal(C.faceBox([[1, 1], [2, 2]], 0, 480), null);
});

test('lumaStats: Y = 0.299R + 0.587G + 0.114B, inside / outside the face box', () => {
  // 4x2 frame: left half dark (face), right half white (window behind)
  const w = 4; const h = 2;
  const px = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.push(...(x < 2 ? [40, 40, 40, 255] : [255, 255, 255, 255]));
  const l = C.lumaStats(px, w, h, { x0: 0, x1: 0.5, y0: 0, y1: 1 });
  assert.ok(Math.abs(l.face - 40) < 1e-9);
  assert.ok(Math.abs(l.back - 255) < 1e-9);
  assert.ok(Math.abs(l.all - 147.5) < 1e-9);
  assert.deepEqual(C.lumaStats(px, w, h, null), { all: 147.5, face: null, back: null });
});

test('position: mirrored preview, horizontal first, then vertical', () => {
  assert.equal(C.positionCard(box(0.5, 0.45)).text, '가운데에 있어요');
  assert.equal(C.positionCard(box(0.7, 0.45)).text, '조금 오른쪽으로'); // mx = 0.3 (left in the mirror)
  assert.equal(C.positionCard(box(0.3, 0.45)).text, '조금 왼쪽으로');
  assert.equal(C.positionCard(box(0.5, 0.2)).text, '조금 아래로');
  assert.equal(C.positionCard(box(0.5, 0.7)).text, '조금 위로');
  assert.equal(C.positionCard(box(0.7, 0.7)).text, '조금 오른쪽으로', 'horizontal problem shown first');
});

test('distance: face width ratio 0.21-0.32', () => {
  assert.equal(C.distanceCard(box(0.5, 0.45, 0.26)).text, '딱 좋아요');
  assert.equal(C.distanceCard(box(0.5, 0.45, 0.15)).text, '조금 더 가까이');
  assert.equal(C.distanceCard(box(0.5, 0.45, 0.40)).text, '조금 더 멀리');
});

test('brightness: dark face, dark frame without a face, light from behind', () => {
  assert.equal(C.brightnessCard(bright, true).text, '환해요');
  assert.equal(C.brightnessCard({ all: 100, face: 60, back: 100 }, true).text, '조금 어두워요');
  assert.equal(C.brightnessCard({ all: 50, face: null, back: null }, false).text, '조금 어두워요');
  assert.equal(C.brightnessCard({ all: 80, face: 60, back: 90 }, false).text, '환해요', 'without a face: whole frame vs 60');
  const back = C.brightnessCard({ all: 170, face: 95, back: 200 }, true);
  assert.deepEqual([back.text, back.why], ['뒤에서 빛이 들어와요', 'backlight']);
  assert.equal(C.brightnessCard({ all: 200, face: 120, back: 200 }, true).text, '환해요', 'face bright enough');
  assert.equal(C.brightnessCard(null, true).state, 'wait');
});

test('readyState: the four screens, button states and teacher lines', () => {
  const starting = C.readyState({ cameraReady: false, box: null, luma: null });
  assert.equal(starting.screen, 'starting');
  assert.equal(starting.title, '카메라를 켜고 있어요');
  assert.equal(starting.startEnabled, false);
  assert.ok(Object.values(starting.cards).every((c) => c.state === 'wait' && c.text === '잠깐만요'));

  const noface = C.readyState({ cameraReady: true, box: null, luma: { all: 40 } });
  assert.equal(noface.screen, 'noface');
  assert.equal(noface.startEnabled, false);
  assert.equal(noface.cards.position.text, '얼굴을 찾고 있어요');
  assert.equal(noface.cards.distance.text, '얼굴을 기다려요');
  assert.equal(noface.cards.brightness.text, '조금 어두워요', 'brightness is judged without a face');
  assert.equal(noface.childNote, '화면 앞에 앉아서 카메라를 봐요');
  assert.match(noface.teacherLine, /얼굴이 보이면 버튼이 켜져요/);

  const adjust = C.readyState({ cameraReady: true, box: box(0.7, 0.45, 0.15), luma: bright });
  assert.equal(adjust.screen, 'adjust');
  assert.equal(adjust.title, '자리를 조금 맞춰 볼까요?');
  assert.equal(adjust.startEnabled, true, 'adjusting still lets the child start');
  assert.equal(adjust.childNote, '시작하면 끝날 때까지 지금 자세 그대로 있어요');
  assert.match(adjust.teacherLine, /다 맞지 않아도 시작할 수 있어요\. 맞출수록/);

  const backlit = C.readyState({ cameraReady: true, box: box(0.5, 0.45, 0.4), luma: { all: 170, face: 95, back: 200 } });
  assert.deepEqual([backlit.cards.position.state, backlit.cards.distance.text, backlit.cards.brightness.text], ['good', '조금 더 멀리', '뒤에서 빛이 들어와요']);
  assert.match(backlit.teacherLine, /창문이나 밝은 불이/);

  const good = C.readyState({ cameraReady: true, box: box(0.5, 0.45), luma: bright });
  assert.equal(good.screen, 'good');
  assert.equal(good.title, '준비됐어요!');
  assert.equal(good.childNote, null);
  assert.match(good.teacherLine, /세 가지가 모두/);
  assert.notEqual(good.key, adjust.key);
});

test('createStabilizer: first result at once, then only after the same result twice', () => {
  const s = C.createStabilizer(2);
  assert.equal(s.push('a'), true);
  assert.equal(s.push('b'), false);
  assert.equal(s.push('a'), false);
  assert.equal(s.push('b'), false);
  assert.equal(s.push('b'), true);
  assert.equal(s.shown, 'b');
  assert.equal(s.push('b'), false);
});

const around = (dot, dx, dy, { from = 0, to = 1200, step = 33 } = {}) => {
  const out = [];
  for (let t = from; t <= to; t += step) out.push({ t, x: dot.x + dx, y: dot.y + dy });
  return out;
};

test('dotError: first 400 ms discarded, median, invalid under 5 samples', () => {
  const dot = { x: 500, y: 300 };
  // the first 400 ms are far off (eyes still moving); only the rest counts
  const s = [...around(dot, 900, 900, { to: 399 }), ...around(dot, 30, -40, { from: 400 })];
  const e = C.dotError(s, dot);
  assert.equal(e.valid, true);
  assert.deepEqual([e.dx, e.dy, e.dist], [30, -40, 50]);
  assert.equal(C.dotError(around(dot, 0, 0, { from: 400, to: 520, step: 40 }), dot).valid, false, '4 samples');
  assert.equal(C.dotError([...around(dot, 0, 0, { from: 400 })].map((p) => ({ ...p, x: null })), dot).valid, false);
});

test('checkResult: vertical median under half the pitch passes; horizontal reported only', () => {
  const d = (dx, dy) => ({ valid: true, dx, dy, dist: Math.hypot(dx, dy) });
  const r = C.checkResult([d(100, 30), d(-120, 40), d(90, -35), d(110, 20), d(-95, 45)], 84);
  assert.equal(r.vErrPx, 35);
  assert.equal(r.hErrPx, 100);
  assert.equal(r.limitPx, 42);
  assert.equal(r.passed, true, 'large horizontal error does not fail the check');
  assert.equal(r.shownPx, Math.round(r.errPx / 10) * 10);
  assert.equal(C.checkResult([d(0, 50), d(0, 60), d(0, 45), d(0, 70), d(0, 55)], 84).passed, false);
  assert.equal(C.checkResult([d(0, 50), d(0, 60), d(0, 45), d(0, 70), d(0, 55)], 130).passed, true, 'bigger planned pitch');
  const twoInvalid = [d(0, 5), d(0, 5), d(0, 5), { valid: false }, { valid: false }];
  assert.equal(C.checkResult(twoInvalid, 84).passed, false, 'fewer than 4 valid dots');
  assert.equal(C.checkResult([], 84).errPx, null);
  assert.equal(C.checkResult([d(0, 5), d(0, 5), d(0, 5), d(0, 5)], undefined).passed, false, 'no pitch: not passed');
});

test('resultKind: pass, first failure -> retry, second -> back to 자리 잡기', () => {
  assert.equal(C.resultKind(true, 1), 'passed');
  assert.equal(C.resultKind(false, 1), 'retry');
  assert.equal(C.resultKind(false, 2), 'reset');
  assert.equal(C.resultKind(true, 3), 'passed');
});

test('calibrationRecord: numbers only', () => {
  const rec = C.calibrationRecord({ errPx: 96, vErrPx: 38, hErrPx: 80, passed: true, shownPx: 100, perDot: [1] },
    { attempts: 2, screen: { w: 1280.2, h: 720 }, sizeMode: 'fill', checkedAt: 5 });
  assert.deepEqual(rec, { errPx: 96, vErrPx: 38, hErrPx: 80, passed: true, attempts: 2, screen: { w: 1280, h: 720 }, sizeMode: 'fill', checkedAt: 5, posture: null });
  assert.equal(C.calibrationRecord({ errPx: null }, { attempts: 1, screen: { w: 1, h: 1 } }), null);
});

test('calibrationRecord carries posture and null posture', () => {
  const result = { errPx: 96, vErrPx: 38, hErrPx: 80, passed: true };
  const base = { attempts: 1, screen: { w: 1280, h: 720 }, sizeMode: 'fill', checkedAt: 5 };
  const posture = { faceW: 0.27, cx: 0.52, cy: 0.46 };
  assert.deepEqual(C.calibrationRecord(result, { ...base, posture }).posture, posture, 'raw numbers, as given');
  assert.equal(C.calibrationRecord(result, { ...base, posture: null }).posture, null);
  assert.equal(C.calibrationRecord(result, base).posture, null, 'no posture -> null');
  // Anything that is not the three finite numbers is dropped (numbers only, never extra keys).
  assert.deepEqual(C.calibrationRecord(result, { ...base, posture: { ...posture, x0: 0.1, landmarks: [[1, 2]] } }).posture, posture);
  assert.equal(C.calibrationRecord(result, { ...base, posture: { faceW: 0.27, cx: 0.5 } }).posture, null);
  assert.equal(C.calibrationRecord(result, { ...base, posture: { faceW: 'x', cx: 0.5, cy: 0.5 } }).posture, null);
});

// ---- postureHint: the saved-posture hint on 자리 잡기 ---------------------------------------------
const SCREEN = { w: 1280, h: 720 };
const hint = (saved, now, over = {}) => C.postureHint(
  saved, now, over.screenSaved === undefined ? SCREEN : over.screenSaved, over.screenNow === undefined ? SCREEN : over.screenNow,
  'ready' in over ? over.ready : 'good',
);
const SAVED = { faceW: 0.27, cx: 0.5, cy: 0.46 };

test('CALIB.POSTURE_NEAR is a frozen estimate of 0.04', () => {
  assert.equal(CALIB.POSTURE_NEAR, 0.04);
});

test('postureHint is null when the absolute check is not good', () => {
  const far = { faceW: 0.2, cx: 0.5, cy: 0.46 }; // would say "closer" if the screen were good
  for (const ready of ['adjust', 'noface', 'starting', undefined, null]) assert.equal(hint(SAVED, far, { ready }), null, String(ready));
  assert.equal(hint(SAVED, far, { ready: 'good' }), '지난번보다 조금 더 가까이 앉아 보세요');
});

test('postureHint is null when screens differ by more than 15%', () => {
  const far = { faceW: 0.22, cx: 0.5, cy: 0.46 };
  assert.equal(hint(SAVED, far, { screenNow: { w: 1912, h: 720 } }), null, 'width differs');
  assert.equal(hint(SAVED, far, { screenNow: { w: 1280, h: 914 } }), null, 'height differs');
  assert.equal(hint(SAVED, far, { screenNow: { w: 1300, h: 700 } }), '지난번보다 조금 더 가까이 앉아 보세요', 'within 15%');
  assert.equal(hint(SAVED, far, { screenSaved: null }), '지난번보다 조금 더 가까이 앉아 보세요', 'unknown saved screen is not "different"');
});

test('postureHint says closer / farther when face width differs by more than POSTURE_NEAR', () => {
  assert.equal(hint(SAVED, { ...SAVED, faceW: 0.22 }), '지난번보다 조금 더 가까이 앉아 보세요'); // now smaller -> closer
  assert.equal(hint(SAVED, { ...SAVED, faceW: 0.32 }), '지난번보다 조금 더 멀리 앉아 보세요'); // now larger -> farther
  // width wins over position when both differ
  assert.equal(hint(SAVED, { faceW: 0.22, cx: 0.4, cy: 0.5 }), '지난번보다 조금 더 가까이 앉아 보세요');
});

test('postureHint names the direction like positionCard (the preview is mirrored)', () => {
  // raw cx now bigger than saved -> mirrored mx smaller -> the face is further left on screen -> move right
  assert.equal(hint(SAVED, { ...SAVED, cx: 0.56 }), '지난번처럼 조금 오른쪽으로');
  assert.equal(hint(SAVED, { ...SAVED, cx: 0.44 }), '지난번처럼 조금 왼쪽으로');
  // cy now smaller (higher in the picture) -> down; bigger -> up
  assert.equal(hint(SAVED, { ...SAVED, cy: 0.40 }), '지난번처럼 조금 아래로');
  assert.equal(hint(SAVED, { ...SAVED, cy: 0.52 }), '지난번처럼 조금 위로');
  // horizontal first, as positionCard does
  assert.equal(hint(SAVED, { ...SAVED, cx: 0.56, cy: 0.52 }), '지난번처럼 조금 오른쪽으로');
  // the same direction words as positionCard for the same raw numbers
  const dir = C.positionCard(box(0.7, 0.46)).text; // raw cx 0.7 -> mx 0.3 -> '조금 오른쪽으로'
  assert.equal(hint({ ...SAVED, cx: 0.3 }, { ...SAVED, cx: 0.7 }), `지난번처럼 ${dir}`);
});

test('postureHint is null when the saved posture is within POSTURE_NEAR', () => {
  assert.equal(hint(SAVED, { faceW: 0.30, cx: 0.53, cy: 0.49 }), null, 'all differences 0.03');
  assert.equal(hint(SAVED, SAVED), null);
});

test('postureHint is null for a missing saved posture', () => {
  assert.equal(hint(null, SAVED), null);
  assert.equal(hint(undefined, SAVED), null);
  assert.equal(hint({ faceW: 0.27, cx: 0.5 }, SAVED), null, 'partial');
  assert.equal(hint(SAVED, null), null, 'no current posture');
  assert.equal(hint({ faceW: 'x', cx: 0.5, cy: 0.5 }, SAVED), null);
});

test('applyProfile: errPx for the layout, stale label, screen-size difference', () => {
  const now = Date.UTC(2026, 10, 29);
  const p = { errPx: 112, screen: { w: 1280, h: 720 }, checkedAt: now - DAYS(10) };
  const a = C.applyProfile(p, { w: 1300, h: 700 }, now);
  assert.deepEqual([a.errPx, a.stale, a.screenDiffers], [112, false, false]);
  assert.equal(a.teacherLine, '선생님: 112 px 보정값 적용');
  const b = C.applyProfile({ ...p, checkedAt: now - DAYS(91) }, { w: 1912, h: 914 }, now);
  assert.deepEqual([b.stale, b.screenDiffers], [true, true]);
  assert.match(b.teacherLine, /90일 지난 값/);
  assert.match(b.teacherLine, /1280x720/);
  assert.equal(C.applyProfile({ ...p, errPx: 900 }, { w: 1280, h: 720 }, now).errPx, CALIB.LAYOUT_ERR_MAX_PX);
  assert.equal(C.applyProfile(null), null);
  assert.equal(C.applyProfile({ errPx: 0 }), null);
});
function DAYS(n) { return n * 86400000; }

test('calibrationSummary: the teacher record line', () => {
  assert.equal(C.calibrationSummary({ errPx: 96, passed: true, attempts: 1, screen: { w: 1280, h: 720 } }), '보정: 오차 약 100 px · 합격 · 화면 1280x720');
  assert.equal(C.calibrationSummary({ errPx: 154, passed: false, attempts: 2, screen: { w: 1024, h: 768 } }), '보정: 오차 약 150 px · 다시 함 · 2번째 · 화면 1024x768');
  assert.equal(C.calibrationSummary(null), null);
});

// ---- 보정 확인 words ----------------------------------------------------------------------------
// A small deterministic generator (mulberry32) for the seeded pick.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('pickCheckWords returns n distinct words from CHECK_WORDS', () => {
  for (const seed of [1, 2, 3, 99, 12345]) {
    const w = C.pickCheckWords(5, seeded(seed));
    assert.equal(w.length, 5);
    assert.equal(new Set(w).size, 5, 'distinct');
    assert.ok(w.every((x) => CALIB.CHECK_WORDS.includes(x)));
  }
  assert.equal(C.pickCheckWords(5).length, 5, 'default Math.random works');
  assert.deepEqual(C.pickCheckWords(0), []);
});

test('pickCheckWords is deterministic for a seeded rand', () => {
  assert.deepEqual(C.pickCheckWords(5, seeded(7)), C.pickCheckWords(5, seeded(7)));
  const picks = new Set([1, 2, 3, 4, 5, 6].map((s) => C.pickCheckWords(5, seeded(s)).join()));
  assert.ok(picks.size > 1, 'different seeds give different picks');
  const before = [...CALIB.CHECK_WORDS];
  C.pickCheckWords(5, seeded(7));
  assert.deepEqual([...CALIB.CHECK_WORDS], before, 'the pool is not changed');
});

test('pickCheckWords caps at the pool size', () => {
  const all = C.pickCheckWords(CALIB.CHECK_WORDS.length + 50, seeded(3));
  assert.equal(all.length, CALIB.CHECK_WORDS.length);
  assert.equal(new Set(all).size, CALIB.CHECK_WORDS.length);
});

test('CHECK_WORDS has no duplicates and only 2-3 Hangul syllables', () => {
  assert.ok(Object.isFrozen(CALIB.CHECK_WORDS));
  assert.ok(CALIB.CHECK_WORDS.length >= 20);
  assert.equal(new Set(CALIB.CHECK_WORDS).size, CALIB.CHECK_WORDS.length);
  for (const w of CALIB.CHECK_WORDS) assert.match(w, /^[\uAC00-\uD7A3]{2,3}$/, w);
  assert.ok(CALIB.CHECK_WORDS.length >= CALIB.DOTS.length, 'enough words for every target');
});

test('checkResult and dotError are unchanged by the word targets', () => {
  const one = C.dotError([{ t: 500, x: 110, y: 120 }, { t: 600, x: 110, y: 120 }, { t: 700, x: 110, y: 120 }, { t: 800, x: 110, y: 120 }, { t: 900, x: 110, y: 120 }, { t: 100, x: 999, y: 999 }], { x: 100, y: 100 });
  assert.deepEqual(one, { valid: true, n: 5, mx: 110, my: 120, dx: 10, dy: 20, dist: Math.hypot(10, 20) });
  const ok = { valid: true, dist: 30, dx: 10, dy: 20 };
  assert.equal(C.checkResult([ok, ok, ok, ok, { valid: false }], 80).passed, true);
  assert.equal(C.checkResult([ok, ok, ok, { valid: false }, { valid: false }], 80).passed, false);
  assert.equal(CALIB.DOT_MS, 1200);
  assert.equal(CALIB.DISCARD_MS, 400);
  assert.equal(CALIB.MIN_SAMPLES, 5);
});

// ---- ready-check.js runDotCheck with a minimal fake DOM ---------------------------------------
function fakeDoc() {
  const el = () => {
    const node = {
      className: '', textContent: '', style: {}, dataset: {}, children: [], removed: false, offsetWidth: 0,
      classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); } },
      setAttribute() {}, append(...k) { node.children.push(...k); }, remove() { node.removed = true; },
    };
    return node;
  };
  const body = el();
  body.appendChild = (n) => body.children.push(n);
  return { createElement: el, body };
}

test('runDotCheck: 5 word targets, no tracker training during the check, mouse training restored after', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const RC = require('../public/js/ready-check.js');
  // ready-check reads the rules from window.ReadingApp in the browser; give it the Node exports.
  const root = { ReadingApp: { ...C } };
  const calls = [];
  let listener = null;
  const wg = {
    setGazeListener(fn) { listener = fn; return wg; },
    recordScreenPosition() { calls.push('record'); },
    removeMouseEventListeners() { calls.push('remove'); },
    addMouseEventListeners() { calls.push('add'); },
  };
  let clock = 0;
  const doc = fakeDoc();
  const win = { innerWidth: 1000, innerHeight: 800, matchMedia: () => ({ matches: true }) };
  const done = RC.runDotCheckWith(root, wg, { doc, win, now: () => clock, rand: seeded(11) });
  assert.deepEqual(calls, ['remove'], 'click/mousemove training is off before the first dot');
  const expectWords = C.pickCheckWords(5, seeded(11));
  const target = doc.body.children[0].children[0];
  const wordEl = target.children[0];
  const note = doc.body.children[0].children[1].children[0];
  assert.equal(note.textContent, '단어를 소리 내어 읽어요');
  const shown = [];
  for (let k = 0; k < 5; k++) {
    const dot = CALIB.DOTS[k];
    shown.push(wordEl.textContent);
    assert.equal(target.style.transform, `translate(${Math.round(dot[0] * 1000)}px, ${Math.round(dot[1] * 800)}px)`, 'same coordinate the dot used');
    for (let ms = 0; ms < CALIB.DOT_MS; ms += 40) {
      clock = k * CALIB.DOT_MS + ms;
      listener({ x: dot[0] * 1000 + 10, y: dot[1] * 800 + 20 });
    }
    clock = (k + 1) * CALIB.DOT_MS;
    t.mock.timers.tick(CALIB.DOT_MS);
  }
  const { dots, perDot } = await done;
  assert.deepEqual(dots, [{ x: 500, y: 400 }, { x: 200, y: 160 }, { x: 800, y: 160 }, { x: 800, y: 640 }, { x: 200, y: 640 }]);
  assert.ok(perDot.every((d) => d.valid && d.dx === 10 && d.dy === 20));
  assert.deepEqual(calls, ['remove', 'add'], 'never recordScreenPosition; training listeners put back once');
  assert.ok(doc.body.children[0].removed, 'overlay removed');
  assert.match(doc.body.children[0].children[0].className, /still/, 'reduced motion: no shrinking ring');
  assert.deepEqual(shown, expectWords, 'one picked word per target, in order, none repeated');
  assert.equal(new Set(shown).size, 5);
  assert.match(wordEl.className, /check-word-text/);
});

test('startPostureCheck: lastBox() and the saved-posture line only on a good screen', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  // ready-check.js takes root = window when it is loaded: give it one for that moment only.
  const file = require.resolve('../public/js/ready-check.js');
  const win = { ReadingApp: { ...C } };
  globalThis.window = win;
  delete require.cache[file];
  const RC = require(file);
  delete globalThis.window;
  delete require.cache[file];

  const mkEl = () => ({ dataset: {}, textContent: '', hidden: false, querySelector: () => mkEl(), pause() {}, srcObject: null });
  const els = {
    root: mkEl(), title: mkEl(), preview: mkEl(), start: mkEl(), childNote: mkEl(), childNoteText: mkEl(), teacherLine: mkEl(), hint: mkEl(),
    cards: { position: mkEl(), distance: mkEl(), brightness: mkEl() },
  };
  let current = box(0.5, 0.46, 0.22); // inside every absolute range, but a smaller face than the saved one
  win.ReadingApp.postureHook = () => ({ cameraReady: true, box: current, luma: bright });
  const saved = { faceW: 0.27, cx: 0.5, cy: 0.46 };
  const ctl = RC.startPostureCheck({}, els, {
    doc: { getElementById: () => null, createElement: () => ({ getContext: () => ({}) }) },
    savedHint: (nowP, screen) => C.postureHint(saved, nowP, SCREEN, SCREEN, screen),
  });
  assert.equal(els.root.dataset.screen, 'good');
  assert.equal(els.hint.textContent, '지난번보다 조금 더 가까이 앉아 보세요');
  assert.equal(els.hint.hidden, false);
  assert.deepEqual(ctl.lastBox(), { cx: 0.5, cy: 0.46, w: 0.22 });

  current = box(0.5, 0.46, 0.27); // back to the saved posture: the line goes away
  t.mock.timers.tick(CALIB.TICK_MS * 2);
  assert.equal(els.hint.hidden, true);
  assert.equal(els.hint.textContent, '');
  assert.deepEqual(ctl.lastBox(), { cx: 0.5, cy: 0.46, w: 0.27 });

  current = box(0.5, 0.46, 0.20); // too far: the absolute check says adjust, so no saved-posture line
  t.mock.timers.tick(CALIB.TICK_MS * 3);
  assert.equal(els.root.dataset.screen, 'adjust');
  assert.equal(els.hint.hidden, true);
  ctl.stop();
});

test('read.html / read.js wiring of 자리 잡기 and 보정 확인', () => {
  const html = read('read.html');
  for (const id of ['s-ready', 'ready-preview', 'ready-title', 'card-position', 'card-distance', 'card-brightness', 'calibrate',
    'ready-child-note', 'ready-teacher', 'ready-profile', 's-check', 'check-title', 'check-sub', 'check-go', 'check-anyway',
    'check-teacher', 'check-corner', 'check-pill', 'check-err']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /class="ready-cards" aria-live="polite"/);
  assert.match(html, /<button id="calibrate" type="button" class="xl" disabled>공 따라가기 시작<\/button>/);
  assert.match(html, /id="check-pill" class="check-pill" hidden/, 'the teacher error line is hidden by default');
  const order = ['/js/calibrate.js', '/js/calib-check.js', '/js/ready-check.js', '/js/read.js'].map((s) => html.indexOf(s));
  assert.ok(order.every((v, k) => v > 0 && (k === 0 || v > order[k - 1])), 'script order');
  const js = read('js/read.js');
  assert.match(js, /fillDebug \|\| \{\}\)\.pitchPx/, 'the pass rule uses the planned line pitch');
  assert.match(js, /if \(profile\) return profile\.errPx;/, 'the saved errPx feeds the layout input');
  assert.match(js, /payload\.calibration = calibration/);
  assert.match(html, /id="ready-hint"/, 'the saved-posture line');
  assert.match(js, /posture: sat/, 'the sitting posture goes into the check record');
  assert.match(js, /sittingBox = posture\.lastBox\(\)/, 'taken before the posture check is stopped');
  assert.match(js, /savedCheck = await loadLatestCheck\(\)/, 'a teacher without ?profile= also reads the latest passed check');
  assert.match(js, /showVideoPreview\(false\)\.showPredictionPoints\(false\)/);
  assert.doesNotMatch(read('js/ready-check.js'), /recordScreenPosition\(/, 'the check never trains the tracker');
  assert.doesNotMatch(js + read('js/ready-check.js'), /innerHTML/);
});
