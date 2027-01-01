<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Read-only gate/schema/origin/filesystem consistency preflight. */
final class PublicationArtifactRegistryReadiness
{
    public function __construct(
        private readonly PublicationRevisionRegistryReadiness $revisions,
        private readonly PublicationArtifactRegistrySchema $schema,
        private readonly PublicationRevisionStorage $storage,
        private readonly PublicationOrigin $origin,
        private readonly Connection $connection,
        #[Autowire('%kernel.project_dir%')] private readonly string $projectDirectory,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')] private readonly bool $enabled,
        #[Autowire('%env(int:YENDA_PUBLICATION_MIN_FREE_BYTES)%')] private readonly int $minimumFreeBytes,
    ) {}

    public function isEnabled(): bool { return $this->enabled; }
    public function isServingEnabled(): bool { return $this->enabled && $this->revisions->isServingEnabled(); }

    /** @return array{ok:bool,enabled:bool,message:string} */
    public function check(): array
    {
        if (!$this->enabled) { return ['ok' => true, 'enabled' => false, 'message' => 'disabled; private artifact storage is not required']; }
        $revision = $this->revisions->check();
        if (!$revision['enabled'] || !$revision['ok']) { return $this->failure('Private Publication Revisions must be enabled and healthy first.'); }
        $schema = $this->schema->status();
        if (!$schema['compatible']) { return $this->failure(implode(' ', $schema['errors'])); }
        try {
            $this->origin->get();
            $root = $this->storage->root();
            $cursor = DIRECTORY_SEPARATOR;
            foreach (array_filter(explode(DIRECTORY_SEPARATOR, ltrim($root, DIRECTORY_SEPARATOR)), static fn (string $part): bool => $part !== '') as $part) {
                $cursor = rtrim($cursor, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.$part;
                if (is_link($cursor)) { return $this->failure('Publication storage must not traverse symbolic links.'); }
            }
            $project = realpath($this->projectDirectory) ?: $this->projectDirectory;
            if (str_starts_with($root.DIRECTORY_SEPARATOR, rtrim($project, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR)
                || str_contains($root, '/releases/') || str_contains($root, '/current/')
                || str_contains($root, '/var/cache/') || str_contains($root, '/public/')) {
                return $this->failure('Publication storage must be persistent and outside release, cache and public roots.');
            }
            $devices = [];
            foreach (PublicationRevisionStorage::DIRECTORIES as $relative) {
                $path = $root.DIRECTORY_SEPARATOR.str_replace('/', DIRECTORY_SEPARATOR, $relative);
                $real = realpath($path);
                if (!is_string($real) || $real !== $path || is_link($path) || !is_dir($path) || !is_readable($path) || !is_writable($path) || !is_executable($path)) {
                    return $this->failure('The manually provisioned Publication storage layout is unavailable or unsafe.');
                }
                $mode = @fileperms($path);
                if (!is_int($mode) || ($mode & 0007) !== 0) {
                    return $this->failure('Publication storage must not grant access to other users.');
                }
                if (function_exists('posix_geteuid') && @fileowner($path) !== posix_geteuid()) {
                    return $this->failure('Publication storage must be owned by the application process account.');
                }
                $stat = @stat($path);
                if (!is_array($stat)) { return $this->failure('Publication storage filesystem evidence is unavailable.'); }
                $devices[(string) ($stat['dev'] ?? '')] = true;
            }
            if (count($devices) !== 1) { return $this->failure('Publication staging, candidates, future revisions and CAS must share one filesystem.'); }
            $free = @disk_free_space($root);
            if (!is_float($free) && !is_int($free)) { return $this->failure('Publication storage free-space evidence is unavailable.'); }
            if ($this->minimumFreeBytes < 1 || $free < $this->minimumFreeBytes) { return $this->failure('Publication storage does not meet the configured free-space floor.'); }
            $invalid = (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationArtifactRegistrySchema::TABLE.' i INNER JOIN '.PublicationRevisionRegistrySchema::REVISION.' r ON r.id = i.revision_id WHERE i.schema_version <> :version OR i.integrity_profile <> :integrity OR i.representation_profile <> :representation OR LENGTH(i.revision_digest) <> 32 OR i.artifact_count < 1 OR i.media_count < 0 OR i.validated_at < 1 OR r.lifecycle_state NOT IN (:validated, :sealed, :published, :withdrawn)',
                ['version' => PublicationArtifactRegistrySchema::VERSION, 'integrity' => PublicationRevisionIntegrity::PROFILE, 'representation' => PublicationDeterministicJson::PROFILE, 'validated' => PublicationRevisionBuildService::STATE_VALIDATED, 'sealed' => PublicationRevisionBuildService::STATE_SEALED, 'published' => PublicationRevisionBuildService::STATE_PUBLISHED, 'withdrawn' => PublicationRevisionBuildService::STATE_WITHDRAWN],
            );
            $invalid += (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationRevisionRegistrySchema::REVISION.' r LEFT JOIN '.PublicationArtifactRegistrySchema::TABLE.' i ON i.revision_id = r.id WHERE (r.lifecycle_state IN (:validated, :sealed, :published, :withdrawn) AND i.id IS NULL) OR (r.lifecycle_state NOT IN (:validated_other, :sealed_other, :published_other, :withdrawn_other) AND i.id IS NOT NULL)',
                ['validated' => PublicationRevisionBuildService::STATE_VALIDATED, 'sealed' => PublicationRevisionBuildService::STATE_SEALED, 'published' => PublicationRevisionBuildService::STATE_PUBLISHED, 'withdrawn' => PublicationRevisionBuildService::STATE_WITHDRAWN, 'validated_other' => PublicationRevisionBuildService::STATE_VALIDATED, 'sealed_other' => PublicationRevisionBuildService::STATE_SEALED, 'published_other' => PublicationRevisionBuildService::STATE_PUBLISHED, 'withdrawn_other' => PublicationRevisionBuildService::STATE_WITHDRAWN],
            );
            if ($invalid > 0) { return $this->failure(sprintf('%s contains %d inconsistent row(s).', PublicationArtifactRegistrySchema::PROFILE, $invalid)); }
        } catch (\Throwable) {
            return $this->failure('Publication artifact storage, origin or registry inspection failed.');
        }
        return ['ok' => true, 'enabled' => true, 'message' => PublicationArtifactRegistrySchema::PROFILE.' and private VALIDATED/SEALED storage are healthy; no anonymous/public access'];
    }

    public function assertAvailable(): void
    {
        if (!$this->check()['ok'] || !$this->enabled) { throw PublicationRevisionException::unavailable(); }
    }

    /** @return array{ok:false,enabled:true,message:string} */
    private function failure(string $message): array { return ['ok' => false, 'enabled' => true, 'message' => $message]; }
}
