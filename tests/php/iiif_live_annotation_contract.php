<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-iiif-annotation-contract-'.bin2hex(random_bytes(6));
foreach ([
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'iiif-annotation-contract-secret',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
    'YENDA_CANONICAL_ORIGIN' => 'http://127.0.0.1:8099',
] as $name => $value) {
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
use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLLightTable;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLText;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Repository\YendaStorageManager;
use App\Service\IiifLiveAnnotationReadModel;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$removeDirectory = static function (string $directory) use (&$removeDirectory): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (scandir($directory) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        $path = $directory.'/'.$entry;
        is_dir($path) ? $removeDirectory($path) : @unlink($path);
    }
    @rmdir($directory);
};

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $container = $kernel->getContainer();
    $entityManager = $container->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }
    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

    $createProject = static function (string $title): YLProject {
        $project = new YLProject();
        $project->setQuota(104857600);
        foreach (['de', 'en'] as $languageId) {
            $language = new YLLanguage($languageId);
            $language->setProject($project);
            $project->getLanguages()->add($language);
            if ($languageId === 'de') {
                $project->setDefaultLanguage($language);
            }
            $project->getMetadata()->add(new YLProjectMetadata($languageId, $languageId === 'de' ? $title : 'Annotation project', $project));
        }

        return $project;
    };
    $project = $createProject('Annotationsprojekt');
    $foreignProject = $createProject('Fremdprojekt');
    $entityManager->persist($project);
    $entityManager->persist($foreignProject);
    $users = [];
    foreach (['guest', 'user', 'admin', 'foreign', 'sysop'] as $username) {
        $users[$username] = new YLUser('Test', 'User', $username.'@example.test', $username, $username.'-secret');
        $entityManager->persist($users[$username]);
    }
    $entityManager->flush();
    foreach ([
        ['guest', $project, YL_Roles::GUEST],
        ['user', $project, YL_Roles::USER],
        ['admin', $project, YL_Roles::ADMIN],
        ['foreign', $foreignProject, YL_Roles::USER],
    ] as [$username, $roleProject, $role]) {
        $entityManager->persist(new YLRole($users[$username], $roleProject, $role));
    }

    $template = new YLFlexMetadataTemplate();
    $template->setNamespacePrefix('dc');
    $template->setNamespaceURI('http://purl.org/dc/elements/1.1/');
    $template->setNamespaceURL('https://www.dublincore.org/');
    $template->setProject($project);
    $entityManager->persist($template);
    $entityManager->flush();
    $titleSet = new YLFlexMetadataSet('title', $template, true);
    $noteSet = new YLFlexMetadataSet('note', $template, true);
    $entityManager->persist($titleSet);
    $entityManager->persist($noteSet);
    $entityManager->flush();
    $template->addEntry($titleSet);
    $template->addEntry($noteSet);
    foreach ([[$titleSet, 'de', 'Titel'], [$titleSet, 'en', 'Title'], [$noteSet, 'de', 'Anmerkung'], [$noteSet, 'en', 'Note']] as [$set, $language, $name]) {
        $displayName = new YLFlexMetadataName($language, $name, $set);
        $set->getDisplayNames()->add($displayName);
        $entityManager->persist($displayName);
    }
    $entityManager->flush();
    $template->setSortOrder($noteSet->getId().','.$titleSet->getId());
    $entityManager->persist(new YLPreference('templateSortOrder', (string) $template->getId(), $project));

    $createObject = static function (YLProject $ownerProject, string $uuid) use ($entityManager): YLObject {
        $object = new YLObject($uuid);
        $object->setProject($ownerProject);
        $entityManager->persist($object);
        $entityManager->flush();

        return $object;
    };
    $createView = static function (YLProject $ownerProject, YLObject $object, string $uuid, string $hash, int $width = 100, int $height = 100) use ($entityManager): YLView {
        $view = new YLView($hash.'.jpg', $hash, 'contract', $object, $uuid);
        $view->setLayers(new ArrayCollection());
        $view->setProject($ownerProject);
        $view->setWidth($width);
        $view->setHeight($height);
        $entityManager->persist($view);
        $entityManager->flush();
        $object->addView($view);
        $entityManager->flush();

        return $view;
    };
    $writeJpeg = static function (YLView $view): void {
        $path = YendaStorageManager::getHiRes($view);
        if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0755, true) && !is_dir(dirname($path))) {
            throw new RuntimeException('Unable to create media directory.');
        }
        $image = imagecreatetruecolor($view->getWidth(), $view->getHeight());
        imagefill($image, 0, 0, imagecolorallocate($image, 90, 120, 150));
        imagejpeg($image, $path, 90);
    };
    $addMetadata = static function (object $owner, string $language, array $entries) use ($entityManager): void {
        $record = new YLFlexMetadataRecord($language, $owner);
        foreach ($entries as $key => $value) {
            $record->addEntry(new YLKeyValue($key, $value));
        }
        $owner->getMetadata()->add($record);
        $entityManager->persist($record);
    };
    $createLayer = static function (YLProject $ownerProject, YLView $view, string $uuid, string $polygons) use ($entityManager): YLLayer {
        $layer = new YLLayer($view, 20, 90, 180, 0.4, $uuid, $polygons);
        $layer->setProject($ownerProject);
        $entityManager->persist($layer);

        return $layer;
    };

    $object = $createObject($project, '11000000-0000-4000-8000-000000000001');
    $view = $createView($project, $object, '11000000-0000-4000-8000-000000000011', 'annotation-main');
    $emptyView = $createView($project, $object, '11000000-0000-4000-8000-000000000012', 'annotation-empty');
    $targetView = $createView($project, $object, '11000000-0000-4000-8000-000000000013', 'annotation-target');
    foreach ([$view, $emptyView, $targetView] as $mediaView) {
        $writeJpeg($mediaView);
    }

    $layers = [];
    $layers['rectangle'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000001', 'R;0.1#0.2;0.5#0.2;0.5#0.6;0.1#0.6');
    $layers['fractional'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000002', 'R;0.105#0.2;0.505#0.2;0.505#0.6;0.105#0.6');
    $layers['polygon'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000003', 'F;0.1#0.1;0.7#0.2;0.3#0.8');
    $layers['circle'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000004', 'C;0.2#0.2;0.4#0.1;0.6#0.2;0.7#0.4;0.6#0.6;0.4#0.7;0.2#0.6;0.1#0.4');
    $layers['arrow'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000005', 'A;0.1#0.4;0.5#0.4;0.5#0.2;0.9#0.5;0.5#0.8;0.5#0.6;0.1#0.6');
    $layers['user'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000006', 'U;0.1#0.2;0.8#0.3;0.4#0.9');
    $layers['multi'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000007', 'F;0.1#0.1;0.2#0.1;0.2#0.2|U;0.6#0.6;0.8#0.6;0.7#0.8');
    $layers['malformed'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000008', 'F;broken');
    $layers['partial'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000009', 'F;0.1#0.1;0.2#0.1;0.2#0.2|F;broken');
    $layers['empty'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000010', '');
    $layers['outOfBounds'] = $createLayer($project, $view, '12000000-0000-4000-8000-000000000011', 'F;-0.1#0.1;0.2#0.1;0.2#0.2');

    $addMetadata($layers['fractional'], 'de', [
        'dc.title' => '{#}bold{#}Fundstelle',
        'dc.note' => "{#}regular{#}Erste Zeile\n{#}link:target-uuid{#}zweite Zeile",
        'legacy.unknown' => '<script>unsafe()</script>Zusatz',
    ]);
    $addMetadata($layers['fractional'], 'en', [
        'dc.title' => '{#}literal{#}<strong>Find</strong>',
        'dc.note' => '{#}italic{#}Two lines',
    ]);
    $addMetadata($layers['fractional'], 'not_a_language', ['dc.note' => 'must be omitted']);
    $addMetadata($layers['fractional'], 'fr', ['dc.note' => 'not a configured project language']);
    $addMetadata($layers['polygon'], 'de', ['dc.note' => str_repeat('Langwert ', 12000)]);
    $addMetadata($layers['polygon'], 'de', ['dc.title' => 'Zweiter Datensatz']);

    $linkObjectLayer = $createLayer($project, $view, '12000000-0000-4000-8000-000000000012', 'F;0.1#0.1;0.2#0.1;0.2#0.2');
    $linkViewLayer = $createLayer($project, $view, '12000000-0000-4000-8000-000000000013', 'F;0.2#0.2;0.3#0.2;0.3#0.3');
    $linkLayerLayer = $createLayer($project, $view, '12000000-0000-4000-8000-000000000014', 'F;0.3#0.3;0.4#0.3;0.4#0.4');
    $sameCanvasLinkLayer = $createLayer($project, $view, '12000000-0000-4000-8000-000000000022', 'F;0.35#0.35;0.45#0.35;0.45#0.45');
    $destinationLayer = $createLayer($project, $targetView, '12000000-0000-4000-8000-000000000015', 'F;0.5#0.5;0.7#0.5;0.6#0.7');
    $linkObjectLayer->setLink($object);
    $linkViewLayer->setLink($targetView);
    $linkLayerLayer->setLink($destinationLayer);
    $sameCanvasLinkLayer->setLink($layers['rectangle']);

    $unsupportedGroup = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, '13000000-0000-4000-8000-000000000001');
    $unsupportedGroup->setProject($project);
    $entityManager->persist($unsupportedGroup);
    $unsupportedLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000016', 'F;0.4#0.4;0.5#0.4;0.5#0.5');
    $unsupportedLink->setLink($unsupportedGroup);
    $unsupportedText = new YLText('13000000-0000-4000-8000-000000000002');
    $unsupportedText->setProject($project);
    $unsupportedInscription = new YLInscription($object, '13000000-0000-4000-8000-000000000003');
    $unsupportedInscription->setProject($project);
    $unsupportedLightTable = new YLLightTable('Contract', '<petal:lighttable/>', '13000000-0000-4000-8000-000000000004');
    $unsupportedLightTable->setProject($project);
    foreach ([$unsupportedText, $unsupportedInscription, $unsupportedLightTable] as $unsupported) {
        $entityManager->persist($unsupported);
    }
    $unsupportedTextLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000025', 'F;0.41#0.4;0.51#0.4;0.51#0.5');
    $unsupportedTextLink->setLink($unsupportedText);
    $unsupportedInscriptionLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000026', 'F;0.42#0.4;0.52#0.4;0.52#0.5');
    $unsupportedInscriptionLink->setLink($unsupportedInscription);
    $unsupportedLightTableLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000027', 'F;0.43#0.4;0.53#0.4;0.53#0.5');
    $unsupportedLightTableLink->setLink($unsupportedLightTable);

    $invalidDestinationLayer = $createLayer($project, $targetView, '12000000-0000-4000-8000-000000000017', 'F;broken');
    $invalidLayerLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000018', 'F;0.5#0.5;0.6#0.5;0.6#0.6');
    $invalidLayerLink->setLink($invalidDestinationLayer);

    $foreignObject = $createObject($foreignProject, '14000000-0000-4000-8000-000000000001');
    $crossProjectLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000019', 'F;0.6#0.6;0.7#0.6;0.7#0.7');
    $crossProjectLink->setLink($foreignObject);

    $trashedObject = $createObject($project, '15000000-0000-4000-8000-000000000001');
    $trashedView = $createView($project, $trashedObject, '15000000-0000-4000-8000-000000000011', 'annotation-trash');
    $writeJpeg($trashedView);
    $trash = new YLGroup(GroupTypes::HIGROUP_TRASH, false, '15000000-0000-4000-8000-000000000090');
    $trash->setProject($project);
    $entityManager->persist($trash);
    $entityManager->flush();
    $trash->addContent($trashedObject);
    $trashLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000020', 'F;0.7#0.7;0.8#0.7;0.8#0.8');
    $trashLink->setLink($trashedObject);

    $duplicateTargetUuid = '16000000-0000-4000-8000-000000000001';
    $duplicateTargets = [$createObject($project, $duplicateTargetUuid), $createObject($project, $duplicateTargetUuid)];
    $duplicateLink = $createLayer($project, $view, '12000000-0000-4000-8000-000000000021', 'F;0.1#0.7;0.2#0.7;0.2#0.8');
    $duplicateLink->setLink($duplicateTargets[0]);

    $duplicateSourceUuid = '12000000-0000-4000-8000-000000000023';
    $duplicateSourceLayers = [
        $createLayer($project, $view, $duplicateSourceUuid, 'F;0.2#0.6;0.3#0.6;0.3#0.7'),
        $createLayer($project, $view, $duplicateSourceUuid, 'F;0.3#0.6;0.4#0.6;0.4#0.7'),
    ];
    $crossScopedLayer = $createLayer($foreignProject, $view, '12000000-0000-4000-8000-000000000024', 'F;0.4#0.6;0.5#0.6;0.5#0.7');
    $layers['malformed']->setLink($duplicateTargets[1]);
    $trashedSourceLayer = $createLayer($project, $emptyView, '12000000-0000-4000-8000-000000000028', 'F;0.1#0.1;0.2#0.1;0.2#0.2');
    $entityManager->flush();
    $trash->addContent($trashedSourceLayer);

    $createTag = static function (YLProject $ownerProject, string $uuid, string $de, string $en = '') use ($entityManager, $addMetadata): YLGroup {
        $tag = new YLGroup(GroupTypes::HIGROUP_TAG, true, $uuid);
        $tag->setProject($ownerProject);
        $entityManager->persist($tag);
        $entityManager->flush();
        $addMetadata($tag, 'de', ['HIBase.title' => $de]);
        if ($en !== '') {
            $addMetadata($tag, 'en', ['HIBase.title' => $en]);
        }

        return $tag;
    };
    $tagOne = $createTag($project, '17000000-0000-4000-8000-000000000001', 'Architektur', 'Architecture');
    $addMetadata($tagOne, 'fr', ['HIBase.title' => 'Architecture non configurée']);
    $tagTwo = $createTag($project, '17000000-0000-4000-8000-000000000002', 'Relief');
    $tagOne->addContent($layers['fractional']);
    $tagTwo->addContent($layers['fractional']);
    $foreignTag = $createTag($foreignProject, '17000000-0000-4000-8000-000000000003', 'Fremd');
    $foreignTag->addContent($layers['fractional']);
    $duplicateTagUuid = '17000000-0000-4000-8000-000000000004';
    $duplicateTags = [$createTag($project, $duplicateTagUuid, 'Doppelt A'), $createTag($project, $duplicateTagUuid, 'Doppelt B')];
    $duplicateTags[0]->addContent($layers['fractional']);
    // Object/View tag memberships exist in the legacy graph but are deliberately
    // not Layer annotations in F3-T2.
    $tagTwo->addContent($object);
    $tagTwo->addContent($view);

    $bulkLayers = [];
    for ($index = 1; $index <= 160; ++$index) {
        $bulkLayers[] = $createLayer(
            $project,
            $view,
            sprintf('18000000-0000-4000-8000-%012d', $index),
            'F;0.01#0.01;0.02#0.01;0.02#0.02',
        );
    }
    $entityManager->flush();
    $viewOrder = [
        $layers['fractional']->getId(),
        $linkObjectLayer->getId(),
        $linkViewLayer->getId(),
        $linkLayerLayer->getId(),
        $layers['rectangle']->getId(),
        $layers['multi']->getId(),
    ];
    $view->setSortOrder(implode(',', $viewOrder));
    $entityManager->flush();

    $projectId = $project->getId();
    $foreignProjectId = $foreignProject->getId();
    $viewUuid = $view->getUUID();
    $emptyViewUuid = $emptyView->getUUID();
    $objectUuid = $object->getUUID();
    $layerUuids = array_map(static fn (YLLayer $layer): string => $layer->getUUID(), $layers + [
        'linkObject' => $linkObjectLayer,
        'linkView' => $linkViewLayer,
        'linkLayer' => $linkLayerLayer,
        'sameCanvasLink' => $sameCanvasLinkLayer,
        'destination' => $destinationLayer,
        'unsupportedLink' => $unsupportedLink,
        'unsupportedTextLink' => $unsupportedTextLink,
        'unsupportedInscriptionLink' => $unsupportedInscriptionLink,
        'unsupportedLightTableLink' => $unsupportedLightTableLink,
        'invalidLayerLink' => $invalidLayerLink,
        'crossProjectLink' => $crossProjectLink,
        'trashLink' => $trashLink,
        'duplicateLink' => $duplicateLink,
        'duplicateSource' => $duplicateSourceLayers[0],
        'crossScoped' => $crossScopedLayer,
    ]);
    $tagUuids = ['one' => $tagOne->getUUID(), 'two' => $tagTwo->getUUID(), 'duplicate' => $duplicateTagUuid];
    $entityManager->clear();

    $fingerprint = static function () use ($entityManager, $testRoot): string {
        $connection = $entityManager->getConnection();
        $rows = [];
        foreach ([
            'ylproject', 'ylprojectmetadata', 'yllanguage', 'ylpreference',
            'ylbase', 'ylobject', 'ylobjectcontent', 'ylview', 'yllayer',
            'yltext', 'ylinscription', 'yllighttable',
            'ylflexmetadatatemplate', 'ylflexmetadataset', 'ylflexmetadataname',
            'ylflexmetadatarecord', 'keyvaluepair', 'ylgroup', 'ylgroup_ylbase',
        ] as $table) {
            $rows[$table] = $connection->fetchAllAssociative('SELECT * FROM '.$table.' ORDER BY 1');
        }
        $media = [];
        $iterator = is_dir($testRoot.'/storage') ? new RecursiveIteratorIterator(new RecursiveDirectoryIterator($testRoot.'/storage')) : [];
        foreach ($iterator as $file) {
            if ($file instanceof SplFileInfo && $file->isFile()) {
                $media[$file->getPathname()] = hash_file('sha256', $file->getPathname());
            }
        }
        ksort($media);

        return hash('sha256', json_encode([$rows, $media], JSON_THROW_ON_ERROR));
    };
    $before = $fingerprint();

    $remoteAddress = '2001:db8:'.bin2hex(random_bytes(2)).':'.bin2hex(random_bytes(2)).':22';
    $request = static function (
        string $path,
        ?string $username = 'guest',
        array $headers = [],
        string $method = 'GET',
        ?string $cookieHeader = null,
        ?string $body = null,
    ) use ($kernel, $remoteAddress): array {
        $server = ['REMOTE_ADDR' => $remoteAddress, 'HTTP_HOST' => 'attacker.invalid', 'CONTENT_TYPE' => 'application/json'];
        if ($username !== null) {
            $server['HTTP_AUTHORIZATION'] = 'Basic '.base64_encode($username.':'.$username.'-secret');
        }
        $cookies = [];
        if ($cookieHeader !== null) {
            [$cookieName, $cookieValue] = array_pad(explode('=', $cookieHeader, 2), 2, '');
            $cookies[$cookieName] = rawurldecode($cookieValue);
        }
        foreach ($headers as $name => $value) {
            $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value;
        }
        $httpRequest = Request::create('https://attacker.invalid'.$path, $method, cookies: $cookies, server: $server, content: $body);
        $response = $kernel->handle($httpRequest);
        $body = (string) $response->getContent();
        $json = $body !== '' && str_contains((string) $response->headers->get('Content-Type'), 'json')
            ? json_decode($body, true, 512, JSON_THROW_ON_ERROR)
            : null;
        $cookie = null;
        foreach ($response->headers->getCookies() as $candidate) {
            $cookie = $candidate->getName().'='.rawurlencode((string) $candidate->getValue());
        }
        $result = [
            'status' => $response->getStatusCode(),
            'json' => $json,
            'contentType' => $response->headers->get('Content-Type'),
            'cacheControl' => $response->headers->get('Cache-Control'),
            'vary' => $response->headers->get('Vary'),
            'cors' => $response->headers->get('Access-Control-Allow-Origin'),
            'cookie' => $cookie,
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $pagePath = '/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/annotation-page/layers';
    $authorization = [];
    foreach ([null, 'guest', 'user', 'admin', 'sysop', 'foreign'] as $username) {
        $authorization[$username ?? 'anonymous'] = $request($pagePath, $username)['status'];
    }
    memory_reset_peak_usage();
    $memoryStart = memory_get_usage(true);
    $page = $request($pagePath);
    $memoryPeakDelta = memory_get_peak_usage(true) - $memoryStart;
    $readModel = $container->get('test.service_container')->get(IiifLiveAnnotationReadModel::class);
    $pageQueryCount = $readModel->lastQueryCount();
    $annotationCount = count($page['json']['items'] ?? []);
    $canvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/canvas');
    $availabilityQueryCount = $readModel->lastQueryCount();
    $manifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$objectUuid.'/manifest');
    $emptyCanvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$emptyViewUuid.'/canvas');
    $emptyPage = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$emptyViewUuid.'/annotation-page/layers');
    $paintingPage = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/annotation-page/painting');
    $paintingAnnotation = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$viewUuid.'/annotation-page/painting/annotation');
    $acceptJson = $request($pagePath, 'guest', ['Accept' => 'application/json']);
    $bootstrap = $request('/api/browser/session', null);
    $login = $request(
        '/api/browser/session',
        null,
        ['X-Yenda-CSRF-Token' => (string) ($bootstrap['json']['csrfToken'] ?? '')],
        'POST',
        $bootstrap['cookie'],
        json_encode(['username' => 'guest', 'password' => 'guest-secret'], JSON_THROW_ON_ERROR),
    );
    $browserSession = $request($pagePath, null, [], 'GET', $login['cookie']);

    $direct = [];
    foreach ($layerUuids as $name => $uuid) {
        $direct[$name] = $request('/api/iiif/3/live/project/'.$projectId.'/layer/'.$uuid.'/annotation');
    }
    foreach (['linkObject', 'linkView', 'linkLayer', 'sameCanvasLink', 'unsupportedLink', 'unsupportedTextLink', 'unsupportedInscriptionLink', 'unsupportedLightTableLink', 'invalidLayerLink', 'crossProjectLink', 'trashLink', 'duplicateLink', 'malformed'] as $name) {
        $direct[$name.'Link'] = $request('/api/iiif/3/live/project/'.$projectId.'/layer/'.$layerUuids[$name].'/annotation/link');
    }
    foreach ($tagUuids as $name => $uuid) {
        $direct['tag'.ucfirst($name)] = $request('/api/iiif/3/live/project/'.$projectId.'/layer/'.$layerUuids['fractional'].'/annotation/tag/'.$uuid);
    }

    $allDereference = [];
    foreach ($page['json']['items'] ?? [] as $annotation) {
        $path = parse_url((string) ($annotation['id'] ?? ''), PHP_URL_PATH);
        $allDereference[] = is_string($path) ? $request($path) : ['status' => 0, 'json' => null];
    }
    $failureHttp = [
        'unknownLayer' => $request('/api/iiif/3/live/project/'.$projectId.'/layer/ffffffff-ffff-4fff-8fff-ffffffffffff/annotation')['status'],
        'wrongProject' => $request('/api/iiif/3/live/project/'.$foreignProjectId.'/layer/'.$layerUuids['rectangle'].'/annotation', 'foreign')['status'],
        'badAccept' => $request($pagePath, 'guest', ['Accept' => 'text/html'])['status'],
        'post' => $request($pagePath, 'guest', [], 'POST')['status'],
    ];
    $after = $fingerprint();

    echo json_encode([
        'ids' => compact('projectId', 'foreignProjectId', 'viewUuid', 'emptyViewUuid', 'objectUuid', 'layerUuids', 'tagUuids'),
        'authorization' => $authorization,
        'page' => $page,
        'canvas' => $canvas,
        'manifest' => $manifest,
        'emptyCanvas' => $emptyCanvas,
        'emptyPage' => $emptyPage,
        'paintingPage' => $paintingPage,
        'paintingAnnotation' => $paintingAnnotation,
        'browserSession' => $browserSession,
        'jsonContentType' => $acceptJson['contentType'],
        'direct' => $direct,
        'allDereference' => $allDereference,
        'failureHttp' => $failureHttp,
        'performance' => compact('pageQueryCount', 'availabilityQueryCount', 'memoryPeakDelta', 'annotationCount'),
        'unchanged' => hash_equals($before, $after),
    ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
