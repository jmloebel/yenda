<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\PublicationAuthorityMappingException;
use App\Service\PublicationAuthorityMappingProfile;
use App\Service\PublicationAuthorityMappingStore;
use App\Service\PublicationDraftAuthorization;
use Doctrine\DBAL\DriverManager;

$connection = DriverManager::getConnection(['driver' => 'pdo_sqlite', 'memory' => true]);
foreach ([
    'CREATE TABLE ylproject (id INTEGER PRIMARY KEY)',
    'CREATE TABLE yluser (id INTEGER PRIMARY KEY, username TEXT NOT NULL)',
    'CREATE TABLE ylrole (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, project_id INTEGER NOT NULL, type INTEGER NOT NULL)',
    'CREATE TABLE ylpreference (id INTEGER PRIMARY KEY AUTOINCREMENT, PROJECT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NOT NULL)',
    'CREATE TABLE ylflexmetadatatemplate (id INTEGER PRIMARY KEY, PROJECT_id INTEGER NOT NULL, namespaceprefix TEXT NOT NULL)',
    'CREATE TABLE ylflexmetadataset (id INTEGER PRIMARY KEY, TEMPLATE_id INTEGER NOT NULL, tagname TEXT NOT NULL)',
    'CREATE TABLE ylbase (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL)',
    'CREATE TABLE ylgroup (id INTEGER PRIMARY KEY, type INTEGER NOT NULL)',
    'CREATE TABLE ylflexmetadatarecord (id INTEGER PRIMARY KEY, OWNER_id INTEGER NOT NULL)',
    'CREATE TABLE keyvaluepair (id INTEGER PRIMARY KEY, PARENT_id INTEGER NOT NULL, keyname TEXT NOT NULL, value TEXT NOT NULL)',
] as $sql) { $connection->executeStatement($sql); }
$connection->insert('ylproject', ['id' => 7]);
$connection->insert('yluser', ['id' => 11, 'username' => 'project-admin']);
$connection->insert('yluser', ['id' => 12, 'username' => 'project-guest']);
$connection->insert('yluser', ['id' => 13, 'username' => 'sysop']);
$connection->insert('ylrole', ['id' => 1, 'user_id' => 11, 'project_id' => 7, 'type' => 2]);
$connection->insert('ylrole', ['id' => 2, 'user_id' => 12, 'project_id' => 7, 'type' => 0]);
$connection->insert('ylflexmetadatatemplate', ['id' => 20, 'PROJECT_id' => 7, 'namespaceprefix' => 'aat']);
$connection->insert('ylflexmetadataset', ['id' => 21, 'TEMPLATE_id' => 20, 'tagname' => 'id']);
$connection->insert('ylbase', ['id' => 30, 'project_id' => 7]);
$connection->insert('ylgroup', ['id' => 30, 'type' => 3]);
$connection->insert('ylflexmetadatarecord', ['id' => 31, 'OWNER_id' => 30]);
$connection->insert('keyvaluepair', ['id' => 32, 'PARENT_id' => 31, 'keyname' => 'aat.id', 'value' => 'https://vocab.getty.edu/aat/300010797']);
$connection->insert('keyvaluepair', ['id' => 33, 'PARENT_id' => 31, 'keyname' => 'aat.id', 'value' => 'not-an-authority-uri']);

$profile = new PublicationAuthorityMappingProfile();
$store = new PublicationAuthorityMappingStore($connection, new PublicationDraftAuthorization($connection), $profile, true);
$empty = $store->get(7, 11);
$saved = $store->update(7, 11, $empty['version'], [['metadataKey' => 'aat.id', 'relation' => 'exactMatch']]);
$persisted = $store->get(7, 13);
$results = [];
$results['defaultIsExplicitlyEmptyAndVersioned'] = $empty['profile'] === PublicationAuthorityMappingProfile::PROFILE
    && $empty['mappings'] === [] && preg_match('/\A[0-9a-f]{64}\z/D', $empty['version']) === 1;
$results['adminReviewPersistsInExistingPreference'] = $saved['mappings'] === [['metadataKey' => 'aat.id', 'relation' => 'exactMatch']]
    && $persisted['mappings'] === $saved['mappings']
    && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylpreference') === 1;
$results['diagnosticsAreAggregateOnly'] = $saved['diagnostics'] === ['mappedFields' => 1, 'matchingValues' => 2, 'validUris' => 1, 'invalidValues' => 1]
    && !str_contains(json_encode($saved, JSON_THROW_ON_ERROR), '300010797')
    && in_array('aat.id', $saved['availableMetadataKeys'], true);
$results['guestCannotReadOrWrite'] = (static function () use ($store, $saved): bool {
    foreach ([static fn () => $store->get(7, 12), static fn () => $store->update(7, 12, $saved['version'], [])] as $operation) {
        try { $operation(); return false; } catch (PublicationAuthorityMappingException $exception) { if ($exception->statusCode !== 403) { return false; } }
    }
    return true;
})();
$results['optimisticConflictDoesNotOverwrite'] = (static function () use ($store, $empty, $saved): bool {
    try { $store->update(7, 11, $empty['version'], []); }
    catch (PublicationAuthorityMappingException $exception) {
        return $exception->statusCode === 409 && $exception->reasonCode === 'authority_mapping_version_conflict'
            && hash_equals($saved['version'], (string) $exception->currentVersion);
    }
    return false;
})();
$results['malformedMappingsFailClosed'] = (static function () use ($store, $saved): bool {
    foreach ([
        [['metadataKey' => 'aat.id', 'relation' => 'invented']],
        [['metadataKey' => 'aat.id', 'relation' => 'exactMatch'], ['metadataKey' => 'aat.id', 'relation' => 'closeMatch']],
    ] as $mappings) {
        try { $store->update(7, 11, $saved['version'], $mappings); return false; }
        catch (PublicationAuthorityMappingException $exception) { if ($exception->statusCode !== 422) { return false; } }
    }
    return true;
})();
$results['authorityUrisAreHttpsAndCredentialFree'] = $profile->authorityUri('https://vocab.getty.edu/aat/300010797') !== null
    && $profile->authorityUri('http://vocab.getty.edu/aat/300010797') === null
    && $profile->authorityUri('https://user:fixture-only@example.org/id') === null;
$results['disabledFeatureFailsClosed'] = (static function () use ($connection, $profile): bool {
    try { (new PublicationAuthorityMappingStore($connection, new PublicationDraftAuthorization($connection), $profile, false))->get(7, 11); }
    catch (PublicationAuthorityMappingException $exception) { return $exception->statusCode === 503; }
    return false;
})();
$connection->insert('ylpreference', ['PROJECT_id' => 7, 'keyname' => PublicationAuthorityMappingProfile::PREFERENCE_KEY, 'value' => $profile->encode($profile->emptyDocument())]);
$results['duplicatePreferenceRowsFailClosed'] = (static function () use ($store): bool {
    try { $store->get(7, 11); }
    catch (PublicationAuthorityMappingException $exception) { return $exception->statusCode === 503; }
    return false;
})();

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) { fwrite(STDERR, 'Failed authority mapping assertions: '.implode(', ', $failed).PHP_EOL); exit(1); }
echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
