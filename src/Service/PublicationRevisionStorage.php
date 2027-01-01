<?php

declare(strict_types=1);

namespace App\Service;

use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Autowire;

/** Closed private filesystem boundary for T4d2 staging, candidates and CAS. */
final class PublicationRevisionStorage
{
    public const DIRECTORIES = ['staging', 'validated', 'revisions', 'blobs', 'blobs/sha256'];

    public function __construct(
        #[Autowire('%env(string:YENDA_PUBLICATION_STORAGE_DIR)%')]
        private readonly string $configuredRoot,
    ) {}

    public function root(): string
    {
        $root = rtrim(trim($this->configuredRoot), DIRECTORY_SEPARATOR);
        if ($root === '' || !str_starts_with($root, DIRECTORY_SEPARATOR) || str_contains($root, "\0") || $root === DIRECTORY_SEPARATOR) {
            throw new \RuntimeException('Publication storage is unavailable.');
        }
        $real = realpath($root);
        if (!is_string($real) || $real !== $root || !is_dir($real)) {
            throw new \RuntimeException('Publication storage is unavailable.');
        }
        return $real;
    }

    public function createStaging(string $revisionUuid): string
    {
        $uuid = $this->uuid($revisionUuid);
        $parent = $this->directory('staging');
        for ($attempt = 0; $attempt < 4; ++$attempt) {
            $path = $parent.DIRECTORY_SEPARATOR.$uuid.'-'.bin2hex(random_bytes(16));
            if (@mkdir($path, 0700)) {
                @chmod($path, 0700);
                return $path;
            }
        }
        throw new \RuntimeException('Publication staging allocation failed.');
    }

    public function validatedPath(string $revisionUuid): string
    {
        return $this->directory('validated').DIRECTORY_SEPARATOR.$this->uuid($revisionUuid);
    }

    public function sealedPath(string $revisionUuid): string
    {
        return $this->directory('revisions').DIRECTORY_SEPARATOR.$this->uuid($revisionUuid);
    }

    public function casPath(string $digest): string
    {
        $digest = $this->digest($digest);
        return $this->directory('blobs/sha256').DIRECTORY_SEPARATOR.substr($digest, 0, 2).DIRECTORY_SEPARATOR.$digest;
    }

    public function casPrefixDirectory(string $digest): string
    {
        $digest = $this->digest($digest);
        $directory = $this->directory('blobs/sha256').DIRECTORY_SEPARATOR.substr($digest, 0, 2);
        if (!is_dir($directory)) {
            if (!@mkdir($directory, 0700) && !is_dir($directory)) {
                throw new \RuntimeException('Publication CAS prefix allocation failed.');
            }
            @chmod($directory, 0700);
        }
        if (is_link($directory) || !is_dir($directory)) {
            throw new \RuntimeException('Publication CAS prefix is unsafe.');
        }
        return $directory;
    }

    public function writeArtifact(string $stagingRoot, string $relativePath, string $bytes): string
    {
        $path = $this->prepareFilePath($stagingRoot, $relativePath);
        $handle = @fopen($path, 'x+b');
        if (!is_resource($handle)) {
            throw new \RuntimeException('Publication artifact path already exists or cannot be created.');
        }
        try {
            @chmod($path, 0600);
            $offset = 0;
            $length = strlen($bytes);
            while ($offset < $length) {
                $written = fwrite($handle, substr($bytes, $offset));
                if (!is_int($written) || $written < 1) {
                    throw new \RuntimeException('Publication artifact write failed.');
                }
                $offset += $written;
            }
            if (!fflush($handle)) { throw new \RuntimeException('Publication artifact flush failed.'); }
            if (function_exists('fsync') && !fsync($handle)) { throw new \RuntimeException('Publication artifact durability sync failed.'); }
        } finally {
            fclose($handle);
        }
        return $path;
    }

    /** Controlled destination for a streaming writer; the file must not exist. */
    public function prepareFilePath(string $stagingRoot, string $relativePath): string
    {
        $this->assertOwnedStagingRoot($stagingRoot);
        $relativePath = $this->relativePath($relativePath);
        $path = $stagingRoot.DIRECTORY_SEPARATOR.str_replace('/', DIRECTORY_SEPARATOR, $relativePath);
        $this->ensurePrivateDirectory(dirname($path), $stagingRoot);
        if (file_exists($path) || is_link($path)) {
            throw new \RuntimeException('Publication staging destination already exists.');
        }
        return $path;
    }

    public function promoteToValidated(string $stagingRoot, string $revisionUuid): string
    {
        $this->assertOwnedStagingRoot($stagingRoot);
        $destination = $this->validatedPath($revisionUuid);
        if (file_exists($destination) || is_link($destination)) {
            throw new \RuntimeException('Validated candidate already exists.');
        }
        $sourceStat = @stat($stagingRoot);
        $destinationStat = @stat(dirname($destination));
        if (!is_array($sourceStat) || !is_array($destinationStat) || ($sourceStat['dev'] ?? null) !== ($destinationStat['dev'] ?? null)) {
            throw new \RuntimeException('Publication candidate cannot be atomically promoted across filesystems.');
        }
        if (!@rename($stagingRoot, $destination)) {
            throw new \RuntimeException('Publication candidate atomic promotion failed.');
        }
        $this->makeTreeReadOnly($destination);
        return $destination;
    }

    /** Atomically gives an already immutable candidate its final Revision home. */
    public function promoteToSealed(string $revisionUuid): string
    {
        $source = $this->validatedPath($revisionUuid);
        $destination = $this->sealedPath($revisionUuid);
        if (!is_dir($source) || is_link($source) || ((@fileperms($source) & 0777) !== 0500)) {
            throw new \RuntimeException('Validated candidate is unavailable or unsafe.');
        }
        if (file_exists($destination) || is_link($destination)) {
            throw new \RuntimeException('Sealed Revision already exists.');
        }
        $sourceStat = @stat($source);
        $destinationStat = @stat(dirname($destination));
        if (!is_array($sourceStat) || !is_array($destinationStat) || ($sourceStat['dev'] ?? null) !== ($destinationStat['dev'] ?? null)) {
            throw new \RuntimeException('Publication Revision cannot be atomically sealed across filesystems.');
        }
        $this->syncDirectoryBestEffort(dirname($source));
        $this->syncDirectoryBestEffort(dirname($destination));
        if (!@rename($source, $destination)) {
            // Some supported filesystems (notably APFS) require write access on
            // the moved directory itself. Retry in one method boundary with
            // owner-only access, then immediately restore immutable mode.
            if (!@chmod($source, 0700) || !@rename($source, $destination)) {
                if (is_dir($source) && !is_link($source)) { @chmod($source, 0500); }
                throw new \RuntimeException('Publication Revision atomic sealing failed.');
            }
            if (!@chmod($destination, 0500) || ((@fileperms($destination) & 0777) !== 0500)) {
                throw new \RuntimeException('Sealed Publication Revision permissions could not be restored.');
            }
        }
        $this->syncDirectoryBestEffort(dirname($source));
        $this->syncDirectoryBestEffort(dirname($destination));

        return $destination;
    }

    public function removeStaging(string $path): void
    {
        $parent = $this->directory('staging').DIRECTORY_SEPARATOR;
        if (!str_starts_with($path.DIRECTORY_SEPARATOR, $parent) || is_link($path) || !is_dir($path)) {
            return;
        }
        $iterator = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($path, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::CHILD_FIRST,
        );
        foreach ($iterator as $item) {
            if ($item->isLink()) { @unlink($item->getPathname()); }
            elseif ($item->isDir()) { @chmod($item->getPathname(), 0700); @rmdir($item->getPathname()); }
            else { @chmod($item->getPathname(), 0600); @unlink($item->getPathname()); }
        }
        @chmod($path, 0700);
        @rmdir($path);
    }

    public function relativePath(string $path): string
    {
        if ($path === '' || strlen($path) > 1024 || str_contains($path, "\0") || str_contains($path, '\\') || str_starts_with($path, '/') || !mb_check_encoding($path, 'UTF-8')) {
            throw new \InvalidArgumentException('Unsafe Publication artifact path.');
        }
        $parts = explode('/', $path);
        foreach ($parts as $part) {
            if ($part === '' || $part === '.' || $part === '..' || preg_match('/\A[a-z0-9][a-z0-9.-]*\z/D', $part) !== 1) {
                throw new \InvalidArgumentException('Unsafe Publication artifact path.');
            }
        }
        return implode('/', $parts);
    }

    private function directory(string $relative): string
    {
        $path = $this->root().DIRECTORY_SEPARATOR.str_replace('/', DIRECTORY_SEPARATOR, $relative);
        $real = realpath($path);
        if (!is_string($real) || $real !== $path || !is_dir($real) || is_link($path)) {
            throw new \RuntimeException('Publication storage layout is unavailable.');
        }
        return $real;
    }

    private function ensurePrivateDirectory(string $directory, string $stagingRoot): void
    {
        if (!str_starts_with($directory.DIRECTORY_SEPARATOR, rtrim($stagingRoot, DIRECTORY_SEPARATOR).DIRECTORY_SEPARATOR)) {
            throw new \RuntimeException('Publication artifact escaped staging.');
        }
        if (!is_dir($directory) && !@mkdir($directory, 0700, true) && !is_dir($directory)) {
            throw new \RuntimeException('Publication artifact directory creation failed.');
        }
        $cursor = $directory;
        while ($cursor !== $stagingRoot) {
            if (is_link($cursor) || !is_dir($cursor)) { throw new \RuntimeException('Publication artifact directory is unsafe.'); }
            @chmod($cursor, 0700);
            $cursor = dirname($cursor);
        }
    }

    private function assertOwnedStagingRoot(string $path): void
    {
        $parent = $this->directory('staging').DIRECTORY_SEPARATOR;
        if (!str_starts_with($path.DIRECTORY_SEPARATOR, $parent) || !is_dir($path) || is_link($path) || dirname($path).DIRECTORY_SEPARATOR !== $parent) {
            throw new \RuntimeException('Publication staging root is unsafe.');
        }
    }

    private function makeTreeReadOnly(string $root): void
    {
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($iterator as $item) {
            if ($item->isLink()) { throw new \RuntimeException('Validated candidate contains a symlink.'); }
            $expected = $item->isDir() ? 0500 : 0400;
            if (!@chmod($item->getPathname(), $expected) || ((@fileperms($item->getPathname()) & 0777) !== $expected)) { throw new \RuntimeException('Validated candidate permissions could not be made immutable.'); }
        }
        if (!@chmod($root, 0500) || ((@fileperms($root) & 0777) !== 0500)) { throw new \RuntimeException('Validated candidate root permissions could not be made immutable.'); }
    }

    private function uuid(string $uuid): string
    {
        $uuid = strtolower(trim($uuid));
        if (!Uuid::isValid($uuid) || Uuid::fromString($uuid)->toString() !== $uuid) { throw new \InvalidArgumentException('Invalid Revision UUID.'); }
        return $uuid;
    }

    private function digest(string $digest): string
    {
        $digest = strtolower(trim($digest));
        if (preg_match('/\A[0-9a-f]{64}\z/D', $digest) !== 1) { throw new \InvalidArgumentException('Invalid CAS digest.'); }
        return $digest;
    }

    /** Directory fsync is not available on every supported PHP/filesystem pair. */
    private function syncDirectoryBestEffort(string $directory): void
    {
        if (!function_exists('fsync')) { return; }
        $handle = @fopen($directory, 'r');
        if (!is_resource($handle)) { return; }
        try { @fsync($handle); }
        finally { fclose($handle); }
    }
}
