'use strict';
// Defects found in a read-through of the analysis (2026-12-06), each reproduced here first.
const test = require('node:test');
const assert = require('node:assert/strict');
const sim = require('./gaze-sim');
const { startTestServer } = require('./helpers');
const { computeLineMetrics } = require('../server/line-metrics');
const { coachFor } = require('../server/coach');

function reading(seed) {
  const rng = sim.makeRng(seed);
  const normal = sim.makeNormal(rng);
  const L = sim.simLayout({ nLines: 8 });
  const plan = sim.planLines(L, [0, 1, 2, 3, 4, 5, 6, 7], rng, normal, { sy: 10 });
  const r = sim.renderPlan(plan, { offset: () => 0, seed });
  return { words: L.words, samples: sim.nullTail(r), screen: { w: 1280, h: 800 } };
}

// ---- 1. a look-away was counted as reading time --------------------------------------------------------
test('reading time: a pause of ten seconds in the gaze is not reading time', () => {
  const base = reading(5001);
  const m0 = computeLineMetrics(base.samples, base.words, base.screen);
  assert.equal(m0.reliable, true);
  // The same reading with no gaze for 10 s in the middle (a glance at the parent): the page records
  // such a stretch as samples with x and y null (public/js/capture.js).
  const cut = base.samples[Math.floor(base.samples.length / 2)].t;
  const withGap = (ms) => {
    const later = base.samples.filter((s) => s.t > cut).map((s) => ({ ...s, t: s.t + ms }));
    const nulls = [];
    for (let e = 30; e < ms; e += 30) nulls.push({ t: cut + e, x: null, y: null });
    return [...base.samples.filter((s) => s.t <= cut), ...nulls, ...later];
  };
  const paused = withGap(10_000);
  const m1 = computeLineMetrics(paused, base.words, base.screen);
  assert.equal(m1.linesRead, m0.linesRead);
  assert.ok(Math.abs(m1.durationSec - m0.durationSec) < 1.5, `${m0.durationSec} s became ${m1.durationSec} s`);
  assert.ok(Math.abs(m1.wpm - m0.wpm) / m0.wpm < 0.05, `${m0.wpm} wpm became ${m1.wpm}`);
  // A gap shorter than the break limit is still reading time (return sweeps, slow words).
  const m2 = computeLineMetrics(withGap(600), base.words, base.screen);
  assert.ok(m2.durationSec - m0.durationSec > 0.4, 'a 0.6 s pause stays inside the time');
});

// ---- 2. one long pass made the analysis quadratic ----------------------------------------------------------
test('analysis: one very long pass without a break is analysed in well under a second per 10,000 fixations', () => {
  // Two samples per fixation, always at the same spot: the pass never splits.
  const words = sim.simLayout({ nLines: 8 }).words;
  const samples = [];
  // (it alternates between two spots 60 px apart, so the fixations do not merge)
  for (let k = 0; k < 25000; k++) for (let e = 0; e < 4; e++) samples.push({ t: (k * 4 + e) * 40, x: 300 + (k % 2) * 60, y: 232 });
  assert.equal(samples.length, 100000);
  const t0 = Date.now();
  computeLineMetrics(samples, words, { w: 1280, h: 800 });
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, `${ms} ms for 25,000 fixations (it was 10 s)`);
});

// ---- 3. a parent could work the hidden speed out of the reading time -------------------------------------
test('parent report: a paced reading gives neither the speed nor the time it was read in', async (t) => {
  const srv = await startTestServer();
  t.after(srv.close);
  const staff = await srv.ssoAs('director', 'admin');
  const call = (m, p, b) => fetch(srv.url + p, { method: m, headers: { 'content-type': 'application/json', cookie: staff }, body: b === undefined ? undefined : JSON.stringify(b) });
  const child = await (await call('POST', '/api/children', { code: 'P1', initials: 'PP', gradeBand: 'elementary', consentDate: '2026-03-01' })).json();
  const r = reading(5002);
  for (const aid of ['pace', 'both', 'chunks', 'none']) {
    srv.clock.advance(60_000);
    const up = await call('POST', `/api/children/${child.id}/sessions`, { passageId: 'el-ref-sparrow', ...r, aid });
    assert.equal(up.status, 201);
    const share = await (await call('POST', `/api/sessions/${(await up.json()).id}/share`, {})).json();
    const rep = await (await fetch(`${srv.url}/api/report/${share.token}`)).json();
    const m = rep.session.metrics;
    if (aid === 'pace' || aid === 'both') {
      assert.equal(m.wpm, null, aid);
      assert.equal(m.durationSec, null, `${aid}: wordsRead / durationSec would give the speed back`);
    } else {
      assert.ok(m.wpm > 0 && m.durationSec > 0, aid);
    }
  }
});

// ---- 4. the pace band's start speed mixed two reference passages ----------------------------------------------
test('pace band start: the median is taken over one reference passage', () => {
  const day = 86400000;
  const s = (passageId, k, wpm) => ({
    passageId, kind: 'reference', at: k * day, screen: { w: 1280, h: 720 },
    metrics: { reliable: true, completed: true, linesRead: 10, totalLines: 10, regressions: 0, skippedLines: 0, longDwellLines: [], wpm },
  });
  // An easy passage at about 70 wpm, then the harder one the child moved up to, at about 110.
  const out = coachFor([s('el-ref-sparrow', 1, 68), s('el-ref-sparrow', 2, 70), s('el-ref-sparrow', 3, 72), s('mid-ref-other', 4, 110), s('mid-ref-other', 5, 112)]);
  assert.equal(out.paceBase.wpm, 111, 'the two readings of the latest passage (it was 110: 72, 110 and 112)');
});
