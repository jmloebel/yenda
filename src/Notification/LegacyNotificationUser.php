<?php

namespace App\Notification;

use App\Entity\legacy\YLUser;

final class LegacyNotificationUser
{
    public function __construct(
        private readonly string $username,
        private readonly string $firstName,
        private readonly string $lastName,
    ) {
    }

    public static function fromEntity(YLUser $user): self
    {
        return new self(
            $user->getUserName(),
            $user->getFirstName(),
            $user->getLastName(),
        );
    }

    public function getUsername(): string
    {
        return $this->username;
    }

    public function getFirstName(): string
    {
        return $this->firstName;
    }

    public function getLastName(): string
    {
        return $this->lastName;
    }

    public function toArray(): array
    {
        return [
            'username' => $this->username,
            'firstName' => $this->firstName,
            'lastName' => $this->lastName,
        ];
    }
}