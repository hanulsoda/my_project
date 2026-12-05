<?php
// add-student-menu-link.php - adds "읽기 시선 측정" to the STUDENT menu (students/_snav_data.php), right after
// the two-line item "독해 트레이닝". Same safety as add-menu-link.php: backup first, nothing written when the
// link is already there or the anchor is not found exactly once, syntax checked inside PHP (exec may be disabled).
// Usage (academy server, CLI):  php add-student-menu-link.php /path/to/_snav_data.php [--dry-run]
declare(strict_types=1);
$path = $argv[1] ?? '';
$dry = in_array('--dry-run', $argv, true);
if ($path === '' || !is_file($path)) { fwrite(STDERR, "usage: php add-student-menu-link.php /path/to/_snav_data.php [--dry-run]\n"); exit(2); }
$src = file_get_contents($path);
if ($src === false) { fwrite(STDERR, "cannot read $path\n"); exit(2); }
if (strpos($src, '/reading_go.php') !== false) { echo "ALREADY: the menu link is already in $path (nothing changed)\n"; exit(0); }
// The item: a first line with 'l'=>'독해 트레이닝', and a second line that holds 'nx'=>[...]], and ends the item.
$re = '/^([ \t]*)\[\'i\'=>\'[^\']*\',\s*\'l\'=>\'독해 트레이닝\'[^\n]*\n[ \t]*\'nx\'=>[^\n]*\]\],[ \t]*(?=\n)/mu';
$count = preg_match_all($re, $src, $m, PREG_OFFSET_CAPTURE);
if ($count !== 1) { fwrite(STDERR, "STOP: expected the 독해 트레이닝 item exactly once, found " . (int)$count . ". Nothing changed.\n"); exit(3); }
$end = $m[0][0][1] + strlen($m[0][0][0]);
$indent = $m[1][0][0];
$line = $indent . "['i'=>'eye', 'l'=>'읽기 시선 측정', 'h'=>'/reading_go.php', 'match'=>[], 'nx'=>[]],";
$new = substr($src, 0, $end) . "\n" . $line . substr($src, $end);
if ($dry) { echo "DRY RUN: would insert after line " . (substr_count(substr($src, 0, $end), "\n") + 1) . ":\n$line\n"; exit(0); }
// The backup stays in the web folder, so it keeps the .php ending: any other ending is served as text.
$bak = $path . '.bak_' . date('Ymd_His') . '_menu.php';
if (!copy($path, $bak)) { fwrite(STDERR, "cannot write the backup $bak. Nothing changed.\n"); exit(4); }
$tmp = $path . '.tmp_menu';
if (file_put_contents($tmp, $new) === false) { fwrite(STDERR, "cannot write the temp file. Nothing changed.\n"); exit(4); }
try { token_get_all($new, TOKEN_PARSE); }
catch (ParseError $e) { @unlink($tmp); fwrite(STDERR, "STOP: syntax check failed, original untouched: " . $e->getMessage() . " (line " . $e->getLine() . ")\n"); exit(5); }
@chmod($tmp, fileperms($path) & 0777);
if (!rename($tmp, $path)) { @unlink($tmp); fwrite(STDERR, "cannot replace the file. Nothing changed.\n"); exit(4); }
echo "OK: link added to $path\nbackup: $bak\nrestore: cp $bak $path\n";
