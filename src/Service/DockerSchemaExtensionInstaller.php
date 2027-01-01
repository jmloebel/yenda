<?php

declare(strict_types=1);

namespace App\Service;

use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Installs the exact additive Yenda registries required by the shipped image.
 *
 * This boundary is Docker-only. It never derives a schema from ORM metadata,
 * alters a compatible table, normalizes research data or follows feature
 * flags. Each registry owns and verifies its reviewed, idempotent DDL.
 */
final class DockerSchemaExtensionInstaller
{
    public const PROFILE = 'yenda-docker-schema-extensions-v1';

    /** Exact reviewed inventory; unknown yenda_* tables are not implicitly trusted. @return list<string> */
    public static function tables(): array
    {
        return [ProjectIdentityRegistrySchema::TABLE, ...PublicationDraftRegistrySchema::tables(),
            ...PublicationRevisionRegistrySchema::tables(), PublicationArtifactRegistrySchema::TABLE,
            ...ResearchAssistanceRegistrySchema::tables()];
    }

    public function __construct(
        private readonly ProjectIdentityRegistrySchema $projectIdentity,
        private readonly PublicationDraftRegistrySchema $publicationDrafts,
        private readonly PublicationRevisionRegistrySchema $publicationRevisions,
        private readonly PublicationArtifactRegistrySchema $publicationArtifacts,
        private readonly ResearchAssistanceRegistrySchema $researchAssistance,
        #[Autowire('%env(bool:YENDA_DOCKER_MODE)%')]
        private readonly bool $dockerMode = false,
    ) {}

    /** @return array{profile:string,complete:bool,safeToInstall:bool,extensions:list<array{profile:string,installed:bool,compatible:bool,errors:list<string>}>} */
    public function status(): array
    {
        $extensions = [];
        foreach ($this->registries() as $registry) {
            $status = $registry->status();
            $extensions[] = [
                'profile' => (string) $status['profile'],
                'installed' => $status['installed'] === true,
                'compatible' => $status['compatible'] === true,
                'errors' => array_values(array_filter($status['errors'] ?? [], 'is_string')),
            ];
        }

        return [
            'profile' => self::PROFILE,
            'complete' => array_reduce(
                $extensions,
                static fn (bool $complete, array $extension): bool => $complete && $extension['installed'] && $extension['compatible'],
                true,
            ),
            // A wholly absent registry is a reviewed install plan. Any
            // present-but-incompatible (including partial) registry is not.
            'safeToInstall' => array_reduce(
                $extensions,
                static fn (bool $safe, array $extension): bool => $safe && (!$extension['installed'] || $extension['compatible']),
                true,
            ),
            'extensions' => $extensions,
        ];
    }

    /** @return array{profile:string,created:int,extensions:list<array{profile:string,installed:bool,compatible:bool,errors:list<string>}>} */
    public function installAll(): array
    {
        if (!$this->dockerMode) {
            throw new \LogicException('Automatic schema-extension installation is available only in Docker mode.');
        }

        $preflight = $this->status();
        if (!$preflight['safeToInstall']) {
            $diagnostics = [];
            foreach ($preflight['extensions'] as $extension) {
                if ($extension['installed'] && !$extension['compatible']) {
                    $diagnostics[] = $extension['profile'].': '.implode(' ', $extension['errors']);
                }
            }
            throw new \RuntimeException('Docker schema extension preflight refused mutation. '.implode(' ', $diagnostics));
        }

        $created = 0;
        foreach ($this->registries() as $registry) {
            $result = $registry->install();
            $createdValue = $result['created'] ?? null;
            if ($createdValue === true) {
                ++$created;
            } elseif (is_array($createdValue)) {
                $created += count($createdValue);
            }
        }

        $status = $this->status();
        if (!$status['complete']) {
            $diagnostics = [];
            foreach ($status['extensions'] as $extension) {
                if (!$extension['installed'] || !$extension['compatible']) {
                    $diagnostics[] = $extension['profile'].': '.implode(' ', $extension['errors']);
                }
            }
            throw new \RuntimeException('Docker schema extensions failed verification. '.implode(' ', $diagnostics));
        }

        return ['profile' => self::PROFILE, 'created' => $created, 'extensions' => $status['extensions']];
    }

    /**
     * @return list<ProjectIdentityRegistrySchema|PublicationDraftRegistrySchema|PublicationRevisionRegistrySchema|PublicationArtifactRegistrySchema|ResearchAssistanceRegistrySchema>
     */
    private function registries(): array
    {
        // Dependency order is normative: each Publication layer references
        // the preceding identity/lifecycle registry.
        return [
            $this->projectIdentity,
            $this->publicationDrafts,
            $this->publicationRevisions,
            $this->publicationArtifacts,
            $this->researchAssistance,
        ];
    }
}
