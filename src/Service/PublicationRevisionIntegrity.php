<?php

declare(strict_types=1);

namespace App\Service;

/** Frozen yenda-publication-integrity-v1 root and revision digest. */
final class PublicationRevisionIntegrity
{
    public const PROFILE = 'yenda-publication-integrity-v1';
    public const DOMAIN = "YENDA-PUBLICATION-REVISION\0";

    public function __construct(private readonly PublicationJcsCanonicalizer $jcs, private readonly PublicationDeterministicJson $json) {}

    /** @param list<array<string,mixed>> $artifacts */
    public function create(array $revision, string $origin, string $sourceFingerprint, array $summary, array $artifacts, array $externalReferences): array
    {
        usort($artifacts, static fn (array $left, array $right): int => strcmp((string) $left['path'], (string) $right['path']));
        $externalReferences = array_values(array_unique(array_map('strval', $externalReferences)));
        sort($externalReferences, SORT_STRING);
        $createdAtMs = (int) ($revision['createdAt'] ?? 0);
        if ($createdAtMs < 1) { throw new \InvalidArgumentException('Revision creation time is unavailable.'); }
        $seconds = intdiv($createdAtMs, 1000);
        $millis = $createdAtMs % 1000;
        $payload = [
            'profile' => self::PROFILE,
            'projectUuid' => (string) ($revision['projectUuid'] ?? ''),
            'publicationUuid' => (string) ($revision['publicationUuid'] ?? ''),
            'revisionUuid' => (string) ($revision['revisionUuid'] ?? ''),
            'publicationOrigin' => $origin,
            'createdAt' => gmdate('Y-m-d\TH:i:s', $seconds).'.'.str_pad((string) $millis, 3, '0', STR_PAD_LEFT).'Z',
            'yenda' => ['version' => YendaReleaseVersion::VERSION, 'build' => YendaReleaseVersion::BUILD],
            'source' => ['profile' => PublicationSourceFingerprint::PROFILE, 'fingerprint' => strtolower($sourceFingerprint)],
            'representationProfile' => PublicationDeterministicJson::PROFILE,
            'selection' => (array) ($summary['selection'] ?? []),
            'dependencies' => (array) ($summary['dependencies'] ?? []),
            'rightsPolicy' => (string) ($summary['rightsPolicy'] ?? PublicationRightsPolicy::PROFILE),
            'interoperability' => (array) ($summary['interoperability'] ?? []),
            'reviewedExternalReferences' => $externalReferences,
            'artifacts' => $artifacts,
        ];
        $payload['revisionDigest'] = $this->digest($payload);
        return $payload;
    }

    public function digest(array $document): string
    {
        unset($document['revisionDigest']);
        return hash('sha256', self::DOMAIN.self::PROFILE."\0".$this->jcs->encode($document));
    }

    public function encode(array $document): string { return $this->json->encode($document); }
}
