<?php

namespace App\EventListener;

use App\Security\LegacyEndpointAuthorizationResolver;
use App\Service\LegacyPublicationReadModel;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

class LegacyPublicationTokenListener implements EventSubscriberInterface
{
    public function __construct(
        private readonly LegacyPublicationReadModel $publicationReadModel,
        private readonly LegacyEndpointAuthorizationResolver $authorizationResolver,
    )
    {
    }

    public static function getSubscribedEvents(): array
    {
        return [
            KernelEvents::REQUEST => ['onKernelRequest', 15],
        ];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }

        $request = $event->getRequest();
        $projectId = $this->authorizationResolver->extractPublicationProjectId($request);
        if ($projectId === null) {
            return;
        }

        try {
            $preference = $this->publicationReadModel->findPreference($projectId, 'admin.publication.token');
        } catch (\Throwable) {
            $this->deny($event, Response::HTTP_SERVICE_UNAVAILABLE);
            return;
        }

        if ($preference === null) {
            $this->deny($event, Response::HTTP_NOT_FOUND);
            return;
        }

        $projectToken = $preference['value'];
        if (!is_string($projectToken) || $projectToken === '') {
            $this->deny($event, Response::HTTP_FORBIDDEN);
            return;
        }

        $token = $request->query->get('token');
        if (!is_string($token) || !hash_equals($projectToken, $token)) {
            $this->deny($event, Response::HTTP_FORBIDDEN);
        }
    }

    private function deny(RequestEvent $event, int $status): void
    {
        $response = new Response('', $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $event->setResponse($response);
    }
}
