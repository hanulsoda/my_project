'use strict';
// Teacher / director screens (design D2 v2, "다힘 스킨"): child list with the four summary tiles,
// child detail (trend + records on the left, share links on the right), and for the director the
// account list and the activity log. Views are chosen by the address hash: "" list,
// "#child/<id>[/trend|/share]", "#teachers", "#audit", "#field". The site header comes from site-header.js.
// All server data reaches the page through h()/textContent, never as HTML.
(function () {
  const {
    api, h, copyText, sessionSummary, GRADE_LABEL, icon, siteHeader,
    sessionState, sessionStats, latestSummary, groupChips, filterChildren, paginate, pageCaption,
    shareStatus, maskToken, accountLabel, ROLE_LABEL, actionLabel, ACTION_LABEL, filterAudit, fmtKst,
    summaryTiles, lastMeasuredAt, fmtWeekStart, agoLabel, isStale, trendPlot, auditFilterSummary, trendSize, PHONE_MAX_W, screenSize,
    calibrationSummary, CALIB, coachView, withAid, fieldView, ISSUE_TEXT, issueText, buildObservationControl, canObserve,
  } = window.ReadingApp;
  const { createSessionsStore, trackLastMeasured } = window.ReadingApp.sessionsStore;
  const $ = (id) => document.getElementById(id);
  const KIND_LABEL = { reference: '기준 지문', new: '새 지문' };
  const PAGE_SIZE = 20;
  const AUDIT_PAGE = 20;
  const RECORDS_FIRST = 3;
  const SUB = {
    list: '아이가 글을 읽는 동안 눈이 어디를 따라가는지 기록해요. 선별 지표이며 진단이 아니에요.',
    teachers: '아이가 글을 읽는 동안 눈이 어디를 따라가는지 기록해요. 선별 지표이며 진단이 아니에요.',
    audit: '최근 활동을 500건까지 보여요. 시각은 한국 표준시예요.',
    field: '화면 크기별로 측정이 어떻게 나왔는지 모아 보여요. 선별 지표이며 진단이 아니에요.',
  };

  let me = null;
  let children = [];
  // child id -> Promise<sessions>, for "최근 측정" and the tiles: 6 requests at a time, kept (failures
  // too) until that child is edited or the page loads again (sessions-store.js).
  const sessionLists = createSessionsStore((childId) => api.get(`/api/children/${childId}/sessions`));
  // The current load's newest startedAt per child (null = none) and whether any list failed.
  let last = { by: new Map(), failed: false };
  const list = { query: '', group: null, missingOnly: false, staleOnly: false, page: 0 };
  // ?student=0123: opened from the academy's student page ("측정" button). Shows that student's
  // child, or the form to register them. A teacher may register only the student number its
  // session was launched for (me.launchStudentId, from the signed token), which then wins over
  // the address bar; the director may use the address bar's number. Digits only, as on the server.
  const studentParam = new URLSearchParams(location.search).get('student');
  let studentId = /^\d{4,12}$/.test(studentParam || '') ? studentParam : null;
  let canLink = false;
  let studentOpened = false;

  siteHeader.mount('site-header', { crumb: '아이 목록' });

  // ---- small shared pieces ----------------------------------------------------------------
  function showMsg(text) {
    $('msg-text').textContent = text || '';
    $('msg').hidden = !text;
  }
  const fail = (err) => showMsg(err.message || '문제가 생겼어요.');
  const reportUrl = (token) => `${location.origin}/report.html?token=${encodeURIComponent(token)}`;

  let toastTimer = null;
  function toast(text, kind = 'success') {
    const t = $('toast');
    t.className = `toast ${kind}`;
    t.replaceChildren(h('span', { class: 'toast-icon', 'aria-hidden': 'true' }, kind === 'danger' ? '!' : '✓'), h('span', {}, text));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
  }

  // Confirm dialog (focus starts on 취소, Esc closes, focus returns to the button that opened it).
  // items: what goes away, shown in the "지워지는 것" box; warn: the red warning line under it.
  // On phones (640px and narrower) the same dialog is drawn as a bottom sheet (teacher.css).
  // Resolves true only for the confirming button.
  function confirmDialog({ title, body, ok, items, warn }) {
    const dlg = $('confirm');
    const opener = document.activeElement;
    $('confirm-title').textContent = title;
    $('confirm-body').textContent = body;
    $('confirm-ok').textContent = ok;
    $('confirm-items').textContent = items || '';
    $('confirm-list').hidden = !items;
    $('confirm-warn-text').textContent = warn || '';
    $('confirm-warn').hidden = !warn;
    return new Promise((resolve) => {
      const done = (value) => {
        $('confirm-ok').removeEventListener('click', yes);
        $('confirm-cancel').removeEventListener('click', no);
        dlg.removeEventListener('close', no);
        if (dlg.open) dlg.close();
        if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
        resolve(value);
      };
      const yes = () => done(true);
      const no = () => done(false);
      $('confirm-ok').addEventListener('click', yes);
      $('confirm-cancel').addEventListener('click', no);
      dlg.addEventListener('close', no);
      dlg.showModal();
      $('confirm-cancel').focus();
    });
  }

  const chip = (kind, text) => h('span', { class: kind ? `dh-status-chip is-${kind}` : 'dh-status-chip' }, text);
  const tag = (kind, text) => h('span', { class: kind ? `cd-tag is-${kind}` : 'cd-tag' }, text);
  const consentChip = (c) => (c.consentDate ? chip('ok', '동의 기록됨') : chip('danger', '동의 기록 필요'));
  const stateTag = (state) => (state === 'reliable' ? tag('ok', '신뢰') : state === 'legacy' ? null : tag('warn', '참고용'));
  const btn = (cls, text, attrs = {}) => h('button', { type: 'button', class: `cd-btn ${cls}`.trim(), ...attrs }, text);

  const getSessions = (childId) => sessionLists.get(childId);

  // Copy button: clipboard if allowed, otherwise select the field so Ctrl+C works.
  function copyLink(url, input) {
    return copyText(url).then((ok) => {
      if (ok) return toast('링크를 복사했어요');
      if (input) input.select();
      toast('자동 복사가 막혀 있어요. 주소를 직접 복사해 주세요.', 'danger');
    });
  }

  // ---- child list: summary tiles ----------------------------------------------------------
  // The list API has no measurement dates, so every child's session list is read once per load
  // (the same requests the "최근 측정" column needs) and the tiles are counted here.
  // Each load gets its own result object, and only the current load writes to it or re-renders.
  function loadLastMeasured() {
    const token = loadToken;
    const isCurrent = () => token === loadToken;
    last = trackLastMeasured(children.map((c) => c.id), getSessions, lastMeasuredAt, isCurrent);
    return last.done.then(() => { if (isCurrent() && !$('view-list').hidden) renderList(); });
  }

  // short/capShort: the wording phones show (640px and narrower), so a 2x2 tile stays two lines.
  const twoWay = (long, short) => (short && short !== long
    ? [h('span', { class: 't-long' }, long), h('span', { class: 't-short' }, short)] : [long]);
  function tile({ label, short, value, caption, capShort, warn, link }) {
    const n = value === null ? (last.failed ? '—' : '…') : value;
    return h('div', { class: warn ? 't-tile is-warn' : 't-tile' },
      h('p', { class: 't-tile-label' }, warn ? icon('warn', 14) : null, ...twoWay(label, short)),
      h('p', { class: 't-tile-value' }, h('b', {}, n), h('span', {}, '명')),
      h('p', { class: 't-tile-cap' }, ...twoWay(caption, capShort)),
      link || null);
  }

  function renderTiles() {
    const t = summaryTiles(children, last.by, Date.now());
    const groupsText = t.groups ? `그룹 ${t.groups}개${t.noGroup ? ` · 그룹 없음 ${t.noGroup}명` : ''}` : '그룹 없음';
    const needN = t.needConsent.length;
    const staleN = t.stale === null ? null : t.stale.length;
    const seeLink = (n, on, onClick) => {
      const b = h('button', { type: 'button', class: 't-tile-link', 'aria-pressed': on ? 'true' : 'false' },
        on ? '모두 보기' : n === 1 ? '이 아이만 보기' : '이 아이들만 보기');
      b.addEventListener('click', onClick);
      return b;
    };
    $('tiles').replaceChildren(
      tile({ label: '등록 아이', value: t.total, caption: groupsText }),
      tile({ label: '이번 주 측정한 아이', short: '이번 주 측정', value: t.measuredThisWeek, caption: fmtWeekStart(t.weekStart) }),
      tile({
        label: '동의 기록이 필요한 아이', short: '동의 기록 필요', value: needN, warn: needN > 0,
        caption: needN ? '동의일을 적어야 측정할 수 있어요' : '모든 아이의 동의가 기록돼 있어요',
        capShort: needN ? '동의일을 적어야 측정해요' : '모두 기록돼 있어요',
        link: needN ? seeLink(needN, list.missingOnly, () => {
          list.missingOnly = !list.missingOnly; $('missing-only').checked = list.missingOnly; list.page = 0; renderList();
        }) : null,
      }),
      tile({
        label: '오래 측정 안 한 아이', short: '오래 측정 안 함', value: staleN, warn: Boolean(staleN),
        caption: last.failed ? '측정 기록을 다 불러오지 못했어요' : '30일 넘게 측정이 없거나 아직 측정 전',
        capShort: last.failed ? '기록을 다 불러오지 못했어요' : '30일 넘게 측정 없음',
        link: staleN ? seeLink(staleN, list.staleOnly, () => { list.staleOnly = !list.staleOnly; list.page = 0; renderList(); }) : null,
      }));
    return t;
  }

  // ---- child list: table --------------------------------------------------------------------
  function recentCell(child, cell) {
    if (!child.consentDate) {
      cell.replaceChildren(h('span', { class: 't-warn-text' }, '동의일을 적으면 측정할 수 있어요'));
      return;
    }
    cell.replaceChildren(h('span', { class: 'skeleton-line w60', 'aria-label': '불러오는 중' }));
    getSessions(child.id).then((sessions) => {
      const now = Date.now();
      const sum = latestSummary(sessions);
      if (!sum) {
        return cell.replaceChildren(h('div', { class: 't-recent-line' }, h('span', { class: 'cd-muted-2' }, '아직 측정 전이에요')),
          h('div', { class: 't-recent-line' }, tag('warn', '오래됨')));
      }
      const old = isStale(sum.startedAt, now);
      cell.replaceChildren(
        h('div', { class: 't-recent-line' }, h('span', { class: 't-recent-date' }, fmtKst(sum.startedAt, false)), h('span', { class: 't-ago' }, agoLabel(sum.startedAt, now))),
        h('div', { class: 't-recent-line' }, old ? tag('warn', '오래됨') : stateTag(sum.state), keyFirst(sum.text)));
    }, () => cell.replaceChildren(h('span', { class: 'cd-muted-2' }, '불러오지 못했어요')));
  }

  // "분당 86어절 · 14/14줄 · …": the first part is the key number (bold on the phone cards).
  function keyFirst(text) {
    const cut = text.indexOf(' · ');
    if (cut < 0) return h('span', { class: 't-recent-sum' }, h('span', { class: 't-key' }, text));
    return h('span', { class: 't-recent-sum' }, h('span', { class: 't-key' }, text.slice(0, cut)), text.slice(cut));
  }

  // One child = one table row; on phones (640px and narrower) teacher.css draws the same row as a
  // card (cells keep their roles; data-l gives a cell its label there).
  function childRow(child) {
    const recent = h('td', { class: 'cell-recent', role: 'cell', 'data-l': child.consentDate ? '최근 측정' : null });
    recentCell(child, recent);
    const consent = h('td', { class: 'cell-consent', role: 'cell' }, consentChip(child));
    if (!child.consentDate) {
      const enter = btn('is-soft t-consent-enter', '동의일 입력', { 'aria-label': `${child.code} 동의일 입력` });
      enter.addEventListener('click', () => openChild(child.id, { focusConsent: true }));
      consent.append(enter);
    }
    const view = btn('', '열기', { 'aria-label': `${child.code} 열기` });
    view.addEventListener('click', () => openChild(child.id));
    const del = btn('is-text danger t-del', '삭제', { 'aria-label': `${child.code} 삭제` });
    del.addEventListener('click', () => deleteChild(child));
    const band = GRADE_LABEL[child.gradeBand] || child.gradeBand;
    return h('tr', { class: child.consentDate ? 'child-row' : 'child-row row-warn', role: 'row' },
      h('th', { scope: 'row', role: 'rowheader', class: 'cell-code' }, h('span', { class: 'cd-who' }, child.code), h('span', { class: 't-inline-initials' }, child.initials)),
      h('td', { class: 'cell-initials col-wide', role: 'cell' }, child.initials),
      h('td', { class: 'cell-band', role: 'cell' }, band, h('span', { class: child.group ? 't-inline-group' : 't-inline-group cd-muted-2' }, child.group || '그룹 없음')),
      h('td', { class: child.group ? 'col-wide' : 'col-wide cd-muted-2', role: 'cell' }, child.group || '그룹 없음'),
      consent, recent,
      h('td', { class: 'cell-act', role: 'cell' }, h('div', { class: 'cell-actions' }, view, del)));
  }

  async function deleteChild(child) {
    let count = null;
    try { count = (await getSessions(child.id)).length; } catch { /* the warning below still applies */ }
    const what = count === null ? '모든 측정 기록과' : `측정 기록 ${count}건과`;
    const ok = await confirmDialog({
      title: `${child.code} 아이를 삭제할까요?`,
      body: `이 아이(${child.code} · ${child.initials})의 ${what} 보호자 보고서 링크가 모두 지워져요.`,
      items: `${count === null ? '측정 기록 전부' : `측정 기록 ${count}건`} · 보고서 링크 전부 · 메모`,
      warn: '영구 삭제예요. 지운 뒤에는 되돌릴 수 없고, 이미 보낸 보고서 링크도 열리지 않아요.',
      ok: '삭제',
    });
    if (!ok) return;
    showMsg('');
    try {
      await api.del(`/api/children/${child.id}`);
      toast(`${child.code}을(를) 삭제했어요`);
      if (location.hash.startsWith('#child/')) location.hash = '';
      await load({ invalidate: child.id });
    } catch (err) { fail(err); }
  }

  function renderChips() {
    const chips = groupChips(children);
    if (!chips.some((c) => c.key === list.group)) list.group = null;
    $('chips').replaceChildren(...chips.map((c) => {
      const on = c.key === list.group;
      const b = h('button', { type: 'button', class: on ? 't-chip on' : 't-chip', 'aria-pressed': on ? 'true' : 'false' },
        on ? icon('check', 14) : null, h('span', { class: 'chip-label' }, c.label), h('span', { class: 'chip-count' }, c.count));
      b.addEventListener('click', () => { list.group = c.key; list.page = 0; renderList(); });
      return b;
    }));
    $('group-list').replaceChildren(...chips.filter((c) => c.key).map((c) => h('option', { value: c.key })));
  }

  function renderList() {
    let source = children;
    if (studentId) {
      source = children.filter((c) => c.externalStudentId === studentId);
      $('student-card').hidden = false;
      $('student-line').textContent = `다힘 학생 번호 ${studentId}`;
      $('link-form').hidden = source.length > 0 || !canLink;
      $('link-note').hidden = source.length > 0 || canLink;
      $('link-student').value = studentId;
      if (!$('link-code').value) $('link-code').value = studentId;
    } else {
      $('student-card').hidden = true;
    }
    const none = children.length === 0;
    const starting = none && !studentId;
    $('start').hidden = !starting;
    $('list-actions').hidden = none;
    for (const id of ['tiles', 'filters', 'table-box']) $(id).hidden = starting;
    if (starting) { $('stale-note').hidden = true; return; }

    const t = renderTiles();
    renderChips();
    if (list.staleOnly && t.stale === null) list.staleOnly = false;
    const onlyIds = list.staleOnly ? new Set(t.stale) : null;
    $('stale-note').hidden = !list.staleOnly;
    if (list.staleOnly) $('stale-note-text').textContent = `오래 측정 안 한 아이 ${t.stale.length}명만 보고 있어요.`;

    const shown = filterChildren(source, { ...list, onlyIds });
    const pg = paginate(shown, list.page, PAGE_SIZE);
    list.page = pg.page;
    $('children').replaceChildren(...pg.items.map(childRow));
    const empty = shown.length === 0;
    $('empty').hidden = !empty;
    $('child-table').hidden = empty;
    $('empty-title').textContent = studentId && source.length === 0 ? '이 학생은 아직 측정 대상으로 등록되지 않았어요' : '조건에 맞는 아이가 없어요';
    $('empty-body').textContent = studentId && source.length === 0 ? '위 "다힘 학생" 칸에서 등록하거나 "전체 아이 보기"를 눌러 주세요.'
      : '찾는 말이나 그룹, "동의 기록이 필요한 아이만"을 바꿔 보세요.';
    $('page-caption').textContent = pageCaption(pg);
    $('prev').disabled = pg.page === 0;
    $('next').disabled = pg.page >= pg.pages - 1;
    $('table-foot').hidden = empty;
  }

  function renderLoadingRows() {
    $('children').replaceChildren(...Array.from({ length: 5 }, () => h('tr', { class: 'row-skeleton', role: 'row', 'aria-hidden': 'true' },
      ...Array.from({ length: 7 }, (_, k) => h('td', { class: k === 1 || k === 3 ? 'col-wide' : null, role: 'cell' }, h('span', { class: 'skeleton-line' }))))));
    $('tiles').replaceChildren(h('div', { class: 't-tile' }, h('span', { class: 'skeleton-line w60' })));
    $('page-caption').textContent = '불러오는 중…';
    $('prev').disabled = true;
    $('next').disabled = true;
    show('list');
  }

  // load(): reads the child list again and keeps the session lists already fetched (an added
  // child is fetched on its own). { invalidate: id }: that one child's sessions are read again.
  // { refresh: true }: every list again, failed ones included (only the page load does this).
  let loadToken = 0;
  async function load({ refresh = false, invalidate = null } = {}) {
    if (refresh) sessionLists.clear();
    if (invalidate !== null) sessionLists.invalidate(invalidate);
    loadToken += 1;
    try { children = await api.get('/api/children'); } catch (err) { return fail(err); }
    loadLastMeasured();
    route();
  }

  // ---- child detail -----------------------------------------------------------------------
  function openChild(id, opts = {}) {
    detailOpts = opts;
    if (location.hash === `#child/${id}`) route();
    else location.hash = `child/${id}`;
  }
  let detailOpts = {};
  let detailResize = null; // the child detail's reaction to a viewport change (600px rule, chart size)
  window.addEventListener('resize', () => { if (detailResize && !$('view-detail').hidden) detailResize(); });
  let detailCtx = null; // passage titles and the share-panel opener of the child on screen
  let detailToken = 0;

  function infoItem(label, ...content) {
    return h('div', { class: 't-info-item' }, h('span', { class: 't-info-label' }, label), h('div', { class: 't-info-value' }, ...content));
  }

  async function patchChild(child, body, okText) {
    showMsg('');
    try {
      await api.patch(`/api/children/${child.id}`, body);
      if (okText) toast(okText);
      await load({ invalidate: child.id });
      return true;
    } catch (err) { fail(err); return false; }
  }

  // An inline editor: shows the value with an edit button, or an input with 저장/취소.
  function editable({ label, value, input, editLabel, save }) {
    const box = h('div', { class: 't-info-edit' });
    const showView = () => {
      const edit = btn('is-text', editLabel);
      edit.addEventListener('click', showEdit);
      box.replaceChildren(h('span', { class: value ? 't-info-text' : 't-info-text cd-muted-2' }, value || '없음'), edit);
    };
    function showEdit() {
      const el = input();
      const ok = btn('is-primary', '저장');
      const cancel = btn('is-text', '취소');
      ok.addEventListener('click', () => save(el.value));
      cancel.addEventListener('click', showView);
      box.replaceChildren(el, ok, cancel);
      el.focus();
    }
    showView();
    return infoItem(label, box);
  }

  function consentEditor(child, focus) {
    const box = h('div', { class: 't-info-edit t-consent-edit' });
    const dateInput = () => h('input', { type: 'date', class: 'cd-input t-date', value: child.consentDate || '', 'aria-label': '보호자 서면 동의일' });
    const save = async (v) => {
      if (!v) return showMsg('동의일을 입력해 주세요.');
      await patchChild(child, { consentDate: v }, '동의일을 저장했어요');
    };
    if (!child.consentDate) {
      const input = dateInput();
      const ok = btn('is-primary', '동의일 저장');
      ok.addEventListener('click', () => save(input.value));
      box.append(consentChip(child), input, ok);
      if (focus) setTimeout(() => input.focus(), 0);
    } else {
      const edit = btn('is-text', '수정');
      const clear = btn('is-text danger', '지우기');
      edit.addEventListener('click', () => {
        const input = dateInput();
        const ok = btn('is-primary', '저장');
        ok.addEventListener('click', () => save(input.value));
        box.replaceChildren(input, ok);
        input.focus();
      });
      clear.addEventListener('click', async () => {
        const yes = await confirmDialog({
          title: '동의 기록을 지울까요?',
          body: '동의 기록을 지우면 다시 입력하기 전까지 이 아이는 측정할 수 없어요. 지난 기록은 그대로 남아요.',
          ok: '지우기',
        });
        if (yes) await patchChild(child, { consentDate: null }, '동의 기록을 지웠어요');
      });
      box.append(chip('ok', `동의 기록됨 · ${child.consentDate}`), edit, clear);
    }
    return infoItem('보호자 서면 동의', box);
  }

  // ---- one record ---------------------------------------------------------------------------
  function noteRow(s) {
    const row = h('div', { class: 't-note-row' });
    const show = () => {
      const edit = btn('is-text', s.note ? '메모 수정' : '메모 추가');
      edit.addEventListener('click', () => {
        const input = h('input', { value: s.note || '', maxlength: 500, 'aria-label': '측정 메모', class: 'cd-input' });
        const ok = btn('is-primary', '저장');
        const cancel = btn('is-text', '취소');
        ok.addEventListener('click', async () => {
          try {
            const res = await api.patch(`/api/sessions/${s.id}`, { note: input.value });
            s.note = res.note;
            toast('메모를 저장했어요');
            show();
          } catch (err) { fail(err); }
        });
        cancel.addEventListener('click', show);
        row.replaceChildren(h('span', { class: 't-note-label' }, '메모'), input, ok, cancel);
        input.focus();
      });
      row.replaceChildren(h('span', { class: 't-note-label' }, '메모'),
        h('span', { class: s.note ? 't-note-text' : 't-note-text cd-muted-2' }, s.note || '메모가 없어요.'), edit);
    };
    show();
    return row;
  }

  function sessionBody(m) {
    const state = sessionState(m);
    if (state === 'reliable') {
      return h('div', { class: 't-stat-row' }, sessionStats(m).map((st) => h('div', { class: 't-stat' },
        h('span', { class: 't-stat-label' }, st.label),
        h('span', { class: 't-stat-value' }, st.value, st.unit ? h('span', { class: 't-stat-unit' }, st.unit) : null))));
    }
    if (state === 'legacy') return h('p', { class: 't-legacy' }, sessionSummary(m).text);
    const text = state === 'failed'
      ? '측정이 제대로 되지 않아 수치가 없어요. 같은 지문으로 다시 측정해 보세요.'
      : '측정 상태가 안정적이지 않아 수치를 보여 주지 않아요. 같은 지문으로 다시 측정해 보세요.';
    return h('div', { class: 'cd-note' }, icon('warn', 15), h('span', {}, text));
  }

  // 읽기 도움 (reading aid) for the next measurement, chosen on this page and kept nowhere: every visit
  // to a child starts at 'none'. The three start links ('측정 시작', '저장된 보정값으로 측정' and each
  // record's '이 값으로 측정') are made by startLink, which remembers the plain address in
  // data-base-href so that choosing again (or choosing 'none') rewrites the href from the plain one.
  let readingAid = 'none';
  let startLinks = [];
  function startLink(cls, baseHref, ...children) {
    const a = h('a', { class: cls, href: withAid(baseHref, readingAid) }, ...children);
    a.dataset.baseHref = baseHref;
    startLinks.push(a);
    return a;
  }

  // 보정 확인 of one record (teacher only): '보정: 오차 약 N px · 합격 · 화면 WxH' and, for a passed
  // check, '이 값으로 측정' (read.html?profile=<session id>). Older than 90 days: still offered, labelled.
  const calibStale = (c) => Number.isFinite(c.checkedAt) && Date.now() - c.checkedAt > CALIB.PROFILE_STALE_DAYS * 86400000;
  function calibRow(s, ctx) {
    const text = calibrationSummary(s.calibration);
    if (!text) return null;
    const c = s.calibration;
    const reuse = c.passed
      ? (ctx.canMeasure()
        ? startLink('cd-btn is-soft t-calib-reuse', `/read.html?child=${ctx.childId}&profile=${s.id}`, '이 값으로 측정')
        : h('button', { type: 'button', class: 'cd-btn is-soft t-calib-reuse', disabled: true }, '이 값으로 측정'))
      : null;
    return h('div', { class: 't-calib-row' },
      h('span', { class: 't-calib-text' }, text),
      c.passed && calibStale(c) ? h('span', { class: 't-calib-old' }, `${CALIB.PROFILE_STALE_DAYS}일 지난 값`) : null,
      reuse);
  }

  const recordTags = (s) => h('span', { class: 't-record-tags' }, tag('info', KIND_LABEL[s.kind] || s.kind), stateTag(sessionState(s.metrics)));

  // onReanalyzed: called after a successful "다시 분석" (the child's trend is rebuilt).
  // 참고용 cards only: why, in one line (reason — tip). Reliable, failed and legacy cards get nothing.
  function reasonLine(s) {
    const t = sessionState(s.metrics) === 'reference' ? issueText(s.metrics && s.metrics.issues) : null;
    return h('p', { class: 't-reason', hidden: !t }, t ? `${t.reason} — ${t.tip}` : '');
  }

  // 선생님이 본 것: two toggle groups; each press saves both values at once (issue-text.js). Only on
  // line-level records (the ones the director's summary compares); a legacy card gets an empty,
  // hidden row so "다시 분석" can put the control in its place. A 401 is an ordinary failure here
  // (the buttons revert and the message shows), never a jump to the login page.
  function observationRow(s) {
    if (!canObserve(s.metrics)) return h('div', { class: 't-obs-row', hidden: true });
    return h('div', { class: 't-obs-row' }, buildObservationControl(s.observation, async (values) => {
      const res = await api.patch(`/api/sessions/${s.id}`, { observation: values }, { noRedirect: true });
      s.observation = res.observation;
      return res.observation;
    }));
  }

  function sessionRow(s, onReanalyzed) {
    const ctx = detailCtx;
    let body = sessionBody(s.metrics);
    let reason = reasonLine(s);
    let obsRow = observationRow(s);
    let badges = recordTags(s);
    const redo = btn('', '다시 분석', { title: '저장된 시선 기록을 지금의 분석 방법으로 다시 계산해요' });
    const report = btn('is-soft', '보고서 링크');
    report.addEventListener('click', () => ctx.showShare(s.id));
    redo.addEventListener('click', async () => {
      showMsg('');
      redo.disabled = true;
      redo.textContent = '분석 중…';
      const waiting = h('div', { class: 'analyzing' }, h('p', { class: 'dh-ph-sub' }, '줄 단위 지표를 다시 계산하고 있어요. 잠시만 기다려 주세요.'),
        h('span', { class: 'skeleton-line w60' }), h('span', { class: 'skeleton-line w50' }), h('span', { class: 'skeleton-line w40' }));
      body.replaceWith(waiting);
      body = waiting;
      try {
        const res = await api.post(`/api/sessions/${s.id}/reanalyze`);
        s.metrics = res.metrics;
        if (onReanalyzed) await onReanalyzed();
        redo.textContent = '다시 분석됨';
        toast('다시 분석했어요');
      } catch (err) {
        redo.textContent = '다시 분석';
        fail(err);
      } finally {
        const fresh = sessionBody(s.metrics);
        body.replaceWith(fresh);
        body = fresh;
        const freshBadges = recordTags(s);
        badges.replaceWith(freshBadges);
        badges = freshBadges;
        const freshReason = reasonLine(s);
        reason.replaceWith(freshReason);
        reason = freshReason;
        const freshObs = observationRow(s);
        obsRow.replaceWith(freshObs);
        obsRow = freshObs;
        redo.disabled = false;
      }
    });
    const title = ctx.titles.get(s.passageId);
    return h('article', { class: 't-record' },
      h('div', { class: 't-record-head' },
        h('div', { class: 't-record-title' },
          h('h3', { class: 't-record-time' }, fmtKst(s.startedAt)),
          h('span', { class: 't-record-passage' }, title ? `지문 『${title}』` : '지문'), badges),
        h('div', { class: 't-record-actions' }, redo, report)),
      body,
      reason,
      obsRow,
      calibRow(s, ctx),
      noteRow(s));
  }

  // ---- share links ------------------------------------------------------------------------
  const untilText = (ms) => { const [, m, d] = fmtKst(ms, false).split('-'); return `${Number(m)}월 ${Number(d)}일까지`; };

  async function renderShares(session, box) {
    let shares;
    box.replaceChildren(h('span', { class: 'skeleton-line w60' }));
    try { shares = await api.get(`/api/sessions/${session.id}/shares`); } catch (err) { return fail(err); }
    const now = Date.now();
    if (!shares.length) {
      box.replaceChildren(h('p', { class: 't-share-none' }, '이 측정으로 만든 링크가 아직 없어요.'));
      return;
    }
    box.replaceChildren(...shares.map((s) => {
      const st = shareStatus(s, now);
      const active = st.key === 'active';
      const head = h('div', { class: 't-link-head' },
        chip(active ? 'ok' : null, st.label),
        h('span', { class: 't-link-when' }, active ? untilText(s.expiresAt) : st.key === 'revoked' ? '취소한 링크' : `${fmtKst(s.expiresAt, false)} 만료`));
      const url = h('p', { class: active ? 't-link-url' : 't-link-url struck' }, maskToken(s.token));
      if (!active) return h('div', { class: 't-link is-off' }, head, url);
      const copy = btn('', '복사');
      copy.prepend(icon('copy', 14));
      copy.addEventListener('click', () => copyLink(reportUrl(s.token)));
      const revoke = btn('is-text danger', '링크 취소');
      revoke.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '이 링크를 취소할까요?',
          body: '받은 사람은 더 이상 보고서를 볼 수 없어요. 되돌릴 수 없어요.',
          ok: '링크 취소',
        });
        if (!ok) return;
        try {
          await api.del(`/api/share/${encodeURIComponent(s.token)}`);
          toast('링크를 취소했어요');
          await renderShares(session, box);
        } catch (err) { fail(err); }
      });
      return h('div', { class: 't-link' }, head, url, h('div', { class: 't-link-actions' }, copy, revoke));
    }));
  }

  function sharePanel(sessions, ctx) {
    const panel = h('section', { class: 'cd-panel t-share', id: 'share-panel', 'aria-labelledby': 'share-title' },
      h('h2', { id: 'share-title' }, '보호자 공유 링크'));
    if (!sessions.length) {
      panel.append(h('p', { class: 't-share-none' }, '측정 기록이 생기면 보호자 보고서 링크를 만들 수 있어요.'));
      return { panel, select() {} };
    }
    const label = (s) => {
      const st = sessionState(s.metrics);
      const title = ctx.titles.get(s.passageId);
      return `${fmtKst(s.startedAt)} · ${title || KIND_LABEL[s.kind] || s.kind} (${st === 'reliable' ? '신뢰' : st === 'legacy' ? '이전 분석' : '참고용'})`;
    };
    const newest = sessions.slice().reverse();
    const pick = h('select', { id: 'share-session', class: 'cd-input' }, newest.map((s) => h('option', { value: s.id }, label(s))));
    const listBox = h('div', { class: 't-links' });
    const daysName = 'share-days';
    const days = [7, 30, 90].map((d) => h('label', { class: 't-chip t-radio' },
      h('input', { type: 'radio', name: daysName, value: d, checked: d === 30 }), icon('check', 14), `${d}일`));
    const create = btn('is-primary lg t-create', '새 링크 만들기');
    create.prepend(icon('plus', 15));
    const current = () => sessions.find((s) => String(s.id) === pick.value);
    pick.addEventListener('change', () => renderShares(current(), listBox));
    create.addEventListener('click', async () => {
      showMsg('');
      const d = Number(panel.querySelector(`input[name="${daysName}"]:checked`).value);
      try {
        const made = await api.post(`/api/sessions/${current().id}/share`, { days: d });
        await renderShares(current(), listBox);
        if (await copyText(reportUrl(made.token))) toast('링크를 만들고 복사했어요');
        else toast('링크를 만들었어요. "복사"를 눌러 주세요.');
      } catch (err) { fail(err); }
    });
    panel.append(
      h('label', { class: 'cd-label t-share-label', for: 'share-session' }, '보낼 측정 기록'), pick,
      listBox,
      h('div', { class: 't-share-new' },
        h('p', { class: 'cd-label', id: 'share-days-label' }, '새 링크 · 열 수 있는 기간'),
        h('div', { class: 't-days', role: 'radiogroup', 'aria-labelledby': 'share-days-label' }, days),
        create,
        h('p', { class: 't-help' }, '보고서에는 아이 이니셜만 나오고 선생님 정보는 나오지 않아요. 기간이 지나면 열리지 않고, 언제든 취소할 수 있어요.')));
    let loaded = false;
    return {
      panel,
      select(id) {
        if (id !== undefined && id !== null) pick.value = String(id);
        else if (loaded) return;
        loaded = true;
        renderShares(current(), listBox);
      },
      focus() { pick.focus(); },
    };
  }

  // ---- trend ------------------------------------------------------------------------------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, text) {
    const e = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // Reliable records only make the line; 참고용 records keep their date slot and say "참고용".
  function trendChart(points) {
    if (!points.length) return h('p', { class: 't-share-none' }, '기준 지문 기록이 아직 없어요. 기준 지문을 읽으면 여기에 추이가 보여요.');
    const p = trendPlot(points, trendSize(window.innerWidth));
    const md = (ms) => fmtKst(ms, false).slice(5);
    const label = p.reliableCount
      ? `분당 읽은 어절 수 추이: 신뢰 기록 ${p.reliableCount}건, 처음 ${p.first}에서 최근 ${p.last}. 참고용 ${p.referenceCount}건은 수치 없음.`
      : `분당 읽은 어절 수 추이: 신뢰 기록이 없고 참고용 ${p.referenceCount}건이에요.`;
    const g = svg('svg', { viewBox: `0 0 ${p.width} ${p.height}`, class: 't-chart', role: 'img', 'aria-label': label });
    for (const t of p.ticks) {
      g.append(svg('line', { x1: p.left, x2: p.width - p.right + 10, y1: t.y, y2: t.y, class: 't-grid' }),
        svg('text', { x: p.left - 12, y: t.y + 4, 'text-anchor': 'end', class: 't-axis' }, t.v));
    }
    if (p.base) g.append(svg('line', { x1: p.left, x2: p.width - p.right + 10, y1: p.base.y, y2: p.base.y, class: 't-base' }));
    for (const it of p.items) {
      if (it.reliable) continue;
      g.append(svg('line', { x1: it.x, x2: it.x, y1: p.top - 6, y2: p.height - p.bottom, class: 't-ref-col' }),
        svg('text', { x: it.x, y: p.top - 10, 'text-anchor': 'middle', class: 't-ref-label' }, '참고용'));
    }
    if (p.line.includes(' ')) g.append(svg('polyline', { points: p.line, class: 't-line' }));
    const rel = p.items.filter((i) => i.reliable);
    for (const it of p.items) {
      g.append(svg('text', { x: it.x, y: p.height - 8, 'text-anchor': 'middle', class: it.reliable ? 't-axis t-axis-strong' : 't-axis' }, md(it.startedAt)));
      if (!it.reliable) continue;
      const lastDot = it === rel[rel.length - 1];
      const dot = svg('circle', { cx: it.x, cy: it.y, r: 4.5, class: lastDot ? 't-dot last' : 't-dot' });
      dot.append(svg('title', {}, `${md(it.startedAt)} · 분당 ${it.wpm}어절`));
      g.append(dot, svg('text', { x: it.x, y: it.y - 12, 'text-anchor': 'middle', class: 't-val' }, it.wpm));
    }
    return g;
  }

  function trendPanel(chartBox, trend) {
    const summary = h('div', { class: 't-trend-sum' });
    const foot = h('p', { class: 't-trend-foot' });
    const fill = (points) => {
      const p = trendPlot(points);
      summary.replaceChildren(...(p.reliableCount
        ? [h('span', {}, `처음 ${p.first} → 최근 ${p.last}어절`), tag('ok', `신뢰 기록 ${p.reliableCount}건`)]
        : points.length ? [tag('warn', '신뢰 기록 없음')] : []));
      const parts = [];
      if (p.referenceCount) parts.push(`참고용 기록 ${p.referenceCount}건은 수치가 없어 선에서 뺐어요.`);
      if (p.base) parts.push(`진한 점선은 처음 측정값(${p.base.v})이에요.`);
      foot.replaceChildren(icon('info', 14), h('span', {}, parts.join(' ') || '기준 지문을 읽을 때마다 점이 하나씩 늘어나요.'));
      foot.hidden = points.length === 0;
    };
    fill(trend);
    const panel = h('section', { class: 'cd-panel t-trend', id: 'trend-panel', 'aria-labelledby': 'trend-title' },
      h('div', { class: 't-panel-head' }, h('h2', { id: 'trend-title' }, '추이 · 분당 읽은 어절 수'), summary),
      chartBox, foot);
    return { panel, fill };
  }

  // rows: the record articles, newest first. The first three show; the rest open on request.
  function recordsPanel(rows, sessions, child) {
    const panel = h('section', { class: 'cd-panel t-records', 'aria-labelledby': 'records-title' },
      h('div', { class: 't-panel-head' }, h('h2', { id: 'records-title' }, `측정 기록 ${sessions.length}건`), sessions.length ? h('span', { class: 't-muted-sm' }, '최근 순') : null));
    if (!rows.length) {
      panel.append(h('div', { class: 't-records-empty' }, h('p', { class: 'cd-empty-title' }, '아직 측정 기록이 없어요'),
        h('p', { class: 'dh-ph-sub' }, child.consentDate ? '"측정 시작"을 눌러 첫 측정을 해 보세요.' : '보호자 서면 동의일을 적으면 측정할 수 있어요.')));
      return panel;
    }
    rows.forEach((r, k) => { r.hidden = k >= RECORDS_FIRST; });
    panel.append(...rows);
    if (rows.length > RECORDS_FIRST) {
      const more = btn('t-more', `이전 기록 ${rows.length - RECORDS_FIRST}건 더 보기`);
      more.prepend(icon('chevron', 14));
      more.addEventListener('click', () => {
        for (const r of rows) r.hidden = false;
        const next = rows[RECORDS_FIRST].querySelector('button');
        more.remove();
        if (next) next.focus();
      });
      panel.append(h('div', { class: 't-more-row' }, more));
    }
    return panel;
  }

  // ---- reading coach (teachers and the director only: this page is staff-only) -------------------
  // "읽기 코치": what to look at, the numbers behind it, and the training each points to. The panel
  // is built hidden and fills in when GET /api/children/:id/coach answers; if that request fails
  // (or the answer is unusable) the panel simply stays hidden and the rest of the page is unaffected.
  // Training paths are paths on the academy site (dahim.kr), not on this tool's host.
  const COACH_PROGRESS_TAG = { better: 'ok', worse: 'warn', same: 'info', mixed: 'info' };
  function coachRow(row) {
    const li = h('li', { class: 't-coach-row' },
      h('p', { class: 't-coach-text' }, row.text),
      row.evidence ? h('p', { class: 't-coach-evidence' }, row.evidence) : null);
    if (row.training) {
      const t = row.training;
      let what;
      if (t.href) {
        what = h('a', { class: 't-coach-link', target: '_blank', rel: 'noopener', 'aria-label': `${t.name} (새 탭에서 열려요)` }, t.name);
        what.href = siteHeader.SITE + t.href;
      } else what = h('span', { class: 't-coach-train-name' }, t.name);
      li.append(h('p', { class: 't-coach-train' }, h('span', { class: 't-coach-train-label' }, '이렇게 해 보세요'), what));
    }
    return li;
  }

  // "읽기 도움 효과": per aid, how the child's recent records with it compare with the ones without it
  // (coachView's aidLines). Nothing is drawn when there are no lines (older answers, too few records).
  function aidEffectBlock(v) {
    if (!v.aidLines.length) return null;
    return h('div', { class: 't-aid-effect' },
      h('h3', { class: 't-aid-title' }, '읽기 도움 효과'),
      h('ul', { class: 't-aid-list' }, v.aidLines.map((l) => h('li', { class: 't-aid-line' },
        h('p', { class: 't-aid-head' }, h('span', { class: 't-aid-name' }, l.label), h('span', { class: 't-aid-status' }, l.statusLabel)),
        l.partsLine ? h('p', { class: 't-aid-parts' }, l.partsLine) : null,
        h('p', { class: 't-aid-counts' }, l.counts)))),
      h('p', { class: 't-coach-note' }, icon('info', 14), h('span', {}, v.aidNote)));
  }

  function coachPanel(coachPromise) {
    const panel = h('section', { class: 'cd-panel t-coach', id: 'coach-panel', 'aria-labelledby': 'coach-title', hidden: true });
    // Asked again after each "다시 분석"; answers can arrive out of order, so only the latest one draws.
    let coachTicket = 0;
    const load = (promise) => {
      const ticket = ++coachTicket;
      promise.then((coach) => {
        if (ticket !== coachTicket || !coach || typeof coach !== 'object') return;
        const v = coachView(coach);
        const head = h('div', { class: 't-panel-head' }, h('h2', { id: 'coach-title' }, v.title),
          tag(COACH_PROGRESS_TAG[coach.progress && coach.progress.status] || null, v.progressLabel));
        const body = v.rows.length
          ? h('ul', { class: 't-coach-list' }, v.rows.map(coachRow))
          : h('p', { class: 't-coach-empty' }, coach.status === 'ok'
            ? '지금은 따로 짚을 점이 보이지 않아요.'
            : '비슷한 화면에서 잰 신뢰 기록이 더 쌓이면 코치가 살펴봐요.');
        panel.replaceChildren(...[
          head,
          v.partsLine ? h('p', { class: 't-coach-parts' }, v.partsLine) : null,
          h('p', { class: 't-coach-note' }, icon('info', 14), h('span', {}, v.note)),
          body,
          aidEffectBlock(v),
        ].filter(Boolean));
        panel.hidden = false;
      }).catch((err) => {
        console.warn('[Coach] panel could not be drawn:', err && err.message ? err.message : err);
        panel.hidden = true;
      });
    };
    load(coachPromise);
    return { panel, load };
  }

  // The one "읽기 도움" select of the detail page. Changing it rewrites every start link made so far
  // (also the records not shown yet) and every one made later (the 600px rule rebuilds two of them).
  const AID_CHOICES = [['none', '도움 없음'], ['chunks', '끊어 읽기 표시'], ['pace', '속도 띠'], ['both', '둘 다']];
  function aidChooser() {
    const select = h('select', { class: 'cd-input t-aid-select', id: 'aid-select' },
      AID_CHOICES.map(([value, text]) => h('option', { value }, text)));
    select.value = readingAid;
    select.addEventListener('change', () => {
      readingAid = AID_CHOICES.some(([value]) => value === select.value) ? select.value : 'none';
      for (const a of startLinks) a.setAttribute('href', withAid(a.dataset.baseHref, readingAid));
    });
    return h('div', { class: 't-aid-field' }, h('label', { for: 'aid-select' }, '읽기 도움'), select);
  }

  async function renderDetail(child, tab) {
    const box = $('view-detail');
    const ticket = ++detailToken;
    const opts = detailOpts;
    detailOpts = {};
    readingAid = 'none';
    startLinks = [];
    let sessions; let trend; let passages = [];
    box.replaceChildren(h('p', { class: 'dh-ph-sub' }, '불러오는 중…'));
    // Asked at the same time as the rest, never waited for: a failure only hides the coach panel.
    const askCoach = () => api.get(`/api/children/${child.id}/coach`).catch(() => null);
    const coachPromise = askCoach();
    try {
      [sessions, trend, passages] = await Promise.all([
        api.get(`/api/children/${child.id}/sessions`),
        api.get(`/api/children/${child.id}/trend`),
        api.get(`/api/passages?gradeBand=${encodeURIComponent(child.gradeBand)}`).catch(() => []),
      ]);
    } catch (err) { return fail(err); }
    if (ticket !== detailToken) return;
    const titles = new Map(passages.map((p) => [p.id, p.title]));

    // The chart sits in its own holder so a reanalysis can redraw it from the server's trend.
    let trendNow = trend;
    let chartW = trendSize(window.innerWidth).width;
    const chartBox = h('div', { class: 't-chart-box' }, trendChart(trend));
    const trendView = trendPanel(chartBox, trend);
    // Two reanalyses close together can answer out of order: only the latest request redraws.
    let trendTicket = 0;
    async function refreshTrend() {
      const ticket = ++trendTicket;
      coach.load(askCoach());
      try {
        const fresh = await api.get(`/api/children/${child.id}/trend`);
        if (ticket !== trendTicket) return;
        trendNow = fresh;
        chartBox.replaceChildren(trendChart(fresh));
        trendView.fill(fresh);
      } catch (err) { if (ticket === trendTicket) fail(err); }
    }

    let canHere = screenSize.canMeasureAt(window.innerWidth);
    const ctx = {
      titles,
      childId: child.id,
      canMeasure: () => Boolean(child.consentDate) && canHere,
      showShare: (id) => {
        share.select(id);
        share.panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
        share.focus();
      },
    };
    detailCtx = ctx;
    const share = sharePanel(sessions, ctx);
    const rows = sessions.slice().reverse().map((s) => sessionRow(s, refreshTrend));
    const records = recordsPanel(rows, sessions, child);
    const coach = coachPanel(coachPromise);
    const band = GRADE_LABEL[child.gradeBand] || child.gradeBand;

    const note = h('span', { id: 'consent-note', class: 't-help' }, '보호자 서면 동의일을 먼저 적어야 측정할 수 있어요.');
    // Phones (under 600px wide, screen-size.js): 측정 시작 stays off and a blue note says why.
    const phoneNote = h('div', { class: 'cd-msg t-phone-note', id: 'phone-note' }, icon('info', 15),
      h('span', {}, '측정은 태블릿이나 노트북(화면 폭 600px 이상)에서 해요. 휴대폰에서는 기록 보기와 보호자 링크 보내기를 할 수 있어요.'));
    const makeStart = (canHere) => {
      if (child.consentDate && canHere) return startLink('cd-btn is-primary lg t-start-btn', `/read.html?child=${child.id}`, icon('eye', 16), '측정 시작');
      const why = [child.consentDate ? null : note.id, canHere ? null : phoneNote.id].filter(Boolean).join(' ');
      return h('button', { type: 'button', class: 'cd-btn is-primary lg t-start-btn', disabled: true, 'aria-describedby': why }, icon('eye', 16), '측정 시작');
    };
    // '저장된 보정값으로 측정': only when a PASSED check exists (the latest one is used).
    const hasProfile = sessions.some((s) => s.calibration && s.calibration.passed === true);
    const makeSaved = (can) => {
      if (!hasProfile) return h('span', { hidden: true });
      if (child.consentDate && can) return startLink('cd-btn lg t-saved-btn', `/read.html?child=${child.id}&profile=latest`, '저장된 보정값으로 측정');
      return h('button', { type: 'button', class: 'cd-btn lg t-saved-btn', disabled: true }, '저장된 보정값으로 측정');
    };
    let start = makeStart(canHere);
    let saved = makeSaved(canHere);
    phoneNote.hidden = canHere;
    const back = h('a', { class: 't-back', href: '#' }, icon('back', 16), '아이 목록');
    const del = btn('is-danger lg', '아이 삭제');
    del.addEventListener('click', () => deleteChild(child));
    const last = sessions.length ? fmtKst(sessions[sessions.length - 1].startedAt, false) : null;
    const sub = [band, child.group || '그룹 없음', `측정 기록 ${sessions.length}건`, last ? `마지막 측정 ${last}` : '아직 측정 전'].join(' · ');

    const info = h('section', { class: 'cd-panel t-info', 'aria-label': '아이 정보' },
      infoItem('학년대', h('span', { class: 't-info-text' }, band)),
      editable({
        label: '그룹', value: child.group, editLabel: '바꾸기',
        input: () => h('input', { value: child.group || '', maxlength: 32, list: 'group-list', 'aria-label': '그룹', class: 'cd-input' }),
        save: (v) => patchChild(child, { group: v.trim() || null }, '그룹을 저장했어요'),
      }),
      consentEditor(child, opts.focusConsent),
      editable({
        label: '메모', value: child.note, editLabel: '메모 수정',
        input: () => h('input', { value: child.note || '', maxlength: 500, 'aria-label': '메모', class: 'cd-input' }),
        save: (v) => patchChild(child, { note: v }, '메모를 저장했어요'),
      }));

    box.replaceChildren(...[
      back,
      h('div', { class: 't-detail-head' },
        h('div', {}, h('h1', { class: 't-child-title' }, child.code, h('span', { class: 't-child-initials' }, child.initials)), h('p', { class: 'dh-ph-sub' }, sub)),
        phoneNote,
        h('div', { class: 'dh-ph-actions t-detail-actions' }, aidChooser(), del, saved, start)),
      child.consentDate ? null : h('div', { class: 'cd-note t-banner' }, icon('warn', 15),
        h('div', {}, h('strong', {}, '보호자 서면 동의일이 없어 측정할 수 없어요. '),
          h('span', {}, '종이 동의서를 받은 날짜를 아래 "보호자 서면 동의"에 적으면 "측정 시작"을 누를 수 있어요. 지난 기록은 그대로 볼 수 있어요. '), note)),
      info,
      h('div', { class: 't-detail-grid' },
        h('div', { class: 't-detail-main' }, trendView.panel, coach.panel, records),
        h('aside', { class: 't-detail-side', 'aria-label': '보호자 공유' }, share.panel,
          h('div', { class: 'cd-msg' }, icon('info', 15),
            h('span', {}, '보호자 보고서에도 ‘선별 지표이며 진단이 아닙니다’가 함께 나가요. 수치만 보고 결론 내리지 않도록 상담 때 같이 설명해 주세요.'))))].filter(Boolean));
    back.addEventListener('click', (e) => { e.preventDefault(); location.hash = ''; });
    // Turning the device or resizing the window: the 600px rule and the chart size decide again.
    detailResize = () => {
      const can = screenSize.canMeasureAt(window.innerWidth);
      if (can !== canHere) {
        canHere = can;
        const fresh = makeStart(can);
        start.replaceWith(fresh);
        start = fresh;
        const freshSaved = makeSaved(can);
        saved.replaceWith(freshSaved);
        saved = freshSaved;
        phoneNote.hidden = can;
      }
      const w = trendSize(window.innerWidth).width;
      if (w !== chartW) { chartW = w; chartBox.replaceChildren(trendChart(trendNow)); }
    };
    siteHeader.setCrumb(child.code);
    share.select();
    if (tab === 'share') ctx.showShare(null);
    else if (tab === 'trend') trendView.panel.scrollIntoView({ block: 'start' });
  }

  // ---- director: accounts -----------------------------------------------------------------
  let teachers = [];
  async function loadTeachers() {
    teachers = await api.get('/api/admin/teachers');
    return teachers;
  }

  async function renderTeachers() {
    $('teachers').replaceChildren(h('tr', { role: 'row' }, h('td', { colspan: 6, role: 'cell' }, h('span', { class: 'skeleton-line w60' }))));
    try { await loadTeachers(); } catch (err) { return fail(err); }
    const active = teachers.filter((t) => !t.disabled).length;
    $('teachers-status').replaceChildren(chip('ok', `활성 ${active}명`), chip(null, `비활성 ${teachers.length - active}명`));
    $('teachers').replaceChildren(...teachers.map((t) => {
      const self = t.email === me.email;
      let action;
      if (self && !t.disabled) action = h('span', { class: 'cd-muted-2' }, '본인 계정은 바꿀 수 없어요');
      else {
        action = btn(t.disabled ? 't-reenable' : 'is-danger', t.disabled ? '다시 활성화' : '비활성화', { 'aria-label': `${accountLabel(t)} ${t.disabled ? '다시 활성화' : '비활성화'}` });
        action.addEventListener('click', () => toggleTeacher(t));
      }
      // On phones the row is drawn as an account card (teacher.css); data-l labels its cells there.
      return h('tr', { class: t.disabled ? 'row-dim' : null, role: 'row' },
        h('th', { scope: 'row', role: 'rowheader', class: 't-account' }, accountLabel(t), self ? ' (나)' : null),
        h('td', { class: 'c-role', role: 'cell' }, tag(t.role === 'admin' ? 'info' : null, ROLE_LABEL[t.role] || t.role)),
        h('td', { class: 'c-state', role: 'cell' }, t.disabled ? chip(null, '비활성') : chip('ok', '활성')),
        h('td', { class: 'c-kids', role: 'cell', 'data-l': '맡은 아이' }, `${t.childCount}명`),
        h('td', { class: 'nowrap c-login', role: 'cell', 'data-l': '마지막 로그인' }, t.lastLoginAt ? fmtKst(t.lastLoginAt) : '—'),
        h('td', { class: self && !t.disabled ? 'c-act is-self' : 'c-act', role: 'cell' }, action));
    }));
  }

  async function toggleTeacher(t) {
    $('teachers-msg').hidden = true;
    if (!t.disabled) {
      const ok = await confirmDialog({
        title: `${accountLabel(t)} 계정을 비활성화할까요?`,
        body: '비활성화하면 다힘 사이트에서도 읽기 시선 기록에 들어올 수 없어요. 아이와 기록은 그대로 남고, 언제든 다시 활성화할 수 있어요.',
        ok: '비활성화',
      });
      if (!ok) return;
    }
    try {
      await api.post(`/api/admin/teachers/${t.id}/${t.disabled ? 'enable' : 'disable'}`);
      toast(t.disabled ? '계정을 다시 활성화했어요' : '계정을 비활성화했어요');
      await renderTeachers();
    } catch (err) {
      $('teachers-msg-body').textContent = err.message;
      $('teachers-msg').hidden = false;
    }
  }

  // ---- director: activity log -------------------------------------------------------------
  const audit = { rows: [], page: 0 };
  const ACTION_TONE = {
    'teacher.disable': 'warn', 'child.reassign': 'warn', 'director.cross_write': 'warn',
    'share.revoke': 'danger', 'child.delete': 'danger', 'invite.revoke': 'danger',
    'share.create': 'info', 'teacher.enable': 'info', 'invite.create': 'info',
  };
  function auditTarget(target) {
    const m = /^(child|user|session|invite):(\d+)$/.exec(target || '');
    if (!m) return target || '—';
    const id = Number(m[2]);
    if (m[1] === 'child') { const c = children.find((x) => x.id === id); return c ? c.code : `아이 #${id} (삭제됨)`; }
    if (m[1] === 'user') return accountLabel(teachers.find((x) => x.id === id));
    if (m[1] === 'session') return `측정 #${id}`;
    return `초대 #${id}`;
  }
  // "update owner=user:3" -> "update · 담당: …"; other details as stored (never personal data).
  const auditDetail = (d) => (d ? d.replace(/owner=user:(\d+)/, (_, id) => `담당: ${accountLabel(teachers.find((x) => x.id === Number(id)))}`)
    .replace(/\bdays=(\d+)\b/, '$1일') : null);

  function renderAuditRows() {
    const f = { actor: $('f-actor').value, action: $('f-action').value, from: $('f-from').value, to: $('f-to').value };
    const shown = filterAudit(audit.rows, f);
    const pg = paginate(shown, audit.page, AUDIT_PAGE);
    audit.page = pg.page;
    // On phones each row becomes a three-line entry of one list (teacher.css).
    $('audit').replaceChildren(...pg.items.map((r) => h('tr', { role: 'row' },
      h('td', { class: 'nowrap a-at', role: 'cell' }, fmtKst(r.at)),
      h('td', { class: 't-account a-who', role: 'cell' }, r.actorUserId === null ? '시스템' : accountLabel(teachers.find((t) => t.id === r.actorUserId))),
      h('td', { class: 'a-what', role: 'cell' }, tag(ACTION_TONE[r.action] || null, actionLabel(r.action))),
      h('td', { class: 'a-target', role: 'cell', 'data-l': '대상' }, auditTarget(r.target), r.detail ? h('span', { class: 'cd-muted-2' }, ` · ${auditDetail(r.detail)}`) : null))));
    const optText = (id) => { const sel = $(id); return sel.value ? sel.options[sel.selectedIndex].textContent : ''; };
    $('audit-filter-sum').textContent = auditFilterSummary(f, { actorText: optText('f-actor'), actionText: optText('f-action') });
    $('audit-empty').hidden = shown.length > 0;
    $('audit-table').hidden = shown.length === 0;
    $('audit-caption').textContent = `${pageCaption(pg, '건')} · 시각은 한국 표준시`;
    $('audit-prev').disabled = pg.page === 0;
    $('audit-next').disabled = pg.page >= pg.pages - 1;
  }

  async function renderAudit() {
    $('audit').replaceChildren(h('tr', { role: 'row' }, h('td', { colspan: 4, role: 'cell' }, h('span', { class: 'skeleton-line w60' }))));
    try {
      [audit.rows] = await Promise.all([api.get('/api/admin/audit?limit=500'), loadTeachers()]);
    } catch (err) { return fail(err); }
    const keep = (id, opts) => {
      const sel = $(id); const was = sel.value;
      sel.replaceChildren(h('option', { value: '' }, '전체'), ...opts.map(([v, t]) => h('option', { value: v }, t)));
      sel.value = opts.some(([v]) => v === was) ? was : '';
    };
    keep('f-actor', teachers.map((t) => [String(t.id), accountLabel(t)]));
    const actions = [...new Set([...Object.keys(ACTION_LABEL), ...audit.rows.map((r) => r.action)])];
    keep('f-action', actions.map((a) => [a, actionLabel(a)]));
    audit.page = 0;
    renderAuditRows();
  }

  // ---- 측정 현황 (director): the field summary per screen size, advice shown as text -------------
  async function renderField() {
    $('field-error').hidden = true;
    $('field-legacy').hidden = true;
    $('field-empty').hidden = true;
    $('field-wrap').hidden = true;
    let summary;
    try { summary = await api.get('/api/admin/field-summary'); } catch (err) {
      if (err && err.status === 401) return;
      $('field-error').hidden = false;
      return;
    }
    const v = fieldView(summary, ISSUE_TEXT);
    $('field-legacy').textContent = v.legacyNote;
    $('field-legacy').hidden = !v.legacyNote;
    $('field-empty').hidden = v.groups.length > 0;
    $('field-wrap').hidden = v.groups.length === 0;
    const cell = (cls, label, ...kids) => h('td', { class: cls, role: 'cell', 'data-l': label }, ...kids);
    $('field').replaceChildren(...v.groups.map((g) => h('tr', { role: 'row' },
      h('th', { scope: 'row', class: 'f-title', role: 'rowheader' }, g.title, h('span', { class: 'f-counts' }, g.counts)),
      cell('f-unrel', '참고용', g.unreliable),
      cell('f-issues', '많은 이유', g.issues || '없음'),
      cell('f-checks', '보정 점검', g.checks),
      cell('f-obs', '선생님 관찰', h('span', {}, g.observed), h('span', {}, g.rule1), h('span', {}, g.rule2),
        g.unseenJumps ? h('span', { class: 'f-unseen' }, g.unseenJumps) : null),
      cell('f-advice', '안내', h('span', { class: `cd-tag t-advice${{ ok: ' is-ok', warn: ' is-warn', info: ' is-info' }[g.adviceTone] || ''}` }, g.adviceLabel)))));
  }

  // ---- routing ----------------------------------------------------------------------------
  const TITLES = { list: '아이 목록', detail: '아이 상세', teachers: '선생님 관리', audit: '활동 기록', field: '측정 현황' };
  function show(view) {
    for (const v of ['list', 'detail', 'teachers', 'audit', 'field']) $(`view-${v}`).hidden = v !== view;
    $('page-head').hidden = view === 'detail';
    $('list-actions').hidden = view !== 'list' || children.length === 0;
    if (SUB[view]) $('page-sub').textContent = SUB[view];
    for (const a of document.querySelectorAll('.dh-ph-tabs .tab[data-view]')) {
      const on = a.dataset.view === view;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    siteHeader.setCrumb(TITLES[view]);
    document.title = `${TITLES[view]} - 읽기 시선 기록`;
  }

  function route() {
    if (!me) return;
    const hash = location.hash.replace(/^#\/?/, '');
    const isAdmin = me.role === 'admin';
    const m = /^child\/(\d+)(?:\/(trend|share))?$/.exec(hash);
    if (m) {
      const child = children.find((c) => c.id === Number(m[1]));
      if (child) { show('detail'); return renderDetail(child, m[2]); }
    }
    if (hash === 'teachers' && isAdmin) { show('teachers'); return renderTeachers(); }
    if (hash === 'audit' && isAdmin) { show('audit'); return renderAudit(); }
    if (hash === 'field' && isAdmin) { show('field'); return renderField(); }
    show('list');
    renderList();
    // Opened from the academy's student page and that child exists: go straight to its detail.
    if (studentId && !studentOpened) {
      studentOpened = true;
      const own = children.filter((c) => c.externalStudentId === studentId);
      if (own.length === 1) openChild(own[0].id);
    }
  }

  // ---- forms and page chrome --------------------------------------------------------------
  function setAddError(text) {
    const input = $('add-code');
    const help = $('add-code-help');
    input.setAttribute('aria-invalid', text ? 'true' : 'false');
    help.textContent = text ? `! ${text}` : '예: E-0312';
    help.classList.toggle('error-text', Boolean(text));
  }
  const openAdd = () => { $('add-card').hidden = false; setAddError(''); $('add-code').focus(); };
  $('add-open').addEventListener('click', openAdd);
  $('empty-add').addEventListener('click', openAdd);
  $('add-cancel').addEventListener('click', () => { $('add-form').reset(); $('add-card').hidden = true; setAddError(''); });

  $('add-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showMsg('');
    const code = $('add-code').value.trim();
    const initials = $('add-initials').value.trim();
    if (!code) return setAddError('아이 코드를 입력해 주세요.');
    if (!initials) { setAddError(''); $('add-initials').focus(); return showMsg('이니셜을 입력해 주세요.'); }
    const consent = $('add-consent').value;
    const group = $('add-group').value.trim();
    const note = $('add-note').value;
    try {
      await api.post('/api/children', {
        code,
        initials,
        gradeBand: $('add-band').value,
        ...(consent ? { consentDate: consent } : {}),
        ...(group ? { group } : {}),
        ...(note.trim() ? { note } : {}),
      });
      $('add-form').reset();
      $('add-card').hidden = true;
      setAddError('');
      toast(`${code}을(를) 추가했어요`);
      await load();
    } catch (err) {
      if (err.status === 409) { setAddError('이미 쓰고 있는 코드예요. 다른 코드를 입력해 주세요.'); $('add-code').focus(); } else showMsg(err.message);
    }
  });

  // Registers the academy student as a child: code, initials, grade band and consent date only
  // (never the student's real name), linked by the student number.
  $('link-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showMsg('');
    const consent = $('link-consent').value;
    try {
      await api.post('/api/children', {
        code: $('link-code').value.trim(),
        initials: $('link-initials').value.trim(),
        gradeBand: $('link-band').value,
        externalStudentId: studentId,
        ...(consent ? { consentDate: consent } : {}),
      });
      studentOpened = false;
      await load();
    } catch (err) {
      showMsg(err.message === 'code already in use' ? '이미 쓰고 있는 코드예요.' : err.message); // 409 may also be "이미 등록된 학생이에요"
    }
  });
  $('student-all').addEventListener('click', () => { studentId = null; renderList(); });

  $('search').addEventListener('input', () => { list.query = $('search').value; list.page = 0; renderList(); });
  $('missing-only').addEventListener('change', () => { list.missingOnly = $('missing-only').checked; list.page = 0; renderList(); });
  $('stale-clear').addEventListener('click', () => { list.staleOnly = false; list.page = 0; renderList(); });
  $('prev').addEventListener('click', () => { list.page -= 1; renderList(); });
  $('next').addEventListener('click', () => { list.page += 1; renderList(); });

  for (const id of ['f-actor', 'f-action', 'f-from', 'f-to']) $(id).addEventListener('change', () => { audit.page = 0; renderAuditRows(); });
  $('f-reset').addEventListener('click', () => {
    for (const id of ['f-actor', 'f-action', 'f-from', 'f-to']) $(id).value = '';
    audit.page = 0;
    renderAuditRows();
  });
  // Phones: the four filters open as a bottom sheet from "바꾸기" (Esc / 적용 / the scrim close it,
  // focus returns to 바꾸기). Wider screens show the filters in place and never open the sheet.
  const sheet = $('audit-filters');
  const sheetOpen = () => sheet.classList.contains('is-sheet');
  function setSheet(open) {
    if (open === sheetOpen()) return;
    sheet.classList.toggle('is-sheet', open);
    $('audit-scrim').hidden = !open;
    $('audit-filter-open').setAttribute('aria-expanded', open ? 'true' : 'false');
    document.body.classList.toggle('dh-m-locked', open);
    if (open) {
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      $('f-actor').focus();
    } else {
      sheet.setAttribute('role', 'group');
      sheet.removeAttribute('aria-modal');
      $('audit-filter-open').focus();
    }
  }
  $('audit-filter-open').addEventListener('click', () => setSheet(true));
  $('f-apply').addEventListener('click', () => setSheet(false));
  $('audit-scrim').addEventListener('click', () => setSheet(false));
  sheet.addEventListener('keydown', (e) => {
    if (!sheetOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); setSheet(false); return; }
    if (e.key !== 'Tab') return;
    const items = [...sheet.querySelectorAll('select, input, button')].filter((x) => x.offsetParent !== null);
    const next = siteHeader.nextFocusIndex(items.length, items.indexOf(document.activeElement), e.shiftKey);
    if (next >= 0) { e.preventDefault(); items[next].focus(); }
  });
  if (window.matchMedia) {
    const wide = window.matchMedia(`(min-width: ${PHONE_MAX_W + 1}px)`);
    if (wide.addEventListener) wide.addEventListener('change', () => { if (wide.matches && sheetOpen()) setSheet(false); });
  }
  window.addEventListener('hashchange', () => { if (sheetOpen()) setSheet(false); });

  $('audit-prev').addEventListener('click', () => { audit.page -= 1; renderAuditRows(); });
  $('audit-next').addEventListener('click', () => { audit.page += 1; renderAuditRows(); });

  // Legacy invites (ALLOW_PASSWORD_LOGIN=1 only).
  $('invite-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showMsg('');
    try {
      const { token } = await api.post('/api/admin/invites', { email: $('invite-email').value });
      $('invite-link').value = `${location.origin}/invite.html?token=${encodeURIComponent(token)}`;
      $('invite-result').hidden = false;
    } catch (err) {
      showMsg(err.status === 409 ? '이미 계정이 있는 이메일이에요.' : err.message);
    }
  });
  $('invite-copy').addEventListener('click', () => copyLink($('invite-link').value, $('invite-link')));

  // Backup (director). The whole database leaves the server, so a confirmation comes first. Fetched
  // as a blob rather than opened as a link, so a failure stays on this screen with a message.
  $('backup-download').addEventListener('click', async () => {
    const btn = $('backup-download');
    const ok = await confirmDialog({
      title: '모든 기록을 이 기기에 내려받을까요?',
      body: '아이 코드와 시선 기록이 모두 담긴 파일이 이 기기에 저장돼요. 교실 태블릿 말고 원장님 컴퓨터에서 받아 주세요.',
      ok: '내려받기',
      warn: '받은 파일은 다른 사람이 볼 수 없는 곳에 보관해 주세요.',
    });
    if (!ok) return;
    $('backup-error').hidden = true;
    btn.disabled = true;
    btn.textContent = '만드는 중…';
    try {
      const res = await fetch('/api/admin/backup.db', { credentials: 'same-origin', headers: { 'X-Backup-Confirmed': '1' } });
      if (res.status === 401) { location.href = '/index.html'; return; }
      if (!res.ok) throw new Error(`backup ${res.status}`);
      const name = /filename="?([^";]+)/.exec(res.headers.get('Content-Disposition') || '');
      const url = URL.createObjectURL(await res.blob());
      const link = h('a', { href: url, download: name ? name[1] : 'reading-backup.db', hidden: true });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast('백업 파일을 내려받았어요.');
    } catch {
      $('backup-error').hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '백업 내려받기';
    }
  });

  window.addEventListener('hashchange', () => { showMsg(''); route(); });

  (async function init() {
    renderLoadingRows();
    try { me = await api.get('/api/me'); } catch { return; } // 401 already redirected to the front page
    if (me.role === 'student') { location.replace(`/read.html?child=${me.child.id}`); return; }
    siteHeader.setRole(me.role);
    if (me.role !== 'admin' && me.launchStudentId) studentId = me.launchStudentId;
    canLink = studentId !== null && (me.role === 'admin' || me.launchStudentId === studentId);
    for (const a of document.querySelectorAll('.dh-ph-tabs .tab[data-view="teachers"], .dh-ph-tabs .tab[data-view="audit"], .dh-ph-tabs .tab[data-view="field"]')) a.hidden = me.role !== 'admin';
    // Invites are a legacy password flow (ALLOW_PASSWORD_LOGIN=1 only).
    $('admin-card').hidden = !(me.role === 'admin' && me.passwordLogin);
    await load({ refresh: true });
  })();
})();
