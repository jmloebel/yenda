<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-petal-media-roundtrip-'.bin2hex(random_bytes(6));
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

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Repository\YendaStorageManager;
use App\Service\OperationalIncidentStore;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\File\UploadedFile;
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
    $services = $kernel->getContainer()->get('test.service_container');
    $services->set(OperationalIncidentStore::class, new OperationalIncidentStore($testRoot.'/incidents'));
    $entityManager = $kernel->getContainer()->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }

    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

    $createProject = static function (string $title): YLProject {
        $project = new YLProject();
        $project->setQuota(10 * 1024 * 1024);
        $language = new YLLanguage('de');
        $language->setProject($project);
        $project->getLanguages()->add($language);
        $project->setDefaultLanguage($language);
        $project->getMetadata()->add(new YLProjectMetadata('de', $title, $project));

        return $project;
    };

    $editor = new YLUser('Petal', 'Tester', 'petal@example.test', 'petal', 'petal-secret');
    $sourceProject = $createProject('PeTAL source');
    $targetProject = $createProject('PeTAL target');
    foreach ([$editor, $sourceProject, $targetProject] as $entity) {
        $entityManager->persist($entity);
    }
    $entityManager->flush();

    $entityManager->persist(new YLRole($editor, $sourceProject, YL_Roles::USER));
    $entityManager->persist(new YLRole($editor, $targetProject, YL_Roles::USER));
    $targetImport = new YLGroup(GroupTypes::HIGROUP_IMPORT, false);
    $targetImport->setProject($targetProject);
    $targetTrash = new YLGroup(GroupTypes::HIGROUP_TRASH, false);
    $targetTrash->setProject($targetProject);
    $sourceObject = new YLObject('51000000-0000-4000-8000-000000000001');
    $sourceObject->setProject($sourceProject);
    $targetObject = new YLObject('52000000-0000-4000-8000-000000000001');
    $targetObject->setProject($targetProject);
    $failedImportObject = new YLObject('52000000-0000-4000-8000-000000000002');
    $failedImportObject->setProject($targetProject);
    $entityManager->persist($targetImport);
    $entityManager->persist($targetTrash);
    $entityManager->persist($sourceObject);
    $entityManager->persist($targetObject);
    $entityManager->persist($failedImportObject);
    $entityManager->flush();
    $targetImport->addContent($failedImportObject);
    $entityManager->persist($targetImport);
    $entityManager->flush();

    $ids = [
        'sourceProject' => $sourceProject->getId(),
        'targetProject' => $targetProject->getId(),
        'sourceObject' => $sourceObject->getId(),
        'targetObject' => $targetObject->getId(),
        'failedImportObject' => $failedImportObject->getId(),
        'targetImport' => $targetImport->getId(),
    ];
    $entityManager->clear();

    $fixturePath = $testRoot.'/representative-artifact.png';
    if (!is_dir(dirname($fixturePath)) && !mkdir(dirname($fixturePath), 0755, true) && !is_dir(dirname($fixturePath))) {
        throw new RuntimeException('Unable to create media fixture directory.');
    }
    $image = imagecreatetruecolor(96, 64);
    if (!$image instanceof GdImage) {
        throw new RuntimeException('Unable to create representative media fixture.');
    }
    $background = imagecolorallocate($image, 152, 104, 62);
    $accent = imagecolorallocate($image, 28, 58, 83);
    imagefill($image, 0, 0, $background);
    imagerectangle($image, 4, 4, 91, 59, $accent);
    imageline($image, 8, 52, 86, 12, $accent);
    if (!imagepng($image, $fixturePath, 6)) {
        throw new RuntimeException('Unable to write representative media fixture.');
    }
    $fixtureBytes = file_get_contents($fixturePath);
    if (!is_string($fixtureBytes) || $fixtureBytes === '') {
        throw new RuntimeException('Unable to read representative media fixture.');
    }
    $fixtureHash = hash('sha256', $fixtureBytes);

    $upload = static function (string $bytes, string $filename) use ($testRoot): UploadedFile {
        $path = tempnam($testRoot, 'upload-');
        if (!is_string($path) || file_put_contents($path, $bytes) !== strlen($bytes)) {
            throw new RuntimeException('Unable to create upload fixture.');
        }

        return new UploadedFile($path, $filename, null, UPLOAD_ERR_OK, true);
    };

    $remoteAddress = '2001:db8:'.bin2hex(random_bytes(2)).':'.bin2hex(random_bytes(2)).':12';
    $request = static function (
        string $method,
        string $path,
        ?string $body = null,
        ?UploadedFile $file = null,
        array $parameters = [],
    ) use ($kernel, $remoteAddress): array {
        $server = [
            'REMOTE_ADDR' => $remoteAddress,
            'HTTPS' => 'on',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('petal:petal-secret'),
        ];
        if ($file === null) {
            $server['CONTENT_TYPE'] = 'application/json';
        }
        $httpRequest = Request::create(
            'https://app.example.org'.$path,
            $method,
            $parameters,
            files: $file instanceof UploadedFile ? ['file' => $file] : [],
            server: $server,
            content: $body,
        );
        $response = $kernel->handle($httpRequest);
        if ($response instanceof BinaryFileResponse && $response->isSuccessful()) {
            ob_start();
            $response->sendContent();
            $content = ob_get_clean();
        } else {
            $content = $response->getContent();
        }
        $content = is_string($content) ? $content : '';
        $decoded = null;
        if ($content !== '' && str_contains((string) $response->headers->get('Content-Type'), 'json')) {
            $decoded = json_decode($content, true, 512, JSON_THROW_ON_ERROR);
        }
        $result = [
            'status' => $response->getStatusCode(),
            'contentType' => $response->headers->get('Content-Type'),
            'body' => $content,
            'json' => $decoded,
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $viewUuid = '53000000-0000-4000-8000-000000000001';
    $invalidRepositoryUpload = $request(
        'POST',
        '/api/legacy/createView/object/'.$ids['sourceObject'].'/filename/representative-artifact.png/repository/browser-upload/uuid/53000000-0000-4000-8000-000000000099',
        file: $upload($fixtureBytes, 'representative-artifact.png'),
        parameters: ['repositoryIDString' => str_repeat('x', 256)],
    );
    $sourceUpload = $request(
        'POST',
        '/api/legacy/createView/object/'.$ids['sourceObject'].'/filename/representative-artifact.png/repository/PeTAL%20round-trip/uuid/'.$viewUuid,
        file: $upload($fixtureBytes, 'representative-artifact.png'),
    );
    $sourceViewId = is_numeric($sourceUpload['json']['id'] ?? null) ? (int) $sourceUpload['json']['id'] : 0;
    $sourceServerHash = is_string($sourceUpload['json']['hash'] ?? null) ? $sourceUpload['json']['hash'] : '';
    $sourceStoredView = $entityManager->find(YLView::class, $sourceViewId);
    if (!$sourceStoredView instanceof YLView) {
        throw new RuntimeException('Source view was not persisted by the HTTP upload.');
    }

    $buildProjectXml = static function (string $hash) use ($viewUuid): string {
        return '<?xml version="1.0" encoding="UTF-8"?>'
            .'<petal xmlns="http://hyperimage.ws/PeTAL/3.0" id="54000000-0000-4000-8000-000000000001">'
            .'<object id="55000000-0000-4000-8000-000000000001">'
            .'<view id="'.$viewUuid.'"><original filename="representative-artifact.png" hash="'.$hash.'"/>'
            .'<img width="96" height="64" src="img/'.$viewUuid.'.png" use="pict"/></view>'
            .'</object></petal>';
    };
    $assetPath = 'img/'.$viewUuid.'.png';
    $sourceProjectXml = $buildProjectXml($sourceServerHash);
    $sourceExport = $request(
        'POST',
        '/api/legacy/project/'.$ids['sourceProject'].'/petalExport',
        json_encode([
            'projectXML' => $sourceProjectXml,
            'images' => [['baseID' => $sourceViewId, 'path' => $assetPath]],
        ], JSON_THROW_ON_ERROR),
    );

    $inspectPackage = static function (string $bytes) use ($testRoot, $assetPath): array {
        $path = tempnam($testRoot, 'package-');
        if (!is_string($path) || file_put_contents($path, $bytes) !== strlen($bytes)) {
            throw new RuntimeException('Unable to materialize PeTAL package fixture.');
        }
        $zip = new ZipArchive();
        if ($zip->open($path) !== true) {
            throw new RuntimeException('Unable to open PeTAL package fixture.');
        }
        try {
            $xml = $zip->getFromName('project.xml');
            $media = $zip->getFromName($assetPath);
        } finally {
            $zip->close();
            @unlink($path);
        }

        return [
            'xml' => is_string($xml) ? $xml : '',
            'media' => is_string($media) ? $media : '',
        ];
    };

    $sourcePackage = $inspectPackage($sourceExport['body']);
    $nestedRepositoryID = '[PeTAL XML Import] img/'.$viewUuid.'.png';
    $targetUpload = $request(
        'POST',
        '/api/legacy/createView/object/'.$ids['targetObject'].'/filename/representative-artifact.png/repository/browser-upload/uuid/'.$viewUuid,
        file: $upload($sourcePackage['media'], 'representative-artifact.png'),
        parameters: ['repositoryIDString' => $nestedRepositoryID],
    );
    $targetViewId = is_numeric($targetUpload['json']['id'] ?? null) ? (int) $targetUpload['json']['id'] : 0;
    $targetServerHash = is_string($targetUpload['json']['hash'] ?? null) ? $targetUpload['json']['hash'] : '';
    $targetStoredView = $entityManager->find(YLView::class, $targetViewId);
    if (!$targetStoredView instanceof YLView) {
        throw new RuntimeException('Target view was not persisted by the HTTP import upload.');
    }
    $targetProjectXml = $buildProjectXml($targetServerHash);
    $targetExport = $request(
        'POST',
        '/api/legacy/project/'.$ids['targetProject'].'/petalExport',
        json_encode([
            'projectXML' => $targetProjectXml,
            'images' => [['baseID' => $targetViewId, 'path' => $assetPath]],
        ], JSON_THROW_ON_ERROR),
    );
    $targetPackage = $inspectPackage($targetExport['body']);

    $targetMediaDirectoriesBeforeFailure = glob($testRoot.'/storage/P'.$ids['targetProject'].'/V*', GLOB_ONLYDIR) ?: [];
    $invalidUuid = '53000000-0000-4000-8000-000000000002';
    $invalidUpload = $request(
        'POST',
        '/api/legacy/createView/object/'.$ids['failedImportObject'].'/filename/broken.jpg/repository/PeTAL%20round-trip/uuid/'.$invalidUuid.'?discardEmptyObjectOnFailure=1',
        file: $upload('not an image', 'broken.jpg'),
    );
    $entityManager->clear();
    $invalidViewCount = (int) $entityManager->createQuery(
        'SELECT COUNT(v) FROM App\\Entity\\legacy\\YLView v WHERE v.uuid = :uuid',
    )->setParameter('uuid', $invalidUuid)->getSingleScalarResult();
    $failedImportObjectCount = (int) $entityManager->getConnection()->fetchOne(
        'SELECT COUNT(*) FROM ylbase WHERE id = :id',
        ['id' => $ids['failedImportObject']],
    );
    $failedImportMembershipCount = (int) $entityManager->getConnection()->fetchOne(
        'SELECT COUNT(*) FROM ylgroup_ylbase WHERE contents_id = :id',
        ['id' => $ids['failedImportObject']],
    );
    $targetImportSortOrder = (string) $entityManager->getConnection()->fetchOne(
        'SELECT sortorder FROM ylgroup WHERE id = :id',
        ['id' => $ids['targetImport']],
    );
    $targetMediaDirectoriesAfterFailure = glob($testRoot.'/storage/P'.$ids['targetProject'].'/V*', GLOB_ONLYDIR) ?: [];

    // Some hardened FPM/default-ACL combinations create a writable but
    // unreadable owner entry. Exercise the atomic publisher under the strictest
    // possible umask without changing the rest of the HTTP test environment.
    $permissionProbeDirectory = $testRoot.'/permission-probe';
    if (!mkdir($permissionProbeDirectory, 0755) && !is_dir($permissionProbeDirectory)) {
        throw new RuntimeException('Unable to create media permission probe directory.');
    }
    $permissionProbeSource = $permissionProbeDirectory.'/source';
    $permissionProbeDestination = $permissionProbeDirectory.'/destination';
    if (file_put_contents($permissionProbeSource, 'verified media bytes') === false) {
        throw new RuntimeException('Unable to create media permission probe source.');
    }
    $publishFile = new ReflectionMethod(YendaStorageManager::class, 'publishFile');
    $storageManager = new YendaStorageManager($testRoot.'/storage');
    $previousUmask = umask(0777);
    try {
        $publishFile->invoke(
            $storageManager,
            $permissionProbeSource,
            $permissionProbeDestination,
            'permission probe',
            hash_file('sha256', $permissionProbeSource),
        );
    } finally {
        umask($previousUmask);
    }
    $permissionProbeReadable = is_readable($permissionProbeDestination)
        && file_get_contents($permissionProbeDestination) === 'verified media bytes';

    $results = [
        'source upload succeeds through the real Symfony endpoint' => $sourceUpload['status'] === 200,
        'oversized multipart repository provenance fails closed' => $invalidRepositoryUpload['status'] === 406,
        'source upload returns the server-computed SHA-256' => $sourceServerHash === $fixtureHash,
        'source database hash equals the response hash' => $sourceStoredView->getHash() === $fixtureHash,
        'source storage preserves the exact original bytes' => hash_file('sha256', YendaStorageManager::getOriginal($sourceStoredView)) === $fixtureHash,
        'small valid media produces a navigation derivative' => is_file(YendaStorageManager::getNav($sourceStoredView)),
        'first PeTAL package is a ZIP download' => $sourceExport['status'] === 200 && str_starts_with((string) $sourceExport['contentType'], 'application/zip'),
        'first PeTAL package preserves project.xml' => $sourcePackage['xml'] === $sourceProjectXml,
        'first PeTAL package preserves exact media bytes' => hash('sha256', $sourcePackage['media']) === $fixtureHash,
        'target import upload succeeds through the real Symfony endpoint' => $targetUpload['status'] === 200,
        'target import recomputes the same SHA-256 server-side' => $targetServerHash === $fixtureHash,
        'target database hash equals the recomputed response hash' => $targetStoredView->getHash() === $fixtureHash,
        'target database preserves nested PeTAL repository provenance' => $targetStoredView->getRepositoryID() === $nestedRepositoryID,
        'target storage preserves the exact imported original bytes' => hash_file('sha256', YendaStorageManager::getOriginal($targetStoredView)) === $fixtureHash,
        'second PeTAL package is a ZIP download' => $targetExport['status'] === 200 && str_starts_with((string) $targetExport['contentType'], 'application/zip'),
        'second PeTAL export preserves the same project XML' => $targetPackage['xml'] === $sourcePackage['xml'],
        'second PeTAL export preserves the same media bytes' => hash('sha256', $targetPackage['media']) === $fixtureHash,
        'failed media storage returns an error' => $invalidUpload['status'] === 500,
        'failed media storage rolls back the database view' => $invalidViewCount === 0,
        'failed media storage removes partial view directories' => count($targetMediaDirectoriesAfterFailure) === count($targetMediaDirectoriesBeforeFailure),
        'failed direct import discards its empty object wrapper' => $failedImportObjectCount === 0,
        'failed direct import removes its group membership' => $failedImportMembershipCount === 0,
        'failed direct import repairs the import sort order' => $targetImportSortOrder === '',
        'restrictive umask cannot make published media unreadable to its owner' => $permissionProbeReadable,
    ];

    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE).PHP_EOL;
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
