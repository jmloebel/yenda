<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Result;
use Ramsey\Uuid\Uuid;

/**
 * Bounded scalar snapshot of mutable authoritative research data. It is an
 * editorial-input view, never an immutable publication snapshot.
 */
final class PublicationDraftSourceReadModel
{
    public const MAX_OBJECTS = 20000;
    public const MAX_VIEWS = 100000;
    public const MAX_LAYERS = 250000;
    public const MAX_GROUPS = 20000;
    public const MAX_MEMBERSHIPS = 500000;
    public const SNAPSHOT_MAX_QUERY_COUNT = 7;

    private int $lastQueryCount = 0;

    public function __construct(
        private readonly Connection $connection,
        private readonly IiifLegacyLayerGeometry $geometry,
        private readonly IiifLiveMediaResolver $mediaResolver,
    ) {
    }

    /** @return array<string,mixed> */
    public function snapshot(int $projectId): array
    {
        $this->lastQueryCount = 0;
        if ($projectId < 1) {
            throw PublicationDraftException::notFound();
        }
        $project = $this->query(
            'SELECT id, DEFAULTLANGUAGE_id AS default_language_id FROM ylproject WHERE id = :project',
            ['project' => $projectId],
        )->fetchAssociative();
        if ($project === false) {
            throw PublicationDraftException::notFound();
        }
        $languages = $this->query(
            'SELECT id, languageid FROM yllanguage WHERE project_id = :project ORDER BY id',
            ['project' => $projectId],
        )->fetchAllAssociative();
        $objects = $this->bounded(
            $this->query(
                'SELECT b.id, b.uuid, b.project_id, o.sortorder FROM ylbase b INNER JOIN ylobject o ON o.id = b.id WHERE b.project_id = :project ORDER BY b.id LIMIT '.(self::MAX_OBJECTS + 1),
                ['project' => $projectId],
            )->fetchAllAssociative(),
            self::MAX_OBJECTS,
            'publication_object_bound_exceeded',
        );
        $views = $this->bounded(
            $this->query(
                'SELECT vb.id, vb.uuid, vb.project_id, c.OBJECT_id AS object_id, ob.uuid AS object_uuid, ob.project_id AS object_project_id, v.width, v.height, v.hash, v.filename, v.sortorder '
                .'FROM ylbase vb INNER JOIN ylview v ON v.id = vb.id INNER JOIN ylobjectcontent c ON c.id = v.id LEFT JOIN ylbase ob ON ob.id = c.OBJECT_id '
                .'WHERE vb.project_id = :project OR ob.project_id = :project ORDER BY vb.id LIMIT '.(self::MAX_VIEWS + 1),
                ['project' => $projectId],
            )->fetchAllAssociative(),
            self::MAX_VIEWS,
            'publication_view_bound_exceeded',
        );
        $layers = $this->bounded(
            $this->query(
                'SELECT lb.id, lb.uuid, lb.project_id, l.VIEW_id AS view_id, l.LINK_id AS link_id, l.polygons, v.width, v.height '
                .'FROM ylbase lb INNER JOIN yllayer l ON l.id = lb.id LEFT JOIN ylview v ON v.id = l.VIEW_id '
                .'WHERE lb.project_id = :project ORDER BY lb.id LIMIT '.(self::MAX_LAYERS + 1),
                ['project' => $projectId],
            )->fetchAllAssociative(),
            self::MAX_LAYERS,
            'publication_layer_bound_exceeded',
        );
        $groups = $this->bounded(
            $this->query(
                'SELECT gb.id, gb.uuid, gb.project_id, g.type, g.sortorder FROM ylbase gb INNER JOIN ylgroup g ON g.id = gb.id WHERE gb.project_id = :project ORDER BY gb.id LIMIT '.(self::MAX_GROUPS + 1),
                ['project' => $projectId],
            )->fetchAllAssociative(),
            self::MAX_GROUPS,
            'publication_group_bound_exceeded',
        );
        $memberships = $this->bounded(
            $this->query(
                'SELECT m.YLGroup_id AS group_id, m.contents_id, cb.uuid AS content_uuid, cb.base AS content_type, cb.project_id AS content_project_id '
                .'FROM ylgroup_ylbase m INNER JOIN ylbase gb ON gb.id = m.YLGroup_id LEFT JOIN ylbase cb ON cb.id = m.contents_id '
                .'WHERE gb.project_id = :project ORDER BY m.YLGroup_id, m.contents_id LIMIT '.(self::MAX_MEMBERSHIPS + 1),
                ['project' => $projectId],
            )->fetchAllAssociative(),
            self::MAX_MEMBERSHIPS,
            'publication_membership_bound_exceeded',
        );

        $languageIds = [];
        $configuredLanguages = [];
        foreach ($languages as $row) {
            $language = trim((string) ($row['languageid'] ?? ''));
            if ($language === '' || isset($languageIds[$language])) {
                throw PublicationDraftException::invalid('project_language_configuration_invalid');
            }
            $languageIds[$language] = (int) ($row['id'] ?? 0);
            $configuredLanguages[] = $language;
        }
        if ($configuredLanguages === []) {
            throw PublicationDraftException::invalid('project_has_no_configured_language');
        }
        $defaultLanguage = $configuredLanguages[0];
        foreach ($languageIds as $language => $id) {
            if ($id === (int) ($project['default_language_id'] ?? 0)) {
                $defaultLanguage = $language;
                break;
            }
        }

        $trashIds = [];
        $groupsById = [];
        foreach ($groups as $group) {
            $groupsById[(int) ($group['id'] ?? 0)] = $group;
        }
        foreach ($memberships as $membership) {
            $group = $groupsById[(int) ($membership['group_id'] ?? 0)] ?? null;
            if (is_array($group) && (int) ($group['type'] ?? -1) === 2 && is_numeric($membership['contents_id'] ?? null)) {
                $trashIds[(int) $membership['contents_id']] = true;
            }
        }

        $objects = $this->indexResearchRows($objects, 'object');
        $views = $this->indexResearchRows($views, 'view');
        $layers = $this->indexResearchRows($layers, 'layer');
        $groups = $this->indexResearchRows($groups, 'group');

        $viewsByObject = [];
        foreach ($views['rows'] as $view) {
            if (is_numeric($view['object_id'] ?? null)) {
                $viewsByObject[(int) $view['object_id']][] = $view;
            }
        }
        $layersByView = [];
        foreach ($layers['rows'] as $layer) {
            if (is_numeric($layer['view_id'] ?? null)) {
                $layersByView[(int) $layer['view_id']][] = $layer;
            }
        }
        $membershipsByGroup = [];
        $tagsByLayer = [];
        foreach ($memberships as $membership) {
            $groupId = (int) ($membership['group_id'] ?? 0);
            $contentId = (int) ($membership['contents_id'] ?? 0);
            $membershipsByGroup[$groupId][] = $membership;
            $group = $groupsById[$groupId] ?? null;
            if (is_array($group) && (int) ($group['type'] ?? -1) === 3 && $contentId > 0) {
                $tagsByLayer[$contentId][] = $group;
            }
        }

        return [
            'projectId' => $projectId,
            'languages' => $configuredLanguages,
            'defaultLanguage' => $defaultLanguage,
            'objects' => $objects,
            'views' => $views,
            'layers' => $layers,
            'groups' => $groups,
            'viewsByObject' => $viewsByObject,
            'layersByView' => $layersByView,
            'membershipsByGroup' => $membershipsByGroup,
            'tagsByLayer' => $tagsByLayer,
            'trashIds' => $trashIds,
        ];
    }

    /** @return array{objects:list<array<string,mixed>>,diagnostics:list<array<string,string>>} */
    public function expansionForObjectUuids(array $snapshot, array $objectUuids): array
    {
        $expanded = [];
        $diagnostics = [];
        foreach ($objectUuids as $rawUuid) {
            $uuid = $this->canonicalInputUuid($rawUuid, 'object_uuid_invalid');
            $matches = $snapshot['objects']['byUuid'][$uuid] ?? [];
            if (count($matches) !== 1) {
                throw PublicationDraftException::invalid('object_uuid_missing_or_ambiguous');
            }
            $object = $matches[0];
            if (isset($snapshot['trashIds'][(int) $object['id']])) {
                throw PublicationDraftException::invalid('trash_object_not_selectable');
            }
            $views = [];
            $eligibleViewCount = 0;
            foreach ($this->sortByLegacyOrder($snapshot['viewsByObject'][(int) $object['id']] ?? [], (string) ($object['sortorder'] ?? '')) as $view) {
                $viewUuid = $this->safeUuid($view['uuid'] ?? null);
                if ($viewUuid === '' || count($snapshot['views']['byUuid'][$viewUuid] ?? []) !== 1) {
                    throw PublicationDraftException::invalid('view_uuid_invalid_or_ambiguous');
                }
                $viewResult = $this->eligibleView($snapshot, $object, $view);
                if (!$viewResult['eligible']) {
                    $diagnostics[] = ['type' => 'VIEW', 'uuid' => $viewUuid, 'reason' => $viewResult['reason']];
                    $views[] = [
                        'uuid' => $viewUuid,
                        'include' => false,
                        'reason' => $viewResult['reason'],
                        'layers' => [],
                    ];
                    continue;
                }
                ++$eligibleViewCount;
                $normalizedLayers = [];
                foreach ($this->sortByLegacyOrder($snapshot['layersByView'][(int) $view['id']] ?? [], (string) ($view['sortorder'] ?? '')) as $layer) {
                    $layerUuid = $this->safeUuid($layer['uuid'] ?? null);
                    if ($layerUuid === '' || count($snapshot['layers']['byUuid'][$layerUuid] ?? []) !== 1) {
                        throw PublicationDraftException::invalid('layer_uuid_invalid_or_ambiguous');
                    }
                    $layerResult = $this->eligibleLayer($snapshot, $view, $layer);
                    $normalizedLayers[] = [
                        'uuid' => $layerUuid,
                        'include' => $layerResult['eligible'],
                        'reason' => $layerResult['eligible'] ? null : $layerResult['reason'],
                    ];
                    if (!$layerResult['eligible']) {
                        $diagnostics[] = ['type' => 'LAYER', 'uuid' => $layerUuid, 'reason' => $layerResult['reason']];
                    }
                }
                $views[] = [
                    'uuid' => $viewUuid,
                    'include' => true,
                    'reason' => null,
                    'layers' => $normalizedLayers,
                ];
            }
            if ($eligibleViewCount === 0) {
                throw PublicationDraftException::invalid('object_has_no_eligible_view');
            }
            $expanded[] = ['uuid' => $uuid, 'views' => $views];
        }

        return ['objects' => $expanded, 'diagnostics' => $diagnostics];
    }

    /** @return list<string> */
    public function regularGroupObjectUuids(array $snapshot, string $groupUuid): array
    {
        $uuid = $this->canonicalInputUuid($groupUuid, 'group_uuid_invalid');
        $matches = $snapshot['groups']['byUuid'][$uuid] ?? [];
        if (count($matches) !== 1 || (int) ($matches[0]['type'] ?? -1) !== 0) {
            throw PublicationDraftException::invalid('group_not_a_regular_seed');
        }
        $group = $matches[0];
        $rows = $this->sortMemberships(
            $snapshot['membershipsByGroup'][(int) $group['id']] ?? [],
            (string) ($group['sortorder'] ?? ''),
        );
        $uuids = [];
        foreach ($rows as $row) {
            if (($row['content_type'] ?? null) !== 'YLObject'
                || (int) ($row['content_project_id'] ?? 0) !== (int) $snapshot['projectId']
                || isset($snapshot['trashIds'][(int) ($row['contents_id'] ?? 0)])) {
                continue;
            }
            $objectUuid = $this->safeUuid($row['content_uuid'] ?? null);
            if ($objectUuid !== '' && !in_array($objectUuid, $uuids, true)) {
                $uuids[] = $objectUuid;
            }
        }

        return $uuids;
    }

    /** @return list<string> */
    public function wholeProjectObjectUuids(array $snapshot): array
    {
        $uuids = [];
        foreach ($snapshot['objects']['rows'] as $object) {
            $uuid = $this->safeUuid($object['uuid'] ?? null);
            if ($uuid === '' || count($snapshot['objects']['byUuid'][$uuid] ?? []) !== 1 || isset($snapshot['trashIds'][(int) $object['id']])) {
                continue;
            }
            try {
                $this->expansionForObjectUuids($snapshot, [$uuid]);
                $uuids[] = $uuid;
            } catch (PublicationDraftException) {
                // Ineligible current rows are not silently selected as public
                // content. Validation exposes already selected rows separately.
            }
        }

        return $uuids;
    }

    public function lastQueryCount(): int
    {
        return $this->lastQueryCount;
    }

    /** @return array{eligible:bool,reason:string} */
    public function eligibleView(array $snapshot, array $object, array $view): array
    {
        $uuid = $this->safeUuid($view['uuid'] ?? null);
        $projectId = (int) $snapshot['projectId'];
        if ($uuid === '' || count($snapshot['views']['byUuid'][$uuid] ?? []) !== 1) {
            return ['eligible' => false, 'reason' => 'view_uuid_invalid_or_ambiguous'];
        }
        if ((int) ($view['project_id'] ?? 0) !== $projectId
            || (int) ($view['object_project_id'] ?? 0) !== $projectId
            || (int) ($view['object_id'] ?? 0) !== (int) ($object['id'] ?? 0)
            || isset($snapshot['trashIds'][(int) ($object['id'] ?? 0)])
            || isset($snapshot['trashIds'][(int) ($view['id'] ?? 0)])) {
            return ['eligible' => false, 'reason' => 'view_relation_unrepresentable'];
        }
        $width = $this->positiveInteger($view['width'] ?? null);
        $height = $this->positiveInteger($view['height'] ?? null);
        $hash = trim((string) ($view['hash'] ?? ''));
        if ($width === null || $height === null) {
            return ['eligible' => false, 'reason' => 'view_dimensions_invalid'];
        }
        if ($hash === '' || $this->mediaResolver->resolve([
            'id' => (int) $view['id'],
            'projectId' => $projectId,
            'hash' => $hash,
            'width' => $width,
            'height' => $height,
        ]) === null) {
            return ['eligible' => false, 'reason' => 'view_media_unavailable'];
        }

        return ['eligible' => true, 'reason' => 'eligible'];
    }

    /** @return array{eligible:bool,reason:string} */
    public function eligibleLayer(array $snapshot, array $view, array $layer): array
    {
        $uuid = $this->safeUuid($layer['uuid'] ?? null);
        if ($uuid === '' || count($snapshot['layers']['byUuid'][$uuid] ?? []) !== 1) {
            return ['eligible' => false, 'reason' => 'layer_uuid_invalid_or_ambiguous'];
        }
        if ((int) ($layer['project_id'] ?? 0) !== (int) $snapshot['projectId']
            || (int) ($layer['view_id'] ?? 0) !== (int) ($view['id'] ?? 0)
            || isset($snapshot['trashIds'][(int) ($layer['id'] ?? 0)])) {
            return ['eligible' => false, 'reason' => 'layer_relation_unrepresentable'];
        }
        $width = $this->positiveInteger($view['width'] ?? null);
        $height = $this->positiveInteger($view['height'] ?? null);
        if ($width === null || $height === null) {
            return ['eligible' => false, 'reason' => 'invalid_canvas_dimensions'];
        }
        $geometry = $this->geometry->project((string) ($layer['polygons'] ?? ''), $width, $height);
        if (!isset($geometry['selector'])) {
            return ['eligible' => false, 'reason' => (string) ($geometry['reason'] ?? 'invalid_geometry')];
        }

        return ['eligible' => true, 'reason' => 'eligible'];
    }

    /** @param list<array<string,mixed>> $rows @return array{rows:list<array<string,mixed>>,byUuid:array<string,list<array<string,mixed>>>} */
    private function indexResearchRows(array $rows, string $type): array
    {
        $byUuid = [];
        foreach ($rows as $row) {
            $uuid = $this->safeUuid($row['uuid'] ?? null);
            if ($uuid !== '') {
                $byUuid[$uuid][] = $row;
            }
        }

        return ['rows' => $rows, 'byUuid' => $byUuid, 'type' => $type];
    }

    /** @param list<array<string,mixed>> $rows @return list<array<string,mixed>> */
    private function sortByLegacyOrder(array $rows, string $sortOrder): array
    {
        $rows = array_values($rows);
        $target = 0;
        foreach (explode(',', $sortOrder) as $rawId) {
            $rawId = trim($rawId);
            if ($rawId === '' || !ctype_digit($rawId) || (int) $rawId < 1) {
                continue;
            }
            foreach ($rows as $index => $row) {
                if ((int) ($row['id'] ?? 0) !== (int) $rawId) {
                    continue;
                }
                if ($index !== $target) {
                    $selected = $rows[$index];
                    array_splice($rows, $index, 1);
                    array_splice($rows, $target, 0, [$selected]);
                }
                ++$target;
                break;
            }
        }

        return $rows;
    }

    /** @param list<array<string,mixed>> $rows @return list<array<string,mixed>> */
    private function sortMemberships(array $rows, string $sortOrder): array
    {
        foreach ($rows as &$row) {
            $row['id'] = (int) ($row['contents_id'] ?? 0);
        }
        unset($row);

        return $this->sortByLegacyOrder($rows, $sortOrder);
    }

    private function canonicalInputUuid(mixed $value, string $reason): string
    {
        if (!is_string($value) || $value !== strtolower($value) || !Uuid::isValid($value) || Uuid::fromString($value)->toString() !== $value) {
            throw PublicationDraftException::invalid($reason);
        }

        return $value;
    }

    private function safeUuid(mixed $value): string
    {
        $value = is_string($value) ? strtolower(trim($value)) : '';
        if ($value === '' || !Uuid::isValid($value)) {
            return '';
        }

        return strtolower(Uuid::fromString($value)->toString());
    }

    private function positiveInteger(mixed $value): ?int
    {
        if (!is_numeric($value)) {
            return null;
        }
        $number = (float) $value;

        return is_finite($number) && $number >= 1 && floor($number) === $number && $number <= PHP_INT_MAX ? (int) $number : null;
    }

    /** @param list<array<string,mixed>> $rows @return list<array<string,mixed>> */
    private function bounded(array $rows, int $maximum, string $reason): array
    {
        if (count($rows) > $maximum) {
            throw PublicationDraftException::boundExceeded($reason);
        }

        return $rows;
    }

    /** @param array<string,mixed> $parameters */
    private function query(string $sql, array $parameters = []): Result
    {
        ++$this->lastQueryCount;

        return $this->connection->executeQuery($sql, $parameters);
    }
}
