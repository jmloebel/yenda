<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\IiifPresentationContentNegotiator;

$negotiator = new IiifPresentationContentNegotiator();
$presentation = IiifPresentationContentNegotiator::PRESENTATION;
$results = [
    'emptyAcceptPrefersPresentation3' => $negotiator->negotiate('') === $presentation,
    'exactPresentationProfileAccepted' => $negotiator->negotiate('application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"') === $presentation,
    'plainLdJsonAcceptedAsPresentation3' => $negotiator->negotiate('application/ld+json') === $presentation,
    'applicationJsonAcceptedWithoutByteRewrite' => $negotiator->negotiate('application/json') === 'application/json',
    'qualityAndSpecificityAreHonored' => $negotiator->negotiate('application/json;q=0.5, application/ld+json;q=0.9') === $presentation,
    'wildcardsResolveToPresentation3' => $negotiator->negotiate('text/html;q=0.9, application/*;q=0.4') === $presentation,
    'specificPresentationRejectionFallsBackToAcceptedJson' => $negotiator->negotiate('application/ld+json;q=0, */*;q=1') === 'application/json',
    'specificJsonRejectionFallsBackToAcceptedPresentation' => $negotiator->negotiate('application/json;q=0, application/*;q=0.5') === $presentation,
    'wrongPresentationProfileRejected' => $negotiator->negotiate('application/ld+json;profile="https://example.test/not-iiif"') === null,
    'unsupportedAndZeroQualityRejected' => $negotiator->negotiate('text/html, application/json;q=0') === null,
];

$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) {
    fwrite(STDERR, 'Failed immutable Revision HTTP unit assertions: '.implode(', ', $failed).PHP_EOL);
    exit(1);
}

echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
