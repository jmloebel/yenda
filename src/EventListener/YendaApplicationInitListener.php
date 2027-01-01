<?php

namespace App\EventListener;

use App\YendaApplication;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/**
 * Kernel Event Listener that initializes YendaApplication on the first request.
 * This ensures the YendaStorageManager singleton is created early and is available
 * to all controllers throughout the application lifecycle.
 */
class YendaApplicationInitListener implements EventSubscriberInterface
{
    private bool $initialized = false;

    public static function getSubscribedEvents(): array
    {
        return [
            KernelEvents::REQUEST => ['onKernelRequest', 8],
        ];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        // Initialize YendaApplication only once on the first request
        if (!$this->initialized) {
            YendaApplication::initialize();
            $this->initialized = true;
        }
    }
}
