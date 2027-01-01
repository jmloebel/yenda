<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Command\AdoptExistingProjectIdentityCommand;
use App\Command\ProjectIdentitySchemaCommand;
use App\Command\ProjectIdentityStatusCommand;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\ProjectIdentityRegistryReadiness;
use App\Service\ProjectUuidGenerator;
use Doctrine\DBAL\DriverManager;
use Doctrine\DBAL\ParameterType;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

$newConnection = static function () {
    $connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
    $connection->executeStatement('CREATE TABLE ylproject (id INTEGER PRIMARY KEY AUTOINCREMENT)');

    return $connection;
};

$results = [];
$connection = $newConnection();
$schema = new ProjectIdentityRegistrySchema($connection);
$disabled = new ProjectIdentityRegistry($connection, $schema, new ProjectUuidGenerator(), false);
$disabledReadiness = new ProjectIdentityRegistryReadiness($schema, $connection, false);
$enabledReadiness = new ProjectIdentityRegistryReadiness($schema, $connection, true);
$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$projectOne = (int) $connection->lastInsertId();
$results['absentDisabledDetachIsNoop'] = (static function () use ($disabled, $projectOne, $schema): bool {
    $disabled->detachForDeletedProject($projectOne);

    return !$schema->status()['installed'];
})();
$results['readWithoutSchemaDoesNotMint'] = (static function () use ($disabled, $schema, $projectOne): bool {
    try {
        $disabled->getForLocalProject($projectOne);
    } catch (RuntimeException) {
        return !$schema->status()['installed'];
    }

    return false;
})();
$results['absentDisabledPreflightPasses'] = $disabledReadiness->check()['ok'];
$results['absentEnabledPreflightFails'] = !$enabledReadiness->check()['ok'];

$firstInstall = $schema->install();
$secondInstall = $schema->install();
$results['installCreatesExactProfile'] = $firstInstall['created'] && $firstInstall['status']['compatible'];
$results['installIsIdempotent'] = !$secondInstall['created'] && $secondInstall['status']['compatible'];
$results['correctSchemaEnabledPreflightPasses'] = $enabledReadiness->check()['ok'];
$reviewedSql = preg_replace('/^--.*\R/m', '', (string) file_get_contents(dirname(__DIR__, 2).'/docs/sql/install-project-identity-registry.mysql.sql'));
$results['reviewedSqlMatchesInstaller'] = trim(ProjectIdentityRegistrySchema::mysqlInstallSql()) === trim(rtrim((string) $reviewedSql, ";\n\r\t "));

$enabled = new ProjectIdentityRegistry($connection, $schema, new ProjectUuidGenerator(), true);
$beforeRead = (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity');
$results['explicitReadNeverMints'] = $enabled->getForLocalProject($projectOne) === null
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity') === $beforeRead;

$identityOne = $enabled->adoptExistingProject($projectOne, 17);
$adoptAgain = $enabled->adoptExistingProject($projectOne, 18);
$results['adoptionCreatesCanonicalV4'] = Uuid::isValid($identityOne->projectUuid)
    && Uuid::fromString($identityOne->projectUuid)->getVersion() === 4
    && strtolower($identityOne->projectUuid) === $identityOne->projectUuid
    && $identityOne->provenance === ProjectIdentityRegistry::PROVENANCE_EXISTING_ADOPTION;
$results['adoptionIsIdempotent'] = $adoptAgain->projectUuid === $identityOne->projectUuid
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity WHERE local_project_id = :id', ['id' => $projectOne]) === 1;
$competingRegistry = new ProjectIdentityRegistry($connection, $schema, new ProjectUuidGenerator(), true);
$results['competingAdoptionInstancesConverge'] = $competingRegistry->adoptExistingProject($projectOne)->projectUuid === $identityOne->projectUuid
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity WHERE local_project_id = :id', ['id' => $projectOne]) === 1;
$results['missingProjectAdoptionFails'] = (static function () use ($enabled): bool {
    try {
        $enabled->adoptExistingProject(999999);
    } catch (OutOfBoundsException) {
        return true;
    }

    return false;
})();
$results['lookupByUuidRoundTrips'] = $enabled->getByProjectUuid($identityOne->projectUuid)?->localProjectId === $projectOne;
$connection->update('yenda_project_identity', ['lifecycle_state' => 'BROKEN'], ['local_project_id' => $projectOne]);
$results['inconsistentRegistryRowsFailPreflight'] = !$enabledReadiness->check()['ok'];
$connection->update('yenda_project_identity', ['lifecycle_state' => ProjectIdentityRegistry::STATE_ACTIVE], ['local_project_id' => $projectOne]);
$results['upperCaseBoundaryRejected'] = (static function () use ($enabled, $identityOne): bool {
    try {
        $enabled->getByProjectUuid(strtoupper($identityOne->projectUuid));
    } catch (InvalidArgumentException) {
        return true;
    }

    return false;
})();

$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$projectTwo = (int) $connection->lastInsertId();
$identityTwo = $enabled->adoptExistingProject($projectTwo);
$results['differentProjectsGetOpaqueDifferentIds'] = $identityTwo->projectUuid !== $identityOne->projectUuid
    && Uuid::fromString($identityTwo->projectUuid)->getVersion() === 4;

$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$cloneProject = (int) $connection->lastInsertId();
$connection->beginTransaction();
$cloneIdentity = $enabled->createForNewProject(
    $cloneProject,
    17,
    ProjectIdentityRegistry::PROVENANCE_CLONE,
    $identityTwo->projectUuid,
);
$connection->commit();
$results['cloneGetsNewIdentityWithSourceProvenance'] = $cloneIdentity->projectUuid !== $identityTwo->projectUuid
    && $cloneIdentity->sourceProjectUuid === $identityTwo->projectUuid
    && $cloneIdentity->provenance === ProjectIdentityRegistry::PROVENANCE_CLONE;

$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$projectThree = (int) $connection->lastInsertId();
$preservedUuid = '9a78c0b6-4777-4f6a-8591-baa84017b998';
$preserved = $enabled->bindPreservedIdentity(
    $projectThree,
    $preservedUuid,
    17,
    ProjectIdentityRegistry::PROVENANCE_AUTHORITATIVE_REHOST,
);
$results['preservedIdentityIsExact'] = $preserved->projectUuid === $preservedUuid;
$results['exactContinuationMustBeProven'] = (static function () use ($enabled, $projectThree, $preservedUuid): bool {
    try {
        $enabled->bindPreservedIdentity($projectThree, $preservedUuid, 17);
    } catch (DomainException) {
        return $enabled->bindPreservedIdentity($projectThree, $preservedUuid, 17, exactContinuationConfirmed: true)->projectUuid === $preservedUuid;
    }

    return false;
})();
$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$projectFour = (int) $connection->lastInsertId();
$results['crossProjectPreservationCollisionFails'] = (static function () use ($enabled, $projectFour, $preservedUuid): bool {
    try {
        $enabled->bindPreservedIdentity($projectFour, $preservedUuid, null);
    } catch (DomainException) {
        return true;
    }

    return false;
})();
$results['malformedPreservationRejected'] = (static function () use ($enabled, $projectFour): bool {
    try {
        $enabled->bindPreservedIdentity($projectFour, 'not-a-uuid', null);
    } catch (InvalidArgumentException) {
        return true;
    }

    return false;
})();
$results['malformedSourceUuidRejected'] = (static function () use ($enabled, $projectFour): bool {
    try {
        $enabled->bindPreservedIdentity(
            $projectFour,
            '61157493-1264-445a-bf73-132555240f58',
            null,
            sourceProjectUuid: '61157493-1264-445A-BF73-132555240F58',
        );
    } catch (InvalidArgumentException) {
        return true;
    }

    return false;
})();

// Deterministic generated collision: the first candidate belongs to project 1,
// so project 4 must take the second candidate without hiding the collision.
$collisionGenerator = new class($identityOne->projectUuid) extends ProjectUuidGenerator {
    private int $calls = 0;

    public function __construct(private readonly string $collision)
    {
    }

    public function generate(): string
    {
        $this->calls++;

        return $this->calls === 1 ? $this->collision : 'a2db5407-7bb8-4128-8e77-974da8a124d6';
    }
};
$collisionRegistry = new ProjectIdentityRegistry($connection, $schema, $collisionGenerator, true);
$connection->beginTransaction();
$collisionResult = $collisionRegistry->createForNewProject($projectFour, null);
$connection->commit();
$results['generatedCollisionRetriesBoundedly'] = $collisionResult->projectUuid === 'a2db5407-7bb8-4128-8e77-974da8a124d6';
$results['competingLocalCreationCannotDuplicate'] = (static function () use ($connection, $collisionRegistry, $projectFour): bool {
    $connection->beginTransaction();
    try {
        $collisionRegistry->createForNewProject($projectFour, null);
    } catch (DomainException) {
        $connection->rollBack();

        return (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity WHERE local_project_id = :id', ['id' => $projectFour]) === 1;
    }
    $connection->rollBack();

    return false;
})();

$enabled->detachForDeletedProject($projectOne);
$connection->delete('ylproject', ['id' => $projectOne]);
$detached = $enabled->getByProjectUuid($identityOne->projectUuid);
$results['deletionDetachesButRetainsIdentity'] = $detached?->localProjectId === null
    && $detached->lifecycleState === ProjectIdentityRegistry::STATE_DETACHED;

// A coordinated DB restore preserves the exact binary registry authority.
$restoredConnection = $newConnection();
$restoredSchema = new ProjectIdentityRegistrySchema($restoredConnection);
$restoredSchema->install();
$restoredConnection->insert('ylproject', ['id' => $projectTwo]);
$row = $connection->fetchAssociative('SELECT * FROM yenda_project_identity WHERE local_project_id = :id', ['id' => $projectTwo]);
if (!is_array($row)) {
    throw new RuntimeException('Restore fixture identity missing.');
}
unset($row['id']);
$restoredConnection->insert('yenda_project_identity', $row, [
    'schema_version' => ParameterType::INTEGER,
    'project_uuid' => ParameterType::BINARY,
    'local_project_id' => ParameterType::INTEGER,
    'provenance_kind' => ParameterType::ASCII,
    'source_project_uuid' => $row['source_project_uuid'] === null ? ParameterType::NULL : ParameterType::BINARY,
    'lifecycle_state' => ParameterType::ASCII,
    'created_at' => ParameterType::INTEGER,
    'created_by_user_id' => $row['created_by_user_id'] === null ? ParameterType::NULL : ParameterType::INTEGER,
]);
$restoredRegistry = new ProjectIdentityRegistry($restoredConnection, $restoredSchema, new ProjectUuidGenerator(), true);
$restoredIdentity = $restoredRegistry->getForLocalProject($projectTwo);
$restoredAgain = $restoredRegistry->adoptExistingProject($projectTwo);
$results['restorePreservesAndReadoptionIsIdempotent'] = $restoredIdentity?->projectUuid === $identityTwo->projectUuid
    && $restoredAgain->projectUuid === $identityTwo->projectUuid;

$incompatibleConnection = $newConnection();
$incompatibleConnection->executeStatement('CREATE TABLE yenda_project_identity (id INTEGER PRIMARY KEY, marker TEXT)');
$incompatibleConnection->insert('yenda_project_identity', ['id' => 1, 'marker' => 'preserve-me']);
$incompatibleSchema = new ProjectIdentityRegistrySchema($incompatibleConnection);
$results['incompatibleProfileFailsClosed'] = (static function () use ($incompatibleSchema, $incompatibleConnection): bool {
    try {
        $incompatibleSchema->install();
    } catch (RuntimeException) {
        return !$incompatibleSchema->status()['compatible']
            && $incompatibleConnection->fetchOne('SELECT marker FROM yenda_project_identity WHERE id = 1') === 'preserve-me';
    }

    return false;
})();
$results['incompatibleEnabledPreflightFails'] = !(new ProjectIdentityRegistryReadiness($incompatibleSchema, $incompatibleConnection, true))->check()['ok'];

$schemaCommandConnection = $newConnection();
$schemaCommandSchema = new ProjectIdentityRegistrySchema($schemaCommandConnection);
$schemaCommand = new CommandTester(new ProjectIdentitySchemaCommand($schemaCommandSchema));
$schemaDryRun = $schemaCommand->execute(['--dry-run' => true]);
$schemaUnconfirmed = $schemaCommand->execute(['--install' => true]);
$schemaApply = $schemaCommand->execute([
    '--install' => true,
    '--confirm' => 'install-yenda-project-identity-v1',
]);
$schemaRerun = $schemaCommand->execute([
    '--install' => true,
    '--confirm' => 'install-yenda-project-identity-v1',
]);
$results['schemaCommandIsDryRunAndConfirmationGated'] = $schemaDryRun === Command::SUCCESS
    && $schemaUnconfirmed === Command::INVALID
    && $schemaApply === Command::SUCCESS
    && $schemaRerun === Command::SUCCESS
    && $schemaCommandSchema->status()['compatible'];

$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$commandProject = (int) $connection->lastInsertId();
$adoptionCommand = new CommandTester(new AdoptExistingProjectIdentityCommand($connection, $schema, $enabled));
$dryRunExit = $adoptionCommand->execute(['--project-id' => (string) $commandProject]);
$dryRunDidNotWrite = $enabled->getForLocalProject($commandProject) === null;
$unconfirmedExit = $adoptionCommand->execute(['--project-id' => (string) $commandProject, '--apply' => true]);
$applyExit = $adoptionCommand->execute([
    '--project-id' => (string) $commandProject,
    '--apply' => true,
    '--confirm' => 'adopt-existing-project-identities',
]);
$commandIdentity = $enabled->getForLocalProject($commandProject);
$rerunExit = $adoptionCommand->execute([
    '--project-id' => (string) $commandProject,
    '--apply' => true,
    '--confirm' => 'adopt-existing-project-identities',
]);
$results['operatorAdoptionCommandIsDryRunAndConfirmationGated'] = $dryRunExit === Command::SUCCESS
    && $dryRunDidNotWrite
    && $unconfirmedExit === Command::INVALID
    && $applyExit === Command::SUCCESS
    && $rerunExit === Command::SUCCESS
    && $commandIdentity?->provenance === ProjectIdentityRegistry::PROVENANCE_EXISTING_ADOPTION;
$statusCommand = new CommandTester(new ProjectIdentityStatusCommand($connection, $schema, $enabled));
$results['statusCommandIsReadOnlyAndMetadataFree'] = $statusCommand->execute([]) === Command::SUCCESS
    && str_contains($statusCommand->getDisplay(), (string) $commandProject)
    && str_contains($statusCommand->getDisplay(), (string) $commandIdentity?->projectUuid)
    && !str_contains($statusCommand->getDisplay(), 'Research title');

$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$bulkProjectOne = (int) $connection->lastInsertId();
$connection->executeStatement('INSERT INTO ylproject DEFAULT VALUES');
$bulkProjectTwo = (int) $connection->lastInsertId();
$bulkDryRun = $adoptionCommand->execute(['--all' => true]);
$bulkDryRunDidNotWrite = $enabled->getForLocalProject($bulkProjectOne) === null
    && $enabled->getForLocalProject($bulkProjectTwo) === null;
$bulkApply = $adoptionCommand->execute([
    '--all' => true,
    '--apply' => true,
    '--confirm' => 'adopt-existing-project-identities',
]);
$results['bulkAdoptionSupportsDryRunAndIdempotentApply'] = $bulkDryRun === Command::SUCCESS
    && $bulkDryRunDidNotWrite
    && $bulkApply === Command::SUCCESS
    && $enabled->getForLocalProject($bulkProjectOne) !== null
    && $enabled->getForLocalProject($bulkProjectTwo) !== null
    && $adoptionCommand->execute([
        '--all' => true,
        '--apply' => true,
        '--confirm' => 'adopt-existing-project-identities',
    ]) === Command::SUCCESS;

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) {
    fwrite(STDERR, 'Failed registry assertions: '.implode(', ', $failed).PHP_EOL);
    exit(1);
}

echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
