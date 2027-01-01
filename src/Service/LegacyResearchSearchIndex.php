<?php

namespace App\Service;

use App\Entity\legacy\YLBase;
use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\Persistence\ManagerRegistry;
use Psr\Log\LoggerInterface;

/**
 * Disposable, project-local read model for the browser research search.
 *
 * The legacy database remains authoritative. Index files can be deleted at any
 * time; the next request rebuilds them from scalar DBAL queries. This keeps the
 * modern search independent of both schema migrations and Doctrine's UnitOfWork.
 */
final class LegacyResearchSearchIndex
{
    public const SCHEMA_VERSION = 3;
    public const DEFAULT_PAGE_SIZE = 40;
    public const MAX_PAGE_SIZE = 80;

    private const CLIENT_TYPES = [
        'YLGroup' => 'HIGroup',
        'YLInscription' => 'HIInscription',
        'YLLayer' => 'HILayer',
        'YLLightTable' => 'HILightTable',
        'YLObject' => 'HIObject',
        'YLText' => 'HIText',
        'YLURL' => 'HIURL',
        'YLView' => 'HIView',
    ];

    private const INCREMENTAL_ACTIONS = [
        'add-content',
        'add-group',
        'add-trash',
        'create-element',
        'create-project-preference',
        'delete-element',
        'delete-project-preference',
        'remove-group',
        'update-element',
        'update-project-language',
        'update-project-preference',
    ];

    private const FULL_REBUILD_ACTIONS = [
        'add-language',
        'add-template',
        'remove-language',
        'remove-template',
        'update-template',
    ];

    private const MEMBERSHIP_ACTIONS = ['add-group', 'add-trash', 'remove-group'];

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly LoggerInterface $logger,
        private readonly string $projectDir,
        private readonly string $configuredDirectory = '',
    ) {
    }

    /**
     * @param array<string, mixed> $criteria
     * @return array<string, mixed>
     */
    public function search(int $projectID, array $criteria): array
    {
        $normalized = $this->normalizeCriteria($criteria);
        $index = $this->loadCurrentIndex($projectID);
        $documents = $index['documents'];

        $matching = [];
        $queryMatches = [];
        foreach ($documents as $document) {
            $match = $this->matchDocument($document, $normalized);
            if ($match === null) {
                continue;
            }
            $queryMatches[(string) $document['id']] = true;
            if (!$this->matchesSelections($document, $normalized)) {
                continue;
            }
            $matching[] = ['document' => $document, 'match' => $match];
        }

        usort($matching, static function (array $left, array $right): int {
            $score = ($right['match']['score'] ?? 0) <=> ($left['match']['score'] ?? 0);
            if ($score !== 0) {
                return $score;
            }
            $title = strnatcasecmp(
                (string) ($left['document']['sortTitle'] ?? ''),
                (string) ($right['document']['sortTitle'] ?? ''),
            );

            return $title !== 0 ? $title : ((int) $left['document']['id'] <=> (int) $right['document']['id']);
        });

        $total = count($matching);
        $pageSize = $normalized['pageSize'];
        $pageCount = max(1, (int) ceil($total / $pageSize));
        $page = min($normalized['page'], $pageCount);
        $pageMatches = array_slice($matching, ($page - 1) * $pageSize, $pageSize);
        $matchesByID = [];
        foreach ($pageMatches as $entry) {
            $matchesByID[(string) $entry['document']['id']] = $entry['match'];
        }

        return [
            'projectID' => $projectID,
            'query' => $normalized['query'],
            'field' => $normalized['field'],
            'language' => $normalized['language'],
            'page' => $page,
            'pageSize' => $pageSize,
            'pageCount' => $pageCount,
            'total' => $total,
            'resultIDs' => array_map(static fn (array $entry): int => (int) $entry['document']['id'], $pageMatches),
            'matches' => $matchesByID,
            'facets' => $this->buildFacets($documents, $normalized, $index, $queryMatches),
            'index' => [
                'builtAt' => $index['builtAt'],
                'updatedAt' => $index['updatedAt'],
                'documentCount' => count($documents),
            ],
        ];
    }

    /** @return array<string, mixed> */
    public function rebuild(int $projectID): array
    {
        $connection = $this->doctrine->getConnection();
        $this->assertProjectExists($connection, $projectID);
        $this->ensureDirectory();

        $lockPath = $this->lockPath($projectID);
        $lock = @fopen($lockPath, 'c');
        if (!is_resource($lock)) {
            throw new \RuntimeException('Could not acquire the research-search index lock.');
        }

        try {
            if (!flock($lock, LOCK_EX)) {
                throw new \RuntimeException('Could not lock the research-search index.');
            }
            $index = $this->buildIndex($connection, $projectID);
            $this->writeIndex($projectID, $index);

            return [
                'projectID' => $projectID,
                'builtAt' => $index['builtAt'],
                'documentCount' => count($index['documents']),
            ];
        } finally {
            @flock($lock, LOCK_UN);
            @fclose($lock);
        }
    }

    public function purgeProject(int $projectID): void
    {
        foreach ([$this->indexPath($projectID), $this->lockPath($projectID)] as $path) {
            if (is_file($path) && !@unlink($path)) {
                $this->logger->warning('Could not remove a disposable research-search file.', [
                    'projectId' => $projectID,
                    'path' => $path,
                ]);
            }
        }
    }

    /**
     * Best-effort maintenance hook for writes which have already committed.
     *
     * The index remains disposable: no index is created on a write-only
     * project, and an unreadable or concurrently changing index is simply left
     * stale for the normal fingerprint self-healing path. Common content and
     * membership edits reload only changed documents; schema-wide language and
     * template mutations deliberately use the complete scalar rebuild.
     *
     * @return array{mode:string,reloadedDocuments:int,removedDocuments:int}|null
     */
    public function synchronizeAfterMutation(int $projectID, string $action, mixed $data = null): ?array
    {
        if ($projectID < 1 || !in_array($action, array_merge(self::INCREMENTAL_ACTIONS, self::FULL_REBUILD_ACTIONS), true)) {
            return null;
        }
        if (!is_file($this->indexPath($projectID))) {
            return null;
        }
        if (in_array($action, self::FULL_REBUILD_ACTIONS, true)) {
            $result = $this->rebuild($projectID);

            return [
                'mode' => 'rebuild',
                'reloadedDocuments' => (int) $result['documentCount'],
                'removedDocuments' => 0,
            ];
        }

        $this->ensureDirectory();
        $lock = @fopen($this->lockPath($projectID), 'c');
        if (!is_resource($lock)) {
            throw new \RuntimeException('Could not acquire the research-search index lock.');
        }

        try {
            if (!flock($lock, LOCK_EX)) {
                throw new \RuntimeException('Could not lock the research-search index.');
            }
            $contents = @file_get_contents($this->indexPath($projectID));
            try {
                $index = is_string($contents) ? json_decode($contents, true, 512, JSON_THROW_ON_ERROR) : null;
            } catch (\JsonException) {
                return null;
            }
            if (!$this->isStructurallyValidIndex($index, $projectID)) {
                return null;
            }

            $connection = $this->doctrine->getConnection();
            $this->assertProjectExists($connection, $projectID);
            $fingerprintBefore = $this->sourceFingerprint($connection, $projectID);
            $forcedIDs = $this->mutationEntityIDs($data);
            if (hash_equals($fingerprintBefore, (string) $index['sourceFingerprint'])
                && $forcedIDs === []
                && !in_array($action, self::MEMBERSHIP_ACTIONS, true)
            ) {
                return ['mode' => 'unchanged', 'reloadedDocuments' => 0, 'removedDocuments' => 0];
            }

            [$index, $reloadedDocuments, $removedDocuments] = $this->synchronizeIndex(
                $connection,
                $projectID,
                $index,
                $forcedIDs,
            );
            $fingerprintAfter = $this->sourceFingerprint($connection, $projectID);
            if (!hash_equals($fingerprintBefore, $fingerprintAfter)) {
                return null;
            }

            $index['sourceFingerprint'] = $fingerprintAfter;
            $index['updatedAt'] = $this->timestamp();
            $index['maintenance'] = [
                'mode' => 'incremental',
                'reloadedDocuments' => $reloadedDocuments,
                'removedDocuments' => $removedDocuments,
            ];
            $this->writeIndex($projectID, $index);

            return [
                'mode' => 'incremental',
                'reloadedDocuments' => $reloadedDocuments,
                'removedDocuments' => $removedDocuments,
            ];
        } finally {
            @flock($lock, LOCK_UN);
            @fclose($lock);
        }
    }

    /** @return array<string, mixed> */
    private function loadCurrentIndex(int $projectID): array
    {
        $connection = $this->doctrine->getConnection();
        $this->assertProjectExists($connection, $projectID);
        $fingerprint = $this->sourceFingerprint($connection, $projectID);
        $path = $this->indexPath($projectID);

        if (is_file($path)) {
            try {
                $contents = file_get_contents($path);
                $index = is_string($contents) ? json_decode($contents, true, 512, JSON_THROW_ON_ERROR) : null;
                if ($this->isValidIndex($index, $projectID, $fingerprint)) {
                    return $index;
                }
            } catch (\Throwable $exception) {
                $this->logger->notice('Rebuilding an unreadable research-search index.', [
                    'projectId' => $projectID,
                    'exception' => $exception,
                ]);
            }
        }

        $this->rebuild($projectID);
        $contents = file_get_contents($path);
        $index = is_string($contents) ? json_decode($contents, true, 512, JSON_THROW_ON_ERROR) : null;
        if (!$this->isValidIndex($index, $projectID, $fingerprint)) {
            throw new \RuntimeException('The rebuilt research-search index could not be verified.');
        }

        return $index;
    }

    private function assertProjectExists(Connection $connection, int $projectID): void
    {
        if ($projectID < 1 || $connection->fetchOne('SELECT id FROM ylproject WHERE id = :id', ['id' => $projectID]) === false) {
            throw new \OutOfBoundsException('Project not found.');
        }
    }

    private function sourceFingerprint(Connection $connection, int $projectID): string
    {
        $parts = [
            $connection->fetchAssociative(
                'SELECT COUNT(*) AS amount, COALESCE(MAX(timestamp), 0) AS latest, COALESCE(SUM(timestamp), 0) AS checksum FROM ylbase WHERE project_id = :project',
                ['project' => $projectID],
            ),
            $connection->fetchAssociative(
                'SELECT COUNT(*) AS amount, COALESCE(SUM(g.YLGroup_id), 0) AS groupsum, COALESCE(SUM(g.contents_id), 0) AS contentsum FROM ylgroup_ylbase g INNER JOIN ylbase b ON b.id = g.contents_id INNER JOIN ylbase gb ON gb.id = g.YLGroup_id WHERE b.project_id = :project AND gb.project_id = :project',
                ['project' => $projectID],
            ),
            $connection->fetchAllAssociative(
                'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY languageid',
                ['project' => $projectID],
            ),
            $connection->fetchAssociative(
                'SELECT DEFAULTLANGUAGE_id FROM ylproject WHERE id = :project',
                ['project' => $projectID],
            ),
            $connection->fetchAllAssociative(
                'SELECT keyname, value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key ORDER BY id',
                ['project' => $projectID, 'key' => 'admin.preview.objectTitleField'],
            ),
        ];

        return hash('sha256', json_encode($parts, JSON_THROW_ON_ERROR));
    }

    /** @return array<string, mixed> */
    private function buildIndex(Connection $connection, int $projectID): array
    {
        $languages = array_values(array_filter(array_map(
            static fn (array $row): string => trim((string) ($row['languageid'] ?? '')),
            $connection->fetchAllAssociative(
                'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY languageid',
                ['project' => $projectID],
            ),
        )));
        $defaultLanguage = (string) ($connection->fetchOne(
            'SELECT l.languageid FROM ylproject p LEFT JOIN yllanguage l ON l.id = p.DEFAULTLANGUAGE_id WHERE p.id = :project',
            ['project' => $projectID],
        ) ?: ($languages[0] ?? 'de'));
        $objectTitleField = (string) ($connection->fetchOne(
            'SELECT value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key ORDER BY id DESC',
            ['project' => $projectID, 'key' => 'admin.preview.objectTitleField'],
        ) ?: 'dc.title');

        $rows = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT b.id, b.uuid, b.timestamp, b.base,
       g.type AS group_type,
       u.title AS url_title, u.url AS url_value, u.lastaccess AS url_lastaccess,
       lt.title AS lighttable_title, lt.xml AS lighttable_xml,
       oc.OBJECT_id AS object_id, l.VIEW_id AS view_id,
       o.DEFAULTVIEW_id AS default_view_id
FROM ylbase b
LEFT JOIN ylgroup g ON g.id = b.id
LEFT JOIN ylurl u ON u.id = b.id
LEFT JOIN yllighttable lt ON lt.id = b.id
LEFT JOIN ylobjectcontent oc ON oc.id = b.id
LEFT JOIN yllayer l ON l.id = b.id
LEFT JOIN ylobject o ON o.id = b.id
WHERE b.project_id = :project
ORDER BY b.id
SQL,
            ['project' => $projectID],
        );

        $documents = [];
        foreach ($rows as $row) {
            $legacyType = (string) ($row['base'] ?? '');
            if (!isset(self::CLIENT_TYPES[$legacyType])) {
                continue;
            }
            $id = (int) $row['id'];
            $documents[$id] = [
                'id' => $id,
                'uuid' => (string) $row['uuid'],
                'timestamp' => (int) $row['timestamp'],
                'base' => $legacyType,
                'type' => self::CLIENT_TYPES[$legacyType],
                'groupKind' => $row['group_type'] === null ? null : (int) $row['group_type'],
                'direct' => array_filter([
                    'HIBase.title' => $legacyType === 'YLURL' ? ($row['url_title'] ?? '') : ($legacyType === 'YLLightTable' ? ($row['lighttable_title'] ?? '') : null),
                    'HIBase.url' => $legacyType === 'YLURL' ? ($row['url_value'] ?? '') : null,
                    'HIBase.lastaccess' => $legacyType === 'YLURL' ? ($row['url_lastaccess'] ?? '') : null,
                    'HIBase.xml' => $legacyType === 'YLLightTable' ? ($row['lighttable_xml'] ?? '') : null,
                ], static fn (mixed $value): bool => is_string($value) && $value !== ''),
                'metadata' => [],
                'groups' => [],
                'tags' => [],
                'objectID' => $row['object_id'] === null ? null : (int) $row['object_id'],
                'viewID' => $row['view_id'] === null ? null : (int) $row['view_id'],
                'defaultViewID' => $row['default_view_id'] === null ? null : (int) $row['default_view_id'],
                'inheritedTitle' => '',
                'sortTitle' => '',
            ];
        }

        $metadataRows = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT r.OWNER_id AS owner_id, r.language, kv.keyname, kv.value
FROM ylflexmetadatarecord r
INNER JOIN keyvaluepair kv ON kv.PARENT_id = r.id
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project
ORDER BY r.OWNER_id, r.id, kv.id
SQL,
            ['project' => $projectID],
        );
        foreach ($metadataRows as $row) {
            $ownerID = (int) $row['owner_id'];
            if (!isset($documents[$ownerID])) {
                continue;
            }
            $language = trim((string) $row['language']);
            $key = trim((string) $row['keyname']);
            if ($language === '' || $key === '') {
                continue;
            }
            $documents[$ownerID]['metadata'][$language][$key][] = (string) ($row['value'] ?? '');
        }

        $memberships = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT rel.YLGroup_id AS group_id, rel.contents_id, g.type AS group_type
FROM ylgroup_ylbase rel
INNER JOIN ylgroup g ON g.id = rel.YLGroup_id
INNER JOIN ylbase gb ON gb.id = g.id
INNER JOIN ylbase cb ON cb.id = rel.contents_id
WHERE gb.project_id = :project AND cb.project_id = :project
ORDER BY rel.YLGroup_id, rel.contents_id
SQL,
            ['project' => $projectID],
        );
        $trashIDs = [];
        foreach ($documents as $document) {
            if ($document['type'] === 'HIGroup' && $document['groupKind'] === 2) {
                $trashIDs[(int) $document['id']] = true;
            }
        }
        foreach ($memberships as $row) {
            $contentID = (int) $row['contents_id'];
            if (!isset($documents[$contentID])) {
                continue;
            }
            $groupID = (int) $row['group_id'];
            $groupType = (int) $row['group_type'];
            if ($groupType === 3) {
                $documents[$contentID]['tags'][] = $groupID;
            } elseif ($groupType === 2) {
                $trashIDs[$contentID] = true;
            } else {
                $documents[$contentID]['groups'][] = $groupID;
            }
        }

        // Content nested below an object/view in the trash is not openable in
        // the editor and therefore must not surface through research search.
        do {
            $changed = false;
            foreach ($documents as $document) {
                $id = (int) $document['id'];
                if (isset($trashIDs[$id])) {
                    continue;
                }
                $parentID = $document['viewID'] ?? $document['objectID'] ?? null;
                if ($parentID !== null && isset($trashIDs[(int) $parentID])) {
                    $trashIDs[$id] = true;
                    $changed = true;
                }
            }
        } while ($changed);

        foreach ($documents as $id => &$document) {
            if (isset($trashIDs[$id])) {
                unset($documents[$id]);
                continue;
            }
            $document['groups'] = array_values(array_unique($document['groups']));
            $document['tags'] = array_values(array_unique($document['tags']));
            $document['sortTitle'] = $this->documentTitle($document, $defaultLanguage, $objectTitleField);
        }
        unset($document);
        foreach ($documents as $id => &$document) {
            if ($document['type'] !== 'HIObject' || $document['sortTitle'] !== '') {
                continue;
            }
            $defaultViewID = $document['defaultViewID'];
            $candidate = $defaultViewID !== null ? ($documents[$defaultViewID] ?? null) : null;
            if (!is_array($candidate) || $candidate['type'] !== 'HIView') {
                $candidate = null;
                foreach ($documents as $possibleContent) {
                    if ((int) ($possibleContent['objectID'] ?? 0) !== $id) {
                        continue;
                    }
                    $candidate = $possibleContent['type'] === 'HIView' ? $possibleContent : null;
                    break;
                }
            }
            if (is_array($candidate) && $candidate['sortTitle'] !== '') {
                // Match legacy quick-info presentation: an untitled object is
                // displayed with the default image-view title (or its first
                // image view). Keep this derived value separate so an explicit
                // HIBase.title field search retains its historic semantics.
                $document['sortTitle'] = $candidate['sortTitle'];
                $document['inheritedTitle'] = $candidate['sortTitle'];
            }
        }
        unset($document);
        foreach ($documents as &$document) {
            if ($document['sortTitle'] === '') {
                $document['sortTitle'] = (string) $document['id'];
            }
        }
        unset($document);

        $timestamp = $this->timestamp();

        return [
            'schemaVersion' => self::SCHEMA_VERSION,
            'projectID' => $projectID,
            'sourceFingerprint' => $this->sourceFingerprint($connection, $projectID),
            'builtAt' => $timestamp,
            'updatedAt' => $timestamp,
            'languages' => $languages,
            'defaultLanguage' => $defaultLanguage,
            'objectTitleField' => $objectTitleField,
            'maintenance' => [
                'mode' => 'rebuild',
                'reloadedDocuments' => count($documents),
                'removedDocuments' => 0,
            ],
            'documents' => array_values($documents),
        ];
    }

    /**
     * @param array<string, mixed> $index
     * @return array{0:array<string, mixed>,1:int,2:int}
     */
    private function synchronizeIndex(Connection $connection, int $projectID, array $index, array $forcedIDs = []): array
    {
        $context = $this->loadProjectContext($connection, $projectID);
        $structureRows = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT b.id, b.timestamp, b.base,
       g.type AS group_type,
       oc.OBJECT_id AS object_id, l.VIEW_id AS view_id,
       o.DEFAULTVIEW_id AS default_view_id
FROM ylbase b
LEFT JOIN ylgroup g ON g.id = b.id
LEFT JOIN ylobjectcontent oc ON oc.id = b.id
LEFT JOIN yllayer l ON l.id = b.id
LEFT JOIN ylobject o ON o.id = b.id
WHERE b.project_id = :project
ORDER BY b.id
SQL,
            ['project' => $projectID],
        );
        $structure = [];
        foreach ($structureRows as $row) {
            $legacyType = (string) ($row['base'] ?? '');
            if (!isset(self::CLIENT_TYPES[$legacyType])) {
                continue;
            }
            $id = (int) $row['id'];
            $structure[$id] = [
                'id' => $id,
                'timestamp' => (int) $row['timestamp'],
                'base' => $legacyType,
                'type' => self::CLIENT_TYPES[$legacyType],
                'groupKind' => $row['group_type'] === null ? null : (int) $row['group_type'],
                'objectID' => $row['object_id'] === null ? null : (int) $row['object_id'],
                'viewID' => $row['view_id'] === null ? null : (int) $row['view_id'],
                'defaultViewID' => $row['default_view_id'] === null ? null : (int) $row['default_view_id'],
                'groups' => [],
                'tags' => [],
            ];
        }

        $trashIDs = [];
        foreach ($structure as $id => $row) {
            if ($row['type'] === 'HIGroup' && $row['groupKind'] === 2) {
                $trashIDs[$id] = true;
            }
        }
        $memberships = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT rel.YLGroup_id AS group_id, rel.contents_id, g.type AS group_type
FROM ylgroup_ylbase rel
INNER JOIN ylgroup g ON g.id = rel.YLGroup_id
INNER JOIN ylbase gb ON gb.id = g.id
INNER JOIN ylbase cb ON cb.id = rel.contents_id
WHERE gb.project_id = :project AND cb.project_id = :project
ORDER BY rel.YLGroup_id, rel.contents_id
SQL,
            ['project' => $projectID],
        );
        foreach ($memberships as $row) {
            $contentID = (int) $row['contents_id'];
            if (!isset($structure[$contentID])) {
                continue;
            }
            $groupID = (int) $row['group_id'];
            $groupType = (int) $row['group_type'];
            if ($groupType === 3) {
                $structure[$contentID]['tags'][] = $groupID;
            } elseif ($groupType === 2) {
                $trashIDs[$contentID] = true;
            } else {
                $structure[$contentID]['groups'][] = $groupID;
            }
        }
        do {
            $changed = false;
            foreach ($structure as $id => $row) {
                if (isset($trashIDs[$id])) {
                    continue;
                }
                $parentID = $row['viewID'] ?? $row['objectID'] ?? null;
                if ($parentID !== null && isset($trashIDs[$parentID])) {
                    $trashIDs[$id] = true;
                    $changed = true;
                }
            }
        } while ($changed);

        $documents = [];
        foreach ($index['documents'] as $document) {
            $documents[(int) $document['id']] = $document;
        }
        $removedDocuments = 0;
        foreach (array_keys($documents) as $id) {
            if (!isset($structure[$id]) || isset($trashIDs[$id])) {
                unset($documents[$id]);
                $removedDocuments++;
            }
        }

        $forcedIDSet = array_fill_keys($forcedIDs, true);
        $reloadIDs = [];
        foreach ($structure as $id => $row) {
            if (isset($trashIDs[$id])) {
                continue;
            }
            $document = $documents[$id] ?? null;
            if (isset($forcedIDSet[$id])
                || !is_array($document)
                || (int) $document['timestamp'] !== $row['timestamp']
                || (string) $document['base'] !== $row['base']
                || ($document['groupKind'] ?? null) !== $row['groupKind']
                || ($document['objectID'] ?? null) !== $row['objectID']
                || ($document['viewID'] ?? null) !== $row['viewID']
                || ($document['defaultViewID'] ?? null) !== $row['defaultViewID']
            ) {
                $reloadIDs[] = $id;
            }
        }
        foreach ($this->loadDocumentsByID($connection, $projectID, $reloadIDs) as $id => $document) {
            $documents[$id] = $document;
        }

        foreach ($documents as $id => &$document) {
            if (!isset($structure[$id])) {
                continue;
            }
            $document['groups'] = array_values(array_unique($structure[$id]['groups']));
            $document['tags'] = array_values(array_unique($structure[$id]['tags']));
        }
        unset($document);
        ksort($documents, SORT_NUMERIC);
        $this->recomputeDocumentTitles($documents, $context['defaultLanguage'], $context['objectTitleField']);

        $index['languages'] = $context['languages'];
        $index['defaultLanguage'] = $context['defaultLanguage'];
        $index['objectTitleField'] = $context['objectTitleField'];
        $index['documents'] = array_values($documents);

        return [$index, count($reloadIDs), $removedDocuments];
    }

    /** @return list<int> */
    private function mutationEntityIDs(mixed $data): array
    {
        $ids = [];
        $collect = function (mixed $value) use (&$collect, &$ids): void {
            if ($value instanceof YLBase) {
                if ($value->getId() > 0) {
                    $ids[$value->getId()] = $value->getId();
                }

                return;
            }
            if (!is_array($value)) {
                return;
            }
            foreach ($value as $key => $nested) {
                if (in_array((string) $key, ['id', 'baseID', 'relatedID'], true) && is_numeric($nested) && (int) $nested > 0) {
                    $ids[(int) $nested] = (int) $nested;
                } elseif (is_array($nested) || $nested instanceof YLBase) {
                    $collect($nested);
                }
            }
        };
        $collect($data);

        return array_values($ids);
    }

    /** @return array{languages:list<string>,defaultLanguage:string,objectTitleField:string} */
    private function loadProjectContext(Connection $connection, int $projectID): array
    {
        $languages = array_values(array_filter(array_map(
            static fn (array $row): string => trim((string) ($row['languageid'] ?? '')),
            $connection->fetchAllAssociative(
                'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY languageid',
                ['project' => $projectID],
            ),
        )));
        $defaultLanguage = (string) ($connection->fetchOne(
            'SELECT l.languageid FROM ylproject p LEFT JOIN yllanguage l ON l.id = p.DEFAULTLANGUAGE_id WHERE p.id = :project',
            ['project' => $projectID],
        ) ?: ($languages[0] ?? 'de'));
        $objectTitleField = (string) ($connection->fetchOne(
            'SELECT value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key ORDER BY id DESC',
            ['project' => $projectID, 'key' => 'admin.preview.objectTitleField'],
        ) ?: 'dc.title');

        return compact('languages', 'defaultLanguage', 'objectTitleField');
    }

    /**
     * @param list<int> $ids
     * @return array<int, array<string, mixed>>
     */
    private function loadDocumentsByID(Connection $connection, int $projectID, array $ids): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids), static fn (int $id): bool => $id > 0)));
        if ($ids === []) {
            return [];
        }
        $rows = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT b.id, b.uuid, b.timestamp, b.base,
       g.type AS group_type,
       u.title AS url_title, u.url AS url_value, u.lastaccess AS url_lastaccess,
       lt.title AS lighttable_title, lt.xml AS lighttable_xml,
       oc.OBJECT_id AS object_id, l.VIEW_id AS view_id,
       o.DEFAULTVIEW_id AS default_view_id
FROM ylbase b
LEFT JOIN ylgroup g ON g.id = b.id
LEFT JOIN ylurl u ON u.id = b.id
LEFT JOIN yllighttable lt ON lt.id = b.id
LEFT JOIN ylobjectcontent oc ON oc.id = b.id
LEFT JOIN yllayer l ON l.id = b.id
LEFT JOIN ylobject o ON o.id = b.id
WHERE b.project_id = :project AND b.id IN (:ids)
ORDER BY b.id
SQL,
            ['project' => $projectID, 'ids' => $ids],
            ['ids' => ArrayParameterType::INTEGER],
        );
        $documents = [];
        foreach ($rows as $row) {
            $legacyType = (string) ($row['base'] ?? '');
            if (!isset(self::CLIENT_TYPES[$legacyType])) {
                continue;
            }
            $id = (int) $row['id'];
            $documents[$id] = [
                'id' => $id,
                'uuid' => (string) $row['uuid'],
                'timestamp' => (int) $row['timestamp'],
                'base' => $legacyType,
                'type' => self::CLIENT_TYPES[$legacyType],
                'groupKind' => $row['group_type'] === null ? null : (int) $row['group_type'],
                'direct' => array_filter([
                    'HIBase.title' => $legacyType === 'YLURL' ? ($row['url_title'] ?? '') : ($legacyType === 'YLLightTable' ? ($row['lighttable_title'] ?? '') : null),
                    'HIBase.url' => $legacyType === 'YLURL' ? ($row['url_value'] ?? '') : null,
                    'HIBase.lastaccess' => $legacyType === 'YLURL' ? ($row['url_lastaccess'] ?? '') : null,
                    'HIBase.xml' => $legacyType === 'YLLightTable' ? ($row['lighttable_xml'] ?? '') : null,
                ], static fn (mixed $value): bool => is_string($value) && $value !== ''),
                'metadata' => [],
                'groups' => [],
                'tags' => [],
                'objectID' => $row['object_id'] === null ? null : (int) $row['object_id'],
                'viewID' => $row['view_id'] === null ? null : (int) $row['view_id'],
                'defaultViewID' => $row['default_view_id'] === null ? null : (int) $row['default_view_id'],
                'inheritedTitle' => '',
                'sortTitle' => '',
            ];
        }
        $metadataRows = $connection->fetchAllAssociative(
            <<<'SQL'
SELECT r.OWNER_id AS owner_id, r.language, kv.keyname, kv.value
FROM ylflexmetadatarecord r
INNER JOIN keyvaluepair kv ON kv.PARENT_id = r.id
INNER JOIN ylbase b ON b.id = r.OWNER_id
WHERE b.project_id = :project AND r.OWNER_id IN (:ids)
ORDER BY r.OWNER_id, r.id, kv.id
SQL,
            ['project' => $projectID, 'ids' => $ids],
            ['ids' => ArrayParameterType::INTEGER],
        );
        foreach ($metadataRows as $row) {
            $ownerID = (int) $row['owner_id'];
            $language = trim((string) $row['language']);
            $key = trim((string) $row['keyname']);
            if (!isset($documents[$ownerID]) || $language === '' || $key === '') {
                continue;
            }
            $documents[$ownerID]['metadata'][$language][$key][] = (string) ($row['value'] ?? '');
        }

        return $documents;
    }

    /** @param array<int, array<string, mixed>> $documents */
    private function recomputeDocumentTitles(array &$documents, string $defaultLanguage, string $objectTitleField): void
    {
        foreach ($documents as &$document) {
            $document['inheritedTitle'] = '';
            $document['sortTitle'] = $this->documentTitle($document, $defaultLanguage, $objectTitleField);
        }
        unset($document);
        foreach ($documents as $id => &$document) {
            if ($document['type'] !== 'HIObject' || $document['sortTitle'] !== '') {
                continue;
            }
            $defaultViewID = $document['defaultViewID'];
            $candidate = $defaultViewID !== null ? ($documents[$defaultViewID] ?? null) : null;
            if (!is_array($candidate) || $candidate['type'] !== 'HIView') {
                $candidate = null;
                foreach ($documents as $possibleContent) {
                    if ((int) ($possibleContent['objectID'] ?? 0) === $id && $possibleContent['type'] === 'HIView') {
                        $candidate = $possibleContent;
                        break;
                    }
                }
            }
            if (is_array($candidate) && $candidate['sortTitle'] !== '') {
                $document['sortTitle'] = $candidate['sortTitle'];
                $document['inheritedTitle'] = $candidate['sortTitle'];
            }
        }
        unset($document);
        foreach ($documents as &$document) {
            if ($document['sortTitle'] === '') {
                $document['sortTitle'] = (string) $document['id'];
            }
        }
        unset($document);
    }

    private function timestamp(): string
    {
        return (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format('Y-m-d\\TH:i:s.u\\Z');
    }

    /** @param array<string, mixed> $document */
    private function documentTitle(array $document, string $defaultLanguage, string $objectTitleField): string
    {
        $direct = (string) ($document['direct']['HIBase.title'] ?? '');
        if ($direct !== '') {
            return $this->plainText($direct);
        }
        $metadata = $document['metadata'][$defaultLanguage] ?? reset($document['metadata']) ?: [];
        $keys = $document['type'] === 'HIObject'
            ? [$objectTitleField, 'dc.title', 'HIBase.title']
            : ['HIBase.title', 'dc.title'];
        foreach ($keys as $key) {
            $values = $metadata[$key] ?? [];
            $value = is_array($values) ? (string) (end($values) ?: '') : (string) $values;
            if ($value !== '') {
                return $this->plainText($value);
            }
        }

        return '';
    }

    /** @param array<string, mixed> $criteria @return array<string, mixed> */
    private function normalizeCriteria(array $criteria): array
    {
        $query = trim((string) ($criteria['q'] ?? ''));
        $field = trim((string) ($criteria['field'] ?? ''));
        $language = trim((string) ($criteria['language'] ?? 'all')) ?: 'all';
        if (mb_strlen($query) > 500 || mb_strlen($field) > 200 || mb_strlen($language) > 35) {
            throw new \InvalidArgumentException('Search criteria are too long.');
        }

        $page = max(1, min(1_000_000, (int) ($criteria['page'] ?? 1)));
        $pageSize = max(1, min(self::MAX_PAGE_SIZE, (int) ($criteria['pageSize'] ?? self::DEFAULT_PAGE_SIZE)));
        $types = $this->normalizeStringSelection($criteria['types'] ?? [], array_values(self::CLIENT_TYPES));
        $groups = $this->normalizeIDSelection($criteria['groups'] ?? [], 'groups');
        $tags = $this->normalizeIDSelection($criteria['tags'] ?? [], 'tags');

        return compact('query', 'field', 'language', 'page', 'pageSize', 'types', 'groups', 'tags');
    }

    /** @return list<string> */
    private function normalizeStringSelection(mixed $values, array $allowed): array
    {
        if (!is_array($values) || !array_is_list($values) || count($values) > 50) {
            throw new \InvalidArgumentException('Invalid type filter.');
        }
        $normalized = [];
        foreach ($values as $value) {
            if (!is_string($value) || !in_array(trim($value), $allowed, true)) {
                throw new \InvalidArgumentException('Invalid type filter.');
            }
            $normalized[trim($value)] = trim($value);
        }

        return array_values($normalized);
    }

    /** @return list<int> */
    private function normalizeIDSelection(mixed $values, string $label): array
    {
        if (!is_array($values) || !array_is_list($values) || count($values) > 100) {
            throw new \InvalidArgumentException('Invalid '.$label.' filter.');
        }
        $result = [];
        foreach ($values as $value) {
            if ((is_int($value) || (is_string($value) && ctype_digit($value))) && (int) $value > 0) {
                $result[(int) $value] = (int) $value;
            } else {
                throw new \InvalidArgumentException('Invalid '.$label.' filter.');
            }
        }

        return array_values($result);
    }

    /** @param array<string, mixed> $document @param array<string, mixed> $criteria @return array<string, mixed>|null */
    private function matchDocument(array $document, array $criteria, ?string $languageOverride = null): ?array
    {
        $needle = $this->normalize($criteria['query']);
        $language = $languageOverride ?? $criteria['language'];
        if ($needle === '') {
            return ['score' => 0, 'snippet' => null];
        }

        $candidates = [];
        if ($criteria['field'] !== '') {
            $field = $criteria['field'];
            if (strcasecmp($field, 'id') === 0) {
                $candidates[] = ['field' => 'id', 'language' => null, 'value' => (string) $document['id'], 'weight' => 90];
                $candidates[] = ['field' => 'uuid', 'language' => null, 'value' => (string) $document['uuid'], 'weight' => 85];
            } else {
                foreach ($this->fieldCandidates($document, $field, $language) as $candidate) {
                    $candidates[] = $candidate + ['weight' => str_ends_with(strtolower($field), '.title') ? 70 : 55];
                }
            }
        } else {
            $candidates[] = ['field' => 'id', 'language' => null, 'value' => (string) $document['id'], 'weight' => 100];
            $candidates[] = ['field' => 'uuid', 'language' => null, 'value' => (string) $document['uuid'], 'weight' => 95];
            if ($document['inheritedTitle'] !== '') {
                $candidates[] = ['field' => 'quickInfo.title', 'language' => null, 'value' => $document['inheritedTitle'], 'weight' => 80];
            }
            foreach ($document['direct'] as $field => $value) {
                $candidates[] = ['field' => $field, 'language' => null, 'value' => (string) $value, 'weight' => str_ends_with(strtolower($field), '.title') ? 80 : 55];
            }
            foreach ($document['metadata'] as $metadataLanguage => $values) {
                if ($language !== 'all' && $metadataLanguage !== $language) {
                    continue;
                }
                foreach ($values as $field => $fieldValues) {
                    foreach ((array) $fieldValues as $value) {
                        $candidates[] = ['field' => $field, 'language' => $metadataLanguage, 'value' => (string) $value, 'weight' => str_ends_with(strtolower($field), '.title') ? 75 : 50];
                    }
                }
            }
        }

        $best = null;
        foreach ($candidates as $candidate) {
            $plain = $this->plainText($candidate['value']);
            $haystack = $this->normalize($plain);
            $offset = mb_strpos($haystack, $needle);
            if ($offset === false) {
                continue;
            }
            $score = $candidate['weight'] + ($haystack === $needle ? 30 : ($offset === 0 ? 15 : 0));
            if ($best === null || $score > $best['score']) {
                $best = [
                    'score' => $score,
                    'snippet' => $this->snippet($plain, $needle, (string) $candidate['field'], $candidate['language']),
                ];
            }
        }

        return $best;
    }

    /** @param array<string, mixed> $document @return list<array<string, mixed>> */
    private function fieldCandidates(array $document, string $field, string $language): array
    {
        $normalized = strtolower($field);
        $aliases = match ($normalized) {
            'title', 'ylbase.title' => ['HIBase.title'],
            'url', 'ylbase.url' => ['HIBase.url'],
            'lastaccess', 'ylbase.lastaccess' => ['HIBase.lastaccess'],
            'xml', 'ylbase.xml' => ['HIBase.xml'],
            default => [$field],
        };
        $candidates = [];
        foreach ($aliases as $alias) {
            foreach ($document['direct'] as $directKey => $directValue) {
                if (strcasecmp($directKey, $alias) === 0) {
                    $candidates[] = ['field' => $directKey, 'language' => null, 'value' => (string) $directValue];
                }
            }
            foreach ($document['metadata'] as $metadataLanguage => $values) {
                if ($language !== 'all' && $metadataLanguage !== $language) {
                    continue;
                }
                foreach ($values as $key => $fieldValues) {
                    if (strcasecmp($key, $alias) === 0) {
                        foreach ((array) $fieldValues as $value) {
                            $candidates[] = ['field' => $key, 'language' => $metadataLanguage, 'value' => (string) $value];
                        }
                    }
                }
            }
        }

        return $candidates;
    }

    /** @param array<string, mixed> $document @param array<string, mixed> $criteria */
    private function matchesSelections(array $document, array $criteria, ?string $ignoredFacet = null): bool
    {
        if ($ignoredFacet !== 'types' && $criteria['types'] !== [] && !in_array($document['type'], $criteria['types'], true)) {
            return false;
        }
        if ($ignoredFacet !== 'groups' && $criteria['groups'] !== [] && array_intersect($document['groups'], $criteria['groups']) === []) {
            return false;
        }
        if ($ignoredFacet !== 'tags' && $criteria['tags'] !== [] && array_intersect($document['tags'], $criteria['tags']) === []) {
            return false;
        }

        return true;
    }

    /** @param list<array<string, mixed>> $documents @param array<string, mixed> $criteria @param array<string, mixed> $index @param array<string, true> $queryMatches @return array<string, mixed> */
    private function buildFacets(array $documents, array $criteria, array $index, array $queryMatches): array
    {
        $counts = ['types' => [], 'groups' => [], 'tags' => [], 'languages' => []];
        foreach (['types', 'groups', 'tags'] as $facet) {
            foreach ($documents as $document) {
                if (!isset($queryMatches[(string) $document['id']]) || !$this->matchesSelections($document, $criteria, $facet)) {
                    continue;
                }
                $values = $facet === 'types' ? [$document['type']] : $document[$facet];
                foreach ($values as $value) {
                    $counts[$facet][(string) $value] = ($counts[$facet][(string) $value] ?? 0) + 1;
                }
            }
        }
        foreach ($index['languages'] as $language) {
            $counts['languages'][$language] = 0;
            foreach ($documents as $document) {
                if ($this->matchDocument($document, $criteria, $language) !== null && $this->matchesSelections($document, $criteria)) {
                    $counts['languages'][$language]++;
                }
            }
        }
        foreach (['types', 'groups', 'tags'] as $facet) {
            foreach ($criteria[$facet] as $selected) {
                $counts[$facet][(string) $selected] ??= 0;
            }
        }

        $facetRows = static function (array $values, array $labels = []): array {
            $rows = [];
            foreach ($values as $value => $count) {
                $rows[] = ['value' => ctype_digit((string) $value) ? (int) $value : $value, 'label' => $labels[(string) $value] ?? (string) $value, 'count' => $count];
            }
            usort($rows, static fn (array $a, array $b): int => strnatcasecmp((string) $a['label'], (string) $b['label']));

            return $rows;
        };
        $labels = [];
        foreach ($documents as $document) {
            if ($document['type'] === 'HIGroup') {
                $labels[(string) $document['id']] = $document['groupKind'] === 1
                    ? 'Import'
                    : $document['sortTitle'];
            }
        }

        return [
            'types' => $facetRows($counts['types']),
            'groups' => $facetRows($counts['groups'], $labels),
            'tags' => $facetRows($counts['tags'], $labels),
            'languages' => $facetRows($counts['languages']),
        ];
    }

    /** @return array{field:string,language:?string,before:string,text:string,after:string} */
    private function snippet(string $plain, string $needle, string $field, ?string $language): array
    {
        $offset = mb_stripos($plain, $needle);
        $offset = $offset === false ? 0 : $offset;
        $start = max(0, $offset - 55);
        $matchLength = max(1, mb_strlen($needle));
        $before = mb_substr($plain, $start, $offset - $start);
        $text = mb_substr($plain, $offset, $matchLength);
        $after = mb_substr($plain, $offset + $matchLength, 90);

        return [
            'field' => $field,
            'language' => $language,
            'before' => ($start > 0 ? '…' : '').$before,
            'text' => $text,
            'after' => $after.(mb_strlen($plain) > $offset + $matchLength + 90 ? '…' : ''),
        ];
    }

    private function plainText(?string $value): string
    {
        $value = str_replace('{#}', ' ', (string) $value);
        $plain = html_entity_decode(strip_tags($value), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $plain = preg_replace('/\s+/u', ' ', $plain);

        return trim(is_string($plain) ? $plain : '');
    }

    private function normalize(?string $value): string
    {
        return mb_strtolower($this->plainText($value));
    }

    /** @param mixed $index */
    private function isValidIndex(mixed $index, int $projectID, string $fingerprint): bool
    {
        return $this->isStructurallyValidIndex($index, $projectID)
            && hash_equals($fingerprint, (string) ($index['sourceFingerprint'] ?? ''));
    }

    private function isStructurallyValidIndex(mixed $index, int $projectID): bool
    {
        return is_array($index)
            && ($index['schemaVersion'] ?? null) === self::SCHEMA_VERSION
            && ($index['projectID'] ?? null) === $projectID
            && isset($index['sourceFingerprint'], $index['builtAt'], $index['updatedAt'], $index['languages'], $index['defaultLanguage'], $index['objectTitleField'], $index['documents'])
            && is_string($index['sourceFingerprint'])
            && is_string($index['builtAt'])
            && is_string($index['updatedAt'])
            && is_array($index['languages'])
            && is_string($index['defaultLanguage'])
            && is_string($index['objectTitleField'])
            && is_array($index['documents'])
            && $this->hasValidDocuments($index['documents']);
    }

    /** @param array<mixed> $documents */
    private function hasValidDocuments(array $documents): bool
    {
        foreach ($documents as $document) {
            if (!is_array($document)
                || !isset($document['id'], $document['uuid'], $document['type'], $document['direct'], $document['metadata'], $document['groups'], $document['tags'], $document['inheritedTitle'], $document['sortTitle'])
                || !is_int($document['id'])
                || !is_string($document['uuid'])
                || !in_array($document['type'], self::CLIENT_TYPES, true)
                || !is_array($document['direct'])
                || !is_array($document['metadata'])
                || !is_array($document['groups'])
                || !is_array($document['tags'])
                || !is_string($document['inheritedTitle'])
                || !is_string($document['sortTitle'])
            ) {
                return false;
            }
        }

        return true;
    }

    /** @param array<string, mixed> $index */
    private function writeIndex(int $projectID, array $index): void
    {
        $path = $this->indexPath($projectID);
        $temporary = $path.'.part-'.bin2hex(random_bytes(8));
        $payload = json_encode($index, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (file_put_contents($temporary, $payload, LOCK_EX) === false || !@chmod($temporary, 0600) || !@rename($temporary, $path)) {
            @unlink($temporary);
            throw new \RuntimeException('Could not publish the research-search index.');
        }
    }

    private function ensureDirectory(): void
    {
        $directory = $this->indexDirectory();
        if (!is_dir($directory) && !@mkdir($directory, 0750, true) && !is_dir($directory)) {
            throw new \RuntimeException('Could not create the research-search index directory.');
        }
    }

    private function indexDirectory(): string
    {
        if (trim($this->configuredDirectory) !== '') {
            return rtrim($this->configuredDirectory, DIRECTORY_SEPARATOR);
        }

        return rtrim($this->projectDir, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR.'var'.DIRECTORY_SEPARATOR.'research-search';
    }

    private function indexPath(int $projectID): string
    {
        return $this->indexDirectory().DIRECTORY_SEPARATOR.'project-'.$projectID.'.json';
    }

    private function lockPath(int $projectID): string
    {
        return $this->indexDirectory().DIRECTORY_SEPARATOR.'project-'.$projectID.'.lock';
    }
}
