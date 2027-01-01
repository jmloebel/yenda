<?php

declare(strict_types=1);

namespace App\Service;

/** Offline/local structural, closure, digest and CAS verifier. No network I/O. */
final class PublicationRevisionArtifactValidator
{
    public function __construct(
        private readonly PublicationRevisionStorage $storage,
        private readonly PublicationRevisionIntegrity $integrity,
        private readonly PublicationMediaCas $cas,
        private readonly PublicationResearchGraphProfile $researchProfile,
    ) {}

    /** @return array{revisionDigest:string,artifactCount:int,mediaCount:int,validatedAt:int,revisionUuid:string,publicationUuid:string,projectUuid:string,sourceFingerprint:string} */
    public function validate(string $candidateRoot, ?string $expectedRevisionUuid = null, bool $immutable = false): array
    {
        $document = $this->inspectIntegrity($candidateRoot, $expectedRevisionUuid, $immutable);
        $publicationOrigin = $this->validatedPublicationOrigin((string) $document['publicationOrigin']);
        $revisionUuid = strtolower((string) ($document['revisionUuid'] ?? ''));
        $ids = new PublicationRevisionIds($publicationOrigin, (string) $document['publicationUuid'], $revisionUuid);
        $prefix = $ids->base().'/';
        $external = array_fill_keys((array) ($document['reviewedExternalReferences'] ?? []), true);
        $entries = (array) ($document['artifacts'] ?? []);
        if ($entries === []) { throw new \RuntimeException('Candidate artifact list is empty.'); }
        $paths = []; $resourceIds = []; $graphNodeIds = []; $references = []; $mediaCount = 0; $previousPath = null;
        foreach ($entries as $entry) {
            if (!is_array($entry)) { throw new \RuntimeException('Candidate artifact entry is invalid.'); }
            $path = $this->storage->relativePath((string) ($entry['path'] ?? ''));
            if (isset($paths[$path]) || ($previousPath !== null && strcmp($previousPath, $path) >= 0)) { throw new \RuntimeException('Candidate artifact paths are duplicate or unsorted.'); }
            $previousPath = $path; $paths[$path] = true;
            $digest = strtolower((string) ($entry['sha256'] ?? ''));
            if (preg_match('/\A[0-9a-f]{64}\z/D', $digest) !== 1 || (int) ($entry['byteLength'] ?? 0) < 1 || !is_string($entry['kind'] ?? null) || !is_string($entry['mediaType'] ?? null)) { throw new \RuntimeException('Candidate artifact evidence is invalid.'); }
            if (($entry['kind'] ?? null) === 'image') {
                ++$mediaCount;
                if (($entry['mediaType'] ?? null) !== 'image/jpeg' || (int) ($entry['width'] ?? 0) < 1 || (int) ($entry['height'] ?? 0) < 1) { throw new \RuntimeException('Candidate image evidence is invalid.'); }
                $this->cas->verify($this->storage->casPath($digest), ['sha256' => $digest, 'byteLength' => (int) $entry['byteLength'], 'mediaType' => 'image/jpeg', 'width' => (int) $entry['width'], 'height' => (int) $entry['height']], true);
                $viewUuid = $this->viewUuidFromImagePath($path);
                $resourceIds[$ids->image($viewUuid)] = $path;
                continue;
            }
            $file = $candidateRoot.DIRECTORY_SEPARATOR.str_replace('/', DIRECTORY_SEPARATOR, $path);
            if (!is_file($file) || is_link($file) || @filesize($file) !== (int) $entry['byteLength'] || !hash_equals($digest, (string) @hash_file('sha256', $file))) { throw new \RuntimeException('Candidate artifact bytes do not match integrity evidence.'); }
            $raw = @file_get_contents($file);
            $resource = is_string($raw) ? json_decode($raw, true, 512, JSON_THROW_ON_ERROR) : null;
            if (!is_array($resource)) { throw new \RuntimeException('Candidate JSON-LD document is invalid.'); }
            $kind = (string) $entry['kind'];
            if ($kind === 'research-graph') {
                if (($entry['mediaType'] ?? null) !== $this->researchProfile->mediaType($publicationOrigin)
                    || ($resource['@context'] ?? null) !== $this->researchProfile->contextId($publicationOrigin)) {
                    throw new \RuntimeException('Candidate research graph profile is invalid.');
                }
            } elseif (($resource['@context'] ?? null) !== IiifLiveProjector::PRESENTATION_CONTEXT
                || ($entry['mediaType'] ?? null) !== 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"') {
                throw new \RuntimeException('Candidate JSON-LD context is invalid.');
            }
            $this->validateShape($resource, $kind, $publicationOrigin, $ids);
            if ($kind === 'research-graph') {
                foreach ($resource['@graph'] as $node) { $graphNodeIds[(string) $node['@id']] = true; }
            }
            $id = (string) ($resource['id'] ?? ($resource['@id'] ?? ''));
            if (!str_starts_with($id, $prefix) && $id !== rtrim($prefix, '/')) { throw new \RuntimeException('Candidate resource identity is outside its Revision.'); }
            if (isset($resourceIds[$id])) { throw new \RuntimeException('Candidate resource identity is duplicated.'); }
            $resourceIds[$id] = $path;
            $this->collectReferences($resource, $references);
            $encoded = json_encode($resource, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            if (str_contains($encoded, '/api/iiif/3/live/') || str_contains($encoded, '/api/legacy/') || str_contains($encoded, 'file://') || str_contains($encoded, 'token=') || str_contains($encoded, '/var/') || str_contains($encoded, '/Users/')) { throw new \RuntimeException('Candidate contains a forbidden live/private identifier.'); }
            if ($this->containsKey($resource, 'service')) { throw new \RuntimeException('Candidate direct-image profile forbids Image API services.'); }
        }
        foreach ($references as $reference) {
            if (str_starts_with($reference, $prefix)) {
                if (!isset($resourceIds[$reference])) { throw new \RuntimeException('Candidate internal reference closure is incomplete.'); }
            } elseif (str_starts_with($reference, rtrim($publicationOrigin, '/').'/id/')) {
                if (!isset($graphNodeIds[$reference])) { throw new \RuntimeException('Candidate research graph reference closure is incomplete.'); }
            } elseif (!$this->trustedInternalReference($reference, $publicationOrigin) && !isset($external[$reference]) && !in_array($reference, [IiifLiveProjector::PRESENTATION_CONTEXT, 'http://www.w3.org/TR/media-frags/'], true)) {
                throw new \RuntimeException('Candidate contains an unreviewed external reference.');
            }
        }
        $actualFiles = [];
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($candidateRoot, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::SELF_FIRST);
        foreach ($iterator as $item) {
            if ($item->isLink()) { throw new \RuntimeException('Candidate tree contains a symlink.'); }
            if ($immutable && ((@fileperms($item->getPathname()) & 0777) !== ($item->isDir() ? 0500 : 0400))) { throw new \RuntimeException('Candidate tree is not immutable.'); }
            if ($item->isFile()) {
                $relative = str_replace(DIRECTORY_SEPARATOR, '/', substr($item->getPathname(), strlen($candidateRoot) + 1));
                if ($relative !== 'integrity.json') { $actualFiles[$relative] = true; }
            }
        }
        $jsonPaths = [];
        foreach ($entries as $entry) { if (($entry['kind'] ?? null) !== 'image') { $jsonPaths[(string) $entry['path']] = true; } }
        ksort($actualFiles); ksort($jsonPaths);
        if ($actualFiles !== $jsonPaths) { throw new \RuntimeException('Candidate tree contains missing or unexpected files.'); }
        return [
            'revisionDigest' => strtolower((string) $document['revisionDigest']), 'artifactCount' => count($entries), 'mediaCount' => $mediaCount,
            'validatedAt' => $this->timestamp((string) ($document['createdAt'] ?? '')),
            'revisionUuid' => $revisionUuid, 'publicationUuid' => strtolower((string) ($document['publicationUuid'] ?? '')),
            'projectUuid' => strtolower((string) ($document['projectUuid'] ?? '')),
            'sourceFingerprint' => strtolower((string) ($document['source']['fingerprint'] ?? '')),
        ];
    }

    /**
     * Verifies the immutable root and its digest-bound evidence without walking
     * every artifact. HTTP resolution then verifies the requested exact bytes;
     * sealing and operator checks continue to call validate() for the full tree.
     *
     * @return array<string,mixed>
     */
    public function inspectIntegrity(string $candidateRoot, ?string $expectedRevisionUuid = null, bool $immutable = false): array
    {
        if (!is_dir($candidateRoot) || is_link($candidateRoot)) { throw new \RuntimeException('Candidate tree is unavailable.'); }
        if ($immutable && ((@fileperms($candidateRoot) & 0777) !== 0500)) { throw new \RuntimeException('Candidate root is not immutable.'); }
        $integrityPath = $candidateRoot.DIRECTORY_SEPARATOR.'integrity.json';
        if (!is_file($integrityPath) || is_link($integrityPath)) { throw new \RuntimeException('Candidate integrity document is unavailable.'); }
        if ($immutable && ((@fileperms($integrityPath) & 0777) !== 0400)) { throw new \RuntimeException('Candidate integrity document is not immutable.'); }
        $rawIntegrity = @file_get_contents($integrityPath);
        if (!is_string($rawIntegrity)) { throw new \RuntimeException('Candidate integrity document is unreadable.'); }
        $document = json_decode($rawIntegrity, true, 512, JSON_THROW_ON_ERROR);
        if (!is_array($document) || ($document['profile'] ?? null) !== PublicationRevisionIntegrity::PROFILE
            || ($document['representationProfile'] ?? null) !== PublicationDeterministicJson::PROFILE
            || !PublicationSourceFingerprint::supports((string) ($document['source']['profile'] ?? ''))
            || ($document['rightsPolicy'] ?? null) !== PublicationRightsPolicy::PROFILE
            || !is_string($document['publicationOrigin'] ?? null)
            || !is_string($document['revisionDigest'] ?? null)
            || !hash_equals($this->integrity->digest($document), strtolower((string) $document['revisionDigest']))) {
            throw new \RuntimeException('Candidate integrity profile or revision digest is invalid.');
        }
        if (!hash_equals($this->integrity->encode($document), $rawIntegrity)) {
            throw new \RuntimeException('Candidate integrity document bytes are not canonical.');
        }
        $this->validatedPublicationOrigin((string) $document['publicationOrigin']);
        $revisionUuid = strtolower((string) ($document['revisionUuid'] ?? ''));
        if ($expectedRevisionUuid !== null && !hash_equals(strtolower($expectedRevisionUuid), $revisionUuid)) {
            throw new \RuntimeException('Candidate Revision identity mismatch.');
        }

        return $document;
    }

    private function validateShape(array $resource, string $kind, string $origin, PublicationRevisionIds $ids): void
    {
        if ($kind === 'research-graph') {
            if (($resource['@id'] ?? null) !== $ids->graph()
                || !is_array($resource['@type'] ?? null)
                || !in_array('dcmitype:Dataset', $resource['@type'], true)
                || !in_array('prov:Entity', $resource['@type'], true)
                || ($resource['dcterms:conformsTo']['@id'] ?? null) !== $this->researchProfile->profileId($origin)
                || !is_array($resource['@graph'] ?? null) || !array_is_list($resource['@graph']) || $resource['@graph'] === []) {
                throw new \RuntimeException('Candidate research graph shape is invalid.');
            }
            $seen = [];
            foreach ($resource['@graph'] as $node) {
                $id = is_array($node) ? (string) ($node['@id'] ?? '') : '';
                if ($id === '' || isset($seen[$id]) || !str_starts_with($id, rtrim($origin, '/').'/id/')) { throw new \RuntimeException('Candidate research graph node identity is invalid.'); }
                $seen[$id] = true;
            }
            return;
        }
        $type = (string) ($resource['type'] ?? '');
        $expected = match ($kind) {
            'collection' => 'Collection', 'manifest' => 'Manifest', 'canvas' => 'Canvas',
            'painting-page', 'layer-page' => 'AnnotationPage',
            'painting-annotation', 'layer-annotation', 'link-annotation', 'tag-annotation' => 'Annotation',
            default => throw new \RuntimeException('Candidate resource kind is unsupported.'),
        };
        if ($type !== $expected || !is_string($resource['id'] ?? null)) { throw new \RuntimeException('Candidate resource shape is invalid.'); }
        if (in_array($type, ['Collection', 'Manifest', 'AnnotationPage'], true) && !is_array($resource['items'] ?? null)) { throw new \RuntimeException('Candidate resource items are invalid.'); }
        if ($type === 'Canvas' && ((int) ($resource['width'] ?? 0) < 1 || (int) ($resource['height'] ?? 0) < 1 || !is_array($resource['items'] ?? null))) { throw new \RuntimeException('Candidate Canvas shape is invalid.'); }
        if ($type === 'Annotation' && (!is_string($resource['motivation'] ?? null) || !array_key_exists('target', $resource))) { throw new \RuntimeException('Candidate Annotation shape is invalid.'); }
        if ($kind === 'painting-annotation' && (($resource['motivation'] ?? null) !== 'painting' || ($resource['body']['type'] ?? null) !== 'Image' || ($resource['body']['format'] ?? null) !== 'image/jpeg')) { throw new \RuntimeException('Candidate painting Annotation is invalid.'); }
    }

    private function collectReferences(mixed $value, array &$references): void
    {
        if (!is_array($value)) { return; }
        foreach ($value as $key => $item) {
            if (in_array($key, ['id', '@id', 'target', 'source', 'rights', 'conformsTo', 'profile'], true) && is_string($item) && preg_match('/\Ahttps?:\/\//i', $item) === 1) { $references[$item] = $item; }
            $this->collectReferences($item, $references);
        }
    }

    private function trustedInternalReference(string $reference, string $origin): bool
    {
        $origin = rtrim($origin, '/');
        return $reference === $this->researchProfile->contextId($origin)
            || $reference === $this->researchProfile->profileId($origin);
    }

    private function containsKey(mixed $value, string $wanted): bool
    {
        if (!is_array($value)) { return false; }
        foreach ($value as $key => $item) { if ($key === $wanted || $this->containsKey($item, $wanted)) { return true; } }
        return false;
    }

    private function viewUuidFromImagePath(string $path): string
    {
        if (preg_match('/\Aview\/([0-9a-f-]{36})\/image\/full\.jpg\z/D', $path, $match) !== 1) { throw new \RuntimeException('Candidate logical image path is invalid.'); }
        return $match[1];
    }

    private function timestamp(string $value): int
    {
        $parsed = \DateTimeImmutable::createFromFormat('!Y-m-d\TH:i:s.v\Z', $value, new \DateTimeZone('UTC'));
        if (!$parsed instanceof \DateTimeImmutable || $parsed->format('Y-m-d\TH:i:s.v\Z') !== $value) { throw new \RuntimeException('Candidate creation timestamp is invalid.'); }
        return ((int) $parsed->format('U')) * 1000 + (int) $parsed->format('v');
    }

    /** Historic candidates retain their recorded origin, but it must remain a safe canonical origin. */
    private function validatedPublicationOrigin(string $origin): string
    {
        if ($origin === '' || strlen($origin) > 2048 || filter_var($origin, FILTER_VALIDATE_URL) === false) {
            throw new \RuntimeException('Candidate publication origin is invalid.');
        }
        $parts = parse_url($origin);
        if (!is_array($parts) || !is_string($parts['scheme'] ?? null) || !is_string($parts['host'] ?? null)
            || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])
            || !in_array((string) ($parts['path'] ?? ''), ['', '/'], true)) {
            throw new \RuntimeException('Candidate publication origin is invalid.');
        }
        $scheme = strtolower((string) $parts['scheme']);
        $host = strtolower((string) $parts['host']);
        $loopback = $scheme === 'http' && in_array($host, ['localhost', '127.0.0.1'], true);
        if ($scheme !== 'https' && !$loopback) { throw new \RuntimeException('Candidate publication origin is unsafe.'); }
        $port = $parts['port'] ?? null;
        if ($port !== null && (!is_int($port) || $port < 1 || $port > 65535)) { throw new \RuntimeException('Candidate publication origin is invalid.'); }
        if (($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80)) { $port = null; }
        $canonical = $scheme.'://'.$host.($port === null ? '' : ':'.$port);
        if ($canonical !== $origin && $canonical.'/' !== $origin) { throw new \RuntimeException('Candidate publication origin is not canonical.'); }

        return $canonical;
    }
}
