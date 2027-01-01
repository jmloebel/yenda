<?php

declare(strict_types=1);

namespace App\Service;

use App\Repository\YendaStorageManager;
use Doctrine\DBAL\ArrayParameterType;
use Doctrine\DBAL\Connection;

/**
 * Bounded, private read model for the T4c2 browser editor.
 *
 * The T4c1 services remain authoritative for every decision and mutation. This
 * class adds only labels, pagination and progressive disclosure from the live
 * legacy source. Numeric research identifiers never leave this boundary.
 */
final class PublicationEditorReadModel
{
    private const MAX_LABEL_ROWS = 500000;
    private const MAX_PAGE_SIZE = 100;
    private const MAX_QUERY_LENGTH = 128;

    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftStore $store,
        private readonly PublicationDraftAuthorization $authorization,
        private readonly PublicationDraftRegistry $registry,
        private readonly PublicationDraftSourceReadModel $source,
        private readonly PublicationDraftValidator $validator,
        private readonly PublicationDependencyAnalyzer $dependencies,
        private readonly PublicationRightsReviewService $rights,
		private readonly YendaStorageManager $storage,
    ) {
    }

	/** Return a trusted local thumbnail path for one eligible Object, or null. */
	public function objectThumbnail(int $projectId, string $publicationUuid, int $actorUserId, string $objectUuid): ?string
	{
		$this->assertPublicationScope($projectId, $publicationUuid, $actorUserId);
		$objectUuid = $this->store->canonicalEntityUuid($objectUuid);
		$objects = $this->connection->fetchFirstColumn(
			'SELECT b.id FROM ylbase b INNER JOIN ylobject o ON o.id = b.id '
			.'WHERE b.project_id = :project AND LOWER(b.uuid) = :uuid '
			.'AND NOT EXISTS (SELECT 1 FROM ylgroup_ylbase membership INNER JOIN ylgroup trash ON trash.id = membership.YLGroup_id '
			.'WHERE membership.contents_id = b.id AND trash.type = 2) LIMIT 2',
			['project' => $projectId, 'uuid' => $objectUuid],
		);
		if (count($objects) !== 1) {
			return null;
		}
		$views = $this->connection->fetchAllAssociative(
			'SELECT vb.id, v.hash FROM ylobjectcontent content '
			.'INNER JOIN ylview v ON v.id = content.id INNER JOIN ylbase vb ON vb.id = v.id '
			.'INNER JOIN ylobject object_row ON object_row.id = content.OBJECT_id '
			.'WHERE content.OBJECT_id = :object AND vb.project_id = :project '
			.'ORDER BY CASE WHEN object_row.DEFAULTVIEW_id = vb.id THEN 0 ELSE 1 END, vb.id LIMIT 20',
			['object' => (int) $objects[0], 'project' => $projectId],
		);
		foreach ($views as $view) {
			$path = $this->storage->resolveExistingThumbnailDerivative(
				$projectId,
				(int) ($view['id'] ?? 0),
				(string) ($view['hash'] ?? ''),
			);
			if ($path !== null) {
				return $path;
			}
		}

		return null;
	}

    /** @return array<string,mixed> */
    public function collection(int $projectId, int $actorUserId, bool $includeDiscarded = false): array
    {
        $items = $this->registry->listPublicationsForProject($projectId, $actorUserId);
        // The editor is deliberately stricter than the T4c1 read boundary.
        $this->assertCanEditProject($projectId, $actorUserId);
        $texts = $this->publicationTexts($projectId);
        $result = [];
        foreach ($items as $item) {
            if (!$includeDiscarded && ($item['lifecycleState'] ?? null) === 'DISCARDED') {
                continue;
            }
            $uuid = (string) $item['publicationUuid'];
            $item['text'] = $texts[$uuid] ?? ['labels' => [], 'summaries' => []];
            $item['editorialState'] = ($item['lifecycleState'] ?? null) === 'DISCARDED'
                ? 'DISCARDED'
                : (($item['text']['labels'] ?? []) === [] ? 'DETAILS_REQUIRED' : 'DRAFT_IN_PROGRESS');
            $result[] = $item;
        }

        return [
            'enabled' => true,
            'projectId' => $projectId,
            'items' => $result,
            'count' => count($result),
            'includeDiscarded' => $includeDiscarded,
            'createsRevision' => false,
            'publishesContent' => false,
        ];
    }

    /** @return array<string,mixed> */
    public function publication(int $projectId, string $publicationUuid, int $actorUserId): array
    {
        $this->assertPublicationScope($projectId, $publicationUuid, $actorUserId);
        $publication = $this->registry->getPublication($publicationUuid, $actorUserId);
        $publication['project'] = $this->projectLanguageContext($projectId);
        $publication['selectionSummary'] = $this->selectionSummary($publication['selection'] ?? []);
        // Selection is available through its paged route. Avoid returning a
        // second unbounded copy from the details route.
        unset($publication['selection']);
        $publication['sourceIsMutable'] = true;
        $publication['requiresT4dRevalidation'] = true;

        return $publication;
    }

    /** @return array<string,mixed> */
    public function selection(
        int $projectId,
        string $publicationUuid,
        int $actorUserId,
        int $page = 1,
        int $pageSize = 40,
        string $query = '',
        ?string $objectUuid = null,
        ?string $viewUuid = null,
        int $layerPage = 1,
        int $layerPageSize = 50,
    ): array {
        $publicationRow = $this->assertPublicationScope($projectId, $publicationUuid, $actorUserId);
        $publication = $this->registry->getPublication($publicationUuid, $actorUserId);
        $snapshot = $this->source->snapshot($projectId);
        $labels = $this->sourceLabels($projectId, $snapshot);
        $uuidLabels = $this->uuidLabelIndex($snapshot, $labels);
        $selection = is_array($publication['selection'] ?? null) ? $publication['selection'] : [];
        $selected = $this->selectionIndex($selection);
        $page = max(1, $page);
        $pageSize = min(self::MAX_PAGE_SIZE, max(1, $pageSize));
        $layerPage = max(1, $layerPage);
        $layerPageSize = min(self::MAX_PAGE_SIZE, max(1, $layerPageSize));
        $query = $this->normalizedQuery($query);

        $catalog = [];
        foreach ($snapshot['objects']['rows'] as $object) {
            $uuid = $this->safeUuid($object['uuid'] ?? null);
            if ($uuid === '' || count($snapshot['objects']['byUuid'][$uuid] ?? []) !== 1 || isset($snapshot['trashIds'][(int) $object['id']])) {
                continue;
            }
            $label = $this->displayLabel($labels[(int) $object['id']] ?? [], $snapshot, 'OBJECT');
            if ($query !== '' && !str_contains(mb_strtolower($label), mb_strtolower($query)) && !str_contains($uuid, strtolower($query))) {
                continue;
            }
            $catalog[] = [
                'uuid' => $uuid,
                'label' => $label,
                'labels' => $labels[(int) $object['id']] ?? [],
                'selected' => isset($selected['objects'][$uuid]),
                'included' => (bool) ($selected['objects'][$uuid]['included'] ?? false),
                'viewCount' => count($snapshot['viewsByObject'][(int) $object['id']] ?? []),
            ];
        }
        usort($catalog, static fn (array $left, array $right): int => strnatcasecmp($left['label'], $right['label']) ?: strcmp($left['uuid'], $right['uuid']));
        $total = count($catalog);
        $offset = ($page - 1) * $pageSize;
        $catalogPage = array_slice($catalog, $offset, $pageSize);

        $groups = [];
        foreach ($snapshot['groups']['rows'] as $group) {
            if ((int) ($group['type'] ?? -1) !== 0) {
                continue;
            }
            $uuid = $this->safeUuid($group['uuid'] ?? null);
            if ($uuid === '' || count($snapshot['groups']['byUuid'][$uuid] ?? []) !== 1) {
                continue;
            }
            $groupObjectUuids = $this->source->regularGroupObjectUuids($snapshot, $uuid);
            $overlapCount = count(array_filter(
                $groupObjectUuids,
                static fn (string $objectUuid): bool => isset($selected['objects'][$objectUuid]),
            ));
            $groups[] = [
                'uuid' => $uuid,
                'label' => $this->displayLabel($labels[(int) $group['id']] ?? [], $snapshot, 'GROUP'),
                'objectCount' => count($groupObjectUuids),
                'overlapCount' => $overlapCount,
                'additionCount' => count($groupObjectUuids) - $overlapCount,
            ];
        }
        usort($groups, static fn (array $left, array $right): int => strnatcasecmp($left['label'], $right['label']) ?: strcmp($left['uuid'], $right['uuid']));

        $focus = null;
        if ($objectUuid !== null) {
            $objectUuid = $this->store->canonicalEntityUuid($objectUuid);
            $focus = $this->focusedObject($snapshot, $labels, $selected, $objectUuid, $viewUuid, $layerPage, $layerPageSize);
        }
        $orderedObjects = [];
        foreach ($selection as $object) {
            $uuid = (string) ($object['uuid'] ?? '');
            $orderedObjects[] = [
                'uuid' => $uuid,
                'label' => $uuidLabels[$uuid] ?? $this->fallbackLabel('OBJECT'),
                'position' => (int) ($object['position'] ?? 0),
                'included' => (bool) ($object['included'] ?? false),
                'reason' => $object['reason'] ?? null,
                'viewCount' => count($object['views'] ?? []),
            ];
        }

        return [
            'publicationUuid' => $publicationUuid,
            'draftVersion' => (int) $publicationRow['draft_version'],
            'project' => $this->projectLanguageContext($projectId),
            'summary' => $this->selectionSummary($selection),
            'objects' => [
                'page' => $page,
                'pageSize' => $pageSize,
                'total' => $total,
                'hasMore' => $offset + count($catalogPage) < $total,
                'query' => $query,
                'items' => $catalogPage,
            ],
            'groups' => $groups,
            'orderedObjects' => $orderedObjects,
            'eligibleObjectCount' => count($this->source->wholeProjectObjectUuids($snapshot)),
            'focus' => $focus,
            'progressiveDisclosure' => true,
        ];
    }

    /** @param array<string,mixed> $state @return array<string,mixed> */
    public function enrichRights(int $projectId, array $state): array
    {
        $snapshot = $this->source->snapshot($projectId);
        $labels = $this->sourceLabels($projectId, $snapshot);
        $uuidLabels = $this->uuidLabelIndex($snapshot, $labels);
        foreach ($state['review']['views'] ?? [] as $key => $view) {
            $view['viewLabel'] = $uuidLabels[(string) ($view['viewUuid'] ?? '')] ?? $this->fallbackLabel('VIEW');
            $view['objectLabel'] = $uuidLabels[(string) ($view['objectUuid'] ?? '')] ?? $this->fallbackLabel('OBJECT');
            $state['review']['views'][$key] = $view;
        }
        foreach ($state['scopes'] ?? [] as $key => $scope) {
            if (($scope['scopeType'] ?? null) === 'PUBLICATION') {
                $state['scopes'][$key]['label'] = 'Publication default';
                continue;
            }
            $scope['label'] = $uuidLabels[(string) ($scope['scopeUuid'] ?? '')]
                ?? $this->fallbackLabel((string) ($scope['scopeType'] ?? 'ENTITY'));
            $state['scopes'][$key] = $scope;
        }

        return $state;
    }

    /** @param array<string,mixed> $analysis @return array<string,mixed> */
    public function enrichDependencies(int $projectId, array $analysis): array
    {
        $snapshot = $this->source->snapshot($projectId);
        $labels = $this->sourceLabels($projectId, $snapshot);
        $uuidLabels = $this->uuidLabelIndex($snapshot, $labels);
        foreach ($analysis['dependencies'] ?? [] as $key => $dependency) {
            $source = (string) ($dependency['sourceLayerUuid'] ?? '');
            $target = (string) ($dependency['targetUuid'] ?? '');
            $dependency['sourceLabel'] = $uuidLabels[$source] ?? 'Untitled layer';
            $dependency['targetLabel'] = $target === '' ? null : ($uuidLabels[$target] ?? $this->fallbackLabel((string) ($dependency['targetType'] ?? 'ENTITY')));
            $analysis['dependencies'][$key] = $dependency;
        }

        return $analysis;
    }

    /** @param array<string,mixed> $preview @return array<string,mixed> */
    public function enrichDependencyAdditionPreview(int $projectId, array $preview): array
    {
        $snapshot = $this->source->snapshot($projectId);
        $labels = $this->sourceLabels($projectId, $snapshot);
        $uuidLabels = $this->uuidLabelIndex($snapshot, $labels);
        $addition = is_array($preview['addition'] ?? null) ? $preview['addition'] : [];
        $described = [];
        $objectUuid = $this->safeUuid($addition['objectUuid'] ?? null);
        if ($objectUuid !== '') {
            $described[] = ['type' => 'OBJECT', 'uuid' => $objectUuid, 'label' => $uuidLabels[$objectUuid] ?? $this->fallbackLabel('OBJECT')];
        }
        $viewUuids = array_values(array_unique(array_filter(array_merge(
            is_array($addition['paintingViewUuids'] ?? null) ? $addition['paintingViewUuids'] : [],
            [is_string($addition['requiredViewUuid'] ?? null) ? $addition['requiredViewUuid'] : null],
        ), 'is_string')));
        foreach ($viewUuids as $viewUuid) {
            $viewUuid = $this->safeUuid($viewUuid);
            if ($viewUuid !== '') {
                $described[] = ['type' => 'VIEW', 'uuid' => $viewUuid, 'label' => $uuidLabels[$viewUuid] ?? $this->fallbackLabel('VIEW')];
            }
        }
        $layerUuid = $this->safeUuid($addition['requiredLayerUuid'] ?? null);
        if ($layerUuid !== '') {
            $described[] = ['type' => 'LAYER', 'uuid' => $layerUuid, 'label' => $uuidLabels[$layerUuid] ?? $this->fallbackLabel('LAYER')];
        }
        $preview['describedAddition'] = $described;

        return $preview;
    }

    /** @param array<string,mixed> $preview @return array<string,mixed> */
    public function enrichReseedPreview(int $projectId, array $preview): array
    {
        $snapshot = $this->source->snapshot($projectId);
        $labels = $this->sourceLabels($projectId, $snapshot);
        $uuidLabels = $this->uuidLabelIndex($snapshot, $labels);
        foreach (['add', 'remove'] as $direction) {
            foreach (['objects' => 'OBJECT', 'views' => 'VIEW', 'layers' => 'LAYER'] as $bucket => $type) {
                $preview['describedDiff'][$direction][$bucket] = array_map(
                    fn (string $uuid): array => ['uuid' => $uuid, 'label' => $uuidLabels[$uuid] ?? $this->fallbackLabel($type)],
                    $preview['diff'][$direction][$bucket] ?? [],
                );
            }
        }

        return $preview;
    }

    /** @return array<string,mixed> */
    public function review(int $projectId, string $publicationUuid, int $actorUserId): array
    {
        $this->assertPublicationScope($projectId, $publicationUuid, $actorUserId);
        $validation = $this->validator->validateDraft($publicationUuid, $actorUserId);
        $validation['publication'] = $this->publication($projectId, $publicationUuid, $actorUserId);
        $validation['dependencies'] = $this->enrichDependencies(
            $projectId,
            $this->dependencies->analyzeDependencies($publicationUuid, $actorUserId),
        );
        $validation['rights'] = $this->rights->getDraftReviewSummary($publicationUuid, $actorUserId);
        $validation['nextAction'] = $validation['readyForCandidate'] ? 'READY_TO_BUILD_CANDIDATE' : 'CONTINUE_REVIEW';

        return $validation;
    }

    /** @return array<string,mixed> */
    public function assertPublicationScope(int $projectId, string $publicationUuid, int $actorUserId): array
    {
        $this->store->assertAvailable();
        $row = $this->store->load($publicationUuid, false);
        if ((int) ($row['local_project_id'] ?? 0) !== $projectId) {
            throw PublicationDraftException::notFound();
        }
        // This second lookup deliberately executes the existing service-layer
        // Admin/Sysop check after the privacy-preserving path-scope check.
        return $this->store->publication($publicationUuid, $actorUserId, true);
    }

    public function assertCanEditProject(int $projectId, int $actorUserId): void
    {
        if (!$this->connection->fetchOne('SELECT id FROM ylproject WHERE id = :project', ['project' => $projectId])) {
            throw PublicationDraftException::notFound();
        }
        $this->authorization->assertCanEdit($projectId, $actorUserId);
    }

    /** @return array<string,array{labels:array<string,string>,summaries:array<string,string>}> */
    private function publicationTexts(int $projectId): array
    {
        $rows = $this->connection->fetchAllAssociative(
            'SELECT p.publication_uuid, t.field_kind, t.language, t.value FROM '.PublicationDraftRegistrySchema::PUBLICATION.' p '
            .'INNER JOIN '.ProjectIdentityRegistrySchema::TABLE.' i ON i.id = p.project_identity_id '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::TEXT.' t ON t.publication_id = p.id '
            .'WHERE i.local_project_id = :project ORDER BY p.id, t.id',
            ['project' => $projectId],
        );
        $result = [];
        foreach ($rows as $row) {
            $uuid = $this->store->uuidFromBinary($row['publication_uuid']);
            $result[$uuid] ??= ['labels' => [], 'summaries' => []];
            if (!is_string($row['language'] ?? null)) {
                continue;
            }
            $bucket = ($row['field_kind'] ?? null) === 'LABEL' ? 'labels' : 'summaries';
            $result[$uuid][$bucket][(string) $row['language']] = (string) ($row['value'] ?? '');
        }

        return $result;
    }

    /** @return array{languages:list<string>,defaultLanguage:string} */
    private function projectLanguageContext(int $projectId): array
    {
        $rows = $this->connection->fetchAllAssociative(
            'SELECT l.id, l.languageid, p.DEFAULTLANGUAGE_id AS default_id FROM yllanguage l INNER JOIN ylproject p ON p.id = l.project_id WHERE l.project_id = :project ORDER BY l.id',
            ['project' => $projectId],
        );
        $languages = [];
        $default = '';
        foreach ($rows as $row) {
            $language = trim((string) ($row['languageid'] ?? ''));
            if ($language === '' || in_array($language, $languages, true)) {
                throw PublicationDraftException::invalid('project_language_configuration_invalid');
            }
            $languages[] = $language;
            if ((int) ($row['id'] ?? 0) === (int) ($row['default_id'] ?? 0)) {
                $default = $language;
            }
        }
        if ($languages === []) {
            throw PublicationDraftException::invalid('project_has_no_configured_language');
        }

        return ['languages' => $languages, 'defaultLanguage' => $default !== '' ? $default : $languages[0]];
    }

    /** @return array<int,array<string,string>> */
    private function sourceLabels(int $projectId, array $snapshot): array
    {
        $objectTitleField = trim((string) $this->connection->fetchOne(
            'SELECT value FROM ylpreference WHERE PROJECT_id = :project AND keyname = :key ORDER BY id DESC LIMIT 1',
            ['project' => $projectId, 'key' => 'admin.preview.objectTitleField'],
        ));
        $keys = array_values(array_unique(array_filter([$objectTitleField, 'HIBase.title', 'dc.title'])));
        $rows = $this->connection->fetchAllAssociative(
            'SELECT r.OWNER_id AS owner_id, r.language, kv.keyname, kv.value FROM ylflexmetadatarecord r '
            .'INNER JOIN ylbase b ON b.id = r.OWNER_id INNER JOIN keyvaluepair kv ON kv.PARENT_id = r.id '
            .'WHERE b.project_id = :project AND kv.keyname IN (:keys) ORDER BY r.OWNER_id, r.id, kv.id LIMIT '.(self::MAX_LABEL_ROWS + 1),
            ['project' => $projectId, 'keys' => $keys],
            ['keys' => ArrayParameterType::STRING],
        );
        if (count($rows) > self::MAX_LABEL_ROWS) {
            throw PublicationDraftException::boundExceeded('publication_editor_label_bound_exceeded');
        }
        $labelsByKey = [];
        foreach ($rows as $row) {
            if (!is_numeric($row['owner_id'] ?? null) || !is_string($row['language'] ?? null)) {
                continue;
            }
            $owner = (int) $row['owner_id'];
            $language = trim((string) $row['language']);
            $value = $this->plainText((string) ($row['value'] ?? ''));
            $key = (string) ($row['keyname'] ?? '');
            if ($language !== '' && $value !== '' && $key !== '' && !isset($labelsByKey[$owner][$language][$key])) {
                $labelsByKey[$owner][$language][$key] = $value;
            }
        }

        $labels = [];
        foreach ($labelsByKey as $owner => $languageValues) {
            foreach ($languageValues as $language => $valuesByKey) {
                foreach ($keys as $preferredKey) {
                    if (isset($valuesByKey[$preferredKey])) {
                        $labels[$owner][$language] = $valuesByKey[$preferredKey];
                        break;
                    }
                }
            }
        }

        return $labels;
    }

    /** @return array<string,string> */
    private function uuidLabelIndex(array $snapshot, array $labels): array
    {
        $result = [];
        foreach (['objects' => 'OBJECT', 'views' => 'VIEW', 'layers' => 'LAYER', 'groups' => 'GROUP'] as $bucket => $type) {
            foreach ($snapshot[$bucket]['rows'] as $row) {
                $uuid = $this->safeUuid($row['uuid'] ?? null);
                if ($uuid !== '') {
                    $result[$uuid] = $this->displayLabel($labels[(int) ($row['id'] ?? 0)] ?? [], $snapshot, $type);
                }
            }
        }

        return $result;
    }

    /** @return array<string,array<string,mixed>> */
    private function selectionIndex(array $selection): array
    {
        $result = ['objects' => [], 'views' => [], 'layers' => []];
        foreach ($selection as $object) {
            $result['objects'][(string) $object['uuid']] = $object;
            foreach ($object['views'] ?? [] as $view) {
                $result['views'][(string) $view['uuid']] = $view + ['objectUuid' => (string) $object['uuid']];
                foreach ($view['layers'] ?? [] as $layer) {
                    $result['layers'][(string) $layer['uuid']] = $layer + ['viewUuid' => (string) $view['uuid'], 'objectUuid' => (string) $object['uuid']];
                }
            }
        }

        return $result;
    }

    /** @return array<string,int> */
    private function selectionSummary(array $selection): array
    {
        $summary = ['objects' => 0, 'includedObjects' => 0, 'views' => 0, 'includedViews' => 0, 'layers' => 0, 'includedLayers' => 0];
        foreach ($selection as $object) {
            ++$summary['objects'];
            if ($object['included'] ?? false) {
                ++$summary['includedObjects'];
            }
            foreach ($object['views'] ?? [] as $view) {
                ++$summary['views'];
                if (($object['included'] ?? false) && ($view['included'] ?? false)) {
                    ++$summary['includedViews'];
                }
                foreach ($view['layers'] ?? [] as $layer) {
                    ++$summary['layers'];
                    if (($object['included'] ?? false) && ($view['included'] ?? false) && ($layer['included'] ?? false)) {
                        ++$summary['includedLayers'];
                    }
                }
            }
        }

        return $summary;
    }

    /** @return array<string,mixed> */
    private function focusedObject(array $snapshot, array $labels, array $selected, string $objectUuid, ?string $viewUuid, int $layerPage, int $layerPageSize): array
    {
        $objects = $snapshot['objects']['byUuid'][$objectUuid] ?? [];
        if (count($objects) !== 1) {
            throw PublicationDraftException::notFound();
        }
        $object = $objects[0];
        $views = [];
        foreach ($snapshot['viewsByObject'][(int) $object['id']] ?? [] as $view) {
            $uuid = $this->safeUuid($view['uuid'] ?? null);
            if ($uuid === '') {
                continue;
            }
            $layers = $snapshot['layersByView'][(int) $view['id']] ?? [];
            $viewItem = [
                'uuid' => $uuid,
                'label' => $this->displayLabel($labels[(int) $view['id']] ?? [], $snapshot, 'VIEW'),
                'selected' => isset($selected['views'][$uuid]),
                'included' => (bool) ($selected['views'][$uuid]['included'] ?? false),
                'reason' => $selected['views'][$uuid]['reason'] ?? null,
                'layerCount' => count($layers),
            ];
            if ($viewUuid !== null && $uuid === $this->store->canonicalEntityUuid($viewUuid)) {
                $layerItems = [];
                foreach ($layers as $layer) {
                    $layerUuid = $this->safeUuid($layer['uuid'] ?? null);
                    if ($layerUuid === '') {
                        continue;
                    }
                    $layerItems[] = [
                        'uuid' => $layerUuid,
                        'label' => $this->displayLabel($labels[(int) $layer['id']] ?? [], $snapshot, 'LAYER'),
                        'selected' => isset($selected['layers'][$layerUuid]),
                        'included' => (bool) ($selected['layers'][$layerUuid]['included'] ?? false),
                        'reason' => $selected['layers'][$layerUuid]['reason'] ?? null,
                    ];
                }
                $offset = ($layerPage - 1) * $layerPageSize;
                $viewItem['layers'] = [
                    'page' => $layerPage,
                    'pageSize' => $layerPageSize,
                    'total' => count($layerItems),
                    'hasMore' => $offset + $layerPageSize < count($layerItems),
                    'items' => array_slice($layerItems, $offset, $layerPageSize),
                ];
            }
            $views[] = $viewItem;
        }

        return [
            'uuid' => $objectUuid,
            'label' => $this->displayLabel($labels[(int) $object['id']] ?? [], $snapshot, 'OBJECT'),
            'selected' => isset($selected['objects'][$objectUuid]),
            'included' => (bool) ($selected['objects'][$objectUuid]['included'] ?? false),
            'reason' => $selected['objects'][$objectUuid]['reason'] ?? null,
            'views' => $views,
        ];
    }

    /** @param array<string,string> $labels */
    private function displayLabel(array $labels, array $snapshot, string $type): string
    {
        foreach (array_unique(array_merge([(string) $snapshot['defaultLanguage']], $snapshot['languages'])) as $language) {
            $value = trim((string) ($labels[$language] ?? ''));
            if ($value !== '') {
                return $value;
            }
        }
        foreach ($labels as $value) {
            if (trim($value) !== '') {
                return trim($value);
            }
        }

        return $this->fallbackLabel($type);
    }

    private function fallbackLabel(string $type): string
    {
        return match (strtoupper($type)) {
            'OBJECT' => 'Untitled object',
            'VIEW' => 'Untitled view',
            'LAYER' => 'Untitled layer',
            'GROUP' => 'Untitled group',
            'TAG' => 'Untitled tag',
            default => 'Untitled entity',
        };
    }

    private function normalizedQuery(string $query): string
    {
        $query = trim((string) preg_replace('/\s+/u', ' ', $query));
        if (!mb_check_encoding($query, 'UTF-8') || mb_strlen($query) > self::MAX_QUERY_LENGTH) {
            throw PublicationDraftException::invalid('publication_editor_query_invalid');
        }

        return $query;
    }

    private function safeUuid(mixed $uuid): string
    {
        $uuid = strtolower(trim((string) $uuid));
        return preg_match('/\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/D', $uuid) === 1 ? $uuid : '';
    }

    private function plainText(string $value): string
    {
        if (str_contains($value, '{#}')) {
            $tokens = explode('{#}', str_replace(["\r\n", "\r"], "\n", $value));
            if (($tokens[0] ?? null) === '') {
                array_shift($tokens);
            }
            $text = '';
            for ($index = 1; $index < count($tokens); $index += 2) {
                $text .= str_replace('{\\#}', '{#}', $tokens[$index]);
            }
            $value = $text;
        } else {
            $value = strip_tags($value);
        }
        $value = html_entity_decode($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        return trim((string) preg_replace('/\s+/u', ' ', $value));
    }
}
