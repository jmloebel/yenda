<?php

declare(strict_types=1);

namespace App\EventListener;

use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Symfony\Component\HttpKernel\KernelEvents;

/** Privacy-preserving router/framework failures for immutable Revision routes. */
final class PublicationRevisionHttpErrorListener implements EventSubscriberInterface
{
    public static function getSubscribedEvents(): array { return [KernelEvents::EXCEPTION => ['onKernelException', 100]]; }

    public function onKernelException(ExceptionEvent $event): void
    {
        if (!$event->isMainRequest() || !str_starts_with($event->getRequest()->getPathInfo(), '/iiif/3/publication/')) { return; }
        $exception = $event->getThrowable();
        $status = $exception instanceof HttpExceptionInterface ? $exception->getStatusCode() : Response::HTTP_SERVICE_UNAVAILABLE;
        if (!in_array($status, [401, 404, 405, 406, 503], true)) { $status = Response::HTTP_SERVICE_UNAVAILABLE; }
        $response = new Response('', $status);
        if ($status === Response::HTTP_METHOD_NOT_ALLOWED && $exception instanceof HttpExceptionInterface) {
            $allow = $exception->getHeaders()['Allow'] ?? null;
            if (is_string($allow) && preg_match('/\A[A-Z, ]+\z/D', $allow) === 1) { $response->headers->set('Allow', $allow); }
        }
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->headers->set('Vary', 'Accept, Cookie');
        $response->headers->remove('WWW-Authenticate');
        $event->setResponse($response);
    }
}
