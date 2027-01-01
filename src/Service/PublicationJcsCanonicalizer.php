<?php

declare(strict_types=1);

namespace App\Service;

/** RFC 8785 JCS for the integer/string/boolean/null integrity vocabulary. */
final class PublicationJcsCanonicalizer
{
    public function encode(mixed $value): string
    {
        if ($value === null) { return 'null'; }
        if (is_bool($value)) { return $value ? 'true' : 'false'; }
        if (is_int($value)) { return (string) $value; }
        if (is_float($value)) {
            throw new \InvalidArgumentException('Integrity profile v1 forbids floating-point values.');
        }
        if (is_string($value)) {
            if (!mb_check_encoding($value, 'UTF-8')) {
                throw new \InvalidArgumentException('JCS strings must be valid UTF-8.');
            }
            return json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS);
        }
        if (!is_array($value)) {
            throw new \InvalidArgumentException('Unsupported JCS value.');
        }
        if (array_is_list($value)) {
            return '['.implode(',', array_map(fn (mixed $item): string => $this->encode($item), $value)).']';
        }
        $keys = array_keys($value);
        foreach ($keys as $key) {
            if (!is_string($key) || !mb_check_encoding($key, 'UTF-8')) {
                throw new \InvalidArgumentException('JCS object keys must be UTF-8 strings.');
            }
        }
        usort($keys, static function (string $left, string $right): int {
            $leftUtf16 = iconv('UTF-8', 'UTF-16BE', $left);
            $rightUtf16 = iconv('UTF-8', 'UTF-16BE', $right);
            if (!is_string($leftUtf16) || !is_string($rightUtf16)) {
                throw new \InvalidArgumentException('JCS key conversion failed.');
            }
            return strcmp($leftUtf16, $rightUtf16);
        });
        $members = [];
        foreach ($keys as $key) {
            $members[] = $this->encode($key).':'.$this->encode($value[$key]);
        }
        return '{'.implode(',', $members).'}';
    }
}
