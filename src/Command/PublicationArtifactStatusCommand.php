<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationArtifactRegistryReadiness;
use App\Service\PublicationArtifactRegistrySchema;
use App\Service\PublicationRevisionArtifactValidator;
use App\Service\PublicationRevisionBuildService;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\PublicationRevisionStorage;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:publication-artifacts:status', description: 'Checks private candidate/CAS configuration and optionally verifies exact bytes read-only.')]
final class PublicationArtifactStatusCommand extends Command
{
    public function __construct(
        private readonly PublicationArtifactRegistryReadiness $readiness,
        private readonly PublicationRevisionStorage $storage,
        private readonly PublicationRevisionArtifactValidator $validator,
        private readonly Connection $connection,
    ) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addOption('verify', null, InputOption::VALUE_NONE, 'Hash and verify registered private candidate/Revision bytes and CAS.')
            ->addOption('revision', null, InputOption::VALUE_REQUIRED, 'Verify one exact Revision UUID instead of every VALIDATED/SEALED row.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $status = $this->readiness->check();
        $io->title('Private Publication Revision storage');
        $io->table(['Check', 'Result', 'Details'], [['Capability', $status['enabled'] ? 'enabled' : 'disabled', $status['message']], ['Anonymous HTTP access', 'none', 'Immutable Revision routes require an authorized browser session.']]);
        if (!$status['ok']) { $io->error('Private artifact capability is not ready.'); return Command::FAILURE; }
        if (!$status['enabled'] || !$input->getOption('verify')) { $io->success('Read-only configuration check complete.'); return Command::SUCCESS; }
        $selected = $input->getOption('revision');
        if ($selected !== null && (!is_string($selected) || strtolower($selected) !== $selected || !Uuid::isValid($selected) || Uuid::fromString($selected)->getVersion() !== 4)) { $io->error('--revision requires a canonical lower-case UUID v4.'); return Command::INVALID; }
        $sql = 'SELECT r.revision_uuid, r.lifecycle_state, i.revision_digest, i.artifact_count, i.media_count, i.validated_at FROM '.PublicationRevisionRegistrySchema::REVISION.' r INNER JOIN '.PublicationArtifactRegistrySchema::TABLE.' i ON i.revision_id = r.id WHERE r.lifecycle_state IN (:validated, :sealed, :published, :withdrawn)';
        $parameters = ['validated' => PublicationRevisionBuildService::STATE_VALIDATED, 'sealed' => PublicationRevisionBuildService::STATE_SEALED, 'published' => PublicationRevisionBuildService::STATE_PUBLISHED, 'withdrawn' => PublicationRevisionBuildService::STATE_WITHDRAWN]; $types = [];
        if (is_string($selected)) { $sql .= ' AND r.revision_uuid = :revision'; $parameters['revision'] = Uuid::fromString($selected)->getBytes(); $types['revision'] = ParameterType::BINARY; }
        $sql .= ' ORDER BY r.id';
        $registered = 0; $valid = 0; $invalid = 0; $digests = [];
        foreach ($this->connection->fetchAllAssociative($sql, $parameters, $types) as $row) {
            ++$registered;
            try {
                $uuidBytes = $row['revision_uuid']; if (is_resource($uuidBytes)) { $uuidBytes = stream_get_contents($uuidBytes); }
                $uuid = Uuid::fromBytes((string) $uuidBytes)->toString();
                $isValidated = (string) $row['lifecycle_state'] === PublicationRevisionBuildService::STATE_VALIDATED;
                $path = $isValidated ? $this->storage->validatedPath($uuid) : $this->storage->sealedPath($uuid);
                if (!$isValidated && is_dir($this->storage->validatedPath($uuid))) { throw new \RuntimeException('ambiguous sealed tree'); }
                $evidence = $this->validator->validate($path, $uuid, true);
                $digest = $row['revision_digest']; if (is_resource($digest)) { $digest = stream_get_contents($digest); }
                if (!is_string($digest) || !hash_equals(bin2hex($digest), $evidence['revisionDigest'])
                    || (int) $row['artifact_count'] !== $evidence['artifactCount'] || (int) $row['media_count'] !== $evidence['mediaCount'] || (int) $row['validated_at'] !== $evidence['validatedAt']) { throw new \RuntimeException('registry mismatch'); }
                ++$valid; $digests[$uuid] = true;
            } catch (\Throwable) { ++$invalid; }
        }
        $unregisteredCandidates = 0;
        if ($selected === null) {
            foreach (['validated', 'revisions'] as $namespace) {
                foreach (glob($this->storage->root().DIRECTORY_SEPARATOR.$namespace.DIRECTORY_SEPARATOR.'*', GLOB_ONLYDIR) ?: [] as $directory) {
                    if (!isset($digests[basename($directory)])) { ++$unregisteredCandidates; }
                }
            }
        }
        $casObjects = 0; $corruptCasObjects = 0;
        if ($selected === null) {
            $casRoot = $this->storage->root().DIRECTORY_SEPARATOR.'blobs'.DIRECTORY_SEPARATOR.'sha256';
            $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($casRoot, \FilesystemIterator::SKIP_DOTS));
            foreach ($iterator as $item) {
                if (!$item->isFile() || $item->isLink()) { if ($item->isLink()) { ++$corruptCasObjects; } continue; }
                ++$casObjects; $name = $item->getFilename(); $prefix = basename($item->getPath());
                $actual = @hash_file('sha256', $item->getPathname());
                if (preg_match('/\A[0-9a-f]{64}\z/D', $name) !== 1 || $prefix !== substr($name, 0, 2) || !is_string($actual) || !hash_equals($name, $actual)) { ++$corruptCasObjects; }
            }
        }
        if (is_string($selected) && $registered !== 1) { ++$invalid; }
        $io->table(['Evidence', 'Count'], [['Registered VALIDATED/SEALED Revisions', $registered], ['Verified Revisions', $valid], ['Invalid/missing Revisions', $invalid], ['Unregistered immutable directories', $unregisteredCandidates], ['CAS objects (all-mode only)', $casObjects], ['Corrupt/unsafe CAS objects', $corruptCasObjects]]);
        if ($invalid > 0 || $unregisteredCandidates > 0 || $corruptCasObjects > 0) { $io->error('Private candidate/CAS verification failed closed.'); return Command::FAILURE; }
        $io->success('Every registered private candidate and CAS object passed byte verification. Orphan status requires future reference-aware GC.');
        return Command::SUCCESS;
    }
}
