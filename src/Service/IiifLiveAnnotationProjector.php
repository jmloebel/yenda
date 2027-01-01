<?php

declare(strict_types=1);

namespace App\Service;

use Psr\Log\LoggerInterface;
use Ramsey\Uuid\Uuid;

/** Builds the private, read-only F3-T2 Layer/Web Annotation projection. */
final class IiifLiveAnnotationProjector
{
    private const MAX_DIAGNOSTICS_PER_REQUEST = 20;
    private const MAX_BODY_BYTES = 65536;
    private const MAX_FIELD_BYTES = 8192;
    private const MAX_FIELDS_PER_BODY = 500;

    private int $diagnosticCount = 0;
    private int $suppressedDiagnostics = 0;

    public function __construct(
        private readonly IiifLiveAnnotationReadModel $readModel,
        private readonly IiifLegacyLayerGeometry $geometry,
        private readonly IiifLiveMediaResolver $mediaResolver,
        private readonly IiifCanonicalOrigin $canonicalOrigin,
        private readonly LoggerInterface $logger,
    ) {
    }

    /** @param list<array<string,mixed>> $views @return array<int,true> */
    public function viewsWithAnnotations(int $projectId, array $views): array
    {
        $ids = [];
        foreach ($views as $view) {
            if (is_numeric($view['id'] ?? null)) {
                $ids[] = (int) $view['id'];
            }
        }
        $snapshot = $this->readModel->availabilitySnapshot($projectId, $ids);
        $available = [];
        foreach ($snapshot['layers'] as $layer) {
            $uuid = trim((string) ($layer['uuid'] ?? ''));
            $viewId = is_numeric($layer['view_id'] ?? null) ? (int) $layer['view_id'] : 0;
            $width = $this->positiveInteger($layer['width'] ?? null);
            $height = $this->positiveInteger($layer['height'] ?? null);
            if ($viewId > 0
                && (int) ($layer['project_id'] ?? 0) === $projectId
                && $this->isValidUuid($uuid)
                && ($snapshot['uuidCounts']['YLLayer|'.strtolower($uuid)] ?? 0) === 1
                && $width !== null
                && $height !== null
                && isset($this->geometry->project((string) ($layer['polygons'] ?? ''), $width, $height)['selector'])
            ) {
                $available[$viewId] = true;
            }
        }

        return $available;
    }

    /** @return array<string,mixed> */
    public function layerPage(int $projectId, string $viewUuid): array
    {
        $this->beginProjection();
        $origin = $this->origin();
        $snapshot = $this->readModel->snapshotForView($projectId, $viewUuid);
        [$view, $layers] = $this->resolveSnapshot($projectId, $viewUuid, null, $snapshot);
        $items = [];
        foreach ($layers as $layer) {
            $region = $this->regionAnnotation($origin, $projectId, $view, $layer, $snapshot);
            if ($region === null) {
                continue;
            }
            $items[] = $region;
            $link = $this->linkAnnotation($origin, $projectId, $view, $layer, $snapshot);
            if ($link !== null) {
                $items[] = $link;
            }
            foreach ($this->tagAnnotations($origin, $projectId, $view, $layer, $snapshot) as $tag) {
                $items[] = $tag;
            }
        }
        $this->flushDiagnosticSummary($projectId);

        return [
            '@context' => IiifLiveProjector::PRESENTATION_CONTEXT,
            'id' => $this->layerPageId($origin, $projectId, $view['uuid']),
            'type' => 'AnnotationPage',
            'items' => $items,
        ];
    }

    /** @return array<string,mixed> */
    public function region(int $projectId, string $layerUuid): array
    {
        return $this->directLayerAnnotation($projectId, $layerUuid, 'region');
    }

    /** @return array<string,mixed> */
    public function link(int $projectId, string $layerUuid): array
    {
        return $this->directLayerAnnotation($projectId, $layerUuid, 'link');
    }

    /** @return array<string,mixed> */
    public function tag(int $projectId, string $layerUuid, string $tagUuid): array
    {
        $this->beginProjection();
        $origin = $this->origin();
        $snapshot = $this->readModel->snapshotForLayer($projectId, $layerUuid);
        [$view, $layers] = $this->resolveSnapshot($projectId, null, $layerUuid, $snapshot);
        $layer = $layers[0] ?? null;
        if ($layer === null || $this->regionAnnotation($origin, $projectId, $view, $layer, $snapshot) === null) {
            throw IiifLiveProjectionException::notFound();
        }
        foreach ($this->tagAnnotations($origin, $projectId, $view, $layer, $snapshot) as $annotation) {
            if (strcasecmp($annotation['id'], $this->tagAnnotationId($origin, $projectId, $layer['uuid'], $tagUuid)) === 0) {
                $this->flushDiagnosticSummary($projectId);

                return ['@context' => IiifLiveProjector::PRESENTATION_CONTEXT] + $annotation;
            }
        }
        throw IiifLiveProjectionException::notFound();
    }

    /** @return array<string,mixed> */
    private function directLayerAnnotation(int $projectId, string $layerUuid, string $kind): array
    {
        $this->beginProjection();
        $origin = $this->origin();
        $snapshot = $this->readModel->snapshotForLayer($projectId, $layerUuid);
        [$view, $layers] = $this->resolveSnapshot($projectId, null, $layerUuid, $snapshot);
        $layer = $layers[0] ?? null;
        $annotation = $layer === null ? null : match ($kind) {
            'region' => $this->regionAnnotation($origin, $projectId, $view, $layer, $snapshot),
            'link' => $this->linkAnnotation($origin, $projectId, $view, $layer, $snapshot),
            default => null,
        };
        if ($annotation === null) {
            throw IiifLiveProjectionException::notFound();
        }
        $this->flushDiagnosticSummary($projectId);

        return ['@context' => IiifLiveProjector::PRESENTATION_CONTEXT] + $annotation;
    }

    /**
     * @return array{array<string,mixed>,list<array<string,mixed>>}
     */
    private function resolveSnapshot(
        int $projectId,
        ?string $viewUuid,
        ?string $layerUuid,
        ?array $snapshot,
    ): array {
        if ($snapshot === null || count($snapshot['viewMatches'] ?? []) !== 1) {
            throw IiifLiveProjectionException::notFound();
        }
        $row = $snapshot['viewMatches'][0];
        $view = $this->normalizeView($projectId, $row);
        if ($view === null
            || ($viewUuid !== null && strcasecmp($view['uuid'], $viewUuid) !== 0)
            || (($snapshot['linkedViewUuidCounts']['YLView|'.strtolower($view['uuid'])] ?? 0) !== 1)
            || (($snapshot['objectUuidCounts']['YLObject|'.strtolower($view['objectUuid'])] ?? 0) !== 1)
            || isset(($snapshot['trashIds'] ?? [])[$view['id']])
            || isset(($snapshot['trashIds'] ?? [])[$view['objectId']])
        ) {
            throw IiifLiveProjectionException::notFound();
        }
        $layers = $this->sortLayers($snapshot['layers'] ?? [], (string) ($row['sortorder'] ?? ''));
        $normalized = [];
        foreach ($layers as $layer) {
            $candidate = $this->normalizeLayer($projectId, $view, $layer, $snapshot);
            if ($candidate !== null && ($layerUuid === null || strcasecmp($candidate['uuid'], $layerUuid) === 0)) {
                $normalized[] = $candidate;
            }
        }
        if ($layerUuid !== null && (count($snapshot['layerMatches'] ?? []) !== 1 || count($normalized) !== 1)) {
            throw IiifLiveProjectionException::notFound();
        }

        return [$view, $normalized];
    }

    /** @return array<string,mixed>|null */
    private function normalizeView(int $projectId, array $row): ?array
    {
        $id = is_numeric($row['id'] ?? null) ? (int) $row['id'] : 0;
        $objectId = is_numeric($row['object_id'] ?? null) ? (int) $row['object_id'] : 0;
        $uuid = trim((string) ($row['uuid'] ?? ''));
        $objectUuid = trim((string) ($row['object_uuid'] ?? ''));
        $width = $this->positiveInteger($row['width'] ?? null);
        $height = $this->positiveInteger($row['height'] ?? null);
        if ($id < 1 || $objectId < 1 || !$this->isValidUuid($uuid) || !$this->isValidUuid($objectUuid)
            || $width === null || $height === null
            || (int) ($row['view_project_id'] ?? 0) !== $projectId
            || (int) ($row['object_project_id'] ?? 0) !== $projectId
            || (int) ($row['valid_object_id'] ?? 0) !== $objectId
        ) {
            return null;
        }
        $view = [
            'id' => $id,
            'uuid' => $uuid,
            'objectId' => $objectId,
            'objectUuid' => $objectUuid,
            'projectId' => $projectId,
            'width' => $width,
            'height' => $height,
            'hash' => (string) ($row['hash'] ?? ''),
            'filename' => (string) ($row['filename'] ?? ''),
        ];
        if ($this->mediaResolver->resolve($view) === null) {
            return null;
        }

        return $view;
    }

    /** @return array<string,mixed>|null */
    private function normalizeLayer(int $projectId, array $view, array $row, array $snapshot): ?array
    {
        $id = is_numeric($row['id'] ?? null) ? (int) $row['id'] : 0;
        $uuid = trim((string) ($row['uuid'] ?? ''));
        if ($id < 1 || (int) ($row['project_id'] ?? 0) !== $projectId || (int) ($row['view_id'] ?? 0) !== $view['id']
            || !$this->isValidUuid($uuid)
            || (($snapshot['layerUuidCounts']['YLLayer|'.strtolower($uuid)] ?? 0) !== 1)
            || isset(($snapshot['trashIds'] ?? [])[$id])
        ) {
            $this->diagnose('layer_relation_or_uuid_unrepresentable', $projectId, $id ?: null, 'layer');
            return null;
        }
        $geometry = $this->geometry->project((string) ($row['polygons'] ?? ''), $view['width'], $view['height']);
        if (!isset($geometry['selector'])) {
            $this->diagnose((string) ($geometry['reason'] ?? 'invalid_geometry'), $projectId, $id, 'layer');
            return null;
        }

        return [
            'id' => $id,
            'uuid' => $uuid,
            'linkId' => is_numeric($row['link_id'] ?? null) ? (int) $row['link_id'] : 0,
            'selector' => $geometry['selector'],
        ];
    }

    /** @return array<string,mixed>|null */
    private function regionAnnotation(string $origin, int $projectId, array $view, array $layer, array $snapshot): ?array
    {
        $bodies = $this->descriptionBodies($layer['id'], $snapshot);
        $annotation = [
            'id' => $this->regionAnnotationId($origin, $projectId, $layer['uuid']),
            'type' => 'Annotation',
            'motivation' => $bodies === [] ? 'highlighting' : 'describing',
            'target' => $this->regionTarget($origin, $projectId, $view, $layer['selector']),
        ];
        if ($bodies !== []) {
            $annotation['body'] = count($bodies) === 1 ? $bodies[0] : [
                'type' => 'Choice',
                'items' => $bodies,
            ];
        }

        return $annotation;
    }

    /** @return array<string,mixed>|null */
    private function linkAnnotation(string $origin, int $projectId, array $view, array $layer, array $snapshot): ?array
    {
        if ($layer['linkId'] < 1) {
            return null;
        }
        $matches = array_values(array_filter(
            $snapshot['destinations'] ?? [],
            static fn (array $row): bool => (int) ($row['id'] ?? 0) === $layer['linkId'],
        ));
        if (count($matches) !== 1) {
            $this->diagnose('link_destination_missing_or_ambiguous', $projectId, $layer['id'], 'layer');
            return null;
        }
        $destination = $matches[0];
        $destinationId = (int) $destination['id'];
        $destinationUuid = trim((string) ($destination['uuid'] ?? ''));
        $destinationType = (string) ($destination['base'] ?? '');
        if ((int) ($destination['project_id'] ?? 0) !== $projectId
            || !$this->isValidUuid($destinationUuid)
            || ($snapshot['destinationUuidCounts'][$destinationType.'|'.strtolower($destinationUuid)] ?? 0) !== 1
            || isset(($snapshot['trashIds'] ?? [])[$destinationId])
        ) {
            $this->diagnose('link_destination_unrepresentable', $projectId, $layer['id'], 'layer');
            return null;
        }
        $body = match ($destinationType) {
            'YLObject' => $this->objectLinkBody($origin, $projectId, $destination, $snapshot),
            'YLView' => $this->viewLinkBody($origin, $projectId, $destination, $snapshot),
            'YLLayer' => $this->layerLinkBody($origin, $projectId, $destination, $snapshot),
            default => null,
        };
        if ($body === null) {
            $this->diagnose('link_destination_type_or_state_unsupported', $projectId, $layer['id'], 'layer');
            return null;
        }

        return [
            'id' => $this->linkAnnotationId($origin, $projectId, $layer['uuid']),
            'type' => 'Annotation',
            'motivation' => 'linking',
            'body' => $body,
            'target' => $this->regionTarget($origin, $projectId, $view, $layer['selector']),
        ];
    }

    /** @return list<array<string,mixed>> */
    private function tagAnnotations(string $origin, int $projectId, array $view, array $layer, array $snapshot): array
    {
        $annotations = [];
        $seen = [];
        foreach ($snapshot['tags'] ?? [] as $tag) {
            if ((int) ($tag['layer_id'] ?? 0) !== $layer['id']) {
                continue;
            }
            $tagId = is_numeric($tag['tag_id'] ?? null) ? (int) $tag['tag_id'] : 0;
            $tagUuid = trim((string) ($tag['tag_uuid'] ?? ''));
            if ($tagId < 1 || (int) ($tag['tag_type'] ?? -1) !== 3
                || (int) ($tag['tag_project_id'] ?? 0) !== $projectId
                || (int) ($tag['layer_project_id'] ?? 0) !== $projectId
                || !$this->isValidUuid($tagUuid)
                || ($snapshot['tagUuidCounts']['YLGroup|'.strtolower($tagUuid)] ?? 0) !== 1
                || isset(($snapshot['trashIds'] ?? [])[$tagId])
                || isset($seen[strtolower($tagUuid)])
            ) {
                $this->diagnose('tag_membership_unrepresentable', $projectId, $layer['id'], 'layer');
                continue;
            }
            $seen[strtolower($tagUuid)] = true;
            $bodies = $this->tagBodies($tagId, $snapshot);
            if ($bodies === []) {
                $this->diagnose('tag_without_human_label', $projectId, $tagId, 'tag');
                continue;
            }
            $annotations[] = [
                'id' => $this->tagAnnotationId($origin, $projectId, $layer['uuid'], $tagUuid),
                'type' => 'Annotation',
                'motivation' => 'tagging',
                'body' => count($bodies) === 1 ? $bodies[0] : ['type' => 'Choice', 'items' => $bodies],
                'target' => $this->regionTarget($origin, $projectId, $view, $layer['selector']),
            ];
        }

        return $annotations;
    }

    /** @return list<array<string,mixed>> */
    private function descriptionBodies(int $layerId, array $snapshot): array
    {
        $rows = array_values(array_filter(
            $snapshot['metadata'] ?? [],
            static fn (array $row): bool => (int) ($row['owner_id'] ?? 0) === $layerId,
        ));
        $byLanguage = [];
        foreach ($rows as $row) {
            $language = trim((string) ($row['language'] ?? ''));
            if (!$this->isProjectLanguage($language, $snapshot['context'])) {
                if ($language !== '') {
                    $this->diagnose('invalid_or_unconfigured_metadata_language', (int) $snapshot['context']['projectId'], $layerId, 'layer');
                }
                continue;
            }
            $key = (string) ($row['keyname'] ?? '');
            $value = $this->plainText((string) ($row['value'] ?? ''), self::MAX_FIELD_BYTES, true);
            if ($key !== '' && $value !== '') {
                $byLanguage[$language][] = [
                    'key' => $key,
                    'value' => $value,
                    'recordId' => is_numeric($row['record_id'] ?? null) ? (int) $row['record_id'] : PHP_INT_MAX,
                    'entryId' => is_numeric($row['entry_id'] ?? null) ? (int) $row['entry_id'] : PHP_INT_MAX,
                ];
            }
        }

        $fieldOrder = $this->orderedFields($snapshot['context']);
        $fieldByKey = [];
        $rankByKey = [];
        foreach ($fieldOrder as $rank => $field) {
            $fieldByKey[$field['key']] = $field;
            $rankByKey[$field['key']] = $rank;
        }
        $bodies = [];
        foreach ($this->orderedLanguages($snapshot['context'], array_keys($byLanguage)) as $language) {
            if (!isset($byLanguage[$language])) {
                continue;
            }
            $entries = $byLanguage[$language];
            usort($entries, static function (array $left, array $right) use ($rankByKey): int {
                $leftRank = $rankByKey[$left['key']] ?? PHP_INT_MAX;
                $rightRank = $rankByKey[$right['key']] ?? PHP_INT_MAX;

                return ($leftRank <=> $rightRank)
                    ?: ($left['recordId'] <=> $right['recordId'])
                    ?: ($left['entryId'] <=> $right['entryId']);
            });
            $lines = [];
            foreach ($entries as $entry) {
                if (count($lines) >= self::MAX_FIELDS_PER_BODY) {
                    break;
                }
                $field = $fieldByKey[$entry['key']] ?? [
                    'key' => $entry['key'],
                    'tag' => str_contains($entry['key'], '.') ? substr($entry['key'], strrpos($entry['key'], '.') + 1) : $entry['key'],
                    'names' => [],
                ];
                $lines[] = $this->fieldLabel($field, $language).': '.$entry['value'];
            }
            if ($lines === []) {
                continue;
            }
            $value = $this->bounded(implode("\n", $lines), self::MAX_BODY_BYTES);
            if ($value !== '') {
                $bodies[] = ['type' => 'TextualBody', 'value' => $value, 'format' => 'text/plain', 'language' => $language];
            }
        }

        return $bodies;
    }

    /** @return list<array<string,mixed>> */
    private function tagBodies(int $tagId, array $snapshot): array
    {
        $labels = [];
        foreach ($snapshot['tagTitles'] ?? [] as $row) {
            if ((int) ($row['owner_id'] ?? 0) !== $tagId) {
                continue;
            }
            $language = trim((string) ($row['language'] ?? ''));
            if (!$this->isProjectLanguage($language, $snapshot['context'])) {
                continue;
            }
            $value = $this->plainText((string) ($row['value'] ?? ''), self::MAX_FIELD_BYTES, true);
            if ($value !== '' && !isset($labels[$language])) {
                $labels[$language] = $value;
            }
        }
        $bodies = [];
        foreach ($this->orderedLanguages($snapshot['context'], array_keys($labels)) as $language) {
            if (isset($labels[$language])) {
                $bodies[] = ['type' => 'TextualBody', 'value' => $labels[$language], 'format' => 'text/plain', 'language' => $language];
            }
        }

        return $bodies;
    }

    /** @return list<array{key:string,tag:string,namespace:string,names:array<string,string>}> */
    private function orderedFields(array $context): array
    {
        $templates = [];
        foreach ($context['templateRows'] ?? [] as $row) {
            if (!is_numeric($row['template_id'] ?? null) || !is_numeric($row['set_id'] ?? null)) {
                continue;
            }
            $templateId = (int) $row['template_id'];
            $setId = (int) $row['set_id'];
            $templates[$templateId]['id'] = $templateId;
            $templates[$templateId]['namespace'] = (string) ($row['namespaceprefix'] ?? '');
            $templates[$templateId]['sortorder'] = (string) ($row['field_sortorder'] ?? '');
            $templates[$templateId]['sets'][$setId]['id'] = $setId;
            $templates[$templateId]['sets'][$setId]['tag'] = (string) ($row['tagname'] ?? '');
            if (is_string($row['display_language'] ?? null) && is_string($row['displayname'] ?? null)) {
                $templates[$templateId]['sets'][$setId]['names'][trim($row['display_language'])] = $row['displayname'];
            }
        }
        $templates = $this->sortByIdOrder(array_values($templates), (string) ($context['templateSortOrder'] ?? ''));
        $fields = [];
        foreach ($templates as $template) {
            $sets = $this->sortByIdOrder(array_values($template['sets'] ?? []), (string) ($template['sortorder'] ?? ''));
            foreach ($sets as $set) {
                $namespace = trim((string) ($template['namespace'] ?? ''));
                $tag = trim((string) ($set['tag'] ?? ''));
                if ($namespace !== '' && $tag !== '') {
                    $fields[] = [
                        'key' => $namespace.'.'.$tag,
                        'tag' => $tag,
                        'namespace' => $namespace,
                        'names' => $set['names'] ?? [],
                    ];
                }
            }
        }

        return $fields;
    }

    /** @param list<array<string,mixed>> $items @return list<array<string,mixed>> */
    private function sortByIdOrder(array $items, string $sortOrder): array
    {
        $target = 0;
        foreach (explode(',', $sortOrder) as $rawId) {
            if (!ctype_digit(trim($rawId))) {
                continue;
            }
            $wanted = (int) trim($rawId);
            foreach ($items as $index => $item) {
                if ((int) ($item['id'] ?? 0) !== $wanted) {
                    continue;
                }
                if ($index !== $target) {
                    $selected = $items[$index];
                    array_splice($items, $index, 1);
                    array_splice($items, $target, 0, [$selected]);
                }
                ++$target;
                break;
            }
        }

        return $items;
    }

    private function fieldLabel(array $field, string $language): string
    {
        $names = $field['names'] ?? [];
        $value = is_string($names[$language] ?? null) ? trim($names[$language]) : '';
        if ($value === '') {
            $value = trim((string) ($field['tag'] ?? ''));
        }

        $value = $value !== '' ? $value : (string) ($field['key'] ?? 'Metadata');

        return $this->plainText($value, 512, false) ?: 'Metadata';
    }

    private function objectLinkBody(string $origin, int $projectId, array $destination, array $snapshot): ?array
    {
        if (!is_numeric($destination['object_row_id'] ?? null)) {
            return null;
        }
        foreach ($snapshot['linkedObjectViews'] ?? [] as $viewRow) {
            if ((int) ($viewRow['object_id'] ?? 0) !== (int) $destination['id']) {
                continue;
            }
            if ($this->eligibleDestinationView($projectId, $viewRow, $snapshot, 'view_uuid')) {
                return ['id' => $this->manifestId($origin, $projectId, (string) $destination['uuid']), 'type' => 'Manifest'];
            }
        }

        return null;
    }

    private function viewLinkBody(string $origin, int $projectId, array $destination, array $snapshot): ?array
    {
        if (!$this->eligibleDestinationView($projectId, [
            'view_id' => $destination['id'] ?? null,
            'view_uuid' => $destination['uuid'] ?? null,
            'view_project_id' => $destination['project_id'] ?? null,
            'object_id' => $destination['view_object_id'] ?? null,
            'valid_object_id' => $destination['valid_view_object_id'] ?? null,
            'object_project_id' => $destination['view_object_project_id'] ?? null,
            'object_uuid' => $destination['view_object_uuid'] ?? null,
            'width' => $destination['view_width'] ?? null,
            'height' => $destination['view_height'] ?? null,
            'hash' => $destination['view_hash'] ?? null,
            'filename' => $destination['view_filename'] ?? null,
        ], $snapshot, 'view_uuid')) {
            return null;
        }

        return [
            'type' => 'SpecificResource',
            'source' => [
                'id' => $this->canvasId($origin, $projectId, (string) $destination['uuid']),
                'type' => 'Canvas',
                'partOf' => [[
                    'id' => $this->manifestId($origin, $projectId, (string) $destination['view_object_uuid']),
                    'type' => 'Manifest',
                ]],
            ],
        ];
    }

    private function layerLinkBody(string $origin, int $projectId, array $destination, array $snapshot): ?array
    {
        $viewRow = [
            'view_id' => $destination['layer_view_id'] ?? null,
            'view_uuid' => $destination['layer_view_uuid'] ?? null,
            'view_project_id' => $destination['layer_view_project_id'] ?? null,
            'object_id' => $destination['layer_object_id'] ?? null,
            'valid_object_id' => $destination['valid_layer_object_id'] ?? null,
            'object_project_id' => $destination['layer_object_project_id'] ?? null,
            'object_uuid' => $destination['layer_object_uuid'] ?? null,
            'width' => $destination['layer_view_width'] ?? null,
            'height' => $destination['layer_view_height'] ?? null,
            'hash' => $destination['layer_view_hash'] ?? null,
            'filename' => $destination['layer_view_filename'] ?? null,
        ];
        if (!$this->eligibleDestinationView($projectId, $viewRow, $snapshot, 'view_uuid')) {
            return null;
        }
        $width = $this->positiveInteger($viewRow['width']);
        $height = $this->positiveInteger($viewRow['height']);
        if ($width === null || $height === null) {
            return null;
        }
        $geometry = $this->geometry->project((string) ($destination['layer_polygons'] ?? ''), $width, $height);
        if (!isset($geometry['selector'])) {
            return null;
        }

        return [
            'type' => 'SpecificResource',
            'source' => [
                'id' => $this->canvasId($origin, $projectId, (string) $viewRow['view_uuid']),
                'type' => 'Canvas',
                'partOf' => [[
                    'id' => $this->manifestId($origin, $projectId, (string) $viewRow['object_uuid']),
                    'type' => 'Manifest',
                ]],
            ],
            'selector' => $geometry['selector'],
        ];
    }

    private function eligibleDestinationView(int $projectId, array $row, array $snapshot, string $uuidField): bool
    {
        $viewId = is_numeric($row['view_id'] ?? null) ? (int) $row['view_id'] : 0;
        $objectId = is_numeric($row['object_id'] ?? null) ? (int) $row['object_id'] : 0;
        $uuid = trim((string) ($row[$uuidField] ?? ''));
        $objectUuid = trim((string) ($row['object_uuid'] ?? ''));
        $width = $this->positiveInteger($row['width'] ?? null);
        $height = $this->positiveInteger($row['height'] ?? null);
        if ($viewId < 1 || $objectId < 1 || !$this->isValidUuid($uuid) || !$this->isValidUuid($objectUuid)
            || (int) ($row['view_project_id'] ?? 0) !== $projectId
            || (int) ($row['object_project_id'] ?? 0) !== $projectId
            || (int) ($row['valid_object_id'] ?? 0) !== $objectId
            || ($snapshot['linkedViewUuidCounts']['YLView|'.strtolower($uuid)] ?? 0) !== 1
            || ($snapshot['objectUuidCounts']['YLObject|'.strtolower($objectUuid)] ?? 0) !== 1
            || isset(($snapshot['trashIds'] ?? [])[$viewId])
            || isset(($snapshot['trashIds'] ?? [])[$objectId])
            || $width === null || $height === null
        ) {
            return false;
        }
        $view = [
            'id' => $viewId,
            'projectId' => $projectId,
            'hash' => (string) ($row['hash'] ?? ''),
            'filename' => (string) ($row['filename'] ?? ''),
            'width' => $width,
            'height' => $height,
        ];

        return $this->mediaResolver->resolve($view) !== null;
    }

    /** @return array<string,mixed> */
    private function regionTarget(string $origin, int $projectId, array $view, array $selector): array
    {
        return [
            'type' => 'SpecificResource',
            'source' => [
                'id' => $this->canvasId($origin, $projectId, $view['uuid']),
                'type' => 'Canvas',
                'partOf' => [[
                    'id' => $this->manifestId($origin, $projectId, $view['objectUuid']),
                    'type' => 'Manifest',
                ]],
            ],
            'selector' => $selector,
        ];
    }

    /** @param list<array<string,mixed>> $rows @return list<array<string,mixed>> */
    private function sortLayers(array $rows, string $sortOrder): array
    {
        $target = 0;
        foreach (explode(',', $sortOrder) as $rawId) {
            $rawId = trim($rawId);
            if (!ctype_digit($rawId) || (int) $rawId < 1) {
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

    private function plainText(string $value, int $limit, bool $preserveBreaks): string
    {
        $value = str_replace(["\r\n", "\r"], "\n", $value);
        if (str_contains($value, '{#}')) {
            $tokens = explode('{#}', $value);
            if (($tokens[0] ?? null) === '') {
                array_shift($tokens);
            }
            $text = '';
            for ($index = 1; $index < count($tokens); $index += 2) {
                $text .= str_replace('{\\#}', '{#}', $tokens[$index]);
            }
            $value = $text;
        }
        $value = html_entity_decode($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $value = strip_tags($value);
        if ($preserveBreaks) {
            $lines = array_map(
                static fn (string $line): string => trim((string) preg_replace('/[\t\x0B\f ]+/u', ' ', $line)),
                explode("\n", $value),
            );
            $value = implode("\n", $lines);
            $value = preg_replace('/\n{3,}/u', "\n\n", $value) ?? '';
        } else {
            $value = preg_replace('/\s+/u', ' ', $value) ?? '';
        }

        return $this->bounded(trim($value), $limit);
    }

    private function bounded(string $value, int $limit): string
    {
        if (strlen($value) <= $limit) {
            return $value;
        }
        if (function_exists('mb_strcut')) {
            return rtrim(mb_strcut($value, 0, max(0, $limit - 3), 'UTF-8')).'...';
        }

        return rtrim(substr($value, 0, max(0, $limit - 3))).'...';
    }

    /** @param list<string> $available @return list<string> */
    private function orderedLanguages(array $context, array $available): array
    {
        $ordered = [];
        foreach (array_merge([(string) ($context['defaultLanguage'] ?? '')], $context['languages'] ?? [], $available) as $language) {
            $language = trim((string) $language);
            if ($language !== '' && !in_array($language, $ordered, true)) {
                $ordered[] = $language;
            }
        }

        return $ordered;
    }

    private function isLanguageTag(string $language): bool
    {
        if (preg_match('/\A(?:x(?:-[A-Za-z0-9]{1,8})+|(?:[A-Za-z]{2,3}(?:-[A-Za-z]{3}){0,3}|[A-Za-z]{4}|[A-Za-z]{5,8})(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?(?:-[A-Za-z0-9]{5,8}|-[0-9][A-Za-z0-9]{3})*(?:-[0-9A-WY-Za-wy-z](?:-[A-Za-z0-9]{2,8})+)*(?:-x(?:-[A-Za-z0-9]{1,8})+)?)\z/D', $language) === 1) {
            return true;
        }

        return in_array(strtolower($language), [
            'art-lojban', 'cel-gaulish', 'en-gb-oed', 'i-ami', 'i-bnn', 'i-default',
            'i-enochian', 'i-hak', 'i-klingon', 'i-lux', 'i-mingo', 'i-navajo',
            'i-pwn', 'i-tao', 'i-tay', 'i-tsu', 'no-bok', 'no-nyn', 'sgn-be-fr',
            'sgn-be-nl', 'sgn-ch-de', 'zh-guoyu', 'zh-hakka', 'zh-min', 'zh-min-nan',
            'zh-xiang',
        ], true);
    }

    /** @param array<string,mixed> $context */
    private function isProjectLanguage(string $language, array $context): bool
    {
        return $this->isLanguageTag($language)
            && in_array($language, $context['languages'] ?? [], true);
    }

    private function isValidUuid(string $uuid): bool
    {
        return strlen($uuid) === 36
            && preg_match('/\A[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z/iD', $uuid) === 1
            && Uuid::isValid($uuid);
    }

    private function positiveInteger(mixed $value): ?int
    {
        if (!is_numeric($value)) {
            return null;
        }
        $number = (float) $value;

        return is_finite($number) && $number >= 1 && floor($number) === $number && $number <= PHP_INT_MAX ? (int) $number : null;
    }

    private function origin(): string
    {
        try {
            return $this->canonicalOrigin->get();
        } catch (\Throwable) {
            $this->logger->critical('Private live IIIF projection is disabled by invalid canonical-origin configuration.');
            throw IiifLiveProjectionException::unavailable();
        }
    }

    private function manifestId(string $origin, int $projectId, string $uuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/object/'.$uuid.'/manifest';
    }

    private function canvasId(string $origin, int $projectId, string $uuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/view/'.$uuid.'/canvas';
    }

    private function layerPageId(string $origin, int $projectId, string $uuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/view/'.$uuid.'/annotation-page/layers';
    }

    private function regionAnnotationId(string $origin, int $projectId, string $uuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/layer/'.$uuid.'/annotation';
    }

    private function linkAnnotationId(string $origin, int $projectId, string $uuid): string
    {
        return $this->regionAnnotationId($origin, $projectId, $uuid).'/link';
    }

    private function tagAnnotationId(string $origin, int $projectId, string $layerUuid, string $tagUuid): string
    {
        return $this->regionAnnotationId($origin, $projectId, $layerUuid).'/tag/'.$tagUuid;
    }

    private function beginProjection(): void
    {
        $this->diagnosticCount = 0;
        $this->suppressedDiagnostics = 0;
    }

    private function diagnose(string $reason, int $projectId, ?int $entityId, string $entityType): void
    {
        if ($this->diagnosticCount >= self::MAX_DIAGNOSTICS_PER_REQUEST) {
            ++$this->suppressedDiagnostics;
            return;
        }
        ++$this->diagnosticCount;
        $this->logger->warning('Private live IIIF annotation omitted or rejected.', [
            'reason' => $reason,
            'projectID' => $projectId,
            'entityType' => $entityType,
            'entityID' => $entityId,
        ]);
    }

    private function flushDiagnosticSummary(int $projectId): void
    {
        if ($this->suppressedDiagnostics > 0) {
            $this->logger->warning('Additional private live IIIF annotation diagnostics were suppressed.', [
                'projectID' => $projectId,
                'suppressed' => $this->suppressedDiagnostics,
            ]);
        }
    }
}
