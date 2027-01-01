<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;
use Doctrine\DBAL\ParameterType;

/** Explicit IIIF-future rights/provider configuration and per-View evidence. */
final class PublicationRightsReviewService
{
    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftStore $store,
        private readonly PublicationRightsPolicy $policy,
    ) {
    }

    /** @param array<string,mixed> $configuration */
    public function setPublicationRights(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $configuration,
    ): array {
        return $this->setScope($publicationUuid, $actorUserId, $expectedDraftVersion, 'PUBLICATION', null, $configuration);
    }

    /** @param array<string,mixed> $configuration */
    public function setObjectRightsOverride(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $objectUuid,
        array $configuration,
    ): array {
        return $this->setScope($publicationUuid, $actorUserId, $expectedDraftVersion, 'OBJECT', $objectUuid, $configuration);
    }

    /** @param array<string,mixed> $configuration */
    public function setViewRightsOverride(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $viewUuid,
        array $configuration,
    ): array {
        return $this->setScope($publicationUuid, $actorUserId, $expectedDraftVersion, 'VIEW', $viewUuid, $configuration);
    }

    /** @return array{draftVersion:int,viewUuids:list<string>,count:int} */
    public function previewBulkViewRights(string $publicationUuid, int $actorUserId, ?string $objectUuid = null): array
    {
        $publication = $this->store->publication($publicationUuid, $actorUserId, true);
        $views = $this->includedViews((int) $publication['id']);
        if ($objectUuid !== null) {
            $objectUuid = $this->store->canonicalEntityUuid($objectUuid);
            $views = array_values(array_filter($views, static fn (array $view): bool => $view['objectUuid'] === $objectUuid));
        }
        $uuids = array_map(static fn (array $view): string => $view['viewUuid'], $views);

        return ['draftVersion' => (int) $publication['draft_version'], 'viewUuids' => $uuids, 'count' => count($uuids)];
    }

    /** @param list<string> $viewUuids */
    public function bulkConfirmViewRights(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        array $viewUuids,
    ): array {
        if ($viewUuids === []) {
            throw PublicationDraftException::invalid('view_rights_confirmation_empty');
        }

        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            'VIEW_RIGHTS_BULK_CONFIRMED',
            function (array $publication) use ($viewUuids, $actorUserId): array {
                $included = [];
                foreach ($this->includedViews((int) $publication['id']) as $view) {
                    $included[$view['viewUuid']] = $view;
                }
                $requested = [];
                foreach ($viewUuids as $uuid) {
                    $uuid = $this->store->canonicalEntityUuid((string) $uuid);
                    if (isset($requested[$uuid])) {
                        throw PublicationDraftException::invalid('view_rights_confirmation_duplicate');
                    }
                    if (!isset($included[$uuid])) {
                        throw PublicationDraftException::invalid('view_not_in_included_selection');
                    }
                    $requested[$uuid] = $included[$uuid];
                }

                $effectiveByView = $this->effectiveConfigurations((int) $publication['id'], array_values($requested));
                foreach ($requested as $uuid => $view) {
                    $effective = $effectiveByView[$uuid] ?? throw PublicationDraftException::unavailable();
                    if (!$this->configurationIsReviewed($effective['configuration'])) {
                        throw PublicationDraftException::invalid('effective_view_rights_unreviewed');
                    }
                    $this->connection->delete(PublicationDraftRegistrySchema::VIEW_REVIEW, [
                        'publication_id' => (int) $publication['id'],
                        'view_uuid' => $this->store->binaryUuid($uuid),
                    ], ['view_uuid' => ParameterType::BINARY]);
                    $this->connection->insert(PublicationDraftRegistrySchema::VIEW_REVIEW, [
                        'publication_id' => (int) $publication['id'],
                        'view_uuid' => $this->store->binaryUuid($uuid),
                        'effective_scope_type' => $effective['scopeType'],
                        'effective_scope_uuid' => $effective['scopeUuidBytes'],
                        'configuration_digest' => $this->configurationDigest($effective['configuration']),
                        'confirmed_at' => $this->store->now(),
                        'confirmed_by_user_id' => $actorUserId,
                    ], [
                        'view_uuid' => ParameterType::BINARY,
                        'effective_scope_uuid' => ParameterType::BINARY,
                        'configuration_digest' => ParameterType::BINARY,
                    ]);
                }

                return ['result' => ['confirmedViewUuids' => array_keys($requested), 'count' => count($requested)]];
            },
        );
    }

    /** @return array<string,mixed> */
    public function getDraftReviewSummary(string $publicationUuid, int $actorUserId): array
    {
        $publication = $this->store->publication($publicationUuid, $actorUserId);
        $views = $this->includedViews((int) $publication['id']);
        $reviewed = [];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT view_uuid, configuration_digest FROM '.PublicationDraftRegistrySchema::VIEW_REVIEW.' WHERE publication_id = :publication',
            ['publication' => (int) $publication['id']],
        ) as $row) {
            $reviewed[$this->store->uuidFromBinary($row['view_uuid'])] = $row['configuration_digest'];
        }
        $states = [];
        $effectiveByView = $this->effectiveConfigurations((int) $publication['id'], $views);
        foreach ($views as $view) {
            $effective = $effectiveByView[$view['viewUuid']] ?? throw PublicationDraftException::unavailable();
            $digest = $this->configurationDigest($effective['configuration']);
            $stored = $reviewed[$view['viewUuid']] ?? null;
            if (is_resource($stored)) {
                $stored = stream_get_contents($stored);
            }
            $states[] = [
                'viewUuid' => $view['viewUuid'],
                'objectUuid' => $view['objectUuid'],
                'effectiveScope' => $effective['scopeType'],
                'configurationReviewed' => $this->configurationIsReviewed($effective['configuration']),
                'confirmed' => is_string($stored) && hash_equals($digest, $stored),
            ];
        }

        return [
            'draftVersion' => (int) $publication['draft_version'],
            'totalViews' => count($states),
            'confirmedViews' => count(array_filter($states, static fn (array $state): bool => $state['confirmed'])),
            'views' => $states,
        ];
    }

    /**
     * Batch read model for the private T4c2 editor. It exposes only reviewed
     * configuration, entity UUIDs and policy identifiers; no local research
     * IDs or inferred metadata cross the boundary.
     *
     * @return array<string,mixed>
     */
    public function getEditorState(string $publicationUuid, int $actorUserId): array
    {
        $publication = $this->store->publication($publicationUuid, $actorUserId, true);
        $publicationId = (int) $publication['id'];
        $scopeRows = $this->connection->fetchAllAssociative(
            'SELECT * FROM '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' WHERE publication_id = :publication ORDER BY id',
            ['publication' => $publicationId],
        );
        $statements = $this->connection->fetchAllAssociative(
            'SELECT t.rights_scope_id, t.statement_part, t.language, t.value FROM '.PublicationDraftRegistrySchema::STATEMENT_TEXT.' t '
            .'INNER JOIN '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s ON s.id = t.rights_scope_id WHERE s.publication_id = :publication ORDER BY t.id',
            ['publication' => $publicationId],
        );
        $providerLabels = $this->connection->fetchAllAssociative(
            'SELECT l.rights_scope_id, l.language, l.value FROM '.PublicationDraftRegistrySchema::PROVIDER_LABEL.' l '
            .'INNER JOIN '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s ON s.id = l.rights_scope_id WHERE s.publication_id = :publication ORDER BY l.id',
            ['publication' => $publicationId],
        );
        $homepageRows = $this->connection->fetchAllAssociative(
            'SELECT h.id, h.rights_scope_id, h.owner_kind, h.position, h.url, l.language, l.value '
            .'FROM '.PublicationDraftRegistrySchema::HOMEPAGE.' h '
            .'INNER JOIN '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s ON s.id = h.rights_scope_id '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::HOMEPAGE_LABEL.' l ON l.homepage_id = h.id '
            .'WHERE s.publication_id = :publication ORDER BY h.owner_kind, h.position, h.id, l.id',
            ['publication' => $publicationId],
        );
        $configurationByScope = [];
        foreach ($scopeRows as $row) {
            $scopeId = (int) $row['id'];
            $configurationByScope[$scopeId] = [
                'inheritanceMode' => (string) $row['inheritance_mode'],
                'rightsReviewState' => (string) $row['rights_review_state'],
                'rightsUri' => $row['rights_uri'] === null ? null : (string) $row['rights_uri'],
                'requiredStatement' => ['reviewState' => (string) $row['statement_review_state'], 'label' => [], 'value' => []],
                'provider' => [
                    'reviewState' => (string) $row['provider_review_state'],
                    'id' => $row['provider_id'] === null ? null : (string) $row['provider_id'],
                    'label' => [],
                    'homepages' => [],
                ],
                'homepages' => ['reviewState' => (string) $row['homepage_review_state'], 'items' => []],
            ];
        }
        foreach ($statements as $text) {
            $scopeId = (int) $text['rights_scope_id'];
            $part = $text['statement_part'] === 'LABEL' ? 'label' : 'value';
            $configurationByScope[$scopeId]['requiredStatement'][$part][(string) $text['language']] = (string) $text['value'];
        }
        foreach ($providerLabels as $label) {
            $configurationByScope[(int) $label['rights_scope_id']]['provider']['label'][(string) $label['language']] = (string) $label['value'];
        }
        $homepages = [];
        foreach ($homepageRows as $row) {
            $id = (int) $row['id'];
            $homepages[$id] ??= [
                'scopeId' => (int) $row['rights_scope_id'],
                'kind' => (string) $row['owner_kind'],
                'url' => (string) $row['url'],
                'label' => [],
            ];
            if (is_string($row['language'] ?? null)) {
                $homepages[$id]['label'][(string) $row['language']] = (string) ($row['value'] ?? '');
            }
        }
        foreach ($homepages as $homepage) {
            $item = ['url' => $homepage['url'], 'label' => $homepage['label']];
            if ($homepage['kind'] === 'PROVIDER') {
                $configurationByScope[$homepage['scopeId']]['provider']['homepages'][] = $item;
            } else {
                $configurationByScope[$homepage['scopeId']]['homepages']['items'][] = $item;
            }
        }

        $scopes = [];
        foreach ($scopeRows as $row) {
            $type = (string) $row['scope_type'];
            $uuid = $type === 'PUBLICATION' ? null : $this->store->uuidFromBinary($row['scope_uuid']);
            $scopes[] = [
                'scopeType' => $type,
                'scopeUuid' => $uuid,
                'configuration' => $configurationByScope[(int) $row['id']],
            ];
        }

        return [
            'publicationUuid' => $publicationUuid,
            'draftVersion' => (int) $publication['draft_version'],
            'policy' => [
                'profile' => PublicationRightsPolicy::PROFILE,
                'allowedUris' => $this->policy->allowedUris(),
                'acceptsRegisteredExtensions' => false,
                'exactUriRequired' => true,
            ],
            'scopes' => $scopes,
            'review' => $this->getDraftReviewSummary($publicationUuid, $actorUserId),
        ];
    }

    /** @return array{scopeType:string,scopeUuidBytes:string,configuration:array<string,mixed>} */
    public function effectiveConfiguration(int $publicationId, string $objectUuid, string $viewUuid): array
    {
        $configuration = $this->effectiveConfigurations($publicationId, [[
            'objectUuid' => $this->store->canonicalEntityUuid($objectUuid),
            'viewUuid' => $this->store->canonicalEntityUuid($viewUuid),
        ]]);

        return $configuration[$viewUuid] ?? throw PublicationDraftException::unavailable();
    }

    /**
     * Resolve all effective configurations with a fixed six-query upper bound,
     * independent of the number of Views or homepages.
     *
     * @param list<array{objectUuid:string,viewUuid:string}> $views
     * @return array<string,array{scopeType:string,scopeUuidBytes:string,configuration:array<string,mixed>}>
     */
    private function effectiveConfigurations(int $publicationId, array $views): array
    {
        $scopeRows = $this->connection->fetchAllAssociative(
            'SELECT * FROM '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' WHERE publication_id = :publication ORDER BY id',
            ['publication' => $publicationId],
        );
        $statements = $this->connection->fetchAllAssociative(
            'SELECT t.rights_scope_id, t.statement_part, t.language, t.value FROM '.PublicationDraftRegistrySchema::STATEMENT_TEXT.' t '
            .'INNER JOIN '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s ON s.id = t.rights_scope_id WHERE s.publication_id = :publication ORDER BY t.id',
            ['publication' => $publicationId],
        );
        $providerLabels = $this->connection->fetchAllAssociative(
            'SELECT l.rights_scope_id, l.language, l.value FROM '.PublicationDraftRegistrySchema::PROVIDER_LABEL.' l '
            .'INNER JOIN '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s ON s.id = l.rights_scope_id WHERE s.publication_id = :publication ORDER BY l.id',
            ['publication' => $publicationId],
        );
        $homepageRows = $this->connection->fetchAllAssociative(
            'SELECT h.id, h.rights_scope_id, h.owner_kind, h.position, h.url, l.language, l.value '
            .'FROM '.PublicationDraftRegistrySchema::HOMEPAGE.' h '
            .'INNER JOIN '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' s ON s.id = h.rights_scope_id '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::HOMEPAGE_LABEL.' l ON l.homepage_id = h.id '
            .'WHERE s.publication_id = :publication ORDER BY h.owner_kind, h.position, h.id, l.id',
            ['publication' => $publicationId],
        );
        $configurationByScopeId = [];
        foreach ($scopeRows as $row) {
            $configurationByScopeId[(int) $row['id']] = [
                'inheritanceMode' => (string) $row['inheritance_mode'],
                'rightsReviewState' => (string) $row['rights_review_state'],
                'rightsUri' => $row['rights_uri'] === null ? null : (string) $row['rights_uri'],
                'requiredStatement' => ['reviewState' => (string) $row['statement_review_state'], 'label' => [], 'value' => []],
                'provider' => [
                    'reviewState' => (string) $row['provider_review_state'],
                    'id' => $row['provider_id'] === null ? null : (string) $row['provider_id'],
                    'label' => [],
                    'homepages' => [],
                ],
                'homepages' => ['reviewState' => (string) $row['homepage_review_state'], 'items' => []],
            ];
        }
        foreach ($statements as $text) {
            $scopeId = (int) $text['rights_scope_id'];
            $key = $text['statement_part'] === 'LABEL' ? 'label' : 'value';
            $configurationByScopeId[$scopeId]['requiredStatement'][$key][(string) $text['language']] = (string) $text['value'];
        }
        foreach ($providerLabels as $label) {
            $configurationByScopeId[(int) $label['rights_scope_id']]['provider']['label'][(string) $label['language']] = (string) $label['value'];
        }
        $homepageById = [];
        foreach ($homepageRows as $homepage) {
            $homepageId = (int) $homepage['id'];
            if (!isset($homepageById[$homepageId])) {
                $homepageById[$homepageId] = [
                    'scopeId' => (int) $homepage['rights_scope_id'],
                    'kind' => (string) $homepage['owner_kind'],
                    'url' => (string) $homepage['url'],
                    'label' => [],
                ];
            }
            if (is_string($homepage['language'] ?? null)) {
                $homepageById[$homepageId]['label'][(string) $homepage['language']] = (string) ($homepage['value'] ?? '');
            }
        }
        foreach ($homepageById as $homepage) {
            $item = ['url' => $homepage['url'], 'label' => $homepage['label']];
            if ($homepage['kind'] === 'PROVIDER') {
                $configurationByScopeId[$homepage['scopeId']]['provider']['homepages'][] = $item;
            } else {
                $configurationByScopeId[$homepage['scopeId']]['homepages']['items'][] = $item;
            }
        }

        $scopes = ['PUBLICATION' => null, 'OBJECT' => [], 'VIEW' => []];
        foreach ($scopeRows as $row) {
            $scope = [
                'scopeType' => (string) $row['scope_type'],
                'scopeUuidBytes' => $this->binaryValue($row['scope_uuid']),
                'configuration' => $configurationByScopeId[(int) $row['id']],
            ];
            if ($row['scope_type'] === 'PUBLICATION') {
                $scopes['PUBLICATION'] = $scope;
            } else {
                $uuid = $this->store->uuidFromBinary($row['scope_uuid']);
                $scopes[(string) $row['scope_type']][$uuid] = $scope;
            }
        }
        if (!is_array($scopes['PUBLICATION'])) {
            throw PublicationDraftException::unavailable();
        }
        $effective = [];
        foreach ($views as $view) {
            $candidate = $scopes['VIEW'][$view['viewUuid']] ?? null;
            if (!is_array($candidate) || ($candidate['configuration']['inheritanceMode'] ?? null) !== 'OVERRIDE') {
                $candidate = $scopes['OBJECT'][$view['objectUuid']] ?? null;
            }
            if (!is_array($candidate) || ($candidate['configuration']['inheritanceMode'] ?? null) !== 'OVERRIDE') {
                $candidate = $scopes['PUBLICATION'];
            }
            $effective[$view['viewUuid']] = $candidate;
        }

        return $effective;
    }

    /** @param array<string,mixed> $configuration */
    private function setScope(
        string $publicationUuid,
        int $actorUserId,
        int $expectedDraftVersion,
        string $scopeType,
        ?string $scopeUuid,
        array $configuration,
    ): array {
        $scopeUuid = $scopeUuid === null ? null : $this->store->canonicalEntityUuid($scopeUuid);

        return $this->store->mutate(
            $publicationUuid,
            $actorUserId,
            $expectedDraftVersion,
            $scopeType.'_RIGHTS_SET',
            function (array $publication) use ($scopeType, $scopeUuid, $configuration): array {
                if ($scopeType !== 'PUBLICATION') {
                    $this->assertSelectedScopeEntity((int) $publication['id'], $scopeType, (string) $scopeUuid);
                }
                $languages = array_values(array_map(
                    static fn (mixed $language): string => trim((string) $language),
                    $this->connection->fetchFirstColumn(
                        'SELECT languageid FROM yllanguage WHERE project_id = :project ORDER BY id',
                        ['project' => (int) $publication['local_project_id']],
                    ),
                ));
                $normalized = $this->normalizeConfiguration($scopeType, $configuration, $languages);
                $scopeBytes = $scopeType === 'PUBLICATION' ? str_repeat("\0", 16) : $this->store->binaryUuid((string) $scopeUuid);
                $existing = $this->connection->fetchAssociative(
                    'SELECT id FROM '.PublicationDraftRegistrySchema::RIGHTS_SCOPE.' WHERE publication_id = :publication AND scope_type = :type AND scope_uuid = :uuid',
                    ['publication' => (int) $publication['id'], 'type' => $scopeType, 'uuid' => $scopeBytes],
                    ['uuid' => ParameterType::BINARY],
                );
                $row = [
                    'publication_id' => (int) $publication['id'],
                    'scope_type' => $scopeType,
                    'scope_uuid' => $scopeBytes,
                    'inheritance_mode' => $normalized['inheritanceMode'],
                    'rights_review_state' => $normalized['rightsReviewState'],
                    'rights_uri' => $normalized['rightsUri'],
                    'statement_review_state' => $normalized['requiredStatement']['reviewState'],
                    'provider_review_state' => $normalized['provider']['reviewState'],
                    'provider_id' => $normalized['provider']['id'],
                    'homepage_review_state' => $normalized['homepages']['reviewState'],
                ];
                if (is_array($existing)) {
                    $scopeId = (int) $existing['id'];
                    unset($row['publication_id'], $row['scope_type'], $row['scope_uuid']);
                    $this->connection->update(PublicationDraftRegistrySchema::RIGHTS_SCOPE, $row, ['id' => $scopeId]);
                } else {
                    $this->connection->insert(PublicationDraftRegistrySchema::RIGHTS_SCOPE, $row, ['scope_uuid' => ParameterType::BINARY]);
                    $scopeId = (int) $this->connection->lastInsertId();
                }
                $this->replaceScopeChildren($scopeId, $normalized);
                $this->invalidateAffectedReviews((int) $publication['id'], $scopeType, $scopeUuid);

                return [
                    'result' => ['scopeType' => $scopeType, 'scopeUuid' => $scopeUuid, 'configuration' => $normalized],
                    'entities' => $scopeUuid === null ? [] : [['type' => $scopeType, 'uuid' => $scopeUuid]],
                ];
            },
        );
    }

    /** @param array<string,mixed> $configuration @param list<string> $languages @return array<string,mixed> */
    private function normalizeConfiguration(string $scopeType, array $configuration, array $languages): array
    {
        $mode = strtoupper((string) ($configuration['inheritanceMode'] ?? ($scopeType === 'PUBLICATION' ? 'OVERRIDE' : 'INHERIT')));
        if (!in_array($mode, ['INHERIT', 'OVERRIDE'], true) || ($scopeType === 'PUBLICATION' && $mode !== 'OVERRIDE')) {
            throw PublicationDraftException::invalid('rights_inheritance_mode_invalid');
        }
        if ($mode === 'INHERIT') {
            return [
                'inheritanceMode' => 'INHERIT',
                'rightsReviewState' => 'UNREVIEWED',
                'rightsUri' => null,
                'requiredStatement' => ['reviewState' => 'UNREVIEWED', 'label' => [], 'value' => []],
                'provider' => ['reviewState' => 'UNREVIEWED', 'id' => null, 'label' => [], 'homepages' => []],
                'homepages' => ['reviewState' => 'UNREVIEWED', 'items' => []],
            ];
        }

        $rightsState = strtoupper((string) ($configuration['rightsReviewState'] ?? 'UNREVIEWED'));
        $rightsUri = isset($configuration['rightsUri']) && $configuration['rightsUri'] !== '' ? (string) $configuration['rightsUri'] : null;
        $this->policy->assertAllowed($rightsUri, $rightsState);
        $statement = $this->normalizeStatement((array) ($configuration['requiredStatement'] ?? []), $languages);
        $provider = $this->normalizeProvider((array) ($configuration['provider'] ?? []), $languages);
        $homepages = $this->normalizeHomepageReview((array) ($configuration['homepages'] ?? []), $languages);

        return [
            'inheritanceMode' => 'OVERRIDE',
            'rightsReviewState' => $rightsState,
            'rightsUri' => $rightsUri,
            'requiredStatement' => $statement,
            'provider' => $provider,
            'homepages' => $homepages,
        ];
    }

    /** @param array<string,mixed> $input @param list<string> $languages @return array<string,mixed> */
    private function normalizeStatement(array $input, array $languages): array
    {
        $state = $this->reviewState($input['reviewState'] ?? 'UNREVIEWED');
        $label = $this->languageMap((array) ($input['label'] ?? []), $languages, 4096);
        $value = $this->languageMap((array) ($input['value'] ?? []), $languages, 32768);
        if ($state === 'REVIEWED_PRESENT' && ($label === [] || $value === [])) {
            throw PublicationDraftException::invalid('required_statement_content_required');
        }
        if ($state !== 'REVIEWED_PRESENT' && ($label !== [] || $value !== [])) {
            throw PublicationDraftException::invalid('required_statement_content_not_allowed');
        }

        return ['reviewState' => $state, 'label' => $label, 'value' => $value];
    }

    /** @param array<string,mixed> $input @param list<string> $languages @return array<string,mixed> */
    private function normalizeProvider(array $input, array $languages): array
    {
        $state = $this->reviewState($input['reviewState'] ?? 'UNREVIEWED');
        $id = isset($input['id']) && $input['id'] !== '' ? $this->absoluteUri((string) $input['id']) : null;
        $label = $this->languageMap((array) ($input['label'] ?? []), $languages, 4096);
        $homepages = $this->homepageItems((array) ($input['homepages'] ?? []), $languages);
        if ($state === 'REVIEWED_PRESENT' && ($id === null || $label === [])) {
            throw PublicationDraftException::invalid('provider_identity_and_label_required');
        }
        if ($state !== 'REVIEWED_PRESENT' && ($id !== null || $label !== [] || $homepages !== [])) {
            throw PublicationDraftException::invalid('provider_content_not_allowed');
        }

        return ['reviewState' => $state, 'id' => $id, 'label' => $label, 'homepages' => $homepages];
    }

    /** @param array<string,mixed> $input @param list<string> $languages @return array<string,mixed> */
    private function normalizeHomepageReview(array $input, array $languages): array
    {
        $state = $this->reviewState($input['reviewState'] ?? 'UNREVIEWED');
        $items = $this->homepageItems((array) ($input['items'] ?? []), $languages);
        if ($state === 'REVIEWED_PRESENT' && $items === []) {
            throw PublicationDraftException::invalid('publication_homepage_required');
        }
        if ($state !== 'REVIEWED_PRESENT' && $items !== []) {
            throw PublicationDraftException::invalid('publication_homepage_not_allowed');
        }

        return ['reviewState' => $state, 'items' => $items];
    }

    /** @param list<mixed> $items @param list<string> $languages @return list<array{url:string,label:array<string,string>}> */
    private function homepageItems(array $items, array $languages): array
    {
        if (count($items) > 20) {
            throw PublicationDraftException::invalid('homepage_count_exceeded');
        }
        $normalized = [];
        $urls = [];
        foreach ($items as $item) {
            if (!is_array($item)) {
                throw PublicationDraftException::invalid('homepage_invalid');
            }
            $url = $this->absoluteUri((string) ($item['url'] ?? ''));
            if (isset($urls[$url])) {
                throw PublicationDraftException::invalid('homepage_duplicate');
            }
            $urls[$url] = true;
            $label = $this->languageMap((array) ($item['label'] ?? []), $languages, 4096);
            if ($label === []) {
                throw PublicationDraftException::invalid('homepage_label_required');
            }
            $normalized[] = ['url' => $url, 'label' => $label];
        }

        return $normalized;
    }

    /** @param array<string,mixed> $values @param list<string> $languages @return array<string,string> */
    private function languageMap(array $values, array $languages, int $limit): array
    {
        $result = [];
        foreach ($values as $language => $value) {
            if (!is_string($language) || !in_array($language, $languages, true) || !is_string($value)) {
                throw PublicationDraftException::invalid('rights_language_invalid');
            }
            $value = trim(str_replace(["\r\n", "\r"], "\n", $value));
            if ($value === '' || !mb_check_encoding($value, 'UTF-8') || strlen($value) > $limit || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $value) === 1) {
                throw PublicationDraftException::invalid('rights_text_invalid');
            }
            $result[$language] = $value;
        }

        return $result;
    }

    private function reviewState(mixed $state): string
    {
        $state = strtoupper((string) $state);
        if (!in_array($state, ['UNREVIEWED', 'REVIEWED_PRESENT', 'REVIEWED_ABSENT'], true)) {
            throw PublicationDraftException::invalid('configuration_review_state_invalid');
        }

        return $state;
    }

    private function absoluteUri(string $uri): string
    {
        if ($uri === '' || strlen($uri) > 2048 || filter_var($uri, FILTER_VALIDATE_URL) === false) {
            throw PublicationDraftException::invalid('reviewed_uri_invalid');
        }
        $parts = parse_url($uri);
        if (!is_array($parts)
            || !in_array(strtolower((string) ($parts['scheme'] ?? '')), ['http', 'https'], true)
            || isset($parts['user']) || isset($parts['pass'])
            || !isset($parts['host']) || trim((string) $parts['host']) === '') {
            throw PublicationDraftException::invalid('reviewed_uri_invalid');
        }

        return $uri;
    }

    /** @param array<string,mixed> $configuration */
    private function replaceScopeChildren(int $scopeId, array $configuration): void
    {
        $homepageIds = $this->connection->fetchFirstColumn(
            'SELECT id FROM '.PublicationDraftRegistrySchema::HOMEPAGE.' WHERE rights_scope_id = :scope',
            ['scope' => $scopeId],
        );
        foreach ($homepageIds as $homepageId) {
            $this->connection->delete(PublicationDraftRegistrySchema::HOMEPAGE_LABEL, ['homepage_id' => (int) $homepageId]);
        }
        $this->connection->delete(PublicationDraftRegistrySchema::HOMEPAGE, ['rights_scope_id' => $scopeId]);
        $this->connection->delete(PublicationDraftRegistrySchema::STATEMENT_TEXT, ['rights_scope_id' => $scopeId]);
        $this->connection->delete(PublicationDraftRegistrySchema::PROVIDER_LABEL, ['rights_scope_id' => $scopeId]);

        foreach (['LABEL' => $configuration['requiredStatement']['label'], 'VALUE' => $configuration['requiredStatement']['value']] as $part => $values) {
            foreach ($values as $language => $value) {
                $this->connection->insert(PublicationDraftRegistrySchema::STATEMENT_TEXT, [
                    'rights_scope_id' => $scopeId,
                    'statement_part' => $part,
                    'language' => $language,
                    'value' => $value,
                ]);
            }
        }
        foreach ($configuration['provider']['label'] as $language => $value) {
            $this->connection->insert(PublicationDraftRegistrySchema::PROVIDER_LABEL, [
                'rights_scope_id' => $scopeId,
                'language' => $language,
                'value' => $value,
            ]);
        }
        foreach ([
            'PROVIDER' => $configuration['provider']['homepages'],
            'PUBLICATION' => $configuration['homepages']['items'],
        ] as $kind => $items) {
            foreach ($items as $position => $item) {
                $this->connection->insert(PublicationDraftRegistrySchema::HOMEPAGE, [
                    'rights_scope_id' => $scopeId,
                    'owner_kind' => $kind,
                    'position' => $position,
                    'url' => $item['url'],
                ]);
                $homepageId = (int) $this->connection->lastInsertId();
                foreach ($item['label'] as $language => $value) {
                    $this->connection->insert(PublicationDraftRegistrySchema::HOMEPAGE_LABEL, [
                        'homepage_id' => $homepageId,
                        'language' => $language,
                        'value' => $value,
                    ]);
                }
            }
        }
    }

    private function invalidateAffectedReviews(int $publicationId, string $scopeType, ?string $scopeUuid): void
    {
        if ($scopeType === 'VIEW') {
            $this->connection->delete(PublicationDraftRegistrySchema::VIEW_REVIEW, [
                'publication_id' => $publicationId,
                'view_uuid' => $this->store->binaryUuid((string) $scopeUuid),
            ], ['view_uuid' => ParameterType::BINARY]);

            return;
        }
        if ($scopeType === 'PUBLICATION') {
            // Exact effective-scope comparison is rechecked on read; removing
            // all evidence is conservative and cannot retain stale approval.
            $this->connection->delete(PublicationDraftRegistrySchema::VIEW_REVIEW, ['publication_id' => $publicationId]);

            return;
        }
        $this->connection->executeStatement(
            'DELETE FROM '.PublicationDraftRegistrySchema::VIEW_REVIEW.' WHERE publication_id = :publication AND view_uuid IN ('
            .'SELECT v.view_uuid FROM '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v INNER JOIN '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o ON o.id = v.object_selection_id '
            .'WHERE o.publication_id = :publication AND o.object_uuid = :object)',
            ['publication' => $publicationId, 'object' => $this->store->binaryUuid((string) $scopeUuid)],
            ['object' => ParameterType::BINARY],
        );
    }

    /** @return list<array{objectUuid:string,viewUuid:string}> */
    private function includedViews(int $publicationId): array
    {
        $views = [];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT o.object_uuid, v.view_uuid FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o INNER JOIN '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v ON v.object_selection_id = o.id '
            .'WHERE o.publication_id = :publication AND o.inclusion_state = :included AND v.inclusion_state = :included ORDER BY o.position, v.position',
            ['publication' => $publicationId, 'included' => 'INCLUDED'],
        ) as $row) {
            $views[] = [
                'objectUuid' => $this->store->uuidFromBinary($row['object_uuid']),
                'viewUuid' => $this->store->uuidFromBinary($row['view_uuid']),
            ];
        }

        return $views;
    }

    private function assertSelectedScopeEntity(int $publicationId, string $scopeType, string $uuid): void
    {
        $count = match ($scopeType) {
            'OBJECT' => (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' WHERE publication_id = :publication AND object_uuid = :uuid',
                ['publication' => $publicationId, 'uuid' => $this->store->binaryUuid($uuid)],
                ['uuid' => ParameterType::BINARY],
            ),
            'VIEW' => (int) $this->connection->fetchOne(
                'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v INNER JOIN '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o ON o.id = v.object_selection_id WHERE o.publication_id = :publication AND v.view_uuid = :uuid',
                ['publication' => $publicationId, 'uuid' => $this->store->binaryUuid($uuid)],
                ['uuid' => ParameterType::BINARY],
            ),
            default => 0,
        };
        if ($count !== 1) {
            throw PublicationDraftException::invalid('rights_scope_not_in_selection');
        }
    }

    /** @param array<string,mixed> $configuration */
    private function configurationIsReviewed(array $configuration): bool
    {
        return in_array($configuration['rightsReviewState'] ?? null, ['REVIEWED_WITH_RIGHTS', 'REVIEWED_WITHOUT_RIGHTS'], true)
            && in_array($configuration['requiredStatement']['reviewState'] ?? null, ['REVIEWED_PRESENT', 'REVIEWED_ABSENT'], true)
            && in_array($configuration['provider']['reviewState'] ?? null, ['REVIEWED_PRESENT', 'REVIEWED_ABSENT'], true)
            && in_array($configuration['homepages']['reviewState'] ?? null, ['REVIEWED_PRESENT', 'REVIEWED_ABSENT'], true);
    }

    /** @param array<string,mixed> $configuration */
    private function configurationDigest(array $configuration): string
    {
        $normalized = $this->sortRecursive($configuration);

        return hash('sha256', 'YENDA-PUBLICATION-RIGHTS-V1\0'.json_encode($normalized, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), true);
    }

    private function sortRecursive(mixed $value): mixed
    {
        if (!is_array($value)) {
            return $value;
        }
        if (array_is_list($value)) {
            return array_map($this->sortRecursive(...), $value);
        }
        ksort($value, SORT_STRING);
        foreach ($value as &$child) {
            $child = $this->sortRecursive($child);
        }
        unset($child);

        return $value;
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
