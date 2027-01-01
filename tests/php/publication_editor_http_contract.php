<?php

declare(strict_types=1);

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'publication-editor-http-contract',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-publication-editor-http-'.bin2hex(random_bytes(8)),
    'YENDA_CANONICAL_ORIGIN' => 'https://app.example.org',
	'YENDA_PUBLICATION_ENABLED' => '1',
	'YENDA_PUBLIC_IIIF_ENABLED' => '0',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\PublicationDraftRegistrySchema;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Doctrine\Common\Collections\ArrayCollection;
use Ramsey\Uuid\Uuid;
use Symfony\Component\HttpFoundation\Request;

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $container = $kernel->getContainer()->get('test.service_container');
    $entityManager = $container->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }
    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());
    $container->get(ProjectIdentityRegistrySchema::class)->install();
    $container->get(PublicationDraftRegistrySchema::class)->install();

    $project = new YLProject();
    $project->setQuota(1000000);
    foreach (['de', 'en'] as $languageId) {
        $language = new YLLanguage($languageId);
        $language->setProject($project);
        $project->getLanguages()->add($language);
        if ($languageId === 'de') {
            $project->setDefaultLanguage($language);
        }
    }
    $foreignProject = new YLProject();
    $foreignProject->setQuota(1000000);
    $foreignLanguage = new YLLanguage('de');
    $foreignLanguage->setProject($foreignProject);
    $foreignProject->getLanguages()->add($foreignLanguage);
    $foreignProject->setDefaultLanguage($foreignLanguage);
    $users = [];
    foreach (['admin', 'user', 'guest', 'foreign-admin', 'sysop'] as $username) {
        $users[$username] = new YLUser('Test', 'Editor', $username.'@example.test', $username, $username.'-secret');
        $entityManager->persist($users[$username]);
    }
    $entityManager->persist($project);
    $entityManager->persist($foreignProject);
    $entityManager->flush();
    foreach ([
        ['admin', $project, YL_Roles::ADMIN],
        ['user', $project, YL_Roles::USER],
        ['guest', $project, YL_Roles::GUEST],
        ['foreign-admin', $foreignProject, YL_Roles::ADMIN],
    ] as [$username, $roleProject, $role]) {
        $entityManager->persist(new YLRole($users[$username], $roleProject, $role));
    }
    $entityManager->flush();
    $projectId = (int) $project->getId();
    $foreignProjectId = (int) $foreignProject->getId();
    $identities = $container->get(ProjectIdentityRegistry::class);
    $identities->adoptExistingProject($projectId, $users['sysop']->getId());
    $identities->adoptExistingProject($foreignProjectId, $users['sysop']->getId());
	$thumbnailObjectUuid = '12121212-1212-4212-8212-121212121212';
	$thumbnailViewUuid = '34343434-3434-4434-8434-343434343434';
	$thumbnailObject = new YLObject($thumbnailObjectUuid);
	$thumbnailObject->setProject($project);
	$entityManager->persist($thumbnailObject);
	$entityManager->flush();
	$thumbnailView = new YLView('thumbnail.jpg', 'publication-thumbnail', 'http-contract', $thumbnailObject, $thumbnailViewUuid);
	$thumbnailView->setProject($project);
	$thumbnailView->setLayers(new ArrayCollection());
	$thumbnailView->setWidth(128);
	$thumbnailView->setHeight(96);
	$entityManager->persist($thumbnailView);
	$entityManager->flush();
	$thumbnailObject->addView($thumbnailView);
	$thumbnailObject->setDefaultView($thumbnailView);
	$entityManager->flush();
	$thumbnailDirectory = rtrim((string) $_ENV['YENDA_STORAGE_DIR'], '/').'/P'.$projectId.'/V'.$thumbnailView->getId();
	if (!is_dir($thumbnailDirectory)) { mkdir($thumbnailDirectory, 0700, true); }
	file_put_contents($thumbnailDirectory.'/publication-thumbnail_thumb.jpg', "\xFF\xD8\xFF\xD9");
	$otherObject = new YLObject('56565656-5656-4656-8656-565656565656');
	$otherObject->setProject($project);
	$entityManager->persist($otherObject);
	$entityManager->flush();
	$otherView = new YLView('other.jpg', 'other-review', 'http-contract', $otherObject, '78787878-7878-4878-8878-787878787878');
	$otherView->setProject($project);
	$otherView->setLayers(new ArrayCollection());
	$otherView->setWidth(128);
	$otherView->setHeight(96);
	$entityManager->persist($otherView);
	$entityManager->flush();
	$otherObject->addView($otherView);
	$layer = new YLLayer($thumbnailView, 40, 80, 120, 0.5, '90909090-9090-4090-8090-909090909090', 'R;0.1#0.1;0.8#0.1;0.8#0.8;0.1#0.8');
	$layer->setProject($project);
	$layer->setLink($otherObject);
	$entityManager->persist($layer);
	foreach ([[$thumbnailObject, 'Gefäß A'], [$thumbnailView, 'Vorderseite A'], [$otherObject, 'Gefäß B'], [$otherView, 'Rückseite B'], [$layer, 'Inschrift A']] as [$entity, $label]) {
		$record = new YLFlexMetadataRecord('de', $entity);
		$record->addEntry(new YLKeyValue('HIBase.title', $label));
		$entityManager->persist($record);
	}
	$entityManager->flush();
	foreach ([$thumbnailView, $otherView] as $view) {
		$path = App\Repository\YendaStorageManager::getHiRes($view);
		if (!is_dir(dirname($path))) mkdir(dirname($path), 0700, true);
		$image = imagecreatetruecolor(128, 96);
		imagejpeg($image, $path, 85);
	}

    $request = static function (
        string $method,
        string $path,
        ?string $cookie = null,
        ?string $body = null,
        array $headers = [],
    ) use ($kernel): array {
        $server = ['REMOTE_ADDR' => '2001:db8::42', 'HTTPS' => 'on', 'CONTENT_TYPE' => 'application/json'];
        $cookies = [];
        if ($cookie !== null) {
            [$name, $value] = array_pad(explode('=', $cookie, 2), 2, '');
            if ($name !== '') {
                $cookies[$name] = rawurldecode($value);
            }
        }
        foreach ($headers as $name => $value) {
            if (strtolower($name) === 'content-type') {
                $server['CONTENT_TYPE'] = $value;
            } else {
                $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value;
            }
        }
        $httpRequest = Request::create('https://app.example.org'.$path, $method, cookies: $cookies, server: $server, content: $body);
        $response = $kernel->handle($httpRequest);
        $responseBody = (string) $response->getContent();
        $json = str_contains((string) $response->headers->get('Content-Type'), 'json') && $responseBody !== ''
            ? json_decode($responseBody, true, 64, JSON_THROW_ON_ERROR)
            : null;
        $responseCookie = $cookie;
        foreach ($response->headers->getCookies() as $candidate) {
            $responseCookie = $candidate->getName().'='.rawurlencode((string) $candidate->getValue());
        }
        $result = [
            'status' => $response->getStatusCode(),
            'json' => $json,
            'body' => $responseBody,
            'cookie' => $responseCookie,
            'contentType' => $response->headers->get('Content-Type'),
            'cacheControl' => $response->headers->get('Cache-Control'),
            'cors' => $response->headers->get('Access-Control-Allow-Origin'),
            'wwwAuthenticate' => $response->headers->get('WWW-Authenticate'),
        ];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $login = static function (string $username) use ($request): array {
        $bootstrap = $request('GET', '/api/browser/session');
        $csrf = (string) ($bootstrap['json']['csrfToken'] ?? '');
        $authenticated = $request(
            'POST',
            '/api/browser/session',
            $bootstrap['cookie'],
            json_encode(['username' => $username, 'password' => $username.'-secret'], JSON_THROW_ON_ERROR),
            ['X-Yenda-CSRF-Token' => $csrf],
        );

        return ['cookie' => $authenticated['cookie'], 'csrf' => (string) ($authenticated['json']['csrfToken'] ?? '')];
    };

    $base = '/api/editor/projects/'.$projectId.'/publications';
    $anonymous = $request('GET', $base);
    $basic = $request('GET', $base, null, null, ['Authorization' => 'Basic '.base64_encode('admin:admin-secret')]);
    $sessions = [];
    foreach (['admin', 'user', 'guest', 'foreign-admin', 'sysop'] as $username) {
        $sessions[$username] = $login($username);
    }
    $authorization = [];
    foreach ($sessions as $username => $session) {
        $authorization[$username] = $request('GET', $base, $session['cookie']);
    }
    $missingCsrf = $request('POST', $base, $sessions['admin']['cookie'], json_encode(['label' => 'HTTP Entwurf'], JSON_THROW_ON_ERROR));
    $wrongSessionCsrf = $request(
        'POST', $base, $sessions['admin']['cookie'], json_encode(['label' => 'HTTP Entwurf'], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['user']['csrf']],
    );
    $invalidCsrf = $request(
        'POST', $base, $sessions['admin']['cookie'], json_encode(['label' => 'HTTP Entwurf'], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => 'not-a-valid-session-token'],
    );
    $created = $request(
        'POST', $base, $sessions['admin']['cookie'], json_encode(['label' => 'HTTP Entwurf'], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $uuid = (string) ($created['json']['publication']['publicationUuid'] ?? '');
    $detailsPath = $base.'/'.$uuid;
    $details = $request('GET', $detailsPath, $sessions['admin']['cookie']);
	$thumbnailPath = $detailsPath.'/objects/'.$thumbnailObjectUuid.'/thumbnail';
	$anonymousThumbnail = $request('GET', $thumbnailPath);
	$adminThumbnail = $request('GET', $thumbnailPath, $sessions['admin']['cookie']);
	$foreignThumbnail = $request('GET', $thumbnailPath, $sessions['foreign-admin']['cookie']);
	$missingThumbnail = $request('GET', $detailsPath.'/objects/'.Uuid::uuid4()->toString().'/thumbnail', $sessions['admin']['cookie']);
    $version = (int) ($details['json']['draftVersion'] ?? 0);
    $updated = $request(
        'PATCH', $detailsPath.'/details', $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => $version, 'labels' => ['de' => 'HTTP Entwurf', 'en' => 'HTTP draft'], 'summaries' => []], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $stale = $request(
        'PATCH', $detailsPath.'/details', $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => $version, 'labels' => ['de' => 'Stale'], 'summaries' => []], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $ambientBasicWithSession = $request(
        'GET', $base, $sessions['admin']['cookie'], null,
        ['Authorization' => 'Basic '.base64_encode('stale:wrong')],
    );
    $foreignPath = '/api/editor/projects/'.$foreignProjectId.'/publications/'.$uuid;
    $mismatchedProject = $request('GET', $foreignPath, $sessions['sysop']['cookie']);
    $unknownPublication = $request('GET', $base.'/'.Uuid::uuid4()->toString(), $sessions['admin']['cookie']);
    $methodChangingGet = $request('GET', $detailsPath.'/discard', $sessions['admin']['cookie']);
    $unsupportedMethod = $request('PUT', $base, $sessions['admin']['cookie'], '{}', ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']]);
    $malformed = $request('POST', $base, $sessions['admin']['cookie'], '{', ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']]);
    $unexpectedField = $request('POST', $base, $sessions['admin']['cookie'], json_encode(['label' => 'x', 'table' => 'ylbase'], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']]);
    $wrongContentType = $request('POST', $base, $sessions['admin']['cookie'], json_encode(['label' => 'x'], JSON_THROW_ON_ERROR), [
        'X-Yenda-CSRF-Token' => $sessions['admin']['csrf'],
        'Content-Type' => 'text/plain',
    ]);
    $oversized = $request('POST', $base, $sessions['admin']['cookie'], json_encode(['label' => str_repeat('x', 1048577)]), ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']]);
    $invalidQuery = $request('GET', $detailsPath.'/selection?page%5B%5D=1', $sessions['admin']['cookie']);
    $randomEntity = Uuid::uuid4()->toString();
    $foreignEntityDecision = $request(
        'PATCH', $detailsPath.'/selection/object/'.$randomEntity, $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => (int) ($updated['json']['draftVersion'] ?? 0), 'included' => true, 'reasonCode' => null], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $arbitraryDependency = $request(
        'POST', $detailsPath.'/dependencies/'.str_repeat('a', 64).'/preview-add', $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => (int) ($updated['json']['draftVersion'] ?? 0)], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $reseedPreview = $request(
        'POST', $detailsPath.'/selection/reseed/preview', $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => (int) ($updated['json']['draftVersion'] ?? 0), 'seedKind' => 'WHOLE_PROJECT', 'groupUuid' => null], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $tamperedReseed = $request(
        'POST', $detailsPath.'/selection/reseed/apply', $sessions['admin']['cookie'],
        json_encode([
            'expectedDraftVersion' => (int) ($updated['json']['draftVersion'] ?? 0),
            'seedKind' => 'WHOLE_PROJECT',
            'groupUuid' => null,
            'confirmationToken' => str_repeat('0', 64),
        ], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );

	$seed = $request('POST', $detailsPath.'/selection/seed/project', $sessions['admin']['cookie'],
		json_encode(['expectedDraftVersion' => $updated['json']['draftVersion']], JSON_THROW_ON_ERROR),
		['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']]);
	$rightsLabels = $request('GET', $detailsPath.'/rights', $sessions['admin']['cookie']);
	$dependencyLabels = $request('POST', $detailsPath.'/dependencies/analyze', $sessions['admin']['cookie'],
		json_encode(['expectedDraftVersion' => $seed['json']['draftVersion']], JSON_THROW_ON_ERROR),
		['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']]);
	$readModel = $container->get(App\Service\PublicationEditorReadModel::class);
	$emptyLabels = $readModel->enrichRights($projectId, []);
	$emptyDependencies = $readModel->enrichDependencies($projectId, []);
	$scopedLabels = $readModel->enrichRights($projectId, ['scopes' => [
		['scopeType' => 'PUBLICATION'], ['scopeType' => 'OBJECT', 'scopeUuid' => $thumbnailObjectUuid],
		['scopeType' => 'VIEW', 'scopeUuid' => $otherView->getUuid()],
		['scopeType' => 'VIEW', 'scopeUuid' => Uuid::uuid4()->toString()],
	]]);

    $adminB = $login('admin');
    $concurrentA = $request('GET', $detailsPath, $sessions['admin']['cookie']);
    $concurrentB = $request('GET', $detailsPath, $adminB['cookie']);
    $rightsConfiguration = [
        'inheritanceMode' => 'OVERRIDE',
        'rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS',
        'rightsUri' => null,
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'],
        'provider' => ['reviewState' => 'REVIEWED_ABSENT'],
        'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ];
    $rightsA = $request(
        'PATCH', $detailsPath.'/rights/publication', $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => $concurrentA['json']['draftVersion'], 'configuration' => $rightsConfiguration], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $rightsBStale = $request(
        'PATCH', $detailsPath.'/rights/publication', $adminB['cookie'],
        json_encode(['expectedDraftVersion' => $concurrentB['json']['draftVersion'], 'configuration' => $rightsConfiguration], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $adminB['csrf']],
    );

    $discarded = $request(
        'POST', $detailsPath.'/discard', $sessions['admin']['cookie'],
        json_encode(['expectedDraftVersion' => (int) ($rightsA['json']['draftVersion'] ?? 0), 'confirmation' => $uuid], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['admin']['csrf']],
    );
    $identities->detachForDeletedProject($foreignProjectId);
    $detachedCreate = $request(
        'POST', '/api/editor/projects/'.$foreignProjectId.'/publications', $sessions['sysop']['cookie'],
        json_encode(['label' => 'Detached'], JSON_THROW_ON_ERROR),
        ['X-Yenda-CSRF-Token' => $sessions['sysop']['csrf']],
    );

    $tables = array_map('strtolower', $entityManager->getConnection()->createSchemaManager()->listTableNames());
    $errorBodies = implode("\n", array_map(
        static fn (array $response): string => (string) $response['body'],
        [$anonymous, $basic, $missingCsrf, $wrongSessionCsrf, $invalidCsrf, $stale, $mismatchedProject, $unknownPublication, $malformed, $unexpectedField, $wrongContentType, $invalidQuery, $foreignEntityDecision, $arbitraryDependency, $tamperedReseed, $detachedCreate],
    ));
    echo json_encode([
		'rightsResponsesIdentifyDifferentObjectsAndViews' => $rightsLabels['status'] === 200
			&& array_column($rightsLabels['json']['review']['views'], 'objectLabel') === ['Gefäß A', 'Gefäß B']
			&& array_column($rightsLabels['json']['review']['views'], 'viewLabel') === ['Vorderseite A', 'Rückseite B'],
		'dependencyResponseIdentifiesSourceAndDestination' => $dependencyLabels['status'] === 200
			&& $dependencyLabels['json']['draftVersion'] === $seed['json']['draftVersion'] + 1
			&& ($dependencyLabels['json']['dependencies'][0]['sourceLabel'] ?? null) === 'Inschrift A'
			&& ($dependencyLabels['json']['dependencies'][0]['targetLabel'] ?? null) === 'Gefäß B',
		'enrichmentPreservesEmptyShapesAndLabelsActualScopes' => $emptyLabels === [] && $emptyDependencies === []
			&& array_column($scopedLabels['scopes'], 'label') === ['Publication default', 'Gefäß A', 'Rückseite B', 'Untitled view'],
        'anonymousSessionOnly' => $anonymous['status'] === 401 && $anonymous['wwwAuthenticate'] === null,
        'basicRejectedWithoutChallenge' => $basic['status'] === 401 && $basic['wwwAuthenticate'] === null,
        'exactRoleBoundary' => $authorization['admin']['status'] === 200
            && $authorization['sysop']['status'] === 200
            && $authorization['user']['status'] === 403
            && $authorization['guest']['status'] === 403
            && $authorization['foreign-admin']['status'] === 403,
        'csrfRequiredAndSessionBound' => $missingCsrf['status'] === 403 && $wrongSessionCsrf['status'] === 403 && $invalidCsrf['status'] === 403,
        'validSessionIgnoresAmbientBasic' => $ambientBasicWithSession['status'] === 200,
        'createdWithInitialLabel' => $created['status'] === 201 && ($created['json']['publication']['text']['labels']['de'] ?? null) === 'HTTP Entwurf',
        'detailsAreProgressivelyBounded' => $details['status'] === 200 && !array_key_exists('selection', $details['json']) && ($details['json']['sourceIsMutable'] ?? false),
		'objectThumbnailsArePrivateScopedAndPathOpaque' => $anonymousThumbnail['status'] === 401
			&& $adminThumbnail['status'] === 200 && $adminThumbnail['contentType'] === 'image/jpeg'
			&& str_contains((string) $adminThumbnail['cacheControl'], 'private') && $adminThumbnail['cors'] === null
			&& $foreignThumbnail['status'] === 403 && $missingThumbnail['status'] === 404,
        'successfulMutationReturnsVersion' => $updated['status'] === 200 && ($updated['json']['draftVersion'] ?? 0) === $version + 1,
        'staleMutationReportsBothVersions' => $stale['status'] === 409
            && ($stale['json']['error'] ?? null) === 'publication_draft_version_conflict'
            && ($stale['json']['submittedDraftVersion'] ?? null) === $version
            && ($stale['json']['currentDraftVersion'] ?? null) === $version + 1,
        'foreignAndUnknownPublicationArePrivate404' => $mismatchedProject['status'] === 404 && $unknownPublication['status'] === 404,
        'noStateChangingGetOrGenericMethod' => $methodChangingGet['status'] === 405
            && $unsupportedMethod['status'] === 405
            && str_starts_with((string) $unsupportedMethod['contentType'], 'application/json')
            && str_contains((string) $unsupportedMethod['cacheControl'], 'private')
            && str_contains((string) $unsupportedMethod['cacheControl'], 'no-store'),
        'boundedMalformedAndOversizedInput' => $malformed['status'] === 400
            && $unexpectedField['status'] === 400
            && $wrongContentType['status'] === 400
            && $invalidQuery['status'] === 400
            && $oversized['status'] === 413,
        'foreignEntityAndArbitraryDependencyCannotMutate' => $foreignEntityDecision['status'] === 422 && $arbitraryDependency['status'] === 422,
        'tamperedReseedConfirmationFailsClosed' => $reseedPreview['status'] === 200 && $tamperedReseed['status'] === 409,
        'twoSessionRightsConflictHasNoRetry' => $concurrentA['status'] === 200
            && $concurrentB['status'] === 200
            && $rightsA['status'] === 200
            && $rightsBStale['status'] === 409
            && ($rightsBStale['json']['currentDraftVersion'] ?? null) === ($rightsA['json']['draftVersion'] ?? null),
        'detachedIdentityFailsClosed' => $detachedCreate['status'] === 409 && ($detachedCreate['json']['error'] ?? null) === 'publication_project_detached',
        'privateNoStoreJsonNoCors' => str_starts_with((string) $details['contentType'], 'application/json')
            && str_contains((string) $details['cacheControl'], 'no-store')
            && str_contains((string) $details['cacheControl'], 'private')
            && $details['cors'] === null,
        'discardIsLifecycleOnly' => $discarded['status'] === 200
            && ($discarded['json']['result']['lifecycleState'] ?? null) === 'DISCARDED',
        'errorsHaveNoInfrastructureOrResearchLeakage' => preg_match('/SQLSTATE|Doctrine|\/Users\/|\/var\/|HTTP Entwurf/i', $errorBodies) !== 1,
        'noRevisionOrArtifactSchema' => !in_array('yenda_publication_revision', $tables, true)
            && !in_array('yenda_publication_artifact', $tables, true),
    ], JSON_THROW_ON_ERROR);
} finally {
    $kernel->shutdown();
	$root = $environment['YENDA_STORAGE_DIR'];
	if (is_dir($root)) {
		$files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
		foreach ($files as $file) $file->isDir() ? rmdir($file->getPathname()) : unlink($file->getPathname());
		rmdir($root);
	}
}
