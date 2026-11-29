'use strict';
// public/js/sessions-store.js: the child list's per-child session fetches (QA C4, C5) and how
// children.js uses them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MAX_IN_FLIGHT, createLimiter, createSessionsStore, trackLastMeasured } = require('../public/js/sessions-store.js');

const tick = () => new Promise((r) => setImmediate(r));
function deferred() {
  let resolve; let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

test('the limiter keeps at most 6 requests in flight', async () => {
  assert.equal(MAX_IN_FLIGHT, 6);
  const lim = createLimiter();
  const ds = Array.from({ length: 20 }, deferred);
  let peak = 0; let running = 0;
  const all = ds.map((d) => lim.run(() => { running += 1; peak = Math.max(peak, running); return d.promise.finally(() => { running -= 1; }); }));
  await tick();
  assert.equal(lim.active, 6);
  assert.equal(lim.queued, 14);
  ds.forEach((d, i) => (i % 3 ? d.resolve(i) : d.reject(new Error(`e${i}`))));
  const out = await Promise.allSettled(all);
  assert.equal(peak, 6);
  assert.equal(out.filter((o) => o.status === 'fulfilled').length, 13);
  assert.equal(lim.active, 0);
});

test('the store fetches each child once, 6 at a time, for 250 children', async () => {
  const calls = [];
  const ds = new Map();
  const store = createSessionsStore((id) => { calls.push(id); const d = deferred(); ds.set(id, d); return d.promise; });
  const ids = Array.from({ length: 250 }, (_, i) => i + 1);
  const ps = ids.map((id) => store.get(id));
  await tick();
  assert.equal(calls.length, 6, 'only 6 requests started');
  assert.equal(store.get(1), ps[0], 'same promise while pending');
  while (calls.length < 250 || [...ds.values()].some((d) => !d.done)) {
    for (const [id, d] of ds) if (!d.done) { d.done = true; d.resolve([{ id }]); }
    await tick();
  }
  await Promise.all(ps);
  assert.equal(calls.length, 250);
  store.get(5); store.get(6);
  await tick();
  assert.equal(calls.length, 250, 'cached lists are not fetched again');
});

test('a failed child is not fetched again on re-render; only invalidate or clear retries it', async () => {
  let n = 0;
  const store = createSessionsStore(async (id) => { n += 1; if (id === 7) throw new Error('500'); return []; });
  await assert.rejects(store.get(7));
  for (let i = 0; i < 5; i += 1) await assert.rejects(store.get(7)); // five keystrokes
  assert.equal(n, 1);
  store.clear(); // explicit reload
  await assert.rejects(store.get(7));
  assert.equal(n, 2);
  store.invalidate(7);
  await assert.rejects(store.get(7));
  assert.equal(n, 3);
});

test('invalidate drops one child only, and never a newer entry than the one given', async () => {
  const store = createSessionsStore(async (id) => [id]);
  const a = store.get(1); const b = store.get(2);
  await Promise.all([a, b]);
  store.invalidate(1);
  assert.equal(store.has(1), false);
  assert.equal(store.get(2), b, 'other children keep their lists');
  const fresh = store.get(1);
  store.invalidate(1, a); // a stale holder of the old promise
  assert.equal(store.get(1), fresh, 'the newer entry survives');
  store.invalidate(1, fresh);
  assert.equal(store.has(1), false);
});

test('a superseded load cannot mark the current load as failed (C5)', async () => {
  let token = 1;
  const slow = deferred();
  const first = trackLastMeasured([1, 2], (id) => (id === 1 ? slow.promise : Promise.resolve([])), () => 't', () => token === 1);
  token = 2;
  const second = trackLastMeasured([1, 2], () => Promise.resolve([]), () => 't2', () => token === 2);
  await second.done;
  slow.reject(new Error('stale 503'));
  await first.done;
  assert.equal(second.failed, false);
  assert.deepEqual([...second.by.values()], ['t2', 't2']);
  assert.equal(first.failed, false, 'the stale load stopped writing too');
});

test('trackLastMeasured: failures of the current load are reported', async () => {
  const run = trackLastMeasured([1, 2, 3], (id) => (id === 2 ? Promise.reject(new Error('x')) : Promise.resolve([{ startedAt: id }])), (s) => s[0].startedAt);
  await run.done;
  assert.equal(run.failed, true);
  assert.deepEqual([...run.by.entries()], [[1, 1], [3, 3]]);
});

test('children.js uses the store: no full clear after one child is edited, add or deleted', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/js/children.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../public/children.html'), 'utf8');
  assert.match(html, /<script src="\/js\/sessions-store\.js"><\/script>[\s\S]*<script src="\/js\/children\.js">/);
  assert.match(src, /createSessionsStore\(/);
  assert.match(src, /trackLastMeasured\(/);
  assert.doesNotMatch(src, /sessionsCache/);
  assert.doesNotMatch(src, /lastFailed = true/);
  const clears = src.match(/sessionLists\.clear\(\)/g) || [];
  assert.equal(clears.length, 1, 'one full clear, behind the explicit refresh');
  assert.match(src, /if \(refresh\) sessionLists\.clear\(\)/);
  const patch = src.slice(src.indexOf('async function patchChild'), src.indexOf('async function patchChild') + 400);
  assert.match(patch, /load\(\{ invalidate: child\.id \}\)/);
  const del = src.slice(src.indexOf('async function deleteChild'), src.indexOf('function renderChips'));
  assert.match(del, /load\(\{ invalidate: child\.id \}\)/);
  assert.match(src, /await load\(\{ refresh: true \}\);\s*\}\)\(\);/, 'the first load (page load) is the full refresh');
});
