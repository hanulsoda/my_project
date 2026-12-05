<?php
/**
 * 읽기 시선 기록용 지문 내보내기 (읽기 전용, 원장 전용)
 *
 * 다힘 사이트의 문제은행 / 문해력 트레이너 DB(PDO)에서 지문을 읽어 JSON 파일로 내려받게 합니다.
 * 데이터를 바꾸지 않습니다(SELECT / SHOW 만 사용). 이 파일은 읽기 시선 기록 서버가 아니라
 * **다힘 사이트 서버**의 문제은행 api 폴더(get_passage_preview.php 와 같은 폴더)에 올립니다.
 *
 * 사용 (원장 계정으로 로그인한 브라우저에서):
 *   1) .../reading_passages_export.php?mode=tables
 *        → 지문 테이블 이름, 열, 개수, 학년/학교급 값 목록을 보여 줍니다(화면에서 확인용).
 *   2) .../reading_passages_export.php?mode=export&table=neasin_passages
 *        → passages_neasin_passages.json 파일을 내려받습니다(HTML 태그를 지운 본문 포함).
 *      문해력 트레이너의 수준별 쉬운 지문: ...?mode=export&table=ebs_passages_simplified
 *      (본문 열은 content 또는 simplified_content 를 자동으로 고릅니다.)
 *      선택 조건: &min=150 &max=1800 (본문 글자 수 범위), &limit=3000(최대 5000), &grade=값, &level=값
 *
 * 내보낼 수 있는 테이블은 아래 PASSAGE_TABLES 목록에 적힌 것뿐입니다(상담·게시판 등 다른 테이블은 400).
 * 다른 지문 테이블이 필요하면 그 목록에 이름을 한 줄 더하세요.
 * 결과 JSON: {"table": ..., "items": [...], "count": N} (행을 하나씩 내보내므로 count 가 맨 뒤에 옵니다).
 */
declare(strict_types=1);
session_start();

// ---- 설정: 서버에 맞게 확인하세요 ------------------------------------------------------
const DB_INCLUDE = __DIR__ . '/../include/db.php';   // $pdo (PDO) 를 만들어 주는 파일
// 내보내기를 허용하는 지문 테이블(이 목록 밖의 테이블은 이름에 passage 가 있어도 거절합니다).
const PASSAGE_TABLES = ['neasin_passages', 'ebs_passages_simplified'];
const LIMIT_DEFAULT = 3000;
const LIMIT_MAX = 5000;
// ----------------------------------------------------------------------------------------

header('Cache-Control: no-store');

function fail(int $code, string $msg): never {
    http_response_code($code);
    header('Content-Type: text/plain; charset=utf-8');
    echo $msg;
    exit;
}

// 원장만: 관리자 로그인이고 강사 번호가 없거나 정확히 0 (빈 문자열은 원장이 아님: reading_go.php 와 같은 규칙).
$tid = $_SESSION['admin_teacher_id'] ?? null;
$isDirector = !empty($_SESSION['admin_logged_in'])
    && ($tid === 0 || $tid === '0' || $tid === null);
if (!$isDirector) fail(403, '원장 계정으로 로그인한 뒤 열어 주세요.');
// 세션 값은 더 쓰지 않으므로 잠금을 바로 풀어, 내보내는 동안 원장의 다른 탭이 멈추지 않게 합니다.
session_write_close();

if (!is_file(DB_INCLUDE)) fail(500, 'DB_INCLUDE 경로를 확인하세요: 파일 맨 위의 설정.');
require_once DB_INCLUDE;
if (!isset($pdo) || !($pdo instanceof PDO)) fail(500, '$pdo 를 찾을 수 없습니다. DB_INCLUDE 가 맞는지 확인하세요.');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$driver = (string)$pdo->getAttribute(PDO::ATTR_DRIVER_NAME);

// 허용 목록 가운데 이 DB에 실제로 있는 테이블만.
$existing = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
$passageTables = array_values(array_filter(PASSAGE_TABLES, fn($t) => in_array($t, $existing, true)));

function columnsOf(PDO $pdo, string $table): array {
    $out = [];
    foreach ($pdo->query('SHOW COLUMNS FROM `' . str_replace('`', '', $table) . '`') as $c) $out[] = $c['Field'];
    return $out;
}

$mode = (string)($_GET['mode'] ?? 'tables');

if ($mode === 'tables') {
    $report = [];
    foreach ($passageTables as $t) {
        $cols = columnsOf($pdo, $t);
        $row = ['table' => $t, 'columns' => $cols,
                'rows' => (int)$pdo->query('SELECT COUNT(*) FROM `' . $t . '`')->fetchColumn()];
        foreach (['grade', 'grade_level', 'school_level', 'category', 'publisher'] as $c) {
            if (in_array($c, $cols, true)) {
                $row['distinct_' . $c] = $pdo->query('SELECT `' . $c . '` v, COUNT(*) n FROM `' . $t . '` GROUP BY `' . $c . '` ORDER BY n DESC LIMIT 30')
                    ->fetchAll(PDO::FETCH_ASSOC);
            }
        }
        $report[] = $row;
    }
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['passage_tables' => $report],
        JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

if ($mode !== 'export') fail(400, 'mode 는 tables 또는 export 입니다.');

$table = (string)($_GET['table'] ?? '');
if (!in_array($table, $passageTables, true)) {
    fail(400, '내보낼 수 없는 테이블입니다. 허용된 지문 테이블: ' . implode(', ', PASSAGE_TABLES) . ' (파일 맨 위 PASSAGE_TABLES).');
}
$cols = columnsOf($pdo, $table);
$bodyCol = in_array('content', $cols, true) ? 'content' : (in_array('simplified_content', $cols, true) ? 'simplified_content' : '');
if ($bodyCol === '') fail(400, '이 테이블에는 content / simplified_content(본문) 열이 없습니다.');

$want = ['id', 'passage_id', 'unit_name', 'title_clean', 'title', 'simplified_title', 'publisher', 'grade', 'grade_level',
         'school_level', 'category', 'subgenre', 'q_count', $bodyCol];
$use = array_values(array_unique(array_intersect($want, $cols)));
$select = implode(', ', array_map(fn($c) => '`' . $c . '`', $use));

$min = max(0, (int)($_GET['min'] ?? 150));
// 기본 위쪽 경계는 가져오기(import-passages)의 가장 넓은 구간(700~1800자)에 맞춥니다.
$max = max($min, (int)($_GET['max'] ?? 1800));
$limit = min(LIMIT_MAX, max(1, (int)($_GET['limit'] ?? LIMIT_DEFAULT)));

// 글자 수 조건과 LIMIT 를 SQL 로 먼저 좁힙니다. 태그·엔티티는 PHP 에서 지우므로 원문 길이는 지운 뒤보다
// 길거나 같습니다: 아래쪽 경계는 그대로, 위쪽은 태그 몫으로 넉넉히 둡니다. 정확한 범위는 PHP 에서 다시 거릅니다.
$lenFn = $driver === 'sqlite' ? 'LENGTH' : 'CHAR_LENGTH';
$where = ['`' . $bodyCol . '` IS NOT NULL', $lenFn . '(`' . $bodyCol . '`) BETWEEN ? AND ?'];
$args = [$min, $max * 4 + 4000];
if (isset($_GET['grade']) && in_array('grade', $cols, true)) { $where[] = '`grade` = ?'; $args[] = (string)$_GET['grade']; }
if (isset($_GET['grade']) && in_array('grade_level', $cols, true)) { $where[] = '`grade_level` = ?'; $args[] = (string)$_GET['grade']; }
if (isset($_GET['level']) && in_array('school_level', $cols, true)) { $where[] = '`school_level` = ?'; $args[] = (string)$_GET['level']; }
// PHP 에서 걸러지는 행이 있으므로 SQL 은 limit 보다 조금 더 읽습니다.
$sqlLimit = $limit * 2 + 1000;
$sql = 'SELECT ' . $select . ' FROM `' . $table . '` WHERE ' . implode(' AND ', $where) . ' ORDER BY 1 LIMIT ' . $sqlLimit;

// MySQL 은 기본으로 결과 전체를 PHP 메모리에 올리므로, 한 행씩 읽도록 끕니다.
if ($driver === 'mysql') $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);

const JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR;
$started = false;   // 머리글과 첫 행을 이미 보냈는지(그 뒤에는 상태 코드를 바꿀 수 없음)
$count = 0;
try {
    $stmt = $pdo->prepare($sql);
    foreach ($args as $i => $a) $stmt->bindValue($i + 1, $a, is_int($a) ? PDO::PARAM_INT : PDO::PARAM_STR);
    $stmt->execute();
    while (($r = $stmt->fetch(PDO::FETCH_ASSOC)) !== false) {
        foreach ($r as $k => $v) if (is_string($v)) $r[$k] = mb_scrub($v, 'UTF-8');
        $text = html_entity_decode(strip_tags((string)$r[$bodyCol]), ENT_QUOTES | ENT_HTML5 | ENT_SUBSTITUTE, 'UTF-8');
        $text = trim((string)preg_replace('/\s+/u', ' ', mb_scrub($text, 'UTF-8')));
        $len = mb_strlen($text, 'UTF-8');
        if ($len < $min || $len > $max) continue;
        $r[$bodyCol] = $text;
        $r['char_count'] = $len;
        $json = json_encode($r, JSON_FLAGS);
        if (!$started) {
            header('Content-Type: application/json; charset=utf-8');
            header('Content-Disposition: attachment; filename="passages_' . preg_replace('/[^A-Za-z0-9_]/', '', $table) . '.json"');
            echo '{"table":' . json_encode($table, JSON_FLAGS) . ',"items":[' . "\n";
            $started = true;
        } else {
            echo ",\n";
        }
        echo $json;
        if (++$count >= $limit) break;
    }
    $stmt->closeCursor();
} catch (Throwable $e) {
    error_log('[reading_passages_export] ' . get_class($e) . ': ' . $e->getMessage());
    if (!$started) fail(500, '지문을 내보내지 못했습니다(DB 또는 변환 오류). 서버 오류 기록을 확인하세요.');
    // 이미 일부를 보냈으면 상태 코드를 바꿀 수 없으니, 파일이 JSON 으로 읽히지 않게 끝을 깨뜨립니다(반쪽 파일 방지).
    echo "\n<<EXPORT FAILED: 지문을 끝까지 내보내지 못했습니다>>";
    exit;
}

if (!$started) {
    header('Content-Type: application/json; charset=utf-8');
    header('Content-Disposition: attachment; filename="passages_' . preg_replace('/[^A-Za-z0-9_]/', '', $table) . '.json"');
    echo '{"table":' . json_encode($table, JSON_FLAGS) . ',"items":[';
}
echo "\n]," . '"count":' . $count . "}\n";
