<?php

declare(strict_types=1);

namespace App\Service;

/** Pure immutable JSON-LD graph over the already reviewed Publication selection. */
final class PublicationResearchGraphProjector
{
    public function __construct(
        private readonly PublicationResearchGraphProfile $profile,
        private readonly PublicationAuthorityMappingProfile $authorities,
    ) {}

    /**
     * @param list<array{uuid:string,views:list<array{uuid:string,layers:list<string>}>}> $selection
     * @return array{resource:array<string,mixed>,externalReferences:list<string>,authorityLinks:int,nodes:int}
     */
    public function project(array $source, array $selection, array $objects, array $views, array $layers, PublicationRevisionIds $ids, string $origin, array $revision): array
    {
        $identity = (array) ($source['identity'] ?? []);
        $projectUuid = strtolower((string) ($identity['projectUuid'] ?? ''));
        $project = (array) ($source['project'] ?? []);
        $authorityDocument = $this->authorityDocument((array) ($project['projectionPreferences'] ?? []));
        $projectId = $ids->projectIdentity($projectUuid);
        $publicationId = $ids->publicationIdentity();
        $nodes = [];
        $parts = [];
        $external = [];
        $authorityCount = 0;

        $objectIds = [];
        foreach ($selection as $objectSelection) { $objectIds[] = ['@id' => $ids->entity($projectUuid, 'object', $objectSelection['uuid'])]; }
        $projectNode = [
            '@id' => $projectId,
            '@type' => ['yenda:Project', 'dcmitype:Collection'],
            'dcterms:title' => $this->projectTitles((array) ($project['metadata'] ?? [])),
            'dcterms:hasPart' => $objectIds,
        ];
        $nodes[] = $projectNode;
        $nodes[] = [
            '@id' => $publicationId,
            '@type' => 'yenda:Publication',
            'dcterms:isPartOf' => ['@id' => $projectId],
            'dcterms:hasVersion' => ['@id' => $ids->graph()],
        ];

        foreach ($selection as $objectSelection) {
            $objectUuid = $objectSelection['uuid']; $object = $objects[$objectUuid];
            $objectId = $ids->entity($projectUuid, 'object', $objectUuid); $parts[] = ['@id' => $objectId];
            $viewIds = array_map(fn (array $item): array => ['@id' => $ids->entity($projectUuid, 'view', $item['uuid'])], $objectSelection['views']);
            $node = [
                '@id' => $objectId, '@type' => 'yenda:ResearchObject',
                'dcterms:isPartOf' => ['@id' => $projectId],
                'yenda:iiifResource' => ['@id' => $ids->manifest($objectUuid)],
                'yenda:hasView' => $viewIds,
                'yenda:contentOrder' => ['@list' => $viewIds],
            ];
            $this->appendMetadata($node, $nodes, (array) ($object['metadata'] ?? []), $projectUuid, $ids);
            $nodes[] = $node;
            foreach ($objectSelection['views'] as $viewSelection) {
                $viewUuid = $viewSelection['uuid']; $view = $views[$viewUuid];
                $viewId = $ids->entity($projectUuid, 'view', $viewUuid); $parts[] = ['@id' => $viewId];
                $layerIds = array_map(fn (string $uuid): array => ['@id' => $ids->entity($projectUuid, 'layer', $uuid)], $viewSelection['layers']);
                $viewNode = [
                    '@id' => $viewId, '@type' => 'yenda:View',
                    'dcterms:isPartOf' => ['@id' => $objectId],
                    'yenda:iiifResource' => ['@id' => $ids->canvas($viewUuid)],
                    'yenda:hasLayer' => $layerIds,
                    'yenda:layerOrder' => ['@list' => $layerIds],
                ];
                $this->appendMetadata($viewNode, $nodes, (array) ($view['metadata'] ?? []), $projectUuid, $ids);
                $nodes[] = $viewNode;
                foreach ($viewSelection['layers'] as $layerUuid) {
                    $layer = $layers[$layerUuid]; $layerId = $ids->entity($projectUuid, 'layer', $layerUuid); $parts[] = ['@id' => $layerId];
                    $style = (array) ($layer['style'] ?? []);
                    $layerNode = [
                        '@id' => $layerId, '@type' => 'yenda:Layer',
                        'dcterms:isPartOf' => ['@id' => $viewId],
                        'yenda:iiifResource' => ['@id' => $ids->layer($layerUuid)],
                        'yenda:polygonModel' => (string) ($layer['geometry'] ?? ''),
                        'yenda:red' => (int) ($style['red'] ?? 0), 'yenda:green' => (int) ($style['green'] ?? 0),
                        'yenda:blue' => (int) ($style['blue'] ?? 0), 'yenda:opacity' => (string) ($style['opacity'] ?? '0'),
                    ];
                    $this->appendMetadata($layerNode, $nodes, (array) ($layer['metadata'] ?? []), $projectUuid, $ids);
                    $decision = $this->dependency((array) ($source['draft']['dependencies'] ?? []), 'LINK', $layerUuid, null);
                    if (($decision['decision'] ?? null) === 'INCLUDE') {
                        $targetType = strtolower((string) ($decision['targetType'] ?? ''));
                        $targetUuid = strtolower((string) ($decision['targetUuid'] ?? ''));
                        if (in_array($targetType, ['object', 'view', 'layer'], true)) { $layerNode['yenda:linkTarget'] = ['@id' => $ids->entity($projectUuid, $targetType, $targetUuid)]; }
                    }
                    $subjects = [];
                    foreach ((array) ($layer['tags'] ?? []) as $tag) {
                        $tagUuid = strtolower((string) ($tag['uuid'] ?? ''));
                        $tagDecision = $this->dependency((array) ($source['draft']['dependencies'] ?? []), 'TAG', $layerUuid, $tagUuid);
                        if (($tagDecision['decision'] ?? null) !== 'INCLUDE') { continue; }
                        $tagId = $ids->entity($projectUuid, 'tag', $tagUuid); $subjects[] = ['@id' => $tagId]; $parts[] = ['@id' => $tagId];
                        $tagNode = ['@id' => $tagId, '@type' => 'skos:Concept', 'skos:prefLabel' => $this->labels((array) ($tag['metadata'] ?? []))];
                        $this->appendMetadata($tagNode, $nodes, (array) ($tag['metadata'] ?? []), $projectUuid, $ids);
                        foreach ($this->authorities->authorityLinks((array) ($tag['metadata'] ?? []), $authorityDocument) as $link) {
                            $tagNode[$link['property']][] = ['@id' => $link['uri']]; $external[] = $link['uri']; ++$authorityCount;
                        }
                        $nodes[] = $tagNode;
                    }
                    if ($subjects !== []) { $layerNode['dcterms:subject'] = $subjects; }
                    $nodes[] = $layerNode;
                }
            }
        }
        $this->appendTemplates($nodes, $parts, (array) ($project['metadataTemplates'] ?? []), $projectUuid, $ids);
        $createdAt = (int) ($revision['createdAt'] ?? 0);
        if ($createdAt < 1) { throw new \InvalidArgumentException('Revision creation time is missing from the research graph source.'); }
        $resource = [
            '@context' => $this->profile->contextId($origin),
            '@id' => $ids->graph(),
            '@type' => ['dcmitype:Dataset', 'prov:Entity'],
            'dcterms:conformsTo' => ['@id' => $this->profile->profileId($origin)],
            'dcterms:identifier' => (string) ($revision['revisionUuid'] ?? ''),
            'dcterms:isVersionOf' => ['@id' => $publicationId],
            'prov:wasDerivedFrom' => ['@id' => $projectId],
            'prov:generatedAtTime' => ['@value' => $this->timestamp($createdAt), '@type' => 'xsd:dateTime'],
            'dcterms:hasPart' => $this->uniqueIds($parts),
            '@graph' => $this->uniqueNodes($nodes),
        ];
        return ['resource' => $resource, 'externalReferences' => array_values(array_unique($external)), 'authorityLinks' => $authorityCount, 'nodes' => count($resource['@graph'])];
    }

    private function authorityDocument(array $preferences): array
    {
        $values = [];
        foreach ($preferences as $preference) { if (($preference['key'] ?? null) === PublicationAuthorityMappingProfile::PREFERENCE_KEY) { $values[] = (string) ($preference['value'] ?? ''); } }
        if (count($values) > 1) { throw PublicationAuthorityMappingException::unavailable(); }
        return $this->authorities->decode($values[0] ?? null);
    }

    private function appendMetadata(array &$owner, array &$nodes, array $rows, string $projectUuid, PublicationRevisionIds $ids): void
    {
        $records = [];
        foreach ($rows as $row) {
            $recordId = (int) ($row['recordId'] ?? 0); $entryId = (int) ($row['entryId'] ?? 0);
            if ($recordId < 1 || $entryId < 1) { throw new \InvalidArgumentException('Research graph metadata identity is missing.'); }
            $records[$recordId]['language'] = (string) ($row['language'] ?? '');
            $records[$recordId]['entries'][] = ['id' => $entryId, 'key' => (string) ($row['key'] ?? ''), 'value' => (string) ($row['value'] ?? '')];
        }
        if ($records === []) { return; }
        $owner['yenda:metadataRecord'] = [];
        foreach ($records as $recordId => $record) {
            $recordUri = $ids->metadataRecord($projectUuid, (int) $recordId); $owner['yenda:metadataRecord'][] = ['@id' => $recordUri];
            $entryRefs = [];
            foreach ($record['entries'] as $entry) {
                $entryUri = $ids->metadataEntry($projectUuid, (int) $entry['id']); $entryRefs[] = ['@id' => $entryUri];
                $nodes[] = ['@id' => $entryUri, '@type' => 'yenda:MetadataEntry', 'yenda:metadataKey' => $entry['key'], 'yenda:rawValue' => $entry['value']];
            }
            $recordNode = ['@id' => $recordUri, '@type' => 'yenda:MetadataRecord', 'yenda:metadataEntry' => ['@list' => $entryRefs]];
            if ($record['language'] !== '') { $recordNode['dcterms:language'] = $record['language']; }
            $nodes[] = $recordNode;
        }
    }

    private function appendTemplates(array &$nodes, array &$parts, array $templates, string $projectUuid, PublicationRevisionIds $ids): void
    {
        foreach ($templates as $template) {
            $templateId = (int) ($template['id'] ?? 0);
            if ($templateId < 1) { throw new \InvalidArgumentException('Research graph template identity is missing.'); }
            $templateUri = $ids->metadataTemplate($projectUuid, $templateId); $parts[] = ['@id' => $templateUri]; $fieldRefs = [];
            foreach ((array) ($template['sets'] ?? []) as $field) {
                $fieldId = (int) ($field['id'] ?? 0);
                if ($fieldId < 1) { throw new \InvalidArgumentException('Research graph metadata field identity is missing.'); }
                $fieldUri = $ids->metadataField($projectUuid, $fieldId); $fieldRefs[] = ['@id' => $fieldUri];
                $nodes[] = ['@id' => $fieldUri, '@type' => 'yenda:MetadataField', 'yenda:metadataKey' => (string) ($template['namespacePrefix'] ?? '').'.'.(string) ($field['tagName'] ?? '')];
            }
            $nodes[] = ['@id' => $templateUri, '@type' => 'yenda:MetadataTemplate', 'yenda:metadataField' => ['@list' => $fieldRefs]];
        }
    }

    private function dependency(array $dependencies, string $kind, string $source, ?string $target): ?array
    {
        foreach ($dependencies as $row) {
            if (($row['kind'] ?? null) === $kind && strtolower((string) ($row['sourceLayerUuid'] ?? '')) === $source
                && ($target === null || strtolower((string) ($row['targetUuid'] ?? '')) === $target)) { return $row; }
        }
        return null;
    }

    private function labels(array $metadata): array
    {
        $labels = [];
        foreach ($metadata as $row) {
            if (!in_array($row['key'] ?? null, ['HIBase.title', 'dc.title'], true)) { continue; }
            $value = trim((string) ($row['value'] ?? '')); $language = trim((string) ($row['language'] ?? ''));
            if ($value !== '') { $labels[] = $language === '' ? ['@value' => $value] : ['@value' => $value, '@language' => $language]; }
        }
        return $labels;
    }

    private function projectTitles(array $metadata): array
    {
        $values = [];
        foreach ($metadata as $row) {
            $value = trim((string) ($row['title'] ?? '')); $language = trim((string) ($row['language'] ?? ''));
            if ($value !== '') { $values[] = $language === '' ? ['@value' => $value] : ['@value' => $value, '@language' => $language]; }
        }
        return $values;
    }

    private function uniqueNodes(array $nodes): array
    {
        $result = [];
        foreach ($nodes as $node) {
            $id = (string) ($node['@id'] ?? '');
            if ($id === '') { throw new \InvalidArgumentException('Research graph node identity is missing.'); }
            if (isset($result[$id]) && $result[$id] !== $node) { throw new \InvalidArgumentException('Research graph node identity is ambiguous.'); }
            $result[$id] = $node;
        }
        return array_values($result);
    }

    private function uniqueIds(array $items): array
    {
        $result = [];
        foreach ($items as $item) { $id = (string) ($item['@id'] ?? ''); if ($id !== '') { $result[$id] = ['@id' => $id]; } }
        return array_values($result);
    }

    private function timestamp(int $milliseconds): string
    {
        $seconds = intdiv($milliseconds, 1000); $millis = $milliseconds % 1000;
        return gmdate('Y-m-d\TH:i:s', $seconds).'.'.str_pad((string) $millis, 3, '0', STR_PAD_LEFT).'Z';
    }
}
