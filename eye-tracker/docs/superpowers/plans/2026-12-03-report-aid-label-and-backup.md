# 보고서 읽기 도움 표시와 백업 내려받기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 도움을 켠 측정의 학부모 보고서가 그 사실을 말하고 속도 띠 측정의 속도 숫자를 내보내지 않으며, 원장이 로그인 값이 빠진 DB 사본을 화면에서 내려받는다.

**Architecture:** 보고서는 공개 API가 `session.aid`를 더해 주고(속도 띠면 `wpm`을 `null`로), 화면의 순수 함수(`metrics-view.js`, `charts.js`)가 문구를 정한다. 백업은 새 모듈 `server/backup.js`가 온라인 백업으로 임시 사본을 만들어 로그인 표를 비우고, 원장 전용 admin 라우트가 감사 기록을 남긴 뒤 내려보낸다.

**Tech Stack:** Node 22 CommonJS, express, better-sqlite3, 브라우저 IIFE 모듈(`window.ReadingApp`), `node --test`, Playwright(`/tmp/e2e`).

**Spec:** `docs/superpowers/specs/2026-12-03-report-aid-label-and-backup-design.md` (원장님 승인 2026-12-03)

## Global Constraints

- 새 의존성 없음. `npm test`(= `node --test tests/*.test.js`) 전부 통과.
- 보고서 문구는 합니다체(4.2절 문구 그대로), 원장 화면 문구는 해요체(4.4절 문구 그대로). 동적 텍스트는 `textContent`만.
- 공개 보고서 응답은 칸 단위로 고른 값만: 새로 나가는 것은 `session.aid` 하나다. `issues`, 세션·아이 id, 메모는 계속 나가지 않는다.
- 도움 없는 측정의 보고서는 글자 하나 바뀌지 않는다(기존 `tests/metrics-view.test.js`, `tests/reports.test.js`가 그대로 통과).
- 백업은 원장 전용. 내려보내는 사본에 `auth_sessions`, `student_sessions`, `invites`, `password_resets` 행이 없어야 하고, 원본 DB는 건드리지 않는다. 임시 파일은 응답 뒤 남기지 않는다.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`와 `Claude-Session: https://claude.ai/code/session_01TbDsLBTiGXrqZ9VbrJVMCy` 두 줄. 모델 이름을 코드·문서에 쓰지 않는다.

## Review Focus

1. 속도 띠 측정의 `wpm`이 응답 본문 어디에도 숫자로 남지 않는다(지표를 통째로 내보내는 `publicMetrics` 뒤에서 지운다) — Task 1 시험.
2. `wpm`이 `null`인 지표로 화면 함수가 `NaN`·`0`을 보이지 않는다 — Task 1 시험.
3. 백업을 받은 뒤에도 원장의 지금 로그인이 살아 있다(삭제가 사본에만 적용) — Task 2 시험.
4. 선생님·학생·비로그인이 백업을 받을 수 없다 — Task 2 시험.
5. 백업 실패·중단 때 임시 폴더가 남지 않고 화면의 버튼이 되돌아온다 — Task 2 시험(서버), Task 3 브라우저 확인(화면).

---

### Task 1: 보고서의 읽기 도움 표시

**Files:**
- Modify: `server/routes/reports.js` (`q.report`, `report.get('/:token')`)
- Modify: `public/js/metrics-view.js` (`aidNote`, `reportTiles`, `glanceSentence`), `public/js/charts.js` (`trendSentence`)
- Modify: `public/report.html` (`#aid-banner`), `public/js/report.js`
- Test: `tests/reports.test.js`, `tests/metrics-view.test.js`

**Interfaces:**
- Produces: 응답 `session.aid: 'none'|'chunks'|'pace'|'both'`; `aidNote(aid) -> string|null`; `reportTiles(m, previousWpm, aid = 'none')`; `glanceSentence(m, isFirst, aid = 'none')`; `trendSentence(points, { referenceOnly, aided })`.

- [ ] **Step 1: 실패하는 시험** — `tests/reports.test.js`에 "report: aid label" 하위 시험: 같은 아이에게 `aid`가 `chunks`, `pace`, `both`, 없음(NULL로 직접 UPDATE)인 측정을 만들어 각각 공유한다.
  - `chunks` → `session.aid === 'chunks'`, `typeof session.metrics.wpm === 'number'`
  - `pace`, `both` → `session.aid`가 그대로, `session.metrics.wpm === null`, 응답 원문에 원래 `wpm` 숫자 문자열이 없음
  - NULL 행 → `session.aid === 'none'`, `wpm` 유지; 모든 응답에 `issues` 없음
- [ ] **Step 2: 실패하는 시험** — `tests/metrics-view.test.js`:
  - `aidNote('none') === null`; `chunks`/`pace`/`both`는 설계 4.2절 문장과 정확히 같음
  - `reportTiles(lineOk, 91.6)`와 `reportTiles(lineOk, 91.6, 'none')`이 `deepEqual`
  - `reportTiles(lineOk, 91.6, 'chunks')[0]` → 값은 반올림한 속도, 설명 `읽기 도움을 켠 기록`
  - `reportTiles({ ...lineOk, wpm: null }, 91.6, 'pace')[0]` → `{ value: '—', caption: '속도 띠를 켜서 표시하지 않습니다' }`, `unit` 없음; 나머지 네 타일은 도움 없음과 같음 (`both`도 같음)
  - `glanceSentence(done, false, 'chunks')` === `읽기 도움을 켜고 전체 8줄을 끝까지 읽었고, 1분에 약 99어절을 읽었습니다. 앞 줄로 되돌아간 횟수는 2번, 건너뛴 줄은 1줄이었습니다.`; `isFirst`가 true여도 같은 문장
  - `glanceSentence({ ...done, wpm: null }, true, 'pace')` === `읽기 도움을 켜고 전체 8줄을 끝까지 읽었습니다. 앞 줄로 되돌아간 횟수는 2번, 건너뛴 줄은 1줄이었습니다.`; 끝까지 못 읽은 경우는 `전체 8줄 중 6줄을 읽었습니다.`; 어느 결과에도 `NaN`·`null` 문자열 없음
  - `trendSentence([r(1, 98), r(2, 104)], { referenceOnly: false, aided: true })` === `이번 측정은 읽기 도움을 켠 기록이라 추이에 넣지 않았습니다. 도움 없이 기준 지문을 읽은 기록 2건만 표시합니다.`; `[]` → `… 도움 없이 기준 지문을 읽은 기록이 아직 없습니다.`; `referenceOnly: true, aided: true`는 기존 참고용 문장
- [ ] **Step 3: 시험이 실패하는지 확인** — `node --test tests/reports.test.js tests/metrics-view.test.js`
- [ ] **Step 4: 구현** — 서버: `q.report`에 `s.aid` 추가, `publicMetrics(...)` 결과에서 `pace`/`both`면 `wpm = null`. 화면 함수는 Interfaces대로. `report.html`에 참고용 배너 다음 `#aid-banner`(제목 고정 `읽기 도움을 켜고 읽은 기록입니다`, `#aid-note`). `report.js`: `aid = data.session.aid || 'none'`을 세 함수에 넘기고, 도움을 켠 측정은 `previous`를 비교에 쓰지 않으며, 배너를 `aidNote(aid)`로 채운다.
- [ ] **Step 5: 통과 확인** — `npm test`
- [ ] **Step 6: Commit** — `feat: parent report says when a reading aid was on and hides the paced speed`

### Task 2: 원장 백업 내려받기

**Files:**
- Create: `server/backup.js`, `tests/backup.test.js`
- Modify: `server/routes/admin.js` (`GET /backup.db`), `public/children.html` (선생님 관리 화면의 "자료 백업" 칸), `public/js/children.js`, `public/js/teacher-view.js` (`ACTION_LABEL`), `public/css/teacher.css`(필요할 때만)

**Interfaces:**
- Produces: `makeDownloadCopy(db, tmpRoot = os.tmpdir()) -> Promise<{ dir, file, bytes }>`; `STRIPPED_TABLES = ['auth_sessions', 'student_sessions', 'invites', 'password_resets']`; `GET /api/admin/backup.db`; 감사 동작 `director.backup_download`.

- [ ] **Step 1: 실패하는 시험** — `tests/backup.test.js`(`startTestServer` 사용; 아이 1명·측정 1건·초대 1건을 만들어 둔다):
  - 원장 `GET /api/admin/backup.db` → 200, `content-disposition`이 `/attachment; filename="reading-backup-\d{8}\.db"/`, `cache-control: no-store`, 본문이 `SQLite format 3\0`로 시작
  - 받은 바이트를 임시 파일로 써서 better-sqlite3로 열면: `children`·`read_sessions`·`users` 행 수가 원본과 같고, `STRIPPED_TABLES` 네 표가 모두 0행, `pragma journal_mode`가 `delete`, `integrity_check`가 `ok`
  - 받은 뒤 같은 쿠키로 `GET /api/admin/teachers`가 200(원본 로그인 유지), 원본 `invites`에 행이 남아 있음
  - `audit_log`에 `director.backup_download` 한 줄, `detail`이 `bytes=<받은 크기>`
  - 선생님 쿠키 403, 쿠키 없음 401; 둘 다 감사 기록이 늘지 않음
  - 응답 뒤 `os.tmpdir()`에 `reading-backup-`로 시작하는 폴더가 요청 전보다 늘지 않음(짧게 기다린 뒤 확인)
  - `makeDownloadCopy(db, '/없는/경로')`가 거부되고 그 경로에 아무것도 남기지 않음
  - `ACTION_LABEL['director.backup_download'] === '전체 백업 내려받음'`
  - `children.html` 원문: `#backup-download` 버튼과 `#backup-error`가 `view-teachers` 안에 있고, `children.js` 원문에 `/api/admin/backup.db`가 있음
- [ ] **Step 2: 실패 확인** — `node --test tests/backup.test.js`
- [ ] **Step 3: 구현** — `server/backup.js`는 설계 4.3절 1~4. 라우트는 사본 → 감사 기록 → `res.download(file, name, 정리)`; 날짜는 `kstDay`와 같은 방식(UTC+9)에서 `-`를 뺀 8자리. 화면: 버튼 → `confirmDialog`(4.4절 문구) → `fetch('/api/admin/backup.db', { credentials: 'same-origin' })` → `blob` → 임시 `<a download>` 클릭; 그동안 버튼 잠금·`만드는 중…`; `!res.ok`나 예외면 `#backup-error`를 보이고 버튼 복구.
- [ ] **Step 4: 통과 확인** — `npm test`
- [ ] **Step 5: Commit** — `feat: director can download a database backup without login tokens`

### Task 3: 문서와 브라우저 확인

**Files:**
- Modify: `docs/operations.md`(6절 백업: 화면에서 받기·권장 주기·복구, 13절: 보고서 표시), 설계 문서 상태 줄

- [ ] **Step 1:** `/tmp/e2e`의 가짜 카메라 방식으로 서버를 띄워 (a) `chunks`·`pace` 측정의 공개 보고서를 태블릿 세로(820×1180)와 휴대폰(390×844)에서 찍어 배너·타일·문장을 눈으로 확인, (b) 원장 화면에서 버튼 → 확인 창 → 파일이 저장되는지, 서버가 500을 낼 때 오류 문구와 버튼 복구를 확인한다.
- [ ] **Step 2:** 문서를 실제 동작대로 고친다. 확인하지 못한 것(실제 서버 복구)은 미확인으로 적는다.
- [ ] **Step 3:** `npm test` → Commit `docs: report aid label and backup download`
