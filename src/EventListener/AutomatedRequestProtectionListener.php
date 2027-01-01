<?php

namespace App\EventListener;

use App\Security\SuspiciousRequestLimiter;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\KernelEvents;

final class AutomatedRequestProtectionListener implements EventSubscriberInterface
{
    private const APPLICATION_PATH_PREFIXES = [
        '/api/browser',
        '/api/editor',
        '/api/legacy',
        '/api/setup',
        '/app',
        '/sysop',
    ];

    private const BENIGN_BROWSER_PATHS = [
        '/apple-touch-icon.png',
        '/apple-touch-icon-precomposed.png',
        '/favicon.ico',
        '/robots.txt',
    ];

    private const SCANNER_PATH_PATTERN = <<<'REGEX'
        ~^/(?:
            \.env(?:[./].*)?|
            \.(?:git|svn|hg|aws|ssh)(?:/.*)?|
            wp-admin(?:/.*)?|
            wp-login\.php(?:/.*)?|
            xmlrpc\.php(?:/.*)?|
            phpmyadmin(?:/.*)?|
            pma(?:/.*)?|
            vendor(?:/.*)?|
            composer\.(?:json|lock)|
            server-(?:status|info)|
            actuator(?:/.*)?
        )/?$~ixD
        REGEX;

    private const SUSPICIOUS_STATUS_CODES = [
        Response::HTTP_NOT_FOUND,
        Response::HTTP_METHOD_NOT_ALLOWED,
    ];

    public function __construct(private readonly SuspiciousRequestLimiter $limiter)
    {
    }

    public static function getSubscribedEvents(): array
    {
        return [
            KernelEvents::REQUEST => ['onKernelRequest', 256],
            KernelEvents::RESPONSE => ['onKernelResponse', -256],
        ];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }

        $request = $event->getRequest();
        $path = $this->normalizePath($request->getPathInfo());

        // Scanner throttling protects the public routing surface; it must not
        // turn a valid application login or authenticated API request into a
        // 429. Authentication failures have their own identity-aware limiter.
        if ($this->isApplicationPath($path) || $this->isBenignBrowserPath($path)) {
            return;
        }

        $retryAfter = $this->limiter->getRetryAfter($this->clientIdentifier($request));
        if ($retryAfter > 0) {
            $event->setResponse($this->rateLimitedResponse($retryAfter));
            return;
        }

        if ($this->isKnownScannerPath($path)) {
            $response = new Response('', Response::HTTP_NOT_FOUND);
            $response->headers->set('Cache-Control', 'no-store, private');
            $event->setResponse($response);
        }
    }

    public function onKernelResponse(ResponseEvent $event): void
    {
        if (!$event->isMainRequest()
            || !in_array($event->getResponse()->getStatusCode(), self::SUSPICIOUS_STATUS_CODES, true)
            || $this->isBenignBrowserPath($this->normalizePath($event->getRequest()->getPathInfo()))
        ) {
            return;
        }

        $this->limiter->registerSuspiciousResponse($this->clientIdentifier($event->getRequest()));
    }

    private function normalizePath(string $path): string
    {
        $decodedPath = rawurldecode(str_replace('\\', '/', $path));
        $normalizedPath = preg_replace('~/+~', '/', '/'.ltrim($decodedPath, '/'));

        return is_string($normalizedPath) ? $normalizedPath : '/';
    }

    private function isKnownScannerPath(string $path): bool
    {
        return preg_match(self::SCANNER_PATH_PATTERN, $path) === 1;
    }

    private function isApplicationPath(string $path): bool
    {
        if ($path === '/') {
            return true;
        }

        foreach (self::APPLICATION_PATH_PREFIXES as $prefix) {
            if ($path === $prefix || str_starts_with($path, $prefix.'/')) {
                return true;
            }
        }

        return false;
    }

    private function isBenignBrowserPath(string $path): bool
    {
        return in_array(strtolower($path), self::BENIGN_BROWSER_PATHS, true);
    }

    private function clientIdentifier(Request $request): string
    {
        return $request->getClientIp() ?? 'unknown';
    }

    private function rateLimitedResponse(int $retryAfter): Response
    {
        $response = new Response('', Response::HTTP_TOO_MANY_REQUESTS);
        $response->headers->set('Retry-After', (string) $retryAfter);
        $response->headers->set('X-Yenda-RateLimit-Policy', 'suspicious-requests');
        $response->headers->set('Cache-Control', 'no-store, private');

        return $response;
    }
}
