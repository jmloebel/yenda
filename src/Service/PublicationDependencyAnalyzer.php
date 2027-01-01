<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;

/** Bounded, local-only Layer link/tag and painting-media dependency review. */
final class PublicationDependencyAnalyzer
{
    public const MAX_DEPENDENCIES = 500000;

    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftStore $store,
        private readonly PublicationDraftSourceReadModel $source,
    ) {
    }

    /** @return array<string,mixed> */
    public function analyzeDependencies(string $publicationUuid, int $actorUserId): array
    {
        $publication = $this->store->publication($publicationUuid, $actorUserId);
        $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
        $selected = $this->selectedContext((int) $publication['id']);
        $storedDecisions = $this->storedDecisions((int) $publication['id']);
        $dependencies = [];
        $issues = [];

        foreach ($selected['views'] as $viewUuid => $viewContext) {
            $matches = $snapshot['views']['byUuid'][$viewUuid] ?? [];
            if (count($matches) !== 1) {
                $issues[] = $this->issue('VIEW_MISSING_OR_AMBIGUOUS', 'VIEW', $viewUuid, true);
                continue;
            }
            $objectMatches = $snapshot['objects']['byUuid'][$viewContext['objectUuid']] ?? [];
            $eligibility = count($objectMatches) === 1
                ? $this->source->eligibleView($snapshot, $objectMatches[0], $matches[0])
                : ['eligible' => false, 'reason' => 'object_uuid_missing_or_ambiguous'];
            if (!$eligibility['eligible']) {
                $issues[] = $this->issue(strtoupper($eligibility['reason']), 'VIEW', $viewUuid, true);
            }
        }

        foreach ($selected['layers'] as $layerUuid => $context) {
            if (count($dependencies) >= self::MAX_DEPENDENCIES) {
                throw PublicationDraftException::boundExceeded('publication_dependency_bound_exceeded');
            }
            $matches = $snapshot['layers']['byUuid'][$layerUuid] ?? [];
            $viewMatches = $snapshot['views']['byUuid'][$context['viewUuid']] ?? [];
            if (count($matches) !== 1 || count($viewMatches) !== 1) {
                $issues[] = $this->issue('LAYER_MISSING_OR_AMBIGUOUS', 'LAYER', $layerUuid, true);
                continue;
            }
            $layer = $matches[0];
            $eligibility = $this->source->eligibleLayer($snapshot, $viewMatches[0], $layer);
            if (!$eligibility['eligible']) {
                $issues[] = $this->issue(strtoupper($eligibility['reason']), 'LAYER', $layerUuid, true);
                continue;
            }

            $linkId = is_numeric($layer['link_id'] ?? null) ? (int) $layer['link_id'] : 0;
            if ($linkId > 0) {
                $dependencies[] = $this->linkDependency($snapshot, $selected, $storedDecisions, $layerUuid, $linkId);
            }
            foreach ($snapshot['tagsByLayer'][(int) $layer['id']] ?? [] as $tag) {
                $tagUuid = $this->safeUuid($tag['uuid'] ?? null);
                if ($tagUuid === '' || count($snapshot['groups']['byUuid'][$tagUuid] ?? []) !== 1) {
                    $issues[] = $this->issue('TAG_UUID_INVALID_OR_AMBIGUOUS', 'LAYER', $layerUuid, true);
                    continue;
                }
                $key = $this->decisionKey($layerUuid, 'TAG', 'TAG', $tagUuid);
                $decision = $storedDecisions[$key] ?? null;
                $dependencies[] = [
                    'key' => $key,
                    'kind' => 'TAG',
                    'sourceLayerUuid' => $layerUuid,
                    'targetType' => 'TAG',
                    'targetUuid' => $tagUuid,
                    'state' => $decision === 'INCLUDE' ? 'RESOLVED_INCLUDE' : ($decision === 'OMIT' ? 'RESOLVED_OMIT' : 'UNRESOLVED'),
                    'allowedDecisions' => ['INCLUDE', 'OMIT'],
                    'requiredAddition' => null,
                ];
            }
        }

        $unresolved = count(array_filter($dependencies, static fn (array $dependency): bool => $dependency['state'] === 'UNRESOLVED'));

        return [
            'draftVersion' => (int) $publication['draft_version'],
            'dependencies' => $dependencies,
            'issues' => $issues,
            'unresolvedCount' => $unresolved,
            'queryCount' => $this->source->lastQueryCount(),
            'networkFetches' => 0,
        ];
    }

    /**
     * Persist the product defaults in one audited draft mutation: direct tags
     * and links inside the selected graph are included; links beyond it or
     * without a supported IIIF target are omitted until explicitly expanded.
     */
    public function applyProductDefaults(string $publicationUuid, int $actorUserId, int $expectedDraftVersion): array
    {
        $analysis = $this->analyzeDependencies($publicationUuid, $actorUserId);
        if ((int) $analysis['draftVersion'] !== $expectedDraftVersion) { throw PublicationDraftException::conflict(); }
        $defaults = [];
        foreach ($analysis['dependencies'] as $dependency) {
            if (($dependency['state'] ?? null) !== 'UNRESOLVED') { continue; }
            $decision = ($dependency['kind'] ?? null) === 'TAG' || in_array('INCLUDE', (array) ($dependency['allowedDecisions'] ?? []), true)
                ? 'INCLUDE' : 'OMIT';
            $defaults[] = [$dependency, $decision];
        }
        if ($defaults === []) { return $analysis; }
        $mutation = $this->store->mutate(
            $publicationUuid, $actorUserId, $expectedDraftVersion, 'DEPENDENCY_DEFAULTS_APPLIED',
            function (array $publication) use ($defaults, $actorUserId): array {
                foreach ($defaults as [$dependency, $decision]) {
                    $this->replaceDecision((int) $publication['id'], $dependency, $decision, $actorUserId);
                }
                return ['result' => ['count' => count($defaults)], 'reason' => 'PRODUCT_DEFAULTS'];
            },
        );
        $result = $this->analyzeDependencies($publicationUuid, $actorUserId);
        $result['defaultsApplied'] = count($defaults);
        $result['draftVersion'] = (int) $mutation['version'];
        return $result;
    }

    /** @return array<string,mixed> */
    public function previewAddDestination(
        string $publicationUuid,
        int $actorUserId,
        string $dependencyKey,
    ): array {
        $analysis = $this->analyzeDependencies($publicationUuid, $actorUserId);
        foreach ($analysis['dependencies'] as $dependency) {
            if ($dependency['key'] === $dependencyKey && is_array($dependency['requiredAddition'])) {
                $token = hash('sha256', $publicationUuid.'|'.$analysis['draftVersion'].'|'.$dependencyKey.'|'.json_encode($dependency['requiredAddition'], JSON_THROW_ON_ERROR));

                return [
                    'draftVersion' => $analysis['draftVersion'],
                    'dependencyKey' => $dependencyKey,
                    'addition' => $dependency['requiredAddition'],
                    'confirmationToken' => $token,
                ];
            }
        }
        throw PublicationDraftException::invalid('dependency_addition_unavailable');
    }

    public function resolveDependency(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $dependencyKey,
        string $decision,
    ): array {
        $decision = strtoupper($decision);
        if (!in_array($decision, ['INCLUDE', 'OMIT'], true)) {
            throw PublicationDraftException::invalid('dependency_decision_invalid');
        }
        $analysis = $this->analyzeDependencies($publicationUuid, $actorUserId);
        if ($analysis['draftVersion'] !== $expectedDraftVersion) {
            throw PublicationDraftException::conflict();
        }
        $matched = null;
        foreach ($analysis['dependencies'] as $dependency) {
            if ($dependency['key'] === $dependencyKey) {
                $matched = $dependency;
                break;
            }
        }
        if (!is_array($matched) || !in_array($decision, $matched['allowedDecisions'], true)) {
            throw PublicationDraftException::invalid('dependency_decision_not_allowed');
        }

        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'DEPENDENCY_DECIDED',
            function (array $publication) use ($matched, $decision, $actorUserId): array {
                $this->replaceDecision((int) $publication['id'], $matched, $decision, $actorUserId);

                return [
                    'result' => ['dependencyKey' => $matched['key'], 'decision' => $decision],
                    'reason' => $decision.'_DEPENDENCY',
                    'entities' => [['type' => 'LAYER', 'uuid' => $matched['sourceLayerUuid']]],
                ];
            },
        );
    }

    /** @param list<string> $dependencyKeys */
    public function bulkConfirmTags(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $dependencyKeys,
        string $decision,
    ): array {
        $decision = strtoupper($decision);
        if ($dependencyKeys === [] || !in_array($decision, ['INCLUDE', 'OMIT'], true)) {
            throw PublicationDraftException::invalid('tag_bulk_decision_invalid');
        }
        $analysis = $this->analyzeDependencies($publicationUuid, $actorUserId);
        if ($analysis['draftVersion'] !== $expectedDraftVersion) {
            throw PublicationDraftException::conflict();
        }
        $available = [];
        foreach ($analysis['dependencies'] as $dependency) {
            if ($dependency['kind'] === 'TAG') {
                $available[$dependency['key']] = $dependency;
            }
        }
        $selected = [];
        foreach ($dependencyKeys as $key) {
            if (!is_string($key) || isset($selected[$key]) || !isset($available[$key])) {
                throw PublicationDraftException::invalid('tag_bulk_set_mismatch');
            }
            $selected[$key] = $available[$key];
        }

        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'TAG_DEPENDENCIES_BULK_DECIDED',
            function (array $publication) use ($selected, $decision, $actorUserId): array {
                foreach ($selected as $dependency) {
                    $this->replaceDecision((int) $publication['id'], $dependency, $decision, $actorUserId);
                }

                return [
                    'result' => ['dependencyKeys' => array_keys($selected), 'decision' => $decision, 'count' => count($selected)],
                    'reason' => $decision.'_DIRECT_TAGS',
                ];
            },
        );
    }

    public function confirmAddDestination(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $dependencyKey,
        string $confirmationToken,
        PublicationDraftRegistry $registry,
    ): array {
        $preview = $this->previewAddDestination($publicationUuid, $actorUserId, $dependencyKey);
        if ($preview['draftVersion'] !== $expectedDraftVersion || !hash_equals($preview['confirmationToken'], $confirmationToken)) {
            throw PublicationDraftException::conflict();
        }
        return $registry->addDependencyDestination(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            $preview['addition'],
        );
    }

    /** @return array<string,mixed> */
    private function linkDependency(array $snapshot, array $selected, array $stored, string $sourceLayerUuid, int $destinationId): array
    {
        $matches = [];
        foreach (['objects' => 'OBJECT', 'views' => 'VIEW', 'layers' => 'LAYER', 'groups' => 'GROUP'] as $bucket => $type) {
            foreach ($snapshot[$bucket]['rows'] as $row) {
                if ((int) ($row['id'] ?? 0) === $destinationId) {
                    $matches[] = ['type' => $type, 'row' => $row];
                }
            }
        }
        if (count($matches) !== 1) {
            return $this->unsupportedLink($sourceLayerUuid, 'MISSING_OR_UNSUPPORTED', null, $stored, 'link_destination_missing_or_unsupported');
        }
        $destination = $matches[0];
        $uuid = $this->safeUuid($destination['row']['uuid'] ?? null);
        $type = $destination['type'];
        if ($uuid === '' || (int) ($destination['row']['project_id'] ?? 0) !== (int) $snapshot['projectId'] || isset($snapshot['trashIds'][$destinationId])) {
            return $this->unsupportedLink($sourceLayerUuid, $type, $uuid ?: null, $stored, 'link_destination_invalid_cross_project_or_trashed');
        }
        $selectedAlready = isset($selected[strtolower($type).'s'][$uuid]);
        $requiredAddition = $selectedAlready ? null : $this->requiredAddition($snapshot, $type, $destination['row']);
        $key = $this->decisionKey($sourceLayerUuid, 'LINK', $type, $uuid);
        $decision = $stored[$key] ?? null;
        $state = 'UNRESOLVED';
        if ($decision === 'OMIT') {
            $state = 'RESOLVED_OMIT';
        } elseif ($selectedAlready && $decision === 'INCLUDE') {
            $state = 'RESOLVED_CONFIRMED';
        }

        return [
            'key' => $key,
            'kind' => 'LINK',
            'sourceLayerUuid' => $sourceLayerUuid,
            'targetType' => $type,
            'targetUuid' => $uuid,
            'state' => $state,
            'allowedDecisions' => $selectedAlready ? ['INCLUDE', 'OMIT'] : ($requiredAddition === null ? ['OMIT'] : ['ADD_DESTINATION', 'OMIT']),
            'requiredAddition' => $requiredAddition,
            'reason' => $selectedAlready
                ? 'link_destination_selected_confirmation_required'
                : ($requiredAddition === null ? 'link_destination_unrepresentable' : 'link_destination_unselected'),
        ];
    }

    /** @return array<string,mixed> */
    private function unsupportedLink(string $source, string $type, ?string $uuid, array $stored, string $reason): array
    {
        $key = $this->decisionKey($source, 'LINK', $type, $uuid ?? 'none');

        return [
            'key' => $key,
            'kind' => 'LINK',
            'sourceLayerUuid' => $source,
            'targetType' => $type,
            'targetUuid' => $uuid,
            'state' => ($stored[$key] ?? null) === 'OMIT' ? 'RESOLVED_OMIT' : 'UNRESOLVED',
            'allowedDecisions' => ['OMIT'],
            'requiredAddition' => null,
            'reason' => $reason,
        ];
    }

    /** @return array<string,mixed> */
    private function requiredAddition(array $snapshot, string $type, array $destination): ?array
    {
        $objectUuid = null;
        $requiredViewUuid = null;
        $requiredLayerUuid = null;
        if ($type === 'OBJECT') {
            $objectUuid = $this->safeUuid($destination['uuid'] ?? null);
        } elseif ($type === 'VIEW') {
            $view = $destination;
            $objectUuid = $this->safeUuid($view['object_uuid'] ?? null);
            $requiredViewUuid = $this->safeUuid($view['uuid'] ?? null);
        } elseif ($type === 'LAYER') {
            $views = $snapshot['viewsByObject'];
            $viewId = (int) ($destination['view_id'] ?? 0);
            $view = null;
            foreach ($snapshot['views']['rows'] as $candidate) {
                if ((int) ($candidate['id'] ?? 0) === $viewId) {
                    $view = $candidate;
                    break;
                }
            }
            if (!is_array($view)) {
                return null;
            }
            $objectUuid = $this->safeUuid($view['object_uuid'] ?? null);
            $requiredViewUuid = $this->safeUuid($view['uuid'] ?? null);
            $requiredLayerUuid = $this->safeUuid($destination['uuid'] ?? null);
            unset($views);
        } else {
            return null;
        }
        if ($objectUuid === '') {
            return null;
        }
        $expansion = $this->source->expansionForObjectUuids($snapshot, [$objectUuid]);
        $excludeViews = [];
        $excludeLayers = [];
        $paintingViewUuids = [];
        if ($requiredViewUuid !== null) {
            $requiredViewFound = false;
            $requiredLayerFound = $requiredLayerUuid === null;
            foreach ($expansion['objects'][0]['views'] as $view) {
                if ($view['uuid'] !== $requiredViewUuid) {
                    $excludeViews[] = $view['uuid'];
                    continue;
                }
                if (!$view['include']) {
                    return null;
                }
                $requiredViewFound = true;
                $paintingViewUuids[] = $view['uuid'];
                if ($requiredLayerUuid !== null) {
                    foreach ($view['layers'] as $layer) {
                        if (($layer['uuid'] ?? '') !== '' && $layer['uuid'] !== $requiredLayerUuid) {
                            $excludeLayers[] = $layer['uuid'];
                        } elseif (($layer['uuid'] ?? '') === $requiredLayerUuid && $layer['include']) {
                            $requiredLayerFound = true;
                        }
                    }
                }
            }
            if (!$requiredViewFound || !$requiredLayerFound) {
                return null;
            }
        } else {
            foreach ($expansion['objects'][0]['views'] as $view) {
                if ($view['include']) {
                    $paintingViewUuids[] = $view['uuid'];
                }
            }
        }

        return [
            'objectUuid' => $objectUuid,
            'requiredViewUuid' => $requiredViewUuid,
            'requiredLayerUuid' => $requiredLayerUuid,
            'excludeViewUuids' => $excludeViews,
            'excludeLayerUuids' => $excludeLayers,
            'paintingViewUuids' => $paintingViewUuids,
        ];
    }

    /** @return array<string,array<string,array<string,string>>> */
    private function selectedContext(int $publicationId): array
    {
        $result = ['objects' => [], 'views' => [], 'layers' => []];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT o.object_uuid, v.view_uuid, l.layer_uuid FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v ON v.object_selection_id = o.id AND v.inclusion_state = :included '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::LAYER_SELECTION.' l ON l.view_selection_id = v.id AND l.inclusion_state = :included '
            .'WHERE o.publication_id = :publication AND o.inclusion_state = :included ORDER BY o.position, v.position, l.position',
            ['publication' => $publicationId, 'included' => 'INCLUDED'],
        ) as $row) {
            $objectUuid = $this->store->uuidFromBinary($row['object_uuid']);
            $result['objects'][$objectUuid] = ['objectUuid' => $objectUuid];
            if ($row['view_uuid'] !== null) {
                $viewUuid = $this->store->uuidFromBinary($row['view_uuid']);
                $result['views'][$viewUuid] = ['objectUuid' => $objectUuid, 'viewUuid' => $viewUuid];
                if ($row['layer_uuid'] !== null) {
                    $layerUuid = $this->store->uuidFromBinary($row['layer_uuid']);
                    $result['layers'][$layerUuid] = ['objectUuid' => $objectUuid, 'viewUuid' => $viewUuid, 'layerUuid' => $layerUuid];
                }
            }
        }

        return $result;
    }

    /** @return array<string,string> */
    private function storedDecisions(int $publicationId): array
    {
        $decisions = [];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT decision_key, decision FROM '.PublicationDraftRegistrySchema::DEPENDENCY.' WHERE publication_id = :publication',
            ['publication' => $publicationId],
        ) as $row) {
            $key = $this->binaryValue($row['decision_key']);
            $decisions[bin2hex($key)] = (string) $row['decision'];
        }

        return $decisions;
    }

    /** @param array<string,mixed> $dependency */
    private function replaceDecision(int $publicationId, array $dependency, string $decision, int $actorUserId): void
    {
        $key = hex2bin((string) $dependency['key']);
        if (!is_string($key) || strlen($key) !== 32) {
            throw PublicationDraftException::invalid('dependency_key_invalid');
        }
        $this->connection->delete(PublicationDraftRegistrySchema::DEPENDENCY, [
            'publication_id' => $publicationId,
            'decision_key' => $key,
        ], ['decision_key' => ParameterType::BINARY]);
        $this->connection->insert(PublicationDraftRegistrySchema::DEPENDENCY, [
            'publication_id' => $publicationId,
            'decision_key' => $key,
            'source_layer_uuid' => $this->store->binaryUuid((string) $dependency['sourceLayerUuid']),
            'dependency_kind' => (string) $dependency['kind'],
            'target_type' => (string) $dependency['targetType'],
            'target_uuid' => $dependency['targetUuid'] === null ? null : $this->store->binaryUuid((string) $dependency['targetUuid']),
            'decision' => $decision,
            'decided_at' => $this->store->now(),
            'decided_by_user_id' => $actorUserId,
        ], [
            'decision_key' => ParameterType::BINARY,
            'source_layer_uuid' => ParameterType::BINARY,
            'target_uuid' => $dependency['targetUuid'] === null ? ParameterType::NULL : ParameterType::BINARY,
        ]);
    }

    private function decisionKey(string $source, string $kind, string $targetType, string $target): string
    {
        return hash('sha256', 'YENDA-PUBLICATION-DEPENDENCY-V1\0'.$source.'|'.$kind.'|'.$targetType.'|'.$target);
    }

    /** @return array{code:string,entityType:string,entityUuid:string,blocking:bool} */
    private function issue(string $code, string $type, string $uuid, bool $blocking): array
    {
        return ['code' => $code, 'entityType' => $type, 'entityUuid' => $uuid, 'blocking' => $blocking];
    }

    private function safeUuid(mixed $value): string
    {
        try {
            return $this->store->canonicalEntityUuid(strtolower(trim((string) $value)));
        } catch (PublicationDraftException) {
            return '';
        }
    }

    private function binaryValue(mixed $value): string
    {
        if (is_resource($value)) {
            $value = stream_get_contents($value);
        }
        if (!is_string($value)) {
            throw PublicationDraftException::unavailable();
        }

        return $value;
    }
}
