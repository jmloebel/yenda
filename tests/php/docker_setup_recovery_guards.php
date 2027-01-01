<?php
declare(strict_types=1);
require dirname(__DIR__, 2).'/vendor/autoload.php';

// A real compiled command in native mode must fail before any database access
// or installation-state read. Never inherit a developer's database URL.
foreach (['APP_SECRET' => 'disposable-recovery-guard', 'DATABASE_URL' => 'sqlite:///:memory:',
    'YENDA_DOCKER_MODE' => '0', 'YENDA_SETUP_RECOVERY_MODE' => '0', 'YENDA_SETUP_WORKER_SECRET_DIR' => ''] as $key => $value) {
    $_SERVER[$key] = $_ENV[$key] = $value; putenv($key.'='.$value);
}
$kernel = new App\Kernel('test', true); $kernel->boot();
try {
    $container = $kernel->getContainer()->get('test.service_container');
    $connection = $container->get('doctrine')->getConnection();
    $tester = new Symfony\Component\Console\Tester\CommandTester($container->get(App\Command\DockerSetupRecoverCommand::class));
    $checks = [];
    foreach (['missing reference' => [], 'invalid reference' => ['--reference' => '../state.json'],
        'wrong confirmation' => ['--reference' => str_repeat('b', 32), '--confirm' => 'YES']] as $name => $arguments) {
        $checks[$name.' is refused without connecting'] = $tester->execute($arguments) === 2 && !$connection->isConnected();
    }
    $checks['native deployment cannot gain Docker recovery authority'] = $tester->execute(['--reference' => str_repeat('b', 32)]) === 1
        && str_contains($tester->getDisplay(), 'only inside the Docker setup service') && !$connection->isConnected();
    echo json_encode($checks, JSON_THROW_ON_ERROR)."\n";
} finally { $kernel->shutdown(); }
