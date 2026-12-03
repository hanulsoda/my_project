# 실측 현황판과 관찰 기록 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 선생님이 측정마다 본 것을 두 번의 탭으로 남기고, 참고용 이유가 저장·표시되며, 원장이 기기별 측정 현황과 5절 권고를 보고 식별 값 없는 실측 자료를 내려받을 수 있게 한다.

**Architecture:** 판단 로직은 새 순수 모듈 `server/validation.js`(일치 판정, 현황 집계, 권고)에 두고 원장 전용 admin 라우트 두 개가 이를 쓴다. 관찰은 `read_sessions.observation_json`, 참고용 이유는 기존 `metrics_json` 안의 `issues`에 싣는다(줄 분석 알고리즘과 `reliable` 판단은 불변). 화면은 기존 선생님·원장 페이지(`children.html`)와 측정 끝 화면의 선생님 전용 영역에만 더한다.

**Tech Stack:** Node 22 CommonJS, express, better-sqlite3, 브라우저 IIFE 모듈(`window.ReadingApp`), `node --test`, Playwright 가짜 카메라(`/tmp/e2e`).

**Spec:** `docs/superpowers/specs/2026-12-03-field-validation-design.md` (원장님 승인 2026-12-03, 5.5절이 빌더 검토 결정). 판정 규칙의 원문: `docs/accuracy-protocol.md` 3·5절.

## Global Constraints

- 새 의존성 없음. 서버는 일반 `.js` CommonJS, 브라우저 모듈은 기존 IIFE 방식. `npm test`(= `node --test tests/*.test.js`) 전부 통과.
- 화면 글은 한국어 해요체, 동적 텍스트는 `textContent`만(`innerHTML` 금지).
- **줄 분석 알고리즘과 `reliable` 판단 불변**: `server/line-metrics.js`는 이미 계산하는 이유 코드를 결과에 싣기만 한다. 기존 `tests/line-metrics*.test.js`, `tests/line-scenarios*.test.js`가 그대로 통과해야 한다.
- 이 단계의 모든 것은 **선생님/원장 전용**: `observation`과 `issues`는 학생 응답, 공개 학부모 보고서(`/api/report/:token`), 아이 추이(`/trend`), 기존 CSV(`/api/children/export.csv`)에 나오지 않는다. 관찰 입력은 숨겨진 수치(참고용 세션의 읽은 줄 수 등)를 드러내지 않는다.
- 기준값(`LINE_RELIABLE_MIN`, `COACH`, `CALIB`, `FILL.TUNE`)은 바꾸지 않는다. 권고는 안내일 뿐이다.
- 실측 자료 파일에는 식별 값(코드·이니셜·학생 번호·메모·세션 id·지문 id)과 시선 샘플을 넣지 않는다. 기기 이름·브라우저 정보(UA)는 저장하지 않는다.
- SSO·인증 핵심과 학생 허용 목록은 건드리지 않는다.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`와 `Claude-Session: https://claude.ai/code/session_01TbDsLBTiGXrqZ9VbrJVMCy` 두 줄. 모델 이름을 코드·문서에 쓰지 않는다.

## Review Focus

1. 새 `issues` 칸이 공개 학부모 보고서·추이·학생 응답으로 새지 않는다(지표를 통째로 내보내는 곳이 있다: `server/routes/reports.js:64,133`) — Task 1 시험.
2. 예전 기록(낱말 단위, `issues` 없음, `reliable` 없음)이 섞인 실제 DB에서 현황 집계가 오류 없이 그 기록을 빼고 건수만 알린다 — Task 2 시험.
3. 자료가 얇을 때 권고가 항상 `need_data`이고, 경계(정확히 10개·10%·50%)에서 문서대로 판정한다 — Task 2 시험.
4. 선생님 B가 선생님 A의 세션에 관찰을 쓸 수 없고, 선생님은 원장 전용 현황·내려받기를 열 수 없다 — Task 3 시험.
5. 관찰 저장이 실패(네트워크·403)해도 측정 끝 화면과 기록 카드가 멈추지 않고 그 칸만 되돌린다 — Task 4 (브라우저 확인은 Task 6).

---

### Task 1: 참고용 이유 `issues`를 지표에 싣고 공개 응답에서 뺀다

**Files:**
- Modify: `server/line-metrics.js`(결과에 `issues`; 여러 쪽은 `combinePages`에서 합침), `server/metrics.js`(`applyQualityRule`가 `issues` 유지, 새 `publicMetrics`), `server/routes/reports.js:64,133`(공개·추이 응답은 `publicMetrics`)
- Test: `tests/line-metrics.test.js`, `tests/metrics.test.js`, `tests/reports.test.js`

**Interfaces:**
- Produces: `computeLineMetrics(...)`의 결과에 항상 `issues: string[]`(믿을 만하면 `[]`; `opts.debug` 없이도). 이유 코드는 `reliabilityIssues`가 내는 문자열 그대로(`quality`, `lines-at-screen-edge`, `edge-clamped`, `off-text`, `no-sweep`, `no-progression`, `thin-passes`, `passes-per-line`, `regressions-incomplete`, `unsupported-anomaly`, `nothing-read`, 데이터 없음은 `no-data` 등). 여러 쪽: 쪽마다의 이유를 처음 나온 순서로 중복 없이 합친 배열. `reliable === (issues.length === 0)` 관계 유지.
- `applyQualityRule(metrics)`: `issues`를 지우지 않는다(이유 코드는 수치가 아님).
- 새 `publicMetrics(metrics) -> object`(`server/metrics.js`, export): `applyQualityRule` 결과에서 `issues`를 뺀 복사본. 학부모 보고서(`session.metrics`)와 추이 계산은 이것만 쓴다.

- [ ] **Step 1: 실패하는 시험 쓰기**
  - `line-metrics`: `a reliable session has issues []`, `an unreliable session lists its reason codes without debug`(기존 참고용 시나리오 하나에서 `issues.length > 0`이고 `reliable === false`), `multi-page issues are the union in first-seen order without duplicates`, `reliable equals issues.length === 0 over the existing scenario seeds`(기존 시나리오 헬퍼를 한 묶음 돌려 관계 확인)
  - `metrics`: `applyQualityRule keeps issues`, `publicMetrics drops issues and still hides line figures for reference-only`
  - `reports`: `the public report and the trend never contain issues`(참고용 세션을 올린 뒤 실제 `/api/report/:token`과 `/api/children/:id/trend` 응답 문자열에 `"issues"` 없음), `the staff session list still carries issues`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/line-metrics.test.js tests/metrics.test.js tests/reports.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — `computeOnePage`가 `metrics.issues = issues`를 넣고 `combinePages`가 합친다(디버그 경로는 그대로). `emptyLineMetrics`에 `issues: []`가 아니라 "데이터 없음" 경로는 기존 디버그의 `['no-data']`와 같게 한다.
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS (기존 줄 분석 시험 불변)
- [ ] **Step 5: 커밋** — `feat: sessions keep their 참고용 reason codes (staff only)`

---

### Task 2: `server/validation.js` — 일치 판정, 현황 집계, 권고

**Files:**
- Create: `server/validation.js`
- Test: `tests/validation.test.js`

**Interfaces:**
- Consumes: 행 객체 `{ childId:number, startedAt:number, screen:{w,h}, kind, level:string|null, aid:string|null, metrics:object(저장된 원본, 숨김 규칙 전), calibration:object|null, observation:{completed:true|false|null, jumps:'none'|'some'|null}|null }`.
- Produces (모두 순수, `module.exports`):
  - `VALIDATION = Object.freeze({ MIN_OBSERVED: 10, MIN_CHILDREN: 3, RULE1_MAX: 0.10, RULE2_MIN: 0.50, BUCKET_PX: 50, TOP_ISSUES: 3 })`
  - `agreement(metrics, observation) -> 'agree'|'disagree'|null`: `observation`이 없거나 두 값이 모두 `null`이면 `null`. `completed`(불리언) ↔ `metrics.completed`. `jumps==='none'` ↔ `regressions===0 && skippedLines===0`, `'some'` ↔ 그 반대. 비교한 것 중 하나라도 다르면 `'disagree'`. 지표에 그 칸이 없으면 그 비교는 건너뛴다.
  - `isLineSession(metrics) -> boolean`: `detail === 'line'`이고 `typeof reliable === 'boolean'`.
  - `screenBucket(screen) -> string`: 가로·세로를 `BUCKET_PX` 단위로 반올림한 `'W×H'`(예 `820×1180` → `'800×1200'`).
  - `fieldSummary(rows) -> { legacy:number, groups: Group[] }`. `legacy` = `isLineSession`이 아닌 행 수(표에서 제외). `Group = { bucket, sessions, children, aided, unreliableRate, topIssues:[{code,count}], checks:{n, passRate, medianVErrPx}, observed, rule1:{n, disagree, rate}, rule2:{n, agree, rate}, advice:'need_data'|'keep'|'raise'|'lower_check' }`, 세션 수 많은 순(같으면 `bucket` 문자열 순).
  - `fieldRows(rows, rand = Math.random) -> object[]`: 내려받기용 행(스펙 5.4의 열 이름 그대로), `child_no`는 아이 id를 `rand`로 섞은 순서의 1부터 번호, `date`는 `YYYY-MM-DD`(KST), 식별 값 없음. 예전 방식 행도 포함(없는 칸은 빈 값).
- 규칙(스펙 5.5):
  - `unreliableRate` = 참고용 세션 수 ÷ 세션 수. `topIssues`: 참고용 세션의 `issues` 코드별 건수(세션마다 코드 한 번), `issues`가 없거나 빈 참고용 세션은 `unknown`.
  - `checks`: `calibration`이 있는 세션, `passRate` = 합격 ÷ n, `medianVErrPx` = `vErrPx` 중앙값(없으면 `null`).
  - `observed` = `agreement`가 `null`이 아닌 세션 수.
  - `rule1`: 믿을 만하고 `agreement`가 `null`이 아닌 세션 n, 그중 `disagree` 수, `rate`(n이 0이면 `null`).
  - `rule2`: 참고용이고 `issues`가 정확히 `['quality']`이며 `agreement`가 `null`이 아닌 세션 n, 그중 `agree` 수, `rate`.
  - `advice`: ① `rule1.n < MIN_OBSERVED` 이거나 그 rule1 세션들의 서로 다른 아이가 `MIN_CHILDREN` 미만 → `need_data` ② `rule1.rate > RULE1_MAX` → `raise` ③ `rule2.n >= MIN_OBSERVED && rule2.rate > RULE2_MIN` → `lower_check` ④ 그 외 `keep`. 정확히 10%·50%는 넘은 것이 아니다.

- [ ] **Step 1: 실패하는 시험 쓰기** (`tests/validation.test.js`):
  - `agreement: all combinations of completed × jumps × metrics, nulls skipped, both null gives null, missing metric fields skipped`
  - `screenBucket rounds to 50 px`, `isLineSession rejects legacy and missing reliable`
  - `fieldSummary: legacy rows are counted apart and never enter a group`
  - `fieldSummary: unreliableRate, topIssues with unknown, checks median and pass rate, aided count`
  - `advice need_data under 10 observed reliable sessions, and with 10 from only 2 children`
  - `advice raise at 2/10 disagree (20%), not at exactly 1/10 (10%)`
  - `advice lower_check needs 10 observed quality-only sessions and more than 50% agree; exactly 5/10 is keep; non-quality issues never count toward rule 2; sessions without issues never count`
  - `advice raise wins over lower_check`
  - `groups are sorted by sessions desc`, `empty input gives { legacy: 0, groups: [] }`
  - `fieldRows: exact column set from the spec, no identifying keys, child_no is a shuffled 1..n stable inside one call, date is KST day, unreliable sessions keep their figures`
  - `VALIDATION is frozen`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/validation.test.js` / Expected: FAIL (모듈 없음)
- [ ] **Step 3: 구현** — 위 시그니처·규칙. 입력을 바꾸지 않는다.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/validation.test.js` / Expected: PASS
- [ ] **Step 5: 커밋** — `feat: validation module (agreement, field summary, advice, field rows)`

---

### Task 3: 관찰 저장과 원장 라우트

**Files:**
- Modify: `server/db.js`(`observation_json TEXT` 열: `CREATE TABLE`과 `addColumn`), `server/routes/sessions.js`(`PATCH /api/sessions/:id`가 `observation`도 받음; 목록·상세 JSON에 `observation`), `server/routes/admin.js`(`GET /field-summary`, `GET /field-data.csv`)
- Test: `tests/migrations.test.js`, `tests/sessions.test.js`, `tests/admin.test.js`

**Interfaces:**
- Consumes: Task 2 `fieldSummary`, `fieldRows`; 기존 `csv` 도우미(`server/csv.js`), `audit`, `getPassage`.
- Produces:
  - `PATCH /api/sessions/:id` 본문: `{ note }`, `{ observation }` 또는 둘 다(둘 다 없으면 400, 기존 메시지 유지 가능). `observation` = `null`(지우기) 또는 `{ completed: true|false|null, jumps: 'none'|'some'|null }`(그 밖의 키·값은 400). 저장 형식 `{ completed, jumps, at: now }`; 두 값이 모두 `null`이면 `NULL`로 저장. 응답 `{ id, note, observation }`(바꾼 것과 현재 값). 권한·404·감사(`auditCrossWrite`, 동작 이름 `session.observation`)는 메모와 같다.
  - 선생님/원장 세션 목록·상세 JSON에 `observation: {completed, jumps, at}|null`. 학생 응답·보고서·기존 CSV에는 없음.
  - `GET /api/admin/field-summary` → `fieldSummary(rows)` 그대로(JSON). 행은 모든 아이의 모든 세션에서 만든다(`level` = `getPassage(passage_id)?.level ?? null`).
  - `GET /api/admin/field-data.csv` → `text/csv; charset=utf-8`, 첨부 파일 이름 `field-data.csv`, 첫 줄은 스펙 5.4의 열 이름. 감사 기록 `director.field_export`. `Cache-Control: no-store`.

- [ ] **Step 1: 실패하는 시험 쓰기**:
  - `migration adds observation_json on an old-schema database and is idempotent`
  - `teacher saves an observation; list and detail return it; both-null clears it; null clears it`
  - `bad observation shapes are 400 (extra key, string completed, jumps 'x', array, number)` / `a body with neither note nor observation is 400` / `note-only PATCH keeps working unchanged`
  - `teacher B gets 404 for teacher A's session; a director write leaves an audit row; a student session is refused`
  - `observation never appears in the student upload response, the public report, the trend or the children CSV`
  - `field-summary and field-data.csv are director-only (teacher 403, student refused, anonymous 401)`
  - `field-summary reflects stored sessions (one group, counts) and legacy rows`
  - `field-data.csv has exactly the spec header, one row per session, no code/initials/student number/note/session id/passage id anywhere in the body, and writes an audit row`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/migrations.test.js tests/sessions.test.js tests/admin.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 위 시그니처. 검증 함수 `validateObservation(raw)`는 `sessions.js`에 두고 export.
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS
- [ ] **Step 5: 커밋** — `feat: teacher observations on sessions, director field summary and data export`

---

### Task 4: 선생님 화면 — "선생님이 본 것"과 참고용 이유 한 줄

**Files:**
- Create: `public/js/issue-text.js`
- Modify: `public/js/children.js`(기록 카드), `public/js/read.js` + `public/read.html`(측정 끝 화면 `s-finish`의 선생님 전용 영역), `public/children.html`(스크립트 태그), `public/css/teacher.css`, `public/css/read.css`
- Test: `tests/issue-text.test.js`, `tests/frontend.test.js`(연결 스모크)

**Interfaces:**
- Consumes: Task 3의 `PATCH /api/sessions/:id` `{observation}`와 세션 JSON의 `observation`, `metrics.issues`; 선생님 업로드 응답의 `id`.
- Produces:
  - `issueText(issues: string[]|undefined) -> { reason:string, tip:string }|null` (`public/js/issue-text.js`, `module.exports`와 `window.ReadingApp`): 믿을 만하면(`[]`) `null`; `issues`가 없으면 `{reason:'이유를 알 수 없어요', tip:'"다시 분석"을 누르면 이유가 나와요'}`; 첫 번째 아는 코드의 쉬운 말과 권하는 행동(코드별 문구는 구현자가 `ISSUE_TEXT` 표에 정함, 모든 코드에 항목; 모르는 코드는 일반 문구). 문구는 해요체, 진단·단정 표현 없음.
  - `observationLabel(observation) -> string`(같은 파일): 저장된 값을 한 줄로(`끝까지 읽음 · 건너뜀·되돌아감 없음` 등, 없으면 `''`).
  - 기록 카드: 참고용이면 이유 한 줄(`reason — tip`). 모든 줄 단위 기록에 "선생님이 본 것" 두 묶음: `끝까지 읽었나요?` [예][아니요][못 봤어요], `줄을 건너뛰거나 되돌아갔나요?` [없었어요][있었어요][못 봤어요]. 누르면 즉시 `PATCH`(두 값을 함께 보냄), 실패하면 그 묶음을 이전 값으로 되돌리고 한 줄로 알림. 누른 상태는 `aria-pressed`.
  - 측정 끝 화면(`s-finish`): 선생님/원장 세션일 때만 같은 두 묶음을 보여 준다(업로드 응답의 `id` 사용, 수치·참고용 여부는 보여 주지 않음). 학생 세션에는 없다.

- [ ] **Step 1: 실패하는 시험 쓰기**: `issueText covers every code reliabilityIssues can produce`(코드 목록을 `server/line-metrics.js` 소스에서 `issues.push('...')` 정규식으로 뽑아 모두 항목이 있는지), `issueText null for [], unknown wording for missing issues and unknown codes, never throws on odd input`, `observationLabel for all 9 combinations`, 연결 스모크(이름에 smoke 명시): `children.js sends {observation} via PATCH and reverts on failure`, `read.html finish screen observation block is teacher-only`, `read.js never shows metrics on the finish screen`.
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/issue-text.test.js tests/frontend.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 위 규칙. 모든 텍스트 `textContent`, 버튼은 44 px 이상(휴대폰 폭 규칙 유지).
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS
- [ ] **Step 5: 커밋** — `feat: teachers record what they saw and see why a session is 참고용`

---

### Task 5: 원장 화면 — "측정 현황" 탭과 실측 자료 내려받기

**Files:**
- Modify: `public/children.html`(탭 `data-view="field"` `data-admin-only`, 뷰 영역), `public/js/children.js`(`renderField`), `public/js/teacher-view.js`(`fieldView`), `public/css/teacher.css`
- Test: `tests/field-view.test.js`, `tests/mobile.test.js`(필요 시)

**Interfaces:**
- Consumes: Task 3 `GET /api/admin/field-summary`, `/api/admin/field-data.csv`; Task 4 `ISSUE_TEXT`의 쉬운 말(이유 이름 표시용).
- Produces: `fieldView(summary) -> { legacyNote:string, groups:[{ title, counts, unreliable, issues, checks, observed, rule1, rule2, adviceLabel, adviceTone }] }`(순수, `teacher-view.js`). 문구:
  - `legacyNote`: `legacy > 0`이면 `예전 방식 기록 N건은 빼고 셌어요. "다시 분석"하면 들어와요.` 아니면 `''`.
  - `title`: `화면 800×1200`; `counts`: `측정 N번 · 아이 M명 · 읽기 도움 켠 측정 K번`.
  - `adviceLabel`: need_data→`아직 자료가 부족해요 (관찰을 적은 믿을 만한 측정 10번·아이 3명이 필요해요)`, keep→`지금 기준을 유지해도 돼요`, raise→`기준을 올리는 것을 검토해 주세요 (믿을 만하다고 나온 측정 중 관찰과 다른 것이 10%를 넘어요)`, lower_check→`기준을 내릴 수 있는지 실측 자료로 확인해 주세요 (참고용 중 관찰과 맞은 것이 절반을 넘어요)`; `adviceTone`: `muted|ok|warn|info`.
  - 비율은 `N번 중 M번 (P%)` 꼴, 분모 0은 `아직 없음`.
  - 화면 맨 위 안내: `이 숫자는 안내예요. 기준값은 자동으로 바뀌지 않아요.` 내려받기 버튼 `실측 자료 내려받기 (숫자만)`과 그 옆 한 줄 `아이 이름·코드는 들어가지 않고, 참고용 측정의 수치도 이 파일에는 들어 있어요.` 표는 1280 폭, 휴대폰 폭에서는 묶음마다 카드.
- 탭은 원장에게만 보인다(기존 `data-admin-only` 처리와 `#field` 해시 라우팅을 선생님 관리·활동 기록과 같은 방식으로).

- [ ] **Step 1: 실패하는 시험 쓰기**: `fieldView labels for each advice`, `ratios and zero denominators`, `legacy note`, `unknown advice or odd summary never throws`, `issue names use the plain wording`, 연결 스모크: `the field tab is admin-only and the download link points to /api/admin/field-data.csv`.
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/field-view.test.js` / Expected: FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS
- [ ] **Step 5: 커밋** — `feat: director's 측정 현황 tab with advice and the field-data download`

---

### Task 6: 브라우저 종단 확인과 문서

**Files:**
- Modify: `docs/accuracy-protocol.md`(3절: 손으로 적는 표 대신 관찰 입력과 현황 탭; 5절: 판정에 쓰는 화면과 내려받기, 권고의 뜻과 한계 — 규칙 2는 이유가 품질 하나뿐인 세션만, `lower_check`는 검토 안내), `docs/operations.md`(선생님: 관찰 적는 법, 원장: 현황 탭 읽는 법, 실측 자료를 내려받아 넘기는 법), 스펙 상태 줄
- Test: `/tmp/e2e/` 새 스크립트(저장소 밖, `/tmp/e2e/run-aids.js` 방식, 격리 DB)

- [ ] **Step 1: 가짜 카메라 브라우저 확인**(각각 PASS/FAIL, 스크린샷 `/tmp/e2e/shots/field-*.png`): ① 선생님 세션으로 측정을 끝내면 끝 화면에 두 묶음이 보이고 누르면 저장되어 아이 페이지 기록 카드에 같은 값이 보인다; 학생 세션 끝 화면에는 없다; 끝 화면에 수치·참고용 표시가 없다 ② 기록 카드에서 값을 바꾸면 저장되고, `PATCH`를 500으로 막으면 이전 값으로 돌아가고 알림이 뜬다 ③ 참고용 기록 카드에 이유 한 줄이 보인다(DB에 `issues`가 있는 참고용 행을 넣어 확인) ④ 원장 계정에서 측정 현황 탭이 1280과 390 폭에서 가로 스크롤 없이 보이고(여러 묶음·권고 4종을 DB 행으로 만들어 확인), 선생님 계정에는 탭이 없다 ⑤ 내려받은 CSV의 머리글이 스펙과 같고 본문에 아이 코드·이니셜이 없다.
- [ ] **Step 2: 전체 시험** — Run: `npm test` / Expected: 전부 PASS(개수 보고).
- [ ] **Step 3: 문서 갱신**, 스펙 상태를 "구현됨(날짜)"로.
- [ ] **Step 4: 커밋** — `docs: field validation (observations, reasons, director summary, data export)`
