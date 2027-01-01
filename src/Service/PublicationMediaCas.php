<?php

declare(strict_types=1);

namespace App\Service;

/** Create-once, verified SHA-256 media content-addressed storage. */
final class PublicationMediaCas
{
    private const BUFFER_SIZE = 1024 * 1024;

    public function __construct(private readonly PublicationRevisionStorage $storage) {}

    /** @param array{sha256:string,byteLength:int,mediaType:string,width:int,height:int} $evidence */
    public function install(string $stagedFile, array $evidence, ?callable $checkpoint = null): array
    {
        $digest = strtolower((string) ($evidence['sha256'] ?? ''));
        if (!is_file($stagedFile) || is_link($stagedFile)) { throw new \RuntimeException('CAS source is unavailable.'); }
        $this->verify($stagedFile, $evidence);
        $directory = $this->storage->casPrefixDirectory($digest);
        $destination = $this->storage->casPath($digest);
        if ($checkpoint !== null) { $checkpoint('before_cas_install'); }
        if (is_file($destination) || is_link($destination)) {
            $this->verify($destination, $evidence, true);
            if ($checkpoint !== null) { $checkpoint('after_cas_install'); }
            return ['digest' => $digest, 'reused' => true];
        }
        $temporary = $directory.DIRECTORY_SEPARATOR.'.pending-'.bin2hex(random_bytes(16));
        $input = @fopen($stagedFile, 'rb');
        $output = @fopen($temporary, 'x+b');
        if (!is_resource($input) || !is_resource($output)) {
            if (is_resource($input)) { fclose($input); }
            if (is_resource($output)) { fclose($output); }
            throw new \RuntimeException('CAS temporary allocation failed.');
        }
        $complete = false;
        try {
            @chmod($temporary, 0600);
            while (!feof($input)) {
                $chunk = fread($input, self::BUFFER_SIZE);
                if (!is_string($chunk) || ($chunk === '' && !feof($input))) { throw new \RuntimeException('CAS copy read failed.'); }
                if ($chunk === '') { break; }
                $offset = 0;
                while ($offset < strlen($chunk)) {
                    $written = fwrite($output, substr($chunk, $offset));
                    if (!is_int($written) || $written < 1) { throw new \RuntimeException('CAS copy write failed.'); }
                    $offset += $written;
                }
            }
            if (!fflush($output) || (function_exists('fsync') && !fsync($output))) { throw new \RuntimeException('CAS durability sync failed.'); }
            fclose($input); $input = null;
            fclose($output); $output = null;
            $this->verify($temporary, $evidence);
            if (!@chmod($temporary, 0400) || ((@fileperms($temporary) & 0777) !== 0400)) {
                throw new \RuntimeException('CAS object permissions could not be made immutable.');
            }

            // POSIX link is an atomic create-if-absent operation. The source is
            // a private CAS-local temporary file, never live Yenda media.
            if (@link($temporary, $destination)) {
                @unlink($temporary);
                $complete = true;
                $this->verify($destination, $evidence, true);
                if ($checkpoint !== null) { $checkpoint('after_cas_install'); }
                return ['digest' => $digest, 'reused' => false];
            }
            if (is_file($destination) && !is_link($destination)) {
                $this->verify($destination, $evidence, true);
                @unlink($temporary);
                $complete = true;
                if ($checkpoint !== null) { $checkpoint('after_cas_install'); }
                return ['digest' => $digest, 'reused' => true];
            }
            throw new \RuntimeException('CAS conditional installation failed.');
        } finally {
            if (is_resource($input)) { fclose($input); }
            if (is_resource($output)) { fclose($output); }
            if (!$complete && is_file($temporary)) { @unlink($temporary); }
        }
    }

    /** @param array{sha256:string,byteLength:int,mediaType:string,width:int,height:int} $evidence */
    public function verify(string $path, array $evidence, bool $immutable = false): void
    {
        if (!is_file($path) || is_link($path)) { throw new \RuntimeException('CAS object is unavailable or unsafe.'); }
        $length = @filesize($path);
        $digest = @hash_file('sha256', $path);
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($path);
        $dimensions = @getimagesize($path);
        $mode = @fileperms($path);
        if (!is_int($length) || $length !== (int) ($evidence['byteLength'] ?? -1)
            || !is_string($digest) || !hash_equals(strtolower((string) ($evidence['sha256'] ?? '')), $digest)
            || $mime !== ($evidence['mediaType'] ?? null) || $mime !== 'image/jpeg'
            || !is_array($dimensions)
            || (int) ($dimensions[0] ?? 0) !== (int) ($evidence['width'] ?? -1)
            || (int) ($dimensions[1] ?? 0) !== (int) ($evidence['height'] ?? -1)
            || ($immutable && (!is_int($mode) || ($mode & 0222) !== 0))) {
            throw new \RuntimeException('CAS object integrity verification failed.');
        }
    }
}
