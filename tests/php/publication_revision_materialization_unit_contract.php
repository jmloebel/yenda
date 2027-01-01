<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\IiifLegacyLayerGeometry;
use App\Service\PublicationDeterministicJson;
use App\Service\PublicationJcsCanonicalizer;
use App\Service\PublicationMediaCas;
use App\Service\PublicationOrigin;
use App\Service\PublicationAuthorityMappingProfile;
use App\Service\PublicationResearchGraphProfile;
use App\Service\PublicationResearchGraphProjector;
use App\Service\PublicationRevisionArtifactValidator;
use App\Service\PublicationRevisionIds;
use App\Service\PublicationRevisionIntegrity;
use App\Service\PublicationRevisionProjector;
use App\Service\PublicationRevisionStorage;
use App\Service\PublicationRightsPolicy;
use App\Service\PublicationSourceFingerprint;
use Symfony\Component\Process\Process;

$root = realpath(sys_get_temp_dir()).'/yenda-artifact-unit-'.bin2hex(random_bytes(6));
$remove = static function (string $directory) use (&$remove): void {
    if (!is_dir($directory)) { return; }
    @chmod($directory, 0700);
    foreach (scandir($directory) ?: [] as $entry) { if ($entry === '.' || $entry === '..') { continue; } $path = $directory.'/'.$entry; if (is_dir($path) && !is_link($path)) { $remove($path); } else { @chmod($path, 0600); @unlink($path); } }
    @rmdir($directory);
};
mkdir($root, 0700, true);
foreach (['staging', 'validated', 'revisions', 'blobs', 'blobs/sha256'] as $directory) { if (!is_dir($root.'/'.$directory)) { mkdir($root.'/'.$directory, 0700, true); } chmod($root.'/'.$directory, 0700); }

$projectUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
$publicationUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
$revisionUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
$objectA = '11111111-1111-4111-8111-111111111111';
$objectB = '22222222-2222-4222-8222-222222222222';
$viewA = '33333333-3333-4333-8333-333333333333';
$viewB = '44444444-4444-4444-8444-444444444444';
$layerA = '55555555-5555-4555-8555-555555555555';
$layerB = '66666666-6666-4666-8666-666666666666';
$layerPolygon = '77777777-7777-4777-8777-777777777777';
$layerMulti = '88888888-8888-4888-8888-888888888888';
$tag = '99999999-9999-4999-8999-999999999999';
$omittedTag = 'abababab-abab-4bab-8bab-abababababab';
$unselected = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
$revision = ['projectUuid' => $projectUuid, 'publicationUuid' => $publicationUuid, 'revisionUuid' => $revisionUuid, 'createdAt' => 1787227200123];
$absent = static fn (): array => [
    'inheritanceMode' => 'OVERRIDE', 'rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null,
    'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT', 'label' => [], 'value' => []],
    'provider' => ['reviewState' => 'REVIEWED_ABSENT', 'id' => null, 'label' => [], 'homepages' => []],
    'homepages' => ['reviewState' => 'REVIEWED_ABSENT', 'items' => []],
];
$publicationRights = [
    'inheritanceMode' => 'OVERRIDE', 'rightsReviewState' => 'REVIEWED_WITH_RIGHTS', 'rightsUri' => 'http://creativecommons.org/licenses/by/4.0/',
    'requiredStatement' => ['reviewState' => 'REVIEWED_PRESENT', 'label' => ['de' => 'Namensnennung'], 'value' => ['de' => 'Institut für Archäologie']],
    'provider' => ['reviewState' => 'REVIEWED_PRESENT', 'id' => 'https://example.org/institute', 'label' => ['de' => 'Institut'], 'homepages' => [['url' => 'https://example.org/institute/home', 'label' => ['de' => 'Institut']]]],
    'homepages' => ['reviewState' => 'REVIEWED_PRESENT', 'items' => [['url' => 'https://example.org/publication', 'label' => ['de' => 'Projektseite']]]],
];
$viewRights = $publicationRights; $viewRights['rightsUri'] = 'http://creativecommons.org/licenses/by-sa/4.0/';
$source = [
    'profile' => PublicationSourceFingerprint::PROFILE,
    'identity' => ['projectUuid' => $projectUuid, 'publicationUuid' => $publicationUuid, 'draftVersion' => 9],
    'project' => [
        'languages' => ['de', 'en'], 'defaultLanguage' => 'de', 'metadata' => [],
        'projectionPreferences' => [
			['key' => 'admin.preview.objectTitleField', 'value' => 'dc.title'],
			['key' => PublicationAuthorityMappingProfile::PREFERENCE_KEY, 'value' => json_encode([
				'profile' => PublicationAuthorityMappingProfile::PROFILE,
				'mappings' => [['metadataKey' => 'aat.id', 'relation' => 'exactMatch']],
				'reviewedAt' => 1787140800000,
				'reviewedByUserId' => 7,
			], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES)."\n"],
		],
        'metadataTemplates' => [['id' => 70, 'namespacePrefix' => 'dc', 'fieldOrder' => '', 'sets' => [['id' => 71, 'tagName' => 'description', 'richText' => true, 'displayNames' => [['language' => 'de', 'value' => 'Beschreibung'], ['language' => 'en', 'value' => 'Description']]]]]],
    ],
    'draft' => [
        'text' => ['labels' => ['de' => 'Publikation', 'en' => 'Publication'], 'summaries' => ['de' => 'Kurze Zusammenfassung']],
        'selection' => [
            ['uuid' => $objectB, 'included' => true, 'views' => [['uuid' => $viewB, 'included' => true, 'layers' => [['uuid' => $layerB, 'included' => true]]]]],
            ['uuid' => $objectA, 'included' => true, 'views' => [['uuid' => $viewA, 'included' => true, 'layers' => [['uuid' => $layerA, 'included' => true], ['uuid' => $layerPolygon, 'included' => true], ['uuid' => $layerMulti, 'included' => true], ['uuid' => $unselected, 'included' => false]]]]],
        ],
        'dependencies' => [
            ['sourceLayerUuid' => $layerA, 'kind' => 'LINK', 'targetType' => 'LAYER', 'targetUuid' => $layerB, 'decision' => 'INCLUDE'],
            ['sourceLayerUuid' => $layerA, 'kind' => 'TAG', 'targetType' => 'TAG', 'targetUuid' => $tag, 'decision' => 'INCLUDE'],
            ['sourceLayerUuid' => $layerA, 'kind' => 'TAG', 'targetType' => 'TAG', 'targetUuid' => $omittedTag, 'decision' => 'OMIT'],
            ['sourceLayerUuid' => $layerB, 'kind' => 'LINK', 'targetType' => 'OBJECT', 'targetUuid' => $objectA, 'decision' => 'OMIT'],
        ],
        'rights' => [
            'policy' => ['profile' => PublicationRightsPolicy::PROFILE],
            'scopes' => [
                ['scopeType' => 'PUBLICATION', 'scopeUuid' => null, 'configuration' => $publicationRights],
                ['scopeType' => 'OBJECT', 'scopeUuid' => $objectA, 'configuration' => $absent()],
                ['scopeType' => 'VIEW', 'scopeUuid' => $viewB, 'configuration' => $viewRights],
            ],
            'review' => ['totalViews' => 2, 'confirmedViews' => 2],
        ],
    ],
    'research' => [
        'objects' => [
            ['uuid' => $objectA, 'defaultViewUuid' => $viewA, 'authoritativeContentOrder' => [$viewA], 'metadata' => [['language' => 'de', 'key' => 'dc.title', 'value' => 'Objekt A']]],
            ['uuid' => $objectB, 'defaultViewUuid' => null, 'authoritativeContentOrder' => [$viewB], 'metadata' => [['language' => 'de', 'key' => 'dc.title', 'value' => 'Objekt B']]],
        ],
        'views' => [
            ['uuid' => $viewA, 'objectUuid' => $objectA, 'filename' => 'secret-a.jpg', 'repositoryId' => 'private', 'mediaIdentity' => 'hash-a', 'width' => 100, 'height' => 100, 'authoritativeLayerOrder' => [$layerA, $layerPolygon, $layerMulti], 'metadata' => [['language' => 'de', 'key' => 'HIBase.title', 'value' => 'Ansicht A']]],
            ['uuid' => $viewB, 'objectUuid' => $objectB, 'filename' => 'secret-b.jpg', 'repositoryId' => 'private', 'mediaIdentity' => 'hash-b', 'width' => 100, 'height' => 100, 'authoritativeLayerOrder' => [$layerB], 'metadata' => [['language' => 'de', 'key' => 'HIBase.title', 'value' => 'Ansicht B']]],
        ],
        'layers' => [
            ['uuid' => $layerA, 'viewUuid' => $viewA, 'geometry' => 'R;0.1#0.1;0.5#0.1;0.5#0.5;0.1#0.5', 'style' => [], 'link' => ['type' => 'YLLayer', 'uuid' => $layerB, 'sameProject' => true, 'region' => ['viewUuid' => $viewB, 'geometry' => 'F;0.2#0.2;0.6#0.2;0.4#0.7', 'width' => 100, 'height' => 100]], 'metadata' => [['language' => 'de', 'key' => 'dc.description', 'value' => '{#}plain{#}Fundstelle A'], ['language' => 'en', 'key' => 'dc.description', 'value' => '{#}plain{#}Find A']], 'tags' => [['uuid' => $tag, 'metadata' => [['language' => 'de', 'key' => 'HIBase.title', 'value' => 'Keramik'], ['language' => 'en', 'key' => 'HIBase.title', 'value' => 'Ceramics'], ['language' => '', 'key' => 'aat.id', 'value' => 'https://vocab.getty.edu/aat/300010797']]], ['uuid' => $omittedTag, 'metadata' => [['language' => 'de', 'key' => 'HIBase.title', 'value' => 'Nicht publiziert']]]]],
            ['uuid' => $layerB, 'viewUuid' => $viewB, 'geometry' => 'F;0.2#0.2;0.6#0.2;0.4#0.7', 'style' => [], 'link' => null, 'metadata' => [], 'tags' => []],
            ['uuid' => $layerPolygon, 'viewUuid' => $viewA, 'geometry' => 'F;0.1#0.1;0.3#0.15;0.2#0.4', 'style' => [], 'link' => null, 'metadata' => [], 'tags' => []],
            ['uuid' => $layerMulti, 'viewUuid' => $viewA, 'geometry' => 'F;0.1#0.1;0.2#0.1;0.15#0.2|F;0.6#0.6;0.8#0.6;0.7#0.8', 'style' => [], 'link' => null, 'metadata' => [], 'tags' => []],
        ],
    ],
];

$recordId = 1000; $entryId = 2000;
$assignMetadataIdentity = static function (array &$rows) use (&$recordId, &$entryId): void {
	foreach ($rows as &$row) { $row['recordId'] = ++$recordId; $row['entryId'] = ++$entryId; }
	unset($row);
};
foreach ($source['research']['objects'] as &$entity) { $assignMetadataIdentity($entity['metadata']); } unset($entity);
foreach ($source['research']['views'] as &$entity) { $assignMetadataIdentity($entity['metadata']); } unset($entity);
foreach ($source['research']['layers'] as &$entity) {
	$assignMetadataIdentity($entity['metadata']);
	foreach ($entity['tags'] as &$tagEntity) { $assignMetadataIdentity($tagEntity['metadata']); } unset($tagEntity);
} unset($entity);

try {
    $results = [];
    $results['productionOriginCanonical'] = (new PublicationOrigin('https://app.example.org', 'prod'))->get() === 'https://app.example.org';
    $results['localhostOriginTestOnly'] = (new PublicationOrigin('http://127.0.0.1:8099', 'test'))->get() === 'http://127.0.0.1:8099';
    $results['invalidAndProductionHttpOriginsRejected'] = (static function (): bool {
        foreach ([['https://user@example.org', 'prod'], ['https://example.org/path', 'prod'], ['http://127.0.0.1:8000', 'prod'], ['https://example.org?x=1', 'prod']] as [$origin, $environment]) { try { (new PublicationOrigin($origin, $environment))->get(); return false; } catch (RuntimeException) {} }
        return true;
    })();
    $origin = 'https://app.example.org';
    $authorityProfile = new PublicationAuthorityMappingProfile();
	$researchProfile = new PublicationResearchGraphProfile();
	$projector = new PublicationRevisionProjector(
		new IiifLegacyLayerGeometry(),
		new PublicationResearchGraphProjector($researchProfile, $authorityProfile),
		$researchProfile,
		$authorityProfile,
	);
    $projection = $projector->project($source, $origin, $revisionUuid, $revision);
    $byPath = [];
    foreach ($projection['artifacts'] as $artifact) { $byPath[$artifact['path']] = $artifact; }
    $ids = new PublicationRevisionIds($origin, $publicationUuid, $revisionUuid);
    $collection = $byPath['collection.json']['resource'];
    $results['collectionOrderAndPublicationText'] = array_column($collection['items'], 'id') === [$ids->manifest($objectB), $ids->manifest($objectA)] && $collection['label']['de'] === ['Publikation'] && $collection['summary']['de'] === ['Kurze Zusammenfassung'];
    $manifestA = $byPath['object/'.$objectA.'/manifest.json']['resource'];
    $manifestB = $byPath['object/'.$objectB.'/manifest.json']['resource'];
    $canvasB = $byPath['view/'.$viewB.'/canvas.json']['resource'];
    $results['defaultsOverridesAndAbsence'] = !isset($manifestA['rights']) && ($manifestB['rights'] ?? null) === 'http://creativecommons.org/licenses/by/4.0/' && ($canvasB['rights'] ?? null) === 'http://creativecommons.org/licenses/by-sa/4.0/' && isset($collection['requiredStatement'], $collection['provider'], $collection['homepage']);
    $results['includedDefaultStartAndExcludedContent'] = ($manifestA['start']['id'] ?? null) === $ids->canvas($viewA) && !isset($manifestB['start']) && !str_contains(json_encode($projection), $unselected);
    $painting = $byPath['view/'.$viewA.'/annotation/painting.json']['resource'];
    $results['paintingAnnotationIsStandaloneDirectImage'] = ($painting['id'] ?? null) === $ids->painting($viewA) && ($painting['body']['id'] ?? null) === $ids->image($viewA) && !isset($painting['body']['service']);
    $region = $byPath['layer/'.$layerA.'/annotation.json']['resource'];
    $polygon = $byPath['layer/'.$layerPolygon.'/annotation.json']['resource'];
    $multi = $byPath['layer/'.$layerMulti.'/annotation.json']['resource'];
    $results['geometryAndMultilingualDescription'] = ($region['target']['selector']['value'] ?? null) === 'xywh=10,10,40,40' && ($polygon['target']['selector']['type'] ?? null) === 'SvgSelector' && substr_count((string) ($multi['target']['selector']['value'] ?? ''), '<path ') === 2 && ($region['body']['type'] ?? null) === 'Choice' && count($region['body']['items'] ?? []) === 2;
    $results['approvedLinkAndTagOnly'] = isset($byPath['layer/'.$layerA.'/annotation/link.json'], $byPath['layer/'.$layerA.'/annotation/tag/'.$tag.'.json']) && !isset($byPath['layer/'.$layerA.'/annotation/tag/'.$omittedTag.'.json'], $byPath['layer/'.$layerB.'/annotation/link.json']) && ($byPath['layer/'.$layerA.'/annotation/link.json']['resource']['body']['selector']['type'] ?? null) === 'SvgSelector';
	$graph = $byPath['graph.jsonld']['resource'];
	$graphBytes = json_encode($graph, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
	$tagAnnotation = $byPath['layer/'.$layerA.'/annotation/tag/'.$tag.'.json']['resource'];
	$results['versionedGraphPreservesResearchShape'] = ($graph['@context'] ?? null) === $researchProfile->contextId($origin)
		&& str_contains($graphBytes, 'R;0.1#0.1;0.5#0.1;0.5#0.5;0.1#0.5')
		&& str_contains($graphBytes, '{#}plain{#}Fundstelle A')
		&& str_contains($graphBytes, '/metadata-record/');
	$results['reviewedAuthorityLinkIsAdditive'] = str_contains($graphBytes, 'skos:exactMatch')
		&& str_contains($graphBytes, 'https://vocab.getty.edu/aat/300010797')
		&& str_contains(json_encode($tagAnnotation, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES), 'https://vocab.getty.edu/aat/300010797')
		&& in_array('https://vocab.getty.edu/aat/300010797', $projection['externalReferences'], true);

    $storage = new PublicationRevisionStorage($root);
    $json = new PublicationDeterministicJson();
    $frozenCollectionBytes = $json->encode($collection); $otherOriginProjection = $projector->project($source, 'https://archive.example', $revisionUuid, $revision);
    $results['originChangeAffectsFutureBytesOnly'] = $json->encode($collection) === $frozenCollectionBytes && $json->encode($otherOriginProjection['artifacts'][0]['resource']) !== $frozenCollectionBytes;
    $jcs = new PublicationJcsCanonicalizer();
    $integrity = new PublicationRevisionIntegrity($jcs, $json);
    $cas = new PublicationMediaCas($storage);
    $validator = new PublicationRevisionArtifactValidator($storage, $integrity, $cas, $researchProfile);
    $staging = $storage->createStaging($revisionUuid);
    $artifactEvidence = [];
    foreach ($projection['artifacts'] as $artifact) {
        $bytes = $json->encode($artifact['resource']); $storage->writeArtifact($staging, $artifact['path'], $bytes);
        $artifactEvidence[] = ['path' => $artifact['path'], 'mediaType' => $artifact['mediaType'], 'byteLength' => strlen($bytes), 'sha256' => hash('sha256', $bytes), 'kind' => $artifact['kind']];
    }
    $jpeg = $staging.'/fixture.jpg';
    $image = imagecreatetruecolor(100, 100); imagefill($image, 0, 0, imagecolorallocate($image, 30, 60, 90)); imagejpeg($image, $jpeg, 90);
    $casSource = $root.'/cas-source.jpg'; copy($jpeg, $casSource); chmod($casSource, 0600);
    $mediaEvidence = ['sha256' => hash_file('sha256', $jpeg), 'byteLength' => filesize($jpeg), 'mediaType' => 'image/jpeg', 'width' => 100, 'height' => 100];
    $barrier = $root.'/cas-go';
    $workerArguments = [PHP_BINARY, dirname(__DIR__).'/php/publication_media_cas_worker.php', $root, $jpeg, $mediaEvidence['sha256'], (string) $mediaEvidence['byteLength'], '100', '100', $barrier, $viewA];
    $workerOne = new Process($workerArguments); $workerTwo = new Process($workerArguments); $workerOne->start(); $workerTwo->start(); touch($barrier); $workerOne->wait(); $workerTwo->wait();
    $concurrentCas = [$workerOne->isSuccessful() ? json_decode($workerOne->getOutput(), true, 512, JSON_THROW_ON_ERROR) : null, $workerTwo->isSuccessful() ? json_decode($workerTwo->getOutput(), true, 512, JSON_THROW_ON_ERROR) : null];
    $secondCas = $cas->install($jpeg, $mediaEvidence);
    $casUsesIndependentInode = fileinode($jpeg) !== fileinode($storage->casPath($mediaEvidence['sha256']));
    foreach ([$viewA, $viewB] as $viewUuid) { $artifactEvidence[] = ['path' => 'view/'.$viewUuid.'/image/full.jpg', 'mediaType' => 'image/jpeg', 'byteLength' => $mediaEvidence['byteLength'], 'sha256' => $mediaEvidence['sha256'], 'width' => 100, 'height' => 100, 'kind' => 'image']; }
    unlink($jpeg);
    $document = $integrity->create($revision, $origin, str_repeat('a', 64), $projection['summary'], $artifactEvidence, $projection['externalReferences']);
    $storage->writeArtifact($staging, 'integrity.json', $integrity->encode($document));
    $evidence = $validator->validate($staging, $revisionUuid);
    $concurrentModes = array_map(static fn (?array $result): string => ($result['reused'] ?? null) === true ? 'reused' : (($result['reused'] ?? null) === false ? 'created' : 'invalid'), $concurrentCas); sort($concurrentModes, SORT_STRING);
    $results['concurrentCasCreateConverges'] = $workerOne->isSuccessful() && $workerTwo->isSuccessful() && $concurrentModes === ['created', 'reused'];
    $results['casExactReuseAndNoLiveHardlink'] = $secondCas['reused'] && $casUsesIndependentInode && $evidence['mediaCount'] === 2;
    $results['integrityJcsAndDomainVector'] = $evidence['revisionDigest'] === $integrity->digest($document) && hash('sha256', PublicationRevisionIntegrity::DOMAIN.PublicationRevisionIntegrity::PROFILE."\0".$jcs->encode(['a' => 1, 'b' => 'ä'])) === '6272af6405d8ba6303b410ec60038a866442bd3c8a6454723d5fbb98d90074aa';
    $collectionByteDigest = hash('sha256', $json->encode($collection));
    $results['deterministicJsonFixedBytes'] = $collectionByteDigest === '2577f6d1221ff0b3a0393caf1467501decbb55639634511d9d534ec8b6adccf4';
    $integrityPaths = array_column($document['artifacts'], 'path'); $sortedIntegrityPaths = $integrityPaths; sort($sortedIntegrityPaths, SORT_STRING);
    $results['integrityHasSortedArtifactsAndNoSelfReference'] = $integrityPaths === $sortedIntegrityPaths && count($integrityPaths) === count(array_unique($integrityPaths)) && !in_array('integrity.json', $integrityPaths, true);

    $unsafeOriginDocument = $document; $unsafeOriginDocument['publicationOrigin'] = 'http://example.org'; $unsafeOriginDocument['revisionDigest'] = $integrity->digest($unsafeOriginDocument);
    file_put_contents($staging.'/integrity.json', $integrity->encode($unsafeOriginDocument));
    $results['unsafeRecomputedPublicationOriginFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($staging.'/integrity.json', $integrity->encode($document));

    $linkArtifactPath = 'layer/'.$layerA.'/annotation/link.json'; $linkFile = $staging.'/'.$linkArtifactPath; $originalLinkBytes = file_get_contents($linkFile);
    $foreignLink = json_decode($originalLinkBytes, true, 512, JSON_THROW_ON_ERROR); $foreignLink['body']['source']['id'] = str_replace($revisionUuid, 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', $foreignLink['body']['source']['id']); $foreignLinkBytes = $json->encode($foreignLink); file_put_contents($linkFile, $foreignLinkBytes);
    $foreignEvidence = $artifactEvidence;
    foreach ($foreignEvidence as &$artifactEntry) { if ($artifactEntry['path'] === $linkArtifactPath) { $artifactEntry['byteLength'] = strlen($foreignLinkBytes); $artifactEntry['sha256'] = hash('sha256', $foreignLinkBytes); } } unset($artifactEntry);
    $foreignDocument = $integrity->create($revision, $origin, str_repeat('a', 64), $projection['summary'], $foreignEvidence, $projection['externalReferences']); file_put_contents($staging.'/integrity.json', $integrity->encode($foreignDocument));
    $results['crossRevisionReferenceRejected'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($linkFile, $originalLinkBytes); file_put_contents($staging.'/integrity.json', $integrity->encode($document));

    $graphArtifactPath = 'graph.jsonld'; $graphFile = $staging.'/'.$graphArtifactPath; $originalGraphBytes = file_get_contents($graphFile);
    $danglingGraph = json_decode($originalGraphBytes, true, 512, JSON_THROW_ON_ERROR);
    $danglingGraph['@graph'][2]['dcterms:isPartOf']['@id'] = $origin.'/id/project/'.$projectUuid.'/entity/object/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    $danglingGraphBytes = $json->encode($danglingGraph); file_put_contents($graphFile, $danglingGraphBytes);
    $danglingEvidence = $artifactEvidence;
    foreach ($danglingEvidence as &$artifactEntry) { if ($artifactEntry['path'] === $graphArtifactPath) { $artifactEntry['byteLength'] = strlen($danglingGraphBytes); $artifactEntry['sha256'] = hash('sha256', $danglingGraphBytes); } } unset($artifactEntry);
    $danglingDocument = $integrity->create($revision, $origin, str_repeat('a', 64), $projection['summary'], $danglingEvidence, $projection['externalReferences']); file_put_contents($staging.'/integrity.json', $integrity->encode($danglingDocument));
    $results['danglingGraphReferenceRejected'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($graphFile, $originalGraphBytes); file_put_contents($staging.'/integrity.json', $integrity->encode($document));

    $integrityPath = $staging.'/integrity.json'; $originalIntegrityBytes = file_get_contents($integrityPath);
    file_put_contents($integrityPath, $originalIntegrityBytes."\n");
    $results['tamperedIntegrityDocumentFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($integrityPath, $originalIntegrityBytes);
    $unknownProfileDocument = $document; $unknownProfileDocument['profile'] = 'unknown-publication-integrity'; $unknownProfileDocument['revisionDigest'] = $integrity->digest($unknownProfileDocument);
    file_put_contents($integrityPath, $integrity->encode($unknownProfileDocument));
    $results['unknownIntegrityProfileFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($integrityPath, $originalIntegrityBytes);

    $missingArtifactPath = $staging.'/collection.json'; $missingArtifactBytes = file_get_contents($missingArtifactPath); unlink($missingArtifactPath);
    $results['missingArtifactFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($missingArtifactPath, $missingArtifactBytes);

    $tamperedPath = $staging.'/collection.json'; $original = file_get_contents($tamperedPath); chmod($tamperedPath, 0600); file_put_contents($tamperedPath, $original." ");
    $results['tamperedJsonFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($tamperedPath, $original);
    $casPath = $storage->casPath($mediaEvidence['sha256']); chmod($casPath, 0600); $casBytes = file_get_contents($casPath); file_put_contents($casPath, substr_replace($casBytes, 'X', 100, 1));
    $results['tamperedCasFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    $corruptDigest = hash_file('sha256', $casPath);
    $results['corruptExistingCasRefusedWithoutOverwrite'] = (static function () use ($cas, $casSource, $mediaEvidence): bool { try { $cas->install($casSource, $mediaEvidence); } catch (Throwable) { return true; } return false; })() && hash_file('sha256', $casPath) === $corruptDigest;
    file_put_contents($casPath, $casBytes); chmod($casPath, 0400);
    unlink($casPath);
    $results['missingCasFails'] = (static function () use ($validator, $staging, $revisionUuid): bool { try { $validator->validate($staging, $revisionUuid); } catch (Throwable) { return true; } return false; })();
    file_put_contents($casPath, $casBytes); chmod($casPath, 0400);
    $results['unsafeArtifactPathsRejected'] = (static function () use ($storage): bool { foreach (['../x', 'a/./b', 'a\\b', '/absolute'] as $path) { try { $storage->relativePath($path); return false; } catch (InvalidArgumentException) {} } return true; })();
    $results['noVolatileOrPrivateInputInProjection'] = !preg_match('/secret-|repository|hash-a|session|token=|\/api\/iiif\/3\/live\//', json_encode($projection));

    $failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
    if ($failed !== []) { fwrite(STDERR, 'Failed materialization unit assertions: '.implode(', ', $failed).PHP_EOL); exit(1); }
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally { $remove($root); }
