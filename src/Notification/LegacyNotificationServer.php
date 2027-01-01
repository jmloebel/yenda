<?php

namespace App\Notification;

use Amp\ByteStream\BufferException;
use Amp\Http\Server\Request;
use Amp\Http\Server\Response;
use Amp\Websocket\Server\WebsocketClientHandler;
use Amp\Websocket\WebsocketClient;
use Amp\Websocket\WebsocketCloseCode;
use Amp\Websocket\WebsocketClosedException;
use Psr\Log\LoggerInterface;

final class LegacyNotificationServer implements WebsocketClientHandler
{
    private const MAX_REQUEST_BYTES = 16384;

    /** @var array<int, UserSubscription> */
    private array $subscriptions = [];

    /** @var array<int, NotificationAccessGrant> */
    private array $accessGrants = [];

    /** @var array<string, true> */
    private array $processedFiles = [];

    private int $bootTimestamp = 0;

    public function __construct(
        private readonly LegacyNotificationService $notificationService,
        private readonly LoggerInterface $logger,
        private readonly ?LegacyNotificationAuthorization $authorization = null,
    ) {
    }

    public function boot(): void
    {
        $this->bootTimestamp = $this->notificationService->createTimestamp();
    }

    public function handleClient(WebsocketClient $client, Request $request, Response $response): void
    {
        $connection = new AmpNotificationConnection($client, $request);

        try {
            foreach ($client as $message) {
                if (!$message->isText()) {
                    $connection->close(WebsocketCloseCode::UNACCEPTABLE_TYPE, 'Text messages are required.');
                    break;
                }

                try {
                    $payload = $message->buffer(limit: self::MAX_REQUEST_BYTES + 1);
                } catch (BufferException) {
                    $connection->close(WebsocketCloseCode::MESSAGE_TOO_LARGE, 'Request exceeds the size limit.');
                    break;
                }

                $this->processMessage($connection, $payload);
            }
        } catch (WebsocketClosedException) {
            // A peer may close while a message is being received or a payload is being sent.
        } catch (\Throwable $exception) {
            $this->logger->debug('Legacy notification websocket error.', [
                'connection' => $connection->getId(),
                'exception' => $exception->getMessage(),
            ]);
        } finally {
            $this->endUserSession($connection);
        }
    }

    private function processMessage(NotificationConnectionInterface $from, string $msg): void
    {
        if (strlen($msg) > self::MAX_REQUEST_BYTES) {
            $from->close(WebsocketCloseCode::MESSAGE_TOO_LARGE, 'Request exceeds the size limit.');
            return;
        }

        $request = LegacyNotificationRequest::fromJson($msg);
        if (!$request instanceof LegacyNotificationRequest) {
            return;
        }

        $requestType = $request->getRequest();
        if ($requestType === null || strcasecmp($requestType, 'subscribe-project') !== 0) {
            return;
        }

        try {
            $grant = $this->authorization?->authorize($request->getCredentials(), $this->getClientIdentifier($from), $request->getProjectId());
        } catch (\Throwable) {
            $grant = null;
        }
        if ($grant === null) {
            $this->endUserSession($from, WebsocketCloseCode::POLICY_VIOLATION);
            return;
        }

        // Account changes on one socket must not retain the previous subscription.
        $previous = $this->subscriptions[$from->getId()] ?? null;
        if ($previous !== null && $this->accessGrants[$from->getId()]->userId !== $grant->userId) {
            $this->endUserSession($from, WebsocketCloseCode::POLICY_VIOLATION);
            return;
        }
        $subscription = $previous ?? new UserSubscription($grant->user, $from);
        $this->subscriptions[$from->getId()] = $subscription;
        $this->accessGrants[$from->getId()] = $grant;
        $subscription->setUser($grant->user)->setConnection($from);

        $this->notifyUserSubscription($subscription, $request->getProjectId());

        if ($request->getProjectId() > 0) {
            $this->acknowledgeSubscriptionInfo($subscription, $from, $request->getProjectId());
        }
    }

    public function flushQueuedNotifications(): void
    {
        // Also revoke idle sockets; do not wait for another edit to check access.
        foreach ($this->subscriptions as $subscription) {
            $this->checkAccess($subscription->getConnection());
        }
        if ($this->bootTimestamp === 0) {
            $this->boot();
        }

        foreach ($this->notificationService->readQueuedPayloads($this->bootTimestamp, $this->processedFiles) as $event) {
            $file = $event['file'];
            $payload = $event['payload'];

            if (!is_string($file) || !is_array($payload)) {
                continue;
            }

            $this->processedFiles[$file] = true;
            $projectId = isset($payload['projectID']) && is_numeric($payload['projectID']) ? (int) $payload['projectID'] : 0;
            if ($projectId <= 0) {
                continue;
            }

            $origin = $payload['from']['username'] ?? null;
            foreach ($this->subscriptions as $subscription) {
                if ($subscription->getProjectId() !== $projectId) {
                    continue;
                }

                if (is_string($origin) && strcasecmp($subscription->getUser()->getUsername(), $origin) === 0) {
                    continue;
                }

                $this->sendPayload($subscription->getConnection(), $payload);
            }
        }
    }

    private function acknowledgeSubscriptionInfo(UserSubscription $subscriber, NotificationConnectionInterface $connection, int $projectId): void
    {
        $subscribers = [];
        foreach ($this->subscriptions as $subscription) {
            // Presence is private project data too, including the listed peers.
            if (!$this->checkAccess($subscription->getConnection())) continue;
            if ($subscription->getProjectId() !== $projectId) {
                continue;
            }

            if (strcasecmp($subscription->getUser()->getUsername(), $subscriber->getUser()->getUsername()) === 0) {
                continue;
            }

            $subscribers[] = $subscription->getUser()->toArray();
        }

        if ($subscribers !== []) {
            $this->sendNotificationTo($connection, $subscriber->getUser(), 'project-subscribers', $projectId, $subscribers);
        }
    }

    private function notifyUserSubscription(UserSubscription $subscription, int $projectId): void
    {
        $oldProjectId = $subscription->getProjectId();
        if ($oldProjectId > 0) {
            $this->notifyUserUnsubscribe($subscription->getUser(), $oldProjectId);
        }

        $subscription->setProjectId($projectId);
        if ($projectId <= 0) {
            return;
        }

        foreach ($this->subscriptions as $peer) {
            if ($peer->getProjectId() !== $projectId) {
                continue;
            }

            if (strcasecmp($peer->getUser()->getUsername(), $subscription->getUser()->getUsername()) === 0) {
                continue;
            }

            $this->sendNotificationTo($peer->getConnection(), $subscription->getUser(), 'subscribe-project', $projectId);
        }
    }

    private function notifyUserUnsubscribe(LegacyNotificationUser $user, int $projectId): void
    {
        if ($projectId <= 0) {
            return;
        }

        foreach ($this->subscriptions as $subscription) {
            if ($subscription->getProjectId() !== $projectId) {
                continue;
            }

            if (strcasecmp($subscription->getUser()->getUsername(), $user->getUsername()) === 0) {
                continue;
            }

            $this->sendNotificationTo($subscription->getConnection(), $user, 'unsubscribe-project', $projectId);
        }
    }

    private function sendNotificationTo(NotificationConnectionInterface $connection, LegacyNotificationUser $user, string $message, int $projectId, mixed $data = null): void
    {
        $this->sendPayload(
            $connection,
            $this->notificationService->createPayload($user, $message, $projectId, $data),
        );
    }

    private function sendPayload(NotificationConnectionInterface $connection, array $payload): void
    {
        if (!$this->checkAccess($connection)) return;
        try {
            $connection->send($this->notificationService->encodePayload($payload));
        } catch (\Throwable $exception) {
            $this->logger->warning('Legacy notification delivery failed.', [
                'connection' => $connection->getId(),
                'exception' => $exception->getMessage(),
                'message' => $payload['message'] ?? null,
            ]);

            $this->endUserSession($connection);
        }
    }

    private function checkAccess(NotificationConnectionInterface $connection): bool
    {
        try {
            $grant = $this->accessGrants[$connection->getId()] ?? null;
            if ($grant !== null && $this->authorization?->isCurrent($grant)) return true;
        } catch (\Throwable) {
            // Database/revocation failures must not fall back to stale access.
        }
        $this->endUserSession($connection, WebsocketCloseCode::POLICY_VIOLATION);
        return false;
    }

    private function endUserSession(NotificationConnectionInterface $connection, int $code = 1000): void
    {
        $subscription = $this->subscriptions[$connection->getId()] ?? null;
        // Remove first: validating peers during unsubscribe can itself revoke them.
        unset($this->subscriptions[$connection->getId()], $this->accessGrants[$connection->getId()]);
        if ($subscription instanceof UserSubscription && $subscription->getProjectId() > 0) {
            $this->notifyUserUnsubscribe($subscription->getUser(), $subscription->getProjectId());
        }
        try {
            $connection->close($code);
        } catch (\Throwable) {
        }
    }

    private function getClientIdentifier(NotificationConnectionInterface $connection): string
    {
        return $connection->getClientIdentifier();
    }
}
