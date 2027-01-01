<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\SQLitePlatform;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Project-Admin reviewed authority mappings in one existing preference row. */
final class PublicationAuthorityMappingStore
{
    private const MAX_AVAILABLE_KEYS = 500;

    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftAuthorization $authorization,
        private readonly PublicationAuthorityMappingProfile $profile,
        #[Autowire('%env(bool:YENDA_PUBLICATION_ENABLED)%')] private readonly bool $enabled,
    ) {}

    /** @return array<string,mixed> */
    public function get(int $projectId, int $actorUserId): array
    {
        $this->assertAvailable($projectId, $actorUserId);
        $document = $this->readDocument($projectId);
        return $this->publicState($projectId, $document);
    }

    /** @return array<string,mixed> */
    public function update(int $projectId, int $actorUserId, string $expectedVersion, mixed $mappings): array
    {
        if (preg_match('/\A[0-9a-f]{64}\z/D', $expectedVersion) !== 1) { throw PublicationAuthorityMappingException::malformed(); }
        $this->assertAvailable($projectId, $actorUserId);
        $ownsTransaction = !$this->connection->isTransactionActive();
        if ($ownsTransaction) { $this->connection->beginTransaction(); }
        try {
            $this->lockProject($projectId);
            $this->authorization->assertCanEdit($projectId, $actorUserId);
            $current = $this->readDocument($projectId);
            $currentVersion = $this->profile->version($current);
            if (!hash_equals($currentVersion, $expectedVersion)) { throw PublicationAuthorityMappingException::conflict($currentVersion); }
            $next = $this->profile->reviewedDocument($mappings, $actorUserId, (int) floor(microtime(true) * 1000));
            $encoded = $this->profile->encode($next);
            $rows = $this->preferenceRows($projectId);
            if ($rows === []) {
                $this->connection->insert('ylpreference', [
                    'PROJECT_id' => $projectId,
                    'keyname' => PublicationAuthorityMappingProfile::PREFERENCE_KEY,
                    'value' => $encoded,
                ]);
            } else {
                $updated = $this->connection->update('ylpreference', ['value' => $encoded], ['id' => (int) $rows[0]['id']]);
                if ($updated !== 1) { throw PublicationAuthorityMappingException::unavailable(); }
            }
            if ($ownsTransaction) { $this->connection->commit(); }
            return $this->publicState($projectId, $next);
        } catch (PublicationDraftException $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            throw $exception->statusCode === 403 ? PublicationAuthorityMappingException::forbidden() : PublicationAuthorityMappingException::unavailable();
        } catch (\Throwable $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) { $this->connection->rollBack(); }
            if ($exception instanceof PublicationAuthorityMappingException) { throw $exception; }
            throw PublicationAuthorityMappingException::unavailable();
        }
    }

    /** Build-time parser. Missing is the deliberate empty v1 mapping set. */
    public function documentFromProjectionPreferences(array $preferences): array
    {
        $found = [];
        foreach ($preferences as $preference) {
            if (($preference['key'] ?? null) === PublicationAuthorityMappingProfile::PREFERENCE_KEY) { $found[] = (string) ($preference['value'] ?? ''); }
        }
        if (count($found) > 1) { throw PublicationAuthorityMappingException::unavailable(); }
        return $this->profile->decode($found[0] ?? null);
    }

    private function assertAvailable(int $projectId, int $actorUserId): void
    {
        if (!$this->enabled) { throw PublicationAuthorityMappingException::disabled(); }
        if ($projectId < 1 || $actorUserId < 1) { throw PublicationAuthorityMappingException::forbidden(); }
        try { $this->authorization->assertCanEdit($projectId, $actorUserId); }
        catch (PublicationDraftException) { throw PublicationAuthorityMappingException::forbidden(); }
        if ((int) $this->connection->fetchOne('SELECT COUNT(*) FROM ylproject WHERE id = :project', ['project' => $projectId]) !== 1) {
            throw PublicationAuthorityMappingException::forbidden();
        }
    }

    private function lockProject(int $projectId): void
    {
        $sql = 'SELECT id FROM ylproject WHERE id = :project';
        if (!$this->connection->getDatabasePlatform() instanceof SQLitePlatform) { $sql .= ' FOR UPDATE'; }
        if ((int) $this->connection->fetchOne($sql, ['project' => $projectId]) !== $projectId) { throw PublicationAuthorityMappingException::forbidden(); }
    }

    /** @return array{profile:string,mappings:list<array{metadataKey:string,relation:string}>,reviewedAt:int,reviewedByUserId:int} */
    private function readDocument(int $projectId): array
    {
        $rows = $this->preferenceRows($projectId);
        return $this->profile->decode($rows === [] ? null : (string) $rows[0]['value']);
    }

    /** @return list<array<string,mixed>> */
    private function preferenceRows(int $projectId): array
    {
        $rows = $this->connection->fetchAllAssociative(
            'SELECT id, value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key ORDER BY id',
            ['project' => $projectId, 'key' => PublicationAuthorityMappingProfile::PREFERENCE_KEY],
        );
        if (count($rows) > 1) { throw PublicationAuthorityMappingException::unavailable(); }
        return $rows;
    }

    /** @return array<string,mixed> */
    private function publicState(int $projectId, array $document): array
    {
        return [
            'profile' => PublicationAuthorityMappingProfile::PROFILE,
            'version' => $this->profile->version($document),
            'mappings' => $document['mappings'],
            'reviewedAt' => (int) $document['reviewedAt'],
            'reviewedByUserId' => (int) $document['reviewedByUserId'],
            'availableMetadataKeys' => $this->availableKeys($projectId),
            'diagnostics' => $this->diagnostics($projectId, $document),
        ];
    }

    /** @return list<string> */
    private function availableKeys(int $projectId): array
    {
        $keys = [];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT t.namespaceprefix, s.tagname FROM ylflexmetadatatemplate t INNER JOIN ylflexmetadataset s ON s.TEMPLATE_id = t.id WHERE t.PROJECT_id = :project ORDER BY t.id, s.id',
            ['project' => $projectId],
        ) as $row) {
            $key = trim((string) $row['namespaceprefix']).'.'.trim((string) $row['tagname']);
            if ($key !== '.') { $keys[$key] = $key; }
        }
        foreach ($this->connection->fetchFirstColumn(
            'SELECT DISTINCT e.keyname FROM ylgroup g INNER JOIN ylbase tag ON tag.id = g.id INNER JOIN ylflexmetadatarecord r ON r.OWNER_id = tag.id INNER JOIN keyvaluepair e ON e.PARENT_id = r.id WHERE tag.project_id = :project AND g.type = 3 ORDER BY e.keyname',
            ['project' => $projectId],
        ) as $key) {
            if (is_string($key) && trim($key) !== '') { $keys[$key] = $key; }
        }
        ksort($keys, SORT_NATURAL | SORT_FLAG_CASE);
        return array_slice(array_values($keys), 0, self::MAX_AVAILABLE_KEYS);
    }

    /** @return array{mappedFields:int,matchingValues:int,validUris:int,invalidValues:int} */
    private function diagnostics(int $projectId, array $document): array
    {
        $mappingKeys = array_column((array) $document['mappings'], 'metadataKey');
        if ($mappingKeys === []) { return ['mappedFields' => 0, 'matchingValues' => 0, 'validUris' => 0, 'invalidValues' => 0]; }
        $rows = $this->connection->fetchAllAssociative(
            'SELECT e.keyname, e.value FROM ylgroup g INNER JOIN ylbase tag ON tag.id = g.id INNER JOIN ylflexmetadatarecord r ON r.OWNER_id = tag.id INNER JOIN keyvaluepair e ON e.PARENT_id = r.id WHERE tag.project_id = :project AND g.type = 3 ORDER BY tag.id, r.id, e.id',
            ['project' => $projectId],
        );
        $wanted = array_fill_keys($mappingKeys, true); $matching = 0; $valid = 0; $invalid = 0;
        foreach ($rows as $row) {
            if (!isset($wanted[(string) ($row['keyname'] ?? '')])) { continue; }
            $value = trim((string) ($row['value'] ?? ''));
            if ($value === '') { continue; }
            ++$matching;
            if ($this->profile->authorityUri($value) === null) { ++$invalid; } else { ++$valid; }
        }
        return ['mappedFields' => count($mappingKeys), 'matchingValues' => $matching, 'validUris' => $valid, 'invalidValues' => $invalid];
    }
}
