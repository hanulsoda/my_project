<?php
// Test-only stand-in for the academy's MySQL include: SQLite with SHOW TABLES / SHOW COLUMNS translated,
// and every prepared SQL logged to $EXP_SQL_LOG so the test can see what was pushed into SQL.
class ExportTestPdo extends PDO {
    public function query(string $q, ?int $m = null, mixed ...$a): PDOStatement|false {
        if ($q === 'SHOW TABLES') $q = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name";
        elseif (preg_match('/^SHOW COLUMNS FROM `([^`]*)`$/', $q, $mm)) {
            $q = "SELECT name AS Field FROM pragma_table_info('" . str_replace("'", "''", $mm[1]) . "')";
        }
        return $m === null ? parent::query($q) : parent::query($q, $m, ...$a);
    }
    public function prepare(string $q, array $o = []): PDOStatement|false {
        if (getenv('EXP_SQL_LOG')) file_put_contents(getenv('EXP_SQL_LOG'), $q . "\n", FILE_APPEND);
        return parent::prepare($q, $o);
    }
}
$pdo = new ExportTestPdo('sqlite:' . getenv('EXP_DB'));
