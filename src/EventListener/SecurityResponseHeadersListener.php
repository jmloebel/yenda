<?php

namespace App\EventListener;

use App\Security\BrowserSessionManager;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\KernelEvents;

final class SecurityResponseHeadersListener implements EventSubscriberInterface
{
    private const CONTENT_SECURITY_POLICY = "base-uri 'self'; frame-ancestors 'self'; object-src 'none'; connect-src 'self'";

    public static function getSubscribedEvents(): array
    {
        return [KernelEvents::RESPONSE => ['onKernelResponse', -512]];
    }

    public function onKernelResponse(ResponseEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }

        $request = $event->getRequest();
        $response = $event->getResponse();
        $headers = $response->headers;

        $headers->set('X-Content-Type-Options', 'nosniff');
        $headers->set('Referrer-Policy', 'same-origin');
        $headers->set('X-Frame-Options', 'SAMEORIGIN');
        $headers->set('Content-Security-Policy', self::CONTENT_SECURITY_POLICY);
        $headers->set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
        $headers->set('X-Permitted-Cross-Domain-Policies', 'none');
        $headers->set('X-Robots-Tag', 'noindex, nofollow, noarchive');

        if ($request->isSecure()) {
            $headers->set('Strict-Transport-Security', 'max-age=31536000');
        }

        if ($this->isPrivateApiRequest($request)) {
            $headers->set('Cache-Control', 'no-store, private');
            $headers->set('Pragma', 'no-cache');
        }

        if ($response->getStatusCode() === Response::HTTP_UNAUTHORIZED
            && $this->isPrivateApiRequest($request)
            && !str_starts_with($request->getPathInfo(), '/api/editor/')
            && !$this->isBrowserRequest($request)
        ) {
            $headers->set('WWW-Authenticate', 'Basic realm="Yenda", charset="UTF-8"');
        }
    }

    private function isLegacyApiRequest(Request $request): bool
    {
        $path = $request->getPathInfo();

        return $path === '/api/legacy' || str_starts_with($path, '/api/legacy/');
    }

    private function isPrivateApiRequest(Request $request): bool
    {
        $path = $request->getPathInfo();

        return $this->isLegacyApiRequest($request)
            || str_starts_with($path, '/api/setup')
            || str_starts_with($path, '/api/editor/')
            || str_starts_with($path, '/api/iiif/3/live/');
    }

    /**
     * A Basic challenge makes browsers open their own credential dialog before
     * the JavaScript client can handle a rejected/expired application session.
     * Preserve that challenge for Java and other legacy HTTP clients, but never
     * emit it for a request that carries browser-session or Fetch metadata.
     */
    private function isBrowserRequest(Request $request): bool
    {
        if ($request->headers->has(BrowserSessionManager::CSRF_HEADER)
            || $request->cookies->has(BrowserSessionManager::COOKIE_NAME)
        ) {
            return true;
        }

        if (strcasecmp((string) $request->headers->get('X-Requested-With'), 'XMLHttpRequest') === 0) {
            return true;
        }

        return $request->headers->has('Sec-Fetch-Mode')
            || $request->headers->has('Sec-Fetch-Dest')
            || $request->headers->has('Sec-Fetch-Site');
    }
}
