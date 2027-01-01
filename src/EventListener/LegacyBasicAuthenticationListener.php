<?php

namespace App\EventListener;

use App\Entity\legacy\YLUser;
use App\Security\BrowserSessionManager;
use App\Security\LegacyCredentialAuthenticator;
use App\Security\LegacyEndpointAuthorizationResolver;
use Psr\Log\LoggerInterface;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

class LegacyBasicAuthenticationListener implements EventSubscriberInterface
{
    public function __construct(
        private readonly LegacyEndpointAuthorizationResolver $authorizationResolver,
        private readonly BrowserSessionManager $browserSessions,
        private readonly LegacyCredentialAuthenticator $credentialAuthenticator,
        private readonly LoggerInterface $logger,
    )
    {
    }

    public static function getSubscribedEvents(): array
    {
        return [
            KernelEvents::REQUEST => ['onKernelRequest', 16],
        ];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }

        $request = $event->getRequest();
        if (!$this->authorizationResolver->requiresBasicAuth($request)) {
            return;
        }

        // A browser can keep sending a cached Basic Authorization header after
        // an earlier native credential prompt. Browser-session signals are
        // therefore authoritative: a stale ambient Basic header must never
        // override the session that the application just established.
        if ($this->browserSessions->hasSessionCookie($request)
            || $request->headers->has(BrowserSessionManager::CSRF_HEADER)
        ) {
            $sessionUser = $this->browserSessions->resolveUser($request);
            if ($sessionUser instanceof YLUser) {
                // The Java-compatible API contains historical GET mutations,
                // so every cookie-authenticated legacy request carries CSRF.
                if (!$this->browserSessions->isCsrfTokenValid($request)) {
                    $this->browserSessions->release($request);
                    $this->denyCsrf($event);
                    return;
                }
                $this->browserSessions->release($request);
                $this->attachUser($request, $sessionUser);
                return;
            }
            $this->browserSessions->release($request);
            $this->logRejection($request, 'invalid_browser_session');
            $this->denyAccess($event, Response::HTTP_UNAUTHORIZED);
            return;
        }

        $authorizationHeader = $request->headers->get('Authorization');
        if ($authorizationHeader === null) {
            $this->logRejection($request, 'missing_header');
            $this->denyAccess($event, Response::HTTP_UNAUTHORIZED);
            return;
        }

        $credentials = $this->extractCredentials($authorizationHeader);
        $clientIdentifier = $request->getClientIp() ?? 'unknown';
        if ($credentials === null) {
            $result = $this->credentialAuthenticator->authenticate('', '', $clientIdentifier);
            $this->logRejection($request, $result->isRateLimited() ? 'rate_limited' : 'malformed_header');
            $this->denyFromAuthenticationResult($event, $result->retryAfter);
            return;
        }

        [$username, $password] = $credentials;
        $result = $this->credentialAuthenticator->authenticate($username, $password, $clientIdentifier);
        if (!$result->isAuthenticated()) {
            $this->logRejection($request, $result->isRateLimited() ? 'rate_limited' : 'invalid_credentials');
            $this->denyFromAuthenticationResult($event, $result->retryAfter);
            return;
        }

        $this->attachUser($request, $result->user);
    }

    private function attachUser(Request $request, YLUser $user): void
    {
        $request->attributes->set('yenda.userID', $user->getId());
        $request->attributes->set('yenda.user', $user);
        $request->attributes->set('yenda.username', $user->getUserName());
    }

    private function denyCsrf(RequestEvent $event): void
    {
        $response = new Response('', Response::HTTP_FORBIDDEN);
        $response->headers->set('X-Yenda-CSRF', 'invalid');
        $response->headers->set('Cache-Control', 'no-store, private');
        $event->setResponse($response);
    }

    private function extractCredentials(?string $authorizationHeader): ?array
    {
        if (!is_string($authorizationHeader)
            || strlen($authorizationHeader) > 8192
            || preg_match('/^Basic\s+/i', $authorizationHeader) !== 1
        ) {
            return null;
        }

        $encoded = preg_replace('/^Basic\s+/i', '', $authorizationHeader);
        $decoded = is_string($encoded) ? base64_decode($encoded, true) : false;
        if (!is_string($decoded) || !str_contains($decoded, ':')) {
            return null;
        }

        return explode(':', $decoded, 2);
    }

    private function denyAccess(RequestEvent $event, int $statusCode): void
    {
        $response = new Response('', $statusCode);
        if ($statusCode === Response::HTTP_UNAUTHORIZED) {
            $response->headers->set('X-Yenda-Authentication', 'required');
        }
        $response->headers->set('Cache-Control', 'no-store, private');
        $event->setResponse($response);
    }

    private function denyFromAuthenticationResult(RequestEvent $event, int $retryAfter): void
    {
        if ($retryAfter <= 0) {
            $this->denyAccess($event, Response::HTTP_UNAUTHORIZED);
            return;
        }

        $response = new Response('', Response::HTTP_TOO_MANY_REQUESTS);
        $response->headers->set('Retry-After', (string) $retryAfter);
        $response->headers->set('X-Yenda-RateLimit-Policy', 'authentication');
        $response->headers->set('Cache-Control', 'no-store, private');
        $event->setResponse($response);
    }

    private function logRejection(Request $request, string $reason): void
    {
        $route = $request->attributes->get('_route');
        $this->logger->notice('Legacy API authentication rejected.', [
            'reason' => $reason,
            'method' => $request->getMethod(),
            'route' => is_string($route) ? $route : null,
        ]);
    }
}
