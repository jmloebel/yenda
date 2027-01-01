<?php

declare(strict_types=1);

namespace App\EventListener;

use App\Entity\legacy\YLUser;
use App\Security\BrowserSessionManager;
use Psr\Log\LoggerInterface;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/** Session-only authentication and CSRF boundary for private Publication editor APIs. */
final class PublicationEditorAuthenticationListener implements EventSubscriberInterface
{
    public function __construct(
        private readonly BrowserSessionManager $browserSessions,
        private readonly LoggerInterface $logger,
    ) {
    }

    public static function getSubscribedEvents(): array
    {
        return [KernelEvents::REQUEST => ['onKernelRequest', 17]];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest() || !$this->isEditorRequest($event->getRequest())) {
            return;
        }

        $request = $event->getRequest();
        // Basic credentials are never an authentication option for this
        // namespace. A valid browser session remains authoritative even if a
        // browser sends a stale ambient Authorization header.
        $user = $this->browserSessions->resolveUser($request);
        if (!$user instanceof YLUser) {
            $this->browserSessions->release($request);
            $this->reject($event, Response::HTTP_UNAUTHORIZED, 'browser_session_required');
            return;
        }
        if (!$request->isMethodSafe(false) && !$this->browserSessions->isCsrfTokenValid($request)) {
            $this->browserSessions->release($request);
            $this->reject($event, Response::HTTP_FORBIDDEN, 'csrf_validation_failed');
            return;
        }

        $request->attributes->set('yenda.userID', $user->getId());
        $request->attributes->set('yenda.user', $user);
        $request->attributes->set('yenda.username', $user->getUserName());
        $this->browserSessions->release($request);
    }

    private function isEditorRequest(Request $request): bool
    {
        $path = $request->getPathInfo();
        return str_starts_with($path, '/api/editor/projects/')
            || str_starts_with($path, '/api/editor/assistance/projects/');
    }

    private function reject(RequestEvent $event, int $status, string $reason): void
    {
        $response = new JsonResponse(['error' => $reason], $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        if ($status === Response::HTTP_UNAUTHORIZED) {
            $response->headers->set('X-Yenda-Authentication', 'required');
        }
        $event->setResponse($response);
        $this->logger->notice('Private Publication editor request rejected.', ['reason' => $reason]);
    }
}
