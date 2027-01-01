<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\EventListener\AutomatedRequestProtectionListener;
use App\EventListener\SecurityResponseHeadersListener;
use App\Security\SuspiciousRequestLimiter;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\HttpKernelInterface;
use Symfony\Component\RateLimiter\RateLimiterFactory;
use Symfony\Component\RateLimiter\Storage\InMemoryStorage;

$kernel = new class implements HttpKernelInterface {
    public function handle(Request $request, int $type = self::MAIN_REQUEST, bool $catch = true): Response
    {
        return new Response();
    }
};

$storage = new InMemoryStorage();
$limiter = new SuspiciousRequestLimiter(new RateLimiterFactory([
    'id' => 'test_suspicious_requests',
    'policy' => 'fixed_window',
    'limit' => 3,
    'interval' => '5 minutes',
], $storage));
$protection = new AutomatedRequestProtectionListener($limiter);

$requestEvent = static function (string $path, string $clientIp = '192.0.2.10') use ($kernel): RequestEvent {
    $request = Request::create('https://app.example.org'.$path, 'GET', [], [], [], ['REMOTE_ADDR' => $clientIp]);

    return new RequestEvent($kernel, $request, HttpKernelInterface::MAIN_REQUEST);
};

$recordResponse = static function (RequestEvent $requestEvent, int $statusCode) use ($kernel, $protection): void {
    $protection->onKernelResponse(new ResponseEvent(
        $kernel,
        $requestEvent->getRequest(),
        HttpKernelInterface::MAIN_REQUEST,
        new Response('', $statusCode),
    ));
};

$scannerRequest = $requestEvent('/%2eenv.local');
$protection->onKernelRequest($scannerRequest);
$scannerRejected = $scannerRequest->getResponse()?->getStatusCode() === Response::HTTP_NOT_FOUND;
$protection->onKernelResponse(new ResponseEvent(
    $kernel,
    $scannerRequest->getRequest(),
    HttpKernelInterface::MAIN_REQUEST,
    $scannerRequest->getResponse() ?? new Response(),
));

$ordinaryRequest = $requestEvent('/');
$protection->onKernelRequest($ordinaryRequest);
$ordinaryRequestAllowed = !$ordinaryRequest->hasResponse();
$recordResponse($ordinaryRequest, Response::HTTP_OK);

$secondMiss = $requestEvent('/missing-one');
$thirdMiss = $requestEvent('/missing-two');
$recordResponse($secondMiss, Response::HTTP_NOT_FOUND);
$recordResponse($thirdMiss, Response::HTTP_METHOD_NOT_ALLOWED);

$limitedRequest = $requestEvent('/unrecognized-after-limit');
$protection->onKernelRequest($limitedRequest);
$limitedResponse = $limitedRequest->getResponse();
$clientLimited = $limitedResponse?->getStatusCode() === Response::HTTP_TOO_MANY_REQUESTS
    && (int) $limitedResponse->headers->get('Retry-After') > 0
    && $limitedResponse->headers->get('X-Yenda-RateLimit-Policy') === 'suspicious-requests';

$applicationRequest = $requestEvent('/api/legacy/getProjects');
$browserSessionRequest = $requestEvent('/api/browser/session');
$applicationEntryRequest = $requestEvent('/app/client/index.html');
$protection->onKernelRequest($applicationRequest);
$protection->onKernelRequest($browserSessionRequest);
$protection->onKernelRequest($applicationEntryRequest);
$limitedClientApplicationAllowed = !$applicationRequest->hasResponse()
    && !$browserSessionRequest->hasResponse()
    && !$applicationEntryRequest->hasResponse();

$limitedScannerRequest = $requestEvent('/wp-login.php');
$protection->onKernelRequest($limitedScannerRequest);
$scannerStillLimited = $limitedScannerRequest->getResponse()?->getStatusCode() === Response::HTTP_TOO_MANY_REQUESTS;

$otherClientRequest = $requestEvent('/ordinary-path', '192.0.2.11');
$protection->onKernelRequest($otherClientRequest);
$differentClientAllowed = !$otherClientRequest->hasResponse();

$benignClientIp = '192.0.2.12';
foreach (['/favicon.ico', '/apple-touch-icon.png', '/robots.txt'] as $benignPath) {
    $benignRequest = $requestEvent($benignPath, $benignClientIp);
    $recordResponse($benignRequest, Response::HTTP_NOT_FOUND);
}
$afterBenignMisses = $requestEvent('/ordinary-path', $benignClientIp);
$protection->onKernelRequest($afterBenignMisses);
$benignBrowserMissesIgnored = !$afterBenignMisses->hasResponse();

$headersListener = new SecurityResponseHeadersListener();
$secureApiRequest = Request::create(
    'https://app.example.org/api/legacy/getProjects',
    'GET',
    [],
    [],
    [],
    ['HTTPS' => 'on'],
);
$apiResponse = new Response('', Response::HTTP_UNAUTHORIZED);
$headersListener->onKernelResponse(new ResponseEvent(
    $kernel,
    $secureApiRequest,
    HttpKernelInterface::MAIN_REQUEST,
    $apiResponse,
));

$browserApiRequest = Request::create(
    'https://app.example.org/api/legacy/getProjects',
    'GET',
    [],
    ['YENDASESSID' => 'expired-browser-session'],
    [],
    [
        'HTTPS' => 'on',
        'HTTP_X_YENDA_CSRF_TOKEN' => str_repeat('a', 64),
        'HTTP_SEC_FETCH_MODE' => 'cors',
    ],
);
$browserApiResponse = new Response('', Response::HTTP_UNAUTHORIZED);
$headersListener->onKernelResponse(new ResponseEvent(
    $kernel,
    $browserApiRequest,
    HttpKernelInterface::MAIN_REQUEST,
    $browserApiResponse,
));

$plainRequest = Request::create('http://localhost/');
$plainResponse = new Response();
$headersListener->onKernelResponse(new ResponseEvent(
    $kernel,
    $plainRequest,
    HttpKernelInterface::MAIN_REQUEST,
    $plainResponse,
));

echo json_encode([
    'scannerRejected' => $scannerRejected,
    'ordinaryRequestAllowed' => $ordinaryRequestAllowed,
    'clientLimited' => $clientLimited,
    'limitedClientApplicationAllowed' => $limitedClientApplicationAllowed,
    'scannerStillLimited' => $scannerStillLimited,
    'differentClientAllowed' => $differentClientAllowed,
    'benignBrowserMissesIgnored' => $benignBrowserMissesIgnored,
    'apiHeaders' => [
        'cacheControl' => $apiResponse->headers->get('Cache-Control'),
        'contentSecurityPolicy' => $apiResponse->headers->get('Content-Security-Policy'),
        'strictTransportSecurity' => $apiResponse->headers->get('Strict-Transport-Security'),
        'wwwAuthenticate' => $apiResponse->headers->get('WWW-Authenticate'),
        'xContentTypeOptions' => $apiResponse->headers->get('X-Content-Type-Options'),
        'xFrameOptions' => $apiResponse->headers->get('X-Frame-Options'),
        'xRobotsTag' => $apiResponse->headers->get('X-Robots-Tag'),
    ],
    'browserApiWwwAuthenticate' => $browserApiResponse->headers->get('WWW-Authenticate'),
    'plainHttpHasHsts' => $plainResponse->headers->has('Strict-Transport-Security'),
], JSON_THROW_ON_ERROR);
