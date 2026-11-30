# 읽기 도움(끊어 읽기 표시·속도 띠)과 도움 효과 비교 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 선생님이 측정 때 읽기 도움(끊어 읽기 표시, 속도 띠)을 고르면 읽기 화면이 시선과 무관하게 돕고, 코치가 같은 아이의 도움 있음/없음 기록을 같은 조건으로 비교해 보여 준다.

**Architecture:** 두 도움은 낱말 상자와 배치를 건드리지 않는 순수 시각 겹침(절대 위치 `/` 표시, 줄 뒤 띠)이다. 도움 종류는 `read_sessions.aid`에 이름만 저장하고, `server/coach.js`가 도움 없음 기록으로 기존 신호를 계산하며 도움별 효과(`aidEffect`)와 띠 기준 속도(`paceBase`)를 더한다.

**Tech Stack:** Node 22 CommonJS, express, better-sqlite3, 브라우저 IIFE 모듈(`window.ReadingApp`), `node --test`, Playwright 가짜 카메라(`/tmp/e2e`).

**Spec:** `docs/superpowers/specs/2026-11-30-reading-aids-design.md` (원장님 승인 2026-11-30). 앞 단계 명세·계획: `…-reading-coach-design.md`, `…-reading-coach.md`(구현됨).

## Global Constraints

- 새 의존성 없음. 일반 `.js` CommonJS(서버), 브라우저 모듈은 기존 IIFE 방식. `npm test`(= `node --test tests/*.test.js`) 전부 통과.
- 화면 글은 한국어 해요체, 동적 텍스트는 `textContent`만(`innerHTML` 금지).
- **낱말 상자와 배치 불변**: `layoutPassage`, `planReading`/`planFill`, `server/line-metrics.js`를 바꾸지 않는다. `/` 표시와 띠는 절대 위치 겹침이며 같은 지문의 업로드 낱말 상자가 도움 켬/끔에서 같아야 한다.
- 저장은 **이름뿐**: `aid` ∈ `none|chunks|pace|both`. 영상·이미지·소리 없음.
- `aid`는 선생님/원장 응답에만 나온다. 학생 응답, 공개 학부모 보고서, CSV에 넣지 않는다. 학생 세션의 업로드는 `aid`를 무시하고 `none`으로 저장한다.
- 모든 임계값은 상수(`CHUNK`, `PACE`, `COACH`)에 추정치로 둔다. 도움 효과는 원인이 아니라 "같은 조건 기록의 차이(추정)"로만 말하고, 기록이 모자라면 `hold`.
- SSO·인증 핵심과 학생 허용 목록은 건드리지 않는다.
- 커밋 메시지 끝에 `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`와 `Claude-Session: https://claude.ai/code/session_01TbDsLBTiGXrqZ9VbrJVMCy` 두 줄. 모델 이름을 코드·문서에 쓰지 않는다.

## Review Focus

1. 도움 켠 기록이 기존 코치 신호·진행·`need_more`·`excluded`를 오염시키지 않는다 (Task 1 시험: 도움 기록에만 되돌아가기가 많아도 `findings` 비어 있음).
2. 조작된 `aid` 값(`'x'`, 숫자, 배열, 대문자)과 학생의 업로드 `aid`는 `none`으로 저장된다 (Task 2).
3. 표시와 띠가 낱말 상자를 움직이지 않는다 — 문장 끝·마지막 두 낱말·한 글자 어미는 표시하지 않고, 같은 지문의 상자 배열이 도움 켬/끔에서 같다 (Task 3 단위, Task 7 브라우저).
4. 여러 쪽 지문에서 띠가 쪽마다 처음부터 다시 시작하고, 읽기가 끝나거나 취소되면 띠 겹침이 남지 않는다 (Task 5).
5. 코치 요청(`paceBase`)이 실패하거나 기록이 없으면 아이 화면에는 오류 없이 학년군 기본 속도로 진행한다 (Task 5).

---

### Task 1: `server/coach.js` — 도움 기록 분리, `aidEffect`, `paceBase`

**Files:**
- Modify: `server/coach.js`
- Test: `tests/coach.test.js`

**Interfaces:**
- Consumes: 기존 세션 객체에 새 칸 `aid: 'none'|'chunks'|'pace'|'both'|null`(없거나 `null`/`'none'`은 도움 없음).
- Produces: `coachFor(sessions)`의 반환에 `aidEffect: AidEffect[]`, `paceBase: { wpm:number|null, screen:{w:number,h:number}|null }` 추가. `AidEffect = { aid:'chunks'|'pace'|'both', status:'better'|'same'|'worse'|'mixed'|'hold', parts:{ speed, regressions, skips }, withN:number, withoutN:number }`. `COACH`에 `AID_MIN: 3`(도움 기록 최소·비교 창 크기), `PACE_MIN_REF: 2` 추가(동결 유지).

규칙(스펙 5.4·5.6, 코드로 옮길 결정만):
- **기존 계산은 도움 없음 기록만**: `reliable` 이면서 `aid`가 없거나 `'none'`인 것만 `comparable`/`excluded`/신호/진행/`need_more`의 입력이다. 기준 화면도 가장 최근 믿을 만한 **도움 없음** 세션의 화면. 도움 있는 기록은 제외 건수에도 세지 않는다.
- `aidEffect`: 기준 화면과 15% 안인 믿을 만한 세션만. 도움 종류마다 그 종류의 기록이 1개 이상일 때만 항목을 만든다. 항목마다 **그 종류의 최근 `AID_MIN`개**와 **도움 없음(같은 화면 묶음) 최근 `AID_MIN`개**를 비교한다. 어느 쪽이든 `AID_MIN`개 미만이면 `status:'hold'`(parts 모두 `hold`). `need_more`(도움 없음 기록 `MIN_RELIABLE` 미만)이면 `aidEffect: []`.
- 부분 판단: 되돌아가기·건너뜀은 기존 `compare`의 비율 중앙값 차이와 `MIN_RATE_DELTA`(이하이면 같음) 규칙 그대로. 속도: `chunks`만 계산 — 두 그룹이 함께 읽은 **가장 최근 기준 지문 하나**(`passageId`)에서 그룹마다 `PACE_MIN_REF`개 이상이고 15% 규칙, 아니면 `hold`. `pace`·`both`의 속도는 항상 `hold`.
- 종합(`status`)은 기존 진행과 같은 규칙(worse만 있음→worse, better만→better, 둘 다→mixed, 모두 hold→hold, 그 외 same).
- `paceBase.wpm`: 기준 화면 묶음의 믿을 만한 **도움 없음 기준 지문(`kind==='reference'`)** 세션 중 최근 3개에서 `PACE_MIN_REF`개 이상이면 그 `wpm` 중앙값(반올림), 아니면 `null`. `paceBase.screen` = 기준 화면(도움 없음 믿을 만한 세션이 없으면 `null`). `need_more`여도 계산한다.

- [ ] **Step 1: 실패하는 시험 쓰기** (`tests/coach.test.js`, 기존 `mk` 헬퍼 재사용, `mk({aid:'chunks'})` 지원 확인):
  - `aid sessions never create findings or change need_more` — 도움 없음 기록 2개 + `aid:'chunks'` 기록 5개(되돌아가기 높음) → `status==='need_more'`, `findings` 비어 있음, `excluded===0`
  - `aid sessions do not count in excluded` — 다른 화면의 도움 기록은 `excluded`에 안 들어감
  - `aidEffect is hold with fewer than 3 aid or 3 plain sessions`
  - `aidEffect compares the latest 3 of each arm (not the whole history)` — 오래된 도움 없음 기록이 나빠도 최근 3개만 반영됨
  - `chunks better when regressions fall by more than 0.05; same at or under the floor` (경계 0.05 이하=same)
  - `pace and both keep speed hold, status from regressions and skips only`
  - `chunks speed uses one shared latest reference passage with 2+ per arm, else hold`
  - `aidEffect only lists aid kinds that have sessions` / `aidEffect is [] when need_more`
  - `paceBase.wpm is the median of the last 3 plain reference sessions, null under 2, screen is the reference screen`
  - 기존 시험 전부 통과 유지
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/coach.test.js` / Expected: FAIL (aidEffect undefined 등)
- [ ] **Step 3: 구현** — `coachFor`가 입력을 `plain`(도움 없음)과 `aided`로 나누고 기존 흐름은 `plain`만 쓰도록. `aidEffect`/`paceBase`는 새 작은 함수로 분리(`aidEffectFor`, `paceBaseFor`). 기존 `compare`·`sameRefPassage` 재사용.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/coach.test.js` / Expected: 모두 PASS
- [ ] **Step 5: 커밋** — `feat: coach separates aided sessions, adds aidEffect and paceBase`

---

### Task 2: 서버가 `aid`를 검증·저장·돌려주고 코치 라우트가 새 값을 낸다

**Files:**
- Modify: `server/db.js`(줄 ~111 `addColumn('read_sessions', 'aid', 'TEXT')`, `CREATE TABLE`에도 열), `server/routes/sessions.js`(업로드 검증, 세션 목록·상세 JSON), `server/routes/coach.js`(세션 객체에 `aid`, 응답에 `aidEffect`·`paceBase`)
- Test: `tests/migrations.test.js`, `tests/coach-route.test.js`, `tests/calibration.test.js`(업로드 헬퍼가 있는 파일에 `aid` 시험 추가)

**Interfaces:**
- Consumes: Task 1의 `coachFor` 반환 형태.
- Produces: 업로드 본문 `aid`(문자열). 서버 저장값: `none|chunks|pace|both|NULL`(없으면 `NULL`). `validateAid(raw, isStudent) -> 'none'|'chunks'|'pace'|'both'`: 정확히 일치하는 소문자 문자열 4종만 인정, 그 밖·학생(`!req.user`)은 `'none'`. 선생님/원장 응답의 세션 객체에 `aid: 'none'|'chunks'|'pace'|'both'`(NULL은 `'none'`). `GET /api/children/:id/coach` 응답에 `aidEffect`, `paceBase` 포함.

- [ ] **Step 1: 실패하는 시험 쓰기**:
  - `migration adds read_sessions.aid on an old-schema database and is idempotent` (옛 스키마 DB에서 두 번 실행)
  - `teacher upload stores a valid aid and the session list/detail return it`
  - `invalid aid values (x, 1, array, object, CHUNKS, empty, null) are stored as none`
  - `student upload ignores aid and stores none`
  - `aid never appears in the student response, the parent report or the CSV` (실제 응답 검사)
  - `coach route passes aid to coachFor and returns aidEffect and paceBase` (믿을 만한 도움 없음 기준 지문 3개 + chunks 3개를 DB에 넣어 `aidEffect[0].aid==='chunks'`, `paceBase.wpm` 숫자)
  - `old rows with NULL aid are treated as none`
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/migrations.test.js tests/coach-route.test.js tests/calibration.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 위 시그니처대로. 코치 라우트의 세션 쿼리에 `aid`를 더하고(`NULL`은 그대로 넘김), 응답 매핑에서 `aidEffect`/`paceBase`를 통과시킨다.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/migrations.test.js tests/coach-route.test.js tests/calibration.test.js tests/children.test.js tests/csv-export.test.js` / Expected: PASS
- [ ] **Step 5: 커밋** — `feat: store the reading aid per session and serve aidEffect/paceBase`

---

### Task 3: 끊어 읽기 표시 — `public/js/chunks.js`

**Files:**
- Create: `public/js/chunks.js`
- Modify: `public/css/read.css`(표시 모양), `public/read.html`(스크립트 태그, 다른 모듈과 같은 방식)
- Test: `tests/chunks.test.js`

**Interfaces:**
- Produces: `CHUNK`(동결 상수), `chunkEnds(words: string[]) -> number[]`(`/`를 그릴 낱말 인덱스, 오름차순, 중복 없음), `applyChunkMarks(spans: Element[], ends: number[]) -> void`(해당 `span`에 클래스 `chunk-end`를 더함). `window.ReadingApp`과 `module.exports` 양쪽에 내보냄.
- 규칙(스펙 5.1): 쉼표로 끝난 낱말; 모호하지 않은 여러 글자 연결 어미로 끝난 낱말(`지만`, `는데`, `니까`, `면서`, `으며`/`며`, `거나`, `해서`, `하고` — 목록은 구현자가 `CHUNK.ENDINGS`에 확정하되 한 글자 끝 `고/서/면`은 불가, 낱말이 3글자 미만이면 불가); 접속어(`그러나, 그래서, 하지만, 그리고, 따라서, 또한, 그런데` 등) 낱말; 단, 문장 끝(`. ? !`) 낱말·각 문장의 마지막 두 낱말은 표시하지 않고, 표시 사이에 낱말 2개 이상, 낱말 3개당 표시 1개 이하(`CHUNK.MIN_GAP: 2`, `CHUNK.MAX_PER_WORDS: 3`).
- CSS: `.w.chunk-end { position: relative }` 와 `.w.chunk-end::after`에 `/`를 **절대 위치**로 낱말 오른쪽 틈에(오른쪽 `-0.4em` 안팎), `pointer-events:none`, 스킨 토큰 색. 배치를 바꾸는 속성(`margin`, `padding`, `width` 등) 금지.

- [ ] **Step 1: 실패하는 시험 쓰기** (`tests/chunks.test.js`):
  - `marks after a comma word and after a multi-syllable connective ending`
  - `does not mark one-syllable endings (고/서/면) or words shorter than 3 characters`
  - `does not mark sentence-final words or the last two words of a sentence`
  - `respects min gap 2 and at most one mark per 3 words`
  - `marks after a conjunction word`
  - `returns sorted unique indexes and handles empty and one-word input`
  - `CHUNK is frozen`
  - `read.css adds no layout properties to .chunk-end` (CSS 소스에서 `.chunk-end` 블록에 `margin|padding|width|display` 없음 확인)
  - 실제 풀 문장 몇 개(`data/passages.json`의 기준 지문)에서 표시 개수가 낱말 수의 1/3 이하
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/chunks.test.js` / Expected: FAIL (모듈 없음)
- [ ] **Step 3: 구현** — 위 시그니처와 규칙. 순수 함수와 DOM 한 줄(`classList.add`)만.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/chunks.test.js tests/frontend.test.js` / Expected: PASS
- [ ] **Step 5: 커밋** — `feat: chunkEnds and /-mark rendering that never moves a word box`

---

### Task 4: 속도 띠 — `public/js/pace-band.js`

**Files:**
- Create: `public/js/pace-band.js`
- Modify: `public/css/read.css`(띠), `public/read.html`(스크립트 태그)
- Test: `tests/pace-band.test.js`

**Interfaces:**
- Produces: `PACE`(동결: `LEAD_MS:1500, MIN_LINE_MS:1200, MAX_LINE_MS:8000, GAIN:1.0, DEFAULT_WPM:{elementary:80, middle:120, high:150}, SCREEN_DIFF_RATIO:0.15`), `paceSchedule(lineWordCounts: number[], wpm: number) -> number[]`(줄마다 머무름 ms = 낱말 수 ÷ wpm × 60000을 `[MIN_LINE_MS, MAX_LINE_MS]`로 자름, `wpm`이 유한 양수 아니면 기본 120 사용), `paceWpm(paceBase, screenNow, gradeBand) -> { wpm:number, source:'records'|'default' }`(`paceBase.wpm`이 유한 양수이고 `paceBase.screen`이 현재 화면 `{w,h}`과 가로·세로 각각 15% 이내면 `records`(× `GAIN`, 반올림), 아니면 학년군 기본값), `startPaceBand(doc: Document, lines: {top:number,left:number,width:number,height:number}[], dwellsMs: number[], opts?: { reduced?: boolean }) -> { stop(): void }`.
- `startPaceBand`: 읽는 줄 높이의 부드러운 배경 띠 한 개를 `position:fixed`로 만들어 `doc.body`에 붙이고, `LEAD_MS` 뒤 첫 줄에서 시작해 `dwellsMs[i]`씩 머무르며 줄을 따라 내려간다(`opts.reduced`이면 이동 애니메이션 없이 줄이 바뀔 때 위치만 바꿈). 마지막 줄이 끝나면 띠를 감춘다. `stop()`은 타이머를 모두 지우고 띠를 DOM에서 제거(여러 번 불러도 안전). 띠 요소는 `pointer-events:none`, `aria-hidden`, 글자 뒤(`z-index` 낮게)이며 배치를 바꾸지 않는다.

- [ ] **Step 1: 실패하는 시험 쓰기** (`tests/pace-band.test.js`):
  - `paceSchedule scales with word count and clamps to min and max`
  - `paceSchedule falls back to the default wpm for 0, NaN, negative`
  - `paceWpm uses records when paceBase.wpm is positive and the screen is within 15%`
  - `paceWpm falls back to the grade default for null wpm, missing screen, a screen more than 15% different, an unknown grade band (middle)`
  - `PACE is frozen with the spec values`
  - `startPaceBand with a fake document: appends one band, moves per dwell, stop() removes it and is idempotent, nothing left after the last line` (가짜 타이머/문서, `setTimeout` 주입 대신 `globalThis.setTimeout`을 스텁하고 `finally`에서 복원)
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/pace-band.test.js` / Expected: FAIL (모듈 없음)
- [ ] **Step 3: 구현** — 위 시그니처. 순수 함수 3개와 DOM/타이머 한 함수.
- [ ] **Step 4: 통과 확인** — Run: `node --test tests/pace-band.test.js tests/frontend.test.js tests/mobile.test.js` / Expected: PASS
- [ ] **Step 5: 커밋** — `feat: pace band (schedule, grade/records speed, overlay) that never moves a word box`

---

### Task 5: `read.js` — 도움 선택 적용과 업로드

**Files:**
- Modify: `public/js/read.js`(`aid` 쿼리, 표시·띠 적용과 정리, `paceBase` 요청, 업로드 `aid`), `public/read.html`(선생님 전용 한 줄 `ready-aid`)
- Test: `tests/frontend.test.js`(또는 기존 read.js 연결을 검사하는 시험 파일)

**Interfaces:**
- Consumes: Task 3 `chunkEnds`·`applyChunkMarks`, Task 4 `paceSchedule`·`paceWpm`·`startPaceBand`, Task 2 업로드 `aid`와 `GET /api/children/:id/coach`의 `paceBase`.
- Produces: `read.html?child=…&aid=none|chunks|pace|both`(어떤 입구든). 규칙:
  - 학생 세션은 `aid`를 읽지 않고 항상 `none`. 모르는 값은 `none`.
  - `chunks|both`: 지문이 그려진 직후(쪽마다) 그 쪽 낱말 `span.w`에 `chunkEnds`(낱말 배열)로 `applyChunkMarks`.
  - `pace|both`: 선생님 세션이 시작 때 `GET /api/children/:id/coach`를 불러 `paceBase`를 얻고(실패·404·`paceBase` 없음은 조용히 `null` 취급) `paceWpm`으로 속도를 정한다. `beginReading()`에서 지문이 보이는 순간 쪽의 줄 사각형(낱말 상자를 `line`별로 묶어 위·왼쪽·너비·높이)으로 `startPaceBand`를 시작하고, **쪽이 바뀔 때, 읽기가 끝날 때, 취소·오류로 화면이 바뀔 때** `stop()`을 부른다(띠 겹침이 결과·실패 화면에 남지 않음).
  - 선생님에게만 보이는 한 줄(`ready-aid`): `선생님: 읽기 도움 끊어 읽기 표시` / `속도 띠 80 낱말/분 (기본값)` / `(기록 기준)` 등. `textContent`만.
  - 업로드 payload에 `aid`(`none|chunks|pace|both`)를 넣는다.

- [ ] **Step 1: 실패하는 시험 쓰기** — 기존 시험 파일의 방식(소스 검사 + 가능한 순수 부분)으로: `read.js reads aid only for staff and defaults to none`, `read.js sends aid in the upload payload`, `read.js stops the pace band on page change, finish and error` (소스에서 `stop()` 호출 위치), `ready-aid line exists in read.html and is teacher-only`, `a failed coach request leaves the child screen without an error` (소스상 `catch`가 null 처리). 소스 정규식 시험은 연결 확인용 스모크임을 시험 이름에 명시.
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/frontend.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 위 규칙대로 `read.js`의 `beginReading`/`showFillText` 주변에 얇게 연결. 새 큰 함수를 만들지 말고 기존 흐름에 호출을 더한다. 동작은 Task 7의 브라우저 확인으로 검증된다.
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS
- [ ] **Step 5: 커밋** — `feat: reading screen applies chunk marks and the pace band and uploads the aid`

---

### Task 6: 선생님 화면 — 도움 선택 칸과 "읽기 도움 효과" 블록

**Files:**
- Modify: `public/js/children.js`(선택 칸, 링크 `href`, 효과 블록), `public/js/teacher-view.js`(`coachView`에 `aidLines`), `public/css/teacher.css`
- Test: `tests/coach-view.test.js`, `tests/mobile.test.js`(추가 시)

**Interfaces:**
- Consumes: Task 2 코치 응답의 `aidEffect`.
- Produces: `coachView(coach)`에 `aidLines: { aid:'chunks'|'pace'|'both', label:string, statusLabel:string, partsLine:string, counts:string }[]`와 `aidNote: string`. 라벨: `chunks→'끊어 읽기 표시'`, `pace→'속도 띠'`, `both→'표시와 띠 함께'`. `statusLabel`: better→`'도움 없음보다 나아 보여요'`, same→`'큰 차이가 없어요'`, worse→`'도움 없음보다 어려워 보여요'`, mixed→`'부분마다 달라요'`, hold→`'판단하기엔 기록이 부족해요'`. `counts`: `도움 있음 N번 · 도움 없음 M번`. `aidNote` 항상 `'같은 아이의 같은 조건 기록을 비교한 추정이에요. 연습이나 순서의 영향일 수도 있으니 번갈아 측정해 보세요.'`. `partsLine`은 기존 `coachPartsLine` 재사용(속도가 `hold`이면 `속도 판단 보류`로 보임). `aidEffect`가 비어 있으면 `aidLines: []`이고 블록을 그리지 않는다.
- 선택 칸: 아이 상세에서 `측정 시작`, `저장된 보정값으로 측정`, 기록의 `이 값으로 측정` 세 링크 옆(또는 위)에 `읽기 도움` 선택(도움 없음/끊어 읽기 표시/속도 띠/둘 다)을 하나 두고, 값이 바뀌면 세 링크의 `href`에 `&aid=` 를 붙이거나 바꾼다(`none`이면 `aid` 없음). 저장하지 않는다. 휴대폰 폭에서 줄 바꿈이 깨지지 않는다.

- [ ] **Step 1: 실패하는 시험 쓰기**: `coachView aidLines labels and counts for chunks/pace/both`, `statusLabel for all five statuses`, `aidNote always present when aidLines non-empty and empty list gives no block`, `unknown aid or status values do not throw and fall back to hold wording`, `children.js appends &aid= to the three start links and removes it for none` (순수 함수로 분리한 `withAid(href, aid)`를 `teacher-view.js`에 두고 시험: `withAid('/read.html?child=3', 'chunks') === '/read.html?child=3&aid=chunks'`, `none`이면 원래 주소, 잘못된 값은 `none`)
- [ ] **Step 2: 실패 확인** — Run: `node --test tests/coach-view.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — 순수 함수는 `teacher-view.js`, 화면 연결은 `children.js`(기존 `coachPanel` 패턴, 실패 시 블록만 숨김, `textContent`만).
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전부 PASS
- [ ] **Step 5: 커밋** — `feat: reading aid chooser and the aid-effect block on the child page`

---

### Task 7: 브라우저 종단 확인과 문서

**Files:**
- Modify: `docs/accuracy-protocol.md`(11절 신설), `docs/operations.md`(도움 사용법·한계), 스펙 상태 줄
- Test: `/tmp/e2e/` 스크립트(저장소 밖, 기존 `run7.js` 방식)

- [ ] **Step 1: 가짜 카메라 브라우저 확인** (각각 PASS/FAIL과 스크린샷 `/tmp/e2e/shots/`): ① `aid=chunks`로 읽을 때 `/` 표시가 보이고 **같은 지문의 업로드 낱말 상자가 `aid=none`일 때와 같다**(좌표 배열 비교) ② `aid=pace`에서 띠가 지문이 나온 뒤 1.5초 후 움직이고, 여러 쪽 지문에서 쪽마다 다시 시작하며, 읽기 끝·실패 화면에 띠가 남지 않는다 ③ 코치 요청이 500일 때 아이 화면에 오류가 없고 기본 속도로 진행 ④ 선택 칸이 세 링크의 `href`를 바꾸고, 업로드 본문에 `aid`가 있고 서버 세션 목록에서 선생님이 읽는다 ⑤ 학생 세션은 `aid`를 보내도 `none`으로 저장 ⑥ 코치 칸의 "읽기 도움 효과"가 데스크톱(1280)과 폰(390) 폭에서 가로 스크롤 없이 보인다(도움 기록·도움 없음 기록 3개씩을 DB에 넣어 확인). 안 되는 것은 FAIL로 정직하게 보고한다.
- [ ] **Step 2: 전체 시험** — Run: `npm test` / Expected: 전부 PASS(개수 보고).
- [ ] **Step 3: 문서** — 11절: 두 도움의 규칙·상수(모두 추정치), 같은 조건 비교 규칙(도움 없음 기록으로 기존 코치, 도움별 최근 3개 대 도움 없음 최근 3개, 속도 띠는 속도 판단 제외), 한계(무작위 실험이 아님, 규칙 표시의 불완전함, 실제 카메라·태블릿 확인 전), `operations.md`: 선택 칸 사용법과 번갈아 측정하는 방법, 속도 띠 기본값 위치(`PACE.DEFAULT_WPM`)와 `/` 규칙 목록 위치(`CHUNK`)와 고치는 법. 스펙 상태 줄을 "구현됨(날짜)"로.
- [ ] **Step 4: 커밋** — `docs: reading aids and the aid-effect comparison (verified in a browser)`
