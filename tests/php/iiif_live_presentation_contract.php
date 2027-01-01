<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-iiif-live-contract-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'iiif-live-contract-secret',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
    'YENDA_CANONICAL_ORIGIN' => 'http://127.0.0.1:8099',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLLanguage;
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
use App\Service\IiifLiveReadModel;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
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
            $project->getMetadata()->add(new YLProjectMetadata($languageId, $languageId === 'de' ? $title : 'IIIF research project', $project));
        }

        return $project;
    };
    $createUser = static fn (string $username): YLUser => new YLUser(
        ucfirst($username),
        'Researcher',
        $username.'@example.test',
        $username,
        $username.'-secret',
    );
    $addTitle = static function (object $owner, string $language, string $value) use ($entityManager): void {
        $record = new YLFlexMetadataRecord($language, $owner);
        $record->addEntry(new YLKeyValue('dc.title', $value));
        $owner->getMetadata()->add($record);
        $entityManager->persist($record);
    };

    $project = $createProject('Privates Forschungsprojekt');
    $foreignProject = $createProject('Foreign project');
    $users = [];
    foreach (['guest', 'user', 'admin', 'foreign-guest', 'foreign-user', 'foreign-admin', 'sysop'] as $username) {
        $users[$username] = $createUser($username);
        $entityManager->persist($users[$username]);
    }
    $entityManager->persist($project);
    $entityManager->persist($foreignProject);
    $entityManager->flush();
    foreach ([
        ['guest', $project, YL_Roles::GUEST],
        ['user', $project, YL_Roles::USER],
        ['admin', $project, YL_Roles::ADMIN],
        ['foreign-guest', $foreignProject, YL_Roles::GUEST],
        ['foreign-user', $foreignProject, YL_Roles::USER],
        ['foreign-admin', $foreignProject, YL_Roles::ADMIN],
    ] as [$username, $roleProject, $role]) {
        $entityManager->persist(new YLRole($users[$username], $roleProject, $role));
    }
    $entityManager->persist(new YLPreference('admin.preview.objectTitleField', 'dc.title', $project));
    $emptyProject = $createProject('Empty project');
    $entityManager->persist($emptyProject);
    $entityManager->flush();

    $objectUuid = '10000000-0000-4000-8000-000000000001';
    $firstViewUuid = '10000000-0000-4000-8000-000000000011';
    $defaultViewUuid = '10000000-0000-4000-8000-000000000012';
    $object = new YLObject($objectUuid);
    $object->setProject($project);
    $entityManager->persist($object);
    $entityManager->flush();
    $viewOne = new YLView('first.jpg', 'iiif-first', 'contract', $object, $firstViewUuid);
    $viewTwo = new YLView('default.jpg', 'iiif-default', 'contract', $object, $defaultViewUuid);
    $inscription = new YLInscription($object, '10000000-0000-4000-8000-000000000021');
    foreach ([$viewOne, $viewTwo, $inscription] as $content) {
        $content->setProject($project);
        $entityManager->persist($content);
    }
    $viewOne->setWidth(32);
    $viewOne->setHeight(16);
    $viewTwo->setWidth(24);
    $viewTwo->setHeight(12);
    $entityManager->flush();
    $object->addView($viewOne);
    $object->addView($inscription);
    $object->addView($viewTwo);
    $object->setSortOrder($viewTwo->getId().','.$inscription->getId().','.$viewOne->getId());
    $object->setDefaultView($viewTwo);
    $addTitle($object, 'de', '{#}literal{#}Fundstück A');
    $addTitle($object, 'en', '{#}literal{#}Find A');
    $addTitle($viewOne, 'de', 'Ansicht eins');
    $addTitle($viewTwo, 'de', 'Standardansicht');
    $entityManager->flush();

    $missingObject = new YLObject('10000000-0000-4000-8000-000000000002');
    $missingObject->setProject($project);
    $entityManager->persist($missingObject);
    $entityManager->flush();
    $missingView = new YLView('missing.jpg', 'iiif-missing', 'contract', $missingObject, '10000000-0000-4000-8000-000000000013');
    $missingView->setProject($project);
    $missingView->setWidth(20);
    $missingView->setHeight(10);
    $entityManager->persist($missingView);
    $entityManager->flush();
    $missingObject->addView($missingView);
    $missingObject->setDefaultView($missingView);

    $invalidObject = new YLObject('10000000-0000-4000-8000-000000000003');
    $invalidObject->setProject($project);
    $entityManager->persist($invalidObject);
    $entityManager->flush();
    $invalidView = new YLView('invalid.jpg', 'iiif-invalid', 'contract', $invalidObject, '10000000-0000-4000-8000-000000000014');
    $invalidView->setProject($project);
    $invalidView->setWidth(0);
    $invalidView->setHeight(10);
    $entityManager->persist($invalidView);
    $entityManager->flush();
    $invalidObject->addView($invalidView);

    $noViewObject = new YLObject('10000000-0000-4000-8000-000000000004');
    $noViewObject->setProject($project);
    $entityManager->persist($noViewObject);

    $duplicateUuid = '10000000-0000-4000-8000-000000000099';
    foreach (range(1, 2) as $_) {
        $duplicate = new YLObject($duplicateUuid);
        $duplicate->setProject($project);
        $entityManager->persist($duplicate);
    }
    $trash = new YLGroup(GroupTypes::HIGROUP_TRASH, false, '10000000-0000-4000-8000-000000000090');
    $trash->setProject($project);
    $trashedObject = new YLObject('10000000-0000-4000-8000-000000000091');
    $trashedObject->setProject($project);
    $entityManager->persist($trash);
    $entityManager->persist($trashedObject);
    $entityManager->flush();
    $trash->addContent($trashedObject);
    $entityManager->flush();

    $trashedView = new YLView('trashed.jpg', 'iiif-trashed', 'contract', $trashedObject, '10000000-0000-4000-8000-000000000092');
    $trashedView->setProject($project);
    $trashedView->setWidth(8);
    $trashedView->setHeight(8);
    $entityManager->persist($trashedView);

    $foreignObject = new YLObject('40000000-0000-4000-8000-000000000001');
    $foreignObject->setProject($foreignProject);
    $entityManager->persist($foreignObject);

    $wrongTypeObject = new YLObject('50000000-0000-4000-8000-000000000001');
    $wrongTypeObject->setProject($project);
    $entityManager->persist($wrongTypeObject);

    $duplicateViewObjects = [];
    foreach (range(1, 2) as $number) {
        $duplicateViewObject = new YLObject(sprintf('60000000-0000-4000-8000-%012d', $number));
        $duplicateViewObject->setProject($project);
        $entityManager->persist($duplicateViewObject);
        $duplicateViewObjects[] = $duplicateViewObject;
    }
    $entityManager->flush();

    $trashedObject->addView($trashedView);
    $trashedObject->setDefaultView($trashedView);
    $crossProjectView = new YLView('cross.jpg', 'iiif-cross', 'contract', $foreignObject, '40000000-0000-4000-8000-000000000011');
    $crossProjectView->setProject($project);
    $crossProjectView->setWidth(8);
    $crossProjectView->setHeight(8);
    $wrongTypeView = new YLView('wrong.jpg', 'iiif-wrong-type', 'contract', $wrongTypeObject, '50000000-0000-4000-8000-000000000011');
    $wrongTypeView->setProject($project);
    $wrongTypeView->setWidth(8);
    $wrongTypeView->setHeight(8);
    $duplicateViewUuid = '60000000-0000-4000-8000-000000000011';
    $duplicateViews = [];
    foreach ($duplicateViewObjects as $number => $duplicateViewObject) {
        $duplicateView = new YLView('duplicate-'.$number.'.jpg', 'iiif-duplicate-'.$number, 'contract', $duplicateViewObject, $duplicateViewUuid);
        $duplicateView->setProject($project);
        $duplicateView->setWidth(8);
        $duplicateView->setHeight(8);
        $entityManager->persist($duplicateView);
        $duplicateViews[] = $duplicateView;
    }
    $entityManager->persist($crossProjectView);
    $entityManager->persist($wrongTypeView);
    $entityManager->flush();
    $wrongTypeObject->addView($wrongTypeView);
    foreach ($duplicateViews as $number => $duplicateView) {
        $duplicateViewObjects[$number]->addView($duplicateView);
    }
    $entityManager->flush();

    $inscriptionDefaultObject = new YLObject('70000000-0000-4000-8000-000000000001');
    $inscriptionDefaultObject->setProject($project);
    $foreignChildObject = new YLObject('70000000-0000-4000-8000-000000000002');
    $foreignChildObject->setProject($project);
    $entityManager->persist($inscriptionDefaultObject);
    $entityManager->persist($foreignChildObject);
    $entityManager->flush();
    $inscriptionDefaultView = new YLView('inscription-default.jpg', 'iiif-inscription-default', 'contract', $inscriptionDefaultObject, '70000000-0000-4000-8000-000000000011');
    $inscriptionDefaultView->setProject($project);
    $inscriptionDefaultView->setWidth(8);
    $inscriptionDefaultView->setHeight(8);
    $defaultInscription = new YLInscription($inscriptionDefaultObject, '70000000-0000-4000-8000-000000000012');
    $defaultInscription->setProject($project);
    $foreignChildView = new YLView('foreign-child.jpg', 'iiif-foreign-child', 'contract', $foreignChildObject, '70000000-0000-4000-8000-000000000013');
    $foreignChildView->setProject($foreignProject);
    $foreignChildView->setWidth(8);
    $foreignChildView->setHeight(8);
    foreach ([$inscriptionDefaultView, $defaultInscription, $foreignChildView] as $content) {
        $entityManager->persist($content);
    }
    $entityManager->flush();
    $inscriptionDefaultObject->addView($inscriptionDefaultView);
    $inscriptionDefaultObject->addView($defaultInscription);
    $inscriptionDefaultObject->setDefaultView($defaultInscription);
    $foreignChildObject->addView($foreignChildView);
    $foreignChildObject->setDefaultView($foreignChildView);
    $entityManager->flush();

    // A moderate project fixture proves completeness and constant query count
    // without hydrating the research graph into Doctrine's UnitOfWork.
    $bulk = [];
    for ($index = 1; $index <= 80; ++$index) {
        $bulkObject = new YLObject(sprintf('20000000-0000-4000-8000-%012d', $index));
        $bulkObject->setProject($project);
        $entityManager->persist($bulkObject);
        $bulk[] = $bulkObject;
    }
    $entityManager->flush();
    $bulkViews = [];
    foreach ($bulk as $index => $bulkObject) {
        $number = $index + 1;
        $bulkView = new YLView(
            'bulk-'.$number.'.jpg',
            'iiif-bulk-'.$number,
            'contract',
            $bulkObject,
            sprintf('30000000-0000-4000-8000-%012d', $number),
        );
        $bulkView->setProject($project);
        $bulkView->setWidth(8);
        $bulkView->setHeight(8);
        $entityManager->persist($bulkView);
        $bulkViews[] = [$bulkObject, $bulkView];
    }
    $entityManager->flush();
    foreach ($bulkViews as [$bulkObject, $bulkView]) {
        $bulkObject->addView($bulkView);
    }
    $importGroup = new YLGroup(GroupTypes::HIGROUP_IMPORT, true, '80000000-0000-4000-8000-000000000001');
    $importGroup->setProject($project);
    $entityManager->persist($importGroup);
    $entityManager->flush();
    $importGroup->addContent($bulk[0]);
    $entityManager->flush();

    $writeJpeg = static function (YLView $view, array $rgb): string {
        $path = YendaStorageManager::getHiRes($view);
        if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0755, true) && !is_dir(dirname($path))) {
            throw new RuntimeException('Unable to create IIIF media directory.');
        }
        $image = imagecreatetruecolor($view->getWidth(), $view->getHeight());
        $color = imagecolorallocate($image, $rgb[0], $rgb[1], $rgb[2]);
        imagefill($image, 0, 0, $color);
        imagejpeg($image, $path, 90);
        $bytes = file_get_contents($path);
        if (!is_string($bytes)) {
            throw new RuntimeException('Unable to read IIIF media fixture.');
        }

        return $bytes;
    };
    $firstBytes = $writeJpeg($viewOne, [40, 100, 180]);
    $defaultBytes = $writeJpeg($viewTwo, [180, 100, 40]);
    foreach ($bulkViews as [, $bulkView]) {
        $writeJpeg($bulkView, [70, 130, 90]);
    }
    $writeJpeg($trashedView, [20, 20, 20]);
    $writeJpeg($crossProjectView, [200, 20, 20]);
    foreach ($duplicateViews as $duplicateView) {
        $writeJpeg($duplicateView, [20, 200, 20]);
    }
    $writeJpeg($inscriptionDefaultView, [80, 80, 160]);
    $writeJpeg($foreignChildView, [160, 20, 160]);
    $wrongTypePath = YendaStorageManager::getHiRes($wrongTypeView);
    if (!is_dir(dirname($wrongTypePath)) && !mkdir(dirname($wrongTypePath), 0755, true) && !is_dir(dirname($wrongTypePath))) {
        throw new RuntimeException('Unable to create wrong-type fixture directory.');
    }
    file_put_contents($wrongTypePath, 'not-a-jpeg');

    $projectId = $project->getId();
    $foreignProjectId = $foreignProject->getId();
    $entityManager->clear();
    $fingerprint = static function () use ($entityManager, $testRoot): array {
        $connection = $entityManager->getConnection();
        $tables = ['ylproject', 'ylprojectmetadata', 'yllanguage', 'ylbase', 'ylobject', 'ylobjectcontent', 'ylview', 'ylflexmetadatarecord', 'keyvaluepair', 'ylgroup_ylbase', 'ylrole', 'ylpreference'];
        $rows = [];
        foreach ($tables as $table) {
            $rows[$table] = $connection->fetchAllAssociative('SELECT * FROM '.$table.' ORDER BY 1');
        }
        $database = hash('sha256', json_encode($rows, JSON_THROW_ON_ERROR));
        $media = [];
        $iterator = is_dir($testRoot.'/storage') ? new RecursiveIteratorIterator(new RecursiveDirectoryIterator($testRoot.'/storage')) : [];
        foreach ($iterator as $file) {
            if ($file instanceof SplFileInfo && $file->isFile()) {
                $media[$file->getPathname()] = hash_file('sha256', $file->getPathname());
            }
        }
        ksort($media);

        return compact('database', 'media');
    };
    $before = $fingerprint();

    $remoteAddress = '2001:db8:'.bin2hex(random_bytes(2)).':'.bin2hex(random_bytes(2)).':11';
    $request = static function (
        string $path,
        ?string $username = null,
        array $headers = [],
        ?string $cookieHeader = null,
        string $method = 'GET',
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
        if ($response instanceof BinaryFileResponse && $response->isSuccessful()) {
            ob_start();
            $response->sendContent();
            $responseBody = ob_get_clean();
        } else {
            $responseBody = $response->getContent();
        }
        $responseBody = is_string($responseBody) ? $responseBody : '';
        $json = null;
        if ($responseBody !== '' && str_contains((string) $response->headers->get('Content-Type'), 'json')) {
            $json = json_decode($responseBody, true, 512, JSON_THROW_ON_ERROR);
        }
        $cookie = null;
        foreach ($response->headers->getCookies() as $candidate) {
            $cookie = $candidate->getName().'='.rawurlencode((string) $candidate->getValue());
        }
        $result = [
            'status' => $response->getStatusCode(),
            'body' => $responseBody,
            'json' => $json,
            'cookie' => $cookie,
            'contentType' => $response->headers->get('Content-Type'),
            'cacheControl' => $response->headers->get('Cache-Control'),
            'vary' => $response->headers->get('Vary'),
            'cors' => $response->headers->get('Access-Control-Allow-Origin'),
            'wwwAuthenticate' => $response->headers->get('WWW-Authenticate'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $collectionPath = '/api/iiif/3/live/project/'.$projectId.'/collection';
    $anonymous = $request($collectionPath, null, ['Accept' => 'application/json']);
    $authorization = [];
    foreach (['guest', 'user', 'admin', 'sysop'] as $username) {
        $authorization[$username] = $request($collectionPath, $username);
    }
    foreach (['foreign-guest', 'foreign-user', 'foreign-admin'] as $username) {
        $authorization[$username] = $request($collectionPath, $username);
    }
    $authorization['unknownProject'] = $request('/api/iiif/3/live/project/999999/collection', 'sysop');

    memory_reset_peak_usage();
    $memoryStart = memory_get_usage(true);
    $collection = $request($collectionPath, 'guest', ['Accept' => 'application/ld+json']);
    $memoryPeakDelta = memory_get_peak_usage(true) - $memoryStart;
    $readModel = $container->get('test.service_container')->get(IiifLiveReadModel::class);
    $collectionQueryCount = $readModel->lastQueryCount();
    $unitOfWorkSize = $entityManager->getUnitOfWork()->size();

    $manifestPath = '/api/iiif/3/live/project/'.$projectId.'/object/'.$objectUuid.'/manifest';
    $manifest = $request($manifestPath, 'guest');
    $manifestQueryCount = $readModel->lastQueryCount();
    $singleViewManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/20000000-0000-4000-8000-000000000001/manifest', 'guest');
    $inscriptionDefaultManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$inscriptionDefaultObject->getUUID().'/manifest', 'guest');
    $foreignChildManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$foreignChildObject->getUUID().'/manifest', 'guest');
    $canvasPath = '/api/iiif/3/live/project/'.$projectId.'/view/'.$defaultViewUuid.'/canvas';
    $canvas = $request($canvasPath, 'guest');
    $canvasQueryCount = $readModel->lastQueryCount();
    $painting = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$defaultViewUuid.'/annotation-page/painting', 'guest');
    $image = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$defaultViewUuid.'/image/full.jpg', 'guest');
    $acceptJson = $request($collectionPath, 'guest', ['Accept' => 'application/json']);
    $notAcceptable = $request($collectionPath, 'guest', ['Accept' => 'text/html']);
    $missingManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$missingObject->getUUID().'/manifest', 'guest');
    $invalidManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$invalidObject->getUUID().'/manifest', 'guest');
    $noViewManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$noViewObject->getUUID().'/manifest', 'guest');
    $missingCanvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$missingView->getUUID().'/canvas', 'guest');
    $unknown = $request('/api/iiif/3/live/project/'.$projectId.'/object/ffffffff-ffff-4fff-8fff-ffffffffffff/manifest', 'guest');
    $duplicate = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$duplicateUuid.'/manifest', 'guest');
    $trashedManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$trashedObject->getUUID().'/manifest', 'guest');
    $trashedCanvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$trashedView->getUUID().'/canvas', 'guest');
    $crossProjectCanvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$crossProjectView->getUUID().'/canvas', 'guest');
    $wrongTypeManifest = $request('/api/iiif/3/live/project/'.$projectId.'/object/'.$wrongTypeObject->getUUID().'/manifest', 'guest');
    $wrongTypeCanvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$wrongTypeView->getUUID().'/canvas', 'guest');
    $duplicateViewCanvas = $request('/api/iiif/3/live/project/'.$projectId.'/view/'.$duplicateViewUuid.'/canvas', 'guest');
    $invalidObjectUuid = $request('/api/iiif/3/live/project/'.$projectId.'/object/not-a-uuid/manifest', 'guest');
    $unsupportedMethod = $request($collectionPath, 'guest', [], null, 'POST');
    $emptyCollection = $request('/api/iiif/3/live/project/'.$emptyProject->getId().'/collection', 'sysop');

    $bootstrap = $request('/api/browser/session');
    $bootstrapCsrf = $bootstrap['json']['csrfToken'] ?? '';
    $login = $request(
        '/api/browser/session',
        null,
        ['X-Yenda-CSRF-Token' => $bootstrapCsrf],
        $bootstrap['cookie'],
        'POST',
        json_encode(['username' => 'guest', 'password' => 'guest-secret'], JSON_THROW_ON_ERROR),
    );
    $browserSession = $request($collectionPath, null, [], $login['cookie']);
    $browserSessionWithStaleBasic = $request(
        $collectionPath,
        null,
        ['Authorization' => 'Basic '.base64_encode('guest:stale-password')],
        $login['cookie'],
    );
    $logout = $request(
        '/api/browser/session',
        null,
        ['X-Yenda-CSRF-Token' => (string) ($login['json']['csrfToken'] ?? '')],
        $login['cookie'],
        'DELETE',
    );
    $revokedSession = $request($collectionPath, null, ['Sec-Fetch-Mode' => 'cors'], $login['cookie']);
    $after = $fingerprint();

    echo json_encode([
        'ids' => compact('projectId', 'foreignProjectId', 'objectUuid', 'firstViewUuid', 'defaultViewUuid'),
        'anonymous' => $anonymous,
        'authorization' => array_map(static fn (array $response): int => $response['status'], $authorization),
        'collection' => $collection,
        'manifest' => $manifest,
        'manifestVariants' => [
            'singleView' => $singleViewManifest['json'],
            'inscriptionDefault' => $inscriptionDefaultManifest['json'],
            'foreignChildStatus' => $foreignChildManifest['status'],
        ],
        'canvas' => $canvas,
        'painting' => $painting,
        'image' => [
            'status' => $image['status'],
            'contentType' => $image['contentType'],
            'cacheControl' => $image['cacheControl'],
            'vary' => $image['vary'],
            'sha256' => hash('sha256', $image['body']),
            'expectedSha256' => hash('sha256', $defaultBytes),
        ],
        'http' => [
            'jsonContentType' => $acceptJson['contentType'],
            'notAcceptable' => $notAcceptable['status'],
            'cors' => $collection['cors'],
        ],
        'failurePaths' => [
            'missingManifest' => $missingManifest['status'],
            'invalidManifest' => $invalidManifest['status'],
            'noViewManifest' => $noViewManifest['status'],
            'missingCanvas' => $missingCanvas['status'],
            'unknown' => $unknown['status'],
            'duplicate' => $duplicate['status'],
            'trashedManifest' => $trashedManifest['status'],
            'trashedCanvas' => $trashedCanvas['status'],
            'crossProjectCanvas' => $crossProjectCanvas['status'],
            'wrongTypeManifest' => $wrongTypeManifest['status'],
            'wrongTypeCanvas' => $wrongTypeCanvas['status'],
            'duplicateViewCanvas' => $duplicateViewCanvas['status'],
            'invalidObjectUuid' => $invalidObjectUuid['status'],
            'unsupportedMethod' => $unsupportedMethod['status'],
        ],
        'emptyCollectionItems' => count($emptyCollection['json']['items'] ?? []),
        'importOnlyManifestId' => 'http://127.0.0.1:8099/api/iiif/3/live/project/'.$projectId.'/object/20000000-0000-4000-8000-000000000001/manifest',
        'browserSession' => [
            'active' => $browserSession['status'],
            'staleBasicIgnored' => $browserSessionWithStaleBasic['status'],
            'logout' => $logout['status'],
            'revoked' => $revokedSession['status'],
            'revokedChallenge' => $revokedSession['wwwAuthenticate'],
        ],
        'performance' => compact('collectionQueryCount', 'manifestQueryCount', 'canvasQueryCount', 'memoryPeakDelta', 'unitOfWorkSize'),
        'unchanged' => $before === $after,
        'expectedCollectionItems' => 82,
        'firstImageSha256' => hash('sha256', $firstBytes),
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
