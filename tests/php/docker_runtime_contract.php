<?php

declare(strict_types=1);

use App\Controller\RuntimeHealthController;
use App\Controller\YendaLegacyClientController;
use App\Service\DockerRuntimeReadiness;
use Doctrine\DBAL\DriverManager;
use Symfony\Component\HttpFoundation\Request;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$empty = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$emptyProbe = new DockerRuntimeReadiness($empty, true);
$unclaimed = $emptyProbe->probe();
$controller = new RuntimeHealthController($emptyProbe);
$live = $controller->live();
$ready = $controller->ready();
$entry = (new YendaLegacyClientController('prod', '', '', false, false, $emptyProbe))->init(Request::create('http://localhost/'));

$partial = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$partial->executeStatement('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
$partialProbe = (new DockerRuntimeReadiness($partial, true))->probe();

$complete = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$complete->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY)');
$complete->executeStatement('CREATE TABLE yluser (id INTEGER PRIMARY KEY)');
$completeProbe = (new DockerRuntimeReadiness($complete, true))->probe();

$native = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$nativeProbe = (new DockerRuntimeReadiness($native, false))->probe();

$results = [
    'empty Docker database is a healthy secure unclaimed state' => $unclaimed === [
        'ready' => true, 'state' => 'unclaimed', 'database' => 'available', 'setupRequired' => true,
    ],
    'liveness is dependency free and non-cacheable' => $live->getStatusCode() === 200
        && str_contains((string) $live->headers->get('Cache-Control'), 'no-store')
        && json_decode((string) $live->getContent(), true)['status'] === 'alive',
    'unclaimed readiness is explicit without creating data' => $ready->getStatusCode() === 200
        && json_decode((string) $ready->getContent(), true)['setupRequired'] === true
        && $empty->createSchemaManager()->listTableNames() === [],
    'unclaimed browser entry is the accessible first-run workflow without a default credential' => $entry->getStatusCode() === 200
        && str_contains((string) $entry->getContent(), 'Sichere Ersteinrichtung')
        && str_contains((string) $entry->getContent(), 'Es gibt kein voreingestelltes Passwort')
        && str_contains((string) $entry->getContent(), 'src="/app/setup/setup.js"'),
    'partial unknown schema fails closed' => $partialProbe['ready'] === false && $partialProbe['state'] === 'incompatible',
    'minimum legacy identity tables identify claimed state' => $completeProbe['ready'] === true && $completeProbe['state'] === 'ready',
    'native deployment remains database-liveness compatible' => $nativeProbe['ready'] === true && $nativeProbe['state'] === 'ready',
];

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
