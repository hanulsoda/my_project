'use strict';
// What to show for one session's metrics. Pure (no DOM) so the "참고용" rule is testable:
// reference-only or failed measurements never present figures as if they were reliable.
//
// Current metrics are line-level (server/line-metrics.js): detail is always 'line' and
// `reliable === false` means 참고용. Legacy stored metrics have no `reliable`; for them
// detail === 'line' still means 참고용, and word-level ones keep their old cards.
(function (root) {
  const FAILED_BANNER = '측정이 제대로 되지 않았어요. 다시 측정해 주세요.';
  const NO_FIGURE = '—';
  const NO_FIGURE_CAPTION = '참고 수치 없음';

  const isFailed = (m) => m.quality === 0 || m.wordsRead === 0;
  const isReferenceOnly = (m) => (typeof m.reliable === 'boolean' ? !m.reliable : m.detail === 'line');
  const isLineFormat = (m) => typeof m.reliable === 'boolean';
  const lineNumbers = (lines) => (lines || []).map((l) => l + 1).join(', ');

  // -> { referenceOnly, banner, cards: [{label, value, caption?}] }
  function reportDisplay(m) {
    const referenceOnly = isReferenceOnly(m) || isFailed(m);
    if (isFailed(m)) return { referenceOnly, banner: FAILED_BANNER, cards: [] };
    if (isReferenceOnly(m)) {
      return {
        referenceOnly,
        banner: null,
        cards: [
          { label: '분당 읽은 어절 수 (WPM)', value: NO_FIGURE, caption: NO_FIGURE_CAPTION },
          { label: '끝까지 읽음', value: '판단 불가' },
          { label: '되돌아 읽은 횟수', value: NO_FIGURE },
          // skipped lines depend on the line assignment just as much: not shown either
          { label: '건너뛴 줄', value: NO_FIGURE },
        ],
      };
    }
    if (isLineFormat(m)) {
      const long = lineNumbers(m.longDwellLines);
      return {
        referenceOnly,
        banner: null,
        cards: [
          { label: '분당 읽은 어절 수 (WPM)', value: Math.round(m.wpm) },
          { label: '읽은 시간', value: `${Math.round(m.durationSec)}초` },
          { label: '읽은 줄 수 / 전체 줄 수', value: `${m.linesRead} / ${m.totalLines}` },
          { label: '끝까지 읽음', value: m.completed ? '예' : '일부만 읽음' },
          { label: '앞 줄로 되돌아간 횟수', value: m.regressions },
          { label: '건너뛴 줄', value: m.skippedLines },
          { label: '오래 머문 줄', value: long ? `${long}번째 줄` : '없음' },
        ],
      };
    }
    return {
      referenceOnly,
      banner: null,
      cards: [
        { label: '분당 읽은 어절 수 (WPM)', value: Math.round(m.wpm) },
        { label: '읽은 시간', value: `${Math.round(m.durationSec)}초` },
        { label: '읽은 어절 수', value: m.wordsRead },
        { label: '끝까지 읽음', value: m.completed ? '예' : '일부만 읽음' },
        { label: '되돌아 읽은 횟수', value: m.regressions },
        { label: '건너뛴 줄', value: m.skippedLines },
      ],
    };
  }

  // One line for the teacher's session list. -> { badge, text }
  function sessionSummary(m) {
    const q = `품질 ${m.quality.toFixed(2)}`;
    if (isFailed(m)) return { badge: true, text: `측정이 제대로 되지 않았어요 · ${q}` };
    if (isReferenceOnly(m)) return { badge: true, text: `${NO_FIGURE_CAPTION} · ${q}` };
    const done = m.completed ? '끝까지 읽음' : '일부만 읽음';
    if (!isLineFormat(m)) return { badge: false, text: `${Math.round(m.wpm)} WPM · ${done} · ${q}` };
    const long = lineNumbers(m.longDwellLines);
    const parts = [
      `${Math.round(m.wpm)} WPM`,
      `읽은 줄 ${m.linesRead}/${m.totalLines}`,
      done,
      `앞 줄로 되돌아감 ${m.regressions}회`,
      `건너뛴 줄 ${m.skippedLines}`,
      long ? `오래 머문 줄 ${long}` : null,
      q,
    ];
    return { badge: false, text: parts.filter(Boolean).join(' · ') };
  }

  // Reading aids on the parent report. A pace band (pace / both) sets the speed, so no speed figure
  // is shown for it (the server sends wpm null); any aided record is kept apart from plain ones.
  const isAided = (aid) => aid === 'chunks' || aid === 'pace' || aid === 'both';
  const isPaced = (aid) => aid === 'pace' || aid === 'both';
  const PACED_NOTE = '띠가 읽는 속도를 정하므로 읽기 속도는 표시하지 않고, 속도 추이에도 넣지 않습니다.';
  const AID_NOTE = {
    chunks: '끊어 읽기 표시(/)를 켜고 읽었습니다. 도움 없이 읽은 기록과 조건이 달라 속도 추이에는 넣지 않습니다.',
    pace: `속도 띠를 켜고 읽었습니다. ${PACED_NOTE}`,
    both: `끊어 읽기 표시(/)와 속도 띠를 켜고 읽었습니다. ${PACED_NOTE}`,
  };
  // The paragraph under "읽기 도움을 켜고 읽은 기록입니다", or null for a plain session.
  const aidNote = (aid) => (isAided(aid) ? AID_NOTE[aid] : null);

  // Parent report (design D4): stat tiles for a reliable line-level session. `previousWpm` is the
  // latest earlier reliable WPM (null: this is the first record). Each tile has an `area` so the
  // page can lay them out differently on a phone and on A4. Null when the session has no tiles of
  // this kind (참고용, failed, legacy word-level).
  function wpmTile(m, previousWpm, aid, otherPassage) {
    const label = '분당 읽은 어절 수';
    if (isPaced(aid)) return { area: 'wpm', label, value: NO_FIGURE, caption: '속도 띠를 켜서 표시하지 않습니다' };
    let caption = '읽기 도움을 켠 기록';
    // `previousWpm` is a reference-passage speed: it is not set beside a record of another passage.
    if (!isAided(aid) && otherPassage) caption = '기준 지문이 아닌 글';
    else if (!isAided(aid)) caption = previousWpm === null || previousWpm === undefined ? '첫 번째 측정' : `지난 측정 ${Math.round(previousWpm)}`;
    return { area: 'wpm', label, value: Math.round(m.wpm), unit: '어절/분', caption };
  }

  function reportTiles(m, previousWpm, aid = 'none', otherPassage = false) {
    if (!isLineFormat(m) || isReferenceOnly(m) || isFailed(m)) return null;
    return [
      wpmTile(m, previousWpm, aid, otherPassage),
      { area: 'done', label: '끝까지 읽음', value: m.completed ? '예' : '아니요',
        caption: m.completed ? '마지막 줄까지 읽음' : '마지막 줄까지 읽지 않음' },
      { area: 'lines', label: '읽은 줄 수 / 전체 줄 수', value: `${m.linesRead} / ${m.totalLines}`, unit: '줄',
        caption: m.linesRead >= m.totalLines ? '모든 줄에 시선이 닿았습니다' : `${m.totalLines - m.linesRead}줄에는 시선이 닿지 않았습니다` },
      { area: 'reg', label: '앞 줄로 되돌아간 횟수', value: m.regressions, unit: '회', caption: '앞 줄을 다시 본 횟수' },
      { area: 'skip', label: '건너뛴 줄 수', value: m.skippedLines, unit: '줄', caption: '시선이 닿지 않은 줄' },
    ];
  }

  // "한눈에 보기" sentence for the same sessions as reportTiles.
  function glanceSentence(m, isFirst, aid = 'none') {
    const counts = `앞 줄로 되돌아간 횟수는 ${m.regressions}번, 건너뛴 줄은 ${m.skippedLines}줄이었습니다.`;
    if (isPaced(aid)) {
      const readOnly = m.completed ? `전체 ${m.totalLines}줄을 끝까지 읽었습니다.` : `전체 ${m.totalLines}줄 중 ${m.linesRead}줄을 읽었습니다.`;
      return `읽기 도움을 켜고 ${readOnly} ${counts}`;
    }
    const read = m.completed ? `전체 ${m.totalLines}줄을 끝까지 읽었고` : `전체 ${m.totalLines}줄 중 ${m.linesRead}줄을 읽었고`;
    const speed = `1분에 약 ${Math.round(m.wpm)}어절을 읽었습니다.`;
    if (isAided(aid)) return `읽기 도움을 켜고 ${read}, ${speed} ${counts}`;
    if (isFirst) return `첫 번째 측정에서 ${read}, ${speed} 다음 측정부터 변화를 비교해 볼 수 있습니다.`;
    return `이번에는 ${read}, ${speed} ${counts}`;
  }

  // Line map rows (1-based numbers; `long` marks a long-dwell line). Empty when unknown.
  function lineMap(m) {
    const n = Number.isInteger(m.totalLines) ? m.totalLines : 0;
    const long = new Set(m.longDwellLines || []);
    return Array.from({ length: n }, (_, l) => ({ line: l + 1, long: long.has(l) }));
  }

  function longDwellSentence(m) {
    const lines = (m.longDwellLines || []).map((l) => `${l + 1}번째`);
    return lines.length
      ? `시선이 다른 줄보다 오래 머문 줄은 ${lines.join(', ')} 줄입니다.`
      : '다른 줄보다 특별히 오래 머문 줄은 없었습니다.';
  }

  // Printing (report.html): the printable box of an A4 page with the 12.7mm @page margin, in CSS px.
  // A report taller than one page is shrunk to fit. fitsAt(zoom) lays it out at that zoom and says
  // whether it is one page (the height of a report that does not fit includes the gap before the next
  // page, so the zoom is tried, not computed). Below 80% the text would be too small: 1 (two pages).
  const PRINT_PAGE = { w: 698, h: 1026 };
  const printFit = (fitsAt) => [1, 0.95, 0.9, 0.85, 0.8].find(fitsAt) || 1;

  const exported = { reportDisplay, sessionSummary, reportTiles, glanceSentence, lineMap, longDwellSentence, aidNote, PRINT_PAGE, printFit };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
