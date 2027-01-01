<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Read-only Docker readiness; it never installs, migrates or repairs data. */
final class DockerRuntimeReadiness
{
    private const REQUIRED_LEGACY_TABLES = ['ylproject', 'yluser'];

    public function __construct(
        private readonly Connection $connection,
        #[Autowire('%env(bool:YENDA_DOCKER_MODE)%')]
        private readonly bool $dockerMode = false,
        private readonly ?DockerInstallationStateStore $installation = null,
    ) {}

    public function isDockerMode(): bool
    {
        return $this->dockerMode;
    }

    /** @return array{ready: bool, state: string, database: string, setupRequired: bool} */
    public function probe(): array
    {
        try {
            $this->connection->executeQuery('SELECT 1')->fetchOne();
            if (!$this->dockerMode) {
                return ['ready' => true, 'state' => 'ready', 'database' => 'available', 'setupRequired' => false];
            }

            $installationState = $this->installation?->read()['state'] ?? null;
            if ($installationState === DockerInstallationStateStore::RECOVERY_REQUIRED) {
                return ['ready' => false, 'state' => 'recovery_required', 'database' => 'available', 'setupRequired' => false];
            }
            if ($installationState === DockerInstallationStateStore::INCOMPATIBLE) {
                return ['ready' => false, 'state' => 'incompatible', 'database' => 'available', 'setupRequired' => false];
            }

            $tables = array_map('strtolower', $this->connection->createSchemaManager()->listTableNames());
            if ($tables === []) {
                if ($installationState === DockerInstallationStateStore::READY) {
                    return ['ready' => false, 'state' => 'incompatible', 'database' => 'available', 'setupRequired' => false];
                }
                if ($installationState === DockerInstallationStateStore::PROVISIONING) {
                    return ['ready' => true, 'state' => 'provisioning', 'database' => 'available', 'setupRequired' => true];
                }
                if ($installationState === DockerInstallationStateStore::CLAIMABLE) {
                    return ['ready' => true, 'state' => 'claimable', 'database' => 'available', 'setupRequired' => true];
                }
                return ['ready' => true, 'state' => 'unclaimed', 'database' => 'available', 'setupRequired' => true];
            }
            foreach (self::REQUIRED_LEGACY_TABLES as $required) {
                if (!in_array($required, $tables, true)) {
                    if ($installationState === DockerInstallationStateStore::PROVISIONING) {
                        return ['ready' => true, 'state' => 'provisioning', 'database' => 'available', 'setupRequired' => true];
                    }
                    return ['ready' => false, 'state' => 'incompatible', 'database' => 'available', 'setupRequired' => false];
                }
            }

            if ($installationState === DockerInstallationStateStore::PROVISIONING) {
                return ['ready' => true, 'state' => 'provisioning', 'database' => 'available', 'setupRequired' => true];
            }
            if ($installationState !== null && $installationState !== DockerInstallationStateStore::READY) {
                return ['ready' => false, 'state' => 'incompatible', 'database' => 'available', 'setupRequired' => false];
            }

            return ['ready' => true, 'state' => 'ready', 'database' => 'available', 'setupRequired' => false];
        } catch (\Throwable) {
            return ['ready' => false, 'state' => 'unavailable', 'database' => 'unavailable', 'setupRequired' => false];
        }
    }
}
