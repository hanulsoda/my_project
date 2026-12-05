# 지문 풀(학원 지문 연결)

읽기 측정에서 쓰는 지문은 두 가지예요.

- **기준 지문**: 학년군(초등·중등·고등)마다 하나씩 고정된 지문이에요. 추이를 비교하려고 늘 같은 글을 읽어요. `data/passages.json`에 들어 있고 바꾸지 않아요.
- **새 지문**: 학원 DB의 `ebs_passages_simplified`(AI로 쉽게 고친 인문·사회·과학·기술 글)에서 가져온 **지문 풀**이에요. 아이마다 아직 읽지 않은 글을 골라 줘요. 지문 풀이 없으면 예전처럼 `data/passages.json`의 샘플 새 지문이 나와요.

**실제 지문은 저장소에 올리지 않아요.** 저장소는 공개되어 있고, 지문은 학원 자료예요. 서버에서 만든 `data/passages.local.json`은 `.gitignore`(`data/`)로 빠져 있고, 시험용으로는 지어낸 문장으로 만든 `tests/fixtures/ebs-export.sample.json`만 있어요.

## 1. 학원 DB에서 내보내기

1. 원장 계정으로 다힘 사이트에 로그인해요.
2. 브라우저에서 `…/question_bank_neasin/api/reading_passages_export.php?mode=export&table=ebs_passages_simplified&limit=5000&max=1800`을 열어요. `max=1800`을 빼면 학원 사이트에 올라가 있는 예전 파일은 1500자까지만 내보내서, 가져오기가 쓰는 긴 글(고등 구간 1800자까지)이 빠져요. (`deploy/academy-site/reading_passages_export.php`, 읽기 전용, 원장만 열 수 있어요.)
3. 내려받은 JSON 파일(`{"table":…, "items":[{"id", "grade_level", "simplified_content", "char_count"}], "count":…}`)을 읽기 서버로 옮겨요. 파일은 다른 사람이 못 읽게 두세요(`chmod 600`). 메일이나 메신저로 보내지 마세요.

`original_id`나 제목 열은 없어도 돼요. 제목은 가져올 때 첫 문장으로 만들어요.

## 2. 가져오기(import)

Node.js 18 이상이 있는 곳(서버의 저장소 폴더)에서 실행해요. 새 패키지는 필요 없어요.

```bash
cd eye-tracker
node scripts/import-passages.js ~/ebs-export.json --out data/passages.local.json
```

선택 옵션:

| 옵션 | 뜻 | 기본값 |
|------|----|--------|
| `--out <파일>` | 쓸 파일 | `data/passages.json` (운영에서는 꼭 `data/passages.local.json`으로) |
| `--base <파일>` | 기준·샘플 지문을 가져올 파일 | `--out` 파일이 있으면 그 파일, 없으면 `data/passages.json` |
| `--per-level <n>` | 수준마다 남길 최대 개수 | 300 |
| `--window 수준=최소-최대` | 한 수준의 글자 수 범위 (여러 번 쓸 수 있어요) | 아래 표 |
| `--min <n> --max <n>` | 모든 수준에 같은 글자 수 범위 (그다음 `--window`가 덮어써요) | - |

실행하면 수준별로 입력·남김·버린 이유를 표로 보여 줘요. 같은 내보내기 파일로 다시 돌리면 같은 결과(같은 바이트)가 나와요.

결과 파일은 기존 `elementary`/`middle`/`high` 목록(기준 지문과 샘플 지문)을 그대로 두고 `pool` 목록을 더해요. 풀 지문은 한 번만 저장돼요: `{id: "ebs-<id>", title, kind: "new", level, chars, fontPx, lineHeight, text}`.

## 3. 서버에 올리기

1. 가져오기로 `eye-tracker/data/passages.local.json`을 만들어요.
2. `.env`에 `PASSAGES_FILE=/app/data/passages.local.json`을 넣어요(`.env.example`에 주석으로 있어요).
3. `docker compose up -d --build`. Dockerfile이 `data/passages*.json`을 이미지에 넣어요(`.dockerignore`에서 `passages.local.json`만 허용).
4. 로그에 `passages: 882 pool passages from /app/data/passages.local.json`처럼 나오면 돼요. `PASSAGES_FILE`이 가리키는 파일이 없거나, 잘렸거나, 지문 묶음이 아니면(학년군마다 기준 지문이 있어야 해요) 서버가 시작하지 않아요(조용히 샘플로 바뀌지 않게). 가져오기도 내보내기 파일에서 쓸 글을 하나도 못 찾으면 아무것도 쓰지 않고 멈춰요.

학원 지문이 바뀌면 1~3을 다시 해요. 이미 읽은 기록의 `passageId`(`ebs-<id>`)는 학원 DB의 `id`에서 오므로, 같은 글은 같은 id를 유지해요. 풀에서 빠진 글을 읽은 기록도 그대로 남고, 지문 제목만 비어 보여요.

## 4. 수준과 학년군

| `grade_level` | 표시 | 나오는 학년군 | 글자 수 범위(기본) |
|---------------|------|----------------|---------------------|
| `elem_13` | 초1~3 | 초등 | 250-600 |
| `elem_45` | 초4~5 | 초등 | 400-800 |
| `elem_6` | 초6 | 초등 | 400-900 |
| `mid_12` | 중1~2 | 중등 | 600-1100 |
| `mid3_high1` | 중3~고1 | 중등, 고등 | 700-1300 |
| `high_23` | 고2~3 | 고등 | 700-1700 |

- `mid3_high1`은 중등과 고등에 모두 나와요. 글은 한 번만 저장되고, 보여 줄 때 그 학년군의 글자 크기·줄 높이(기준 지문과 같은 값: 초등 32px·2.0, 중등 28px·1.9, 고등 26px·1.9)를 써요.
- 학생이 혼자 들어오면 고르는 화면 없이 학년군의 기본 수준에서 안 읽은 첫 글을 읽어요: 초등 `elem_45`, 중등 `mid_12`, 고등 `mid3_high1`. 그 수준을 다 읽었으면 안 읽은 글이 있는 첫 수준으로 가고, 아무것도 없으면 기준 지문이에요.
- 선생님 화면의 새 지문: 수준을 고르면 안 읽은 글 20개가 나오고, "다른 지문 보기"로 다음 20개를 봐요. 순서는 아이마다 정해져 있어요(아이 번호로 섞은 순서, 다시 열어도 같아요). 이미 읽은 글(그 아이의 `read_sessions`)은 빠져요.

## 5. 거르는 규칙(휴리스틱)

순서대로 보고, 처음 걸린 이유로 버려요(표의 "버린 이유").

1. `unknown_level`: 위 표에 없는 수준. `bad_id`: id가 양의 정수가 아니거나 겹침.
2. 정리: HTML 태그를 지우고(`<br>`, `</p>`는 줄바꿈), `&nbsp;` `&amp;` `&#46;` 같은 엔티티를 글자로 바꾸고, 공백을 하나로 모아요.
3. `markers`: 문제지 표시(①~⑳, ㉠~㉭, (가)~(하), [A], [가], `<보기>`, 줄 앞이나 띄어쓰기 뒤의 `ㄱ.` `A.` `1)`, 줄 앞의 `가.`)가 **3개 이상**이면 버려요. 2개 이하면 표시만 지우고 써요. `(간)`, `(인)(의)` 같은 한자 풀이는 표시가 아니에요.
4. `empty`: 정리하고 나니 빈 글. `markup`: 정리한 뒤에도 `< > { } \`, 엔티티, 웹 주소가 남은 글.
5. `too_short` / `too_long`: 그 수준의 글자 수 범위(정리한 뒤, 띄어쓰기 포함) 밖.
6. `not_korean`: 글자 가운데 한글이 60% 미만.
7. `table`: 숫자가 15% 넘음, `|`나 탭이 있음, 한 줄에 세 칸 이상 띄운 곳이 두 번 이상.
8. `verse`: 줄이 4개 이상이고 그 절반 이상이 25자 미만이면서 문장부호로 안 끝남(시·노랫말), 또는 문장이 3개 미만이거나 문장 평균 길이가 15자 미만·220자 초과.
9. `dialogue`: 따옴표 안 글자가 전체의 55% 넘음, 또는 `이름: 말` 줄이 3개 이상(대본). 따옴표가 몇 개 있는 설명글은 남겨요(실제 자료에서 많아야 4분의 1 정도예요).
10. `duplicate`: 한글·영문·숫자만 남긴 글이 이미 남긴 글과 같음. `near_duplicate`: 그 첫 40자가 같음. id가 작은 쪽을 남겨요(내보내기 순서와 상관없이).
11. `over_limit`: 남은 글이 `--per-level`보다 많으면 길이순으로 늘어놓고 고르게 건너뛰며 골라요(짧은 글부터 긴 글까지 고루). 고른 글은 id 해시 순서로 저장해요.

제목: 첫 문장에서 끝 문장부호를 떼고, 14자가 넘으면 14자에서 자르고 "…"를 붙여요.

## 6. 서버 API

- `GET /api/passages?gradeBand=…`: 예전처럼 배열이에요. 기준·샘플 지문은 본문까지, 풀 지문은 `{id, title, kind, level, chars}`만(본문 없음).
- `GET /api/passages/:id?gradeBand=…`: 지문 하나와 본문. 선생님은 어느 학년군이든(그 학년군에 있는 글이어야 해요), 학생은 자기 학년군의 글만(다른 학년군은 403/404).
- `GET /api/children/:id/passage-suggestions?level=&limit=20&offset=0`: 그 아이가 안 읽은 풀 지문(메타데이터만), 수준 목록(`levels`: 수준, 이름, 개수, 안 읽은 개수), 고른 수준, 안 읽은 전체 개수. 선생님은 자기 아이만(원장은 모두), 아니면 404. 학생은 자기 아이만.
- 측정 저장(`POST /api/children/:id/sessions`)은 풀 지문의 `passageId`도 받아요(`kind`는 `new`로 저장).

## 7. 늘리는 법

- 수준을 더하려면 `server/passage-levels.js`의 `LEVELS`(이름·학년군)와 `DEFAULT_LEVEL`, `scripts/import-passages.js`의 `DEFAULT_WINDOWS`에 한 줄씩 더하고, 시험(`tests/import-passages.test.js`, `tests/passage-pool.test.js`)을 고쳐요.
- 다른 테이블(예: 내신 `neasin_passages`)을 쓰려면 내보내기 페이지의 `PASSAGE_TABLES`에 있는지 확인하고, 가져오기의 본문 열(`simplified_content`, 없으면 `content`)과 수준 열(`grade_level`)이 맞는지 봐요. 수준 값이 다르면 가져오기 전에 바꾸는 단계를 더해야 해요.
- 거르는 규칙을 바꾸면 `tests/fixtures/make-ebs-export-sample.js`로 시험 자료를 다시 만들고(`node tests/fixtures/make-ebs-export-sample.js`), 실제 내보내기 파일로 돌려 표를 비교해요. 실제 본문은 화면이나 보고서에 옮기지 말고 개수만 봐요.
