<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\PublicationTokenRequired;
use App\Attribute\PublicEndpoint;
use App\Kernel;
use App\Security\LegacyEndpointAuthorizationResolver;
use Symfony\Component\Dotenv\Dotenv;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\RouterInterface;

(new Dotenv())->bootEnv(dirname(__DIR__, 2).'/.env');
$_SERVER['LOCK_DSN'] = $_ENV['LOCK_DSN'] = 'flock';
putenv('LOCK_DSN=flock');

$kernel = new Kernel('test', false);
$kernel->boot();

$router = $kernel->getContainer()->get('router');
if (!$router instanceof RouterInterface) {
    throw new RuntimeException('Symfony router unavailable.');
}

$resolver = new LegacyEndpointAuthorizationResolver();
$policies = ['basic' => [], 'publication-token' => [], 'public' => []];
$errors = [];

foreach ($router->getRouteCollection() as $routeName => $route) {
    $path = $route->getPath();
    if (!str_starts_with($path, '/api/legacy/')) {
        continue;
    }

    $controller = $route->getDefault('_controller');
    if (!is_string($controller) || !str_contains($controller, '::')) {
        $errors[] = sprintf('%s has no inspectable controller.', $routeName);
        continue;
    }

    [$className, $methodName] = explode('::', $controller, 2);
    if (!class_exists($className) || !method_exists($className, $methodName)) {
        $errors[] = sprintf('%s points to unavailable controller %s.', $routeName, $controller);
        continue;
    }

    $methods = $route->getMethods();
    if ($methods === []) {
        $errors[] = sprintf('%s accepts every HTTP method.', $routeName);
        continue;
    }

    $method = new ReflectionMethod($className, $methodName);
    $isPublic = $method->getAttributes(PublicEndpoint::class) !== [];
    $requiresPublicationToken = $method->getAttributes(PublicationTokenRequired::class) !== [];
    if ($isPublic && $requiresPublicationToken) {
        $errors[] = sprintf('%s has conflicting public and publication-token policies.', $routeName);
        continue;
    }

    $policy = $isPublic ? 'public' : ($requiresPublicationToken ? 'publication-token' : 'basic');
    $request = Request::create($path, $methods[0]);
    $request->attributes->set('_controller', $controller);
    $request->attributes->set('id', 41);

    $basicRequired = $resolver->requiresBasicAuth($request);
    $publicationProjectId = $resolver->extractPublicationProjectId($request);
    if (($policy === 'basic') !== $basicRequired) {
        $errors[] = sprintf('%s does not enforce its effective Basic-auth policy.', $routeName);
    }
    if ($policy === 'publication-token' && $publicationProjectId !== 41) {
        $errors[] = sprintf('%s does not resolve its publication project.', $routeName);
    }
    if ($policy !== 'publication-token' && $publicationProjectId !== null) {
        $errors[] = sprintf('%s unexpectedly resolves a publication token policy.', $routeName);
    }

    $policies[$policy][] = $path;
}

foreach ($policies as &$paths) {
    sort($paths, SORT_STRING);
}
unset($paths);

$requestStatuses = [];
$requestBodies = [];
$responseContentTypes = [];
foreach ([
    'protected' => ['/api/legacy/getProjects', 'GET'],
    'protectedExport' => ['/api/legacy/publication/1/export', 'POST'],
    'publicVersion' => ['/api/legacy/getVersionID', 'GET'],
    'publicClientVersion' => ['/api/legacy/getClientVersionID', 'GET'],
    'wrongMethod' => ['/api/legacy/getVersionID', 'POST'],
] as $name => [$path, $method]) {
    $request = Request::create($path, $method, server: ['REMOTE_ADDR' => '192.0.2.20']);
    $response = $kernel->handle($request);
    $requestStatuses[$name] = $response->getStatusCode();
    $requestBodies[$name] = $response->getContent();
    $responseContentTypes[$name] = $response->headers->get('Content-Type');
    $kernel->terminate($request, $response);
}

$routeParameterValue = static function (string $name): string {
    return match ($name) {
        'uuid' => '00000000-0000-4000-8000-000000000001',
        'jobId' => str_repeat('a', 32),
        'language', 'defaultLanguage' => 'en',
        'role' => 'USER',
        'size' => 'HI_THUMBNAIL',
        'scale', 'quota', 'sortOrder' => '1',
        'filename' => 'contract.jpg',
        'repositoryIDString' => 'repository',
        'text', 'fields', 'userName', 'adminUsername', 'templateURI', 'templateURL' => 'contract',
        default => '1',
    };
};

$runtimeBasicErrors = [];
$runtimeBasicRouteCount = 0;
foreach ($router->getRouteCollection() as $routeName => $route) {
    $path = $route->getPath();
    if (!in_array($path, $policies['basic'], true)) {
        continue;
    }

    $runtimeBasicRouteCount++;
    $runtimePath = preg_replace_callback(
        '/\{([^}]+)\}/',
        static fn (array $match): string => rawurlencode($routeParameterValue($match[1])),
        $path,
    );
    if (!is_string($runtimePath)) {
        $runtimeBasicErrors[] = sprintf('%s could not construct a runtime path.', $routeName);
        continue;
    }

    $method = $route->getMethods()[0];
    $request = Request::create($runtimePath, $method, server: ['REMOTE_ADDR' => '198.51.100.22']);
    $response = $kernel->handle($request);
    if ($response->getStatusCode() !== Response::HTTP_UNAUTHORIZED) {
        $runtimeBasicErrors[] = sprintf(
            '%s allowed an unauthenticated %s request with status %d.',
            $routeName,
            $method,
            $response->getStatusCode(),
        );
    }
    if ($response->headers->get('X-Yenda-Authentication') !== 'required') {
        $runtimeBasicErrors[] = sprintf('%s omitted its authentication challenge marker.', $routeName);
    }
    $kernel->terminate($request, $response);
}
$errors = [...$errors, ...$runtimeBasicErrors];

$kernel->shutdown();

echo json_encode([
    'errors' => $errors,
    'policies' => $policies,
    'requestStatuses' => $requestStatuses,
    'runtimeBasicRouteCount' => $runtimeBasicRouteCount,
    'publicContracts' => [
        'serviceVersion' => [
            'body' => $requestBodies['publicVersion'],
            'contentType' => $responseContentTypes['publicVersion'],
        ],
        'minimumClientVersion' => [
            'body' => $requestBodies['publicClientVersion'],
            'contentType' => $responseContentTypes['publicClientVersion'],
        ],
    ],
    'expectedStatuses' => [
        'protected' => Response::HTTP_UNAUTHORIZED,
        'protectedExport' => Response::HTTP_UNAUTHORIZED,
        'publicVersion' => Response::HTTP_OK,
        'publicClientVersion' => Response::HTTP_OK,
        'wrongMethod' => Response::HTTP_METHOD_NOT_ALLOWED,
    ],
], JSON_THROW_ON_ERROR);
