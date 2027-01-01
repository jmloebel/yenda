<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    fwrite(STDERR, "This fixture is CLI-only.\n");
    exit(2);
}

$testRoot = $argv[1] ?? '';
$origin = rtrim($argv[2] ?? '', '/');
$password = getenv('YENDA_INTEROP_PASSWORD') ?: '';
$username = getenv('YENDA_INTEROP_USERNAME') ?: '';
if ($testRoot === '' || !str_starts_with($origin, 'http://127.0.0.1:') || $password === '' || $username === '') {
    fwrite(STDERR, "Usage: YENDA_INTEROP_USERNAME=<temporary> YENDA_INTEROP_PASSWORD=<temporary> php tests/php/iiif_viewer_interop_fixture.php <test-root> <localhost-origin>\n");
    exit(2);
}
$testRoot = realpath($testRoot) ?: $testRoot;

$databasePath = $testRoot.'/interop.sqlite';
$storagePath = $testRoot.'/storage';
$publicationStoragePath = $testRoot.'/publication-artifacts';
foreach (['staging', 'validated', 'revisions', 'blobs', 'blobs/sha256'] as $directory) {
    if (!is_dir($publicationStoragePath.'/'.$directory) && !mkdir($publicationStoragePath.'/'.$directory, 0700, true) && !is_dir($publicationStoragePath.'/'.$directory)) { throw new RuntimeException('Could not provision synthetic Publication storage.'); }
    chmod($publicationStoragePath.'/'.$directory, 0700);
}
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'iiif-viewer-interop-'.bin2hex(random_bytes(16)),
    'DATABASE_URL' => 'sqlite:///'.$databasePath,
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $storagePath,
    'YENDA_CANONICAL_ORIGIN' => $origin,
	'YENDA_PUBLICATION_ENABLED' => '1', 'YENDA_PUBLIC_IIIF_ENABLED' => '1',
    'YENDA_PUBLICATION_ORIGIN' => $origin, 'YENDA_PUBLICATION_STORAGE_DIR' => $publicationStoragePath,
    'YENDA_PUBLICATION_MIN_FREE_BYTES' => '1',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLFlexMetadataName;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Repository\YendaStorageManager;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\PublicationArtifactRegistrySchema;
use App\Service\PublicationArtifactRegistryReadiness;
use App\Service\PublicationDependencyAnalyzer;
use App\Service\PublicationDraftRegistry;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationRevisionIds;
use App\Service\PublicationRevisionMaterializer;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\PublicationRevisionStorage;
use App\Service\PublicationRightsReviewService;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;

if (!is_dir($testRoot) && !mkdir($testRoot, 0700, true) && !is_dir($testRoot)) {
    throw new RuntimeException('Could not create the temporary fixture directory.');
}

$kernel = new Kernel('test', true);
$kernel->boot();
try {
    $container = $kernel->getContainer()->get('test.service_container');
    $entityManager = $container->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }
    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());
    $container->get(ProjectIdentityRegistrySchema::class)->install();
    $container->get(PublicationDraftRegistrySchema::class)->install();
    $container->get(PublicationRevisionRegistrySchema::class)->install();
    $container->get(PublicationArtifactRegistrySchema::class)->install();

    $project = new YLProject();
    $project->setQuota(104857600);
    foreach (['de', 'en'] as $languageId) {
        $language = new YLLanguage($languageId);
        $language->setProject($project);
        $project->getLanguages()->add($language);
        if ($languageId === 'de') {
            $project->setDefaultLanguage($language);
        }
        $project->getMetadata()->add(new YLProjectMetadata(
            $languageId,
            $languageId === 'de' ? 'IIIF Interoperabilitaetstest' : 'IIIF interoperability fixture',
            $project,
        ));
    }
    $user = new YLUser('Interop', 'Viewer', $username.'@example.test', $username, $password);
    $entityManager->persist($project);
    $entityManager->persist($user);
    $entityManager->flush();
    $entityManager->persist(new YLRole($user, $project, YL_Roles::ADMIN));
    $entityManager->persist(new YLPreference('admin.preview.objectTitleField', 'dc.title', $project));

    $template = new YLFlexMetadataTemplate();
    $template->setNamespacePrefix('dc');
    $template->setNamespaceURI('http://purl.org/dc/elements/1.1/');
    $template->setNamespaceURL('https://www.dublincore.org/');
    $template->setProject($project);
    $entityManager->persist($template);
    $entityManager->flush();
    $titleSet = new YLFlexMetadataSet('title', $template, false);
    $noteSet = new YLFlexMetadataSet('note', $template, true);
    $entityManager->persist($titleSet);
    $entityManager->persist($noteSet);
    $entityManager->flush();
    $template->addEntry($titleSet);
    $template->addEntry($noteSet);
    foreach ([
        [$titleSet, 'de', 'Titel'], [$titleSet, 'en', 'Title'],
        [$noteSet, 'de', 'Anmerkung'], [$noteSet, 'en', 'Note'],
    ] as [$set, $language, $name]) {
        $displayName = new YLFlexMetadataName($language, $name, $set);
        $set->getDisplayNames()->add($displayName);
        $entityManager->persist($displayName);
    }
    $entityManager->flush();
    $template->setSortOrder($titleSet->getId().','.$noteSet->getId());

    $addMetadata = static function (object $owner, string $language, array $entries) use ($entityManager): void {
        $record = new YLFlexMetadataRecord($language, $owner);
        foreach ($entries as $key => $value) {
            $record->addEntry(new YLKeyValue($key, $value));
        }
        $owner->getMetadata()->add($record);
        $entityManager->persist($record);
    };
    $createObject = static function (string $uuid) use ($project, $entityManager): YLObject {
        $object = new YLObject($uuid);
        $object->setProject($project);
        $entityManager->persist($object);
        $entityManager->flush();

        return $object;
    };
    $createView = static function (YLObject $object, string $uuid, string $hash, int $width, int $height) use ($project, $entityManager): YLView {
        $view = new YLView($hash.'.jpg', $hash, 'iiif-interop-fixture', $object, $uuid);
        $view->setLayers(new ArrayCollection());
        $view->setProject($project);
        $view->setWidth($width);
        $view->setHeight($height);
        $entityManager->persist($view);
        $entityManager->flush();
        $object->addView($view);

        return $view;
    };
    $writeJpeg = static function (YLView $view, array $rgb, string $caption): void {
        $path = YendaStorageManager::getHiRes($view);
        if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0750, true) && !is_dir(dirname($path))) {
            throw new RuntimeException('Could not create synthetic media directory.');
        }
        $image = imagecreatetruecolor($view->getWidth(), $view->getHeight());
        $background = imagecolorallocate($image, $rgb[0], $rgb[1], $rgb[2]);
        $foreground = imagecolorallocate($image, 250, 250, 250);
        imagefill($image, 0, 0, $background);
        imagestring($image, 5, 18, 18, $caption, $foreground);
        imagejpeg($image, $path, 90);
    };
    $createLayer = static function (YLView $view, string $uuid, string $polygons, array $rgb = [255, 204, 0]) use ($project, $entityManager): YLLayer {
        $layer = new YLLayer($view, $rgb[0], $rgb[1], $rgb[2], 0.45, $uuid, $polygons);
        $layer->setProject($project);
        $entityManager->persist($layer);

        return $layer;
    };

    $mainObject = $createObject('31000000-0000-4000-8000-000000000001');
    $firstView = $createView($mainObject, '31000000-0000-4000-8000-000000000011', 'interop-canvas-one', 640, 400);
    $secondView = $createView($mainObject, '31000000-0000-4000-8000-000000000012', 'interop-canvas-two', 640, 400);
    $mainObject->setDefaultView($firstView);
    $mainObject->setSortOrder($firstView->getId().','.$secondView->getId());
    $writeJpeg($firstView, [55, 90, 120], 'Synthetic Canvas 1');
    $writeJpeg($secondView, [95, 70, 110], 'Synthetic Canvas 2');
    $addMetadata($mainObject, 'de', ['dc.title' => 'Testobjekt mit zwei Ansichten']);
    $addMetadata($mainObject, 'en', ['dc.title' => 'Two-canvas test object']);
    $addMetadata($firstView, 'de', ['dc.title' => 'Erste Testansicht']);
    $addMetadata($secondView, 'de', ['dc.title' => 'Zweite Testansicht']);

    $linkedObject = $createObject('31000000-0000-4000-8000-000000000002');
    $linkedView = $createView($linkedObject, '31000000-0000-4000-8000-000000000013', 'interop-linked-canvas', 480, 320);
    $linkedObject->setDefaultView($linkedView);
    $writeJpeg($linkedView, [65, 105, 75], 'Synthetic linked object');
    $addMetadata($linkedObject, 'de', ['dc.title' => 'Verknuepftes Testobjekt']);
    $addMetadata($linkedView, 'de', ['dc.title' => 'Verknuepfte Testansicht']);

    $layers = [];
    $layers['rectangle'] = $createLayer($firstView, '32000000-0000-4000-8000-000000000001', 'R;0.1#0.1;0.35#0.1;0.35#0.3;0.1#0.3');
    $addMetadata($layers['rectangle'], 'de', ['dc.note' => 'Rechteckige Testregion']);
    $layers['polygon'] = $createLayer($firstView, '32000000-0000-4000-8000-000000000002', 'F;0.45#0.1;0.8#0.18;0.62#0.45', [0, 210, 170]);
    $addMetadata($layers['polygon'], 'de', ['dc.note' => 'Beschreibende Polygonanmerkung']);
    $layers['multi'] = $createLayer($firstView, '32000000-0000-4000-8000-000000000003', 'F;0.08#0.55;0.28#0.55;0.18#0.78|U;0.58#0.58;0.82#0.58;0.72#0.82', [235, 80, 120]);
    $addMetadata($layers['multi'], 'de', ['dc.note' => 'Mehrteilige Fundstelle']);
    $addMetadata($layers['multi'], 'en', ['dc.note' => 'Discontinuous find area']);
    $layers['tagged'] = $createLayer($secondView, '32000000-0000-4000-8000-000000000004', 'F;0.12#0.12;0.3#0.12;0.21#0.32', [160, 100, 245]);
    $layers['linkObject'] = $createLayer($firstView, '32000000-0000-4000-8000-000000000005', 'F;0.03#0.35;0.13#0.35;0.08#0.46');
    $layers['linkObject']->setLink($linkedObject);
    $layers['linkView'] = $createLayer($firstView, '32000000-0000-4000-8000-000000000006', 'F;0.18#0.35;0.28#0.35;0.23#0.46');
    $layers['linkView']->setLink($secondView);
    $layers['destination'] = $createLayer($secondView, '32000000-0000-4000-8000-000000000007', 'F;0.4#0.3;0.7#0.3;0.55#0.65', [40, 190, 255]);
    $addMetadata($layers['destination'], 'de', ['dc.note' => 'Zielregion']);
    $layers['linkLayer'] = $createLayer($firstView, '32000000-0000-4000-8000-000000000008', 'F;0.31#0.35;0.41#0.35;0.36#0.46');
    $layers['linkLayer']->setLink($layers['destination']);
    $layers['bodyless'] = $createLayer($secondView, '32000000-0000-4000-8000-000000000009', 'F;0.72#0.1;0.9#0.1;0.81#0.3', [255, 180, 20]);

    $tag = new YLGroup(GroupTypes::HIGROUP_TAG, true, '33000000-0000-4000-8000-000000000001');
    $tag->setProject($project);
    $entityManager->persist($tag);
    $entityManager->flush();
    $addMetadata($tag, 'de', ['HIBase.title' => 'Testschlagwort']);
    $addMetadata($tag, 'en', ['HIBase.title' => 'Test tag']);
    $tag->addContent($layers['tagged']);
    $entityManager->flush();

    $projectId = $project->getId();
    $container->get(ProjectIdentityRegistry::class)->adoptExistingProject($projectId, $user->getId());
    $drafts = $container->get(PublicationDraftRegistry::class); $dependencies = $container->get(PublicationDependencyAnalyzer::class); $rights = $container->get(PublicationRightsReviewService::class);
    $publication = $drafts->createPublication($projectId, $user->getId()); $publicationUuid = $publication['publicationUuid'];
    $version = $drafts->setLabelAndSummary($publicationUuid, $user->getId(), 1, ['de' => 'IIIF Interoperabilitätstest', 'en' => 'IIIF interoperability fixture'])['version'];
    $version = $drafts->seedObjects($publicationUuid, $user->getId(), $version, [$mainObject->getUUID(), $linkedObject->getUUID()])['version'];
    foreach ($dependencies->analyzeDependencies($publicationUuid, $user->getId())['dependencies'] as $dependency) {
        $decision = in_array('INCLUDE', $dependency['allowedDecisions'], true) ? 'INCLUDE' : 'OMIT';
        $version = $dependencies->resolveDependency($publicationUuid, $user->getId(), $version, $dependency['key'], $decision)['version'];
    }
    $version = $rights->setPublicationRights($publicationUuid, $user->getId(), $version, ['rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null, 'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'], 'provider' => ['reviewState' => 'REVIEWED_ABSENT'], 'homepages' => ['reviewState' => 'REVIEWED_ABSENT']])['version'];
    $rightsPreview = $rights->previewBulkViewRights($publicationUuid, $user->getId());
    $version = $rights->bulkConfirmViewRights($publicationUuid, $user->getId(), $version, $rightsPreview['viewUuids'])['version'];
    $artifactReadiness = $container->get(PublicationArtifactRegistryReadiness::class)->check();
    if (!$artifactReadiness['ok'] || !$artifactReadiness['enabled']) {
        throw new RuntimeException('Synthetic Publication artifact capability is unavailable: '.$artifactReadiness['message']);
    }
    $revision = $container->get(PublicationRevisionMaterializer::class)->materialize($projectId, $publicationUuid, $version, $user->getId());
    $revisionUuid = $revision['revision']['revisionUuid']; $ids = new PublicationRevisionIds($origin, $publicationUuid, $revisionUuid);
    $candidateRoot = $container->get(PublicationRevisionStorage::class)->validatedPath($revisionUuid);
    $integrityDocument = json_decode((string) file_get_contents($candidateRoot.'/integrity.json'), true, 512, JSON_THROW_ON_ERROR);
    $allJsonResourceIds = []; $allImageResourceIds = [];
    foreach ($integrityDocument['artifacts'] as $artifact) {
        if (($artifact['kind'] ?? null) === 'image') {
            if (preg_match('/\Aview\/([0-9a-f-]{36})\/image\/full\.jpg\z/D', (string) ($artifact['path'] ?? ''), $match) !== 1) { throw new RuntimeException('Synthetic image evidence has an unexpected path.'); }
            $allImageResourceIds[] = $ids->image($match[1]);
            continue;
        }
        $resource = json_decode((string) file_get_contents($candidateRoot.'/'.(string) $artifact['path']), true, 512, JSON_THROW_ON_ERROR);
        $resourceId = $resource['id'] ?? $resource['@id'] ?? null;
        if (!is_string($resourceId)) { throw new RuntimeException('Synthetic JSON artifact has no dereferenceable id.'); }
        $allJsonResourceIds[] = $resourceId;
    }
    $manifestId = $ids->manifest($mainObject->getUUID());
    $canvasId = static fn (YLView $view): string => $ids->canvas($view->getUUID());
    $pageId = static fn (YLView $view): string => $ids->layerPage($view->getUUID());
    $annotationId = static fn (YLLayer $layer): string => $ids->layer($layer->getUUID());

    echo "__YENDA_INTEROP_FIXTURE__".json_encode([
        'schemaVersion' => 1,
        'synthetic' => true,
        'credentials' => ['username' => $username, 'password' => $password],
        'projectId' => $projectId,
        'publicationUuid' => $publicationUuid,
        'revisionUuid' => $revisionUuid,
        'revisionDigest' => $revision['integrity']['revisionDigest'],
        'candidateSummaryPath' => '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$revisionUuid,
        'sealPath' => '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$revisionUuid.'/seal',
		'publishPath' => '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$revisionUuid.'/publish',
        'expectedInitialState' => 'VALIDATED',
        'manifestId' => $manifestId,
        'manifestPath' => parse_url($manifestId, PHP_URL_PATH),
        'canvasIds' => [$canvasId($firstView), $canvasId($secondView)],
        'annotationPageIds' => [$pageId($firstView), $pageId($secondView)],
        'imageIds' => [
            $ids->image($firstView->getUUID()),
            $ids->image($secondView->getUUID()),
        ],
        'allJsonResourceIds' => $allJsonResourceIds,
        'allImageResourceIds' => $allImageResourceIds,
        'cases' => array_map(static fn (YLLayer $layer): array => [
            'uuid' => $layer->getUUID(),
            'annotationId' => $annotationId($layer),
        ], $layers),
        'expected' => [
            'canvasCount' => 2,
            'sourceLayerCount' => 6,
            'secondCanvasLayerCount' => 3,
        ],
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT).PHP_EOL;
} finally {
    $kernel->shutdown();
}
