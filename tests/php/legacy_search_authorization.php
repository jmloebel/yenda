<?php

declare(strict_types=1);

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-search-authorization-storage',
    'YENDA_RESEARCH_SEARCH_DIR' => sys_get_temp_dir().'/yenda-search-authorization-index-'.getmypid(),
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Attribute\ProjectAccessRequired;
use App\Controller\LegacyController;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLURL;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$kernel = new Kernel('test', true);
$kernel->boot();
$entityManager = $kernel->getContainer()->get('doctrine')->getManager();
if (!$entityManager instanceof EntityManagerInterface) {
    throw new RuntimeException('Doctrine entity manager unavailable.');
}

$entityManager->getConfiguration()->getMetadataCache()?->clear();
(new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

$createUser = static fn (string $username): YLUser => new YLUser(
    ucfirst($username),
    'Researcher',
    $username.'@example.test',
    $username,
    $username.'-secret',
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
$createUrl = static function (YLProject $project, string $title, string $url): YLURL {
    $entry = new YLURL($url, $title, '2026-07-28');
    $entry->setProject($project);
    $entry->getMetadata();

    return $entry;
};

$guest = $createUser('guest');
$editor = $createUser('editor');
$admin = $createUser('admin');
$outsider = $createUser('outsider');
$sysop = $createUser('sysop');
$projectOne = $createProject('Excavation Search');
$projectTwo = $createProject('Restricted Survey');
foreach ([$guest, $editor, $admin, $outsider, $sysop, $projectOne, $projectTwo] as $entity) {
    $entityManager->persist($entity);
}
$entityManager->flush();

foreach ([
    new YLRole($guest, $projectOne, YL_Roles::GUEST),
    new YLRole($editor, $projectOne, YL_Roles::USER),
    new YLRole($admin, $projectOne, YL_Roles::ADMIN),
    new YLRole($outsider, $projectTwo, YL_Roles::ADMIN),
] as $role) {
    $entityManager->persist($role);
}
$projectOneUrl = $createUrl($projectOne, 'Amphora catalogue Alpha', 'https://example.test/amphora-alpha');
$projectTwoUrl = $createUrl($projectTwo, 'Hidden survey Beta', 'https://example.test/hidden-beta');
$entityManager->persist($projectOneUrl);
$entityManager->persist($projectTwoUrl);
$entityManager->flush();

$projectOneId = $projectOne->getId();
$projectTwoId = $projectTwo->getId();
$projectOneUrlId = $projectOneUrl->getId();
$projectTwoUrlId = $projectTwoUrl->getId();
$entityManager->clear();

$request = static function (
    string $method,
    string $path,
    ?string $username,
    ?array $payload = null,
) use ($kernel): array {
    $server = [
        'REMOTE_ADDR' => '192.0.2.81',
        'HTTPS' => 'on',
    ];
    if ($username !== null) {
        $server['HTTP_AUTHORIZATION'] = 'Basic '.base64_encode($username.':'.$username.'-secret');
    }
    if ($payload !== null) {
        $server['CONTENT_TYPE'] = 'application/json';
    }
    $httpRequest = Request::create(
        'https://app.example.org'.$path,
        $method,
        server: $server,
        content: $payload === null ? null : json_encode($payload, JSON_THROW_ON_ERROR),
    );
    $response = $kernel->handle($httpRequest);
    $body = $response->getContent();
    $decoded = null;
    if (is_string($body) && $body !== '') {
        try {
            $decoded = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            $decoded = $body;
        }
    }
    $result = [
        'status' => $response->getStatusCode(),
        'body' => $decoded,
        'cacheControl' => $response->headers->get('Cache-Control'),
        'authentication' => $response->headers->get('X-Yenda-Authentication'),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$simplePath = static fn (int $projectId, string $query): string => sprintf(
    '/api/legacy/simpleSearch/project/%d/text/%s/language/de',
    $projectId,
    rawurlencode($query),
);
$fieldPayload = [
    'fields' => ['HIBase.title'],
    'contents' => ['Amphora catalogue'],
];

$responses = [
    'guestSimple' => $request('GET', $simplePath($projectOneId, 'Alpha'), 'guest'),
    'guestNoCrossProjectLeak' => $request('GET', $simplePath($projectOneId, 'Hidden survey'), 'guest'),
    'guestFieldPost' => $request(
        'POST',
        '/api/legacy/fieldSearch/project/'.$projectOneId.'/language/de',
        'guest',
        $fieldPayload,
    ),
    'guestFieldJavaAlias' => $request(
        'GET',
        '/api/legacy/fieldSearch/project/'.$projectOneId.'/fields/unused/language/de'
            .'?fields%5B%5D=HIBase.title&contents%5B%5D=Amphora%20catalogue',
        'guest',
    ),
    'guestCrossProject' => $request('GET', $simplePath($projectTwoId, 'Beta'), 'guest'),
    'outsiderCrossProject' => $request('GET', $simplePath($projectOneId, 'Alpha'), 'outsider'),
    'editorSimple' => $request('GET', $simplePath($projectOneId, 'Alpha'), 'editor'),
    'adminField' => $request(
        'POST',
        '/api/legacy/fieldSearch/project/'.$projectOneId.'/language/de',
        'admin',
        $fieldPayload,
    ),
    'guestResearch' => $request(
        'POST',
        '/api/legacy/researchSearch/project/'.$projectOneId,
        'guest',
        ['q' => 'Alpha', 'field' => 'HIBase.title', 'language' => 'all'],
    ),
    'guestResearchCrossProject' => $request(
        'POST',
        '/api/legacy/researchSearch/project/'.$projectTwoId,
        'guest',
        ['q' => 'Beta', 'language' => 'all'],
    ),
    'sysopCrossProject' => $request('GET', $simplePath($projectTwoId, 'Beta'), 'sysop'),
    'missingCredentials' => $request('GET', $simplePath($projectOneId, 'Alpha'), null),
    'guestRebuild' => $request('GET', '/api/legacy/rebuildSearchIndex/project/'.$projectOneId, 'guest'),
    'editorRebuild' => $request('GET', '/api/legacy/rebuildSearchIndex/project/'.$projectOneId, 'editor'),
    'adminRebuild' => $request('GET', '/api/legacy/rebuildSearchIndex/project/'.$projectOneId, 'admin'),
    'outsiderRebuild' => $request('GET', '/api/legacy/rebuildSearchIndex/project/'.$projectOneId, 'outsider'),
    'sysopRebuild' => $request('GET', '/api/legacy/rebuildSearchIndex/project/'.$projectTwoId, 'sysop'),
];

$policies = [];
foreach (['simpleSearch', 'fieldSearch', 'researchSearch', 'rebuildSearchIndex'] as $methodName) {
    $attributes = (new ReflectionMethod(LegacyController::class, $methodName))->getAttributes(ProjectAccessRequired::class);
    $policies[$methodName] = $attributes === [] ? null : $attributes[0]->newInstance()->minimumRole->name;
}

$indexDirectory = $environment['YENDA_RESEARCH_SEARCH_DIR'];
foreach ([$projectOneId, $projectTwoId] as $projectId) {
    @unlink($indexDirectory.'/project-'.$projectId.'.json');
    @unlink($indexDirectory.'/project-'.$projectId.'.lock');
}
@rmdir($indexDirectory);
$kernel->shutdown();

echo json_encode([
    'ids' => compact('projectOneUrlId', 'projectTwoUrlId'),
    'policies' => $policies,
    'responses' => $responses,
], JSON_THROW_ON_ERROR);
