<?php

declare(strict_types=1);

namespace App\Service;

/** Frozen canonicalization and SHA-256 contract for Publication source snapshots. */
final class PublicationSourceFingerprint
{
    public const PROFILE = 'yenda-publication-source-v2';
    public const LEGACY_PROFILE = 'yenda-publication-source-v1';

    public static function supports(string $profile): bool
    {
        return in_array($profile, [self::LEGACY_PROFILE, self::PROFILE], true);
    }

    /** @param array<string,mixed> $source */
    public function digest(array $source): string
    {
        return hash('sha256', self::PROFILE."\n".$this->canonicalJson($source));
    }

    public function canonicalJson(mixed $value): string
    {
        return json_encode(
            $this->canonicalize($value),
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION,
        );
    }

    private function canonicalize(mixed $value): mixed
    {
        if (!is_array($value)) {
            if (is_float($value) && !is_finite($value)) {
                throw new \InvalidArgumentException('Non-finite values are not valid publication source scalars.');
            }

            return $value;
        }
        if (array_is_list($value)) {
            return array_map(fn (mixed $item): mixed => $this->canonicalize($item), $value);
        }
        ksort($value, SORT_STRING);
        foreach ($value as &$item) {
            $item = $this->canonicalize($item);
        }
        unset($item);

        return $value;
    }
}
