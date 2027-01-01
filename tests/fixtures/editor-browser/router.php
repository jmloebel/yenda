<?php
declare(strict_types=1);
require __DIR__.'/application.php';
[$kernel] = editorBrowserFixture(getenv('YENDA_EDITOR_BROWSER_ROOT') ?: '');
$root = dirname($kernel->getProjectDir());
$public = realpath(dirname(__DIR__, 3).'/public');
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$file = realpath($public.rawurldecode($path));
if ($file && str_starts_with($file, $public.'/') && is_file($file) && !str_ends_with($file, '.php')) { return false; }
$request = Symfony\Component\HttpFoundation\Request::createFromGlobals();
// Deliberate test-only fault, armed on disk by the operator; no HTTP control route.
$fault = match (true) {
    $request->isMethod('PATCH') && in_array($path, ['/api/legacy/updateFlexMetadataRecord', '/api/legacy/updateFlexMetadataRecords'], true) => $root.'/fail-next-metadata-save',
    $request->isMethod('PATCH') && $path === '/api/legacy/updateLayerProperties' => $root.'/fail-next-layer-save',
    $request->isMethod('PATCH') && $path === '/api/legacy/updateLightTable' => $root.'/fail-next-lighttable-save',
    $request->isMethod('GET') && $path === '/api/legacy/getBaseElement/14' => $root.'/fail-next-text-read',
    default => null,
};
if ($fault !== null && is_file($fault)) {
    unlink($fault);
    $response = new Symfony\Component\HttpFoundation\JsonResponse('Synthetic unavailable request', 503, ['Cache-Control' => 'no-store']);
} else {
    $response = $kernel->handle($request);
}
file_put_contents($root.'/requests.jsonl', json_encode(['method' => $request->getMethod(), 'path' => $path, 'status' => $response->getStatusCode()])."\n", FILE_APPEND | LOCK_EX);
$response->send();
$kernel->terminate($request, $response);
