<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\PublicationJcsCanonicalizer;
use App\Service\ResearchAssistanceAuthorization;
use App\Service\ResearchAssistanceException;
use App\Service\ResearchAssistanceFingerprint;
use App\Service\ResearchAssistancePolygonValidator;
use App\Service\ResearchAssistanceRegistry;
use App\Service\ResearchAssistanceRegistryReadiness;
use App\Service\ResearchAssistanceRegistrySchema;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;

$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
$connection->executeStatement('PRAGMA foreign_keys = ON');
foreach ([
    'CREATE TABLE yluser (id INTEGER PRIMARY KEY, username TEXT NOT NULL)',
    'CREATE TABLE ylrole (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, type INTEGER NOT NULL)',
    'CREATE TABLE ylbase (id INTEGER PRIMARY KEY, uuid TEXT NOT NULL, project_id INTEGER NOT NULL)',
    'CREATE TABLE ylview (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL)',
    'CREATE TABLE yllayer (id INTEGER PRIMARY KEY, VIEW_id INTEGER NOT NULL, polygons TEXT NOT NULL)',
] as $sql) {
    $connection->executeStatement($sql);
}
foreach ([
    ['id' => 11, 'username' => 'researcher'],
    ['id' => 12, 'username' => 'project-admin'],
    ['id' => 13, 'username' => 'guest'],
    ['id' => 14, 'username' => 'foreign-user'],
    ['id' => 15, 'username' => 'sysop'],
] as $user) {
    $connection->insert('yluser', $user);
}
foreach ([
    ['id' => 1, 'project_id' => 7, 'user_id' => 11, 'type' => 1],
    ['id' => 2, 'project_id' => 7, 'user_id' => 12, 'type' => 2],
    ['id' => 3, 'project_id' => 7, 'user_id' => 13, 'type' => 0],
    ['id' => 4, 'project_id' => 8, 'user_id' => 14, 'type' => 1],
] as $role) {
    $connection->insert('ylrole', $role);
}

$viewUuid = '11111111-1111-4111-8111-111111111111';
$layerUuid = '22222222-2222-4222-8222-222222222222';
$original = 'R;0.1#0.1;0.3#0.1;0.3#0.3;0.1#0.3';
$proposal = 'F;0.2#0.2;0.4#0.2;0.3#0.5';
$connection->insert('ylbase', ['id' => 20, 'uuid' => $viewUuid, 'project_id' => 7]);
$connection->insert('ylview', ['id' => 20, 'hash' => '4f89d317b9ee21b5', 'width' => 2400, 'height' => 1600]);
$connection->insert('ylbase', ['id' => 21, 'uuid' => $layerUuid, 'project_id' => 7]);
$connection->insert('yllayer', ['id' => 21, 'VIEW_id' => 20, 'polygons' => $original]);

$schema = new ResearchAssistanceRegistrySchema($connection);
$schema->install();
$readiness = new ResearchAssistanceRegistryReadiness($schema, $connection, true);
$fingerprints = new ResearchAssistanceFingerprint(new PublicationJcsCanonicalizer());
$registry = new ResearchAssistanceRegistry(
    $connection,
    $readiness,
    new ResearchAssistanceAuthorization($connection),
    $fingerprints,
    new ResearchAssistancePolygonValidator(),
);

/** @param callable():mixed $operation */
$reason = static function (callable $operation): ?string {
    try {
        $operation();
    } catch (ResearchAssistanceException $exception) {
        return $exception->reasonCode;
    }
    return null;
};

$results = [];
$initial = $registry->configuration(7, 12);
$guestConfiguration = $registry->configuration(7, 13);
$results['configurationIsProjectScopedAndAdminControlled'] = $initial === [
    'available' => true,
    'enabled' => false,
    'task' => 'polygon',
    'providerProfile' => 'browser-local-polygon-v1',
    'canConfigure' => true,
] && $guestConfiguration['canConfigure'] === false
    && $reason(static fn () => $registry->configure(7, 11, true)) === 'research_assistance_forbidden'
    && $reason(static fn () => $registry->configuration(7, 14)) === 'research_assistance_forbidden';

$enabled = $registry->configure(7, 12, true);
$results['explicitProjectEnablementIsIdempotent'] = $enabled['enabled'] === true
    && $registry->configure(7, 12, true)['enabled'] === true
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_assistance_project_task') === 1;

$ready = $registry->registerPolygon(7, 11, 20, 21, 708, 422, $proposal, 'mediapipe-magic-touch-v1');
$results['localProposalRegistersAsPrivateReadySuggestion'] = $ready['state'] === 'READY'
    && $ready['proposal'] === $proposal
    && preg_match('/\A[0-9a-f-]{36}\z/D', (string) $ready['suggestionId']) === 1
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_assistance_event') === 2;
$results['oneActiveSuggestionPerResearcherTarget'] = $reason(static fn () => $registry->registerPolygon(7, 11, 20, 21, 708, 422, $proposal, 'mediapipe-magic-touch-v1')) === 'research_assistance_target_has_active_suggestion';
$results['readOnlyAndForeignRolesCannotRequest'] = $reason(static fn () => $registry->registerPolygon(7, 13, 20, 21, 708, 422, $proposal, 'mediapipe-magic-touch-v1')) === 'research_assistance_forbidden'
    && $reason(static fn () => $registry->registerPolygon(7, 14, 20, 21, 708, 422, $proposal, 'mediapipe-magic-touch-v1')) === 'research_assistance_forbidden';
$results['proposalBoundsAndGeneratorAreClosed'] = $reason(static fn () => $registry->registerPolygon(7, 12, 20, 21, 2400, 422, $proposal, 'mediapipe-magic-touch-v1')) === 'research_assistance_seed_out_of_bounds'
    && $reason(static fn () => $registry->registerPolygon(7, 12, 20, 21, 20, 20, 'F;-0.1#0;0.2#0;0.1#0.2', 'mediapipe-magic-touch-v1')) === 'research_assistance_polygon_out_of_bounds'
    && $reason(static fn () => $registry->registerPolygon(7, 12, 20, 21, 20, 20, $proposal, 'unreviewed-provider')) === 'research_assistance_generator_invalid';

$final = $original.'|'.$proposal;
$adoption = $registry->adoptPolygon(7, 11, (string) $ready['suggestionId'], $final);
$results['explicitAdoptionPreservesExistingLegacyShapeTypes'] = $adoption['state'] === 'ADOPTED_TO_DRAFT'
    && $adoption['corrected'] === false
    && preg_match('/\A[A-Za-z0-9_-]{43}\z/D', $adoption['adoptionToken']) === 1
    && $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $original;

$connection->beginTransaction();
$registry->finalizePolygonWrite($adoption['adoptionToken'], 7, 11, 21, $final);
$connection->update('yllayer', ['polygons' => $final], ['id' => 21]);
$connection->rollBack();
$results['failedLegacySaveRollsBackAppliedProvenanceAndResearchValue'] = $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $original
    && $registry->status(7, 11, (string) $ready['suggestionId'])['state'] === 'ADOPTED_TO_DRAFT';

$connection->beginTransaction();
$registry->finalizePolygonWrite($adoption['adoptionToken'], 7, 11, 21, $final);
$connection->update('yllayer', ['polygons' => $final], ['id' => 21]);
$connection->commit();
$applied = $registry->status(7, 11, (string) $ready['suggestionId']);
$results['successfulLegacyWriteAndAppliedProvenanceCommitAtomically'] = $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $final
    && $applied['state'] === 'APPLIED'
    && is_int($applied['appliedAt'])
    && $reason(static fn () => $registry->finalizePolygonWrite($adoption['adoptionToken'], 7, 11, 21, $final)) === 'research_assistance_adoption_token_invalid';

$secondProposal = 'F;0.55#0.55;0.75#0.55;0.65#0.8';
$rejectable = $registry->registerPolygon(7, 11, 20, 21, 1400, 900, $secondProposal, 'yenda-color-region-v1');
$registry->reject(7, 11, (string) $rejectable['suggestionId'], 'user_rejected');
$results['rejectionIsTerminalAndByteExact'] = $registry->status(7, 11, (string) $rejectable['suggestionId'])['state'] === 'REJECTED'
    && $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $final;

$expiredReady = $registry->registerPolygon(7, 11, 20, 21, 900, 600, $secondProposal, 'yenda-color-region-v1');
$connection->update('yenda_assistance_suggestion', ['expires_at' => 0], ['suggestion_uuid' => Ramsey\Uuid\Uuid::fromString((string) $expiredReady['suggestionId'])->getBytes()], ['suggestion_uuid' => Doctrine\DBAL\ParameterType::BINARY]);
$expiredStatus = $registry->status(7, 11, (string) $expiredReady['suggestionId']);
$replacement = $registry->registerPolygon(7, 11, 20, 21, 901, 601, $secondProposal, 'yenda-color-region-v1');
$registry->reject(7, 11, (string) $replacement['suggestionId'], 'user_rejected');
$results['expiredWorkBecomesTerminalAndDoesNotBlockTarget'] = $expiredStatus['state'] === 'EXPIRED'
    && $registry->status(7, 11, (string) $replacement['suggestionId'])['state'] === 'REJECTED';

$revoked = $registry->registerPolygon(7, 11, 20, 21, 902, 602, $secondProposal, 'yenda-color-region-v1');
$registry->configure(7, 12, false);
$results['projectDisableAtomicallyRevokesActiveSuggestions'] = $registry->status(7, 11, (string) $revoked['suggestionId'])['state'] === 'CANCELLED'
    && $reason(static fn () => $registry->adoptPolygon(7, 11, (string) $revoked['suggestionId'], $final.'|'.$secondProposal)) === 'research_assistance_disabled'
    && $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $final;
$registry->configure(7, 12, true);
$results['terminalRejectionReportsActualState'] = $registry->reject(7, 11, (string) $revoked['suggestionId'], 'user_rejected') === 'CANCELLED';

$staleReady = $registry->registerPolygon(7, 11, 20, 21, 1200, 700, $secondProposal, 'yenda-color-region-v1');
$external = $final.'|F;0.01#0.01;0.02#0.01;0.02#0.02';
$connection->update('yllayer', ['polygons' => $external], ['id' => 21]);
$results['concurrentTargetChangeMakesSuggestionStaleWithoutMutation'] = $reason(static fn () => $registry->adoptPolygon(7, 11, (string) $staleReady['suggestionId'], $final.'|'.$secondProposal)) === 'research_assistance_suggestion_stale'
    && $registry->status(7, 11, (string) $staleReady['suggestionId'])['state'] === 'STALE'
    && $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $external;

$fingerprintFixture = json_decode((string) file_get_contents(dirname(__DIR__, 2).'/tests/fixtures/research-assistance/fingerprint-v1.json'), true, 32, JSON_THROW_ON_ERROR);
$results['browserServerFingerprintFixtureMatches'] = bin2hex($fingerprints->source($fingerprintFixture['source']['material'])) === $fingerprintFixture['source']['sha256']
    && bin2hex($fingerprints->targetBefore($fingerprintFixture['targetBefore']['material'])) === $fingerprintFixture['targetBefore']['sha256']
    && bin2hex($fingerprints->value($fingerprintFixture['value']['material'])) === $fingerprintFixture['value']['sha256'];

$disabledRegistry = new ResearchAssistanceRegistry(
    $connection,
    new ResearchAssistanceRegistryReadiness($schema, $connection, false),
    new ResearchAssistanceAuthorization($connection),
    $fingerprints,
    new ResearchAssistancePolygonValidator(),
);
$disabledRegistry->purgeProject(7);
$results['projectDeletionPurgesRegistryWithGateDisabledAndCascadesEvents'] = (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_assistance_project_task') === 0
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_assistance_suggestion') === 0
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_assistance_event') === 0;
$results['installationGateFailsClosedWithoutAffectingLegacyTables'] = $reason(static fn () => $disabledRegistry->registerPolygon(7, 11, 20, 21, 1, 1, $proposal, 'yenda-color-region-v1')) === 'research_assistance_disabled'
    && $connection->fetchOne('SELECT polygons FROM yllayer WHERE id = 21') === $external;

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) {
    fwrite(STDERR, 'Failed Research assistance registry assertions: '.implode(', ', $failed).PHP_EOL);
    exit(1);
}

echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
