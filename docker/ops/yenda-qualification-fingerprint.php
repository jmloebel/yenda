<?php

declare(strict_types=1);

/**
 * Hash only fixed persistent-store identities. Output contains no paths or
 * research content and is consumed by the host qualification coordinator.
 */
final class YendaQualificationFingerprint
{
    private const ROOT = '/data/';

    /** @var array<string,list<string>> */
    private const STORES = [
        'media' => ['/data/media'],
        'publications' => ['/data/publications'],
        'installation' => ['/data/application-state/installation'],
        'security' => [
            '/data/application-state/browser-session-revocations',
            '/data/application-state/browser-mfa',
            '/data/application-state/browser-passkeys',
            '/data/application-state/account-security-events',
        ],
        'secrets' => ['/data/secrets'],
    ];

    /** @return array<string,string> */
    public function run(): array
    {
        $result = [];
        foreach (self::STORES as $name => $roots) {
            $result[$name] = $this->hashStore($name, $roots);
        }

        return $result;
    }

    /** @param list<string> $roots */
    private function hashStore(string $name, array $roots): string
    {
        $paths = $this->scan($roots);
        $context = hash_init('sha256');
        hash_update($context, "yenda-docker-store-fingerprint-v1\0".$name."\0");

        foreach ($paths as $relative => $absolute) {
            clearstatcache(true, $absolute);
            $before = @stat($absolute);
            $digest = @hash_file('sha256', $absolute, true);
            clearstatcache(true, $absolute);
            $after = @stat($absolute);
            if (!is_array($before) || !is_array($after) || !is_string($digest)
                || strlen($digest) !== 32
                || $before['ino'] !== $after['ino']
                || $before['size'] !== $after['size']
                || $before['mtime'] !== $after['mtime']
            ) {
                throw new RuntimeException('A persistent file changed while it was fingerprinted.');
            }
            hash_update($context, pack('N', strlen($relative)));
            hash_update($context, $relative);
            hash_update($context, $digest);
        }

        if (array_keys($paths) !== array_keys($this->scan($roots))) {
            throw new RuntimeException('A persistent store changed while it was fingerprinted.');
        }

        return hash_final($context);
    }

    /** @param list<string> $roots @return array<string,string> */
    private function scan(array $roots): array
    {
        $paths = [];
        foreach ($roots as $root) {
            if (!is_dir($root) || is_link($root)) {
                throw new RuntimeException('A required persistent store is unavailable.');
            }
            $iterator = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS),
                RecursiveIteratorIterator::LEAVES_ONLY
            );
            foreach ($iterator as $item) {
                if (!$item instanceof SplFileInfo || $item->isLink() || !$item->isFile()) {
                    throw new RuntimeException('A persistent store contains an unsupported entry.');
                }
                $absolute = $item->getPathname();
                if (!str_starts_with($absolute, self::ROOT)) {
                    throw new RuntimeException('A persistent entry escaped the data root.');
                }
                $relative = substr($absolute, strlen(self::ROOT));
                if ($relative === '' || str_contains($relative, "\0") || isset($paths[$relative])) {
                    throw new RuntimeException('A persistent entry has an invalid identity.');
                }
                $paths[$relative] = $absolute;
            }
        }
        ksort($paths, SORT_STRING);

        return $paths;
    }
}

try {
    if ($argc !== 1) {
        throw new InvalidArgumentException('This internal command accepts no arguments.');
    }
    foreach ((new YendaQualificationFingerprint())->run() as $name => $digest) {
        echo $name.'='.$digest.PHP_EOL;
    }
} catch (Throwable) {
    fwrite(STDERR, "Yenda persistent-store fingerprint failed.\n");
    exit(78);
}
