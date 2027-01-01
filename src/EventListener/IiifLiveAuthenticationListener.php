<?php

declare(strict_types=1);

namespace App\EventListener;

use App\Entity\legacy\YLUser;
use App\Security\BrowserSessionManager;
use App\Security\LegacyAuthenticationResult;
use App\Security\LegacyCredentialAuthenticator;
use Psr\Log\LoggerInterface;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/** Explicit authentication boundary for the private, read-only live IIIF API. */
final class IiifLiveAuthenticationListener implements EventSubscriberInterface
{
    public function __construct(
        private readonly BrowserSessionManager $browserSessions,
        private readonly LegacyCredentialAuthenticator $credentialAuthenticator,
        private readonly LoggerInterface $logger,
    ) {
    }

    public static function getSubscribedEvents(): array
    {
        return [KernelEvents::REQUEST => ['onKernelRequest', 16]];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest() || !$this->isIiifLiveRequest($event->getRequest())) {
            return;
        }

        $request = $event->getRequest();
        if ($this->browserSessions->hasSessionCookie($request)) {
            $user = $this->browserSessions->resolveUser($request);
            $this->browserSessions->release($request);
            if (!$user instanceof YLUser) {
                $this->reject($event, Response::HTTP_UNAUTHORIZED, 'invalid_browser_session');
                return;
            }
            $this->attachUser($request, $user);
            return;
        }

        $authorizationHeader = $request->headers->get('Authorization');
        if ($authorizationHeader === null) {
            $this->reject($event, Response::HTTP_UNAUTHORIZED, 'missing_header');
            return;
        }
        $credentials = $this->extractCredentials($authorizationHeader);
        if ($credentials === null) {
            $result = $this->credentialAuthenticator->authenticate('', '', $request->getClientIp() ?? 'unknown');
            if ($result->isRateLimited()) {
                $this->rejectFromResult($event, $result);
            } else {
                $this->reject($event, Response::HTTP_UNAUTHORIZED, 'malformed_header');
            }
            return;
        }

        $result = $this->credentialAuthenticator->authenticate(
            $credentials[0],
            $credentials[1],
            $request->getClientIp() ?? 'unknown',
        );
        if (!$result->isAuthenticated()) {
            $this->rejectFromResult($event, $result);
            return;
        }

        $this->attachUser($request, $result->user);
    }

    private function isIiifLiveRequest(Request $request): bool
    {
        return str_starts_with($request->getPathInfo(), '/api/iiif/3/live/');
    }

    /** @return array{string,string}|null */
    private function extractCredentials(?string $header): ?array
    {
        if (!is_string($header) || strlen($header) > 8192 || preg_match('/^Basic\s+/i', $header) !== 1) {
            return null;
        }
        $encoded = preg_replace('/^Basic\s+/i', '', $header);
        $decoded = is_string($encoded) ? base64_decode($encoded, true) : false;
        if (!is_string($decoded) || !str_contains($decoded, ':')) {
            return null;
        }

        return explode(':', $decoded, 2);
    }

    private function attachUser(Request $request, YLUser $user): void
    {
        $request->attributes->set('yenda.userID', $user->getId());
        $request->attributes->set('yenda.user', $user);
        $request->attributes->set('yenda.username', $user->getUserName());
    }

    private function rejectFromResult(RequestEvent $event, LegacyAuthenticationResult $result): void
    {
        if (!$result->isRateLimited()) {
            $this->reject($event, Response::HTTP_UNAUTHORIZED, 'invalid_credentials');
            return;
        }
        $response = $this->privateResponse(Response::HTTP_TOO_MANY_REQUESTS);
        $response->headers->set('Retry-After', (string) $result->retryAfter);
        $response->headers->set('X-Yenda-RateLimit-Policy', 'authentication');
        $event->setResponse($response);
        $this->logger->notice('Private live IIIF authentication rejected.', ['reason' => 'rate_limited']);
    }

    private function reject(RequestEvent $event, int $status, string $reason): void
    {
        $response = $this->privateResponse($status);
        if ($status === Response::HTTP_UNAUTHORIZED) {
            $response->headers->set('X-Yenda-Authentication', 'required');
        }
        $event->setResponse($response);
        $this->logger->notice('Private live IIIF authentication rejected.', ['reason' => $reason]);
    }

    private function privateResponse(int $status): Response
    {
        $response = new Response('', $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');

        return $response;
    }
}
