'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { install, releaseCamera, cameraErrorMessage, cameraProblem } = require('../public/js/camera-guard.js');

function fakeTrack() {
  return { readyState: 'live', stop() { this.readyState = 'ended'; } };
}
function fakeStream(n = 1) {
  const tracks = Array.from({ length: n }, fakeTrack);
  return { tracks, getTracks: () => tracks };
}
function fakeNav(streamsToReturn) {
  let i = 0;
  return { mediaDevices: { getUserMedia: async () => streamsToReturn[i++] } };
}

test('install wraps getUserMedia once and remembers the streams it hands out', async () => {
  const s1 = fakeStream(2);
  const nav = fakeNav([s1]);
  assert.equal(install(nav), true);
  assert.equal(install(nav), false, 'second install is a no-op');
  const got = await nav.mediaDevices.getUserMedia({ video: true });
  assert.equal(got, s1, 'the caller still receives the real stream');
  assert.equal(releaseCamera(), 2, 'both live tracks stopped');
  assert.ok(s1.tracks.every((t) => t.readyState === 'ended'));
});

test('a stream WebGazer holds without a <video> is still released (the light-stays-on case)', async () => {
  const s = fakeStream(1);
  const nav = fakeNav([s]);
  install(nav);
  await nav.mediaDevices.getUserMedia({ video: true });
  // Nothing was ever attached to a <video>: only the guard knows about this stream.
  const doc = { querySelectorAll: () => [] };
  assert.equal(releaseCamera(doc), 1);
  assert.equal(s.tracks[0].readyState, 'ended');
});

test('releaseCamera also stops a stream attached to a <video> and detaches it', () => {
  const s = fakeStream(1);
  const video = { srcObject: s };
  assert.equal(releaseCamera({ querySelectorAll: () => [video] }), 1);
  assert.equal(video.srcObject, null);
});

test('releaseCamera is idempotent and counts only live tracks', async () => {
  const s = fakeStream(1);
  const nav = fakeNav([s]);
  install(nav);
  await nav.mediaDevices.getUserMedia({});
  assert.equal(releaseCamera(), 1);
  assert.equal(releaseCamera(), 0);
});

test('install does nothing without mediaDevices', () => {
  assert.equal(install({}), false);
  assert.equal(install(undefined), false);
});

test('error messages name the cause and keep the technical detail', () => {
  const denied = cameraErrorMessage({ name: 'NotAllowedError', message: 'Permission denied' });
  assert.match(denied, /허용/);
  assert.match(denied, /\[NotAllowedError: Permission denied\]/);
  assert.match(cameraErrorMessage({ name: 'NotFoundError' }), /카메라를 찾지 못했어요/);
  assert.match(cameraErrorMessage({ name: 'NotReadableError' }), /다른 앱이나 다른 탭/);
  const other = cameraErrorMessage(new TypeError('failed to fetch face_mesh.js'));
  assert.match(other, /얼굴 인식 부품/);
  assert.match(other, /\[TypeError: failed to fetch face_mesh\.js\]/);
  assert.match(cameraErrorMessage(null), /\[Error\]/);
  assert.ok(cameraErrorMessage({ name: 'X', message: 'a'.repeat(500) }).length < 400, 'long messages are cut');
});

// Figma 27:537 (20 Measurement flow, 묶음/2): one card per cause, each with one sentence and one button.
test('cameraProblem turns a start error into the card of its cause', () => {
  assert.deepEqual(cameraProblem({ name: 'NotAllowedError', message: 'Permission denied' }), {
    kind: 'denied', title: '카메라 사용이 허용되지 않았어요', text: '브라우저가 이 페이지의 카메라 사용을 막고 있어요.',
    action: 'retry', button: '다시 시도',
  });
  assert.equal(cameraProblem({ name: 'SecurityError' }).kind, 'denied');
  assert.deepEqual(cameraProblem({ name: 'NotFoundError' }), {
    kind: 'missing', title: '카메라를 찾지 못했어요',
    text: '이 기기에 카메라가 없거나 연결되어 있지 않아요. 카메라를 연결한 뒤 다시 시도해 주세요.',
    action: 'retry', button: '다시 시도',
  });
  assert.equal(cameraProblem({ name: 'OverconstrainedError' }).kind, 'missing');
  assert.deepEqual(cameraProblem({ name: 'NotReadableError', message: 'Could not start video source' }), {
    kind: 'busy', title: '다른 곳에서 카메라를 쓰고 있어요',
    text: '화상 수업 앱이나 다른 탭이 카메라를 쓰고 있어요. 그 창을 닫은 뒤 다시 시도해 주세요.',
    action: 'retry', button: '닫았어요, 다시 시도',
  });
  assert.equal(cameraProblem({ name: 'AbortError' }).kind, 'busy');
  // anything else: reload, and the error itself in small print for the teacher to read out
  assert.deepEqual(cameraProblem(new TypeError('failed to fetch face_mesh.js')), {
    kind: 'failed', title: '측정 부품을 불러오지 못했어요',
    text: '카메라나 얼굴 인식 부품을 시작하지 못했어요. 페이지를 새로고침해 주세요.',
    code: '오류 코드: TypeError: failed to fetch face_mesh.js', action: 'reload', button: '새로고침',
  });
  assert.equal(cameraProblem(null).code, '오류 코드: Error');
  assert.ok(cameraProblem({ name: 'X', message: 'a'.repeat(500) }).code.length < 140, 'long messages are cut');
});

test('both camera pages load the guard before WebGazer so it sees every stream', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const page of ['read.html', 'measure.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', page), 'utf8');
    const guard = html.indexOf('/js/camera-guard.js');
    const gaze = html.indexOf('/vendor/webgazer.js');
    assert.ok(guard !== -1, `${page} loads camera-guard.js`);
    assert.ok(gaze !== -1 && guard < gaze, `${page}: camera-guard.js comes before webgazer.js`);
  }
});

// Nobody touches the screen while a child reads, so a tablet dims and locks; a hidden page ends
// the reading (read.js). The screen is kept on for as long as a camera stream of the page is live.
function fakeWakeNav(stream) {
  const asked = [];
  const sentinels = [];
  const nav = fakeNav([stream, stream, stream]);
  nav.wakeLock = {
    request: async (type) => {
      asked.push(type);
      const on = {};
      const s = { released: false, addEventListener: (ev, fn) => { on[ev] = fn; }, release: async () => { s.released = true; if (on.release) on.release(); } };
      sentinels.push(s);
      return s;
    },
  };
  return { nav, asked, sentinels };
}
const tick = () => new Promise((r) => setImmediate(r));

test('the screen is kept on while the camera is live and let go when the camera is released', async () => {
  releaseCamera();
  const { nav, asked, sentinels } = fakeWakeNav(fakeStream());
  const doc = { visibilityState: 'visible', addEventListener(ev, fn) { this[ev] = fn; } };
  install(nav, doc);
  assert.deepEqual(asked, [], 'not before the camera is on');
  await nav.mediaDevices.getUserMedia({ video: true });
  await tick();
  assert.deepEqual(asked, ['screen']);
  await nav.mediaDevices.getUserMedia({ video: true });
  await tick();
  assert.deepEqual(asked, ['screen'], 'one lock, however many streams');

  // The browser drops the lock when the page is hidden: it is asked for again on return.
  await sentinels[0].release();
  doc.visibilityState = 'hidden';
  doc.visibilitychange();
  await tick();
  assert.equal(asked.length, 1, 'not while hidden');
  doc.visibilityState = 'visible';
  doc.visibilitychange();
  await tick();
  assert.equal(asked.length, 2);

  releaseCamera();
  await tick();
  assert.equal(sentinels[1].released, true);
  doc.visibilitychange();
  await tick();
  assert.equal(asked.length, 2, 'not asked again once the camera is off');
});

test('keeping the screen on never gets in the way: no API, or a refused request, changes nothing', async () => {
  releaseCamera();
  const s1 = fakeStream();
  const plain = fakeNav([s1]);
  install(plain, { visibilityState: 'visible', addEventListener() {} });
  assert.equal(await plain.mediaDevices.getUserMedia({ video: true }), s1);
  assert.equal(releaseCamera(), 1);

  const s2 = fakeStream();
  const refusing = fakeNav([s2]);
  refusing.wakeLock = { request: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } };
  install(refusing, { visibilityState: 'visible', addEventListener() {} });
  assert.equal(await refusing.mediaDevices.getUserMedia({ video: true }), s2);
  await tick();
  assert.equal(releaseCamera(), 1);

  // The camera is released while the request is still on its way: the late lock is let go at once.
  const s3 = fakeStream();
  const slow = fakeNav([s3]);
  let grant;
  const late = { released: false, addEventListener() {}, release: async () => { late.released = true; } };
  slow.wakeLock = { request: () => new Promise((r) => { grant = () => r(late); }) };
  install(slow, { visibilityState: 'visible', addEventListener() {} });
  await slow.mediaDevices.getUserMedia({ video: true });
  await tick();
  releaseCamera();
  grant();
  await tick();
  assert.equal(late.released, true);
});
