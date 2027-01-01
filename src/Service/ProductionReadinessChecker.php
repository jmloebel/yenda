<?php

namespace App\Service;

use App\Security\BrowserMfaStore;
use App\Security\BrowserPasskeyStore;
use Doctrine\DBAL\Connection;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/**
 * Performs production readiness checks without changing application data or schema.
 */
final class ProductionReadinessChecker
{
    public function __construct(
        private readonly Connection $connection,
        #[Autowire('%kernel.environment%')]
        private readonly string $environment,
        #[Autowire('%kernel.debug%')]
        private readonly bool $debug,
        #[Autowire('%env(string:YENDA_STORAGE_DIR)%')]
        private readonly string $storageDirectory,
        #[Autowire('%kernel.project_dir%')]
        private readonly string $projectDirectory,
        private readonly BrowserMfaStore $browserMfa,
        private readonly BrowserPasskeyStore $browserPasskeys,
        private readonly IiifCanonicalOrigin $iiifCanonicalOrigin,
        private readonly ProjectIdentityRegistryReadiness $projectIdentityReadiness,
        private readonly PublicationDraftRegistryReadiness $publicationDraftReadiness,
        private readonly PublicationRevisionRegistryReadiness $publicationRevisionReadiness,
        private readonly PublicationArtifactRegistryReadiness $publicationArtifactReadiness,
        private readonly ResearchAssistanceRegistryReadiness $researchAssistanceReadiness,
    ) {
    }

    /**
     * @return list<array{name: string, ok: bool, message: string}>
     */
    public function check(bool $requireProjectData = false): array
    {
        $checks = [];
        $this->addCheck(
            $checks,
            'Symfony environment',
            $this->environment === 'prod',
            $this->environment === 'prod' ? 'prod' : sprintf('Expected prod, got %s.', $this->environment),
        );
        $this->addCheck(
            $checks,
            'Debug mode',
            !$this->debug,
            $this->debug ? 'APP_DEBUG must be disabled.' : 'disabled',
        );

        try {
            $canonicalOrigin = $this->iiifCanonicalOrigin->get();
            $this->addCheck($checks, 'Canonical runtime origin', true, $canonicalOrigin);
        } catch (\Throwable) {
            $this->addCheck(
                $checks,
                'Canonical runtime origin',
                false,
                'Configure YENDA_CANONICAL_ORIGIN as the root HTTPS origin of this installation.',
            );
        }

        $mfaReadiness = $this->browserMfa->readiness();
        $this->addCheck(
            $checks,
            'Browser MFA configuration',
            $mfaReadiness['ok'],
            $mfaReadiness['message'],
        );

        $passkeyReadiness = $this->browserPasskeys->readiness();
        $this->addCheck(
            $checks,
            'Browser passkey configuration',
            $passkeyReadiness['ok'],
            $passkeyReadiness['message'],
        );

        $storageDirectory = rtrim(trim($this->storageDirectory), DIRECTORY_SEPARATOR);
        $resolvedStorageDirectory = realpath($storageDirectory) ?: $storageDirectory;
        $resolvedProjectDirectory = realpath($this->projectDirectory) ?: $this->projectDirectory;
        $storagePathIsSafe = $storageDirectory !== ''
            && $storageDirectory !== DIRECTORY_SEPARATOR
            && str_starts_with($storageDirectory, DIRECTORY_SEPARATOR)
            && $storageDirectory !== '/Users/Shared/HIStore'
            && !$this->isInsideReleaseLayout($storageDirectory, $resolvedProjectDirectory)
            && !str_starts_with($resolvedStorageDirectory.'/', rtrim($resolvedProjectDirectory, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR);
        $this->addCheck(
            $checks,
            'Persistent media path',
            $storagePathIsSafe,
            $storagePathIsSafe ? $storageDirectory : 'Configure an absolute production YENDA_STORAGE_DIR outside the release tree.',
        );

        $connectionParameters = $this->connection->getParams();
        $databaseName = trim((string) ($connectionParameters['dbname'] ?? ''));
        $databaseUser = trim((string) ($connectionParameters['user'] ?? ''));
        $databaseIdentityIsSafe = $databaseName !== ''
            && preg_match('/(?:^|[_-])(test|testing|tmp|temp)(?:$|[_-])/i', $databaseName) !== 1
            && $databaseUser !== ''
            && strtolower($databaseUser) !== 'root';
        $this->addCheck(
            $checks,
            'Database identity',
            $databaseIdentityIsSafe,
            $databaseIdentityIsSafe
                ? sprintf('database %s with a non-root application account', $databaseName)
                : 'Use a named, non-test database and a non-root application account.',
        );

        if (!$databaseIdentityIsSafe) {
            $this->addCheck($checks, 'Database connection', false, 'Skipped because the database identity is unsafe.');
            $this->addCheck($checks, 'Legacy schema', false, 'Skipped because the database identity is unsafe.');
            if ($requireProjectData) {
                $this->addCheck($checks, 'Existing project data', false, 'Skipped because the database identity is unsafe.');
            }
            $this->addCheck(
                $checks,
                'Project identity registry',
                !$this->projectIdentityReadiness->isEnabled(),
                $this->projectIdentityReadiness->isEnabled() ? 'Skipped because the database identity is unsafe.' : 'disabled; additive schema is not required',
            );
            $this->addCheck(
                $checks,
                'Publication draft registry',
                !$this->publicationDraftReadiness->isEnabled(),
                $this->publicationDraftReadiness->isEnabled() ? 'Skipped because the database identity is unsafe.' : 'disabled; additive draft schema is not required',
            );
            $this->addCheck(
                $checks,
                'Publication Revision registry',
                !$this->publicationRevisionReadiness->isEnabled(),
                $this->publicationRevisionReadiness->isEnabled() ? 'Skipped because the database identity is unsafe.' : 'disabled; additive Revision schema is not required',
            );
            $this->addCheck(
                $checks,
                'Publication artifact storage',
                !$this->publicationArtifactReadiness->isEnabled(),
                $this->publicationArtifactReadiness->isEnabled() ? 'Skipped because the database identity is unsafe.' : 'disabled; private artifact storage is not required',
            );
            $this->addCheck(
                $checks,
                'Research assistance registry',
                !$this->researchAssistanceReadiness->isEnabled(),
                $this->researchAssistanceReadiness->isEnabled() ? 'Skipped because the database identity is unsafe.' : 'disabled; additive assistance schema is not required',
            );

            return $checks;
        }

        try {
            $databaseResponded = (string) $this->connection->fetchOne('SELECT 1') === '1';
            $this->addCheck(
                $checks,
                'Database connection',
                $databaseResponded,
                $databaseResponded ? 'read-only probe succeeded' : 'The read-only probe returned an unexpected result.',
            );

            $schemaManager = $this->connection->createSchemaManager();
            $legacySchemaExists = $schemaManager->tablesExist(['ylproject', 'yluser']);
            $this->addCheck(
                $checks,
                'Legacy schema',
                $legacySchemaExists,
                $legacySchemaExists ? 'required legacy tables found' : 'Required legacy tables ylproject and yluser are missing.',
            );

            if ($requireProjectData) {
                $projectCount = $legacySchemaExists ? (int) $this->connection->fetchOne('SELECT COUNT(*) FROM ylproject') : 0;
                $this->addCheck(
                    $checks,
                    'Existing project data',
                    $projectCount > 0,
                    $projectCount > 0 ? sprintf('%d project(s) found', $projectCount) : 'No project rows found; refusing this live-data deployment.',
                );
            }

            $registryReadiness = $this->projectIdentityReadiness->check();
            $this->addCheck($checks, 'Project identity registry', $registryReadiness['ok'], $registryReadiness['message']);
            $draftReadiness = $this->publicationDraftReadiness->check();
            $this->addCheck($checks, 'Publication draft registry', $draftReadiness['ok'], $draftReadiness['message']);
            $revisionReadiness = $this->publicationRevisionReadiness->check();
            $this->addCheck($checks, 'Publication Revision registry', $revisionReadiness['ok'], $revisionReadiness['message']);
            $artifactReadiness = $this->publicationArtifactReadiness->check();
            $this->addCheck($checks, 'Publication artifact storage', $artifactReadiness['ok'], $artifactReadiness['message']);
            $assistanceReadiness = $this->researchAssistanceReadiness->check();
            $this->addCheck($checks, 'Research assistance registry', $assistanceReadiness['ok'], $assistanceReadiness['message']);
        } catch (\Throwable $exception) {
            $this->addCheck($checks, 'Database connection', false, 'Read-only database probe failed: '.$exception->getMessage());
            $this->addCheck($checks, 'Legacy schema', false, 'Could not inspect the existing schema.');
            if ($requireProjectData) {
                $this->addCheck($checks, 'Existing project data', false, 'Could not inspect existing project rows.');
            }
            $this->addCheck(
                $checks,
                'Project identity registry',
                !$this->projectIdentityReadiness->isEnabled(),
                $this->projectIdentityReadiness->isEnabled() ? 'Could not inspect the enabled registry.' : 'disabled; additive schema is not required',
            );
            $this->addCheck(
                $checks,
                'Publication draft registry',
                !$this->publicationDraftReadiness->isEnabled(),
                $this->publicationDraftReadiness->isEnabled() ? 'Could not inspect the enabled draft registry.' : 'disabled; additive draft schema is not required',
            );
            $this->addCheck(
                $checks,
                'Publication Revision registry',
                !$this->publicationRevisionReadiness->isEnabled(),
                $this->publicationRevisionReadiness->isEnabled() ? 'Could not inspect the enabled Revision registry.' : 'disabled; additive Revision schema is not required',
            );
            $this->addCheck(
                $checks,
                'Publication artifact storage',
                !$this->publicationArtifactReadiness->isEnabled(),
                $this->publicationArtifactReadiness->isEnabled() ? 'Could not inspect the enabled artifact capability.' : 'disabled; private artifact storage is not required',
            );
            $this->addCheck(
                $checks,
                'Research assistance registry',
                !$this->researchAssistanceReadiness->isEnabled(),
                $this->researchAssistanceReadiness->isEnabled() ? 'Could not inspect the enabled assistance registry.' : 'disabled; additive assistance schema is not required',
            );
        }

        return $checks;
    }

    /**
     * @param list<array{name: string, ok: bool, message: string}> $checks
     */
    public function isReady(array $checks): bool
    {
        foreach ($checks as $check) {
            if (!$check['ok']) {
                return false;
            }
        }

        return true;
    }

    /**
     * Atomic deployments run from <base>/releases/<id> behind a <base>/current
     * link. Neither may hold persistent media, even for a not yet active release.
     */
    private function isInsideReleaseLayout(string $storageDirectory, string $resolvedProjectDirectory): bool
    {
        $releases = dirname($resolvedProjectDirectory);
        if (basename($releases) !== 'releases') {
            return false;
        }

        return str_starts_with($storageDirectory.'/', dirname($releases).'/current/')
            || str_starts_with($storageDirectory.'/', $releases.'/');
    }

    /**
     * @param list<array{name: string, ok: bool, message: string}> $checks
     */
    private function addCheck(array &$checks, string $name, bool $ok, string $message): void
    {
        $checks[] = [
            'name' => $name,
            'ok' => $ok,
            'message' => $message,
        ];
    }
}
