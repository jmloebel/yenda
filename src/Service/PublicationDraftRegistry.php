<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\Exception\UniqueConstraintViolationException;
use Doctrine\DBAL\ParameterType;
use Doctrine\DBAL\Platforms\SQLitePlatform;
use Ramsey\Uuid\Uuid;

/** Private lineage, metadata and explicit ordered selection service for T4c1. */
final class PublicationDraftRegistry
{
    private const UUID_RETRIES = 4;
    private const LABEL_LIMIT = 4096;
    private const SUMMARY_LIMIT = 32768;

    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftStore $store,
        private readonly ProjectIdentityRegistry $projectIdentities,
        private readonly PublicationDraftAuthorization $authorization,
        private readonly PublicationDraftSourceReadModel $source,
        private readonly PublicationUuidGenerator $uuidGenerator,
    ) {
    }

    /** @return array<string,mixed> */
    public function createPublication(int $projectId, int $actorUserId, int $expectedDraftVersion = 0): array
    {
        $this->store->assertAvailable();
        if ($expectedDraftVersion !== 0) {
            throw PublicationDraftException::conflict();
        }
        $this->authorization->assertCanEdit($projectId, $actorUserId);
        $identity = $this->projectIdentities->getForLocalProject($projectId);
        if (!$identity instanceof ProjectIdentity || $identity->lifecycleState !== ProjectIdentityRegistry::STATE_ACTIVE || $identity->localProjectId !== $projectId) {
            throw PublicationDraftException::detached();
        }

        $ownsTransaction = !$this->connection->isTransactionActive();
        if ($ownsTransaction) {
            $this->connection->beginTransaction();
        }
        try {
            $identitySql = 'SELECT local_project_id, lifecycle_state FROM '.ProjectIdentityRegistrySchema::TABLE.' WHERE id = :identity';
            if (!$this->connection->getDatabasePlatform() instanceof SQLitePlatform) {
                $identitySql .= ' FOR UPDATE';
            }
            $lockedIdentity = $this->connection->fetchAssociative($identitySql, ['identity' => $identity->registryId]);
            if (!is_array($lockedIdentity)
                || (int) ($lockedIdentity['local_project_id'] ?? 0) !== $projectId
                || (string) ($lockedIdentity['lifecycle_state'] ?? '') !== ProjectIdentityRegistry::STATE_ACTIVE) {
                throw PublicationDraftException::detached();
            }
            $created = null;
            for ($attempt = 0; $attempt < self::UUID_RETRIES; ++$attempt) {
                $uuid = strtolower($this->uuidGenerator->generate());
                if (!Uuid::isValid($uuid) || Uuid::fromString($uuid)->getVersion() !== 4 || Uuid::fromString($uuid)->toString() !== $uuid) {
                    throw new \LogicException('Publication UUID generator returned a non-canonical UUID v4.');
                }
                try {
                    $now = $this->store->now();
                    $this->connection->insert(PublicationDraftRegistrySchema::PUBLICATION, [
                        'schema_version' => PublicationDraftRegistrySchema::VERSION,
                        'publication_uuid' => Uuid::fromString($uuid)->getBytes(),
                        'project_identity_id' => $identity->registryId,
                        'lifecycle_state' => 'ACTIVE',
                        'created_at' => $now,
                        'created_by_user_id' => $actorUserId,
                        'discarded_at' => null,
                        'discarded_by_user_id' => null,
                    ], ['publication_uuid' => ParameterType::BINARY]);
                    $publicationId = (int) $this->connection->lastInsertId();
                    $this->connection->insert(PublicationDraftRegistrySchema::DRAFT, [
                        'publication_id' => $publicationId,
                        'draft_version' => 1,
                        'updated_at' => $now,
                        'updated_by_user_id' => $actorUserId,
                    ]);
                    $this->insertDefaultRightsScope($publicationId);
                    $this->store->appendAudit(
                        $publicationId,
                        $actorUserId,
                        'PUBLICATION_CREATED',
                        0,
                        1,
                        null,
                        [['type' => 'PUBLICATION', 'uuid' => $uuid]],
                    );
                    $created = [
                        'publicationUuid' => $uuid,
                        'projectUuid' => $identity->projectUuid,
                        'projectId' => $projectId,
                        'lifecycleState' => 'ACTIVE',
                        'draftVersion' => 1,
                        'createdAt' => $now,
                        'createdByUserId' => $actorUserId,
                        'updatedAt' => $now,
                        'updatedByUserId' => $actorUserId,
                    ];
                    break;
                } catch (UniqueConstraintViolationException) {
                    // A random Publication UUID collision is the only unique
                    // collision in this insert and is retried boundedly.
                }
            }
            if (!is_array($created)) {
                throw new \RuntimeException('Unable to allocate a unique Publication UUID after bounded retries.');
            }
            if ($ownsTransaction) {
                $this->connection->commit();
            }

            return $created;
        } catch (\Throwable $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw $exception;
        }
    }

    /**
     * T4c2 creation boundary: allocate the lineage and its required initial
     * default-language label in one transaction. Existing T4c1 callers retain
     * the label-less draft primitive unchanged.
     *
     * @return array<string,mixed>
     */
    public function createPublicationWithDefaultLabel(int $projectId, int $actorUserId, string $label): array
    {
        $ownsTransaction = !$this->connection->isTransactionActive();
        if ($ownsTransaction) {
            $this->connection->beginTransaction();
        }
        try {
            $created = $this->createPublication($projectId, $actorUserId, 0);
            $defaultLanguage = (string) $this->connection->fetchOne(
                'SELECT l.languageid FROM ylproject p INNER JOIN yllanguage l ON l.id = p.DEFAULTLANGUAGE_id WHERE p.id = :project AND l.project_id = p.id',
                ['project' => $projectId],
            );
            if (trim($defaultLanguage) === '') {
                $defaultLanguage = (string) $this->connection->fetchOne(
                    'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY id LIMIT 1',
                    ['project' => $projectId],
                );
            }
            if (trim($defaultLanguage) === '') {
                throw PublicationDraftException::invalid('project_has_no_configured_language');
            }
            $text = $this->setLabelAndSummary(
                (string) $created['publicationUuid'],
                $actorUserId,
                (int) $created['draftVersion'],
                [$defaultLanguage => $label],
            );
            if ($ownsTransaction) {
                $this->connection->commit();
            }

            return $this->getPublication((string) $created['publicationUuid'], $actorUserId)
                + ['draftVersion' => (int) $text['version']];
        } catch (\Throwable $exception) {
            if ($ownsTransaction && $this->connection->isTransactionActive()) {
                $this->connection->rollBack();
            }
            throw $exception;
        }
    }

    /** @return array<string,mixed> */
    public function getPublication(string $publicationUuid, int $actorUserId): array
    {
        $row = $this->store->publication($publicationUuid, $actorUserId);
        $result = $this->store->publicRow($row);
        $result['text'] = $this->publicationText((int) $row['id']);
        $result['selection'] = $this->selection((int) $row['id']);

        return $result;
    }

    /** @return list<array<string,mixed>> */
    public function listPublicationsForProject(int $projectId, int $actorUserId): array
    {
        return $this->store->listForProject($projectId, $actorUserId);
    }

    /** @return array{version:int,result:array<string,mixed>} */
    public function discardPublication(string $publicationUuid, int $actorUserId, int $expectedDraftVersion): array
    {
        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'PUBLICATION_DISCARDED',
            function (array $publication) use ($actorUserId): array {
                // T4c1 has no Revision table by design; every current lineage
                // is therefore eligible for deliberate lifecycle discard.
                $this->connection->update(PublicationDraftRegistrySchema::PUBLICATION, [
                    'lifecycle_state' => 'DISCARDED',
                    'discarded_at' => $this->store->now(),
                    'discarded_by_user_id' => $actorUserId,
                ], ['id' => (int) $publication['id']]);

                return [
                    'result' => ['lifecycleState' => 'DISCARDED'],
                    'reason' => 'DELIBERATE_DRAFT_DISCARD',
                    'entities' => [[
                        'type' => 'PUBLICATION',
                        'uuid' => $this->store->uuidFromBinary($publication['publication_uuid']),
                        'reason' => 'DELIBERATE_DRAFT_DISCARD',
                    ]],
                ];
            },
        );
    }

    /** @param array<string,string> $labels @param array<string,string> $summaries */
    public function setLabelAndSummary(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $labels,
        array $summaries = [],
    ): array {
        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'PUBLICATION_TEXT_SET',
            function (array $publication) use ($labels, $summaries): array {
                $languages = $this->projectLanguages((int) $publication['local_project_id']);
                $normalizedLabels = $this->normalizeLanguageMap($labels, $languages, self::LABEL_LIMIT, false);
                $normalizedSummaries = $this->normalizeLanguageMap($summaries, $languages, self::SUMMARY_LIMIT, true);
                $this->connection->delete(PublicationDraftRegistrySchema::TEXT, ['publication_id' => (int) $publication['id']]);
                foreach (['LABEL' => $normalizedLabels, 'SUMMARY' => $normalizedSummaries] as $kind => $values) {
                    foreach ($values as $language => $value) {
                        $this->connection->insert(PublicationDraftRegistrySchema::TEXT, [
                            'publication_id' => (int) $publication['id'],
                            'field_kind' => $kind,
                            'language' => $language,
                            'value' => $value,
                        ]);
                    }
                }

                return ['result' => ['labels' => $normalizedLabels, 'summaries' => $normalizedSummaries]];
            },
        );
    }

    /** @param list<string> $objectUuids */
    public function seedObjects(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $objectUuids,
    ): array {
        if ($objectUuids === []) {
            throw PublicationDraftException::invalid('object_seed_empty');
        }

        return $this->seed($publicationUuid, $actorUserId, $expectedDraftVersion, $objectUuids, 'OBJECTS_SEEDED', []);
    }

    public function seedGroup(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $groupUuid,
    ): array {
        $publication = $this->store->publication($publicationUuid, $actorUserId, true);
        $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
        $groupUuid = $this->store->canonicalEntityUuid($groupUuid);
        $objectUuids = $this->source->regularGroupObjectUuids($snapshot, $groupUuid);
        if ($objectUuids === []) {
            throw PublicationDraftException::invalid('regular_group_has_no_eligible_objects');
        }

        return $this->seed(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            $objectUuids,
            'GROUP_SEEDED',
            [['type' => 'GROUP', 'uuid' => $groupUuid]],
        );
    }

    public function seedWholeProject(string $publicationUuid, int $actorUserId, int $expectedDraftVersion): array
    {
        $publication = $this->store->publication($publicationUuid, $actorUserId, true);
        $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
        $objectUuids = $this->source->wholeProjectObjectUuids($snapshot);
        if ($objectUuids === []) {
            throw PublicationDraftException::invalid('project_has_no_eligible_objects');
        }

        return $this->seed($publicationUuid, $actorUserId, $expectedDraftVersion, $objectUuids, 'WHOLE_PROJECT_SEEDED', []);
    }

    /**
     * Apply the exact minimum dependency context previously shown by the
     * analyzer. This is intentionally separate from broad Object seeding.
     *
     * @param array{objectUuid:string,requiredViewUuid:?string,requiredLayerUuid:?string} $addition
     */
    public function addDependencyDestination(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $addition,
    ): array {
        $objectUuid = $this->store->canonicalEntityUuid((string) ($addition['objectUuid'] ?? ''));
        $requiredViewUuid = ($addition['requiredViewUuid'] ?? null) === null
            ? null : $this->store->canonicalEntityUuid((string) $addition['requiredViewUuid']);
        $requiredLayerUuid = ($addition['requiredLayerUuid'] ?? null) === null
            ? null : $this->store->canonicalEntityUuid((string) $addition['requiredLayerUuid']);
        if ($requiredLayerUuid !== null && $requiredViewUuid === null) {
            throw PublicationDraftException::invalid('dependency_layer_requires_view_context');
        }

        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'DEPENDENCY_DESTINATION_ADDED',
            function (array $publication) use ($objectUuid, $requiredViewUuid, $requiredLayerUuid): array {
                $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
                $expansion = $this->source->expansionForObjectUuids($snapshot, [$objectUuid])['objects'][0];
                $objectRow = $this->selectionRowByUuid('OBJECT', (int) $publication['id'], $objectUuid);
                if (!is_array($objectRow)) {
                    $position = (int) $this->connection->fetchOne(
                        'SELECT COALESCE(MAX(position), -1) + 1 FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' WHERE publication_id = :publication',
                        ['publication' => (int) $publication['id']],
                    );
                    $this->connection->insert(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                        'publication_id' => (int) $publication['id'],
                        'object_uuid' => $this->store->binaryUuid($objectUuid),
                        'position' => $position,
                        'inclusion_state' => 'INCLUDED',
                        'reason_code' => null,
                    ], ['object_uuid' => ParameterType::BINARY]);
                    $objectRow = ['id' => (int) $this->connection->lastInsertId()];
                } else {
                    $this->connection->update(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                        'inclusion_state' => 'INCLUDED',
                        'reason_code' => null,
                    ], ['id' => (int) $objectRow['id']]);
                }
                $requiredViewFound = $requiredViewUuid === null;
                $requiredLayerFound = $requiredLayerUuid === null;
                foreach ($expansion['views'] as $view) {
                    if ($requiredViewUuid !== null && $view['uuid'] !== $requiredViewUuid) {
                        continue;
                    }
                    $viewRow = $this->selectionRowByUuid('VIEW', (int) $publication['id'], (string) $view['uuid']);
                    if (!is_array($viewRow)) {
                        $position = (int) $this->connection->fetchOne(
                            'SELECT COALESCE(MAX(position), -1) + 1 FROM '.PublicationDraftRegistrySchema::VIEW_SELECTION.' WHERE object_selection_id = :object',
                            ['object' => (int) $objectRow['id']],
                        );
                        $this->connection->insert(PublicationDraftRegistrySchema::VIEW_SELECTION, [
                            'object_selection_id' => (int) $objectRow['id'],
                            'view_uuid' => $this->store->binaryUuid((string) $view['uuid']),
                            'position' => $position,
                            'inclusion_state' => 'INCLUDED',
                            'reason_code' => null,
                        ], ['view_uuid' => ParameterType::BINARY]);
                        $viewRow = ['id' => (int) $this->connection->lastInsertId()];
                    } else {
                        $this->connection->update(PublicationDraftRegistrySchema::VIEW_SELECTION, [
                            'inclusion_state' => 'INCLUDED',
                            'reason_code' => null,
                        ], ['id' => (int) $viewRow['id']]);
                    }
                    if ($view['uuid'] === $requiredViewUuid) {
                        $requiredViewFound = true;
                    }
                    foreach ($view['layers'] as $layer) {
                        if (($layer['uuid'] ?? '') === ''
                            || !$layer['include']
                            || ($requiredLayerUuid !== null && $layer['uuid'] !== $requiredLayerUuid)) {
                            continue;
                        }
                        $layerRow = $this->selectionRowByUuid('LAYER', (int) $publication['id'], (string) $layer['uuid']);
                        if (!is_array($layerRow)) {
                            $position = (int) $this->connection->fetchOne(
                                'SELECT COALESCE(MAX(position), -1) + 1 FROM '.PublicationDraftRegistrySchema::LAYER_SELECTION.' WHERE view_selection_id = :view',
                                ['view' => (int) $viewRow['id']],
                            );
                            $this->connection->insert(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                                'view_selection_id' => (int) $viewRow['id'],
                                'layer_uuid' => $this->store->binaryUuid((string) $layer['uuid']),
                                'position' => $position,
                                'inclusion_state' => 'INCLUDED',
                                'reason_code' => null,
                            ], ['layer_uuid' => ParameterType::BINARY]);
                        } else {
                            $this->connection->update(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                                'inclusion_state' => 'INCLUDED',
                                'reason_code' => null,
                            ], ['id' => (int) $layerRow['id']]);
                        }
                        if ($layer['uuid'] === $requiredLayerUuid) {
                            $requiredLayerFound = true;
                        }
                    }
                }
                if (!$requiredViewFound) {
                    throw PublicationDraftException::invalid('required_view_context_unavailable');
                }
                if (!$requiredLayerFound) {
                    throw PublicationDraftException::invalid('required_layer_context_unavailable');
                }
                $entities = [['type' => 'OBJECT', 'uuid' => $objectUuid]];
                if ($requiredViewUuid !== null) {
                    $entities[] = ['type' => 'VIEW', 'uuid' => $requiredViewUuid];
                }
                if ($requiredLayerUuid !== null) {
                    $entities[] = ['type' => 'LAYER', 'uuid' => $requiredLayerUuid];
                }

                return [
                    'result' => ['objectUuid' => $objectUuid, 'viewUuid' => $requiredViewUuid, 'layerUuid' => $requiredLayerUuid],
                    'entities' => $entities,
                ];
            },
        );
    }

    public function setObjectDecision(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $objectUuid,
        bool $include,
        ?string $reasonCode = null,
    ): array {
        return $this->setSelectionDecision(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'OBJECT',
            $objectUuid,
            $include,
            $reasonCode,
        );
    }

    public function setViewDecision(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $viewUuid,
        bool $include,
        ?string $reasonCode = null,
    ): array {
        return $this->setSelectionDecision(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'VIEW',
            $viewUuid,
            $include,
            $reasonCode,
        );
    }

    public function setLayerDecision(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $layerUuid,
        bool $include,
        ?string $reasonCode = null,
    ): array {
        return $this->setSelectionDecision(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'LAYER',
            $layerUuid,
            $include,
            $reasonCode,
        );
    }

    /** @param list<string> $orderedIncludedObjectUuids */
    public function reorderObjects(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $orderedIncludedObjectUuids,
    ): array {
        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'OBJECTS_REORDERED',
            function (array $publication) use ($orderedIncludedObjectUuids): array {
                $rows = $this->connection->fetchAllAssociative(
                    'SELECT id, object_uuid, inclusion_state, position FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' WHERE publication_id = :publication ORDER BY position, id',
                    ['publication' => (int) $publication['id']],
                );
                $included = [];
                $excluded = [];
                foreach ($rows as $row) {
                    $uuid = $this->store->uuidFromBinary($row['object_uuid']);
                    if (($row['inclusion_state'] ?? null) === 'INCLUDED') {
                        $included[$uuid] = $row;
                    } else {
                        $excluded[$uuid] = $row;
                    }
                }
                $requested = [];
                foreach ($orderedIncludedObjectUuids as $uuid) {
                    $uuid = $this->store->canonicalEntityUuid((string) $uuid);
                    if (isset($requested[$uuid])) {
                        throw PublicationDraftException::invalid('object_order_contains_duplicate');
                    }
                    $requested[$uuid] = true;
                }
                // The complete included set, not a partial reorder, is the
                // concurrency-safe service contract.
                $actual = array_keys($included);
                $wanted = array_keys($requested);
                sort($actual);
                sort($wanted);
                if ($actual !== $wanted) {
                    throw PublicationDraftException::invalid('object_order_must_cover_included_set');
                }

                $this->connection->executeStatement(
                    'UPDATE '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' SET position = position + 1000000000 WHERE publication_id = :publication',
                    ['publication' => (int) $publication['id']],
                );
                $position = 0;
                foreach (array_keys($requested) as $uuid) {
                    $this->connection->update(PublicationDraftRegistrySchema::OBJECT_SELECTION, ['position' => $position++], ['id' => (int) $included[$uuid]['id']]);
                }
                uasort($excluded, static fn (array $left, array $right): int => (int) $left['position'] <=> (int) $right['position']);
                foreach ($excluded as $row) {
                    $this->connection->update(PublicationDraftRegistrySchema::OBJECT_SELECTION, ['position' => $position++], ['id' => (int) $row['id']]);
                }

                return ['result' => ['orderedObjectUuids' => array_keys($requested)]];
            },
        );
    }

    /**
     * Preview an explicit refresh without changing the draft. `seedKind` is
     * WHOLE_PROJECT or GROUP; an exact diff token must be confirmed to apply.
     *
     * @return array<string,mixed>
     */
    public function previewReseedDiff(
        string $publicationUuid,
        int $actorUserId,
        string $seedKind,
        ?string $groupUuid = null,
    ): array {
        $publication = $this->store->publication($publicationUuid, $actorUserId, true);
        $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
        $objectUuids = match ($seedKind) {
            'WHOLE_PROJECT' => $this->source->wholeProjectObjectUuids($snapshot),
            'GROUP' => $this->source->regularGroupObjectUuids($snapshot, $this->store->canonicalEntityUuid((string) $groupUuid)),
            default => throw PublicationDraftException::invalid('reseed_kind_invalid'),
        };
        $expansion = $objectUuids === [] ? ['objects' => [], 'diagnostics' => []] : $this->source->expansionForObjectUuids($snapshot, $objectUuids);
        $current = $this->selection((int) $publication['id']);
        $desiredKeys = $this->selectionKeys($expansion['objects']);
        $currentKeys = $this->selectionKeys($current);
        $diff = [
            'add' => [
                'objects' => array_values(array_diff($desiredKeys['objects'], $currentKeys['objects'])),
                'views' => array_values(array_diff($desiredKeys['views'], $currentKeys['views'])),
                'layers' => array_values(array_diff($desiredKeys['layers'], $currentKeys['layers'])),
            ],
            'remove' => [
                'objects' => array_values(array_diff($currentKeys['objects'], $desiredKeys['objects'])),
                'views' => array_values(array_diff($currentKeys['views'], $desiredKeys['views'])),
                'layers' => array_values(array_diff($currentKeys['layers'], $desiredKeys['layers'])),
            ],
        ];
        $confirmationPayload = ['diff' => $diff, 'resolvedSelection' => $desiredKeys];
        $token = hash('sha256', $publicationUuid.'|'.(int) $publication['draft_version'].'|'.$seedKind.'|'.($groupUuid ?? '').'|'.json_encode($confirmationPayload, JSON_THROW_ON_ERROR));

        return [
            'draftVersion' => (int) $publication['draft_version'],
            'seedKind' => $seedKind,
            'groupUuid' => $groupUuid,
            'diff' => $diff,
            'resolvedSelection' => $desiredKeys,
            'confirmationToken' => $token,
            'resolvedObjectUuids' => $objectUuids,
            'diagnostics' => $expansion['diagnostics'],
        ];
    }

    /** Explicitly apply the exact previously previewed reseed diff. */
    public function applyReseedDiff(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $seedKind,
        ?string $groupUuid,
        string $confirmationToken,
    ): array {
        $preview = $this->previewReseedDiff($publicationUuid, $actorUserId, $seedKind, $groupUuid);
        if ($preview['draftVersion'] !== $expectedDraftVersion || !hash_equals((string) $preview['confirmationToken'], $confirmationToken)) {
            throw PublicationDraftException::conflict();
        }
        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'SELECTION_RESEEDED',
            function (array $publication) use ($preview, $groupUuid): array {
                $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
                $expansion = $preview['resolvedObjectUuids'] === []
                    ? ['objects' => [], 'diagnostics' => []]
                    : $this->source->expansionForObjectUuids($snapshot, $preview['resolvedObjectUuids']);
                if ($this->selectionKeys($expansion['objects']) !== $preview['resolvedSelection']) {
                    // Live research content changed after the editor reviewed
                    // the exact diff. Force a new preview rather than applying
                    // a different selection under the old confirmation token.
                    throw PublicationDraftException::conflict();
                }

                return $this->applyExactReseed(
                    $publication,
                    $expansion['objects'],
                    $preview['diff'],
                    $groupUuid === null ? [] : [['type' => 'GROUP', 'uuid' => $groupUuid]],
                );
            },
        );
    }

    public function assertProjectDeletionAllowed(int $projectId): void
    {
        if (!$this->store->isEnabled()) {
            return;
        }
        $this->store->assertAvailable();
        $identity = $this->projectIdentities->getForLocalProject($projectId);
        if (!$identity instanceof ProjectIdentity) {
            return;
        }
        $identitySql = 'SELECT id FROM '.ProjectIdentityRegistrySchema::TABLE.' WHERE id = :identity AND local_project_id = :project';
        if ($this->connection->isTransactionActive() && !$this->connection->getDatabasePlatform() instanceof SQLitePlatform) {
            $identitySql .= ' FOR UPDATE';
        }
        $lockedIdentityId = $this->connection->fetchOne($identitySql, ['identity' => $identity->registryId, 'project' => $projectId]);
        if (!is_numeric($lockedIdentityId)) {
            throw PublicationDraftException::unavailable();
        }
        $active = (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::PUBLICATION.' WHERE project_identity_id = :identity AND lifecycle_state <> :discarded',
            ['identity' => $identity->registryId, 'discarded' => 'DISCARDED'],
        );
        if ($active > 0) {
            throw PublicationDraftException::projectDeletionBlocked();
        }
    }

    /** @param list<string> $objectUuids @param list<array{type:string,uuid:string}> $provenance */
    private function seed(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $objectUuids,
        string $action,
        array $provenance,
    ): array {
        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            $action,
            function (array $publication) use ($objectUuids, $provenance): array {
                $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
                $expansion = $this->source->expansionForObjectUuids($snapshot, $objectUuids);
                $selectionIndex = $this->selectionIndex((int) $publication['id']);
                $position = (int) $this->connection->fetchOne(
                    'SELECT COALESCE(MAX(position), -1) + 1 FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' WHERE publication_id = :publication',
                    ['publication' => (int) $publication['id']],
                );
                $added = ['objects' => 0, 'views' => 0, 'layers' => 0];
                $entities = $provenance;
                foreach ($expansion['objects'] as $object) {
                    $objectUuid = (string) $object['uuid'];
                    $existing = $selectionIndex['objects'][$objectUuid] ?? null;
                    if (is_array($existing)) {
                        if (($existing['inclusion_state'] ?? null) !== 'INCLUDED') {
                            $this->connection->update(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                                'inclusion_state' => 'INCLUDED',
                                'reason_code' => null,
                            ], ['id' => (int) $existing['id']]);
                        }
                        // Re-seeding an already known Object does not silently
                        // add Views/Layers that appeared later.
                        continue;
                    }
                    $this->connection->insert(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                        'publication_id' => (int) $publication['id'],
                        'object_uuid' => $this->store->binaryUuid($objectUuid),
                        'position' => $position++,
                        'inclusion_state' => 'INCLUDED',
                        'reason_code' => null,
                    ], ['object_uuid' => ParameterType::BINARY]);
                    $objectSelectionId = (int) $this->connection->lastInsertId();
                    $selectionIndex['objects'][$objectUuid] = [
                        'id' => $objectSelectionId,
                        'inclusion_state' => 'INCLUDED',
                        'position' => $position - 1,
                    ];
                    ++$added['objects'];
                    foreach ($object['views'] as $viewPosition => $view) {
                        $this->connection->insert(PublicationDraftRegistrySchema::VIEW_SELECTION, [
                            'object_selection_id' => $objectSelectionId,
                            'view_uuid' => $this->store->binaryUuid((string) $view['uuid']),
                            'position' => $viewPosition,
                            'inclusion_state' => $view['include'] ? 'INCLUDED' : 'EXCLUDED',
                            'reason_code' => $view['reason'] ?? null,
                        ], ['view_uuid' => ParameterType::BINARY]);
                        $viewSelectionId = (int) $this->connection->lastInsertId();
                        ++$added['views'];
                        foreach ($view['layers'] as $layerPosition => $layer) {
                            if (($layer['uuid'] ?? '') === '') {
                                continue;
                            }
                            $this->connection->insert(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                                'view_selection_id' => $viewSelectionId,
                                'layer_uuid' => $this->store->binaryUuid((string) $layer['uuid']),
                                'position' => $layerPosition,
                                'inclusion_state' => $layer['include'] ? 'INCLUDED' : 'EXCLUDED',
                                'reason_code' => $layer['reason'] ?? null,
                            ], ['layer_uuid' => ParameterType::BINARY]);
                            ++$added['layers'];
                        }
                    }
                }

                return [
                    'result' => ['added' => $added, 'diagnostics' => $expansion['diagnostics']],
                    'entities' => $entities,
                ];
            },
        );
    }

    /**
     * Replace the reviewed seed projection in one draft-version transaction.
     * Rows are retained as explicit EXCLUDED decisions rather than deleted.
     *
     * @param array<string,mixed> $publication
     * @param list<array<string,mixed>> $objects
     * @param array{add:array{objects:list<string>,views:list<string>,layers:list<string>},remove:array{objects:list<string>,views:list<string>,layers:list<string>}} $diff
     * @param list<array{type:string,uuid:string}> $provenance
     * @return array{result:array<string,mixed>,entities:list<array{type:string,uuid:string,reason?:string|null}>,reason:string}
     */
    private function applyExactReseed(array $publication, array $objects, array $diff, array $provenance): array
    {
        $publicationId = (int) $publication['id'];
        $index = $this->selectionIndex($publicationId);
        $nextObjectPosition = (int) $this->connection->fetchOne(
            'SELECT COALESCE(MAX(position), -1) + 1 FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' WHERE publication_id = :publication',
            ['publication' => $publicationId],
        );
        $desiredObjects = [];

        foreach ($objects as $object) {
            $objectUuid = (string) $object['uuid'];
            $objectRow = $index['objects'][$objectUuid] ?? null;
            if (!is_array($objectRow)) {
                $this->connection->insert(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                    'publication_id' => $publicationId,
                    'object_uuid' => $this->store->binaryUuid($objectUuid),
                    'position' => $nextObjectPosition++,
                    'inclusion_state' => 'INCLUDED',
                    'reason_code' => null,
                ], ['object_uuid' => ParameterType::BINARY]);
                $objectRow = ['id' => (int) $this->connection->lastInsertId()];
                $index['objects'][$objectUuid] = $objectRow;
            } else {
                $this->connection->update(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                    'inclusion_state' => 'INCLUDED',
                    'reason_code' => null,
                ], ['id' => (int) $objectRow['id']]);
            }
            $objectSelectionId = (int) $objectRow['id'];
            $desiredObjects[$objectUuid] = true;

            // Move existing positions out of the authoritative range before
            // applying the current legacy View order under unique constraints.
            $this->connection->executeStatement(
                'UPDATE '.PublicationDraftRegistrySchema::VIEW_SELECTION.' SET position = position + 1000000000 WHERE object_selection_id = :object',
                ['object' => $objectSelectionId],
            );
            $desiredViews = [];
            $viewPosition = 0;
            foreach ($object['views'] as $view) {
                $viewUuid = (string) $view['uuid'];
                $viewRow = $index['views'][$viewUuid] ?? null;
                if (is_array($viewRow) && (int) $viewRow['object_selection_id'] !== $objectSelectionId) {
                    throw PublicationDraftException::unavailable();
                }
                $viewValues = [
                    'position' => $viewPosition++,
                    'inclusion_state' => $view['include'] ? 'INCLUDED' : 'EXCLUDED',
                    'reason_code' => $view['reason'] ?? null,
                ];
                if (!is_array($viewRow)) {
                    $this->connection->insert(PublicationDraftRegistrySchema::VIEW_SELECTION, [
                        'object_selection_id' => $objectSelectionId,
                        'view_uuid' => $this->store->binaryUuid($viewUuid),
                    ] + $viewValues, ['view_uuid' => ParameterType::BINARY]);
                    $viewRow = [
                        'id' => (int) $this->connection->lastInsertId(),
                        'object_selection_id' => $objectSelectionId,
                    ];
                    $index['views'][$viewUuid] = $viewRow;
                } else {
                    $this->connection->update(PublicationDraftRegistrySchema::VIEW_SELECTION, $viewValues, ['id' => (int) $viewRow['id']]);
                }
                $viewSelectionId = (int) $viewRow['id'];
                $desiredViews[$viewUuid] = true;

                $this->connection->executeStatement(
                    'UPDATE '.PublicationDraftRegistrySchema::LAYER_SELECTION.' SET position = position + 1000000000 WHERE view_selection_id = :view',
                    ['view' => $viewSelectionId],
                );
                $desiredLayers = [];
                $layerPosition = 0;
                foreach ($view['layers'] as $layer) {
                    $layerUuid = (string) ($layer['uuid'] ?? '');
                    if ($layerUuid === '') {
                        continue;
                    }
                    $layerRow = $index['layers'][$layerUuid] ?? null;
                    if (is_array($layerRow) && (int) $layerRow['view_selection_id'] !== $viewSelectionId) {
                        throw PublicationDraftException::unavailable();
                    }
                    $layerValues = [
                        'position' => $layerPosition++,
                        'inclusion_state' => $layer['include'] ? 'INCLUDED' : 'EXCLUDED',
                        'reason_code' => $layer['reason'] ?? null,
                    ];
                    if (!is_array($layerRow)) {
                        $this->connection->insert(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                            'view_selection_id' => $viewSelectionId,
                            'layer_uuid' => $this->store->binaryUuid($layerUuid),
                        ] + $layerValues, ['layer_uuid' => ParameterType::BINARY]);
                        $layerRow = [
                            'id' => (int) $this->connection->lastInsertId(),
                            'view_selection_id' => $viewSelectionId,
                        ];
                        $index['layers'][$layerUuid] = $layerRow;
                    } else {
                        $this->connection->update(PublicationDraftRegistrySchema::LAYER_SELECTION, $layerValues, ['id' => (int) $layerRow['id']]);
                    }
                    $desiredLayers[$layerUuid] = true;
                }
                foreach ($index['layers'] as $layerUuid => $layerRow) {
                    if ((int) $layerRow['view_selection_id'] !== $viewSelectionId || isset($desiredLayers[$layerUuid])) {
                        continue;
                    }
                    $this->connection->update(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                        'position' => $layerPosition++,
                        'inclusion_state' => 'EXCLUDED',
                        'reason_code' => 'RESEED_REMOVED',
                    ], ['id' => (int) $layerRow['id']]);
                }
            }
            foreach ($index['views'] as $viewUuid => $viewRow) {
                if ((int) $viewRow['object_selection_id'] !== $objectSelectionId || isset($desiredViews[$viewUuid])) {
                    continue;
                }
                $this->connection->update(PublicationDraftRegistrySchema::VIEW_SELECTION, [
                    'position' => $viewPosition++,
                    'inclusion_state' => 'EXCLUDED',
                    'reason_code' => 'RESEED_REMOVED',
                ], ['id' => (int) $viewRow['id']]);
                foreach ($index['layers'] as $layerRow) {
                    if ((int) $layerRow['view_selection_id'] === (int) $viewRow['id']) {
                        $this->connection->update(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                            'inclusion_state' => 'EXCLUDED',
                            'reason_code' => 'RESEED_REMOVED',
                        ], ['id' => (int) $layerRow['id']]);
                    }
                }
            }
        }

        foreach ($index['objects'] as $objectUuid => $objectRow) {
            if (isset($desiredObjects[$objectUuid])) {
                continue;
            }
            $this->connection->update(PublicationDraftRegistrySchema::OBJECT_SELECTION, [
                'inclusion_state' => 'EXCLUDED',
                'reason_code' => 'RESEED_REMOVED',
            ], ['id' => (int) $objectRow['id']]);
            foreach ($index['views'] as $viewRow) {
                if ((int) $viewRow['object_selection_id'] !== (int) $objectRow['id']) {
                    continue;
                }
                $this->connection->update(PublicationDraftRegistrySchema::VIEW_SELECTION, [
                    'inclusion_state' => 'EXCLUDED',
                    'reason_code' => 'RESEED_REMOVED',
                ], ['id' => (int) $viewRow['id']]);
                foreach ($index['layers'] as $layerRow) {
                    if ((int) $layerRow['view_selection_id'] === (int) $viewRow['id']) {
                        $this->connection->update(PublicationDraftRegistrySchema::LAYER_SELECTION, [
                            'inclusion_state' => 'EXCLUDED',
                            'reason_code' => 'RESEED_REMOVED',
                        ], ['id' => (int) $layerRow['id']]);
                    }
                }
            }
        }

        // Any exact reseed can change the current effective View set or its
        // source context, so prior per-View review evidence is invalidated.
        $this->connection->delete(PublicationDraftRegistrySchema::VIEW_REVIEW, ['publication_id' => $publicationId]);

        return [
            'result' => ['diff' => $diff, 'selection' => $this->selection($publicationId)],
            'entities' => $provenance,
            'reason' => 'EXACT_RESEED_CONFIRMED',
        ];
    }

    private function setSelectionDecision(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $type,
        string $uuid,
        bool $include,
        ?string $reasonCode,
    ): array {
        $uuid = $this->store->canonicalEntityUuid($uuid);
        $reasonCode = $this->selectionReason($reasonCode, $include);

        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            $type.'_DECISION_SET',
            function (array $publication) use ($type, $uuid, $include, $reasonCode): array {
                $row = $this->selectionRowByUuid($type, (int) $publication['id'], $uuid);
                if (!is_array($row)) {
                    throw PublicationDraftException::invalid(strtolower($type).'_not_in_draft_selection');
                }
                $table = match ($type) {
                    'OBJECT' => PublicationDraftRegistrySchema::OBJECT_SELECTION,
                    'VIEW' => PublicationDraftRegistrySchema::VIEW_SELECTION,
                    'LAYER' => PublicationDraftRegistrySchema::LAYER_SELECTION,
                    default => throw new \LogicException('Unknown selection type.'),
                };
                $this->connection->update($table, [
                    'inclusion_state' => $include ? 'INCLUDED' : 'EXCLUDED',
                    'reason_code' => $include ? null : $reasonCode,
                ], ['id' => (int) $row['id']]);
                if ($type === 'VIEW') {
                    $this->connection->delete(PublicationDraftRegistrySchema::VIEW_REVIEW, [
                        'publication_id' => (int) $publication['id'],
                        'view_uuid' => $this->store->binaryUuid($uuid),
                    ], ['view_uuid' => ParameterType::BINARY]);
                }

                return [
                    'result' => ['type' => $type, 'uuid' => $uuid, 'included' => $include, 'reason' => $reasonCode],
                    'entities' => [['type' => $type, 'uuid' => $uuid, 'reason' => $reasonCode]],
                ];
            },
        );
    }

    /**
     * Load the complete explicit selection in one query so bulk seeding and
     * reseeding never degrade into one lookup per research entity.
     *
     * @return array{objects:array<string,array<string,mixed>>,views:array<string,array<string,mixed>>,layers:array<string,array<string,mixed>>}
     */
    private function selectionIndex(int $publicationId): array
    {
        $index = ['objects' => [], 'views' => [], 'layers' => []];
        $rows = $this->connection->fetchAllAssociative(
            'SELECT o.id AS object_id, o.object_uuid, o.position AS object_position, o.inclusion_state AS object_state, '
            .'v.id AS view_id, v.view_uuid, v.position AS view_position, v.inclusion_state AS view_state, '
            .'l.id AS layer_id, l.layer_uuid, l.position AS layer_position, l.inclusion_state AS layer_state '
            .'FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v ON v.object_selection_id = o.id '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::LAYER_SELECTION.' l ON l.view_selection_id = v.id '
            .'WHERE o.publication_id = :publication ORDER BY o.id, v.id, l.id',
            ['publication' => $publicationId],
        );
        foreach ($rows as $row) {
            $objectUuid = $this->store->uuidFromBinary($row['object_uuid']);
            $object = [
                'id' => (int) $row['object_id'],
                'position' => (int) $row['object_position'],
                'inclusion_state' => (string) $row['object_state'],
            ];
            if (isset($index['objects'][$objectUuid]) && $index['objects'][$objectUuid] !== $object) {
                throw PublicationDraftException::unavailable();
            }
            $index['objects'][$objectUuid] = $object;
            if (!is_numeric($row['view_id'] ?? null)) {
                continue;
            }
            $viewUuid = $this->store->uuidFromBinary($row['view_uuid']);
            $view = [
                'id' => (int) $row['view_id'],
                'object_selection_id' => (int) $row['object_id'],
                'position' => (int) $row['view_position'],
                'inclusion_state' => (string) $row['view_state'],
            ];
            if (isset($index['views'][$viewUuid]) && $index['views'][$viewUuid] !== $view) {
                throw PublicationDraftException::unavailable();
            }
            $index['views'][$viewUuid] = $view;
            if (!is_numeric($row['layer_id'] ?? null)) {
                continue;
            }
            $layerUuid = $this->store->uuidFromBinary($row['layer_uuid']);
            $layer = [
                'id' => (int) $row['layer_id'],
                'view_selection_id' => (int) $row['view_id'],
                'position' => (int) $row['layer_position'],
                'inclusion_state' => (string) $row['layer_state'],
            ];
            if (isset($index['layers'][$layerUuid]) && $index['layers'][$layerUuid] !== $layer) {
                throw PublicationDraftException::unavailable();
            }
            $index['layers'][$layerUuid] = $layer;
        }

        return $index;
    }

    /** @return array<string,mixed>|null */
    private function selectionRowByUuid(string $type, int $publicationId, string $uuid): ?array
    {
        [$sql, $parameters] = match ($type) {
            'OBJECT' => [
                'SELECT o.* FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o WHERE o.publication_id = :publication AND o.object_uuid = :uuid',
                ['publication' => $publicationId],
            ],
            'VIEW' => [
                'SELECT v.* FROM '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v INNER JOIN '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o ON o.id = v.object_selection_id WHERE o.publication_id = :publication AND v.view_uuid = :uuid',
                ['publication' => $publicationId],
            ],
            'LAYER' => [
                'SELECT l.* FROM '.PublicationDraftRegistrySchema::LAYER_SELECTION.' l INNER JOIN '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v ON v.id = l.view_selection_id INNER JOIN '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o ON o.id = v.object_selection_id WHERE o.publication_id = :publication AND l.layer_uuid = :uuid',
                ['publication' => $publicationId],
            ],
            default => throw new \LogicException('Unknown selection type.'),
        };
        $rows = $this->connection->fetchAllAssociative(
            $sql,
            $parameters + ['uuid' => $this->store->binaryUuid($uuid)],
            ['uuid' => ParameterType::BINARY],
        );
        if (count($rows) > 1) {
            throw PublicationDraftException::unavailable();
        }

        return $rows[0] ?? null;
    }

    /** @return array<string,array<string,string>> */
    private function publicationText(int $publicationId): array
    {
        $result = ['labels' => [], 'summaries' => []];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT field_kind, language, value FROM '.PublicationDraftRegistrySchema::TEXT.' WHERE publication_id = :publication ORDER BY id',
            ['publication' => $publicationId],
        ) as $row) {
            $key = ($row['field_kind'] ?? null) === 'LABEL' ? 'labels' : 'summaries';
            $result[$key][(string) $row['language']] = (string) $row['value'];
        }

        return $result;
    }

    /** @return list<array<string,mixed>> */
    private function selection(int $publicationId): array
    {
        $rows = $this->connection->fetchAllAssociative(
            'SELECT o.id AS object_selection_id, o.object_uuid, o.position AS object_position, o.inclusion_state AS object_state, o.reason_code AS object_reason, '
            .'v.id AS view_selection_id, v.view_uuid, v.position AS view_position, v.inclusion_state AS view_state, v.reason_code AS view_reason, '
            .'l.id AS layer_selection_id, l.layer_uuid, l.position AS layer_position, l.inclusion_state AS layer_state, l.reason_code AS layer_reason '
            .'FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v ON v.object_selection_id = o.id '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::LAYER_SELECTION.' l ON l.view_selection_id = v.id '
            .'WHERE o.publication_id = :publication ORDER BY o.position, o.id, v.position, v.id, l.position, l.id',
            ['publication' => $publicationId],
        );
        $objects = [];
        foreach ($rows as $row) {
            $objectId = (int) $row['object_selection_id'];
            if (!isset($objects[$objectId])) {
                $objects[$objectId] = [
                    'uuid' => $this->store->uuidFromBinary($row['object_uuid']),
                    'position' => (int) $row['object_position'],
                    'included' => $row['object_state'] === 'INCLUDED',
                    'reason' => $row['object_reason'],
                    'views' => [],
                ];
            }
            if (!is_numeric($row['view_selection_id'] ?? null)) {
                continue;
            }
            $viewId = (int) $row['view_selection_id'];
            if (!isset($objects[$objectId]['views'][$viewId])) {
                $objects[$objectId]['views'][$viewId] = [
                    'uuid' => $this->store->uuidFromBinary($row['view_uuid']),
                    'position' => (int) $row['view_position'],
                    'included' => $row['view_state'] === 'INCLUDED',
                    'reason' => $row['view_reason'],
                    'layers' => [],
                ];
            }
            if (is_numeric($row['layer_selection_id'] ?? null)) {
                $objects[$objectId]['views'][$viewId]['layers'][] = [
                    'uuid' => $this->store->uuidFromBinary($row['layer_uuid']),
                    'position' => (int) $row['layer_position'],
                    'included' => $row['layer_state'] === 'INCLUDED',
                    'reason' => $row['layer_reason'],
                ];
            }
        }
        foreach ($objects as &$object) {
            $object['views'] = array_values($object['views']);
        }
        unset($object);

        return array_values($objects);
    }

    /** @param list<array<string,mixed>> $objects @return array{objects:list<string>,views:list<string>,layers:list<string>} */
    private function selectionKeys(array $objects): array
    {
        $keys = ['objects' => [], 'views' => [], 'layers' => []];
        foreach ($objects as $object) {
            $keys['objects'][] = (string) $object['uuid'];
            foreach ($object['views'] as $view) {
                $keys['views'][] = (string) $view['uuid'];
                foreach ($view['layers'] as $layer) {
                    if (($layer['uuid'] ?? '') !== '') {
                        $keys['layers'][] = (string) $layer['uuid'];
                    }
                }
            }
        }

        return $keys;
    }

    private function insertDefaultRightsScope(int $publicationId): void
    {
        $this->connection->insert(PublicationDraftRegistrySchema::RIGHTS_SCOPE, [
            'publication_id' => $publicationId,
            'scope_type' => 'PUBLICATION',
            'scope_uuid' => str_repeat("\0", 16),
            'inheritance_mode' => 'OVERRIDE',
            'rights_review_state' => 'UNREVIEWED',
            'rights_uri' => null,
            'statement_review_state' => 'UNREVIEWED',
            'provider_review_state' => 'UNREVIEWED',
            'provider_id' => null,
            'homepage_review_state' => 'UNREVIEWED',
        ], ['scope_uuid' => ParameterType::BINARY]);
    }

    /** @return list<string> */
    private function projectLanguages(int $projectId): array
    {
        $languages = array_values(array_map(
            static fn (mixed $value): string => trim((string) $value),
            $this->connection->fetchFirstColumn('SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY id', ['project' => $projectId]),
        ));
        $languages = array_values(array_filter($languages, static fn (string $value): bool => $value !== ''));
        if ($languages === [] || count($languages) !== count(array_unique($languages))) {
            throw PublicationDraftException::invalid('project_language_configuration_invalid');
        }

        return $languages;
    }

    /** @param array<string,string> $values @param list<string> $languages @return array<string,string> */
    private function normalizeLanguageMap(array $values, array $languages, int $limit, bool $allowEmptyMap): array
    {
        $normalized = [];
        foreach ($values as $language => $value) {
            if (!is_string($language) || !in_array($language, $languages, true) || !is_string($value)) {
                throw PublicationDraftException::invalid('publication_text_language_invalid');
            }
            $value = $this->plainText($value, $limit);
            if ($value !== '') {
                $normalized[$language] = $value;
            }
        }
        if (!$allowEmptyMap && $normalized === []) {
            // An empty label can be saved as an incomplete draft by passing an
            // empty map; readiness, not mutation, enforces the required label.
            return [];
        }

        return $normalized;
    }

    private function plainText(string $value, int $limit): string
    {
        if (!mb_check_encoding($value, 'UTF-8') || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $value) === 1) {
            throw PublicationDraftException::invalid('publication_text_invalid');
        }
        $value = trim(str_replace(["\r\n", "\r"], "\n", $value));
        if (strlen($value) > $limit) {
            throw PublicationDraftException::invalid('publication_text_too_long');
        }

        return $value;
    }

    private function selectionReason(?string $reasonCode, bool $include): ?string
    {
        if ($include) {
            return null;
        }
        $reasonCode = strtoupper(trim((string) $reasonCode));
        if ($reasonCode === '' || preg_match('/\A[A-Z0-9_]{3,64}\z/D', $reasonCode) !== 1) {
            throw PublicationDraftException::invalid('selection_omission_reason_required');
        }

        return $reasonCode;
    }
}
