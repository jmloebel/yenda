<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Platforms\AbstractMySQLPlatform;
use Ramsey\Uuid\Uuid;

/**
 * Builds the bounded, deterministic internal source model inside one database
 * repeatable-read snapshot. It never hydrates the legacy Doctrine graph.
 */
final class PublicationRevisionSourceSnapshotReader
{
    public const MAX_OBJECTS = 20000;
    public const MAX_VIEWS = 100000;
    public const MAX_LAYERS = 250000;
    public const MAX_METADATA_ROWS = 1000000;
    public const MAX_QUERY_COUNT = 24;

    private int $queryCount = 0;

    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftStore $store,
        private readonly PublicationDraftRegistry $drafts,
        private readonly PublicationRightsReviewService $rights,
        private readonly PublicationSourceFingerprint $fingerprint,
    ) {
    }

    /**
     * @return array{model:array<string,mixed>,fingerprint:string,mediaSources:list<array<string,mixed>>,queryCount:int,counts:array<string,int>,incrementalMemory:int}
     */
    public function capture(int $projectId, string $publicationUuid, int $actorUserId, int $expectedDraftVersion): array
    {
        if ($this->connection->isTransactionActive()) {
            throw new \LogicException('Revision source capture requires ownership of its database snapshot transaction.');
        }
        $this->queryCount = 0;
        $memoryBefore = memory_get_usage(true);
        if ($this->connection->getDatabasePlatform() instanceof AbstractMySQLPlatform) {
            $this->connection->executeStatement('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        }
        $this->connection->beginTransaction();
        try {
            $publication = $this->store->publication($publicationUuid, $actorUserId, true);
            if ((int) ($publication['local_project_id'] ?? 0) !== $projectId
                || (int) ($publication['draft_version'] ?? 0) !== $expectedDraftVersion
                || (string) ($publication['lifecycle_state'] ?? '') !== 'ACTIVE') {
                throw PublicationDraftException::conflict();
            }
            $draft = $this->drafts->getPublication($publicationUuid, $actorUserId);
            $rights = $this->rights->getEditorState($publicationUuid, $actorUserId);
            $publicationId = (int) $publication['id'];
            $project = $this->one(
                'SELECT p.id, dl.languageid AS default_language FROM ylproject p LEFT JOIN yllanguage dl ON dl.id = p.DEFAULTLANGUAGE_id WHERE p.id = :project',
                ['project' => $projectId],
            );
            if (!is_array($project)) {
                throw PublicationDraftException::notFound();
            }
            $languages = array_values(array_map(
                static fn (array $row): string => (string) $row['languageid'],
                $this->all('SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY id', ['project' => $projectId]),
            ));
            $projectMetadata = array_map(
                static fn (array $row): array => ['language' => (string) $row['languageid'], 'title' => (string) $row['title']],
                $this->all('SELECT languageid, title FROM ylprojectmetadata WHERE PROJECT_id = :project ORDER BY id', ['project' => $projectId]),
            );
            $preferences = array_map(
                static fn (array $row): array => ['key' => (string) $row['keyname'], 'value' => (string) $row['value']],
                $this->all("SELECT keyname, value FROM ylpreference WHERE PROJECT_id = :project AND keyname IN ('admin.preview.objectTitleField', 'templateSortOrder', 'interoperability.authorityMappings') ORDER BY keyname, id", ['project' => $projectId]),
            );
            $templates = $this->templates($projectId);

            $objectUuids = [];
            $viewUuids = [];
            $layerUuids = [];
            foreach (($draft['selection'] ?? []) as $object) {
                if (!($object['included'] ?? false)) {
                    continue;
                }
                $objectUuids[] = (string) $object['uuid'];
                foreach (($object['views'] ?? []) as $view) {
                    if (!($view['included'] ?? false)) {
                        continue;
                    }
                    $viewUuids[] = (string) $view['uuid'];
                    foreach (($view['layers'] ?? []) as $layer) {
                        if ($layer['included'] ?? false) {
                            $layerUuids[] = (string) $layer['uuid'];
                        }
                    }
                }
            }
            $objectUuids = $this->boundedUuids($objectUuids, self::MAX_OBJECTS, 'publication_revision_object_bound_exceeded');
            $viewUuids = $this->boundedUuids($viewUuids, self::MAX_VIEWS, 'publication_revision_view_bound_exceeded');
            $layerUuids = $this->boundedUuids($layerUuids, self::MAX_LAYERS, 'publication_revision_layer_bound_exceeded');

            $objectRows = $this->selectedObjects($projectId, $objectUuids);
            $contentRows = $this->selectedObjectContents($projectId, $objectUuids);
            $viewRows = $this->selectedViews($projectId, $viewUuids);
            $layerRows = $this->selectedLayers($projectId, $layerUuids);
            $this->requireExactUuids($objectRows, $objectUuids, 'object_uuid_missing_or_ambiguous');
            $this->requireExactUuids($viewRows, $viewUuids, 'view_uuid_missing_or_ambiguous');
            $this->requireExactUuids($layerRows, $layerUuids, 'layer_uuid_missing_or_ambiguous');

            $idToUuid = [];
            foreach ($contentRows as $row) {
                $idToUuid[(int) $row['content_id']] = strtolower((string) $row['content_uuid']);
            }
            foreach ($viewRows as $row) {
                $idToUuid[(int) $row['internal_id']] = strtolower((string) $row['uuid']);
            }
            foreach ($layerRows as $row) {
                $idToUuid[(int) $row['internal_id']] = strtolower((string) $row['uuid']);
            }

            $ownerIds = [];
            $ownerUuidById = [];
            foreach (array_merge($objectRows, $viewRows, $layerRows) as $row) {
                $id = (int) $row['internal_id'];
                $ownerIds[] = $id;
                $ownerUuidById[$id] = strtolower((string) $row['uuid']);
            }
            $metadataRows = $this->metadata($projectId, $ownerIds);
            $metadata = $this->normalizeMetadata($metadataRows, $ownerUuidById);

            $layerIds = array_map(static fn (array $row): int => (int) $row['internal_id'], $layerRows);
            $tagRows = $this->tags($projectId, $layerIds);
            $tagIds = array_values(array_unique(array_map(static fn (array $row): int => (int) $row['tag_id'], $tagRows)));
            $tagUuidById = [];
            foreach ($tagRows as $tag) {
                $tagUuidById[(int) $tag['tag_id']] = strtolower((string) $tag['tag_uuid']);
            }
            $tagMetadata = $this->normalizeMetadata($this->metadata($projectId, $tagIds), $tagUuidById);
            $links = $this->linkDestinations($projectId, $layerRows);

            $objects = [];
            foreach ($objectRows as $row) {
                $uuid = strtolower((string) $row['uuid']);
                $objects[] = [
                    'uuid' => $uuid,
                    'defaultViewUuid' => isset($idToUuid[(int) ($row['default_view_id'] ?? 0)]) ? $idToUuid[(int) $row['default_view_id']] : null,
                    'authoritativeContentOrder' => $this->uuidOrder((string) ($row['sortorder'] ?? ''), $idToUuid, $viewUuids),
                    'metadata' => $metadata[$uuid] ?? [],
                ];
            }
            $views = [];
            $mediaSources = [];
            foreach ($viewRows as $row) {
                $uuid = strtolower((string) $row['uuid']);
                $width = (int) $row['width'];
                $height = (int) $row['height'];
                $views[] = [
                    'uuid' => $uuid,
                    'objectUuid' => strtolower((string) $row['object_uuid']),
                    'filename' => (string) $row['filename'],
                    'repositoryId' => (string) $row['repositoryid'],
                    'mediaIdentity' => (string) $row['hash'],
                    'width' => $width,
                    'height' => $height,
                    'authoritativeLayerOrder' => $this->uuidOrder((string) ($row['sortorder'] ?? ''), $idToUuid, $layerUuids),
                    'metadata' => $metadata[$uuid] ?? [],
                ];
                $mediaSources[] = [
                    'viewUuid' => $uuid,
                    'projectId' => $projectId,
                    'viewId' => (int) $row['internal_id'],
                    'hash' => (string) $row['hash'],
                    'width' => $width,
                    'height' => $height,
                ];
            }
            $layers = [];
            foreach ($layerRows as $row) {
                $uuid = strtolower((string) $row['uuid']);
                $layers[] = [
                    'uuid' => $uuid,
                    'viewUuid' => strtolower((string) $row['view_uuid']),
                    'geometry' => (string) $row['polygons'],
                    'style' => [
                        'red' => (int) $row['red'],
                        'green' => (int) $row['green'],
                        'blue' => (int) $row['blue'],
                        'opacity' => $this->decimal((string) $row['opacity']),
                    ],
                    'link' => $links[$uuid] ?? null,
                    'metadata' => $metadata[$uuid] ?? [],
                    'tags' => $this->layerTags((int) $row['internal_id'], $tagRows, $tagMetadata),
                ];
            }
            $dependencies = [];
            foreach ($this->all(
                'SELECT source_layer_uuid, dependency_kind, target_type, target_uuid, decision FROM '.PublicationDraftRegistrySchema::DEPENDENCY.' WHERE publication_id = :publication ORDER BY decision_key',
                ['publication' => $publicationId],
            ) as $row) {
                $dependencies[] = [
                    'sourceLayerUuid' => $this->store->uuidFromBinary($row['source_layer_uuid']),
                    'kind' => (string) $row['dependency_kind'],
                    'targetType' => (string) $row['target_type'],
                    'targetUuid' => $row['target_uuid'] === null ? null : $this->store->uuidFromBinary($row['target_uuid']),
                    'decision' => (string) $row['decision'],
                ];
            }

            $model = [
                'profile' => PublicationSourceFingerprint::PROFILE,
                'identity' => [
                    'projectUuid' => $this->store->uuidFromBinary($publication['project_uuid']),
                    'publicationUuid' => $publicationUuid,
                    'draftVersion' => $expectedDraftVersion,
                ],
                'project' => [
                    'languages' => $languages,
                    'defaultLanguage' => (string) ($project['default_language'] ?? ($languages[0] ?? '')),
                    'metadata' => $projectMetadata,
                    'projectionPreferences' => $preferences,
                    'metadataTemplates' => $templates,
                ],
                'draft' => [
                    'text' => $draft['text'] ?? [],
                    'selection' => $draft['selection'] ?? [],
                    'dependencies' => $dependencies,
                    'rights' => $rights,
                ],
                'research' => ['objects' => $objects, 'views' => $views, 'layers' => $layers],
            ];
            ++$this->queryCount;
            $versionAtEnd = (int) $this->connection->fetchOne(
                'SELECT draft_version FROM '.PublicationDraftRegistrySchema::DRAFT.' WHERE publication_id = :publication',
                ['publication' => $publicationId],
            );
            if ($this->queryCount > self::MAX_QUERY_COUNT) {
                throw PublicationDraftException::boundExceeded('publication_revision_query_bound_exceeded');
            }
            if ($versionAtEnd !== $expectedDraftVersion) {
                throw PublicationDraftException::conflict();
            }
            $this->connection->commit();

            return [
                'model' => $model,
                'fingerprint' => $this->fingerprint->digest($model),
                'mediaSources' => $mediaSources,
                'queryCount' => $this->queryCount,
                'counts' => ['objects' => count($objects), 'views' => count($views), 'layers' => count($layers)],
                'incrementalMemory' => max(0, memory_get_usage(true) - $memoryBefore),
            ];
        } catch (\Throwable $exception) {
            if ($this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw $exception;
        }
    }

    /** @return list<array<string,mixed>> */
    private function selectedObjects(int $projectId, array $uuids): array
    {
        if ($uuids === []) { return []; }
        return $this->all('SELECT b.id AS internal_id, LOWER(b.uuid) AS uuid, o.DEFAULTVIEW_id AS default_view_id, o.sortorder FROM ylbase b INNER JOIN ylobject o ON o.id = b.id WHERE b.project_id = :project AND LOWER(b.uuid) IN (:uuids) ORDER BY b.uuid, b.id', ['project' => $projectId, 'uuids' => $uuids], ['uuids' => ArrayParameterType::STRING]);
    }

    /** @return list<array<string,mixed>> */
    private function selectedObjectContents(int $projectId, array $uuids): array
    {
        if ($uuids === []) { return []; }
        return $this->all('SELECT ob.uuid AS object_uuid, cb.id AS content_id, cb.uuid AS content_uuid, cb.base AS content_type FROM ylobjectcontent c INNER JOIN ylbase cb ON cb.id = c.id INNER JOIN ylbase ob ON ob.id = c.OBJECT_id WHERE ob.project_id = :project AND LOWER(ob.uuid) IN (:uuids) ORDER BY ob.uuid, cb.id', ['project' => $projectId, 'uuids' => $uuids], ['uuids' => ArrayParameterType::STRING]);
    }

    /** @return list<array<string,mixed>> */
    private function selectedViews(int $projectId, array $uuids): array
    {
        if ($uuids === []) { return []; }
        return $this->all('SELECT vb.id AS internal_id, LOWER(vb.uuid) AS uuid, LOWER(ob.uuid) AS object_uuid, v.width, v.height, v.hash, v.filename, v.repositoryid, v.sortorder FROM ylbase vb INNER JOIN ylview v ON v.id = vb.id INNER JOIN ylobjectcontent c ON c.id = v.id INNER JOIN ylbase ob ON ob.id = c.OBJECT_id WHERE vb.project_id = :project AND ob.project_id = :project AND LOWER(vb.uuid) IN (:uuids) ORDER BY vb.uuid, vb.id', ['project' => $projectId, 'uuids' => $uuids], ['uuids' => ArrayParameterType::STRING]);
    }

    /** @return list<array<string,mixed>> */
    private function selectedLayers(int $projectId, array $uuids): array
    {
        if ($uuids === []) { return []; }
        return $this->all('SELECT lb.id AS internal_id, LOWER(lb.uuid) AS uuid, LOWER(vb.uuid) AS view_uuid, l.VIEW_id AS view_id, l.LINK_id AS link_id, l.polygons, l.red, l.green, l.blue, l.opacity FROM ylbase lb INNER JOIN yllayer l ON l.id = lb.id INNER JOIN ylbase vb ON vb.id = l.VIEW_id WHERE lb.project_id = :project AND vb.project_id = :project AND LOWER(lb.uuid) IN (:uuids) ORDER BY lb.uuid, lb.id', ['project' => $projectId, 'uuids' => $uuids], ['uuids' => ArrayParameterType::STRING]);
    }

    /** @return list<array<string,mixed>> */
    private function metadata(int $projectId, array $ownerIds): array
    {
        if ($ownerIds === []) { return []; }
        $rows = $this->all('SELECT r.OWNER_id AS owner_id, r.id AS record_id, r.language, e.id AS entry_id, e.keyname, e.value FROM ylflexmetadatarecord r INNER JOIN ylbase b ON b.id = r.OWNER_id INNER JOIN keyvaluepair e ON e.PARENT_id = r.id WHERE b.project_id = :project AND r.OWNER_id IN (:owners) ORDER BY r.OWNER_id, r.id, e.id', ['project' => $projectId, 'owners' => $ownerIds], ['owners' => ArrayParameterType::INTEGER]);
        if (count($rows) > self::MAX_METADATA_ROWS) {
            throw PublicationDraftException::boundExceeded('publication_revision_metadata_bound_exceeded');
        }
        return $rows;
    }

    /** @return list<array<string,mixed>> */
    private function tags(int $projectId, array $layerIds): array
    {
        if ($layerIds === []) { return []; }
        return $this->all('SELECT m.contents_id AS layer_id, tb.id AS tag_id, LOWER(tb.uuid) AS tag_uuid FROM ylgroup_ylbase m INNER JOIN ylgroup g ON g.id = m.YLGroup_id INNER JOIN ylbase tb ON tb.id = g.id WHERE tb.project_id = :project AND g.type = 3 AND m.contents_id IN (:layers) ORDER BY m.contents_id, tb.uuid, tb.id', ['project' => $projectId, 'layers' => $layerIds], ['layers' => ArrayParameterType::INTEGER]);
    }

    /** @return array<string,array<string,mixed>> */
    private function linkDestinations(int $projectId, array $layers): array
    {
        $ids = [];
        $sourceByDestination = [];
        foreach ($layers as $layer) {
            $id = (int) ($layer['link_id'] ?? 0);
            if ($id > 0) {
                $ids[] = $id;
                $sourceByDestination[$id][] = strtolower((string) $layer['uuid']);
            }
        }
        if ($ids === []) { return []; }
        $rows = $this->all(
            'SELECT d.id, LOWER(d.uuid) AS uuid, d.base, d.project_id, l.polygons AS layer_polygons, LOWER(lvb.uuid) AS layer_view_uuid, lv.width AS layer_view_width, lv.height AS layer_view_height FROM ylbase d LEFT JOIN yllayer l ON l.id = d.id LEFT JOIN ylview lv ON lv.id = l.VIEW_id LEFT JOIN ylbase lvb ON lvb.id = l.VIEW_id WHERE d.id IN (:ids) ORDER BY d.id',
            ['ids' => array_values(array_unique($ids))],
            ['ids' => ArrayParameterType::INTEGER],
        );
        $result = [];
        foreach ($rows as $row) {
            $destination = [
                'type' => (string) $row['base'],
                'uuid' => strtolower((string) $row['uuid']),
                'sameProject' => (int) $row['project_id'] === $projectId,
            ];
            if ((string) $row['base'] === 'YLLayer') {
                $destination['region'] = [
                    'viewUuid' => strtolower((string) ($row['layer_view_uuid'] ?? '')),
                    'geometry' => (string) ($row['layer_polygons'] ?? ''),
                    'width' => (int) ($row['layer_view_width'] ?? 0),
                    'height' => (int) ($row['layer_view_height'] ?? 0),
                ];
            }
            foreach ($sourceByDestination[(int) $row['id']] ?? [] as $sourceUuid) {
                $result[$sourceUuid] = $destination;
            }
        }
        return $result;
    }

    /** @return list<array<string,mixed>> */
    private function templates(int $projectId): array
    {
        $rows = $this->all('SELECT t.id AS template_id, t.namespaceprefix, t.sortorder, s.id AS set_id, s.tagname, s.richtext, n.language, n.displayname FROM ylflexmetadatatemplate t LEFT JOIN ylflexmetadataset s ON s.TEMPLATE_id = t.id LEFT JOIN ylflexmetadataname n ON n.SET_id = s.id WHERE t.PROJECT_id = :project ORDER BY t.id, s.id, n.id', ['project' => $projectId]);
        $templates = [];
        foreach ($rows as $row) {
            $templateId = (int) $row['template_id'];
            $templates[$templateId] ??= ['id' => $templateId, 'namespacePrefix' => (string) $row['namespaceprefix'], 'fieldOrder' => (string) $row['sortorder'], 'sets' => []];
            if (!is_numeric($row['set_id'] ?? null)) { continue; }
            $setId = (int) $row['set_id'];
            $templates[$templateId]['sets'][$setId] ??= ['id' => $setId, 'tagName' => (string) $row['tagname'], 'richText' => (bool) $row['richtext'], 'displayNames' => []];
            if (is_string($row['language'] ?? null)) {
                $templates[$templateId]['sets'][$setId]['displayNames'][] = ['language' => (string) $row['language'], 'value' => (string) ($row['displayname'] ?? '')];
            }
        }
        foreach ($templates as &$template) { $template['sets'] = array_values($template['sets']); }
        unset($template);
        return array_values($templates);
    }

    /** @return array<string,list<array{language:string,key:string,value:string}>> */
    private function normalizeMetadata(array $rows, array $uuidById): array
    {
        $result = [];
        foreach ($rows as $row) {
            $uuid = $uuidById[(int) $row['owner_id']] ?? null;
            if (!is_string($uuid)) { continue; }
            $result[$uuid][] = [
                'recordId' => (int) $row['record_id'],
                'entryId' => (int) $row['entry_id'],
                'language' => (string) $row['language'],
                'key' => (string) $row['keyname'],
                'value' => (string) $row['value'],
            ];
        }
        return $result;
    }

    /** @return list<array<string,mixed>> */
    private function layerTags(int $layerId, array $rows, array $metadata): array
    {
        $tags = [];
        foreach ($rows as $row) {
            if ((int) $row['layer_id'] !== $layerId) { continue; }
            $uuid = strtolower((string) $row['tag_uuid']);
            $tags[] = ['uuid' => $uuid, 'metadata' => $metadata[$uuid] ?? []];
        }
        return $tags;
    }

    /** @return list<string> */
    private function uuidOrder(string $sortOrder, array $idToUuid, array $allowed): array
    {
        $allowed = array_fill_keys($allowed, true);
        $result = [];
        foreach (explode(',', $sortOrder) as $raw) {
            $raw = trim($raw);
            if (!ctype_digit($raw)) { continue; }
            $uuid = $idToUuid[(int) $raw] ?? null;
            if (is_string($uuid) && isset($allowed[$uuid]) && !in_array($uuid, $result, true)) { $result[] = $uuid; }
        }
        foreach ($allowed as $uuid => $_) { if (!in_array($uuid, $result, true)) { $result[] = $uuid; } }
        return $result;
    }

    private function decimal(string $value): string
    {
        if (!is_numeric($value)) { return '0'; }
        $normalized = rtrim(rtrim(sprintf('%.12F', (float) $value), '0'), '.');
        return $normalized === '-0' || $normalized === '' ? '0' : $normalized;
    }

    /** @return list<string> */
    private function boundedUuids(array $uuids, int $maximum, string $reason): array
    {
        $uuids = array_values(array_unique(array_map('strtolower', $uuids)));
        if (count($uuids) > $maximum) { throw PublicationDraftException::boundExceeded($reason); }
        foreach ($uuids as $uuid) { if (!Uuid::isValid($uuid) || Uuid::fromString($uuid)->toString() !== $uuid) { throw PublicationDraftException::invalid('publication_revision_selection_uuid_invalid'); } }
        return $uuids;
    }

    private function requireExactUuids(array $rows, array $expected, string $reason): void
    {
        $counts = [];
        foreach ($rows as $row) {
            $uuid = strtolower((string) $row['uuid']);
            $counts[$uuid] = ($counts[$uuid] ?? 0) + 1;
        }
        foreach ($expected as $uuid) { if (($counts[$uuid] ?? 0) !== 1) { throw PublicationDraftException::invalid($reason); } }
    }

    /** @param array<string,mixed> $parameters @param array<string,mixed> $types @return list<array<string,mixed>> */
    private function all(string $sql, array $parameters = [], array $types = []): array
    {
        ++$this->queryCount;
        return $this->connection->fetchAllAssociative($sql, $parameters, $types);
    }

    /** @param array<string,mixed> $parameters @return array<string,mixed>|false */
    private function one(string $sql, array $parameters = []): array|false
    {
        ++$this->queryCount;
        return $this->connection->fetchAssociative($sql, $parameters);
    }
}
