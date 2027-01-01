<?php

namespace App\Notification;

final class LegacyNotificationRequest
{
    public function __construct(
        private readonly ?string $credentials,
        private readonly ?string $request,
        private readonly int $projectId,
        private readonly mixed $data,
    ) {
    }

    public static function fromJson(string $payload): ?self
    {
        try {
            $decoded = json_decode($payload, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        if (!is_array($decoded)) {
            return null;
        }

        $projectId = $decoded['projectID'] ?? 0;

        return new self(
            isset($decoded['credentials']) && is_scalar($decoded['credentials']) ? (string) $decoded['credentials'] : null,
            isset($decoded['request']) && is_scalar($decoded['request']) ? (string) $decoded['request'] : null,
            is_numeric($projectId) ? (int) $projectId : 0,
            $decoded['data'] ?? null,
        );
    }

    public function getCredentials(): ?string
    {
        return $this->credentials;
    }

    public function getRequest(): ?string
    {
        return $this->request;
    }

    public function getProjectId(): int
    {
        return $this->projectId;
    }

    public function getData(): mixed
    {
        return $this->data;
    }
}