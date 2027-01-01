<?php

namespace App\Notification;

use Amp\Http\Server\Request;
use Amp\Websocket\WebsocketClient;

final readonly class AmpNotificationConnection implements NotificationConnectionInterface
{
    public function __construct(
        private WebsocketClient $client,
        private Request $request,
    ) {
    }

    public function getId(): int
    {
        return $this->client->getId();
    }

    public function getClientIdentifier(): string
    {
        $forwardedFor = $this->request->getHeader('x-forwarded-for');
        if (is_string($forwardedFor) && $forwardedFor !== '') {
            $addresses = array_map('trim', explode(',', $forwardedFor));
            $candidate = end($addresses);
            if (is_string($candidate) && filter_var($candidate, FILTER_VALIDATE_IP) !== false) {
                return $candidate;
            }
        }

        $remoteAddress = $this->client->getRemoteAddress();
        if (method_exists($remoteAddress, 'getAddress')) {
            $address = $remoteAddress->getAddress();
            if (is_string($address) && $address !== '') {
                return $address;
            }
        }

        return 'websocket-unknown';
    }

    public function send(string $payload): void
    {
        $this->client->sendText($payload);
    }

    public function close(int $code = 1000, string $reason = ''): void
    {
        if (!$this->client->isClosed()) {
            $this->client->close($code, $reason);
        }
    }
}
