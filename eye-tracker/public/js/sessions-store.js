'use strict';
// The child list's per-child session lists ("최근 측정" and the summary tiles), without fan-out:
// - at most MAX_IN_FLIGHT requests run at once (the rest wait in a queue);
// - a list is fetched once and kept until that child is invalidated or the whole store is
//   cleared (an explicit reload). A failed fetch is kept too, so re-renders (search keystrokes,
//   chips) do not send it again; it is retried on the next reload or invalidate(childId).
// - trackLastMeasured() collects one load's results into its own object, so a superseded load
//   can never mark the current one as failed.
(function (root) {
  const MAX_IN_FLIGHT = 6;

  // run(fn) calls fn() when fewer than max earlier calls are still pending.
  function createLimiter(max = MAX_IN_FLIGHT) {
    let active = 0;
    const queue = [];
    const next = () => {
      while (active < max && queue.length) {
        const { fn, resolve, reject } = queue.shift();
        active += 1;
        Promise.resolve().then(fn).then(resolve, reject).finally(() => { active -= 1; next(); });
      }
    };
    return {
      run: (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); }),
      get active() { return active; },
      get queued() { return queue.length; },
    };
  }

  // fetchSessions(childId) -> Promise<sessions[]>.
  function createSessionsStore(fetchSessions, { maxInFlight = MAX_IN_FLIGHT } = {}) {
    const cache = new Map(); // child id -> Promise<sessions[]> (fulfilled or rejected)
    const limiter = createLimiter(maxInFlight);
    return {
      get(childId) {
        if (!cache.has(childId)) {
          const p = limiter.run(() => fetchSessions(childId));
          p.catch(() => {}); // kept as a failed entry; callers see the rejection themselves
          cache.set(childId, p);
        }
        return cache.get(childId);
      },
      // Drops one child's entry (after an edit to that child), but only if it is still the given
      // promise when one is passed, so a stale caller cannot drop a newer entry.
      invalidate(childId, p) {
        if (p === undefined || cache.get(childId) === p) cache.delete(childId);
      },
      clear() { cache.clear(); },
      has: (childId) => cache.has(childId),
      get active() { return limiter.active; },
      get queued() { return limiter.queued; },
    };
  }

  // One load's "last measured" results: run.by (child id -> newest startedAt or null) and
  // run.failed. run.done resolves when every child has answered. isCurrent() is checked before
  // each write, so a load that was replaced stops writing (and the new load has its own object).
  function trackLastMeasured(ids, getSessions, lastMeasuredAt, isCurrent = () => true) {
    const run = { by: new Map(), failed: false, done: null };
    run.done = Promise.all(ids.map((id) => getSessions(id).then((s) => {
      if (isCurrent()) run.by.set(id, lastMeasuredAt(s));
    }, () => {
      if (isCurrent()) run.failed = true;
    }))).then(() => run);
    return run;
  }

  const exported = { MAX_IN_FLIGHT, createLimiter, createSessionsStore, trackLastMeasured };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, { sessionsStore: exported });
})(typeof window !== 'undefined' ? window : undefined);
