<?php

declare(strict_types=1);

namespace App\Service;

/** Pure immutable projector over one supported frozen publication source model. */
final class PublicationRevisionProjector
{
    public const CONTEXT = 'http://iiif.io/api/presentation/3/context.json';

    public function __construct(
        private readonly IiifLegacyLayerGeometry $geometry,
        private readonly PublicationResearchGraphProjector $researchGraph,
        private readonly PublicationResearchGraphProfile $researchProfile,
        private readonly PublicationAuthorityMappingProfile $authorityProfile,
    ) {}

    /** @return array{artifacts:list<array<string,mixed>>,summary:array<string,mixed>,externalReferences:list<string>} */
    public function project(array $source, string $origin, string $revisionUuid, array $revision): array
    {
        if (($source['profile'] ?? null) !== PublicationSourceFingerprint::PROFILE) {
            throw new \InvalidArgumentException('Unsupported Publication source profile.');
        }
        $identity = (array) ($source['identity'] ?? []);
        $publicationUuid = (string) ($identity['publicationUuid'] ?? '');
        $ids = new PublicationRevisionIds($origin, $publicationUuid, $revisionUuid);
        $draft = (array) ($source['draft'] ?? []);
        $research = (array) ($source['research'] ?? []);
        $objects = $this->index((array) ($research['objects'] ?? []), 'Object');
        $views = $this->index((array) ($research['views'] ?? []), 'View');
        $layers = $this->index((array) ($research['layers'] ?? []), 'Layer');
        $selection = $this->selection((array) ($draft['selection'] ?? []), $objects, $views, $layers);
        $rights = $this->rights((array) ($draft['rights'] ?? []));
        $dependencies = $this->dependencies((array) ($draft['dependencies'] ?? []));
        $project = (array) ($source['project'] ?? []);
        $authorityMappings = $this->authorityMappings((array) ($project['projectionPreferences'] ?? []));
        $artifacts = [];
        $external = [];
        $seeAlso = $this->researchSeeAlso($ids, $origin);

        $collectionItems = [];
        foreach ($selection as $objectSelection) {
            $object = $objects[$objectSelection['uuid']];
            $collectionItems[] = [
                'id' => $ids->manifest($objectSelection['uuid']),
                'type' => 'Manifest',
                'label' => $this->entityLabel($object, $project, 'Object'),
            ];
        }
        $collection = [
            '@context' => self::CONTEXT,
            'id' => $ids->collection(),
            'type' => 'Collection',
            'label' => $this->languageMap((array) (($draft['text']['labels'] ?? []))),
            'items' => $collectionItems,
            'seeAlso' => [$seeAlso],
        ];
        $summary = $this->languageMap((array) (($draft['text']['summaries'] ?? [])));
        if ($summary !== []) { $collection['summary'] = $summary; }
        $this->applyRights($collection, $rights['publication'], $external);
        $this->add($artifacts, 'collection.json', 'collection', $collection);

        $annotationCount = 0;
        foreach ($selection as $objectSelection) {
            $objectUuid = $objectSelection['uuid'];
            $object = $objects[$objectUuid];
            $manifestCanvases = [];
            foreach ($objectSelection['views'] as $viewSelection) {
                $viewUuid = $viewSelection['uuid'];
                $view = $views[$viewUuid];
                $canvas = $this->canvas($ids, $objectUuid, $view, $viewSelection, $layers, $project, $rights, $dependencies, $authorityMappings, $seeAlso, $external);
                $manifestCanvases[] = $canvas['embedded'];
                foreach ($canvas['artifacts'] as $artifact) { $artifacts[] = $artifact; }
                $annotationCount += $canvas['annotationCount'];
            }
            $manifest = [
                '@context' => self::CONTEXT,
                'id' => $ids->manifest($objectUuid),
                'type' => 'Manifest',
                'label' => $this->entityLabel($object, $project, 'Object'),
                'items' => $manifestCanvases,
                'seeAlso' => [$seeAlso],
            ];
            $includedViews = array_column($objectSelection['views'], 'uuid');
            if (is_string($object['defaultViewUuid'] ?? null) && in_array($object['defaultViewUuid'], $includedViews, true)) {
                $manifest['start'] = ['id' => $ids->canvas($object['defaultViewUuid']), 'type' => 'Canvas'];
            }
            $this->applyRights($manifest, $this->effectiveRights($rights, $objectUuid, null), $external);
            $this->add($artifacts, 'object/'.$objectUuid.'/manifest.json', 'manifest', $manifest);
        }

        $includedDependencies = count(array_filter($dependencies, static fn (array $item): bool => $item['decision'] === 'INCLUDE'));
        $omittedDependencies = count(array_filter($dependencies, static fn (array $item): bool => $item['decision'] === 'OMIT'));
        $graph = $this->researchGraph->project($source, $selection, $objects, $views, $layers, $ids, $origin, $revision);
        $external = array_values(array_unique(array_merge($external, $graph['externalReferences'])));
        $this->add($artifacts, 'graph.jsonld', 'research-graph', $graph['resource'], $this->researchProfile->mediaType($origin));
        return [
            'artifacts' => $artifacts,
            'summary' => [
                'selection' => [
                    'objects' => count($selection),
                    'views' => array_sum(array_map(static fn (array $object): int => count($object['views']), $selection)),
                    'layers' => array_sum(array_map(static fn (array $object): int => array_sum(array_map(static fn (array $view): int => count($view['layers']), $object['views'])), $selection)),
                    'annotations' => $annotationCount,
                ],
                'dependencies' => ['included' => $includedDependencies, 'omitted' => $omittedDependencies],
                'rightsPolicy' => (string) (($draft['rights']['policy']['profile'] ?? PublicationRightsPolicy::PROFILE)),
                'interoperability' => [
                    'profile' => PublicationResearchGraphProfile::PROFILE,
                    'graphNodes' => $graph['nodes'],
                    'authorityMappings' => count($authorityMappings['mappings'] ?? []),
                    'authorityLinks' => $graph['authorityLinks'],
                ],
            ],
            'externalReferences' => $external,
        ];
    }

    /** @return array{embedded:array<string,mixed>,artifacts:list<array<string,mixed>>,annotationCount:int} */
    private function canvas(PublicationRevisionIds $ids, string $objectUuid, array $view, array $selection, array $layers, array $project, array $rights, array $dependencies, array $authorityMappings, array $seeAlso, array &$external): array
    {
        $viewUuid = (string) $view['uuid'];
        $width = (int) ($view['width'] ?? 0);
        $height = (int) ($view['height'] ?? 0);
        if ($width < 1 || $height < 1 || ($view['objectUuid'] ?? null) !== $objectUuid) { throw new \InvalidArgumentException('Selected View relation or dimensions are invalid.'); }
        $painting = [
            'id' => $ids->painting($viewUuid), 'type' => 'Annotation', 'motivation' => 'painting',
            'body' => ['id' => $ids->image($viewUuid), 'type' => 'Image', 'format' => 'image/jpeg', 'width' => $width, 'height' => $height],
            'target' => $ids->canvas($viewUuid),
        ];
        $paintingPage = ['id' => $ids->paintingPage($viewUuid), 'type' => 'AnnotationPage', 'items' => [$painting]];
        $layerItems = [];
        $layerArtifacts = [];
        $annotationCount = 1;
        foreach ($selection['layers'] as $layerUuid) {
            $layer = $layers[$layerUuid];
            if (($layer['viewUuid'] ?? null) !== $viewUuid) { throw new \InvalidArgumentException('Selected Layer relation is invalid.'); }
            $projected = $this->geometry->project((string) ($layer['geometry'] ?? ''), $width, $height);
            if (!isset($projected['selector'])) { throw new \InvalidArgumentException('Selected Layer geometry is unrepresentable.'); }
            $target = ['type' => 'SpecificResource', 'source' => $ids->canvas($viewUuid), 'selector' => $projected['selector']];
            $bodies = $this->descriptionBodies($layer, $project);
            $region = ['id' => $ids->layer($layerUuid), 'type' => 'Annotation', 'motivation' => $bodies === [] ? 'highlighting' : 'describing', 'target' => $target, 'seeAlso' => [$seeAlso]];
            if ($bodies !== []) { $region['body'] = count($bodies) === 1 ? $bodies[0] : ['type' => 'Choice', 'items' => $bodies]; }
            $layerItems[] = $region;
            $this->add($layerArtifacts, 'layer/'.$layerUuid.'/annotation.json', 'layer-annotation', ['@context' => self::CONTEXT] + $region);
            ++$annotationCount;

            $linkDecision = $dependencies['LINK|'.$layerUuid] ?? null;
            if (is_array($linkDecision) && $linkDecision['decision'] === 'INCLUDE') {
                $body = $this->linkBody($ids, $layer, $linkDecision, $layers);
                $link = ['id' => $ids->link($layerUuid), 'type' => 'Annotation', 'motivation' => 'linking', 'body' => $body, 'target' => $target, 'seeAlso' => [$seeAlso]];
                $layerItems[] = $link;
                $this->add($layerArtifacts, 'layer/'.$layerUuid.'/annotation/link.json', 'link-annotation', ['@context' => self::CONTEXT] + $link);
                ++$annotationCount;
            }
            foreach ((array) ($layer['tags'] ?? []) as $tag) {
                $tagUuid = strtolower((string) ($tag['uuid'] ?? ''));
                $decision = $dependencies['TAG|'.$layerUuid.'|'.$tagUuid] ?? null;
                if (!is_array($decision) || $decision['decision'] !== 'INCLUDE') { continue; }
                $tagBodies = $this->tagBodies((array) $tag, $project, $authorityMappings, $external);
                if ($tagBodies === []) { throw new \InvalidArgumentException('Included direct tag has no representable label.'); }
                $annotation = ['id' => $ids->tag($layerUuid, $tagUuid), 'type' => 'Annotation', 'motivation' => 'tagging', 'body' => count($tagBodies) === 1 ? $tagBodies[0] : $tagBodies, 'target' => $target, 'seeAlso' => [$seeAlso]];
                $layerItems[] = $annotation;
                $this->add($layerArtifacts, 'layer/'.$layerUuid.'/annotation/tag/'.$tagUuid.'.json', 'tag-annotation', ['@context' => self::CONTEXT] + $annotation);
                ++$annotationCount;
            }
        }
        $canvas = [
            'id' => $ids->canvas($viewUuid), 'type' => 'Canvas', 'label' => $this->entityLabel($view, $project, 'View'),
            'width' => $width, 'height' => $height, 'items' => [$paintingPage], 'seeAlso' => [$seeAlso],
        ];
        $artifacts = [];
        if ($layerItems !== []) {
            $canvas['annotations'] = [['id' => $ids->layerPage($viewUuid), 'type' => 'AnnotationPage']];
            $this->add($artifacts, 'view/'.$viewUuid.'/annotation-page/layers.json', 'layer-page', ['@context' => self::CONTEXT, 'id' => $ids->layerPage($viewUuid), 'type' => 'AnnotationPage', 'items' => $layerItems]);
        }
        $this->applyRights($canvas, $this->effectiveRights($rights, $objectUuid, $viewUuid), $external);
        $this->add($artifacts, 'view/'.$viewUuid.'/canvas.json', 'canvas', ['@context' => self::CONTEXT] + $canvas);
        $this->add($artifacts, 'view/'.$viewUuid.'/annotation-page/painting.json', 'painting-page', ['@context' => self::CONTEXT] + $paintingPage);
        $this->add($artifacts, 'view/'.$viewUuid.'/annotation/painting.json', 'painting-annotation', ['@context' => self::CONTEXT] + $painting);
        foreach ($layerArtifacts as $artifact) { $artifacts[] = $artifact; }
        return ['embedded' => $canvas, 'artifacts' => $artifacts, 'annotationCount' => $annotationCount];
    }

    private function linkBody(PublicationRevisionIds $ids, array $layer, array $decision, array $layers): array
    {
        $link = (array) ($layer['link'] ?? []);
        $type = strtoupper((string) ($decision['targetType'] ?? ''));
        $targetUuid = strtolower((string) ($decision['targetUuid'] ?? ''));
        $legacyType = match ($type) { 'OBJECT' => 'YLObject', 'VIEW' => 'YLView', 'LAYER' => 'YLLayer', default => '' };
        if (($link['sameProject'] ?? false) !== true || ($link['type'] ?? null) !== $legacyType || strtolower((string) ($link['uuid'] ?? '')) !== $targetUuid) {
            throw new \InvalidArgumentException('Included Layer link does not match frozen dependency evidence.');
        }
        if ($type === 'OBJECT') {
            return ['id' => $ids->manifest($targetUuid), 'type' => 'Manifest'];
        }
        if ($type === 'VIEW') {
            $objectUuid = $this->selectedObjectForView($targetUuid);
            return ['type' => 'SpecificResource', 'source' => ['id' => $ids->canvas($targetUuid), 'type' => 'Canvas', 'partOf' => [['id' => $ids->manifest($objectUuid), 'type' => 'Manifest']]]];
        }
        if ($type === 'LAYER') {
            $destination = $layers[$targetUuid] ?? throw new \InvalidArgumentException('Included Layer link destination is not selected.');
            $region = (array) ($link['region'] ?? []);
            $viewUuid = strtolower((string) ($destination['viewUuid'] ?? ''));
            if ($viewUuid !== strtolower((string) ($region['viewUuid'] ?? ''))) { throw new \InvalidArgumentException('Layer link region is inconsistent.'); }
            $selector = $this->geometry->project((string) ($region['geometry'] ?? ''), (int) ($region['width'] ?? 0), (int) ($region['height'] ?? 0));
            if (!isset($selector['selector'])) { throw new \InvalidArgumentException('Layer link destination region is unrepresentable.'); }
            $objectUuid = $this->selectedObjectForView($viewUuid);
            return ['type' => 'SpecificResource', 'source' => ['id' => $ids->canvas($viewUuid), 'type' => 'Canvas', 'partOf' => [['id' => $ids->manifest($objectUuid), 'type' => 'Manifest']]], 'selector' => $selector['selector']];
        }
        throw new \InvalidArgumentException('Included Layer link type is unsupported.');
    }

    /** @var array<string,string> */
    private array $objectByView = [];

    private function selectedObjectForView(string $viewUuid): string
    {
        return $this->objectByView[$viewUuid] ?? throw new \InvalidArgumentException('Link destination View is not selected.');
    }

    private function selection(array $raw, array $objects, array $views, array $layers): array
    {
        $result = []; $seenObjects = []; $seenViews = []; $seenLayers = []; $this->objectByView = [];
        foreach ($raw as $object) {
            if (!($object['included'] ?? false)) { continue; }
            $objectUuid = strtolower((string) ($object['uuid'] ?? ''));
            if (!isset($objects[$objectUuid]) || isset($seenObjects[$objectUuid])) { throw new \InvalidArgumentException('Publication Object selection is invalid.'); }
            $seenObjects[$objectUuid] = true; $viewSelections = [];
            foreach ((array) ($object['views'] ?? []) as $view) {
                if (!($view['included'] ?? false)) { continue; }
                $viewUuid = strtolower((string) ($view['uuid'] ?? ''));
                if (!isset($views[$viewUuid]) || isset($seenViews[$viewUuid]) || ($views[$viewUuid]['objectUuid'] ?? null) !== $objectUuid) { throw new \InvalidArgumentException('Publication View selection is invalid.'); }
                $seenViews[$viewUuid] = true; $this->objectByView[$viewUuid] = $objectUuid; $layerUuids = [];
                foreach ((array) ($view['layers'] ?? []) as $layer) {
                    if (!($layer['included'] ?? false)) { continue; }
                    $layerUuid = strtolower((string) ($layer['uuid'] ?? ''));
                    if (!isset($layers[$layerUuid]) || isset($seenLayers[$layerUuid]) || ($layers[$layerUuid]['viewUuid'] ?? null) !== $viewUuid) { throw new \InvalidArgumentException('Publication Layer selection is invalid.'); }
                    $seenLayers[$layerUuid] = true; $layerUuids[] = $layerUuid;
                }
                $viewSelections[] = ['uuid' => $viewUuid, 'layers' => $layerUuids];
            }
            if ($viewSelections === []) { throw new \InvalidArgumentException('Selected Publication Object has no selected View.'); }
            $result[] = ['uuid' => $objectUuid, 'views' => $viewSelections];
        }
        if ($result === []) { throw new \InvalidArgumentException('Publication selection is empty.'); }
        return $result;
    }

    private function index(array $rows, string $type): array
    {
        $result = [];
        foreach ($rows as $row) {
            $uuid = strtolower((string) ($row['uuid'] ?? ''));
            if ($uuid === '' || isset($result[$uuid])) { throw new \InvalidArgumentException($type.' source identity is missing or duplicated.'); }
            $result[$uuid] = $row;
        }
        return $result;
    }

    private function dependencies(array $rows): array
    {
        $result = [];
        foreach ($rows as $row) {
            $kind = strtoupper((string) ($row['kind'] ?? ''));
            $source = strtolower((string) ($row['sourceLayerUuid'] ?? ''));
            $target = strtolower((string) ($row['targetUuid'] ?? ''));
            $key = $kind === 'LINK' ? 'LINK|'.$source : 'TAG|'.$source.'|'.$target;
            if (!in_array($kind, ['LINK', 'TAG'], true) || isset($result[$key]) || !in_array($row['decision'] ?? null, ['INCLUDE', 'OMIT'], true)) { throw new \InvalidArgumentException('Publication dependency evidence is invalid.'); }
            $result[$key] = $row;
        }
        return $result;
    }

    private function rights(array $input): array
    {
        if (($input['policy']['profile'] ?? null) !== PublicationRightsPolicy::PROFILE) { throw new \InvalidArgumentException('Publication rights policy is invalid.'); }
        $result = ['publication' => null, 'objects' => [], 'views' => []];
        foreach ((array) ($input['scopes'] ?? []) as $scope) {
            $type = strtoupper((string) ($scope['scopeType'] ?? ''));
            $configuration = (array) ($scope['configuration'] ?? []);
            if ($type === 'PUBLICATION') { $result['publication'] = $configuration; }
            elseif ($type === 'OBJECT') { $result['objects'][strtolower((string) $scope['scopeUuid'])] = $configuration; }
            elseif ($type === 'VIEW') { $result['views'][strtolower((string) $scope['scopeUuid'])] = $configuration; }
        }
        if (!is_array($result['publication'])) { throw new \InvalidArgumentException('Publication rights default is missing.'); }
        return $result;
    }

    private function effectiveRights(array $rights, string $objectUuid, ?string $viewUuid): array
    {
        if ($viewUuid !== null && (($rights['views'][$viewUuid]['inheritanceMode'] ?? null) === 'OVERRIDE')) { return $rights['views'][$viewUuid]; }
        if (($rights['objects'][$objectUuid]['inheritanceMode'] ?? null) === 'OVERRIDE') { return $rights['objects'][$objectUuid]; }
        return $rights['publication'];
    }

    private function applyRights(array &$resource, array $configuration, array &$external): void
    {
        if (($configuration['rightsReviewState'] ?? null) === 'REVIEWED_WITH_RIGHTS' && is_string($configuration['rightsUri'] ?? null)) {
            $resource['rights'] = $configuration['rightsUri']; $external[] = $configuration['rightsUri'];
        }
        $statement = (array) ($configuration['requiredStatement'] ?? []);
        if (($statement['reviewState'] ?? null) === 'REVIEWED_PRESENT') {
            $resource['requiredStatement'] = ['label' => $this->languageMap((array) ($statement['label'] ?? [])), 'value' => $this->languageMap((array) ($statement['value'] ?? []))];
        }
        $provider = (array) ($configuration['provider'] ?? []);
        if (($provider['reviewState'] ?? null) === 'REVIEWED_PRESENT') {
            $agent = ['id' => (string) ($provider['id'] ?? ''), 'type' => 'Agent', 'label' => $this->languageMap((array) ($provider['label'] ?? []))];
            $external[] = $agent['id'];
            $homepages = $this->homepages((array) ($provider['homepages'] ?? []), $external);
            if ($homepages !== []) { $agent['homepage'] = $homepages; }
            $resource['provider'] = [$agent];
        }
        $homepage = (array) ($configuration['homepages'] ?? []);
        if (($homepage['reviewState'] ?? null) === 'REVIEWED_PRESENT') {
            $items = $this->homepages((array) ($homepage['items'] ?? []), $external);
            if ($items !== []) { $resource['homepage'] = $items; }
        }
    }

    private function homepages(array $items, array &$external): array
    {
        $result = [];
        foreach ($items as $item) {
            $url = (string) ($item['url'] ?? ''); $external[] = $url;
            $result[] = ['id' => $url, 'type' => 'Text', 'label' => $this->languageMap((array) ($item['label'] ?? [])), 'format' => 'text/html'];
        }
        return $result;
    }

    private function entityLabel(array $entity, array $project, string $fallback): array
    {
        $metadata = (array) ($entity['metadata'] ?? []);
        $keys = $fallback === 'Object' ? [$this->preference($project, 'admin.preview.objectTitleField'), 'dc.title', 'HIBase.title'] : ['HIBase.title', 'dc.title'];
        foreach ($this->orderedLanguages($project, $metadata) as $language) {
            foreach ($keys as $key) {
                if ($key === '') { continue; }
                foreach ($metadata as $row) {
                    if (($row['language'] ?? null) === $language && ($row['key'] ?? null) === $key) {
                        $value = $this->plainText((string) ($row['value'] ?? ''));
                        if ($value !== '') { return [$language => [$value]]; }
                    }
                }
            }
        }
        return ['none' => [$fallback.' '.(string) ($entity['uuid'] ?? '')]];
    }

    private function descriptionBodies(array $layer, array $project): array
    {
        $grouped = [];
        foreach ((array) ($layer['metadata'] ?? []) as $row) {
            $language = (string) ($row['language'] ?? '');
            $value = $this->plainText((string) ($row['value'] ?? ''));
            if ($language !== '' && in_array($language, (array) ($project['languages'] ?? []), true) && $value !== '') {
                $grouped[$language][] = $this->fieldLabel((string) ($row['key'] ?? ''), $language, $project).': '.$value;
            }
        }
        $bodies = [];
        foreach ($this->orderedLanguages($project, array_map(static fn (string $language): array => ['language' => $language], array_keys($grouped))) as $language) {
            if (isset($grouped[$language])) { $bodies[] = ['type' => 'TextualBody', 'value' => implode("\n", $grouped[$language]), 'format' => 'text/plain', 'language' => $language]; }
        }
        return $bodies;
    }

    private function tagBodies(array $tag, array $project, array $authorityMappings, array &$external): array
    {
        $labels = [];
        foreach ((array) ($tag['metadata'] ?? []) as $row) {
            if (!in_array($row['key'] ?? null, ['HIBase.title', 'dc.title'], true)) { continue; }
            $language = (string) ($row['language'] ?? ''); $value = $this->plainText((string) ($row['value'] ?? ''));
            if ($language !== '' && in_array($language, (array) ($project['languages'] ?? []), true) && $value !== '' && !isset($labels[$language])) { $labels[$language] = $value; }
        }
        $labelsAsBodies = [];
        foreach ($this->orderedLanguages($project, array_map(static fn (string $language): array => ['language' => $language], array_keys($labels))) as $language) {
            if (isset($labels[$language])) { $labelsAsBodies[] = ['type' => 'TextualBody', 'value' => $labels[$language], 'format' => 'text/plain', 'language' => $language]; }
        }
        $bodies = [];
        foreach ($this->authorityProfile->authorityLinks((array) ($tag['metadata'] ?? []), $authorityMappings) as $authority) {
            $bodies[] = ['type' => 'SpecificResource', 'source' => $authority['uri']];
            $external[] = $authority['uri'];
        }
        if (count($labelsAsBodies) === 1) { $bodies[] = $labelsAsBodies[0]; }
        elseif ($labelsAsBodies !== []) { $bodies[] = ['type' => 'Choice', 'items' => $labelsAsBodies]; }
        return $bodies;
    }

    private function authorityMappings(array $preferences): array
    {
        $values = [];
        foreach ($preferences as $preference) {
            if (($preference['key'] ?? null) === PublicationAuthorityMappingProfile::PREFERENCE_KEY) { $values[] = (string) ($preference['value'] ?? ''); }
        }
        if (count($values) > 1) { throw PublicationAuthorityMappingException::unavailable(); }
        return $this->authorityProfile->decode($values[0] ?? null);
    }

    private function researchSeeAlso(PublicationRevisionIds $ids, string $origin): array
    {
        return [
            'id' => $ids->graph(),
            'type' => 'Dataset',
            'format' => 'application/ld+json',
            'profile' => $this->researchProfile->profileId($origin),
        ];
    }

    private function fieldLabel(string $key, string $language, array $project): string
    {
        [$namespace, $tag] = array_pad(explode('.', $key, 2), 2, '');
        foreach ((array) ($project['metadataTemplates'] ?? []) as $template) {
            if (($template['namespacePrefix'] ?? null) !== $namespace) { continue; }
            foreach ((array) ($template['sets'] ?? []) as $set) {
                if (($set['tagName'] ?? null) !== $tag) { continue; }
                foreach ((array) ($set['displayNames'] ?? []) as $name) {
                    if (($name['language'] ?? null) === $language && trim((string) ($name['value'] ?? '')) !== '') { return $this->plainText((string) $name['value']); }
                }
            }
        }
        return $tag !== '' ? $tag : ($key !== '' ? $key : 'Metadata');
    }

    private function orderedLanguages(array $project, array $metadata): array
    {
        $available = [];
        foreach ($metadata as $row) { $language = (string) ($row['language'] ?? ''); if ($language !== '') { $available[$language] = true; } }
        $order = array_merge([(string) ($project['defaultLanguage'] ?? '')], (array) ($project['languages'] ?? []), array_keys($available));
        return array_values(array_unique(array_filter($order, static fn (string $language): bool => $language !== '')));
    }

    private function languageMap(array $values): array
    {
        $result = [];
        foreach ($values as $language => $value) {
            $value = trim((string) $value);
            if (is_string($language) && $language !== '' && $value !== '') { $result[$language] = [$value]; }
        }
        return $result;
    }

    private function preference(array $project, string $key): string
    {
        foreach ((array) ($project['projectionPreferences'] ?? []) as $preference) { if (($preference['key'] ?? null) === $key) { return (string) ($preference['value'] ?? ''); } }
        return '';
    }

    private function plainText(string $value): string
    {
        if (str_contains($value, '{#}')) {
            $tokens = explode('{#}', str_replace(["\r\n", "\r"], "\n", $value));
            if (($tokens[0] ?? null) === '') { array_shift($tokens); }
            $text = '';
            for ($index = 1; $index < count($tokens); $index += 2) { $text .= str_replace('{\\#}', '{#}', $tokens[$index]); }
            $value = $text;
        } else { $value = strip_tags($value); }
        $value = html_entity_decode($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $value = preg_replace('/[ \t]+/u', ' ', str_replace(["\r\n", "\r"], "\n", $value));
        return trim(is_string($value) ? $value : '');
    }

    private function add(array &$artifacts, string $path, string $kind, array $resource, ?string $mediaType = null): void
    {
        $artifacts[] = ['path' => $path, 'kind' => $kind, 'mediaType' => $mediaType ?? 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"', 'id' => (string) ($resource['id'] ?? ($resource['@id'] ?? '')), 'resource' => $resource];
    }
}
