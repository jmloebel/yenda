<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Result;

/** Scalar, project-scoped reads for the private live Layer projection. */
final class IiifLiveAnnotationReadModel
{
    public const PAGE_MAX_QUERY_COUNT = 16;
    public const AVAILABILITY_MAX_QUERY_COUNT = 2;

    private int $lastQueryCount = 0;

    public function __construct(private readonly Connection $connection)
    {
    }

    /**
     * @param list<int> $viewIds
     * @return array{layers:list<array<string,mixed>>,uuidCounts:array<string,int>}
     */
    public function availabilitySnapshot(int $projectId, array $viewIds): array
    {
        $this->lastQueryCount = 0;
        $viewIds = array_values(array_unique(array_filter($viewIds, static fn (int $id): bool => $id > 0)));
        if ($viewIds === []) {
            return ['layers' => [], 'uuidCounts' => []];
        }
        $layers = $this->query(
            <<<'SQL'
SELECT layer_base.id, layer_base.uuid, layer_base.project_id, layer.VIEW_id AS view_id,
       layer.polygons, view.width, view.height
FROM yllayer layer
INNER JOIN ylbase layer_base ON layer_base.id = layer.id
INNER JOIN ylview view ON view.id = layer.VIEW_id
WHERE layer.VIEW_id IN (:views)
  AND layer_base.project_id = :project
  AND NOT EXISTS (
      SELECT 1
      FROM ylgroup_ylbase trash_membership
      INNER JOIN ylgroup trash_group ON trash_group.id = trash_membership.YLGroup_id
      INNER JOIN ylbase trash_base ON trash_base.id = trash_group.id
      WHERE trash_membership.contents_id = layer.id
        AND trash_group.type = :trash_type
        AND trash_base.project_id = :project
  )
ORDER BY layer_base.id
SQL,
            ['views' => $viewIds, 'project' => $projectId, 'trash_type' => 2],
            ['views' => ArrayParameterType::INTEGER],
        )->fetchAllAssociative();

        return [
            'layers' => $layers,
            'uuidCounts' => $this->uuidCounts($projectId, 'YLLayer', $this->uuids($layers)),
        ];
    }

    /** @return array<string,mixed>|null */
    public function snapshotForView(int $projectId, string $viewUuid): ?array
    {
        $this->lastQueryCount = 0;
        $context = $this->loadContext($projectId);
        if ($context === null) {
            return null;
        }
        $matches = $this->query(
            $this->viewSql().' WHERE view_base.project_id = :project AND LOWER(view_base.uuid) = :uuid ORDER BY view_base.id',
            ['project' => $projectId, 'uuid' => strtolower($viewUuid)],
        )->fetchAllAssociative();
        if (count($matches) !== 1 || !is_numeric($matches[0]['id'] ?? null)) {
            return ['context' => $context, 'viewMatches' => $matches, 'layerMatches' => []];
        }

        return $this->loadViewProjection($projectId, $context, $matches, []);
    }

    /** @return array<string,mixed>|null */
    public function snapshotForLayer(int $projectId, string $layerUuid): ?array
    {
        $this->lastQueryCount = 0;
        $context = $this->loadContext($projectId);
        if ($context === null) {
            return null;
        }
        $layerMatches = $this->query(
            <<<'SQL'
SELECT layer_base.id, layer_base.uuid, layer_base.project_id, layer.VIEW_id AS view_id
FROM ylbase layer_base
INNER JOIN yllayer layer ON layer.id = layer_base.id
WHERE layer_base.project_id = :project AND LOWER(layer_base.uuid) = :uuid
ORDER BY layer_base.id
SQL,
            ['project' => $projectId, 'uuid' => strtolower($layerUuid)],
        )->fetchAllAssociative();
        if (count($layerMatches) !== 1 || !is_numeric($layerMatches[0]['view_id'] ?? null)) {
            return ['context' => $context, 'viewMatches' => [], 'layerMatches' => $layerMatches];
        }
        $viewMatches = $this->query(
            $this->viewSql().' WHERE view_base.id = :view ORDER BY view_base.id',
            ['view' => (int) $layerMatches[0]['view_id']],
        )->fetchAllAssociative();

        return $this->loadViewProjection($projectId, $context, $viewMatches, $layerMatches);
    }

    public function lastQueryCount(): int
    {
        return $this->lastQueryCount;
    }

    /** @return array<string,mixed>|null */
    private function loadContext(int $projectId): ?array
    {
        $project = $this->query(
            <<<'SQL'
SELECT project_row.id, default_language.languageid AS default_language,
       template_order.value AS template_sortorder
FROM ylproject project_row
LEFT JOIN yllanguage default_language ON default_language.id = project_row.DEFAULTLANGUAGE_id
LEFT JOIN ylpreference template_order
       ON template_order.PROJECT_id = project_row.id AND template_order.keyname = :preference
WHERE project_row.id = :project
ORDER BY template_order.id DESC
SQL,
            ['project' => $projectId, 'preference' => 'templateSortOrder'],
        )->fetchAssociative();
        if ($project === false) {
            return null;
        }
        $languages = array_values(array_map(
            static fn (mixed $language): string => trim((string) $language),
            $this->query(
                'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY id',
                ['project' => $projectId],
            )->fetchFirstColumn(),
        ));
        $languages = array_values(array_filter(array_unique($languages), static fn (string $language): bool => $language !== ''));
        $defaultLanguage = trim((string) ($project['default_language'] ?? ''));
        if ($defaultLanguage === '') {
            $defaultLanguage = $languages[0] ?? '';
        }

        $templateRows = $this->query(
            <<<'SQL'
SELECT template.id AS template_id, template.namespaceprefix, template.sortorder AS field_sortorder,
       metadata_set.id AS set_id, metadata_set.tagname, metadata_set.richtext,
       display_name.id AS display_id, display_name.language AS display_language,
       display_name.displayname
FROM ylflexmetadatatemplate template
LEFT JOIN ylflexmetadataset metadata_set ON metadata_set.TEMPLATE_id = template.id
LEFT JOIN ylflexmetadataname display_name ON display_name.SET_id = metadata_set.id
WHERE template.PROJECT_id = :project
ORDER BY template.id, metadata_set.id, display_name.id
SQL,
            ['project' => $projectId],
        )->fetchAllAssociative();

        return [
            'projectId' => $projectId,
            'defaultLanguage' => $defaultLanguage,
            'languages' => $languages,
            'templateSortOrder' => (string) ($project['template_sortorder'] ?? ''),
            'templateRows' => $templateRows,
        ];
    }

    /**
     * @param array<string,mixed> $context
     * @param list<array<string,mixed>> $viewMatches
     * @param list<array<string,mixed>> $layerMatches
     * @return array<string,mixed>
     */
    private function loadViewProjection(int $projectId, array $context, array $viewMatches, array $layerMatches): array
    {
        if (count($viewMatches) !== 1 || !is_numeric($viewMatches[0]['id'] ?? null)) {
            return compact('context', 'viewMatches', 'layerMatches');
        }
        $viewId = (int) $viewMatches[0]['id'];
        $layers = $this->query(
            <<<'SQL'
SELECT layer_base.id, layer_base.uuid, layer_base.project_id, layer.VIEW_id AS view_id,
       layer.polygons, layer.LINK_id AS link_id
FROM yllayer layer
INNER JOIN ylbase layer_base ON layer_base.id = layer.id
WHERE layer.VIEW_id = :view
ORDER BY layer_base.id
SQL,
            ['view' => $viewId],
        )->fetchAllAssociative();
        $layerIds = $this->ids($layers);
        $layerUuidCounts = $this->uuidCounts($projectId, 'YLLayer', $this->uuids($layers));
        $metadata = $this->metadataRows($projectId, $layerIds);
        $tags = $this->tagRows($layerIds);
        $tagIds = [];
        foreach ($tags as $tag) {
            if (is_numeric($tag['tag_id'] ?? null)) {
                $tagIds[] = (int) $tag['tag_id'];
            }
        }
        $tagIds = array_values(array_unique($tagIds));
        $tagUuidCounts = $this->uuidCounts($projectId, 'YLGroup', $this->uuids($tags, 'tag_uuid'));
        $tagTitles = $this->metadataRows($projectId, $tagIds, ['HIBase.title', 'dc.title']);

        $linkIds = [];
        foreach ($layers as $layer) {
            if (is_numeric($layer['link_id'] ?? null) && (int) $layer['link_id'] > 0) {
                $linkIds[] = (int) $layer['link_id'];
            }
        }
        $linkIds = array_values(array_unique($linkIds));
        $destinations = $this->destinationRows($linkIds);
        $destinationUuidCounts = $this->uuidCounts($projectId, null, $this->uuids($destinations));
        $linkedObjectIds = [];
        foreach ($destinations as $destination) {
            if (($destination['base'] ?? null) === 'YLObject' && is_numeric($destination['id'] ?? null)) {
                $linkedObjectIds[] = (int) $destination['id'];
            }
        }
        $linkedObjectIds = array_values(array_unique($linkedObjectIds));
        $linkedObjectViews = $this->linkedObjectViewRows($linkedObjectIds);
        $viewUuids = $this->uuids($viewMatches);
        $viewUuids = array_merge($viewUuids, $this->uuids($linkedObjectViews, 'view_uuid'));
        foreach ($destinations as $destination) {
            if (($destination['base'] ?? null) === 'YLView') {
                $viewUuids[] = trim((string) ($destination['uuid'] ?? ''));
            }
            if (($destination['base'] ?? null) === 'YLLayer') {
                $viewUuids[] = trim((string) ($destination['layer_view_uuid'] ?? ''));
            }
        }
        $linkedViewUuidCounts = $this->uuidCounts($projectId, 'YLView', $viewUuids);
        $objectUuids = $this->uuids($viewMatches, 'object_uuid');
        $objectUuids = array_merge($objectUuids, $this->uuids($linkedObjectViews, 'object_uuid'));
        foreach ($destinations as $destination) {
            if (($destination['base'] ?? null) === 'YLView') {
                $objectUuids[] = trim((string) ($destination['view_object_uuid'] ?? ''));
            }
            if (($destination['base'] ?? null) === 'YLLayer') {
                $objectUuids[] = trim((string) ($destination['layer_object_uuid'] ?? ''));
            }
        }
        $objectUuidCounts = $this->uuidCounts($projectId, 'YLObject', $objectUuids);
        $trashIds = $this->trashIds($projectId);

        return compact(
            'context',
            'viewMatches',
            'layerMatches',
            'layers',
            'layerUuidCounts',
            'metadata',
            'tags',
            'tagUuidCounts',
            'tagTitles',
            'destinations',
            'destinationUuidCounts',
            'linkedObjectViews',
            'linkedViewUuidCounts',
            'objectUuidCounts',
            'trashIds',
        );
    }

    private function viewSql(): string
    {
        return <<<'SQL'
SELECT view_base.id, view_base.uuid, view_base.project_id AS view_project_id,
       view.width, view.height, view.hash, view.filename, view.sortorder,
       content.OBJECT_id AS object_id, object_row.id AS valid_object_id,
       object_base.uuid AS object_uuid, object_base.project_id AS object_project_id
FROM ylbase view_base
INNER JOIN ylview view ON view.id = view_base.id
INNER JOIN ylobjectcontent content ON content.id = view.id
LEFT JOIN ylbase object_base ON object_base.id = content.OBJECT_id
LEFT JOIN ylobject object_row ON object_row.id = content.OBJECT_id
SQL;
    }

    /** @param list<int> $ownerIds @param list<string>|null $keys @return list<array<string,mixed>> */
    private function metadataRows(int $projectId, array $ownerIds, ?array $keys = null): array
    {
        if ($ownerIds === []) {
            return [];
        }
        $parameters = ['project' => $projectId, 'owners' => $ownerIds];
        $types = ['owners' => ArrayParameterType::INTEGER];
        $sql = <<<'SQL'
SELECT record.id AS record_id, record.OWNER_id AS owner_id, record.language,
       entry.id AS entry_id, entry.keyname, entry.value
FROM ylflexmetadatarecord record
INNER JOIN ylbase owner ON owner.id = record.OWNER_id
INNER JOIN keyvaluepair entry ON entry.PARENT_id = record.id
WHERE owner.project_id = :project AND record.OWNER_id IN (:owners)
SQL;
        if ($keys !== null) {
            $sql .= ' AND entry.keyname IN (:keys)';
            $parameters['keys'] = $keys;
            $types['keys'] = ArrayParameterType::STRING;
        }
        $sql .= ' ORDER BY record.OWNER_id, record.id, entry.id';

        return $this->query($sql, $parameters, $types)->fetchAllAssociative();
    }

    /** @param list<int> $layerIds @return list<array<string,mixed>> */
    private function tagRows(array $layerIds): array
    {
        if ($layerIds === []) {
            return [];
        }

        return $this->query(
            <<<'SQL'
SELECT membership.contents_id AS layer_id, tag_base.id AS tag_id,
       tag_base.uuid AS tag_uuid, tag_base.project_id AS tag_project_id,
       tagged_base.project_id AS layer_project_id, tag_group.type AS tag_type
FROM ylgroup_ylbase membership
INNER JOIN ylgroup tag_group ON tag_group.id = membership.YLGroup_id
INNER JOIN ylbase tag_base ON tag_base.id = tag_group.id
INNER JOIN ylbase tagged_base ON tagged_base.id = membership.contents_id
WHERE membership.contents_id IN (:layers) AND tag_group.type = :tag_type
ORDER BY membership.contents_id, tag_base.id
SQL,
            ['layers' => $layerIds, 'tag_type' => 3],
            ['layers' => ArrayParameterType::INTEGER],
        )->fetchAllAssociative();
    }

    /** @param list<int> $ids @return list<array<string,mixed>> */
    private function destinationRows(array $ids): array
    {
        if ($ids === []) {
            return [];
        }

        return $this->query(
            <<<'SQL'
SELECT destination.id, destination.uuid, destination.base, destination.project_id,
       object_row.id AS object_row_id,
       view_row.id AS view_row_id, view_row.width AS view_width, view_row.height AS view_height,
       view_row.hash AS view_hash, view_row.filename AS view_filename,
       view_content.OBJECT_id AS view_object_id, view_object.id AS valid_view_object_id,
       view_object_base.uuid AS view_object_uuid, view_object_base.project_id AS view_object_project_id,
       layer_row.id AS layer_row_id, layer_row.polygons AS layer_polygons,
       layer_row.VIEW_id AS layer_view_id,
       layer_view.width AS layer_view_width, layer_view.height AS layer_view_height,
       layer_view.hash AS layer_view_hash, layer_view.filename AS layer_view_filename,
       layer_view_base.uuid AS layer_view_uuid, layer_view_base.project_id AS layer_view_project_id,
       layer_content.OBJECT_id AS layer_object_id, layer_object.id AS valid_layer_object_id,
       layer_object_base.uuid AS layer_object_uuid, layer_object_base.project_id AS layer_object_project_id
FROM ylbase destination
LEFT JOIN ylobject object_row ON object_row.id = destination.id
LEFT JOIN ylview view_row ON view_row.id = destination.id
LEFT JOIN ylobjectcontent view_content ON view_content.id = view_row.id
LEFT JOIN ylobject view_object ON view_object.id = view_content.OBJECT_id
LEFT JOIN ylbase view_object_base ON view_object_base.id = view_content.OBJECT_id
LEFT JOIN yllayer layer_row ON layer_row.id = destination.id
LEFT JOIN ylview layer_view ON layer_view.id = layer_row.VIEW_id
LEFT JOIN ylbase layer_view_base ON layer_view_base.id = layer_row.VIEW_id
LEFT JOIN ylobjectcontent layer_content ON layer_content.id = layer_view.id
LEFT JOIN ylobject layer_object ON layer_object.id = layer_content.OBJECT_id
LEFT JOIN ylbase layer_object_base ON layer_object_base.id = layer_content.OBJECT_id
WHERE destination.id IN (:ids)
ORDER BY destination.id
SQL,
            ['ids' => $ids],
            ['ids' => ArrayParameterType::INTEGER],
        )->fetchAllAssociative();
    }

    /** @param list<int> $objectIds @return list<array<string,mixed>> */
    private function linkedObjectViewRows(array $objectIds): array
    {
        if ($objectIds === []) {
            return [];
        }

        return $this->query(
            <<<'SQL'
SELECT content.OBJECT_id AS object_id, object_base.uuid AS object_uuid,
       object_base.project_id AS object_project_id,
       object_row.id AS valid_object_id, view_base.id AS view_id,
       view_base.uuid AS view_uuid, view_base.project_id AS view_project_id,
       view.width, view.height, view.hash, view.filename
FROM ylobjectcontent content
INNER JOIN ylbase view_base ON view_base.id = content.id
INNER JOIN ylview view ON view.id = content.id
LEFT JOIN ylbase object_base ON object_base.id = content.OBJECT_id
LEFT JOIN ylobject object_row ON object_row.id = content.OBJECT_id
WHERE content.OBJECT_id IN (:objects)
ORDER BY content.OBJECT_id, view_base.id
SQL,
            ['objects' => $objectIds],
            ['objects' => ArrayParameterType::INTEGER],
        )->fetchAllAssociative();
    }

    /** @return array<int,true> */
    private function trashIds(int $projectId): array
    {
        $ids = [];
        foreach ($this->query(
            <<<'SQL'
SELECT membership.contents_id
FROM ylgroup_ylbase membership
INNER JOIN ylgroup trash_group ON trash_group.id = membership.YLGroup_id
INNER JOIN ylbase trash_base ON trash_base.id = trash_group.id
WHERE trash_base.project_id = :project AND trash_group.type = :type
SQL,
            ['project' => $projectId, 'type' => 2],
        )->fetchFirstColumn() as $id) {
            if (is_numeric($id)) {
                $ids[(int) $id] = true;
            }
        }

        return $ids;
    }

    /** @param list<string> $uuids @return array<string,int> */
    private function uuidCounts(int $projectId, ?string $type, array $uuids): array
    {
        $uuids = array_values(array_unique(array_filter(array_map('strtolower', $uuids))));
        if ($uuids === []) {
            return [];
        }
        $parameters = ['project' => $projectId, 'uuids' => $uuids];
        $types = ['uuids' => ArrayParameterType::STRING];
        $sql = <<<'SQL'
SELECT base.base, LOWER(base.uuid) AS normalized_uuid, COUNT(*) AS amount
FROM ylbase base
WHERE base.project_id = :project AND LOWER(base.uuid) IN (:uuids)
SQL;
        if ($type !== null) {
            $sql .= ' AND base.base = :base_type';
            $parameters['base_type'] = $type;
        } else {
            $sql .= " AND base.base IN ('YLObject', 'YLView', 'YLLayer')";
        }
        $sql .= ' GROUP BY base.base, LOWER(base.uuid)';
        $counts = [];
        foreach ($this->query($sql, $parameters, $types)->fetchAllAssociative() as $row) {
            if (is_string($row['base'] ?? null) && is_string($row['normalized_uuid'] ?? null) && is_numeric($row['amount'] ?? null)) {
                $counts[$row['base'].'|'.strtolower($row['normalized_uuid'])] = (int) $row['amount'];
            }
        }

        return $counts;
    }

    /** @param list<array<string,mixed>> $rows @return list<int> */
    private function ids(array $rows): array
    {
        $ids = [];
        foreach ($rows as $row) {
            if (is_numeric($row['id'] ?? null)) {
                $ids[] = (int) $row['id'];
            }
        }

        return array_values(array_unique($ids));
    }

    /** @param list<array<string,mixed>> $rows @return list<string> */
    private function uuids(array $rows, string $field = 'uuid'): array
    {
        $uuids = [];
        foreach ($rows as $row) {
            $uuid = trim((string) ($row[$field] ?? ''));
            if ($uuid !== '') {
                $uuids[] = $uuid;
            }
        }

        return $uuids;
    }

    /** @param array<string,mixed> $parameters @param array<string,mixed> $types */
    private function query(string $sql, array $parameters = [], array $types = []): Result
    {
        ++$this->lastQueryCount;

        return $this->connection->executeQuery($sql, $parameters, $types);
    }
}
