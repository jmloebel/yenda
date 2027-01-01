<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Read-only candidate-release, database and configuration compatibility gate. */
final class DockerUpdatePreflight
{
    public function __construct(
        private readonly Connection $connection,
        private readonly LegacyBaseSchemaInstaller $schema,
        private readonly DockerSchemaExtensionInstaller $schemaExtensions,
        private readonly DockerDoctrineMigrationRunner $migrations,
        private readonly DockerInstallationStateStore $installation,
        private readonly DockerReleaseContract $release,
        private readonly DockerUpdateLifecycle $updates,
        private readonly DockerProductionProxyPolicy $proxyPolicy,
        #[Autowire('%env(bool:YENDA_DOCKER_MODE)%')]
        private readonly bool $dockerMode,
        #[Autowire('%kernel.debug%')]
        private readonly bool $debug,
        #[Autowire('%env(string:YENDA_CANONICAL_ORIGIN)%')]
        private readonly string $canonicalOrigin,
        #[Autowire('%env(bool:YENDA_PUBLIC_IIIF_ENABLED)%')]
        private readonly bool $publicIiifEnabled,
        #[Autowire('%env(string:YENDA_STORAGE_DIR)%')]
        private readonly string $mediaDirectory,
        #[Autowire('%env(string:YENDA_PUBLICATION_STORAGE_DIR)%')]
        private readonly string $publicationDirectory,
    ) {}

    /**
     * @return list<array{name: string, ok: bool, message: string}>
     */
    public function check(string $sourceVersion, int $sourceBuild, string $sourceApplicationImage, string $sourceDatabaseImage, string $targetApplicationImage, string $targetDatabaseImage, ?string $allowedUpdateID = null): array
    {
        $checks = [];
        $this->add($checks, 'Docker operations mode', $this->dockerMode, $this->dockerMode ? 'enabled' : 'This command is unavailable outside the Docker distribution.');
        try {
            $contract = $this->release->read();
            $target = $this->release->target();
            $this->add($checks, 'Candidate release contract', true, sprintf('Yenda %s · Build %d', $target['version'], $target['build']));
        } catch (\Throwable) {
            $contract = [];
            $target = ['version' => '', 'build' => 0];
            $this->add($checks, 'Candidate release contract', false, 'The candidate image has no valid embedded compatibility contract.');
        }

        $state = $this->installation->read();
        $ready = ($state['profile'] ?? null) === DockerInstallationStateStore::PROFILE
            && ($state['state'] ?? null) === DockerInstallationStateStore::READY;
        $this->add($checks, 'Installation state', $ready, $ready ? 'READY' : 'A completed READY installation is required.');
        $stateHasImageIdentity = array_key_exists('activeApplicationImage', $state)
            || array_key_exists('activeDatabaseImage', $state);
        $stateImagesMatch = !$stateHasImageIdentity
            || (($state['activeApplicationImage'] ?? null) === 'sha256:'.$sourceApplicationImage
                && ($state['activeDatabaseImage'] ?? null) === 'sha256:'.$sourceDatabaseImage);
        $stateSourceMatches = $ready
            && ($state['installedVersion'] ?? null) === $sourceVersion
            && ($state['installedBuild'] ?? null) === $sourceBuild
            && $stateImagesMatch;
        $this->add(
            $checks,
            'Active release identity',
            $stateSourceMatches,
            $stateSourceMatches ? sprintf('Yenda %s · Build %d', $sourceVersion, $sourceBuild) : 'Running image labels and installed release state do not agree.',
        );
        $readable = $ready && $this->release->accepts((string) ($state['installedVersion'] ?? ''), (int) ($state['installedBuild'] ?? 0));
        $this->add($checks, 'Forward compatibility', $readable, $readable ? 'The candidate explicitly reads the installed release.' : 'The candidate does not declare the installed release readable.');

        $expectedSchema = is_array($contract['legacySchema'] ?? null) ? $contract['legacySchema'] : [];
        $manifestMatches = $ready
            && ($state['schemaProfile'] ?? null) === ($expectedSchema['profile'] ?? null)
            && ($state['schemaFingerprint'] ?? null) === ($expectedSchema['fingerprint'] ?? null);
        $this->add($checks, 'Installed schema manifest', $manifestMatches, $manifestMatches ? 'Profile and fingerprint match the candidate.' : 'The persistent schema manifest is incompatible with the candidate.');

        try {
            $inspection = $this->schema->inspect();
            $databaseMatches = $inspection['state'] === 'complete'
                && $this->schema->fingerprint() === ($expectedSchema['fingerprint'] ?? null);
            $this->add($checks, 'Database/schema inspection', $databaseMatches, $databaseMatches ? 'The existing legacy schema is structurally synchronized.' : 'The existing database differs from the embedded schema contract.');
            $sysops = (int) $this->connection->fetchOne('SELECT COUNT(*) FROM yluser WHERE LOWER(username) = :username', ['username' => 'sysop']);
            $admins = (int) $this->connection->fetchOne('SELECT COUNT(*) FROM ylrole WHERE type = :role', ['role' => 2]);
            $this->add($checks, 'Administrator continuity', $sysops === 1 && $admins > 0, $sysops === 1 && $admins > 0 ? sprintf('one Sysop and %d Project administrator assignment(s)', $admins) : 'Exactly one Sysop and at least one Project administrator assignment are required.');
        } catch (\Throwable) {
            $this->add($checks, 'Database/schema inspection', false, 'The candidate could not read the existing database.');
            $this->add($checks, 'Administrator continuity', false, 'Administrator continuity could not be verified.');
        }

        try {
            $automatic = is_array($contract['automaticSchema'] ?? null) ? $contract['automaticSchema'] : [];
            $extensions = $this->schemaExtensions->status();
            $migrations = $this->migrations->status();
            $postflight = $allowedUpdateID !== null;
            $schemaSafe = ($automatic['profile'] ?? null) === $extensions['profile']
                && ($automatic['doctrineLatest'] ?? null) === $migrations['latest']
                && ($automatic['backwardReadable'] ?? null) === true
                && $extensions['safeToInstall']
                && $migrations['compatible']
                && (!$postflight || ($extensions['complete'] && $migrations['complete']));
            $details = $postflight
                ? ($schemaSafe ? 'all additive profiles and the exact Doctrine version are installed' : 'Candidate schema reconciliation did not reach its exact declared state.')
                : ($schemaSafe ? sprintf('%d migration(s) and any wholly absent additive profiles are approved for the isolated gate', $migrations['pending']) : 'The automatic schema plan is incompatible, partial, unreviewed or not rollback-readable.');
            $this->add($checks, 'Automatic schema plan', $schemaSafe, $details);
        } catch (\Throwable) {
            $this->add($checks, 'Automatic schema plan', false, 'The candidate automatic schema plan could not be inspected safely.');
        }

        $originSafe = $this->originIsSafe($this->canonicalOrigin);
        $this->add($checks, 'Canonical URL', $originSafe, $originSafe ? rtrim($this->canonicalOrigin, '/') : 'Use loopback HTTP for local evaluation or an HTTPS canonical origin.');
        $proxy = $this->proxyPolicy->check();
        $proxySafe = $originSafe && $proxy['ok'];
        $this->add(
            $checks,
            'HTTPS proxy trust',
            $proxySafe,
            $originSafe ? $proxy['message'] : 'Canonical URL validation must pass before proxy trust can be evaluated.',
        );
        $this->add($checks, 'Debug mode', !$this->debug, $this->debug ? 'Debug mode must remain disabled.' : 'disabled');
        $this->add($checks, 'Public IIIF setting', true, $this->publicIiifEnabled ? 'enabled deliberately; only published immutable Revisions are public' : 'disabled (safe default)');

        foreach ([['Media store', $this->mediaDirectory], ['Publication store', $this->publicationDirectory]] as [$name, $directory]) {
            $safe = $this->writablePersistentDirectory($directory);
            $this->add($checks, $name, $safe, $safe ? 'mounted, readable and writable by the application identity' : 'The persistent directory is unavailable to the application identity.');
        }
        $pendingID = $this->updates->pendingOperationID();
        $operationClear = $pendingID === null || ($allowedUpdateID !== null && hash_equals($allowedUpdateID, $pendingID));
        $this->add($checks, 'Update journal', $operationClear, $pendingID === null ? 'no interrupted release operation' : ($operationClear ? 'the current prepared activation is under postflight verification' : 'Run the explicit update recovery command before continuing.'));

        $imagesValid = preg_match('/^[0-9a-f]{64}$/D', $sourceApplicationImage) === 1
            && preg_match('/^[0-9a-f]{64}$/D', $sourceDatabaseImage) === 1
            && preg_match('/^[0-9a-f]{64}$/D', $targetApplicationImage) === 1
            && preg_match('/^[0-9a-f]{64}$/D', $targetDatabaseImage) === 1;
        $this->add($checks, 'Exact candidate images', $imagesValid, $imagesValid ? 'application and database image IDs are immutable SHA-256 identities' : 'Exact application/database image IDs could not be resolved.');
        $persistentUpgrade = $this->release->needsPersistentUpgrade();
        $this->add($checks, 'Persistent upgrade boundary', !$persistentUpgrade, $persistentUpgrade ? 'A separate backup-, confirmation- and migration-gated upgrade is required before activation.' : 'No destructive or rollback-incompatible persistent upgrade is required by this release.');

        return $checks;
    }

    /** @param list<array{name: string, ok: bool, message: string}> $checks */
    public function passes(array $checks): bool
    {
        return array_reduce($checks, static fn (bool $carry, array $check): bool => $carry && $check['ok'], true);
    }

    private function originIsSafe(string $origin): bool
    {
        $parts = parse_url(trim($origin));
        if (!is_array($parts)
            || isset($parts['user'], $parts['pass'], $parts['query'], $parts['fragment'])
            || !in_array($parts['path'] ?? '', ['', '/'], true)
        ) {
            return false;
        }
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = strtolower((string) ($parts['host'] ?? ''));
        if ($scheme === 'https' && $host !== '') { return true; }
        return $scheme === 'http' && in_array($host, ['localhost', '127.0.0.1', '::1'], true);
    }

    private function writablePersistentDirectory(string $directory): bool
    {
        return $directory !== ''
            && str_starts_with($directory, '/')
            && is_dir($directory)
            && !is_link($directory)
            && is_readable($directory)
            && is_writable($directory);
    }

    /** @param list<array{name: string, ok: bool, message: string}> $checks */
    private function add(array &$checks, string $name, bool $ok, string $message): void
    {
        $checks[] = ['name' => $name, 'ok' => $ok, 'message' => $message];
    }
}
