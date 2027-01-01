<?php

declare(strict_types=1);

namespace App\Service;

/**
 * Projects the untouched legacy relative-polygon string into one safe W3C
 * selector. Parsing is deliberately strict: a partly invalid Layer never
 * becomes a partial or full-Canvas target.
 */
final class IiifLegacyLayerGeometry
{
    private const MAX_MODEL_BYTES = 256000;
    private const MAX_CHUNKS = 10000;
    private const MAX_POINTS = 100000;
    private const MAX_NUMBER_BYTES = 96;
    private const MAX_DECIMAL_SCALE = 64;

    /**
     * @return array{selector:array<string,string>,kind:'fragment'|'svg'}|array{reason:string}
     */
    public function project(string $model, int $width, int $height): array
    {
        if ($width < 1 || $height < 1) {
            return ['reason' => 'invalid_canvas_dimensions'];
        }
        if ($model === '' || strlen($model) > self::MAX_MODEL_BYTES) {
            return ['reason' => $model === '' ? 'empty_geometry' : 'oversized_geometry'];
        }

        $rawChunks = explode('|', $model);
        if ($rawChunks === [] || count($rawChunks) > self::MAX_CHUNKS) {
            return ['reason' => 'invalid_geometry_chunk_count'];
        }

        $chunks = [];
        $pointCount = 0;
        foreach ($rawChunks as $rawChunk) {
            $parts = explode(';', $rawChunk);
            $type = strtoupper(trim((string) array_shift($parts)));
            if (!in_array($type, ['R', 'F', 'U', 'C', 'A'], true) || count($parts) < 3) {
                return ['reason' => 'malformed_geometry_chunk'];
            }

            $points = [];
            foreach ($parts as $rawPoint) {
                if (++$pointCount > self::MAX_POINTS) {
                    return ['reason' => 'oversized_geometry_point_count'];
                }
                if (substr_count($rawPoint, '#') !== 1) {
                    return ['reason' => 'malformed_geometry_point'];
                }
                [$rawX, $rawY] = explode('#', $rawPoint, 2);
                $x = $this->projectCoordinate($rawX, $width);
                $y = $this->projectCoordinate($rawY, $height);
                if ($x === null || $y === null) {
                    return ['reason' => 'invalid_or_out_of_bounds_geometry'];
                }
                $points[] = ['x' => $x, 'y' => $y];
            }

            $uniquePoints = [];
            foreach ($points as $point) {
                $uniquePoints[$point['x'].','.$point['y']] = true;
            }
            if (count($uniquePoints) < 3) {
                return ['reason' => 'degenerate_geometry'];
            }
            $chunks[] = ['type' => $type, 'points' => $points];
        }

        if (count($chunks) === 1 && $chunks[0]['type'] === 'R') {
            $rectangle = $this->rectangle($chunks[0]['points']);
            if ($rectangle !== null && $rectangle['integral']) {
                return [
                    'kind' => 'fragment',
                    'selector' => [
                        'type' => 'FragmentSelector',
                        'conformsTo' => 'http://www.w3.org/TR/media-frags/',
                        'value' => sprintf(
                            'xywh=%s,%s,%s,%s',
                            $rectangle['x'],
                            $rectangle['y'],
                            $rectangle['width'],
                            $rectangle['height'],
                        ),
                    ],
                ];
            }
        }

        $shapes = [];
        foreach ($chunks as $chunk) {
            $commands = [];
            foreach ($chunk['points'] as $index => $point) {
                $commands[] = ($index === 0 ? 'M' : 'L').' '.$point['x'].' '.$point['y'];
            }
            $shapes[] = '<path d="'.implode(' ', $commands).' Z"/>';
        }

        return [
            'kind' => 'svg',
            'selector' => [
                'type' => 'SvgSelector',
                'value' => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '.$width.' '.$height.'">'.implode('', $shapes).'</svg>',
            ],
        ];
    }

    /** @return array{x:string,y:string,width:string,height:string,integral:bool}|null */
    private function rectangle(array $points): ?array
    {
        if (count($points) !== 4) {
            return null;
        }
        $xs = [];
        $ys = [];
        $corners = [];
        foreach ($points as $point) {
            if (!in_array($point['x'], $xs, true)) {
                $xs[] = $point['x'];
            }
            if (!in_array($point['y'], $ys, true)) {
                $ys[] = $point['y'];
            }
            $corner = $point['x'].','.$point['y'];
            if (isset($corners[$corner])) {
                return null;
            }
            $corners[$corner] = true;
        }
        if (count($xs) !== 2 || count($ys) !== 2) {
            return null;
        }

        for ($index = 0; $index < 4; ++$index) {
            $current = $points[$index];
            $next = $points[($index + 1) % 4];
            if (($current['x'] === $next['x']) === ($current['y'] === $next['y'])) {
                return null;
            }
        }

        $xValues = $xs;
        $yValues = $ys;
        usort($xValues, $this->compareDecimals(...));
        usort($yValues, $this->compareDecimals(...));
        $rectangle = [
            'x' => $xValues[0],
            'y' => $yValues[0],
            'width' => $this->subtractDecimals($xValues[1], $xValues[0]),
            'height' => $this->subtractDecimals($yValues[1], $yValues[0]),
        ];
        if ($rectangle['width'] === '0' || $rectangle['height'] === '0') {
            return null;
        }
        $rectangle['integral'] = !str_contains($rectangle['x'], '.')
            && !str_contains($rectangle['y'], '.')
            && !str_contains($rectangle['width'], '.')
            && !str_contains($rectangle['height'], '.');

        return $rectangle;
    }

    private function projectCoordinate(string $raw, int $dimension): ?string
    {
        $raw = trim($raw);
        if ($raw === '' || strlen($raw) > self::MAX_NUMBER_BYTES
            || preg_match('/\A([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?\z/D', $raw, $match) !== 1
        ) {
            return null;
        }

        $fraction = ($match[3] ?? '') !== '' ? $match[3] : ($match[4] ?? '');
        $whole = $match[2] ?? '0';
        $exponent = isset($match[5]) ? filter_var($match[5], FILTER_VALIDATE_INT) : 0;
        if ($exponent === false) {
            return null;
        }
        $scale = strlen($fraction) - (int) $exponent;
        if (abs($scale) > self::MAX_DECIMAL_SCALE) {
            return null;
        }
        $digits = ltrim($whole.$fraction, '0');
        if ($digits === '') {
            $digits = '0';
        }
        if ($scale < 0) {
            $digits .= str_repeat('0', -$scale);
            $scale = 0;
        }

        $negative = ($match[1] ?? '') === '-' && $digits !== '0';
        $one = '1'.str_repeat('0', $scale);
        if ($negative || $this->compareIntegers($digits, $one) > 0) {
            return null;
        }

        return $this->decimalFromScaledInteger($this->multiplyInteger($digits, $dimension), $scale);
    }

    private function multiplyInteger(string $digits, int $factor): string
    {
        if ($digits === '0' || $factor === 0) {
            return '0';
        }
        $carry = 0;
        $result = '';
        for ($index = strlen($digits) - 1; $index >= 0; --$index) {
            $value = ((int) $digits[$index] * $factor) + $carry;
            $result = (string) ($value % 10).$result;
            $carry = intdiv($value, 10);
        }
        while ($carry > 0) {
            $result = (string) ($carry % 10).$result;
            $carry = intdiv($carry, 10);
        }

        return ltrim($result, '0') ?: '0';
    }

    private function decimalFromScaledInteger(string $digits, int $scale): string
    {
        $digits = ltrim($digits, '0') ?: '0';
        if ($scale === 0 || $digits === '0') {
            return $digits;
        }
        if (strlen($digits) <= $scale) {
            $digits = str_repeat('0', $scale - strlen($digits) + 1).$digits;
        }
        $position = strlen($digits) - $scale;
        $value = substr($digits, 0, $position).'.'.substr($digits, $position);
        $value = rtrim(rtrim($value, '0'), '.');
        $value = ltrim($value, '0');
        if ($value === '') {
            return '0';
        }

        return str_starts_with($value, '.') ? '0'.$value : $value;
    }

    private function compareIntegers(string $left, string $right): int
    {
        $left = ltrim($left, '0') ?: '0';
        $right = ltrim($right, '0') ?: '0';
        $length = strlen($left) <=> strlen($right);

        return $length !== 0 ? $length : strcmp($left, $right);
    }

    private function compareDecimals(string $left, string $right): int
    {
        [$leftDigits, $leftScale] = $this->scaledDecimal($left);
        [$rightDigits, $rightScale] = $this->scaledDecimal($right);
        $scale = max($leftScale, $rightScale);

        return $this->compareIntegers(
            $leftDigits.str_repeat('0', $scale - $leftScale),
            $rightDigits.str_repeat('0', $scale - $rightScale),
        );
    }

    private function subtractDecimals(string $left, string $right): string
    {
        [$leftDigits, $leftScale] = $this->scaledDecimal($left);
        [$rightDigits, $rightScale] = $this->scaledDecimal($right);
        $scale = max($leftScale, $rightScale);
        $leftDigits .= str_repeat('0', $scale - $leftScale);
        $rightDigits .= str_repeat('0', $scale - $rightScale);
        $rightDigits = str_pad($rightDigits, strlen($leftDigits), '0', STR_PAD_LEFT);
        $borrow = 0;
        $result = '';
        for ($index = strlen($leftDigits) - 1; $index >= 0; --$index) {
            $value = (int) $leftDigits[$index] - (int) $rightDigits[$index] - $borrow;
            if ($value < 0) {
                $value += 10;
                $borrow = 1;
            } else {
                $borrow = 0;
            }
            $result = $value.$result;
        }

        return $this->decimalFromScaledInteger($result, $scale);
    }

    /** @return array{string,int} */
    private function scaledDecimal(string $value): array
    {
        $parts = explode('.', $value, 2);
        $fraction = $parts[1] ?? '';

        return [ltrim($parts[0].$fraction, '0') ?: '0', strlen($fraction)];
    }
}
