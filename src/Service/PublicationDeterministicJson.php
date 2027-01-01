<?php

declare(strict_types=1);

namespace App\Service;

/** Exact yenda-iiif-publication-v1 byte serializer: sorted keys, compact UTF-8, LF. */
final class PublicationDeterministicJson
{
    public const PROFILE = 'yenda-iiif-publication-v1';

    public function encode(mixed $value): string
    {
        return json_encode(
            $this->sort($value),
            JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRESERVE_ZERO_FRACTION,
        )."\n";
    }

    private function sort(mixed $value): mixed
    {
        if (!is_array($value)) {
            if (is_float($value) && !is_finite($value)) {
                throw new \InvalidArgumentException('Non-finite JSON values are forbidden.');
            }
            return $value;
        }
        if (array_is_list($value)) {
            return array_map(fn (mixed $item): mixed => $this->sort($item), $value);
        }
        ksort($value, SORT_STRING);
        foreach ($value as &$item) {
            $item = $this->sort($item);
        }
        unset($item);
        return $value;
    }
}
