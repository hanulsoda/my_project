'use strict';
// "Fill" layout: the passage fills the screen with the largest text and line spacing that fit, and
// is split into pages when it does not fit on one screen. Pure (Node-testable); the DOM side lives
// in read.js, which supplies the measuring.
//
// Why: webcam gaze error (~90-155 px) is larger than a normal line pitch (49-64 px); a larger pitch
// lets the same error confuse fewer lines. The analysis (server/line-metrics.js) also marks a
// session 참고용 when a line's expected gaze height comes within 0.75 pitch of the top or bottom
// screen edge (WebGazer pins estimates there), counting the child's gaze offset. So the text stays
// inside a SAFE ZONE (safeMargins): a top margin of max(80 px, 12% of the height) and a bottom
// margin of max(140 px, 25% of the height); the 다음 / 다 읽었어요 button sits inside the bottom
// margin. Every line centre also stays at least EDGE_PITCH (1) pitch (+ edgeSlackPx) inside the
// viewport, and with planReading 0.75 pitch + a share of the expected gaze error (edgeErrPx).
// Large screens (first real session, 1912x914: one page of 7 lines, pitch 84, lines 1660 px wide,
// 참고용): planReading asks for a pitch of about the gaze error, a centred column of at most
// TUNE.COLUMN_MAX_PX and the gaze-offset edge margin, at the cost of more pages.
//
// API
//   safeMargins(viewportH) -> { top, bottom } in px (the fill-mode safe zone).
//   planFill({ measure, viewportW, viewportH, bottomReserve, right, minPx, maxPx, minLH, maxLH,
//              minPitchPx, topMarginPx, bottomMarginPx, edgeSlackPx, edgeErrPx, edgeErrBottomPx,
//              minViewportW })
//     measure(fontPx, lineHeight) -> word boxes [{x, y, w, h, line}] of the WHOLE passage laid out
//       in one column at that size (word-spacing included), in reading order with 0-based `line`
//       (layout.js groupLines). x is in viewport coordinates, y relative to the text element's top.
//     viewportW/viewportH: window.innerWidth/innerHeight. bottomReserve: px at the bottom kept free
//       for the 다음 / 다 읽었어요 button (word boxes stay above it). right: largest allowed x + w.
//     minPx: smallest font allowed (FLOOR_PX by grade band); maxPx (96), minLH (1.6), maxLH (2.6).
//     topMarginPx / bottomMarginPx (default 0): word boxes stay at least this far from the top /
//       bottom edge (read.js passes safeMargins). edgeSlackPx (default 0): extra line-centre margin.
//     edgeErrPx (default 0): line centres also stay EDGE_LINE_PITCH (0.75) pitch + edgeErrPx below
//       the top edge (the analysis' lines-at-screen-edge rule for a gaze offset of about edgeErrPx);
//       edgeErrBottomPx (default edgeErrPx): the same above the bottom edge.
//     minViewportW (default 0): narrower viewports are refused ('too-narrow'; MIN_VIEWPORT_W).
//     minPitchPx (default 0): smallest line pitch (fontPx x lineHeight) accepted. A passage that fits
//       on one screen only below this pitch is split into pages instead (planReading asks for at
//       least PITCH_GAIN x the passage's own pitch, so fill never separates lines less than before).
//   Returns { ok: true, fontPx, lineHeight, top, pages: [{ firstWord, endWord, firstLine, endLine }] }
//     (endWord/endLine exclusive; `top` = viewport y at which the text element's top goes, the same
//     for every page) — one page when the passage fits at some font >= minPx, else the fewest pages
//     of whole, contiguous lines (balanced: line counts differ by at most one), then the largest
//     font and line height at which every page fits. Font is maximised first, then line height.
//     Every page of a multi-page plan holds at least MIN_LINES_PER_PAGE (4) lines.
//   or { ok: false, reason: 'too-narrow' | 'word-too-wide' | 'too-small' } when the viewport is too
//     narrow, a word is wider than the column, or not even MIN_LINES_PER_PAGE lines per page fit at
//     minPx (read.js then shows the existing "화면이 작아…" message).
//   Deterministic: the same measure gives the same plan.
//   balancedPages(nLines, nPages) -> [[firstLine, endLine), ...]
//
//   fillColumn(viewportW, tune = TUNE) -> { left, width, right }: the text column. Side margins of
//     max(24 px, 4%), at most tune.COLUMN_MAX_PX wide, centred (shorter lines: fewer words per line
//     and a smaller eye/head excursion per line); tune null: full width (the previous column).
//   planReading({ measureFor, viewportW, viewportH, bottomReserve, gradeBand, passagePitchPx,
//                 errPx, tune })
//     The plan read.js uses; every tuning number is in TUNE below (tune: overrides, for
//     simulations). measureFor(column) returns a planFill `measure` for the text laid out in that
//     column ({left, width, right}); the plan says which column it used (plan.column) and the text
//     must be shown in it. errPx (default TUNE.ERR_PX = 130) is the expected webcam gaze error.
//     Rules: on screens at least TUNE.ERR_MIN_VIEWPORT_W wide the line pitch should reach
//     TUNE.PITCH_ERR_GAIN x errPx; on every screen the line centres keep the gaze-offset edge
//     margin (EDGE_ERR_GAIN / EDGE_ERR_GAIN_BOTTOM x errPx); line height may go up to TUNE.MAX_LH;
//     more pages are accepted for that, never fewer than MIN_LINES_PER_PAGE lines a page and always
//     inside the safe zone. When the target pitch cannot be met it falls back, in order, to: the
//     largest pitch on a TUNE.PITCH_STEP_PX grid down to the passage's PITCH_GAIN pitch that fits
//     with the edge margin ('best'); that base pitch without the edge margin ('base'); the previous
//     rule exactly — full-width column, line height up to MAX_LH ('legacy') — so a screen that
//     worked before still works. Refused only when that refuses too.
//     Returns planFill's result plus `column` and `debug` (kept in the page, never uploaded):
//     { stage: 'target' | 'best' | 'base' | 'legacy', errPx, targetPitchPx, basePitchPx, pitchPx,
//       pitchMet, edgeErrPx, edgeErrBottomPx, columnLeft, columnWidth, pages, linesPerPage, fontPx,
//       lineHeight, top }.
(function (root) {
  const MAX_FONT_PX = 96;
  const MIN_LH = 1.6;
  const MAX_LH = 2.6;
  const LH_STEP = 0.05;
  const WORD_SPACING_EM = 0.5;
  const EDGE_PITCH = 1;
  // Safe zone: a hypothesis from the 154 px accuracy check (error smallest at the top, largest,
  // up to 350 px, at the bottom-left); tune with the 정확도 점검 results.
  const SAFE_TOP_RATIO = 0.12;
  const SAFE_TOP_MIN_PX = 80;
  const SAFE_BOTTOM_RATIO = 0.25;
  const SAFE_BOTTOM_MIN_PX = 140;
  // Narrower screens (phones in portrait) wrap Korean text into ragged 1-3 word lines with little
  // horizontal sweep: in the synthetic check (seeds 7000-7099) 390x844 was reliable in only 0-69%
  // of sessions even without a gaze offset, while 600x960 and wider reached 92-100%.
  const MIN_VIEWPORT_W = 600;
  const MAX_PAGES = 50;
  const FLOOR_PX = { elementary: 24, middle: 24, high: 20 };
  const PITCH_GAIN = 1.25;
  const MIN_LINES_PER_PAGE = 4;
  const EDGE_LINE_PITCH = 0.75; // = server/line-metrics.js EDGE_LINE_PITCH

  // Tuning for planReading, in one place (chosen with the deterministic layout simulation, see
  // docs/accuracy-protocol.md section 7; to be confirmed on real sessions).
  const TUNE = Object.freeze({
    ERR_PX: 130, // expected webcam gaze error (the 정확도 점검 measured 90-155 px); read.js ?errPx= overrides
    PITCH_ERR_GAIN: 1.0, // target line pitch = PITCH_ERR_GAIN x errPx (1.2 tried: more pages, no gain) ...
    ERR_MIN_VIEWPORT_W: 900, // ... on screens at least this wide
    EDGE_ERR_GAIN: 1.05, // line centres stay 0.75 pitch + EDGE_ERR_GAIN x errPx below the top edge ...
    EDGE_ERR_GAIN_BOTTOM: 1.4, // ... and 0.75 pitch + EDGE_ERR_GAIN_BOTTOM x errPx above the bottom edge
    COLUMN_MAX_PX: 1300, // widest text column (centred) on wide screens
    MAX_LH: 3.2, // largest line height planReading may use (pitch from spacing, not only from font)
    PITCH_STEP_PX: 2, // grid of the fallback search for the best feasible pitch
  });

  function safeMargins(viewportH) {
    return {
      top: Math.round(Math.max(SAFE_TOP_MIN_PX, SAFE_TOP_RATIO * viewportH)),
      bottom: Math.round(Math.max(SAFE_BOTTOM_MIN_PX, SAFE_BOTTOM_RATIO * viewportH)),
    };
  }

  function balancedPages(nLines, nPages) {
    const out = [];
    const base = Math.floor(nLines / nPages);
    const extra = nLines % nPages;
    let a = 0;
    for (let p = 0; p < nPages; p++) {
      const n = base + (p < extra ? 1 : 0);
      out.push([a, a + n]);
      a += n;
    }
    return out;
  }

  // Per-line geometry of a measured layout.
  function linesOf(boxes) {
    const lines = [];
    for (const b of boxes) {
      let ln = lines[b.line];
      if (!ln) { ln = { top: Infinity, bottom: -Infinity, sum: 0, n: 0, firstWord: Infinity, endWord: -Infinity }; lines[b.line] = ln; }
      ln.top = Math.min(ln.top, b.y);
      ln.bottom = Math.max(ln.bottom, b.y + b.h);
      ln.sum += b.y + b.h / 2;
      ln.n++;
      ln.firstWord = Math.min(ln.firstWord, b.i ?? Infinity);
      ln.endWord = Math.max(ln.endWord, (b.i ?? -Infinity) + 1);
    }
    return lines.map((ln) => ({ ...ln, centre: ln.sum / ln.n }));
  }

  // Tries one (font, line height, page count). Returns a plan or a failure reason.
  function tryLayout(o, fontPx, lineHeight, nPages) {
    const boxes = o.measure(fontPx, lineHeight);
    if (!boxes.length) return { ok: false, reason: 'too-small' };
    if (boxes.some((b) => b.x < 0 || b.x + b.w > o.right + 0.5)) return { ok: false, reason: 'word-too-wide' };
    const withIdx = boxes.map((b, k) => ({ ...b, i: k }));
    const lines = linesOf(withIdx);
    if (lines.length < nPages) return { ok: false, reason: 'too-small' };
    // The per-page analysis needs a few lines on every page (one-line pages carry no vertical structure).
    if (nPages > 1 && Math.floor(lines.length / nPages) < MIN_LINES_PER_PAGE) return { ok: false, reason: 'too-small' };
    const pitch = fontPx * lineHeight;
    const marginTop = Math.max(EDGE_PITCH * pitch + o.edgeSlackPx, EDGE_LINE_PITCH * pitch + o.edgeErrPx);
    const marginBottom = Math.max(EDGE_PITCH * pitch + o.edgeSlackPx, EDGE_LINE_PITCH * pitch + (o.edgeErrBottomPx ?? o.edgeErrPx));
    const H = o.viewportH;
    const bottomFree = Math.max(o.bottomReserve, o.bottomMarginPx);
    const ranges = balancedPages(lines.length, nPages);
    // For each page rendered alone its first line sits where line 0 sits: shift = centre[a] - centre[0].
    const bounds = ranges.map(([a, b]) => {
      const shift = lines[a].centre - lines[0].centre;
      const lo = Math.max(marginTop - (lines[a].centre - shift), o.topMarginPx - (lines[a].top - shift));
      const hi = Math.min(H - marginBottom - (lines[b - 1].centre - shift), H - bottomFree - (lines[b - 1].bottom - shift));
      return { lo, hi };
    });
    // One `top` for all pages: centred for the fullest page, then checked on every page.
    const fullest = bounds[0]; // balanced: the first page has the most lines
    if (fullest.lo > fullest.hi) return { ok: false, reason: 'too-small' };
    const top = Math.round((fullest.lo + fullest.hi) / 2);
    if (!bounds.every((bd) => top >= bd.lo - 1e-9 && top <= bd.hi + 1e-9)) return { ok: false, reason: 'too-small' };
    const pages = ranges.map(([a, b]) => ({
      firstWord: lines[a].firstWord, endWord: lines[b - 1].endWord, firstLine: a, endLine: b,
    }));
    return { ok: true, fontPx, lineHeight, top, pages };
  }

  // Largest value in the ascending list `vals` for which test(v) succeeds, assuming success is
  // (nearly) monotone; the returned plan is always one that was tested and fits.
  function largest(vals, test) {
    let lo = 0;
    let hi = vals.length - 1;
    let best = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = test(vals[mid]);
      if (r.ok) { best = r; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  }

  const round2 = (v) => Math.round(v * 100) / 100;
  const range = (a, b, step = 1) => {
    const out = [];
    for (let k = 0; a + k * step <= b + 1e-9; k++) out.push(Math.round((a + k * step) * 100) / 100);
    return out;
  };

  function planFill(opts) {
    const o = {
      maxPx: MAX_FONT_PX, minLH: MIN_LH, maxLH: MAX_LH, bottomReserve: 0, right: opts.viewportW, minPitchPx: 0, edgeSlackPx: 0, edgeErrPx: 0, topMarginPx: 0, bottomMarginPx: 0, minViewportW: 0, ...opts,
    };
    if (!(o.viewportW >= o.minViewportW)) return { ok: false, reason: 'too-narrow' };
    // Smallest line height (on the LH_STEP grid) giving at least minPitchPx at this font.
    const lhFor = (px) => Math.max(o.minLH, Math.ceil((o.minPitchPx / px - 1e-9) / LH_STEP) * LH_STEP);
    const minPx = Math.min(o.minPx, o.maxPx);
    const fonts = range(minPx, o.maxPx).filter((px) => lhFor(px) <= o.maxLH + 1e-9);
    if (fonts.length === 0) return { ok: false, reason: 'too-small' };
    const best = (nPages) => {
      const f = largest(fonts, (px) => tryLayout(o, px, round2(lhFor(px)), nPages));
      if (!f) return null;
      const lhs = range(f.lineHeight, o.maxLH, LH_STEP);
      return largest(lhs, (lh) => tryLayout(o, f.fontPx, lh, nPages)) || f;
    };

    const one = best(1);
    if (one) return one;
    // Fewest pages at the smallest usable font, then the largest font and spacing for that count.
    const fewest = (n) => tryLayout(o, fonts[0], round2(lhFor(fonts[0])), n);
    if (fewest(1).reason === 'word-too-wide') return { ok: false, reason: 'word-too-wide' };
    for (let n = 2; n <= MAX_PAGES; n++) {
      if (fewest(n).ok) return best(n);
    }
    return { ok: false, reason: 'too-small' };
  }

  const sideMargin = (viewportW) => Math.max(24, Math.round(0.04 * viewportW));

  // The text column: side margins of max(24 px, 4%), at most maxWidth wide, centred.
  function fillColumn(viewportW, tune = TUNE) {
    const maxWidth = tune && Number.isFinite(tune.COLUMN_MAX_PX) ? tune.COLUMN_MAX_PX : Infinity;
    const width = Math.max(0, Math.min(viewportW - 2 * sideMargin(viewportW), maxWidth));
    const left = Math.round((viewportW - width) / 2);
    return { left, width, right: left + width };
  }

  function planReading(opts) {
    const { viewportW, viewportH, bottomReserve = 0, gradeBand, passagePitchPx } = opts;
    const T = { ...TUNE, ...(opts.tune || {}) };
    const errPx = Number.isFinite(opts.errPx) && opts.errPx >= 0 ? opts.errPx : T.ERR_PX;
    const sm = safeMargins(viewportH);
    // measureFor(column) lays the text out in that column; each (column, font, line height) is
    // measured once (the stages below ask for the same sizes again).
    const memo = new Map();
    const measureIn = (col) => {
      const m = opts.measureFor(col);
      return (px, lh) => {
        const key = `${col.left}|${col.width}|${px}|${lh}`;
        if (!memo.has(key)) memo.set(key, m(px, lh));
        return memo.get(key);
      };
    };
    const common = (col, measure) => ({
      measure, viewportW, viewportH, bottomReserve, right: col.right, maxLH: T.MAX_LH,
      minPx: FLOOR_PX[gradeBand] || FLOOR_PX.elementary,
      topMarginPx: sm.top, bottomMarginPx: sm.bottom, minViewportW: MIN_VIEWPORT_W,
    });
    const basePitchPx = round2(PITCH_GAIN * (Number(passagePitchPx) || 0));
    const targetPitchPx = viewportW >= T.ERR_MIN_VIEWPORT_W ? Math.max(basePitchPx, round2(T.PITCH_ERR_GAIN * errPx)) : basePitchPx;
    const edgeErrPx = round2(T.EDGE_ERR_GAIN * errPx);
    const edgeErrBottomPx = round2(T.EDGE_ERR_GAIN_BOTTOM * errPx);

    let col = fillColumn(viewportW, T);
    const c = common(col, measureIn(col));
    const withEdge = (minPitchPx) => planFill({ ...c, minPitchPx, edgeErrPx, edgeErrBottomPx });
    const tooSmall = (p) => !p.ok && p.reason === 'too-small';
    let stage = 'target';
    let plan = withEdge(targetPitchPx);
    if (tooSmall(plan)) {
      // Largest feasible pitch on the grid from the target down to the base (feasibility is not
      // monotone in the pitch: whole lines must split into pages of MIN_LINES_PER_PAGE or more).
      stage = 'best';
      const grid = [];
      for (let v = targetPitchPx - T.PITCH_STEP_PX; v > basePitchPx + 1e-9; v -= T.PITCH_STEP_PX) grid.push(round2(v));
      if (targetPitchPx > basePitchPx + 1e-9) grid.push(basePitchPx);
      for (const v of grid) {
        plan = withEdge(v);
        if (!tooSmall(plan)) break;
      }
    }
    if (tooSmall(plan)) {
      stage = 'base'; // without the gaze-offset edge margin
      plan = planFill({ ...c, minPitchPx: basePitchPx });
      if (tooSmall(plan) && T.MAX_LH !== MAX_LH) plan = planFill({ ...c, minPitchPx: basePitchPx, maxLH: MAX_LH });
    }
    if (tooSmall(plan)) {
      // The previous rule exactly (full-width column, line height up to MAX_LH): what fitted
      // before still fits.
      stage = 'legacy';
      col = fillColumn(viewportW, null);
      plan = planFill({ ...common(col, measureIn(col)), minPitchPx: basePitchPx, maxLH: MAX_LH });
    }
    if (!plan.ok) return plan;
    const pitchPx = round2(plan.fontPx * plan.lineHeight);
    const edge = stage === 'target' || stage === 'best';
    plan.column = col;
    plan.debug = {
      stage, errPx, targetPitchPx, basePitchPx, pitchPx, pitchMet: pitchPx >= targetPitchPx - 1e-6,
      edgeErrPx: edge ? edgeErrPx : 0, edgeErrBottomPx: edge ? edgeErrBottomPx : 0,
      columnLeft: col.left, columnWidth: col.width,
      pages: plan.pages.length, linesPerPage: plan.pages.map((pg) => pg.endLine - pg.firstLine),
      fontPx: plan.fontPx, lineHeight: plan.lineHeight, top: plan.top,
    };
    return plan;
  }

  const exported = {
    planFill,
    planReading,
    fillColumn,
    balancedPages,
    safeMargins,
    FILL: {
      MAX_FONT_PX, MIN_LH, MAX_LH, WORD_SPACING_EM, EDGE_PITCH, EDGE_LINE_PITCH, MAX_PAGES, FLOOR_PX, PITCH_GAIN, MIN_LINES_PER_PAGE,
      SAFE_TOP_RATIO, SAFE_TOP_MIN_PX, SAFE_BOTTOM_RATIO, SAFE_BOTTOM_MIN_PX, MIN_VIEWPORT_W, TUNE,
    },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
