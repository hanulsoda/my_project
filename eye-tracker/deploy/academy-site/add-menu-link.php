<?php
// add-menu-link.php - adds "읽기 시선 기록" under 학습관리 > 독법·읽기, right after "리드인 도서 라이브러리"
// in the academy's admin_header.php. Safe by design: makes a backup first, writes nothing if the line is
// already there or the anchor line is missing, checks the PHP syntax before replacing the file (the original is only replaced once the new text parses).
// Usage (on the academy server, CLI):  php add-menu-link.php /path/to/admin_header.php [--dry-run]
declare(strict_types=1);
$path = $argv[1] ?? '';
$dry = in_array('--dry-run', $argv, true);
if ($path === '' || !is_file($path)) { fwrite(STDERR, "usage: php add-menu-link.php /path/to/admin_header.php [--dry-run]\n"); exit(2); }
$src = file_get_contents($path);
if ($src === false) { fwrite(STDERR, "cannot read $path\n"); exit(2); }
if (strpos($src, "/reading_go.php") !== false) { echo "ALREADY: the menu link is already in $path (nothing changed)\n"; exit(0); }
// Find the menu line by its LABEL (the link address of that line may differ between versions of the site).
$re = '/^([ \t]*)\[\'l\'=>\'리드인 도서 라이브러리\'[^\n]*\],[^\n]*$/mu';
$count = preg_match_all($re, $src, $m, PREG_OFFSET_CAPTURE);
if ($count !== 1) { fwrite(STDERR, "STOP: expected the 리드인 도서 라이브러리 menu line exactly once, found " . (int)$count . ". Nothing changed.\n"); exit(3); }
$lineEnd = $m[0][0][1] + strlen($m[0][0][0]);
$indent = $m[1][0][0];
$line = $indent . "['l'=>'읽기 시선 기록','i'=>'fa-eye','h'=>'/reading_go.php'],";
$new = substr($src, 0, $lineEnd) . "\n" . $line . substr($src, $lineEnd);
$pos = $m[0][0][1];
if ($dry) { echo "DRY RUN: would insert after line " . (substr_count(substr($src, 0, $pos), "\n") + 1) . ":\n$line\n"; exit(0); }
// The backup stays in the web folder, so it keeps the .php ending: any other ending is served as text.
$bak = $path . '.bak_' . date('Ymd_His') . '_menu.php';
if (!copy($path, $bak)) { fwrite(STDERR, "cannot write the backup $bak. Nothing changed.\n"); exit(4); }
$tmp = $path . '.tmp_menu';
if (file_put_contents($tmp, $new) === false) { fwrite(STDERR, "cannot write the temp file. Nothing changed.\n"); exit(4); }
// Syntax check inside PHP (the host may disable exec()): token_get_all with TOKEN_PARSE throws ParseError.
try { token_get_all($new, TOKEN_PARSE); }
catch (ParseError $e) { @unlink($tmp); fwrite(STDERR, "STOP: syntax check failed, original untouched: " . $e->getMessage() . " (line " . $e->getLine() . ")\n"); exit(5); }
@chmod($tmp, fileperms($path) & 0777);
if (!rename($tmp, $path)) { @unlink($tmp); fwrite(STDERR, "cannot replace the file. Nothing changed.\n"); exit(4); }
echo "OK: link added to $path\nbackup: $bak\nrestore: cp $bak $path\n";
