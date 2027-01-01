<?php

declare(strict_types=1);

namespace App\Service;

use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\util\MetadataHelper;

/**
 * Reproduces the compatibility preferences created by YendaLegacyREST when a
 * project is first returned to a legacy client.
 */
final class LegacyProjectUpgrade
{
    public const PROJECT_VERSION_KEY = 'system.project.version';
    public const PROJECT_VERSION = '1.1';
    public const PUBLICATION_TOKEN_KEY = 'admin.publication.token';
    public const PUBLICATION_TOKEN_LENGTH = 32;

    /**
     * @return list<YLPreference> newly attached preferences which still need
     *         to be persisted by the caller
     */
    public function createMissingPreferences(YLProject $project): array
    {
        $createdPreferences = [];

        if (MetadataHelper::findPreference($project, self::PROJECT_VERSION_KEY) === null) {
            $createdPreferences[] = new YLPreference(
                self::PROJECT_VERSION_KEY,
                self::PROJECT_VERSION,
                $project
            );
        }

        if (MetadataHelper::findPreference($project, self::PUBLICATION_TOKEN_KEY) === null) {
            $createdPreferences[] = new YLPreference(
                self::PUBLICATION_TOKEN_KEY,
                $this->generatePublicationToken(),
                $project
            );
        }

        return $createdPreferences;
    }

    private function generatePublicationToken(): string
    {
        // Java emitted 32 lowercase hexadecimal characters. Cryptographic
        // randomness keeps that contract and is safer for browser URLs.
        return bin2hex(random_bytes(intdiv(self::PUBLICATION_TOKEN_LENGTH, 2)));
    }
}
