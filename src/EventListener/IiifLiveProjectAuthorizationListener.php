<?php

declare(strict_types=1);

namespace App\EventListener;

use App\Entity\legacy\YL_Roles;
use App\Security\LegacyProjectAccessChecker;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/** Exact-project Guest-or-higher authorization for every private live IIIF read. */
final class IiifLiveProjectAuthorizationListener implements EventSubscriberInterface
{
    public function __construct(private readonly LegacyProjectAccessChecker $accessChecker)
    {
    }

    public static function getSubscribedEvents(): array
    {
        return [KernelEvents::REQUEST => ['onKernelRequest', 14]];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest() || !str_starts_with($event->getRequest()->getPathInfo(), '/api/iiif/3/live/')) {
            return;
        }

        $request = $event->getRequest();
        $projectId = $request->attributes->get('projectId');
        if (!is_numeric($projectId) || (int) $projectId < 1) {
            $this->deny($event, Response::HTTP_NOT_FOUND);
            return;
        }

        try {
            if (!$this->accessChecker->projectExists((int) $projectId)) {
                $this->deny($event, Response::HTTP_NOT_FOUND);
                return;
            }
            if ($this->isSysop($request)) {
                return;
            }
            $userId = $request->attributes->get('yenda.userID');
            if (!is_numeric($userId)) {
                $this->deny($event, Response::HTTP_UNAUTHORIZED);
                return;
            }
            if (!$this->accessChecker->hasProjectAccess((int) $userId, (int) $projectId, YL_Roles::GUEST)) {
                $this->deny($event, Response::HTTP_FORBIDDEN);
            }
        } catch (\Throwable) {
            $this->deny($event, Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    private function isSysop(Request $request): bool
    {
        $username = $request->attributes->get('yenda.username');

        return is_string($username) && strcasecmp($username, 'sysop') === 0;
    }

    private function deny(RequestEvent $event, int $status): void
    {
        $response = new Response('', $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $event->setResponse($response);
    }
}
