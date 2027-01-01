<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-media-delivery-contract-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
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
    $entityManager = $kernel->getContainer()->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }

    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

    $createUser = static fn (string $username, string $password): YLUser => new YLUser(
        ucfirst($username),
        'Researcher',
        $username.'@example.test',
        $username,
        $password,
    );
    $createProject = static function (string $title): YLProject {
        $project = new YLProject();
        $project->setQuota(1048576);
        $language = new YLLanguage('de');
        $language->setProject($project);
        $project->getLanguages()->add($language);
        $project->setDefaultLanguage($language);
        $project->getMetadata()->add(new YLProjectMetadata('de', $title, $project));

        return $project;
    };

    $guest = $createUser('guest', 'guest-secret');
    $outsider = $createUser('outsider', 'outsider-secret');
    $project = $createProject('Media Contract Project');
    $otherProject = $createProject('Other Media Project');
    foreach ([$guest, $outsider, $project, $otherProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    $entityManager->persist(new YLRole($guest, $project, YL_Roles::GUEST));
    $entityManager->persist(new YLRole($outsider, $otherProject, YL_Roles::ADMIN));
    $publicationToken = new YLPreference('admin.publication.token', 'media-token', $project);
    $projectVersion = new YLPreference('system.project.version', '4.2', $project);
    $entityManager->persist($publicationToken);
    $entityManager->persist($projectVersion);

    $object = new YLObject('10000000-0000-4000-8000-000000000001');
    $missingObject = new YLObject('10000000-0000-4000-8000-000000000002');
    $mislinkedObject = new YLObject('10000000-0000-4000-8000-000000000003');
    foreach ([$object, $missingObject, $mislinkedObject] as $item) {
        $item->setProject($project);
        $entityManager->persist($item);
    }
    $text = new YLText('10000000-0000-4000-8000-000000000004');
    $text->setProject($project);
    $entityManager->persist($text);
    $foreignLinkTarget = new YLText('20000000-0000-4000-8000-000000000004');
    $foreignLinkTarget->setProject($otherProject);
    $entityManager->persist($foreignLinkTarget);
    $entityManager->flush();

    $view = new YLView(
        'artifact.jpg',
        'media-contract',
        'contract',
        $object,
        '10000000-0000-4000-8000-000000000011',
    );
    $view->setProject($project);
    $view->setWidth(320);
    $view->setHeight(160);
    $missingView = new YLView(
        'missing.jpg',
        'missing-media',
        'contract',
        $missingObject,
        '10000000-0000-4000-8000-000000000012',
    );
    $missingView->setProject($project);
    $missingView->setWidth(320);
    $missingView->setHeight(160);
    // This deliberately malformed legacy row proves that resolving an image
    // through a project-one object can never disclose project-two media.
    $mislinkedView = new YLView(
        'mislinked.jpg',
        'mislinked-media',
        'contract',
        $mislinkedObject,
        '20000000-0000-4000-8000-000000000011',
    );
    $mislinkedView->setProject($otherProject);
    $mislinkedView->setWidth(320);
    $mislinkedView->setHeight(160);
    foreach ([$view, $missingView, $mislinkedView] as $item) {
        $entityManager->persist($item);
    }
    $entityManager->flush();

    $object->addView($view);
    $object->setDefaultView($view);
    $missingObject->addView($missingView);
    $missingObject->setDefaultView($missingView);
    $mislinkedObject->addView($mislinkedView);
    $mislinkedObject->setDefaultView($mislinkedView);
    $entityManager->flush();

    $ids = [
        'project' => $project->getId(),
        'otherProject' => $otherProject->getId(),
        'object' => $object->getId(),
        'view' => $view->getId(),
        'missingObject' => $missingObject->getId(),
        'missingView' => $missingView->getId(),
        'mislinkedObject' => $mislinkedObject->getId(),
        'mislinkedView' => $mislinkedView->getId(),
        'text' => $text->getId(),
        'foreignLinkTarget' => $foreignLinkTarget->getId(),
    ];

    $entityManager->clear();
    $storedView = $entityManager->find(YLView::class, $ids['view']);
    if (!$storedView instanceof YLView) {
        throw new RuntimeException('Media fixture view unavailable.');
    }
    $layer = new YLLayer(
        $storedView,
        230,
        45,
        60,
        0.65,
        '10000000-0000-4000-8000-000000000021',
        'P;0.1#0.1;0.8#0.1;0.8#0.8;0.1#0.8',
    );
    $layer->setProject($storedView->getProject());
    $storedForeignLinkTarget = $entityManager->find(YLText::class, $ids['foreignLinkTarget']);
    if (!$storedForeignLinkTarget instanceof YLText) {
        throw new RuntimeException('Foreign link-target fixture unavailable.');
    }
    $layer->setLink($storedForeignLinkTarget);
    $entityManager->persist($layer);
    $storedOtherProject = $entityManager->find(YLProject::class, $ids['otherProject']);
    if (!$storedOtherProject instanceof YLProject) {
        throw new RuntimeException('Other-project fixture unavailable.');
    }
    $foreignLayer = new YLLayer(
        $storedView,
        1,
        2,
        3,
        0.25,
        '20000000-0000-4000-8000-000000000021',
        'P;0#0;1#0;1#1',
    );
    $foreignLayer->setProject($storedOtherProject);
    $entityManager->persist($foreignLayer);
    $storedMissingView = $entityManager->find(YLView::class, $ids['missingView']);
    if (!$storedMissingView instanceof YLView) {
        throw new RuntimeException('Missing-media fixture view unavailable.');
    }
    $missingLayer = new YLLayer(
        $storedMissingView,
        20,
        30,
        40,
        0.5,
        '10000000-0000-4000-8000-000000000022',
        '',
    );
    $missingLayer->setProject($storedMissingView->getProject());
    $entityManager->persist($missingLayer);
    $entityManager->flush();
    $ids['layer'] = $layer->getId();
    $ids['foreignLayer'] = $foreignLayer->getId();
    $ids['missingLayer'] = $missingLayer->getId();

    $writeJpeg = static function (string $path, int $width, int $height, array $rgb): string {
        if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0755, true) && !is_dir(dirname($path))) {
            throw new RuntimeException('Unable to create media fixture directory.');
        }
        $image = imagecreatetruecolor($width, $height);
        if (!$image instanceof GdImage) {
            throw new RuntimeException('Unable to create media fixture image.');
        }
        $background = imagecolorallocate($image, $rgb[0], $rgb[1], $rgb[2]);
        imagefill($image, 0, 0, $background);
        $accent = imagecolorallocate($image, 255 - $rgb[0], 255 - $rgb[1], 255 - $rgb[2]);
        imagerectangle($image, 2, 2, $width - 3, $height - 3, $accent);
        if (!imagejpeg($image, $path, 92)) {
            throw new RuntimeException('Unable to write media fixture image.');
        }
        $bytes = file_get_contents($path);
        if (!is_string($bytes)) {
            throw new RuntimeException('Unable to read media fixture image.');
        }

        return $bytes;
    };

    $fixtureBytes = [
        'thumbnail' => $writeJpeg(YendaStorageManager::getThumbnail($storedView), 128, 64, [160, 80, 40]),
        'preview' => $writeJpeg(YendaStorageManager::getPreview($storedView), 200, 100, [60, 120, 180]),
        'full' => $writeJpeg(YendaStorageManager::getHiRes($storedView), 320, 160, [40, 150, 90]),
        'original' => $writeJpeg(YendaStorageManager::getOriginal($storedView), 640, 320, [125, 70, 170]),
        'nav' => $writeJpeg(YendaStorageManager::getNav($storedView), 256, 128, [180, 150, 45]),
    ];
    $storedMislinkedView = $entityManager->find(YLView::class, $ids['mislinkedView']);
    if (!$storedMislinkedView instanceof YLView) {
        throw new RuntimeException('Mislinked media fixture view unavailable.');
    }
    $writeJpeg(YendaStorageManager::getPreview($storedMislinkedView), 200, 100, [250, 10, 10]);
    $entityManager->clear();

    $remoteAddress = '2001:db8:'.bin2hex(random_bytes(2)).':'.bin2hex(random_bytes(2)).':5';
    $request = static function (
        string $path,
        ?string $username = null,
        ?string $password = null,
    ) use ($kernel, $remoteAddress): array {
        $server = [
            'REMOTE_ADDR' => $remoteAddress,
            'HTTPS' => 'on',
        ];
        if ($username !== null && $password !== null) {
            $server['HTTP_AUTHORIZATION'] = 'Basic '.base64_encode($username.':'.$password);
        }
        $httpRequest = Request::create('https://app.example.org'.$path, 'GET', server: $server);
        $response = $kernel->handle($httpRequest);
        if ($response instanceof BinaryFileResponse && $response->isSuccessful()) {
            ob_start();
            $response->sendContent();
            $body = ob_get_clean();
        } else {
            $body = $response->getContent();
        }
        $body = is_string($body) ? $body : '';
        $imageInfo = $body === '' ? false : @getimagesizefromstring($body);
        $contentType = $response->headers->get('Content-Type');
        $json = null;
        if ($body !== '' && is_string($contentType) && str_starts_with($contentType, 'application/json')) {
            $json = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
        }
        $result = [
            'status' => $response->getStatusCode(),
            'contentType' => $contentType,
            'cacheControl' => $response->headers->get('Cache-Control'),
            'length' => strlen($body),
            'sha256' => $body === '' ? null : hash('sha256', $body),
            'dimensions' => is_array($imageInfo) ? [$imageInfo[0], $imageInfo[1]] : null,
            'json' => $json,
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $responses = [
        'thumbnail' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_THUMBNAIL', 'guest', 'guest-secret'),
        'preview' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_PREVIEW', 'guest', 'guest-secret'),
        'full' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_FULL', 'guest', 'guest-secret'),
        'original' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_ORIGINAL', 'guest', 'guest-secret'),
        'nav' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_NAV', 'guest', 'guest-secret'),
        'objectFallback' => $request('/api/legacy/getImage/'.$ids['object'].'/HI_PREVIEW', 'guest', 'guest-secret'),
        'layerParent' => $request('/api/legacy/getImage/'.$ids['layer'].'/HI_FULL', 'guest', 'guest-secret'),
        'layerThumbnail' => $request('/api/legacy/getImage/'.$ids['layer'].'/HI_THUMBNAIL', 'guest', 'guest-secret'),
        'scaled' => $request('/api/legacy/getScaledImage/'.$ids['view'].'/0.5', 'guest', 'guest-secret'),
        'missingDerivative' => $request('/api/legacy/getImage/'.$ids['missingView'].'/HI_PREVIEW', 'guest', 'guest-secret'),
        'missingLayerThumbnail' => $request('/api/legacy/getImage/'.$ids['missingLayer'].'/HI_THUMBNAIL', 'guest', 'guest-secret'),
        'missingScaledSource' => $request('/api/legacy/getScaledImage/'.$ids['missingView'].'/0.5', 'guest', 'guest-secret'),
        'nonVisualBase' => $request('/api/legacy/getImage/'.$ids['text'].'/HI_PREVIEW', 'guest', 'guest-secret'),
        'mislinkedObject' => $request('/api/legacy/getImage/'.$ids['mislinkedObject'].'/HI_PREVIEW', 'guest', 'guest-secret'),
        'crossProject' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_PREVIEW', 'outsider', 'outsider-secret'),
        'missingCredentials' => $request('/api/legacy/getImage/'.$ids['view'].'/HI_PREVIEW'),
        'publication' => $request(
            '/api/legacy/publication/'.$ids['project'].'/img/'.$storedView->getUUID().'.jpg?token=media-token',
        ),
        'publicationMissing' => $request(
            '/api/legacy/publication/'.$ids['project'].'/img/10000000-0000-4000-8000-000000000012_prev.jpg?token=media-token',
        ),
        'publicationMislinked' => $request(
            '/api/legacy/publication/'.$ids['project'].'/img/10000000-0000-4000-8000-000000000003_prev.jpg?token=media-token',
        ),
        'publicationWrongToken' => $request(
            '/api/legacy/publication/'.$ids['project'].'/img/'.$storedView->getUUID().'.jpg?token=wrong',
        ),
        'publicationSettings' => $request(
            '/api/legacy/publication/'.$ids['project'].'/yendapub.settings.json',
        ),
        'publicationData' => $request(
            '/api/legacy/publication/'.$ids['project'].'/projectdata.json?token=media-token',
        ),
    ];

    echo json_encode([
        'ids' => $ids,
        'expectedHashes' => array_map(static fn (string $bytes): string => hash('sha256', $bytes), $fixtureBytes),
        'responses' => $responses,
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
