<?php
// add-menu-link.php - adds "읽기 시선 기록" under 학습관리 > 독법·읽기, right after "리드인 도서 라이브러리"
// in the academy's admin_header.php. Safe by design: makes a backup first, writes nothing if the line is
// already there or the anchor line is missing, checks the PHP syntax and RESTORES the backup on failure.
// Usage (on the academy server, CLI):  php add-menu-link.php /path/to/admin_header.php [--dry-run]
declare(strict_types=1);
$path = $argv[1] ?? '';
$dry = in_array('--dry-run', $argv, true);
if ($path === '' || !is_file($path)) { fwrite(STDERR, "usage: php add-menu-link.php /path/to/admin_header.php [--dry-run]\n"); exit(2); }
$src = file_get_contents($path);
if ($src === false) { fwrite(STDERR, "cannot read $path\n"); exit(2); }
if (strpos($src, "/reading_go.php") !== false) { echo "ALREADY: the menu link is already in $path (nothing changed)\n"; exit(0); }
$anchor = "['l'=>'리드인 도서 라이브러리','i'=>'fa-books','h'=>'/admin/readin_books.php'],";
$count = substr_count($src, $anchor);
if ($count !== 1) { fwrite(STDERR, "STOP: expected the 리드인 line exactly once, found $count. Nothing changed.\n"); exit(3); }
$pos = strpos($src, $anchor);
$lineStart = strrpos(substr($src, 0, $pos), "\n");
$indent = substr($src, $lineStart + 1, $pos - $lineStart - 1);
if (trim($indent) !== '') { fwrite(STDERR, "STOP: unexpected text before the anchor on its line. Nothing changed.\n"); exit(3); }
$line = $indent . "['l'=>'읽기 시선 기록','i'=>'fa-eye','h'=>'/reading_go.php'],";
$new = substr($src, 0, $pos + strlen($anchor)) . "\n" . $line . substr($src, $pos + strlen($anchor));
if ($dry) { echo "DRY RUN: would insert after line " . (substr_count(substr($src, 0, $pos), "\n") + 1) . ":\n$line\n"; exit(0); }
$bak = $path . '.bak_' . date('Ymd_His') . '_menu';
if (!copy($path, $bak)) { fwrite(STDERR, "cannot write the backup $bak. Nothing changed.\n"); exit(4); }
$tmp = $path . '.tmp_menu';
if (file_put_contents($tmp, $new) === false) { fwrite(STDERR, "cannot write the temp file. Nothing changed.\n"); exit(4); }
exec('php -l ' . escapeshellarg($tmp) . ' 2>&1', $out, $rc);
if ($rc !== 0) { @unlink($tmp); fwrite(STDERR, "STOP: syntax check failed, original untouched:\n" . implode("\n", $out) . "\n"); exit(5); }
if (!rename($tmp, $path)) { @unlink($tmp); fwrite(STDERR, "cannot replace the file. Nothing changed.\n"); exit(4); }
echo "OK: link added to $path\nbackup: $bak\nrestore: cp $bak $path\n";
