<?php

declare(strict_types=1);

namespace App\EventListener;

use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Symfony\Component\HttpKernel\KernelEvents;

/** Keeps router/framework failures inside the closed private editor JSON contract. */
final class PublicationEditorHttpErrorListener implements EventSubscriberInterface
{
    public static function getSubscribedEvents(): array
    {
        return [KernelEvents::EXCEPTION => ['onKernelException', 100]];
    }

    public function onKernelException(ExceptionEvent $event): void
    {
        if (!$event->isMainRequest() || !str_starts_with($event->getRequest()->getPathInfo(), '/api/editor/')) {
            return;
        }

        $exception = $event->getThrowable();
        $status = $exception instanceof HttpExceptionInterface
            ? $exception->getStatusCode()
            : Response::HTTP_SERVICE_UNAVAILABLE;
        $status = in_array($status, [400, 401, 403, 404, 405, 409, 413, 422, 503], true)
            ? $status
            : Response::HTTP_SERVICE_UNAVAILABLE;
        $reason = match ($status) {
            Response::HTTP_BAD_REQUEST => 'publication_editor_request_malformed',
            Response::HTTP_UNAUTHORIZED => 'browser_session_required',
            Response::HTTP_FORBIDDEN => 'publication_editor_forbidden',
            Response::HTTP_NOT_FOUND => 'publication_editor_route_not_found',
            Response::HTTP_METHOD_NOT_ALLOWED => 'publication_editor_method_not_allowed',
            Response::HTTP_CONFLICT => 'publication_editor_conflict',
            Response::HTTP_REQUEST_ENTITY_TOO_LARGE => 'publication_editor_payload_too_large',
            Response::HTTP_UNPROCESSABLE_ENTITY => 'publication_editor_operation_invalid',
            default => 'publication_editor_unavailable',
        };
        $response = new JsonResponse(['error' => $reason], $status);
        if ($status === Response::HTTP_METHOD_NOT_ALLOWED && $exception instanceof HttpExceptionInterface) {
            $allow = $exception->getHeaders()['Allow'] ?? null;
            if (is_string($allow) && preg_match('/\A[A-Z, ]+\z/D', $allow) === 1) {
                $response->headers->set('Allow', $allow);
            }
        }
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $event->setResponse($response);
    }
}
