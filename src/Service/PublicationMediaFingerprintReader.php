<?php

declare(strict_types=1);

namespace App\Service;

/**
 * Streams the safely resolved live full JPEG from one stable handle. Returned
 * evidence contains no repository path and is reusable by the T4d2 copier.
 */
final class PublicationMediaFingerprintReader
{
    public const PROFILE = 'yenda-publication-media-source-v1';
    private const BUFFER_SIZE = 1024 * 1024;
    private const MAX_JPEG_HEADER = 1024 * 1024;

    public function __construct(
        private readonly IiifLiveMediaResolver $resolver,
        private readonly PublicationSourceFingerprint $canonicalizer,
    ) {
    }

    /**
     * @param array{viewUuid:string,projectId:int,viewId:int,hash:string,width:int,height:int} $source
     * @param null|callable(int):void $chunkObserver test-only observation hook; receives cumulative bytes
     * @return array{viewUuid:string,sha256:string,byteLength:int,mediaType:string,width:int,height:int}
     */
    public function fingerprint(array $source, ?callable $chunkObserver = null): array
    {
        $resolved = $this->resolver->resolve([
            'id' => $source['viewId'],
            'projectId' => $source['projectId'],
            'hash' => $source['hash'],
            'width' => $source['width'],
            'height' => $source['height'],
        ]);
        if (!is_array($resolved)) {
            throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNAVAILABLE');
        }
        $path = $resolved['path'];
        $handle = @fopen($path, 'rb');
        if (!is_resource($handle)) {
            throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNAVAILABLE');
        }
        try {
            $stat = fstat($handle);
            if (!is_array($stat) || (int) ($stat['size'] ?? 0) < 1) {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_EMPTY');
            }
            $prefix = fread($handle, 65536);
            if (!is_string($prefix) || $prefix === '') {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNREADABLE');
            }
            $mime = (new \finfo(FILEINFO_MIME_TYPE))->buffer($prefix);
            if ($mime !== 'image/jpeg') {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_NOT_JPEG');
            }
            rewind($handle);
            [$width, $height] = $this->jpegDimensions($handle);
            if ($width !== $source['width'] || $height !== $source['height']) {
                throw new PublicationMediaFingerprintException('MEDIA_DIMENSIONS_MISMATCH');
            }
            [$digest, $length] = $this->hashPass($handle, $chunkObserver);
            // A second pass over the same open descriptor rejects an in-place
            // write or partial read without treating mtime/ctime as identity.
            [$confirmationDigest, $confirmationLength] = $this->hashPass($handle, null);
            $after = fstat($handle);
            if (!is_array($after)
                || $length !== $confirmationLength
                || $length !== (int) ($after['size'] ?? -1)
                || $length !== (int) ($stat['size'] ?? -2)
                || !hash_equals($digest, $confirmationDigest)
                || (int) ($stat['dev'] ?? -1) !== (int) ($after['dev'] ?? -2)
                || (int) ($stat['ino'] ?? -1) !== (int) ($after['ino'] ?? -2)) {
                throw new PublicationMediaFingerprintException('MEDIA_CHANGED_DURING_ACQUISITION');
            }
            // Unlinking the selected name during acquisition must fail closed.
            // Atomic replacement remains detectable by the required end pass.
            if (!is_file($path) || !is_readable($path)) {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_DISAPPEARED');
            }

            return [
                'viewUuid' => $source['viewUuid'],
                'sha256' => $digest,
                'byteLength' => $length,
                'mediaType' => 'image/jpeg',
                'width' => $width,
                'height' => $height,
            ];
        } finally {
            fclose($handle);
        }
    }

    /**
     * Tee the first of the two required stable-descriptor passes into a new
     * private staging file, then repeat the exact path/disappearance checks.
     *
     * @param array{viewUuid:string,projectId:int,viewId:int,hash:string,width:int,height:int} $source
     * @param array{viewUuid:string,sha256:string,byteLength:int,mediaType:string,width:int,height:int} $expected
     * @param null|callable(int):void $chunkObserver
     * @return array{viewUuid:string,sha256:string,byteLength:int,mediaType:string,width:int,height:int}
     */
    public function copyStable(array $source, array $expected, string $destination, ?callable $chunkObserver = null): array
    {
        $resolved = $this->resolver->resolve([
            'id' => $source['viewId'], 'projectId' => $source['projectId'], 'hash' => $source['hash'],
            'width' => $source['width'], 'height' => $source['height'],
        ]);
        if (!is_array($resolved)) { throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNAVAILABLE'); }
        $path = $resolved['path'];
        $input = @fopen($path, 'rb');
        $output = @fopen($destination, 'x+b');
        if (!is_resource($input) || !is_resource($output)) {
            if (is_resource($input)) { fclose($input); }
            if (is_resource($output)) { fclose($output); }
            throw new PublicationMediaFingerprintException('MEDIA_STAGING_UNAVAILABLE');
        }
        $complete = false;
        try {
            @chmod($destination, 0600);
            $before = fstat($input);
            if (!is_array($before) || (int) ($before['size'] ?? 0) < 1) { throw new PublicationMediaFingerprintException('MEDIA_SOURCE_EMPTY'); }
            $prefix = fread($input, 65536);
            if (!is_string($prefix) || $prefix === '' || (new \finfo(FILEINFO_MIME_TYPE))->buffer($prefix) !== 'image/jpeg') {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_NOT_JPEG');
            }
            rewind($input);
            [$width, $height] = $this->jpegDimensions($input);
            if ($width !== $source['width'] || $height !== $source['height']) { throw new PublicationMediaFingerprintException('MEDIA_DIMENSIONS_MISMATCH'); }
            if (fseek($input, 0) !== 0) { throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNREADABLE'); }
            $hash = hash_init('sha256');
            $length = 0;
            while (!feof($input)) {
                $chunk = fread($input, self::BUFFER_SIZE);
                if (!is_string($chunk) || ($chunk === '' && !feof($input))) { throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNREADABLE'); }
                if ($chunk === '') { break; }
                $offset = 0;
                while ($offset < strlen($chunk)) {
                    $written = fwrite($output, substr($chunk, $offset));
                    if (!is_int($written) || $written < 1) { throw new PublicationMediaFingerprintException('MEDIA_STAGING_WRITE_FAILED'); }
                    $offset += $written;
                }
                hash_update($hash, $chunk);
                $length += strlen($chunk);
                if ($chunkObserver !== null) { $chunkObserver($length); }
            }
            $digest = hash_final($hash);
            if (!fflush($output) || (function_exists('fsync') && !fsync($output))) { throw new PublicationMediaFingerprintException('MEDIA_STAGING_WRITE_FAILED'); }
            [$confirmationDigest, $confirmationLength] = $this->hashPass($input, null);
            $after = fstat($input);
            $staged = fstat($output);
            if (!is_array($after) || !is_array($staged)
                || $length !== $confirmationLength || $length !== (int) ($before['size'] ?? -1)
                || $length !== (int) ($after['size'] ?? -2) || $length !== (int) ($staged['size'] ?? -3)
                || !hash_equals($digest, $confirmationDigest)
                || (int) ($before['dev'] ?? -1) !== (int) ($after['dev'] ?? -2)
                || (int) ($before['ino'] ?? -1) !== (int) ($after['ino'] ?? -2)
                || !is_file($path) || !is_readable($path)) {
                throw new PublicationMediaFingerprintException('MEDIA_CHANGED_DURING_ACQUISITION');
            }
            $actual = ['viewUuid' => $source['viewUuid'], 'sha256' => $digest, 'byteLength' => $length, 'mediaType' => 'image/jpeg', 'width' => $width, 'height' => $height];
            foreach (['viewUuid', 'sha256', 'byteLength', 'mediaType', 'width', 'height'] as $key) {
                if (($actual[$key] ?? null) !== ($expected[$key] ?? null)) { throw new PublicationMediaFingerprintException('MEDIA_STAGED_EVIDENCE_MISMATCH'); }
            }
            $complete = true;
            return $actual;
        } finally {
            fclose($input);
            fclose($output);
            if (!$complete && is_file($destination)) { @unlink($destination); }
        }
    }

    /** @param list<array<string,mixed>> $fingerprints */
    public function aggregateDigest(array $fingerprints): string
    {
        usort($fingerprints, static fn (array $left, array $right): int => strcmp((string) $left['viewUuid'], (string) $right['viewUuid']));

        return hash('sha256', self::PROFILE."\n".$this->canonicalizer->canonicalJson($fingerprints));
    }

    /** @return array{string,int} */
    private function hashPass($handle, ?callable $observer): array
    {
        if (fseek($handle, 0) !== 0) {
            throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNREADABLE');
        }
        $context = hash_init('sha256');
        $length = 0;
        while (!feof($handle)) {
            $chunk = fread($handle, self::BUFFER_SIZE);
            if (!is_string($chunk)) {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNREADABLE');
            }
            if ($chunk === '') {
                if (!feof($handle)) {
                    throw new PublicationMediaFingerprintException('MEDIA_SOURCE_UNREADABLE');
                }
                break;
            }
            hash_update($context, $chunk);
            $length += strlen($chunk);
            if ($observer !== null) {
                $observer($length);
            }
        }
        if ($length < 1) {
            throw new PublicationMediaFingerprintException('MEDIA_SOURCE_EMPTY');
        }

        return [hash_final($context), $length];
    }

    /** @return array{int,int} */
    private function jpegDimensions($handle): array
    {
        if (fread($handle, 2) !== "\xFF\xD8") {
            throw new PublicationMediaFingerprintException('MEDIA_SOURCE_NOT_JPEG');
        }
        $inspected = 2;
        $startOfFrame = [0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF];
        while ($inspected < self::MAX_JPEG_HEADER) {
            do {
                $byte = fread($handle, 1);
                ++$inspected;
                if ($byte === '' || $byte === false) {
                    throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
                }
            } while (ord($byte) !== 0xFF);
            do {
                $markerByte = fread($handle, 1);
                ++$inspected;
                if ($markerByte === '' || $markerByte === false) {
                    throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
                }
                $marker = ord($markerByte);
            } while ($marker === 0xFF);
            if ($marker === 0xD9 || $marker === 0xDA) {
                break;
            }
            if ($marker === 0x01 || ($marker >= 0xD0 && $marker <= 0xD8)) {
                continue;
            }
            $lengthBytes = fread($handle, 2);
            $inspected += 2;
            if (!is_string($lengthBytes) || strlen($lengthBytes) !== 2) {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
            }
            $segmentLength = unpack('n', $lengthBytes)[1];
            if ($segmentLength < 2) {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
            }
            if (in_array($marker, $startOfFrame, true)) {
                $frame = fread($handle, 5);
                if (!is_string($frame) || strlen($frame) !== 5) {
                    throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
                }
                $dimensions = unpack('Cprecision/nheight/nwidth', $frame);
                $width = (int) ($dimensions['width'] ?? 0);
                $height = (int) ($dimensions['height'] ?? 0);
                if ($width < 1 || $height < 1) {
                    throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
                }

                return [$width, $height];
            }
            $skip = $segmentLength - 2;
            if ($skip > 0 && fseek($handle, $skip, SEEK_CUR) !== 0) {
                throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
            }
            $inspected += $skip;
        }
        throw new PublicationMediaFingerprintException('MEDIA_SOURCE_CORRUPT');
    }
}
