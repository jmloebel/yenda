<?php

declare(strict_types=1);

use App\Controller\YendaLegacyClientController;
use Symfony\Component\HttpFoundation\Request;

require dirname(__DIR__, 2).'/vendor/autoload.php';

/** @return array{hasConfig: bool, containsCredentials: bool, cacheControl: string} */
function renderClient(
    string $environment,
    string $host,
    string $clientAddress,
    string $username = 'local-user',
    string $password = 'local-password',
): array {
    $controller = new YendaLegacyClientController($environment, $username, $password);
    $request = Request::create(
        sprintf('http://%s/', $host),
        'GET',
        [],
        [],
        [],
        ['REMOTE_ADDR' => $clientAddress],
    );
    $response = $controller->init($request);
    $content = (string) $response->getContent();

    return [
        'hasConfig' => str_contains($content, 'window.YendaRuntimeConfig'),
        'containsCredentials' => str_contains($content, $username) || str_contains($content, $password),
        'cacheControl' => (string) $response->headers->get('Cache-Control'),
    ];
}

$devLocalhost = renderClient('dev', 'localhost', '127.0.0.1');
$testLoopback = renderClient('test', '127.0.0.1', '::1');
$prodLocalhost = renderClient('prod', 'localhost', '127.0.0.1');
$devPublicHost = renderClient('dev', 'yenda.example.org', '127.0.0.1');
$devRemoteClient = renderClient('dev', 'localhost', '192.0.2.10');
$devMissingCredentials = renderClient('dev', 'localhost', '127.0.0.1', '', '');

echo json_encode([
    'devLocalhost' => $devLocalhost['hasConfig'],
    'testLoopback' => $testLoopback['hasConfig'],
    'prodLocalhost' => $prodLocalhost['hasConfig'],
    'devPublicHost' => $devPublicHost['hasConfig'],
    'devRemoteClient' => $devRemoteClient['hasConfig'],
    'devMissingCredentials' => $devMissingCredentials['hasConfig'],
    'devNoStore' => str_contains($devLocalhost['cacheControl'], 'no-store'),
    'productionLeaksCredentials' => $prodLocalhost['containsCredentials'],
], JSON_THROW_ON_ERROR);
