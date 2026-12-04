<?php
// Test-only: a logged-in academy session for reading_go.php, taken from the TEST_SESSION env (JSON).
declare(strict_types=1);
session_start();
$_SESSION = json_decode((string)getenv('TEST_SESSION'), true) ?: [];
