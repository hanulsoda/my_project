<?php
// Test-only (auto_prepend_file): plants the session the export page will resume, and the query string.
session_id('exporttest');
session_save_path(getenv('EXP_SESS'));
session_start();
$_SESSION = json_decode(getenv('EXP_SESSION') ?: '{}', true);
session_write_close();
parse_str(getenv('EXP_QUERY') ?: '', $_GET);
register_shutdown_function(static function (): void {
    fwrite(STDERR, sprintf("[status=%d session=%d peakMB=%.1f]\n", (int)(http_response_code() ?: 200), session_status(),
        memory_get_peak_usage(true) / 1048576));
});
