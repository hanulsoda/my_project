# 읽기 코치와 자동 자리 점검 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 자리 점검을 단어 읽기로 바꾸고 앉은 자세 숫자를 저장·안내하며, 믿을 만한 측정에서 읽기 문제 유형을 짚고 학원 훈련을 제안하는 선생님용 "읽기 코치"를 만든다.

**Architecture:** 코치는 새 표 없이 저장된 세션 지표에서 읽을 때마다 계산하는 순수 함수(`server/coach.js`)이고, 선생님/원장 전용 라우트와 아이 상세 화면의 한 칸으로 나온다. 자세 숫자는 기존 `calibration_json`에 `posture` 칸으로 더해 같은 검증·권한 경로를 쓴다. 단어 점검은 점 5개의 위치·계산(`dotError`)을 그대로 두고 표적 모양만 단어로 바꾼다.

**Tech Stack:** Node 22 CommonJS, express, better-sqlite3, 바닐라 JS 프런트(브라우저와 Node 양쪽에서 로드되는 IIFE 모듈), `node --test`, Playwright(가짜 카메라, `/tmp/e2e/run.js`).

**Spec:** `docs/superpowers/specs/2026-11-30-reading-coach-design.md` (원장님 승인 2026-11-30)

## Global Constraints

- 새 의존성 없음. 일반 `.js` CommonJS, `import`/`export` 금지. 시험은 `npm test` (= `node --test tests/*.test.js`) 전부 통과해야 한다.
- 화면 글은 한국어 해요체. 동적 텍스트는 `textContent`만 (`innerHTML` 금지).
- 저장·전송하는 것은 **숫자만**: 영상·이미지·얼굴 점·눈 조각·소리 없음. 단어 점검은 소리를 녹음하지 않는다.
- 코치와 자세 안내는 **선생님/원장만** 본다. 학생 세션 응답, 공개 학부모 보고서, CSV에 코치 문구를 넣지 않는다. 학생에게 점수를 보여 주지 않는다.
- `reliable: false`("참고용") 세션은 코치 입력에서 제외한다. 낱말 단위 분석은 하지 않는다(줄 단위만).
- 모든 임계값은 한 곳의 상수(`COACH`, `CALIB`)에 두고 "추정치"로 문서에 적는다. 기존 `CALIB` 거리·위치 범위(얼굴 너비 0.21~0.32, 위치 0.38~0.62 / 0.30~0.62)가 우선이고 저장된 자세가 이를 덮어쓰지 않는다.
- SSO·인증 핵심, `server/line-metrics.js` 알고리즘은 건드리지 않는다. 학생 허용 목록에는 아무것도 새로 열지 않는다(코치는 열지 않고, `calibration-profile`에 `posture` 필드만 더한다).
- 커밋 메시지 끝에 `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`와 `Claude-Session: https://claude.ai/code/session_01TbDsLBTiGXrqZ9VbrJVMCy` 두 줄. 모델 이름을 다른 곳(코드·문서)에 쓰지 않는다.

## Review Focus

1. 믿을 만한 세션이 0~2개이거나 전부 참고용인 아이: 코치가 유형을 짚지 않고 "측정이 더 필요해요"만 낸다.
2. 한 아이가 서로 다른 화면(노트북과 태블릿)에서 잰 기록이 섞임: 가장 최근 믿을 만한 세션의 화면과 15% 안인 것만 비교하고, 뺀 건수를 알린다.
3. 오래된 DB의 세션(지표에 `longDwellLines`/`lineDwellMs` 등이 없거나 빈 배열, 질 규칙으로 숨겨진 기준 지문): 코치가 오류 없이 해당 신호만 건너뛴다.
4. `posture`가 범위 밖·문자열·누락인 업로드: 그 칸만 버리고 나머지 보정 기록은 저장한다. 자세가 없는 옛 프로필도 오류 없이 동작한다.
5. 다른 선생님의 아이, 학생 세션, 공개 보고서로 코치를 요청: 같은 404/403이고 코치 내용이 새지 않는다.

---

### Task 1: `server/coach.js` — 코치 순수 함수

**Files:**
- Create: `server/coach.js`
- Test: `tests/coach.test.js`

**Interfaces:**
- Consumes: 세션 객체 `{ id:number, kind:'reference'|'new', startedAt:number, screen:{w:number,h:number}, metrics:object }` 배열(오래된 순서). `metrics`는 `applyQualityRule`을 거친 저장 지표(`reliable, wpm, completed, regressions, skippedLines, linesRead, totalLines, longDwellLines` 등; 없는 칸은 허용).
- Produces: `coachFor(sessions, trainings?) -> { status:'ok'|'need_more', comparable:number, excluded:number, findings:Finding[], progress:Progress }` 와 상수 `COACH`.
  - `Finding = { id:'regressions'|'skips'|'slow'|'long_lines'|'incomplete', text:string, evidence:string, trainingKey:string }`
  - `Progress = { status:'better'|'same'|'worse'|'hold', parts:{ speed, regressions, skips }` 각각 같은 상태 문자열 `}`
  - `COACH = { MIN_RELIABLE:3, RECENT:3, HOLD_IN:2, REGRESSION_RATE:0.35, SKIP_RATE:0.15, SLOW_RATIO:0.75, LONG_LINE_RATE:0.25, CHANGE_RATIO:0.15, SCREEN_DIFF_RATIO:0.15 }` (모두 추정치, `Object.freeze`)

규칙(코드로 옮길 결정만):
- 비교 기준 화면 = **가장 최근 `reliable` 세션의 `screen`**. 그 화면과 가로·세로 각각 15% 이내인 `reliable` 세션만 `comparable`. 나머지 `reliable` 세션 수가 `excluded`.
- `comparable.length < MIN_RELIABLE` → `status:'need_more'`, `findings:[]`, `progress.status:'hold'`.
- 신호는 `comparable` 중 **최근 RECENT개** 가운데 `HOLD_IN`개 이상에서 성립할 때만 `findings`에 넣는다:
  - `regressions`: `regressions / max(1, linesRead) >= REGRESSION_RATE`
  - `skips`: `skippedLines / max(1, totalLines) >= SKIP_RATE`
  - `long_lines`: `longDwellLines.length / max(1, linesRead) >= LONG_LINE_RATE` (배열이 없거나 비면 그 세션은 성립 안 함)
  - `incomplete`: `completed === false`
  - `slow`: 기준 지문(`kind==='reference'`) 세션 중 가장 최근 것의 `wpm <= SLOW_RATIO × (그 이전 기준 지문 세션 wpm의 중앙값)`이고 이전 기준 지문이 2개 이상일 때 (이 신호만 최근 3개 규칙을 쓰지 않음)
- `progress`: `comparable`이 `2*RECENT`개 이상일 때만. 최근 RECENT개의 중앙값을 그 앞 RECENT개의 중앙값과 비교해 `|변화| / 이전값 < CHANGE_RATIO`이면 `same`, 속도는 늘면 `better`, 되돌아가기 비율·건너뜀 비율은 줄면 `better`(반대는 `worse`). `speed`는 기준 지문만(최근·이전 각 2개 이상, 아니면 `hold`). 전체 `status`는 세 부분 중 `worse`가 하나라도 있으면 `worse`, 아니면 `better`가 하나라도 있으면 `better`, 부분이 모두 `hold`이면 `hold`, 그 외 `same`.
- `text`는 쉬운 말 한 문장(해요체, 낱말을 안다고 주장하지 않음), `evidence`는 근거 숫자 한 줄(예: `최근 3번 중 2번, 읽은 줄 10줄당 되돌아가기 4번 안팎`). 문구는 `server/coach.js` 안의 표 한 곳.

- [ ] **Step 1: 실패하는 시험 쓰기** — `tests/coach.test.js`에 헬퍼 `mk(over)`(믿을 만한 기본 세션: `reliable:true, wpm:120, completed:true, regressions:0, skippedLines:0, linesRead:10, totalLines:10, longDwellLines:[]`, `screen:{w:1280,h:800}`)를 두고 시험 이름과 단언:
  - `need_more with fewer than 3 reliable comparable sessions` — 믿을 만한 2개 + 참고용 5개 → `status==='need_more'`, `findings.length===0`
  - `unreliable sessions never produce findings` — 참고용 세션에만 `regressions:9`가 있어도 `findings` 비어 있음
  - `regressions finding needs 2 of the latest 3` — 3개 중 2개가 `regressions:4`(`linesRead:10`) → `findings.map(f=>f.id)`에 `'regressions'`; 1개만이면 없음
  - `skips`, `long_lines`, `incomplete` 각각 같은 방식 1개씩
  - `slow compares reference sessions only` — 기준 지문 wpm 120,120,80 → `slow`; 새 지문의 낮은 wpm만 있으면 `slow` 없음
  - `other-screen sessions are excluded and counted` — 3개는 1280x800, 2개는 820x1180 → `comparable===3`, `excluded===2`
  - `metrics without optional fields do not throw` — `longDwellLines` 없는 세션, `totalLines` 없는 세션
  - `progress is hold below 6 comparable sessions; better when speed and regressions improve over 6`
  - `COACH is frozen`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/coach.test.js` / Expected: FAIL (`Cannot find module '../server/coach'`)
- [ ] **Step 3: `server/coach.js` 구현** — 위 시그니처와 규칙대로. 순수 함수(입출력·DB 없음), `module.exports = { coachFor, COACH }`.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/coach.test.js` / Expected: 모두 PASS
- [ ] **Step 5: 커밋** — `git add server/coach.js tests/coach.test.js && git commit -m "feat: coachFor, the rule-based reading coach (pure function)"` (+ 두 trailer 줄)

---

### Task 2: 코치 라우트와 훈련 연결표

**Files:**
- Create: `server/coach-trainings.js`, `server/routes/coach.js`
- Modify: `server/app.js` (라우트 마운트, `calibration-profile` 마운트 근처 줄 101)
- Test: `tests/coach-route.test.js` (기존 `tests/calibration.test.js`의 앱·로그인 헬퍼 패턴을 따른다)

**Interfaces:**
- Consumes: `coachFor` (Task 1); `scopeOf`, `NOT_FOUND` (`server/routes/children.js`); `applyQualityRule` (`server/metrics.js`); `read_sessions` 열 `id, kind, started_at, screen_w, screen_h, metrics_json`.
- Produces: `GET /api/children/:id/coach` → `200 { status, comparable, excluded, findings:[{id, text, evidence, training:{name, href}|null}], progress }`; 없는/남의 아이 `404 NOT_FOUND`; 학생 세션은 기존 가드(`app.js`)가 막는다. `TRAININGS` = `{ [trainingKey]: { name:string, href:string } }` (`server/coach-trainings.js`, `module.exports = { TRAININGS }`).
- 초기 `TRAININGS`(원장님이 고칠 수 있음, 이름·주소는 `docs`에 함께 적는다): `regressions` → 끊어 읽기 `/reading/chunking/slash_practice.php`, `skips` → "손가락·자로 줄 따라 읽기" (주소 없음 `null`), `slow` → 세 가지 깊이로 읽기 `/students/reading3/`, `long_lines` → "그 줄을 선생님과 같이 보고 모르는 낱말 확인" (주소 없음), `incomplete` → "짧은 지문부터 집중 시간 늘리기" (주소 없음).

- [ ] **Step 1: 실패하는 시험 쓰기** — 시험 이름과 단언:
  - `teacher gets the coach for their own child` — 믿을 만한 세션 3개(DB에 직접 삽입, `regressions` 높음) → `200`, `findings[0].id==='regressions'`, `findings[0].training.href` 가 `TRAININGS.regressions.href`
  - `teacher B gets 404 for teacher A's child, same body as unknown id`
  - `director can read any child's coach`
  - `student session is refused` — `/api/children/<own child>/coach`가 `403`(또는 기존 가드가 주는 거절)이고 본문에 `findings` 없음
  - `unauthenticated is 401/403 like other child routes`
  - `parent report and csv export never contain coach text` — 공개 보고서 응답 JSON과 CSV 문자열에 `'findings'`와 각 `text` 없음
  - `old-schema session rows without optional metrics do not break the route`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/coach-route.test.js` / Expected: FAIL (404 for the missing route)
- [ ] **Step 3: 구현** — `createCoachRouter({ db })`: 아이 소유 확인(교사 자기 아이/원장 전체, 다른 경우 `404`), 세션을 오래된 순으로 읽어 `{id, kind, startedAt, screen:{w:screen_w,h:screen_h}, metrics: applyQualityRule(JSON.parse(metrics_json))}`로 만들어 `coachFor`에 넘기고, 각 `finding.trainingKey`를 `TRAININGS`로 풀어 `training`으로 바꿔 응답한다. `app.js`에서 `app.use('/api/children/:id/coach', createCoachRouter({ db }))`.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/coach-route.test.js tests/children.test.js tests/calibration.test.js` / Expected: 모두 PASS
- [ ] **Step 5: 커밋** — `feat: GET /api/children/:id/coach (teacher/director only)`

---

### Task 3: 서버가 `posture`를 검증·저장·돌려준다

**Files:**
- Modify: `server/routes/sessions.js` (`validateCalibration`, 줄 27~48), `server/routes/calibration.js` (응답에 `posture`)
- Test: `tests/calibration.test.js`

**Interfaces:**
- Consumes: 업로드 본문 `calibration.posture`.
- Produces: 저장 형식 `calibration.posture = { faceW:number, cx:number, cy:number } | null` (모두 `0 < v <= 1`로 검사, 소수 셋째 자리로 반올림, 틀리면 `posture`만 `null`로 두고 나머지 보정 기록은 그대로 저장). `GET /api/children/:id/calibration-profile`: 선생님·원장 응답과 **학생 응답 모두** `posture`를 포함(`null` 가능). 학생 응답의 다른 필드는 그대로(세션 id·지문 없음).

- [ ] **Step 1: 실패하는 시험 쓰기**:
  - `valid posture is stored rounded to 3 decimals and returned by the profile`
  - `out-of-range, string, array or partial posture is dropped, the rest of the calibration is kept`
  - `calibration without posture still validates and the profile has posture null`
  - `student profile response has posture but still no sessionId, passageId or kind`
  - `old rows (calibration_json without posture) are read without error`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/calibration.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — `validateCalibration`이 `posture`를 별도 함수로 검사해 `posture` 칸을 만들고, `calibration.js`의 `base`에 `posture: c.posture ?? null`.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/calibration.test.js tests/migrations.test.js tests/csv-export.test.js` / Expected: PASS (CSV에 `posture` 열을 추가하지 않는다)
- [ ] **Step 5: 커밋** — `feat: store and serve a numbers-only posture with the calibration`

---

### Task 4: 클라이언트가 자세를 기록하고 보조 안내를 낸다

**Files:**
- Modify: `public/js/calib-check.js` (`calibrationRecord`, 새 순수 함수 `postureHint`, `CALIB`에 `POSTURE_NEAR` 상수), `public/js/ready-check.js` (`startPostureCheck`가 마지막 안정 얼굴 상자를 돌려줌, 안내 한 줄 표시), `public/js/read.js` (자세 기록을 보정 기록에 담기, 프로필을 `profile=` 없는 선생님 시작에서도 읽기), `public/read.html` (안내 줄 요소 하나)
- Test: `tests/calib-check.test.js`

**Interfaces:**
- Consumes: Task 3의 `profile.posture`; `faceBox()`가 만드는 `{cx, cy, w}`.
- Produces: `calibrationRecord(result, { attempts, screen, sizeMode, checkedAt, posture })` — `posture:{faceW, cx, cy}|null`을 기록에 그대로 담는다. `postureHint(saved, now, screenSaved, screenNow, readyScreen, t = CALIB) -> string|null` — `saved`/`now`는 `{faceW, cx, cy}`; 아래 규칙. `CALIB.POSTURE_NEAR = 0.04`(추정치: 저장 자세와 이 값 이상 다르면 안내). `startPostureCheck(...)`가 반환하는 객체에 `lastBox() -> {cx, cy, w}|null`.
- `postureHint` 규칙: 현재 `readyScreen !== 'good'`(기존 절대 범위가 조정을 요구)이거나 `saved`/`now`가 없거나 `screenDiffers(screenSaved, screenNow)`이면 `null`. 그 외에 얼굴 너비 차이 `> POSTURE_NEAR`이면 `'지난번보다 조금 더 가까이 앉아 보세요'`(작을 때)/`'지난번보다 조금 더 멀리 앉아 보세요'`(클 때), 아니면 중심 위치 차이 `> POSTURE_NEAR`이면 방향 문구(`'지난번처럼 조금 오른쪽으로'` 등 위치 문구 4종, 거울 처리는 `positionCard`와 같게), 모두 가까우면 `null`.

- [ ] **Step 1: 실패하는 시험 쓰기** (`tests/calib-check.test.js`):
  - `calibrationRecord carries posture and null posture`
  - `postureHint is null when the absolute check is not good` (절대 범위가 조정을 요구하면 보조 안내 숨김)
  - `postureHint is null when screens differ by more than 15%`
  - `postureHint says closer / farther when face width differs by more than POSTURE_NEAR`
  - `postureHint is null when the saved posture is within POSTURE_NEAR`
  - `postureHint is null for a missing saved posture`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/calib-check.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 순수 함수와 상수를 `calib-check.js`에, 연결 코드를 `ready-check.js`/`read.js`에. 합격한 점검 때의 `lastBox()` 값을 `posture`로 보정 기록에 넣는다(점검에 실패하면 `posture`도 넣지만 서버는 프로필을 합격 건만 돌려줌). 프로필 읽기는 학생과 같이 `calibration-profile`을 호출하고 `404`는 "없음"으로 처리한다. 안내 줄은 `ready-title` 아래 `ready-profile` 근처에 두며 `textContent`만 쓴다.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/calib-check.test.js tests/frontend.test.js tests/mobile.test.js` / Expected: PASS
- [ ] **Step 5: 커밋** — `feat: record the sitting posture and add a saved-posture hint on 자리 잡기`

---

### Task 5: 단어로 읽는 정확도 점검

**Files:**
- Modify: `public/js/calib-check.js` (`CALIB.CHECK_WORDS`, 새 순수 함수 `pickCheckWords`), `public/js/ready-check.js` (`runDotCheckWith`에서 점 대신 단어를 표시), `public/css/read.css` (단어 표적 모양), `public/read.html` 필요 시
- Test: `tests/calib-check.test.js`

**Interfaces:**
- Consumes: 기존 `CALIB.DOTS`(위치 5곳), `dotError`, `checkResult`(변경 없음).
- Produces: `CALIB.CHECK_WORDS: string[]`(아이가 쉽게 읽는 2~3글자 명사, 20개 이상, 중복 없음, 구현자가 고름); `pickCheckWords(n:number, rand:() => number = Math.random) -> string[]`(서로 다른 n개, 입력 `n`이 풀보다 크면 풀 크기까지). 점검 안내 문구를 `'단어를 소리 내어 읽어요'`로 바꾼다(소리는 녹음하지 않는다).
- 표적 좌표 = 단어 글자 상자의 중심(기존 점 좌표와 같은 곳). 나머지(점당 1.2초, 처음 400 ms 버림, 합격 = 세로 오차 < 줄 간격 0.5배)는 바꾸지 않는다.

- [ ] **Step 1: 실패하는 시험 쓰기**:
  - `pickCheckWords returns n distinct words from CHECK_WORDS`
  - `pickCheckWords is deterministic for a seeded rand`
  - `pickCheckWords caps at the pool size`
  - `CHECK_WORDS has no duplicates and only 2-3 Hangul syllables`
  - `checkResult and dotError are unchanged` (기존 시험이 이미 있으면 통과 유지만 확인)
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/calib-check.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — `runDotCheckWith`가 `pickCheckWords(CALIB.DOTS.length)`로 단어를 고르고 각 표적에 단어를 크게(글자 크기는 점 크기와 비슷한 눈에 띄는 크기, 감속 모션 설정이면 움직임 없음) 가운데 정렬해 보여 준다. 단어는 `textContent`로만 넣는다. 진행 점(`check-pip`)과 결과 화면은 그대로.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/calib-check.test.js tests/camera-guard.test.js` / Expected: PASS
- [ ] **Step 5: 커밋** — `feat: the accuracy check shows words to read instead of dots`

---

### Task 6: 아이 상세에 "읽기 코치" 칸

**Files:**
- Modify: `public/js/teacher-view.js` (순수 함수 `coachView`), `public/js/children.js` (`renderDetail`, 줄 694~745 근처에 칸 추가), `public/teacher.html` 또는 CSS 파일(해당 칸 스타일, 학원 스킨 토큰 사용), 모바일 레이아웃
- Test: `tests/metrics-view.test.js` 또는 새 `tests/coach-view.test.js`

**Interfaces:**
- Consumes: Task 2의 `GET /api/children/:id/coach` 응답.
- Produces: `coachView(coach) -> { title:string, note:string, rows:[{ text:string, evidence:string, training:{name,href}|null }], progressLabel:string }`. `note`는 항상 `'숫자는 추정이에요. 선생님이 아이를 보며 함께 판단해 주세요.'`로 시작하고, `need_more`이면 `'측정이 더 필요해요'`, `excluded>0`이면 `다른 화면 크기 기록 N건은 비교에 쓰지 않았어요`를 덧붙인다. `progressLabel`: `better→'나아지고 있어요'`, `same→'비슷해요'`, `worse→'조금 어려워졌어요'`, `hold→'판단하기엔 기록이 부족해요'`.

- [ ] **Step 1: 실패하는 시험 쓰기**: `coachView` 4종(`need_more`, 유형 2개+진행 `better`, `excluded` 있음, 훈련 `null`), `note`가 항상 추정 안내로 시작, `href`가 `/`로 시작하는 학원 내부 주소일 때만 링크 대상(그 밖의 값은 `training.href`를 `null` 처리).
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/coach-view.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 순수 함수는 `teacher-view.js`, 화면 연결은 `children.js`: 상세를 열 때 코치를 가져와(실패해도 칸만 숨기고 나머지 상세는 그대로) 칸을 그린다. 훈련은 링크(새 탭), 근거는 작은 글씨. 휴대폰에서도 줄 바꿈이 깨지지 않게 한다(`mobile.test.js`가 지키는 규칙 유지). 모든 텍스트 `textContent`.
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS
- [ ] **Step 5: 커밋** — `feat: 읽기 코치 panel on the child page`

---

### Task 7: 종단 확인과 문서

**Files:**
- Modify: `docs/accuracy-protocol.md` (10절 신설: 코치 규칙·임계값·같은 조건 비교·한계, 단어 점검·자세 저장 요약, "추정치, 실측 후 재정"), `docs/operations.md` (훈련 연결표 위치 `server/coach-trainings.js`와 고치는 방법), `docs/superpowers/specs/2026-11-30-reading-coach-design.md` (상태를 "구현됨(날짜)"로)
- Test: Playwright `/tmp/e2e/run.js` 시나리오(저장소 밖 스크립트, 기존 방식)

- [ ] **Step 1: Playwright 가짜 카메라 시나리오 확인** — 단어 점검 합격 경로·불합격(재시도, 두 번째 실패 시 자리 잡기로) 경로, 저장된 자세가 있을 때 보조 안내가 나오고 절대 범위가 "조정"일 때는 숨는지, 코치 칸이 데스크톱·모바일 폭에서 보이는지(믿을 만한 세션 3개를 DB에 넣어 `regressions` 짚음 확인).
- [ ] **Step 2: 전체 시험** — Run: `npm test` / Expected: 전부 PASS (실패 수 0). 실패가 있으면 보고하고 고친다. 테스트를 건너뛰어 통과시키지 않는다.
- [ ] **Step 3: 문서 갱신** 후 `git add -A docs` 로 커밋 — `docs: reading coach, word check and saved posture`
- [ ] **Step 4: 푸시** — `git push -u origin ccr-d047b660-c42kqg`
