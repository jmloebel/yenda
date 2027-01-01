<?php

declare(strict_types=1);

namespace App\Service;

use Psr\Log\LoggerInterface;
use Ramsey\Uuid\Uuid;

/** Builds the deliberately small F3-T1 Presentation 3 projection. */
final class IiifLiveProjector
{
    public const PRESENTATION_CONTEXT = 'http://iiif.io/api/presentation/3/context.json';
    private const MAX_DIAGNOSTICS_PER_REQUEST = 20;

    private int $diagnosticCount = 0;
    private int $suppressedDiagnostics = 0;

    public function __construct(
        private readonly IiifLiveReadModel $readModel,
        private readonly IiifLiveAnnotationProjector $annotationProjector,
        private readonly IiifLiveMediaResolver $mediaResolver,
        private readonly IiifCanonicalOrigin $canonicalOrigin,
        private readonly LoggerInterface $logger,
    ) {
    }

    /** @return array<string,mixed> */
    public function collection(int $projectId): array
    {
        $this->beginProjection();
        $origin = $this->origin();
        $snapshot = $this->readModel->collectionSnapshot($projectId);
        if ($snapshot === null) {
            throw IiifLiveProjectionException::notFound();
        }

        $objects = $this->normalizeObjects($snapshot['objects']);
        $objectUuidCounts = $this->uuidCounts($objects, 'uuid');
        $viewUuidCounts = $this->projectViewUuidCounts($snapshot['contents'], $projectId);
        $contentsByObject = $this->contentsByObject($snapshot['contents']);
        $items = [];

        foreach ($objects as $object) {
            $objectId = $object['id'];
            if (!$this->isValidUuid($object['uuid'])
                || ($objectUuidCounts[strtolower($object['uuid'])] ?? 0) !== 1
            ) {
                $this->diagnose('object_uuid_unrepresentable', $projectId, $objectId, 'object');
                continue;
            }
            if (isset($snapshot['trashIds'][$objectId])) {
                continue;
            }

            $views = $this->eligibleViewsForObject(
                $projectId,
                $object,
                $contentsByObject[$objectId] ?? [],
                $viewUuidCounts,
                $snapshot['trashIds'],
            );
            if ($views === []) {
                $this->diagnose('object_without_eligible_view', $projectId, $objectId, 'object');
                continue;
            }

            $items[] = [
                'id' => $this->manifestId($origin, $projectId, $object['uuid']),
                'type' => 'Manifest',
                'label' => $this->objectLabel($projectId, $object, $views, $snapshot['titles'], $snapshot['context']),
            ];
        }

        $this->flushDiagnosticSummary($projectId);

        return [
            '@context' => self::PRESENTATION_CONTEXT,
            'id' => $this->collectionId($origin, $projectId),
            'type' => 'Collection',
            'label' => $this->projectLabel($projectId, $snapshot['context']),
            'items' => $items,
        ];
    }

    /** @return array<string,mixed> */
    public function manifest(int $projectId, string $objectUuid): array
    {
        $this->beginProjection();
        $origin = $this->origin();
        $snapshot = $this->readModel->objectSnapshot($projectId, $objectUuid);
        if ($snapshot === null || count($snapshot['matches']) !== 1) {
            $this->diagnose('object_uuid_unresolvable', $projectId, null, 'object');
            throw IiifLiveProjectionException::notFound();
        }

        $objects = $this->normalizeObjects($snapshot['matches']);
        $object = $objects[0] ?? null;
        if (!is_array($object)
            || !$this->isValidUuid($object['uuid'])
            || strcasecmp($object['uuid'], $objectUuid) !== 0
        ) {
            $this->diagnose('object_uuid_invalid', $projectId, $object['id'] ?? null, 'object');
            throw IiifLiveProjectionException::notFound();
        }
        if (isset($snapshot['trashIds'][$object['id']])) {
            throw IiifLiveProjectionException::notFound();
        }

        $views = $this->eligibleViewsForObject(
            $projectId,
            $object,
            $snapshot['contents'],
            $snapshot['viewUuidCounts'],
            $snapshot['trashIds'],
        );
        if ($views === []) {
            $this->diagnose('manifest_without_eligible_view', $projectId, $object['id'], 'object');
            throw IiifLiveProjectionException::unrepresentable();
        }

        $annotatedViews = $this->annotationProjector->viewsWithAnnotations($projectId, $views);

        $manifest = [
            '@context' => self::PRESENTATION_CONTEXT,
            'id' => $this->manifestId($origin, $projectId, $object['uuid']),
            'type' => 'Manifest',
            'label' => $this->objectLabel($projectId, $object, $views, $snapshot['titles'], $snapshot['context']),
            'items' => array_map(
                fn (array $view): array => $this->canvasResource(
                    $origin,
                    $projectId,
                    $view,
                    $snapshot['titles'],
                    $snapshot['context'],
                    false,
                    isset($annotatedViews[$view['id']]),
                ),
                $views,
            ),
        ];

        $defaultViewId = $object['defaultViewId'];
        foreach ($views as $view) {
            if ($defaultViewId > 0 && $view['id'] === $defaultViewId) {
                $manifest['start'] = [
                    'id' => $this->canvasId($origin, $projectId, $view['uuid']),
                    'type' => 'Canvas',
                ];
                break;
            }
        }

        $this->flushDiagnosticSummary($projectId);

        return $manifest;
    }

    /** @return array<string,mixed> */
    public function canvas(int $projectId, string $viewUuid): array
    {
        [$origin, $view, $titles, $context] = $this->resolveView($projectId, $viewUuid);
        $annotatedViews = $this->annotationProjector->viewsWithAnnotations($projectId, [$view]);

        return $this->canvasResource($origin, $projectId, $view, $titles, $context, true, isset($annotatedViews[$view['id']]));
    }

    /** @return array<string,mixed> */
    public function paintingPage(int $projectId, string $viewUuid): array
    {
        [$origin, $view] = $this->resolveView($projectId, $viewUuid);

        return $this->paintingPageResource($origin, $projectId, $view, true);
    }

    /** @return array<string,mixed> */
    public function paintingAnnotation(int $projectId, string $viewUuid): array
    {
        [$origin, $view] = $this->resolveView($projectId, $viewUuid);
        $annotation = $this->paintingPageResource($origin, $projectId, $view, false)['items'][0];

        return ['@context' => self::PRESENTATION_CONTEXT] + $annotation;
    }

    /** @return array{path:string,mediaType:'image/jpeg'} */
    public function image(int $projectId, string $viewUuid): array
    {
        [, $view] = $this->resolveView($projectId, $viewUuid);

        return $view['media'];
    }

    /**
     * @return array{0:string,1:array<string,mixed>,2:array<int,array<string,array<string,string>>>,3:array<string,mixed>}
     */
    private function resolveView(int $projectId, string $viewUuid): array
    {
        $this->beginProjection();
        $origin = $this->origin();
        $snapshot = $this->readModel->viewSnapshot($projectId, $viewUuid);
        if ($snapshot === null || count($snapshot['matches']) !== 1) {
            $this->diagnose('view_uuid_unresolvable', $projectId, null, 'view');
            throw IiifLiveProjectionException::notFound();
        }

        $row = $snapshot['matches'][0];
        $viewId = is_numeric($row['id'] ?? null) ? (int) $row['id'] : 0;
        $storedUuid = trim((string) ($row['uuid'] ?? ''));
        if ($viewId < 1
            || !$this->isValidUuid($storedUuid)
            || strcasecmp($storedUuid, $viewUuid) !== 0
            || (int) ($row['view_project_id'] ?? 0) !== $projectId
            || (int) ($row['object_project_id'] ?? 0) !== $projectId
            || (int) ($row['valid_object_id'] ?? 0) !== (int) ($row['object_id'] ?? 0)
            || isset($snapshot['trashIds'][$viewId])
            || isset($snapshot['trashIds'][(int) ($row['object_id'] ?? 0)])
        ) {
            $this->diagnose('view_relation_unrepresentable', $projectId, $viewId ?: null, 'view');
            throw IiifLiveProjectionException::notFound();
        }

        $view = $this->normalizeEligibleViewRow($projectId, $row);
        if ($view === null) {
            $hasValidDimensions = $this->positiveInteger($row['width'] ?? null) !== null
                && $this->positiveInteger($row['height'] ?? null) !== null;
            $this->diagnose(
                $hasValidDimensions ? 'view_media_unavailable' : 'view_dimensions_invalid',
                $projectId,
                $viewId,
                'view',
            );
            throw $hasValidDimensions
                ? IiifLiveProjectionException::notFound()
                : IiifLiveProjectionException::unrepresentable();
        }

        return [$origin, $view, $snapshot['titles'], $snapshot['context']];
    }

    /**
     * @param list<array<string,mixed>> $rows
     * @return list<array{id:int,uuid:string,defaultViewId:int,sortOrder:string}>
     */
    private function normalizeObjects(array $rows): array
    {
        $objects = [];
        foreach ($rows as $row) {
            if (!is_numeric($row['id'] ?? null)) {
                continue;
            }
            $objects[] = [
                'id' => (int) $row['id'],
                'uuid' => trim((string) ($row['uuid'] ?? '')),
                'defaultViewId' => is_numeric($row['default_view_id'] ?? null) ? (int) $row['default_view_id'] : 0,
                'sortOrder' => (string) ($row['sortorder'] ?? ''),
            ];
        }

        return $objects;
    }

    /** @param list<array<string,mixed>> $rows @return array<int,list<array<string,mixed>>> */
    private function contentsByObject(array $rows): array
    {
        $contents = [];
        foreach ($rows as $row) {
            if (is_numeric($row['object_id'] ?? null)) {
                $contents[(int) $row['object_id']][] = $row;
            }
        }

        return $contents;
    }

    /**
     * @param list<array<string,mixed>> $contents
     * @param array<string,int> $viewUuidCounts
     * @param array<int,true> $trashIds
     * @return list<array<string,mixed>>
     */
    private function eligibleViewsForObject(
        int $projectId,
        array $object,
        array $contents,
        array $viewUuidCounts,
        array $trashIds,
    ): array {
        $views = [];
        foreach ($this->sortObjectContents($contents, $object['sortOrder']) as $row) {
            $viewId = is_numeric($row['content_id'] ?? null) ? (int) $row['content_id'] : 0;
            $uuid = trim((string) ($row['content_uuid'] ?? ''));
            if (($row['content_type'] ?? null) !== 'YLView'
                || $viewId < 1
                || (int) ($row['object_id'] ?? 0) !== $object['id']
                || (int) ($row['valid_object_id'] ?? 0) !== $object['id']
                || (int) ($row['content_project_id'] ?? 0) !== $projectId
                || (int) ($row['object_project_id'] ?? 0) !== $projectId
                || isset($trashIds[$viewId])
                || !$this->isValidUuid($uuid)
                || ($viewUuidCounts[strtolower($uuid)] ?? 0) !== 1
            ) {
                if (($row['content_type'] ?? null) === 'YLView') {
                    $this->diagnose('view_unrepresentable', $projectId, $viewId ?: null, 'view');
                }
                continue;
            }

            $normalized = $this->normalizeEligibleViewRow($projectId, [
                'id' => $viewId,
                'uuid' => $uuid,
                'width' => $row['width'] ?? null,
                'height' => $row['height'] ?? null,
                'hash' => $row['hash'] ?? null,
                'filename' => $row['filename'] ?? null,
            ]);
            if ($normalized === null) {
                $this->diagnose('view_media_or_dimensions_unavailable', $projectId, $viewId, 'view');
                continue;
            }
            $views[] = $normalized;
        }

        return $views;
    }

    /** @param array<string,mixed> $row @return array<string,mixed>|null */
    private function normalizeEligibleViewRow(int $projectId, array $row): ?array
    {
        $id = is_numeric($row['id'] ?? null) ? (int) $row['id'] : 0;
        $uuid = trim((string) ($row['uuid'] ?? ''));
        $width = $this->positiveInteger($row['width'] ?? null);
        $height = $this->positiveInteger($row['height'] ?? null);
        $hash = is_string($row['hash'] ?? null) ? $row['hash'] : '';
        if ($id < 1 || !$this->isValidUuid($uuid) || $width === null || $height === null || $hash === '') {
            return null;
        }

        $view = [
            'id' => $id,
            'uuid' => $uuid,
            'projectId' => $projectId,
            'width' => $width,
            'height' => $height,
            'hash' => $hash,
            'filename' => is_string($row['filename'] ?? null) ? $row['filename'] : '',
        ];
        $media = $this->mediaResolver->resolve($view);
        if ($media === null) {
            return null;
        }
        $view['media'] = $media;

        return $view;
    }

    /** @param list<array<string,mixed>> $contents @return list<array<string,mixed>> */
    private function sortObjectContents(array $contents, string $sortOrder): array
    {
        $ordered = array_values($contents);
        $targetIndex = 0;
        foreach (explode(',', $sortOrder) as $rawId) {
            $rawId = trim($rawId);
            if ($rawId === '' || !ctype_digit($rawId) || (int) $rawId < 1) {
                continue;
            }
            $wantedId = (int) $rawId;
            $foundIndex = null;
            foreach ($ordered as $index => $content) {
                if ((int) ($content['content_id'] ?? 0) === $wantedId) {
                    $foundIndex = $index;
                    break;
                }
            }
            if ($foundIndex === null) {
                continue;
            }
            if ($foundIndex !== $targetIndex) {
                $content = $ordered[$foundIndex];
                array_splice($ordered, $foundIndex, 1);
                array_splice($ordered, min($targetIndex, count($ordered)), 0, [$content]);
            }
            ++$targetIndex;
        }

        return $ordered;
    }

    /** @param list<array<string,mixed>> $rows @return array<string,int> */
    private function projectViewUuidCounts(array $rows, int $projectId): array
    {
        $views = [];
        foreach ($rows as $row) {
            if (($row['content_type'] ?? null) === 'YLView'
                && (int) ($row['content_project_id'] ?? 0) === $projectId
            ) {
                $views[] = ['uuid' => trim((string) ($row['content_uuid'] ?? ''))];
            }
        }

        return $this->uuidCounts($views, 'uuid');
    }

    /** @param list<array<string,mixed>> $rows @return array<string,int> */
    private function uuidCounts(array $rows, string $field): array
    {
        $counts = [];
        foreach ($rows as $row) {
            $uuid = strtolower(trim((string) ($row[$field] ?? '')));
            if ($uuid !== '') {
                $counts[$uuid] = ($counts[$uuid] ?? 0) + 1;
            }
        }

        return $counts;
    }

    /** @param array<int,array<string,array<string,string>>> $titles @param array<string,mixed> $context */
    private function objectLabel(int $projectId, array $object, array $views, array $titles, array $context): array
    {
        $label = $this->metadataLabel(
            $titles[$object['id']] ?? [],
            $context,
            [$context['objectTitleField'], 'dc.title', 'HIBase.title'],
        );
        if ($label !== []) {
            return $label;
        }

        $fallbackView = $views[0];
        foreach ($views as $view) {
            if ($object['defaultViewId'] > 0 && $view['id'] === $object['defaultViewId']) {
                $fallbackView = $view;
                break;
            }
        }
        $label = $this->metadataLabel(
            $titles[$fallbackView['id']] ?? [],
            $context,
            ['HIBase.title', 'dc.title'],
        );
        if ($label !== []) {
            return $label;
        }

        $this->diagnose('object_label_fallback', $projectId, $object['id'], 'object');

        return ['none' => ['Object '.$object['uuid']]];
    }

    /** @param array<int,array<string,array<string,string>>> $titles @param array<string,mixed> $context */
    private function viewLabel(int $projectId, array $view, array $titles, array $context): array
    {
        $label = $this->metadataLabel(
            $titles[$view['id']] ?? [],
            $context,
            ['HIBase.title', 'dc.title'],
        );
        if ($label !== []) {
            return $label;
        }

        $this->diagnose('view_label_fallback', $projectId, $view['id'], 'view');

        return ['none' => ['View '.$view['uuid']]];
    }

    /** @param array<string,mixed> $context */
    private function projectLabel(int $projectId, array $context): array
    {
        $labels = [];
        foreach ($this->orderedLanguages($context, array_keys($context['projectTitles'])) as $language) {
            $value = $this->plainText($context['projectTitles'][$language] ?? '');
            if ($value !== '') {
                $this->appendLanguageValue($labels, $language, $value);
            }
        }
        if ($labels !== []) {
            return $labels;
        }

        $this->diagnose('project_label_fallback', $projectId, $projectId, 'project');

        return ['none' => ['Project '.$projectId]];
    }

    /**
     * @param array<string,array<string,string>> $metadata
     * @param array<string,mixed> $context
     * @param list<string> $keys
     * @return array<string,list<string>>
     */
    private function metadataLabel(array $metadata, array $context, array $keys): array
    {
        $label = [];
        $keys = array_values(array_unique(array_filter($keys, static fn (mixed $key): bool => is_string($key) && $key !== '')));
        foreach ($this->orderedLanguages($context, array_keys($metadata)) as $language) {
            foreach ($keys as $key) {
                $value = $this->plainText($metadata[$language][$key] ?? '');
                if ($value === '') {
                    continue;
                }
                $this->appendLanguageValue($label, $language, $value);
                break;
            }
        }

        return $label;
    }

    /** @param array<string,mixed> $context @param list<string> $available */
    private function orderedLanguages(array $context, array $available): array
    {
        $ordered = [];
        $configured = array_merge(
            [(string) ($context['defaultLanguage'] ?? '')],
            is_array($context['languages'] ?? null) ? $context['languages'] : [],
        );
        foreach ($configured as $language) {
            $language = trim((string) $language);
            if ($language !== '' && !in_array($language, $ordered, true)) {
                $ordered[] = $language;
            }
        }
        foreach ($available as $language) {
            $language = trim((string) $language);
            if (!in_array($language, $ordered, true)) {
                $ordered[] = $language;
            }
        }

        return $ordered;
    }

    /** @param array<string,list<string>> $map */
    private function appendLanguageValue(array &$map, string $language, string $value): void
    {
        $key = $this->isLanguageTag($language) ? $language : 'none';
        if (!isset($map[$key]) || !in_array($value, $map[$key], true)) {
            $map[$key][] = $value;
        }
    }

    private function plainText(mixed $value): string
    {
        $value = (string) $value;
        if (str_contains($value, '{#}')) {
            $tokens = explode('{#}', str_replace("\r\n", "\n", str_replace("\r", "\n", $value)));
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
        $value = preg_replace('/\s+/u', ' ', $value);

        return trim(is_string($value) ? $value : '');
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
        if (!is_finite($number) || $number < 1 || floor($number) !== $number || $number > PHP_INT_MAX) {
            return null;
        }

        return (int) $number;
    }

    /** @param array<int,array<string,array<string,string>>> $titles @param array<string,mixed> $context */
    private function canvasResource(
        string $origin,
        int $projectId,
        array $view,
        array $titles,
        array $context,
        bool $topLevel,
        bool $hasLayerAnnotations = false,
    ): array {
        $resource = [
            'id' => $this->canvasId($origin, $projectId, $view['uuid']),
            'type' => 'Canvas',
            'label' => $this->viewLabel($projectId, $view, $titles, $context),
            'width' => $view['width'],
            'height' => $view['height'],
            'items' => [$this->paintingPageResource($origin, $projectId, $view, false)],
        ];
        if ($hasLayerAnnotations) {
            $resource['annotations'] = [[
                'id' => $origin.'/api/iiif/3/live/project/'.$projectId.'/view/'.$view['uuid'].'/annotation-page/layers',
                'type' => 'AnnotationPage',
            ]];
        }
        if ($topLevel) {
            $resource = ['@context' => self::PRESENTATION_CONTEXT] + $resource;
        }

        return $resource;
    }

    private function paintingPageResource(string $origin, int $projectId, array $view, bool $topLevel): array
    {
        $pageId = $this->paintingPageId($origin, $projectId, $view['uuid']);
        $canvasId = $this->canvasId($origin, $projectId, $view['uuid']);
        $resource = [
            'id' => $pageId,
            'type' => 'AnnotationPage',
            'items' => [[
                'id' => $pageId.'/annotation',
                'type' => 'Annotation',
                'motivation' => 'painting',
                'body' => [
                    'id' => $this->imageId($origin, $projectId, $view['uuid']),
                    'type' => 'Image',
                    'format' => $view['media']['mediaType'],
                    'width' => $view['width'],
                    'height' => $view['height'],
                ],
                'target' => $canvasId,
            ]],
        ];
        if ($topLevel) {
            $resource = ['@context' => self::PRESENTATION_CONTEXT] + $resource;
        }

        return $resource;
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

    private function collectionId(string $origin, int $projectId): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/collection';
    }

    private function manifestId(string $origin, int $projectId, string $objectUuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/object/'.$objectUuid.'/manifest';
    }

    private function canvasId(string $origin, int $projectId, string $viewUuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/canvas';
    }

    private function paintingPageId(string $origin, int $projectId, string $viewUuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/annotation-page/painting';
    }

    private function imageId(string $origin, int $projectId, string $viewUuid): string
    {
        return $origin.'/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/image/full.jpg';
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
        $this->logger->warning('Private live IIIF resource omitted or rejected.', [
            'reason' => $reason,
            'projectID' => $projectId,
            'entityType' => $entityType,
            'entityID' => $entityId,
        ]);
    }

    private function flushDiagnosticSummary(int $projectId): void
    {
        if ($this->suppressedDiagnostics < 1) {
            return;
        }
        $this->logger->warning('Additional private live IIIF diagnostics were suppressed.', [
            'projectID' => $projectId,
            'suppressed' => $this->suppressedDiagnostics,
        ]);
    }
}
