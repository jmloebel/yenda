<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\EventListener\OperationalIncidentListener;
use App\Service\OperationalIncidentStore;
use Psr\Log\NullLogger;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;
use Symfony\Component\HttpKernel\HttpKernelInterface;

$root = sys_get_temp_dir().'/yenda-incident-contract-'.bin2hex(random_bytes(6));
mkdir($root, 0700, true);
$store = new OperationalIncidentStore($root);
$listener = new OperationalIncidentListener($store, new NullLogger());
$now = new DateTimeImmutable('2026-07-29T12:00:00+00:00');
$kernel = new class implements HttpKernelInterface {
    public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): Response
    {
        return new Response();
    }
};

$request = Request::create('/api/legacy/private?token=secret-token', 'POST', ['title' => 'private research title']);
$requestEvent = new RequestEvent($kernel, $request, HttpKernelInterface::MAIN_REQUEST);
$listener->onKernelRequest($requestEvent);
$requestCorrelationId = $request->attributes->get(OperationalIncidentListener::REQUEST_ATTRIBUTE);
$listener->onKernelException(new ExceptionEvent(
    $kernel,
    $request,
    HttpKernelInterface::MAIN_REQUEST,
    new RuntimeException('secret-token /private/server/path private research title'),
));
$response = new Response();
$listener->onKernelResponse(new ResponseEvent($kernel, $request, HttpKernelInterface::MAIN_REQUEST, $response));

$handledRequest = Request::create('/api/legacy/handled-private', 'POST', ['password' => 'handled-secret']);
$listener->onKernelRequest(new RequestEvent($kernel, $handledRequest, HttpKernelInterface::MAIN_REQUEST));
$handledResponse = new Response('legacy failure detail', 503);
$listener->onKernelResponse(new ResponseEvent($kernel, $handledRequest, HttpKernelInterface::MAIN_REQUEST, $handledResponse));

$notFoundRequest = Request::create('/scanner-path');
$listener->onKernelRequest(new RequestEvent($kernel, $notFoundRequest, HttpKernelInterface::MAIN_REQUEST));
$listener->onKernelException(new ExceptionEvent(
    $kernel,
    $notFoundRequest,
    HttpKernelInterface::MAIN_REQUEST,
    new NotFoundHttpException('ignored-secret'),
));

$projectSevenCorrelationId = $store->record(
    'exportPublication',
    'error',
    'background',
    7,
    null,
    null,
    $now->modify('-2 hours'),
);
$store->record('exportPetal', 'warning', 'background', 8, null, null, $now->modify('-3 hours'));
$store->record('application', 'error', 'request', null, 500, null, $now->modify('-8 days'));
file_put_contents($root.'/malformed.json', '{"message":"secret malformed detail"');

$snapshot = static function (string $directory): array {
    $snapshot = [];
    foreach (glob($directory.'/*') ?: [] as $path) {
        if (is_file($path)) {
            $snapshot[basename($path)] = hash_file('sha256', $path);
        }
    }
    ksort($snapshot);

    return $snapshot;
};
$beforeRead = $snapshot($root);
$system = $store->readRecent(null, 12, $now);
$projectSeven = $store->readRecent(7, 12, $now);
$afterRead = $snapshot($root);
$storedContents = '';
foreach (glob($root.'/*.json') ?: [] as $path) {
    $contents = file_get_contents($path);
    $storedContents .= is_string($contents) ? $contents : '';
}

$invalidRejected = false;
try {
    $store->record('arbitrary-secret-category', 'error', 'request');
} catch (InvalidArgumentException) {
    $invalidRejected = true;
}

echo json_encode([
    'requestCorrelationValid' => OperationalIncidentStore::isCorrelationId($requestCorrelationId),
    'responseCorrelationMatches' => $response->headers->get(OperationalIncidentListener::RESPONSE_HEADER) === $requestCorrelationId,
    'systemTotal' => $system['total'] ?? null,
    'systemCategories' => array_column($system['items'] ?? [], 'category'),
    'projectTotal' => $projectSeven['total'] ?? null,
    'projectCorrelationMatches' => ($projectSeven['items'][0]['correlationId'] ?? null) === $projectSevenCorrelationId,
    'projectScopeExact' => array_unique(array_column($projectSeven['items'] ?? [], 'projectId')) === [7],
    'retentionDays' => $system['retentionDays'] ?? null,
    'readOnly' => $beforeRead === $afterRead,
    'invalidRejected' => $invalidRejected,
    'redactedAtRest' => !str_contains($storedContents, 'secret-token')
        && !str_contains($storedContents, 'private/server/path')
        && !str_contains($storedContents, 'private research title')
        && !str_contains($storedContents, 'RuntimeException')
        && !str_contains($storedContents, '/api/legacy/private')
        && !str_contains($storedContents, '/api/legacy/handled-private')
        && !str_contains($storedContents, 'handled-secret')
        && !str_contains($storedContents, 'legacy failure detail')
        && !str_contains($storedContents, 'ignored-secret'),
], JSON_THROW_ON_ERROR);

$remove = static function (string $directory) use (&$remove): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (array_diff(scandir($directory) ?: [], ['.', '..']) as $entry) {
        $path = $directory.'/'.$entry;
        is_dir($path) ? $remove($path) : unlink($path);
    }
    rmdir($directory);
};
$remove($root);
