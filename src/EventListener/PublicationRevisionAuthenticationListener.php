<?php

declare(strict_types=1);

namespace App\EventListener;

use App\Entity\legacy\YLUser;
use App\Security\BrowserSessionManager;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/** Resolves an optional browser session; resource state decides public/private access. */
final class PublicationRevisionAuthenticationListener implements EventSubscriberInterface
{
	public function __construct(private readonly BrowserSessionManager $sessions) {}
    public static function getSubscribedEvents(): array { return [KernelEvents::REQUEST => ['onKernelRequest', 17]]; }

    public function onKernelRequest(RequestEvent $event): void
    {
        $request = $event->getRequest();
        if (!$event->isMainRequest() || !str_starts_with($request->getPathInfo(), '/iiif/3/publication/')) { return; }
        // Authorization (including Basic) is deliberately ignored here. The
        // private immutable namespace accepts only the established UI session.
        $user = $this->sessions->resolveUser($request);
        $this->sessions->release($request);
        if (!$user instanceof YLUser) { return; }
        $request->attributes->set('yenda.userID', $user->getId());
        $request->attributes->set('yenda.user', $user);
        $request->attributes->set('yenda.username', $user->getUserName());
    }

}
