<?php

namespace App\EventListener;

use App\Service\OperationalIncidentStore;
use Doctrine\DBAL\Exception as DbalException;
use Psr\Log\LoggerInterface;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Symfony\Component\HttpKernel\KernelEvents;

final class OperationalIncidentListener implements EventSubscriberInterface
{
    public const REQUEST_ATTRIBUTE = 'yenda.correlationID';
    public const RESPONSE_HEADER = 'X-Yenda-Correlation-ID';
    private const RECORDED_ATTRIBUTE = 'yenda.operationalIncidentRecorded';

    public function __construct(
        private readonly OperationalIncidentStore $incidentStore,
        private readonly LoggerInterface $logger,
    ) {
    }

    public static function getSubscribedEvents(): array
    {
        return [
            KernelEvents::REQUEST => ['onKernelRequest', 2048],
            KernelEvents::EXCEPTION => ['onKernelException', 0],
            KernelEvents::RESPONSE => ['onKernelResponse', -500],
        ];
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }
        $event->getRequest()->attributes->set(self::REQUEST_ATTRIBUTE, OperationalIncidentStore::createCorrelationId());
    }

    public function onKernelException(ExceptionEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }
        $exception = $event->getThrowable();
        $statusCode = $exception instanceof HttpExceptionInterface ? $exception->getStatusCode() : 500;
        if ($statusCode < 500) {
            return;
        }
        $request = $event->getRequest();
        $correlationId = $request->attributes->get(self::REQUEST_ATTRIBUTE);
        if (!OperationalIncidentStore::isCorrelationId($correlationId)) {
            $correlationId = OperationalIncidentStore::createCorrelationId();
            $request->attributes->set(self::REQUEST_ATTRIBUTE, $correlationId);
        }
        $category = $this->classify($exception);
        $severity = $this->severity($exception);

        if ($this->recordRequestIncident($correlationId, $category, $severity, $statusCode)) {
            $request->attributes->set(self::RECORDED_ATTRIBUTE, true);
        }
    }

    public function onKernelResponse(ResponseEvent $event): void
    {
        if (!$event->isMainRequest()) {
            return;
        }
        $request = $event->getRequest();
        $correlationId = $request->attributes->get(self::REQUEST_ATTRIBUTE);
        $statusCode = $event->getResponse()->getStatusCode();
        if ($statusCode >= 500
            && $request->attributes->get(self::RECORDED_ATTRIBUTE) !== true
            && OperationalIncidentStore::isCorrelationId($correlationId)
            && $this->recordRequestIncident($correlationId, 'application', 'error', $statusCode)
        ) {
            $request->attributes->set(self::RECORDED_ATTRIBUTE, true);
        }
        if (OperationalIncidentStore::isCorrelationId($correlationId)) {
            $event->getResponse()->headers->set(self::RESPONSE_HEADER, $correlationId);
        }
    }

    private function recordRequestIncident(
        string $correlationId,
        string $category,
        string $severity,
        int $statusCode,
    ): bool {
        try {
            $this->incidentStore->record(
                category: $category,
                severity: $severity,
                source: 'request',
                statusCode: $statusCode,
                correlationId: $correlationId,
            );
            $this->logger->error('Operational application incident recorded.', [
                'correlationId' => $correlationId,
                'category' => $category,
                'statusCode' => $statusCode,
            ]);

            return true;
        } catch (\Throwable) {
            // Incident instrumentation must never replace the original failure.
            return false;
        }
    }

    private function classify(\Throwable $exception): string
    {
        if ($exception instanceof DbalException || $exception instanceof \PDOException) {
            return 'database';
        }
        if (is_a($exception, 'Symfony\\Component\\ErrorHandler\\Error\\OutOfMemoryError')) {
            return 'resource';
        }

        return 'application';
    }

    private function severity(\Throwable $exception): string
    {
        return $exception instanceof \Error ? 'critical' : 'error';
    }
}
