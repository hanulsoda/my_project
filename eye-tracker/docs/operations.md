# 읽기 시선 기록 운영 안내 (reading.dahim.kr)

> 이 문서는 2026-11-28~29 작업 결과를 한곳에 모은 "확정 기록"입니다. 확인한 것과 확인하지 못한 것을 구분해서 적었습니다.
> 비밀번호, 비밀키, SSO 비밀값은 이 문서에 쓰지 않습니다.

## 1. 지금 구성 한눈에
| 항목 | 내용 | 확인 |
|---|---|---|
| 읽기 프로그램 주소 | https://reading.dahim.kr (Caddy가 인증서를 자동 발급·갱신) | 브라우저로 열림 확인 |
| 읽기 프로그램 서버 | Oracle Cloud 도쿄, 서버 이름 **`dahim-reading-c1`** (Ubuntu 24.04 ARM, CPU 1개·메모리 6GB). 코드는 `/opt/reading`(특정 커밋으로 고정), 앱 폴더 `/opt/reading/eye-tracker`. 이전 서버 `dahim-reading-a1`·`dahim-reading-b1`은 2026-11-29에 지웠음 | 접속·실행 확인(2026-11-29) |
| 구성 | Docker Compose: `app`(Node, SQLite) + `caddy`(80/443). DB는 Docker 볼륨 `app-data` | `docker compose ps`로 healthy 확인 |
| 학원 사이트 | `dahim.kr` (Hostinger). 읽기 프로그램은 여기서 로그인한 정보로 자동 입장(SSO) | 원장 계정으로 들어가지는 것 확인 |
| 기존 학원 서버 | Oracle 도쿄 `dahim-tokyo-a1`. `app.dahim.kr` 등. 읽기 프로그램과 **별개**이며 건드리지 않음 | 접속은 하지 않음 |
| 코드 저장소 | GitHub `hanulsoda/my_project`, 브랜치 `ccr-d047b660-c42kqg`, 앱은 `eye-tracker/` | 테스트 677개 통과 |

## 2. 로그인 방식 (SSO)
- 별도 선생님/학생 로그인은 없습니다. 학원 사이트 메뉴의 링크가 `https://dahim.kr/reading_go.php`로 가고, 이 페이지가 로그인 세션을 확인해 5분짜리 한 번용 입장 토큰을 만들어 `https://reading.dahim.kr/sso`로 보냅니다.
- 역할: 원장 = 모든 아이, 강사 = 본인이 맡은 아이만, 학생 = 본인 측정만(점수는 안 보임).
- 두 서버가 같은 **SSO 비밀값**을 가져야 합니다.
  - 읽기 서버: `/opt/reading/eye-tracker/.env`의 `SSO_SECRET` (root만 읽음, 권한 600).
  - 학원 사이트: `~/domains/dahim.kr/reading_secret.php` (웹 폴더 `public_html`의 바로 위 폴더, 권한 600). 내용은 `<?php return '비밀값';` 한 줄.
- 학원 사이트에 올린 파일: `public_html/reading_go.php`, `public_html/reading_sso_lib.php`, `public_html/question_bank_neasin/api/reading_passages_export.php`.
- **메뉴 링크는 아직 달지 않았습니다.** 학원 사이트 메뉴 파일(`admin_header.php` 등)에 `/reading_go.php` 링크를 넣어야 합니다.

## 3. 서버 접속
- 접속 계정은 `ubuntu`, 키로만 접속합니다(비밀번호 없음). 관리자 명령은 `sudo`가 되고 비밀번호가 필요 없습니다.
- 현재 읽기 서버 `dahim-reading-c1`에는 **두 컴퓨터의 공개키가 모두** 등록되어 있습니다.
  - 컴퓨터 `DESKTOP-8QKSH5N`: 키 `dahim_new` (`C:\Users\mouse\.ssh\`)
  - 컴퓨터 `dahim_ai`: 키 `dahim_oci_tokyo` (`C:\Users\mouse\.ssh\`, 기존 학원 서버 `dahim-tokyo-a1`용이기도 함)
  - 어느 컴퓨터인지 헷갈리면 PowerShell에서 `hostname`을 쳐 보세요. 키는 컴퓨터마다 따로 있고, 다른 컴퓨터에서는 `Identity file ... not accessible` 오류가 납니다.
- 접속 명령(키가 있는 컴퓨터의 **일반** PowerShell, 관리자 창이 아님):
  `ssh -i "$HOME\.ssh\dahim_new" ubuntu@<읽기 서버 IP>` (`dahim_ai`에서는 키 이름만 `dahim_oci_tokyo`로)
- 다른 컴퓨터를 추가하려면, 접속되는 컴퓨터에서 그 컴퓨터의 공개키(`.pub`)를 서버의 `~/.ssh/authorized_keys`에 한 줄 추가합니다.
- **Oracle Run Command는 쓸 수 없습니다.** 서버 안에서 `ocarun` 계정으로 돌고 비밀번호 없는 sudo가 없어서, 키 등록이나 배포를 시킬 수 없습니다. (이를 위해 만든 동적 그룹 `dahim-vm-dg`와 정책 `dahim-vm-runcommand`는 쓸모가 없으므로 Oracle 콘솔에서 지워도 됩니다.)
- 이 작업을 한 AI 세션에서는 어떤 서버에도 SSH로 접속할 수 없습니다(바깥으로 HTTPS만 나감). 서버 명령은 사람이 PowerShell에서 실행합니다.

## 4. 새 코드 반영 (배포)
이 서버는 코드를 **고정된 커밋 번호**로 받았기 때문에 `git pull`을 쓰지 않습니다. 배포 스크립트가 그 커밋으로 바꾸고 지문 파일(있으면)을 적용한 뒤 다시 빌드합니다. `<커밋>`은 배포할 40자리 커밋 번호입니다(작업자가 알려 줍니다).
```powershell
ssh -i "$HOME\.ssh\dahim_new" ubuntu@<읽기 서버 IP> "sudo bash /opt/reading/eye-tracker/deploy/new-server/deploy.sh <커밋>"
```
끝에 `app`이 `healthy`이고 로그에 `passages: ... pool passages`가 보이면 됩니다. 몇 분 걸리고 그동안 잠깐 끊길 수 있습니다. DB(볼륨)는 그대로 유지됩니다.
- 지문 풀 파일을 새로 올릴 때는 먼저 `scp -i "$HOME\.ssh\dahim_new" "<파일>" ubuntu@<읽기 서버 IP>:/home/ubuntu/` 로 보낸 뒤 위 명령을 실행합니다(스크립트가 `/home/ubuntu/passages.local.json`을 발견하면 적용하고 지웁니다).
- 지문 풀을 학원 내보내기 파일에서 **서버에서 다시 만들 때**: 내보내기 파일을 `scp`로 `/home/ubuntu/ebs-export.json`에 보내고, 서버에서 `sudo bash /opt/reading/eye-tracker/deploy/new-server/rebuild-pool.sh`를 실행한 뒤 위의 배포 명령을 실행합니다(스크립트는 node 컨테이너로 가져오기를 돌리고 내보내기 파일을 지웁니다).

## 5. 비밀값 교체 (SSO_SECRET)
비밀값이 채팅 등에 노출됐거나 정기 교체할 때. 서버 안의 스크립트가 처리해서 PowerShell 따옴표 문제가 없습니다.
1. 서버에서 새 값 만들기: `ssh -i "$HOME\.ssh\dahim_new" ubuntu@<읽기 서버 IP> "sudo bash /opt/reading/eye-tracker/deploy/new-server/rotate-sso-secret.sh"` → `ROTATED`
2. 학원 사이트로 옮기기(값은 화면에 나오지 않음):
```powershell
$sec = ssh -i "$HOME\.ssh\dahim_new" ubuntu@<읽기 서버 IP> "sudo bash /opt/reading/eye-tracker/deploy/new-server/print-sso-secret.sh"
"비밀값 길이: $($sec.Length)"   # 64가 나와야 함
$cmd = "(umask 077; printf '\074?php return \047%s\047;\n' $sec > ~/domains/dahim.kr/reading_secret.php); wc -c ~/domains/dahim.kr/reading_secret.php"
ssh -p 65002 <Hostinger 사용자>@<Hostinger IP> $cmd   # 81 바이트
```
- 주의: PowerShell은 명령 안의 큰따옴표를 지웁니다. 위 명령은 큰따옴표 없이 쓰도록 만든 것이니 **그대로** 쓰세요. 두 번째 줄을 빼먹으면 `$sec`가 비어 빈 비밀값 파일이 만들어집니다.

## 6. 백업
- 매일 04:10에 SQLite 백업(`/etc/cron.d/reading-backup` → `/usr/local/bin/backup-reading-db.sh`), 최근 14개를 `/opt/reading-backups`(root만)에 보관. 시험 백업 성공 확인.
- **같은 디스크**에 있어서 서버가 사라지면 같이 사라집니다. 아이 데이터가 쌓이기 시작하면 서버 밖 보관(예: Oracle 객체 저장소나 다른 컴퓨터로 복사)을 정해야 합니다. 아직 안 했습니다.
- `print-sso-secret.sh`는 화면에 직접 출력하지 않고 파이프로만 쓸 수 있습니다(5번 참고).
- 복구: 백업 파일을 `docker cp`로 컨테이너의 `/app/data/db/app.db`에 넣고 앱을 재시작합니다(앱을 멈춘 뒤에).

## 7. 새 서버를 다시 만들어야 할 때
`eye-tracker/deploy/new-server/`의 `create-instance.sh`와 `cloud-init.yaml`을 씁니다. Oracle Cloud Shell에서 `REF`(서버가 쓸 코드의 커밋 번호 40자리. 브랜치 이름도 되지만 커밋 번호가 안전합니다), `INST`(기존 서버 식별자), `PUBKEY`(접속할 컴퓨터의 공개키 한 줄)를 넣고 실행하면 서버가 만들어지고, 처음 켜질 때 Docker 설치·코드 받기·비밀값 생성이 자동으로 됩니다. DNS(`reading` A 레코드)가 새 서버 IP로 바뀌면 그때 프로그램을 시작하고 인증서를 받습니다. 새로 만들면 SSO 비밀값도 새로 생기므로 5번의 2단계를 다시 해야 합니다.

시작 스크립트는 중간에 실패하면(코드 받기 실패, 공용 IP 확인 실패, DNS가 4시간 안에 안 바뀜) 서버를 시작하지 않고 `/var/log/reading-bootstrap.log`에 `FATAL:` 줄을 남기고 멈춥니다. 원인을 고친 뒤 서버에서 `sudo /opt/reading-bootstrap.sh`로 다시 실행할 수 있습니다. 서버를 만든 뒤 DNS를 바꾸기 전에, 밖에서 `http://<서버 IP>`가 응답하는지(Oracle 보안 목록에서 80/443이 열려 있는지)도 확인하세요.

## 8. DNS
- Cloudflare의 `dahim.kr` 영역에서 `reading` A 레코드가 읽기 서버 IP를 가리키고, **프록시는 끈 상태(DNS only)**입니다. 프록시를 켜려면 Cloudflare SSL 모드를 Full(strict)로 해야 합니다.

## 9. 지문
- 저장소에는 샘플 지문(초·중·고 각 3개)만 있습니다. 학원 지문 풀(`ebs_passages_simplified`) 연결 방법은 `docs/passages.md`를 보세요(서버에서 `data/passages.local.json`을 만들고 `.env`의 `PASSAGES_FILE`로 고릅니다. 실제 지문은 저장소에 올리지 않습니다).
- 학원 DB의 지문 테이블: 내신 `neasin_passages`(고등부용, 수준이 높음), EBS 쉬운 변문 `ebs_passages_simplified`(수준 LV1~LV4: 초1~3, 초4~6, 중1~2, 중3~고1). 내신 지문은 연결하지 않았습니다(고등부 보충용 후보).
- 내보내기 페이지 `question_bank_neasin/api/reading_passages_export.php`(원장 전용, 읽기 전용)를 올려 두었습니다. `?mode=tables`로 테이블·값 목록을, `?mode=export&table=...`로 지문 파일을 받습니다. 

## 10. 화면과 기기
- 선생님/원장 화면은 학원 사이트 공통 헤더 모양을 따르고(`site-header.js`), 휴대폰(≤640px)에서는 카드 모양입니다.
- 아이 측정은 태블릿/노트북(화면 너비 600px 이상)에서만 합니다. 휴대폰은 시선이 맞지 않아 "화면이 작아 측정할 수 없어요"로 안내합니다.
- 측정은 카메라를 켠 뒤 **자리 잡기**(얼굴 위치·거리·밝기를 기기 안에서만 판단) → 공 따라가기 → **보정 확인**(같은 다섯 자리에 짧은 단어 5개) → 읽기 순서입니다. 보정 확인 결과(오차 px, 합격 여부, 시도 횟수, 화면 크기, 글자 크기 방식)만 측정 기록에 숫자로 남고, 영상·사진·얼굴 점은 저장하거나 보내지 않습니다. 선생님 화면의 측정 기록 카드에 "보정: 오차 약 N px · 합격/다시 함 · 화면 WxH"가 보이고, 합격한 값은 "이 값으로 측정"(그 기록의 값) 또는 아이 화면 위 "저장된 보정값으로 측정"(가장 최근 합격 값)으로 다시 쓸 수 있습니다. 저장된 값은 글 배치(줄 간격)만 정하고, 자리 잡기와 공 따라가기는 매번 합니다. 90일이 지난 값도 쓸 수 있지만 "90일 지난 값"으로 표시됩니다. 학생 로그인은 자기 아이의 가장 최근 합격 값으로 바로 시작합니다. CSV 내보내기에는 가장 최근 보정 결과가 숫자 칸(`calibErrPx`, `calibVErrPx`, `calibPassed`, `calibAttempts`)으로 들어가고, 보호자 보고서에는 들어가지 않습니다. 기준값은 모두 추정치입니다(`docs/accuracy-protocol.md` 8절).
- **실제 카메라·아이로는 아직 재 보지 않았습니다.** 모든 확인은 가짜 카메라였습니다. 독서대에 기울여 세운 태블릿의 정확도는 센터에서 "정확도 점검"으로 직접 재야 합니다(권장: 눈 높이 가깝게, 책상면 60~75도, 거리 40~50cm, 앞에서 조명, 보정 뒤 자세 유지). 기준은 오차 3%(쓸 수 있음)·5%(조심)·초과(어려움)로 참고용입니다.

## 11. 알려진 한계와 해야 할 일
1. 학원 메뉴에 "읽기 시선 기록" 링크 달기(미완료).
2. (완료) EBS 지문 풀 연결. 남은 것: 글이 긴 지문의 길이 범위를 실제 태블릿에서 검증, 고등부 지문 보충(내신).
3. 실제 태블릿·아이로 정확도 확인(미완료). 새로 들어간 '자리 잡기'·'보정 확인'(같은 다섯 자리의 단어 5개)의 기준값은 추정치라서 실제 기기 결과로 조정해야 합니다. 오차와 합격 여부가 측정 기록에 저장됩니다.
4. 서버 밖 백업 정하기(미완료).
5. 이 앱은 아이 목록에서 "마지막 측정일"을 따로 주지 않아, 요약 칸을 계산할 때 아이마다 요청이 한 번씩 나갑니다(수백 명이 되면 서버 개선 필요).
6. 학생이 본인 아이에게 측정 기록을 원하는 만큼 올릴 수 있는 약점, 다른 사람의 브라우저를 자기 계정으로 로그인시킬 수 있는 약한 형태의 약점이 남아 있습니다(영향 작음).
7. 요약 칸의 기준(이번 주는 월요일부터, 30일 넘게 측정 안 함)은 가정한 값입니다.
8. GitHub 저장소 `my_project`는 공개 저장소입니다. 이 문서에는 서버 주소와 식별자를 넣지 않았습니다.

## 12. 읽기 코치의 훈련 연결
- 코치가 짚은 신호마다 "이렇게 해 보세요"로 보이는 훈련의 이름과 주소는 `server/coach-trainings.js`의 `TRAININGS` 표 한곳에 있습니다. 열쇠는 `chunk-reading`(앞 줄로 되돌아감, 끊어 읽기), `line-tracking`(줄 건너뜀, 손가락·자로 따라 읽기), `three-depth-reading`(평소보다 느림, 세 가지 깊이로 읽기), `line-review`(오래 멈춘 줄, 선생님과 같이 보기), `short-passages`(중간에 멈춤, 짧은 지문부터)입니다. 열쇠 이름은 `server/coach.js`와 맞아야 하니 바꾸지 마세요 (표에 없는 열쇠는 오류 없이 훈련 줄만 빠집니다).
- 이름을 바꾸려면 그 항목의 `name`을, 주소를 바꾸려면 `href`를 고칩니다. `href`는 **학원 사이트(`dahim.kr`) 안의 경로**로 `/`로 시작해야 하고 (선생님 화면이 `https://dahim.kr`를 앞에 붙여 새 탭으로 엽니다), 학원 사이트 밖의 주소나 `javascript:`는 쓰지 마세요 (선생님 화면은 `/` 한 개로 시작하지 않는 주소를 무시하고 이름만 글자로 보여 줍니다). 도구 없이 선생님이 하는 훈련은 `href: null`로 두면 이름만 글자로 나옵니다. 예) 끊어 읽기는 `/reading/chunking/slash_practice.php`, 세 가지 깊이로 읽기는 `/students/reading3/`입니다.
- 코드 변경이라 4절의 배포로 반영합니다 (작업자에게 부탁하세요). 이름만 바꿀 때는 시험이 그대로 통과하고, `line-tracking`을 `href: null`에서 바꾸거나 `three-depth-reading`의 주소를 바꾸면 `tests/coach-route.test.js`의 해당 줄도 같이 고쳐야 합니다.
- 코치의 기준값은 `server/coach.js`의 `COACH`에 있는 추정치입니다 (`docs/accuracy-protocol.md` 10절). 코치 내용은 선생님·원장 전용이고 학생 화면, 보호자 보고서, CSV에는 나가지 않습니다.

## 13. 읽기 도움 (끊어 읽기 표시·속도 띠)
- **쓰는 법**: 선생님/원장이 아이 상세 화면에서 "읽기 도움" 칸에서 도움 없음(기본)/끊어 읽기 표시/속도 띠/둘 다를 고르면, 같은 화면의 세 링크(`측정 시작`, `저장된 보정값으로 측정`, 기록의 `이 값으로 측정`) 주소 끝에 `&aid=…`가 붙습니다. 그 링크로 시작한 측정만 그 도움으로 읽고, 기록에 도움 이름(`aid`)이 남습니다. 선택은 저장되지 않아서 아이 화면에 들어올 때마다 "도움 없음"으로 돌아옵니다. 학생 로그인은 주소에 `aid`가 있어도 늘 도움 없음이고, 서버도 학생 기록의 `aid`는 `none`으로 저장합니다.
- **도움 효과를 보려면 번갈아 재세요.** 코치 칸의 "읽기 도움 효과"는 도움 하나마다 그 도움 기록 최근 3개와 도움 없음 기록 최근 3개를 견주므로(같은 화면 크기, 믿을 만한 기록만), 도움 없음 3번과 도움 있음 3번이 모두 있어야 합니다. 한꺼번에 몰아서 재지 말고 도움 없음, 도움 있음을 번갈아 재야 연습이나 피로의 영향이 한쪽에 몰리지 않습니다. 도움 없음을 몇 주 재고 나서 도움 있음을 재면 두 묶음이 겹치지 않아서 "도움 없음과 번갈아 잰 기록이 필요해요"라고만 나옵니다 (판단 보류). 도움 있는 기록뿐인 아이의 코치 칸에는 "도움 없이 측정한 기록이 더 필요해요"라고 나옵니다. 도움 있는 기준 지문 기록은 학부모 보고서의 추이, 선생님 추이 그래프, CSV의 최근 속도에 넣지 않습니다. 도움 없음 기록은 읽기 코치의 기본 판단에도 쓰이므로 도움 있는 기록만 계속 쌓지 마세요. 결과는 "원인"이 아니라 "같은 조건 기록의 차이(추정)"입니다 (`docs/accuracy-protocol.md` 11절).
- **속도 띠의 속도**: 선생님이 시작하면 서버의 코치 응답(`paceBase`)에서 이 아이의 도움 없음 기준 지문 기록 속도를 받아 쓰고(화면 크기가 15% 안일 때), 없거나 요청이 2.5초 안에 끝나지 않으면 학년군 기본값을 씁니다. 자리 잡기 화면 위 "선생님: 속도 띠 N 낱말/분 (기록 기준 또는 기본값)" 한 줄로 어떤 값인지 보입니다.
- **고치는 곳 (코드 변경이라 4절의 배포로 반영)**:
  - `/` 규칙: `public/js/chunks.js`의 `CHUNK` (`ENDINGS` 연결 어미, `CONJUNCTIONS` 접속어, `EXCLUDE` 어미처럼 끝나도 절대 찍지 않는 낱말 (바다가, 계속해서 등. 어색한 `/`가 보이면 그 낱말을 여기에 더하고 `tests/chunks.test.js`에 예를 더하세요), 최소 글자 수·간격·밀도). 규칙을 넓히면 `/`가 어색한 곳에 찍힐 수 있으니 `tests/chunks.test.js`에 예시와 반례를 함께 넣으세요 (`-고`, `-서`, `-면` 같은 한 글자 끝과 `하고`는 일부러 뺐습니다).
  - 속도 띠: `public/js/pace-band.js`의 `PACE` (기본 속도 `DEFAULT_WPM` 초등 80·중등 120·고등 150 낱말/분, 시작 지연 `LEAD_MS` 1.5초, 줄당 머무름 1.2~8초, `COACH_WAIT_MS` 2.5초). 띠의 색과 투명도는 `public/css/read.css`의 `.pace-band`, `/`의 모양과 자리는 같은 파일의 `.chunk-end::after`입니다.
  - 비교 기준(최근 3개, 변화 하한 0.05): `server/coach.js`의 `COACH` (`AID_MIN`, `MIN_RATE_DELTA`).
- **한계**: `/`는 규칙으로만 찍어서 빠지는 곳이 많습니다 (일부러 확실한 곳만). 드문 명사나 부사에는 어색하게 찍힐 수 있습니다 (`EXCLUDE`로 고칩니다). 지문 기본 크기는 낱말 사이가 좁아 `/`가 빽빽하니 끊어 읽기 표시에는 기본 배치(꽉 채우기)를 권합니다. 두 도움 모두 가짜 카메라와 일반 브라우저로만 확인했고, 실제 태블릿·카메라·아이로는 아직 재 보지 않았습니다. 기준값은 모두 추정치입니다.
