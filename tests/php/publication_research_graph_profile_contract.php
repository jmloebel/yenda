<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Controller\PublicationResearchGraphProfileController;
use App\Service\PublicationDeterministicJson;
use App\Service\PublicationOrigin;
use App\Service\PublicationResearchGraphProfile;
use Symfony\Component\HttpFoundation\Request;

$origin = 'https://app.example.org';
$profile = new PublicationResearchGraphProfile();
$controller = new PublicationResearchGraphProfileController(
    new PublicationOrigin($origin, 'prod'),
    $profile,
    new PublicationDeterministicJson(),
);
$contextResponse = $controller->context(Request::create('/contexts/yenda-research-graph/1', 'GET', server: ['HTTP_ACCEPT' => 'application/ld+json']));
$profileResponse = $controller->profile(Request::create('/profiles/yenda-research-graph/1', 'GET', server: ['HTTP_ACCEPT' => 'application/json']));
$rejected = $controller->profile(Request::create('/profiles/yenda-research-graph/1', 'GET', server: ['HTTP_ACCEPT' => 'text/html']));
$context = json_decode((string) $contextResponse->getContent(), true, 32, JSON_THROW_ON_ERROR);
$document = json_decode((string) $profileResponse->getContent(), true, 64, JSON_THROW_ON_ERROR);
$termIds = array_column((array) ($document['@graph'] ?? []), '@id');
$results = [
    'contextIsJsonLd11AndVersioned' => ($context['@context']['@version'] ?? null) === 1.1
        && ($context['@context']['yenda'] ?? null) === $origin.'/profiles/yenda-research-graph/1#',
    'profileDeclaresEveryLocalTerm' => ($document['@id'] ?? null) === $origin.'/profiles/yenda-research-graph/1'
        && in_array($origin.'/profiles/yenda-research-graph/1#Project', $termIds, true)
        && in_array($origin.'/profiles/yenda-research-graph/1#polygonModel', $termIds, true),
    'staticDocumentsArePublicImmutableAndCorsSafe' => $contextResponse->getStatusCode() === 200
        && str_contains((string) $contextResponse->headers->get('Cache-Control'), 'immutable')
        && $contextResponse->headers->get('Access-Control-Allow-Origin') === '*'
        && $profileResponse->headers->get('Access-Control-Allow-Origin') === '*',
    'unsupportedAcceptFailsWithoutCache' => $rejected->getStatusCode() === 406
        && str_contains((string) $rejected->headers->get('Cache-Control'), 'no-store')
        && $rejected->headers->get('Access-Control-Allow-Origin') === null,
    'staticProfileContainsNoResearchData' => !str_contains((string) $profileResponse->getContent(), 'publicationUuid')
        && !str_contains((string) $profileResponse->getContent(), 'projectUuid')
        && !str_contains((string) $profileResponse->getContent(), '/api/legacy/'),
];
$failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
if ($failed !== []) { fwrite(STDERR, 'Failed research graph profile assertions: '.implode(', ', $failed).PHP_EOL); exit(1); }
echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
