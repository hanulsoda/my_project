<?php
// Test-only: php seed.php <db> <n passages> — passage tables, a non-passage table with a content column,
// a 'passage'-named table outside the allowlist, and rows with invalid UTF-8.
$db = new PDO('sqlite:' . $argv[1]);
$n = (int)($argv[2] ?? 3);
$db->exec('CREATE TABLE neasin_passages (id INTEGER PRIMARY KEY, title TEXT, grade TEXT, content TEXT)');
$db->exec('CREATE TABLE ebs_passages_simplified (id INTEGER PRIMARY KEY, simplified_title TEXT, school_level TEXT, simplified_content TEXT)');
$db->exec('CREATE TABLE consultation_notes (id INTEGER PRIMARY KEY, title TEXT, category TEXT, content TEXT)');
$db->exec('CREATE TABLE staff_passage_notes (id INTEGER PRIMARY KEY, title TEXT, content TEXT)');
$db->exec("INSERT INTO consultation_notes (title, category, content) VALUES ('학부모 상담', '상담', '" . str_repeat('상담 내용 PRIVATE-010-1234 ', 20) . "')");
$db->exec("INSERT INTO staff_passage_notes (title, content) VALUES ('x', '" . str_repeat('메모 SECRETNOTE ', 30) . "')");
$db->exec("INSERT INTO ebs_passages_simplified (simplified_title, school_level, simplified_content) VALUES ('쉬운 글', 'LV1', '" . str_repeat('쉬운 문장입니다. ', 20) . "')");
$db->beginTransaction();
$st = $db->prepare('INSERT INTO neasin_passages (title, grade, content) VALUES (?, ?, ?)');
$body = str_repeat('가나다라마 바사아자차 ', 115); // about 1380 characters
for ($i = 0; $i < $n; $i++) $st->execute(["t$i", 'g1', "<p>$body</p>"]);
$st->execute(['short', 'g1', '<p>짧은 글</p>']);
$st->execute(['long', 'g1', '<p>' . str_repeat('가나다라마 바사아자차 ', 137) . '</p>']); // about 1640: inside the importer's widest window (1800)
$st->execute(['tagged', 'g1', '<div class="a very long attribute ' . str_repeat('x', 3000) . '">' . str_repeat('태그가 많은 글 ', 20) . '</div>']);
$db->commit();
if (!empty($argv[3])) {
    $db->exec("INSERT INTO neasin_passages (title, grade, content) VALUES (X'" . bin2hex("bad\xff\xfe") . "', 'g1', X'"
        . bin2hex('<p>' . str_repeat('가', 200) . "\xff\xfe" . str_repeat('나', 10) . '</p>') . "')");
}
