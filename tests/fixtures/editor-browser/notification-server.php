<?php
declare(strict_types=1);
require __DIR__.'/application.php';
if (PHP_SAPI !== 'cli' || count($argv) !== 3 || !ctype_digit($argv[2]) || (int) $argv[2] < 1024 || (int) $argv[2] > 65535) {
    throw new RuntimeException('Owned fixture root and unprivileged loopback port required.');
}
[$kernel] = editorBrowserFixture($argv[1]);
$application = new Symfony\Bundle\FrameworkBundle\Console\Application($kernel);
$application->setAutoExit(false);
exit($application->run(new Symfony\Component\Console\Input\ArrayInput([
    'command' => 'app:legacy-notification-server', '--host' => '127.0.0.1', '--bind' => '127.0.0.1', '--port' => $argv[2], '--no-interaction' => true,
])));
