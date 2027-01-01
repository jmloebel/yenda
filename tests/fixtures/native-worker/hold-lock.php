<?php
declare(strict_types=1);
require dirname(__DIR__, 3).'/vendor/autoload.php';
$directory = $argv[1] ?? '';
if (!str_starts_with($directory, realpath(sys_get_temp_dir()).'/yenda-native-worker-')) { exit(2); }
(new App\Service\NativeBackgroundWorker(__DIR__, 'test'))->run($directory, static function () use ($directory): void {
    file_put_contents($directory.'/holder-ready', 'ready');
    while (true) { usleep(50_000); }
});
