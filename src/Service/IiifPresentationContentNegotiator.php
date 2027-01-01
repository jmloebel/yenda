<?php

declare(strict_types=1);

namespace App\Service;

/** Closed Presentation 3 response negotiation shared by immutable resources. */
final class IiifPresentationContentNegotiator
{
    public const PRESENTATION = 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"';

    public function negotiate(string $accept): ?string
    {
        $accept = trim($accept);
        if ($accept === '') { return self::PRESENTATION; }
        $ranges = [];
        foreach (explode(',', $accept) as $candidate) {
            $parts = array_map('trim', explode(';', $candidate));
            $mediaType = strtolower((string) array_shift($parts));
            $q = 1.0; $profile = null; $invalid = false;
            foreach ($parts as $parameter) {
                if ($parameter === '') { continue; }
                if (preg_match('/\Aq\s*=\s*(0(?:\.\d+)?|1(?:\.0+)?)\z/i', $parameter, $match) === 1) { $q = (float) $match[1]; continue; }
                if (preg_match('/\Aprofile\s*=\s*"?([^"\s]+)"?\z/i', $parameter, $match) === 1) { $profile = $match[1]; continue; }
                $invalid = true;
            }
            if (!$invalid && in_array($mediaType, ['application/ld+json', 'application/json', 'application/*', '*/*'], true)) {
                $ranges[] = ['mediaType' => $mediaType, 'profile' => $profile, 'quality' => $q];
            }
        }
        $offers = [
            ['mediaType' => 'application/ld+json', 'profile' => 'http://iiif.io/api/presentation/3/context.json', 'response' => self::PRESENTATION],
            ['mediaType' => 'application/json', 'profile' => null, 'response' => 'application/json'],
        ];
        $best = null; $bestQuality = 0.0;
        foreach ($offers as $offer) {
            $quality = null; $specificity = -1;
            foreach ($ranges as $range) {
                $rank = match ($range['mediaType']) {
                    $offer['mediaType'] => 20,
                    'application/*' => 10,
                    '*/*' => 0,
                    default => -1,
                };
                if ($rank < 0 || ($range['profile'] !== null && $range['profile'] !== $offer['profile'])) { continue; }
                if ($range['profile'] !== null) { ++$rank; }
                if ($rank > $specificity || ($rank === $specificity && (float) $range['quality'] > (float) $quality)) {
                    $specificity = $rank; $quality = (float) $range['quality'];
                }
            }
            if ($quality !== null && $quality > $bestQuality) { $best = $offer['response']; $bestQuality = $quality; }
        }
        return $best;
    }
}
