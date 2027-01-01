<?php

declare(strict_types=1);

namespace App\Service;

/** Exact project preference and snapshot contract for reviewed tag authorities. */
final class PublicationAuthorityMappingProfile
{
    public const PROFILE = 'yenda-authority-mappings-v1';
    public const PREFERENCE_KEY = 'interoperability.authorityMappings';
    public const MAX_MAPPINGS = 32;

    /** @var array<string,string> */
    public const RELATIONS = [
        'exactMatch' => 'http://www.w3.org/2004/02/skos/core#exactMatch',
        'closeMatch' => 'http://www.w3.org/2004/02/skos/core#closeMatch',
        'broadMatch' => 'http://www.w3.org/2004/02/skos/core#broadMatch',
        'narrowMatch' => 'http://www.w3.org/2004/02/skos/core#narrowMatch',
        'relatedMatch' => 'http://www.w3.org/2004/02/skos/core#relatedMatch',
    ];

    /** @return array{profile:string,mappings:list<array{metadataKey:string,relation:string}>,reviewedAt:int,reviewedByUserId:int} */
    public function emptyDocument(): array
    {
        return ['profile' => self::PROFILE, 'mappings' => [], 'reviewedAt' => 0, 'reviewedByUserId' => 0];
    }

    /** @return array{profile:string,mappings:list<array{metadataKey:string,relation:string}>,reviewedAt:int,reviewedByUserId:int} */
    public function decode(?string $raw): array
    {
        if ($raw === null) { return $this->emptyDocument(); }
        if ($raw === '' || strlen($raw) > 131072) { throw PublicationAuthorityMappingException::unavailable(); }
        try { $document = json_decode($raw, true, 32, JSON_THROW_ON_ERROR); }
        catch (\JsonException) { throw PublicationAuthorityMappingException::unavailable(); }
        if (!is_array($document) || array_is_list($document)
            || array_diff(array_keys($document), ['profile', 'mappings', 'reviewedAt', 'reviewedByUserId']) !== []
            || ($document['profile'] ?? null) !== self::PROFILE
            || !is_int($document['reviewedAt'] ?? null) || (int) $document['reviewedAt'] < 0
            || !is_int($document['reviewedByUserId'] ?? null) || (int) $document['reviewedByUserId'] < 0) {
            throw PublicationAuthorityMappingException::unavailable();
        }
        $document['mappings'] = $this->normalizeMappings($document['mappings'] ?? null, false);
        return $document;
    }

    /** @return array{profile:string,mappings:list<array{metadataKey:string,relation:string}>,reviewedAt:int,reviewedByUserId:int} */
    public function reviewedDocument(mixed $mappings, int $actorUserId, int $reviewedAt): array
    {
        if ($actorUserId < 1 || $reviewedAt < 1) { throw PublicationAuthorityMappingException::invalid(); }
        return [
            'profile' => self::PROFILE,
            'mappings' => $this->normalizeMappings($mappings, true),
            'reviewedAt' => $reviewedAt,
            'reviewedByUserId' => $actorUserId,
        ];
    }

    public function encode(array $document): string
    {
        return json_encode($document, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";
    }

    public function version(array $document): string { return hash('sha256', self::PROFILE."\0".$this->encode($document)); }

    /** @return list<array{relation:string,property:string,uri:string}> */
    public function authorityLinks(array $metadata, array $document): array
    {
        $byKey = [];
        foreach ($document['mappings'] ?? [] as $mapping) { $byKey[(string) $mapping['metadataKey']] = (string) $mapping['relation']; }
        $links = [];
        foreach ($metadata as $row) {
            if (!is_array($row)) { continue; }
            $key = (string) ($row['key'] ?? '');
            if (!isset($byKey[$key])) { continue; }
            $raw = trim((string) ($row['value'] ?? ''));
            if ($raw === '') { continue; }
            $uri = $this->authorityUri($raw);
            if ($uri === null) { throw PublicationAuthorityMappingException::invalid('authority_value_not_https_uri'); }
            $relation = $byKey[$key];
            $links[$relation.'|'.$uri] = ['relation' => $relation, 'property' => 'skos:'.$relation, 'uri' => $uri];
        }
        ksort($links, SORT_STRING);
        return array_values($links);
    }

    public function authorityUri(string $value): ?string
    {
        if ($value === '' || strlen($value) > 2048 || preg_match('/[\x00-\x20\x7f]/', $value) === 1 || filter_var($value, FILTER_VALIDATE_URL) === false) { return null; }
        $parts = parse_url($value);
        if (!is_array($parts) || strtolower((string) ($parts['scheme'] ?? '')) !== 'https' || !is_string($parts['host'] ?? null)
            || $parts['host'] === '' || isset($parts['user']) || isset($parts['pass'])) { return null; }
        return $value;
    }

    /** @return list<array{metadataKey:string,relation:string}> */
    private function normalizeMappings(mixed $mappings, bool $input): array
    {
        if (!is_array($mappings) || !array_is_list($mappings)) {
            throw $input ? PublicationAuthorityMappingException::invalid() : PublicationAuthorityMappingException::unavailable();
        }
        if (count($mappings) > self::MAX_MAPPINGS) {
            throw $input ? PublicationAuthorityMappingException::invalid('authority_mapping_bound_exceeded') : PublicationAuthorityMappingException::unavailable();
        }
        $result = [];
        foreach ($mappings as $mapping) {
            if (!is_array($mapping) || array_is_list($mapping) || array_diff(array_keys($mapping), ['metadataKey', 'relation']) !== []) {
                throw $input ? PublicationAuthorityMappingException::invalid() : PublicationAuthorityMappingException::unavailable();
            }
            $key = trim((string) ($mapping['metadataKey'] ?? ''));
            $relation = (string) ($mapping['relation'] ?? '');
            if ($key === '' || strlen($key) > 255 || preg_match('/[\x00-\x1f\x7f]/', $key) === 1 || !isset(self::RELATIONS[$relation]) || isset($result[$key])) {
                throw $input ? PublicationAuthorityMappingException::invalid() : PublicationAuthorityMappingException::unavailable();
            }
            $result[$key] = ['metadataKey' => $key, 'relation' => $relation];
        }
        ksort($result, SORT_STRING);
        return array_values($result);
    }
}
