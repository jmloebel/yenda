<?php

declare(strict_types=1);

namespace App\Service;

/** Public, immutable profile/context documents for yenda-research-graph-v1. */
final class PublicationResearchGraphProfile
{
    public const PROFILE = 'yenda-research-graph-v1';
    public const VERSION = 1;

    public function contextId(string $origin): string { return rtrim($origin, '/').'/contexts/yenda-research-graph/1'; }
    public function profileId(string $origin): string { return rtrim($origin, '/').'/profiles/yenda-research-graph/1'; }
    public function vocabulary(string $origin): string { return $this->profileId($origin).'#'; }
    public function mediaType(string $origin): string { return 'application/ld+json;profile="'.$this->profileId($origin).'"'; }

    /** @return array<string,mixed> */
    public function context(string $origin): array
    {
        return ['@context' => [
            '@version' => 1.1,
            'dcterms' => 'http://purl.org/dc/terms/',
            'dcmitype' => 'http://purl.org/dc/dcmitype/',
            'prov' => 'http://www.w3.org/ns/prov#',
            'rdf' => 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
            'rdfs' => 'http://www.w3.org/2000/01/rdf-schema#',
            'skos' => 'http://www.w3.org/2004/02/skos/core#',
            'xsd' => 'http://www.w3.org/2001/XMLSchema#',
            'yenda' => $this->vocabulary($origin),
        ]];
    }

    /** @return array<string,mixed> */
    public function profile(string $origin): array
    {
        $id = $this->profileId($origin);
        $vocabulary = $this->vocabulary($origin);
        $classes = ['Project', 'Publication', 'ResearchObject', 'View', 'Layer', 'MetadataRecord', 'MetadataEntry', 'MetadataTemplate', 'MetadataField'];
        $properties = ['iiifResource', 'hasView', 'hasLayer', 'contentOrder', 'layerOrder', 'metadataRecord', 'metadataEntry', 'metadataTemplate', 'metadataField', 'metadataKey', 'rawValue', 'polygonModel', 'red', 'green', 'blue', 'opacity', 'linkTarget'];
        $terms = [];
        foreach ($classes as $term) { $terms[] = ['@id' => $vocabulary.$term, '@type' => 'rdfs:Class', 'rdfs:label' => [['@value' => $term, '@language' => 'en']]]; }
        foreach ($properties as $term) { $terms[] = ['@id' => $vocabulary.$term, '@type' => 'rdf:Property', 'rdfs:label' => [['@value' => $term, '@language' => 'en']]]; }
        return [
            '@context' => $this->contextId($origin),
            '@id' => $id,
            '@type' => ['dcterms:Standard', 'prov:Entity'],
            'dcterms:title' => [['@value' => 'Yenda Research Graph Profile 1', '@language' => 'en']],
            'dcterms:description' => [['@value' => 'Versioned JSON-LD projection of the explicitly selected immutable Yenda publication revision. It does not replace authoritative Yenda or PeTAL data.', '@language' => 'en']],
            'dcterms:issued' => ['@value' => '2026-08-23', '@type' => 'xsd:date'],
            'dcterms:conformsTo' => [
                ['@id' => 'https://www.w3.org/TR/json-ld11/'],
                ['@id' => 'http://www.w3.org/TR/prov-o/'],
                ['@id' => 'http://www.w3.org/TR/skos-reference/'],
            ],
            '@graph' => $terms,
        ];
    }
}
