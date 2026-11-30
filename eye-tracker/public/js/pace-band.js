'use strict';
// 속도 띠: a soft band that follows the line being read at a steady pace. Three pure functions
// (schedule, starting speed) and one DOM/timer function. The band is ONE position:fixed element on
// document.body that ignores the pointer and is hidden from screen readers; it only ever changes its
// own top/left/width/height, so no word box or the layout of #passage can move. Its look and its
// move animation live in read.css (.pace-band).
//
// Every number is an ESTIMATE (design 2026-11-30, section 5.2) to be tuned on real children.
(function (root) {
  const PACE = Object.freeze({
    LEAD_MS: 1500, // from the passage appearing to the band starting on line 1
    MIN_LINE_MS: 1200, // shortest and longest time the band stays on one line
    MAX_LINE_MS: 8000,
    GAIN: 1.0, // records speed is multiplied by this
    DEFAULT_WPM: Object.freeze({ elementary: 80, middle: 120, high: 150 }), // words per minute
    SCREEN_DIFF_RATIO: 0.15, // records count only on a screen within 15% (width and height each)
    COACH_WAIT_MS: 2500, // the most the child waits for the saved-record speed before the grade default is used
  });

  const isPos = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
  const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

  function defaultWpm(gradeBand) {
    const key = typeof gradeBand === 'string' && Object.prototype.hasOwnProperty.call(PACE.DEFAULT_WPM, gradeBand) ? gradeBand : 'middle';
    return PACE.DEFAULT_WPM[key];
  }

  // How long (ms) the band stays on each line: words / wpm * 60000, kept within [MIN, MAX].
  function paceSchedule(lineWordCounts, wpm) {
    if (!Array.isArray(lineWordCounts)) return [];
    const rate = isPos(wpm) ? wpm : PACE.DEFAULT_WPM.middle;
    return lineWordCounts.map((n) => {
      const words = isPos(n) ? n : 0;
      const ms = Math.round((words / rate) * 60000);
      return Math.min(PACE.MAX_LINE_MS, Math.max(PACE.MIN_LINE_MS, ms));
    });
  }

  // Both sides of a screen compare within SCREEN_DIFF_RATIO of the recorded one.
  function sameScreen(base, now) {
    if (!base || !now || !isPos(base.w) || !isPos(base.h) || !isPos(now.w) || !isPos(now.h)) return false;
    return Math.abs(now.w - base.w) / base.w <= PACE.SCREEN_DIFF_RATIO && Math.abs(now.h - base.h) / base.h <= PACE.SCREEN_DIFF_RATIO;
  }

  // Starting speed: the child's own recorded speed on a similar screen, else the grade default.
  function paceWpm(paceBase, screenNow, gradeBand) {
    if (paceBase && typeof paceBase === 'object' && isPos(paceBase.wpm) && sameScreen(paceBase.screen, screenNow)) {
      const wpm = Math.round(paceBase.wpm * PACE.GAIN);
      if (wpm > 0) return { wpm, source: 'records' };
    }
    return { wpm: defaultWpm(gradeBand), source: 'default' };
  }

  // lines: [{top,left,width,height}] in viewport pixels (the band is position:fixed).
  // dwellsMs[i]: how long the band stays on lines[i]. Starts after PACE.LEAD_MS, removes itself after
  // the last line. stop() clears every timer and removes the element; calling it again does nothing.
  function startPaceBand(doc, lines, dwellsMs, opts) {
    const noop = { stop() {} };
    if (!doc || typeof doc.createElement !== 'function' || !doc.body || !Array.isArray(lines) || !lines.length) return noop;
    const dwells = Array.isArray(dwellsMs) ? dwellsMs : [];

    const band = doc.createElement('div');
    band.classList.add('pace-band');
    if (opts && opts.reduced) band.classList.add('pace-band-reduced'); // read.css: no move animation
    band.setAttribute('aria-hidden', 'true');
    band.style.position = 'fixed';
    band.style.pointerEvents = 'none';
    band.style.display = 'none';
    doc.body.appendChild(band);

    let timer = null;
    let stopped = false;

    function cleanup() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      band.remove();
    }

    function show(i) {
      const r = lines[i];
      if (r && isNum(r.top) && isNum(r.left) && isPos(r.width) && isPos(r.height)) {
        band.style.top = `${r.top}px`;
        band.style.left = `${r.left}px`;
        band.style.width = `${r.width}px`;
        band.style.height = `${r.height}px`;
        band.style.display = '';
      } else {
        band.style.display = 'none'; // a line without a usable rectangle gets no band, but keeps its time
      }
    }

    function step(i) {
      timer = null;
      if (stopped) return;
      if (i >= lines.length) { stopped = true; cleanup(); return; }
      show(i);
      const d = dwells[i];
      timer = setTimeout(() => step(i + 1), isPos(d) ? d : PACE.MIN_LINE_MS);
    }

    timer = setTimeout(() => step(0), PACE.LEAD_MS);

    return {
      stop() {
        if (stopped) return;
        stopped = true;
        cleanup();
      },
    };
  }

  // ---- helpers of the reading screen (read.js), pure --------------------------------------------
  const AIDS = Object.freeze(['none', 'chunks', 'pace', 'both']);

  // The role names GET /api/me gives staff (the director is 'admin'). An explicit allow-list: an unset
  // or unknown role (the page has not heard from /api/me yet) is not staff.
  const isStaffRole = (role) => role === 'teacher' || role === 'admin';

  // ?aid=none|chunks|pace|both for a staff session; a student session (isStaff not exactly true) never
  // reads the address, and an unknown or missing value is 'none'.
  function parseAid(search, isStaff) {
    if (isStaff !== true) return 'none';
    let raw = null;
    try { raw = new URLSearchParams(search == null ? '' : String(search)).get('aid'); } catch { raw = null; }
    return AIDS.includes(raw) ? raw : 'none';
  }

  // Resolves with the promise's value, or with `fallback` after `ms` (or when the promise rejects).
  // Never rejects; clears its timer when the promise wins; a later settle changes nothing.
  function withTimeout(promise, ms, fallback) {
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = (v) => {
        if (done) return;
        done = true;
        if (timer !== null) clearTimeout(timer);
        resolve(v);
      };
      timer = setTimeout(() => finish(fallback), ms);
      Promise.resolve(promise).then(finish, () => finish(fallback));
    });
  }

  // Word boxes {line,x,y,w,h} grouped by `line` (ascending). Boxes without a usable line or numbers
  // are ignored. The input is never changed.
  function groupBoxes(boxes) {
    const byLine = new Map();
    for (const b of Array.isArray(boxes) ? boxes : []) {
      if (!b || !Number.isInteger(b.line) || b.line < 0 || ![b.x, b.y, b.w, b.h].every(isNum)) continue;
      if (!byLine.has(b.line)) byLine.set(b.line, []);
      byLine.get(b.line).push(b);
    }
    return [...byLine.keys()].sort((a, b) => a - b).map((k) => byLine.get(k));
  }

  // One viewport rectangle per line: left = min x, top = min y, right = max x+w, bottom = max y+h.
  function lineRects(boxes) {
    return groupBoxes(boxes).map((line) => {
      const left = Math.min(...line.map((b) => b.x));
      const top = Math.min(...line.map((b) => b.y));
      const right = Math.max(...line.map((b) => b.x + b.w));
      const bottom = Math.max(...line.map((b) => b.y + b.h));
      return { top, left, width: right - left, height: bottom - top };
    });
  }

  // Words per line, in the same line order as lineRects (the input of paceSchedule).
  function lineWordCounts(boxes) {
    return groupBoxes(boxes).map((line) => line.length);
  }

  // The one teacher-only line on the 자리 잡기 screen; '' when no aid is on.
  // pace: { wpm, source: 'records'|'default' } (paceWpm), or null.
  function aidLine(aid, pace) {
    const speed = pace && isPos(pace.wpm) ? `${pace.wpm} 낱말/분 (${pace.source === 'records' ? '기록 기준' : '기본값'})` : '';
    if (aid === 'chunks') return '선생님: 읽기 도움 끊어 읽기 표시';
    if (aid === 'pace') return speed ? `선생님: 속도 띠 ${speed}` : '선생님: 속도 띠';
    if (aid === 'both') return speed ? `선생님: 표시와 띠 함께 · ${speed}` : '선생님: 표시와 띠 함께';
    return '';
  }

  const exported = { PACE, AIDS, paceSchedule, paceWpm, startPaceBand, withTimeout, parseAid, isStaffRole, lineRects, lineWordCounts, aidLine };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
