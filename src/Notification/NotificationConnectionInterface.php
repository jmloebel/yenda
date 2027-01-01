<?php

namespace App\Notification;

interface NotificationConnectionInterface
{
    public function getId(): int;

    public function getClientIdentifier(): string;

    public function send(string $payload): void;

    public function close(int $code = 1000, string $reason = ''): void;
}
