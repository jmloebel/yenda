<?php

declare(strict_types=1);

namespace App\Service;

use Doctrine\DBAL\Connection;

/** Recomputes draft readiness from current live source and explicit decisions. */
final class PublicationDraftValidator
{
    public function __construct(
        private readonly Connection $connection,
        private readonly PublicationDraftStore $store,
        private readonly PublicationDependencyAnalyzer $dependencies,
        private readonly PublicationRightsReviewService $rights,
        private readonly PublicationDraftSourceReadModel $source,
    ) {
    }

    /** @return array<string,mixed> */
    public function validateDraft(string $publicationUuid, int $actorUserId): array
    {
        $publication = $this->store->publication($publicationUuid, $actorUserId);
        if ((string) $publication['lifecycle_state'] !== 'ACTIVE') {
            throw PublicationDraftException::discarded();
        }
        $issues = [];
        $labels = (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM '.PublicationDraftRegistrySchema::TEXT.' WHERE publication_id = :publication AND field_kind = :label AND TRIM(value) <> :empty',
            ['publication' => (int) $publication['id'], 'label' => 'LABEL', 'empty' => ''],
        );
        if ($labels < 1) {
            $issues[] = $this->issue('PUBLICATION_LABEL_REQUIRED', 'PUBLICATION', $publicationUuid);
        }
        $selection = $this->selectionRows((int) $publication['id']);
        if ($selection['objects'] === []) {
            $issues[] = $this->issue('PUBLICATION_OBJECT_REQUIRED', 'PUBLICATION', $publicationUuid);
        }
        $snapshot = $this->source->snapshot((int) $publication['local_project_id']);
        foreach ($selection['allObjects'] as $objectUuid) {
            if (count($snapshot['objects']['byUuid'][$objectUuid] ?? []) !== 1) {
                $issues[] = $this->issue('OBJECT_MISSING_OR_AMBIGUOUS', 'OBJECT', $objectUuid);
            }
        }
        foreach ($selection['allViews'] as $viewUuid) {
            if (count($snapshot['views']['byUuid'][$viewUuid] ?? []) !== 1) {
                $issues[] = $this->issue('VIEW_MISSING_OR_AMBIGUOUS', 'VIEW', $viewUuid);
            }
        }
        foreach ($selection['allLayers'] as $layerUuid) {
            if (count($snapshot['layers']['byUuid'][$layerUuid] ?? []) !== 1) {
                $issues[] = $this->issue('LAYER_MISSING_OR_AMBIGUOUS', 'LAYER', $layerUuid);
            }
        }
        $dependency = $this->dependencies->analyzeDependencies($publicationUuid, $actorUserId);
        foreach ($dependency['issues'] as $issue) {
            $issues[] = $issue;
        }
        if ($dependency['unresolvedCount'] > 0) {
            $issues[] = [
                'code' => 'DEPENDENCY_REVIEW_INCOMPLETE',
                'entityType' => 'PUBLICATION',
                'entityUuid' => $publicationUuid,
                'blocking' => true,
                'count' => $dependency['unresolvedCount'],
            ];
        }
        $rights = $this->rights->getDraftReviewSummary($publicationUuid, $actorUserId);
        if ($rights['confirmedViews'] !== $rights['totalViews'] || $rights['totalViews'] < 1) {
            $issues[] = [
                'code' => 'VIEW_RIGHTS_REVIEW_INCOMPLETE',
                'entityType' => 'PUBLICATION',
                'entityUuid' => $publicationUuid,
                'blocking' => true,
                'count' => $rights['totalViews'] - $rights['confirmedViews'],
            ];
        }

        $workflow = 'DRAFT';
        if ($selection['objects'] !== []) {
            $workflow = $dependency['unresolvedCount'] > 0 || $dependency['issues'] !== []
                ? 'DEPENDENCY_REVIEW'
                : ($rights['confirmedViews'] !== $rights['totalViews'] || $rights['totalViews'] < 1 ? 'RIGHTS_REVIEW' : 'SELECTING');
        }
        if ($issues === []) {
            $workflow = 'READY_FOR_CANDIDATE';
        }

        return [
            'publicationUuid' => $publicationUuid,
            'draftVersion' => (int) $publication['draft_version'],
            'workflowState' => $workflow,
            'readyForCandidate' => $issues === [],
            'issues' => $issues,
            'dependencySummary' => [
                'total' => count($dependency['dependencies']),
                'unresolved' => $dependency['unresolvedCount'],
            ],
            'rightsSummary' => [
                'totalViews' => $rights['totalViews'],
                'confirmedViews' => $rights['confirmedViews'],
            ],
            'sourceIsMutable' => true,
            'requiresT4dRevalidation' => true,
        ];
    }

    /** @return array{objects:list<string>,views:list<string>,layers:list<string>,allObjects:list<string>,allViews:list<string>,allLayers:list<string>} */
    private function selectionRows(int $publicationId): array
    {
        $selection = [
            'objects' => [],
            'views' => [],
            'layers' => [],
            'allObjects' => [],
            'allViews' => [],
            'allLayers' => [],
        ];
        foreach ($this->connection->fetchAllAssociative(
            'SELECT o.object_uuid, o.inclusion_state AS object_state, v.view_uuid, v.inclusion_state AS view_state, '
            .'l.layer_uuid, l.inclusion_state AS layer_state FROM '.PublicationDraftRegistrySchema::OBJECT_SELECTION.' o '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::VIEW_SELECTION.' v ON v.object_selection_id = o.id '
            .'LEFT JOIN '.PublicationDraftRegistrySchema::LAYER_SELECTION.' l ON l.view_selection_id = v.id '
            .'WHERE o.publication_id = :publication',
            ['publication' => $publicationId],
        ) as $row) {
            $objectUuid = $this->store->uuidFromBinary($row['object_uuid']);
            $selection['allObjects'][$objectUuid] = $objectUuid;
            $objectIncluded = $row['object_state'] === 'INCLUDED';
            if ($objectIncluded) {
                $selection['objects'][$objectUuid] = $objectUuid;
            }
            if ($row['view_uuid'] !== null) {
                $viewUuid = $this->store->uuidFromBinary($row['view_uuid']);
                $selection['allViews'][$viewUuid] = $viewUuid;
                $viewIncluded = $objectIncluded && $row['view_state'] === 'INCLUDED';
                if ($viewIncluded) {
                    $selection['views'][$viewUuid] = $viewUuid;
                }
            } else {
                $viewIncluded = false;
            }
            if ($row['layer_uuid'] !== null) {
                $layerUuid = $this->store->uuidFromBinary($row['layer_uuid']);
                $selection['allLayers'][$layerUuid] = $layerUuid;
                if ($viewIncluded && $row['layer_state'] === 'INCLUDED') {
                    $selection['layers'][$layerUuid] = $layerUuid;
                }
            }
        }
        foreach ($selection as &$uuids) {
            $uuids = array_values($uuids);
        }
        unset($uuids);

        return $selection;
    }

    /** @return array{code:string,entityType:string,entityUuid:string,blocking:bool} */
    private function issue(string $code, string $type, string $uuid): array
    {
        return ['code' => $code, 'entityType' => $type, 'entityUuid' => $uuid, 'blocking' => true];
    }
}
