'use strict';
// Pure helpers for the teacher / director screens (children.html): list filters, paging, the
// "최근 측정" summary, the six session figures, trend figures, account and audit labels.
// No DOM here, so the rules are unit-tested (tests/teacher-view.test.js). Real names are never
// stored: a child is its code and initials, an account is its academy number or role.
(function (root) {
  const NO_GROUP = '';
  const ALL = null;
  const TZ = 'Asia/Seoul';

  // ---- measurement state ------------------------------------------------------------------
  // Same rule as metrics-view.js: failed (no reading), 참고용 (reliable === false, or legacy
  // line-level rows without the flag), legacy word-level figures, or reliable line-level figures.
  function sessionState(m) {
    if (!m || m.quality === 0 || m.wordsRead === 0) return 'failed';
    if (typeof m.reliable === 'boolean') return m.reliable ? 'reliable' : 'reference';
    return m.detail === 'line' ? 'reference' : 'legacy';
  }

  const lineNumbers = (lines) => (lines || []).map((l) => l + 1).join(' · ');

  // The six figures of a session card (reliable line-level only; null otherwise: 참고용 shows no numbers).
  function sessionStats(m) {
    if (sessionState(m) !== 'reliable') return null;
    const long = lineNumbers(m.longDwellLines);
    return [
      { label: '분당 읽은 어절 수', value: String(Math.round(m.wpm)), unit: '어절/분' },
      { label: '읽은 줄 / 전체 줄', value: `${m.linesRead} / ${m.totalLines}`, unit: '줄' },
      { label: '끝까지 읽음', value: m.completed ? '✓ 예' : '아니요', unit: '' },
      { label: '앞 줄로 되돌아간 횟수', value: String(m.regressions), unit: '회' },
      { label: '건너뛴 줄', value: String(m.skippedLines), unit: '줄' },
      { label: '오래 머문 줄', value: long || '없음', unit: long ? '번째 줄' : '' },
    ];
  }

  // "최근 측정" cell of the child table. sessions: the child's sessions (any order).
  // -> null (no session yet) | { startedAt, state, text }
  function latestSummary(sessions) {
    if (!sessions || sessions.length === 0) return null;
    const s = sessions.reduce((a, b) => (b.startedAt > a.startedAt || (b.startedAt === a.startedAt && b.id > a.id) ? b : a));
    const m = s.metrics;
    const state = sessionState(m);
    const done = m && m.completed ? '끝까지 읽음' : '일부만 읽음';
    let text;
    if (state === 'failed' || state === 'reference') text = '수치 없음 · 다시 측정해 보세요';
    else if (state === 'reliable') text = `분당 ${Math.round(m.wpm)}어절 · ${m.linesRead}/${m.totalLines}줄 · ${done}`;
    else text = `분당 ${Math.round(m.wpm)}어절 · ${done}`;
    return { startedAt: s.startedAt, state, text };
  }

  // ---- list: counts, group chips, filters, paging -----------------------------------------
  function childStats(children) {
    return { total: children.length, missing: children.filter((c) => !c.consentDate).length };
  }

  // [{ key, label, count }]: 전체 first, groups in Korean order, then 그룹 없음 (when any).
  function groupChips(children) {
    const counts = new Map();
    let none = 0;
    for (const c of children) {
      if (c.group) counts.set(c.group, (counts.get(c.group) || 0) + 1);
      else none += 1;
    }
    const groups = [...counts.keys()].sort((a, b) => a.localeCompare(b, 'ko'));
    return [
      { key: ALL, label: '전체', count: children.length },
      ...groups.map((g) => ({ key: g, label: g, count: counts.get(g) })),
      ...(none > 0 && groups.length > 0 ? [{ key: NO_GROUP, label: '그룹 없음', count: none }] : []),
    ];
  }

  // query: matches code or initials (case-insensitive); group: null = all, '' = no group;
  // onlyIds: a Set of child ids to keep (the "오래 측정 안 한 아이" tile), or null for all.
  function filterChildren(children, { query = '', group = ALL, missingOnly = false, onlyIds = null } = {}) {
    const q = query.trim().toLowerCase();
    return children.filter((c) => {
      if (onlyIds && !onlyIds.has(c.id)) return false;
      if (q && !c.code.toLowerCase().includes(q) && !c.initials.toLowerCase().includes(q)) return false;
      if (group === NO_GROUP && c.group) return false;
      if (group !== ALL && group !== NO_GROUP && c.group !== group) return false;
      return !(missingOnly && c.consentDate);
    });
  }

  // page is 0-based and clamped. -> { items, page, pages, from, to, total }
  function paginate(items, page, size) {
    const pages = Math.max(1, Math.ceil(items.length / size));
    const p = Math.min(Math.max(0, page | 0), pages - 1);
    const slice = items.slice(p * size, p * size + size);
    return { items: slice, page: p, pages, from: slice.length ? p * size + 1 : 0, to: p * size + slice.length, total: items.length };
  }

  const pageCaption = (pg, unit = '명') => (pg.total === 0 ? `0${unit}` : `${pg.total}${unit} 중 ${pg.from}–${pg.to}${unit} 표시`);

  // ---- list summary tiles -----------------------------------------------------------------
  // The list API gives each child's consent date but no measurement dates, so the page reads
  // every child's session list (GET /api/children/:id/sessions) and passes the newest startedAt
  // per child here. Days are Korean calendar days; a week starts on Monday 00:00 Korean time.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const KST_MS = 9 * 60 * 60 * 1000;
  const STALE_DAYS = 30;
  const kstDay = (ms) => Math.floor((ms + KST_MS) / DAY_MS); // days since 1970-01-01 (a Thursday)

  function weekStartKst(now) {
    const d = kstDay(now);
    return (d - ((d + 3) % 7)) * DAY_MS - KST_MS;
  }

  // Whole Korean calendar days between `ms` and `now` (0 = today).
  const daysAgo = (ms, now) => kstDay(now) - kstDay(ms);
  const agoLabel = (ms, now) => { const n = daysAgo(ms, now); return n <= 0 ? '오늘' : `${n}일 전`; };

  // Never measured, or the last measurement is more than 30 days old.
  const isStale = (lastAt, now, days = STALE_DAYS) => lastAt === null || lastAt === undefined || daysAgo(lastAt, now) > days;

  function lastMeasuredAt(sessions) {
    if (!sessions || sessions.length === 0) return null;
    return sessions.reduce((a, s) => Math.max(a, s.startedAt), -Infinity);
  }

  // "11월 23일(월)부터"
  function fmtWeekStart(ms) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, month: 'numeric', day: 'numeric' })
      .formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    const dow = '일월화수목금토'[new Date(ms + KST_MS).getUTCDay()];
    return `${parts.month}월 ${parts.day}일(${dow})부터`;
  }

  // lastBy: Map child id -> newest startedAt (null = no session). A child missing from the map is
  // still loading: the two date-based counts are then null ("…" on screen).
  // Children without a consent date are counted in needConsent only: they cannot be measured yet.
  function summaryTiles(children, lastBy, now) {
    const groups = new Set(children.filter((c) => c.group).map((c) => c.group));
    const needConsent = children.filter((c) => !c.consentDate).map((c) => c.id);
    const known = children.every((c) => lastBy.has(c.id));
    const weekStart = weekStartKst(now);
    const measured = known ? children.filter((c) => { const t = lastBy.get(c.id); return t !== null && t >= weekStart; }).length : null;
    const stale = known ? children.filter((c) => c.consentDate && isStale(lastBy.get(c.id), now)).map((c) => c.id) : null;
    return {
      total: children.length,
      groups: groups.size,
      noGroup: children.filter((c) => !c.group).length,
      weekStart,
      measuredThisWeek: measured,
      needConsent,
      stale,
    };
  }

  // ---- trend ------------------------------------------------------------------------------
  const isReliablePoint = (p) => (typeof p.reliable === 'boolean' ? p.reliable : p.detail !== 'line' && p.quality >= 0.6);

  // Average of the last `last` reliable points (참고용 never counts) and the latest 참고용 point.
  function trendStats(points, last = 5) {
    const reliable = points.filter(isReliablePoint).slice(-last);
    const refs = points.filter((p) => !isReliablePoint(p));
    const avg = reliable.length ? Math.round(reliable.reduce((a, p) => a + p.wpm, 0) / reliable.length) : null;
    return { avg, n: reliable.length, latestReference: refs.length ? refs[refs.length - 1] : null };
  }

  // Layout of the detail trend chart (oldest first). Reliable points get a y and are joined by one
  // line; 참고용 points keep their x slot with no value. The y range is a round range around the
  // reliable values (at most four steps); `base` is the first reliable value (the dashed line).
  function trendPlot(points, { width = 760, height = 180, left = 44, right = 28, top = 28, bottom = 30 } = {}) {
    const items = points.map((p) => ({ startedAt: p.startedAt, reliable: isReliablePoint(p), wpm: isReliablePoint(p) ? Math.round(p.wpm) : null }));
    const vals = items.filter((i) => i.reliable).map((i) => i.wpm);
    let lo = 0; let hi = 100; let step = 25;
    if (vals.length) {
      const min = Math.min(...vals); const max = Math.max(...vals);
      for (const s of [10, 20, 25, 50, 100, 200, 500]) {
        lo = Math.max(0, Math.floor((min - 5) / s) * s);
        hi = Math.ceil((max + 5) / s) * s;
        step = s;
        if ((hi - lo) / s <= 4) break;
      }
    }
    const n = items.length;
    const xAt = (k) => (n <= 1 ? (left + width - right) / 2 : left + (k * (width - left - right)) / (n - 1));
    const yAt = (v) => top + ((hi - v) / (hi - lo)) * (height - top - bottom);
    const ticks = [];
    for (let v = lo; v <= hi; v += step) ticks.push({ v, y: yAt(v) });
    items.forEach((it, k) => { it.x = xAt(k); it.y = it.reliable ? yAt(it.wpm) : null; });
    const rel = items.filter((i) => i.reliable);
    return {
      width, height, top, bottom, left, right, ticks, items,
      line: rel.map((i) => `${i.x},${i.y}`).join(' '),
      base: rel.length ? { v: rel[0].wpm, y: rel[0].y } : null,
      first: rel.length ? rel[0].wpm : null,
      last: rel.length ? rel[rel.length - 1].wpm : null,
      reliableCount: rel.length,
      referenceCount: items.length - rel.length,
    };
  }

  // ---- share links ------------------------------------------------------------------------
  function shareStatus(s, now) {
    if (s.revokedAt !== null && s.revokedAt !== undefined) return { key: 'revoked', label: '취소됨' };
    if (s.expiresAt <= now) return { key: 'expired', label: '만료됨' };
    return { key: 'active', label: '사용 중' };
  }

  // Shown in the table instead of the full link (the copy button copies the real one).
  const maskToken = (token) => `…/report.html?token=••••••${String(token).slice(-4)}`;

  // ---- accounts and audit -----------------------------------------------------------------
  // Accounts made by the academy sign-in have placeholder e-mails; show the academy number instead.
  function accountLabel(t) {
    if (!t) return '알 수 없음';
    const ext = t.externalId || '';
    if (ext.startsWith('director:')) return '원장';
    const m = /^teacher:(\d+)$/.exec(ext);
    if (m) return `선생님 (다힘 번호 ${m[1]})`;
    return t.email;
  }

  const ROLE_LABEL = { admin: '원장', teacher: '선생님' };

  const ACTION_LABEL = {
    'user.provision': '처음 들어옴 (계정 만듦)',
    'teacher.disable': '계정 비활성화',
    'teacher.enable': '계정 활성화',
    'child.delete': '아이 삭제',
    'child.reassign': '담당자 바꿈',
    'director.cross_write': '원장이 다른 담당 아이를 수정',
    'share.create': '보고서 링크 만들기',
    'share.revoke': '보고서 링크 취소',
    'invite.create': '선생님 초대',
    'invite.revoke': '초대 취소',
    'reset.create': '비밀번호 재설정 링크 만들기',
    'reset.use': '비밀번호 재설정',
    'director.field_export': '실측 자료 내려받음',
    'director.backup_download': '전체 백업 내려받음',
  };
  const actionLabel = (a) => ACTION_LABEL[a] || a;

  // Inclusive day range in Korean time; from/to are 'YYYY-MM-DD' or ''.
  const dayStart = (d) => Date.parse(`${d}T00:00:00+09:00`);
  function filterAudit(rows, { actor = '', action = '', from = '', to = '' } = {}) {
    const lo = from ? dayStart(from) : -Infinity;
    const hi = to ? dayStart(to) + 24 * 60 * 60 * 1000 : Infinity;
    return rows.filter((r) => (actor === '' || String(r.actorUserId) === actor)
      && (action === '' || r.action === action)
      && r.at >= lo && r.at < hi);
  }

  // Phones show the activity-log filters as one line ("11-01 ~ 11-28 · 누가 전체 · 종류 전체")
  // with a 바꾸기 button. actorText/actionText: the chosen options' labels ('' = 전체).
  function auditFilterSummary({ from = '', to = '' } = {}, { actorText = '', actionText = '' } = {}) {
    const md = (d) => d.slice(5);
    const period = from && to ? `${md(from)} ~ ${md(to)}` : from ? `${md(from)}부터` : to ? `${md(to)}까지` : '기간 전체';
    return [period, `누가 ${actorText || '전체'}`, `종류 ${actionText || '전체'}`].join(' · ');
  }

  // The detail trend chart's drawing size: phones (640px and narrower) get a narrower drawing so
  // its 12px labels stay readable when the SVG is scaled to the screen width.
  const PHONE_MAX_W = 640;
  const trendSize = (viewportW) => (Number(viewportW) <= PHONE_MAX_W ? { width: 360, height: 190 } : { width: 760, height: 180 });

  // "2026-11-28 11:02" / "2026-11-28" in Korean time, whatever the viewer's clock zone.
  function fmtKst(ms, withTime = true) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    return withTime ? `${day} ${parts.hour}:${parts.minute}` : day;
  }

  // ---- reading coach ----------------------------------------------------------------------
  // The "읽기 코치" panel on the child detail page (teachers and the director only). `coach` is the
  // answer of GET /api/children/:id/coach. Never a medical claim: the numbers are estimates and the
  // teacher decides. A training path is a link only when it is a path on the academy site (one
  // leading "/", no second "/" or "\\" and no blank or control characters, which browsers read as
  // another host); anything else is shown as plain text.
  const COACH_NOTE = '숫자는 추정이에요. 선생님이 아이를 보며 함께 판단해 주세요.';
  const PROGRESS_LABEL = {
    better: '나아지고 있어요',
    same: '비슷해요',
    worse: '조금 어려워졌어요',
    mixed: '부분마다 달라요',
    hold: '판단하기엔 기록이 부족해요',
  };
  const PART_NAME = [['speed', '속도'], ['regressions', '되돌아가기'], ['skips', '건너뜀']];
  const PART_WORD = { better: '나아짐', same: '비슷', worse: '어려워짐', hold: '판단 보류' };
  const ACADEMY_PATH = /^\/(?:[^\s\\/][^\s\\]*)?$/;
  const str = (v) => (typeof v === 'string' ? v : '');

  function coachTraining(t) {
    if (!t || typeof t !== 'object' || !str(t.name)) return null;
    return { name: t.name, href: typeof t.href === 'string' && ACADEMY_PATH.test(t.href) ? t.href : null };
  }

  // "속도 나아짐 · 되돌아가기 비슷 · 건너뜀 판단 보류": the numbers' words behind the overall tag.
  // Empty when `parts` is missing or odd; one unknown value reads as "판단 보류".
  function coachPartsLine(parts) {
    if (!parts || typeof parts !== 'object' || Array.isArray(parts)) return '';
    if (!PART_NAME.some(([key]) => Object.hasOwn(parts, key))) return '';
    return PART_NAME.map(([key, name]) => {
      const v = Object.hasOwn(parts, key) ? parts[key] : null;
      return `${name} ${Object.hasOwn(PART_WORD, v) ? PART_WORD[v] : PART_WORD.hold}`;
    }).join(' · ');
  }

  // ---- reading aids (읽기 도움): the chooser's address helper and the "읽기 도움 효과" lines --------
  // Teachers and the director only. The aid shown here is a comparison of the same child's recent
  // records with and without the aid (an estimate, not a cause), as GET .../coach's `aidEffect` says.
  // ---- director: 측정 현황 (field validation) ---------------------------------------------------
  // The summary is guidance only: nothing here says a threshold was or will be changed.
  const FIELD_ADVICE = {
    need_data: ['아직 자료가 부족해요 (관찰을 적은 믿을 만한 측정 10번·아이 3명이 필요해요)', 'muted'],
    keep: ['지금 자료(관찰 {n}번)로는 기준을 바꿀 이유가 없어요', 'muted'],
    raise: ['기준을 올리는 것을 검토해 주세요 (믿을 만하다고 나온 측정 중 관찰과 다른 것이 10%를 넘어요)', 'warn'],
    lower_check: ['기준을 내릴 수 있는지 실측 자료로 확인해 주세요 (참고용 중 관찰과 맞은 것이 절반을 넘어요)', 'info'],
  };
  const NO_DATA_YET = '아직 없음';
  const MOSTLY_REFERENCE = 0.8; // need_data with this share of 참고용: point at the setup first
  const MOSTLY_REFERENCE_HINT = ' 참고용이 대부분이라 자리·조명·거리부터 확인해 주세요.';
  const fnum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const fcount = (v) => (fnum(v) === null ? 0 : v);
  const fpct = (rate) => `${Math.round(rate * 100)}%`;

  // textOf: a code -> { reason } map (ISSUE_TEXT), passed in so the browser modules stay independent.
  function fieldGroup(g, textOf) {
    const x = g && typeof g === 'object' ? g : {};
    const checks = x.checks && typeof x.checks === 'object' ? x.checks : {};
    const r1 = x.rule1 && typeof x.rule1 === 'object' ? x.rule1 : {};
    const r2 = x.rule2 && typeof x.rule2 === 'object' ? x.rule2 : {};
    const sessions = fcount(x.sessions);
    const unrate = fnum(x.unreliableRate);
    const ratio = (n, hit, rate, lead, what) => (fcount(n) > 0 && fnum(rate) !== null
      ? `${lead} ${fcount(n)}번 중 ${what} ${fcount(hit)}번 (${fpct(rate)})` : `${lead} 중 관찰과 비교한 것: ${NO_DATA_YET}`);
    let checkLine = NO_DATA_YET;
    if (fcount(checks.n) > 0) {
      checkLine = `점검 ${checks.n}번`;
      if (fnum(checks.passRate) !== null) checkLine += ` · 합격 ${fpct(checks.passRate)}`;
      if (fnum(checks.medianVErrPx) !== null) checkLine += ` · 세로 오차 가운데값 약 ${Math.round(checks.medianVErrPx)} px`;
    }
    const issues = (Array.isArray(x.topIssues) ? x.topIssues : [])
      .filter((i) => i && typeof i === 'object' && str(i.code))
      .slice(0, 3)
      .map((i) => {
        const hit = Object.hasOwn(textOf, i.code) && textOf[i.code] && str(textOf[i.code].reason);
        const name = i.code === 'unknown' ? '이유 모름 (다시 분석하면 나와요)' : hit || i.code;
        return `${name} ${fcount(i.count)}번`;
      });
    const advice = Object.hasOwn(FIELD_ADVICE, x.advice) ? x.advice : 'need_data';
    const [template, adviceTone] = FIELD_ADVICE[advice];
    let adviceLabel = template.replace('{n}', String(fcount(r1.n)));
    if (advice === 'need_data' && unrate !== null && unrate >= MOSTLY_REFERENCE) adviceLabel += MOSTLY_REFERENCE_HINT;
    const unseen = fcount(x.unseenJumps);
    return {
      title: typeof x.bucket === 'string' && /^\d{1,5}×\d{1,5}$/.test(x.bucket) ? `화면 ${x.bucket}` : '화면 크기 모름',
      counts: `측정 ${sessions}번 · 아이 ${fcount(x.children)}명 · 읽기 도움 켠 측정 ${fcount(x.aided)}번`,
      unreliable: `측정 ${sessions}번 중 참고용 ${unrate === null ? 0 : Math.round(sessions * unrate)}번 (${fpct(unrate === null ? 0 : unrate)})`,
      issues: issues.join(' · '),
      checks: checkLine,
      observed: `관찰을 적은 측정 ${fcount(x.observed)}번`,
      rule1: ratio(r1.n, r1.disagree, r1.rate, '믿을 만한 측정', '관찰과 다른 것'),
      rule2: ratio(r2.n, r2.agree, r2.rate, '품질 때문에 참고용인 측정', '관찰과 맞은 것'),
      // Advisory only: the teacher said "없었어요" and the record has jumps (not in the rules).
      unseenJumps: unseen > 0 ? `선생님은 못 봤지만 기록에는 건너뜀·되돌아감이 있는 측정 ${unseen}번 (판정에 넣지 않아요)` : '',
      adviceLabel,
      adviceTone,
    };
  }

  function fieldView(summary, issueText = {}) {
    const s = summary && typeof summary === 'object' ? summary : {};
    const textOf = issueText && typeof issueText === 'object' ? issueText : {};
    const legacy = fcount(s.legacy);
    return {
      legacyNote: legacy > 0 ? `예전 방식 기록 ${legacy}건은 빼고 셌어요. "다시 분석"하면 들어와요.` : '',
      groups: (Array.isArray(s.groups) ? s.groups : []).map((g) => fieldGroup(g, textOf)),
    };
  }

  const AID_LABEL = { chunks: '끊어 읽기 표시', pace: '속도 띠', both: '표시와 띠 함께' };
  const AID_STATUS_LABEL = {
    better: '도움 없음보다 나아 보여요',
    same: '큰 차이가 없어요',
    worse: '도움 없음보다 어려워 보여요',
    mixed: '부분마다 달라요',
    hold: '판단하기엔 기록이 부족해요',
  };
  const AID_NEEDS_INTERLEAVE = '도움 없음과 번갈아 잰 기록이 필요해요';
  const AID_NOTE = '같은 아이의 같은 조건 기록을 비교한 추정이에요. 연습이나 순서의 영향일 수도 있으니 번갈아 측정해 보세요.';
  const AID_VALUES = ['chunks', 'pace', 'both'];

  // `href` with "&aid=<aid>" (or "?aid=" when it has no query yet). 'none', a missing or an unknown
  // value gives `href` back unchanged; an `aid=` already in `href` is replaced, never repeated.
  function withAid(href, aid) {
    const base = typeof href === 'string' ? href : '';
    if (!AID_VALUES.includes(aid)) return base;
    const hash = base.indexOf('#');
    const rest = hash < 0 ? base : base.slice(0, hash);
    const tail = hash < 0 ? '' : base.slice(hash);
    const q = rest.indexOf('?');
    const path = q < 0 ? rest : rest.slice(0, q);
    const kept = q < 0 ? [] : rest.slice(q + 1).split('&').filter((p) => p && p.split('=')[0] !== 'aid');
    kept.push(`aid=${aid}`);
    return `${path}?${kept.join('&')}${tail}`;
  }

  const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);

  // One line per aid kind the answer carries; odd items and unknown kinds are left out, an unknown
  // status reads as "기록이 부족해요".
  function aidLines(aidEffect) {
    if (!Array.isArray(aidEffect)) return [];
    return aidEffect
      .filter((e) => e && typeof e === 'object' && AID_VALUES.includes(e.aid))
      .map((e) => ({
        aid: e.aid,
        label: AID_LABEL[e.aid],
        // 'not_interleaved': the aided and plain records were not measured alternately, so there is no verdict.
        statusLabel: e.reason === 'not_interleaved' ? AID_NEEDS_INTERLEAVE
          : Object.hasOwn(AID_STATUS_LABEL, e.status) ? AID_STATUS_LABEL[e.status] : AID_STATUS_LABEL.hold,
        partsLine: coachPartsLine(e.parts),
        counts: `도움 있음 ${count(e.withN)}번 · 도움 없음 ${count(e.withoutN)}번 (최근 비교한 기록)`,
      }));
  }

  function coachView(coach) {
    const c = coach && typeof coach === 'object' ? coach : {};
    const notes = [COACH_NOTE];
    if (c.status !== 'ok') {
      // Aided sessions never feed the coach judgement, so say that plain records are what is missing.
      notes.push(Number.isInteger(c.aided) && c.aided > 0
        ? '도움 없이 측정한 기록이 더 필요해요. 읽기 도움을 켠 측정은 코치 판단에 쓰지 않아요.'
        : '측정이 더 필요해요.');
    }
    if (Number.isInteger(c.excluded) && c.excluded > 0) notes.push(`다른 화면 크기 기록 ${c.excluded}건은 비교에 쓰지 않았어요.`);
    const status = c.progress && typeof c.progress === 'object' ? c.progress.status : null;
    return {
      title: '읽기 코치',
      note: notes.join(' '),
      rows: (Array.isArray(c.findings) ? c.findings : [])
        .filter((f) => f && typeof f === 'object' && str(f.text))
        .map((f) => ({ text: f.text, evidence: str(f.evidence), training: coachTraining(f.training) })),
      progressLabel: Object.hasOwn(PROGRESS_LABEL, status) ? PROGRESS_LABEL[status] : PROGRESS_LABEL.hold,
      partsLine: coachPartsLine(c.progress && typeof c.progress === 'object' ? c.progress.parts : null),
      aidLines: aidLines(c.aidEffect),
      aidNote: AID_NOTE,
    };
  }

  const exported = {
    sessionState, sessionStats, latestSummary, childStats, groupChips, filterChildren, paginate, pageCaption,
    trendStats, shareStatus, maskToken, accountLabel, ROLE_LABEL, actionLabel, ACTION_LABEL, filterAudit, fmtKst, NO_GROUP,
    weekStartKst, daysAgo, agoLabel, isStale, lastMeasuredAt, fmtWeekStart, summaryTiles, trendPlot, STALE_DAYS,
    auditFilterSummary, trendSize, PHONE_MAX_W, coachView, withAid, fieldView,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.ReadingApp = Object.assign(root.ReadingApp || {}, exported);
})(typeof window !== 'undefined' ? window : undefined);
