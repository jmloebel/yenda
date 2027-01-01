<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Controller\LegacyController;
use App\EventListener\LegacyPublicationTokenListener;
use App\Security\LegacyEndpointAuthorizationResolver;
use App\Service\LegacyPublicationReadModel;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\HttpKernelInterface;

$kernel = new class implements HttpKernelInterface {
    public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): \Symfony\Component\HttpFoundation\Response
    {
        return new \Symfony\Component\HttpFoundation\Response();
    }
};

$createConnection = static function (bool $withSchema = true): Connection {
    $connection = DriverManager::getConnection([
        'driver' => 'pdo_sqlite',
        'memory' => true,
    ]);
    if (!$withSchema) {
        return $connection;
    }

    $connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY)');
    $connection->executeStatement('CREATE TABLE ylpreference (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NULL)');
    $connection->insert('ylproject', ['id' => 7]);
    $connection->insert('ylproject', ['id' => 8]);
    $connection->insert('ylproject', ['id' => 9]);
    $connection->insert('ylpreference', [
        'id' => 1,
        'PROJECT_id' => 7,
        'keyname' => 'admin.publication.token',
        'value' => 'publication-token',
    ]);
    $connection->insert('ylpreference', [
        'id' => 2,
        'PROJECT_id' => 9,
        'keyname' => 'admin.publication.token',
        'value' => '',
    ]);

    return $connection;
};

$requestEvent = static function (int $projectId, ?string $token = null) use ($kernel): RequestEvent {
    $query = $token === null ? [] : ['token' => $token];
    $request = Request::create("https://app.example.org/api/legacy/publication/{$projectId}/projectdata.json", 'GET', $query);
    $request->attributes->set('_controller', LegacyController::class.'::getPublicationData');
    $request->attributes->set('id', $projectId);

    return new RequestEvent($kernel, $request, HttpKernelInterface::MAIN_REQUEST);
};

$exercise = static function (LegacyPublicationTokenListener $listener, RequestEvent $event): array {
    $listener->onKernelRequest($event);
    $response = $event->getResponse();

    return [
        'status' => $response?->getStatusCode(),
        'cacheControl' => $response?->headers->get('Cache-Control'),
    ];
};

$listener = new LegacyPublicationTokenListener(
    new LegacyPublicationReadModel($createConnection()),
    new LegacyEndpointAuthorizationResolver(),
);
$unavailableListener = new LegacyPublicationTokenListener(
    new LegacyPublicationReadModel($createConnection(false)),
    new LegacyEndpointAuthorizationResolver(),
);

echo json_encode([
    'valid' => $exercise($listener, $requestEvent(7, 'publication-token')),
    'missingToken' => $exercise($listener, $requestEvent(7)),
    'wrongToken' => $exercise($listener, $requestEvent(7, 'incorrect')),
    'missingPreference' => $exercise($listener, $requestEvent(8, 'anything')),
    'emptyPreference' => $exercise($listener, $requestEvent(9, 'anything')),
    'missingProject' => $exercise($listener, $requestEvent(404, 'anything')),
    'storageUnavailable' => $exercise($unavailableListener, $requestEvent(7, 'publication-token')),
], JSON_THROW_ON_ERROR);
