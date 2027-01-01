<?php

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-login-project-contract-storage',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Symfony\Component\HttpFoundation\Request;

$kernel = new Kernel('test', false);
$kernel->boot();
$entityManager = $kernel->getContainer()->get('doctrine')->getManager();
if (!$entityManager instanceof EntityManagerInterface) {
    throw new RuntimeException('Doctrine entity manager unavailable.');
}

$entityManager->getConfiguration()->getMetadataCache()?->clear();
$metadata = $entityManager->getMetadataFactory()->getAllMetadata();
(new SchemaTool($entityManager))->createSchema($metadata);

$createUser = static function (string $username, string $password, string $firstName, string $lastName): YLUser {
    return new YLUser($firstName, $lastName, $username.'@example.test', $username, $password);
};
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

$alice = $createUser('alice', 'alice-secret', 'Alice', 'Archaeologist');
$bob = $createUser('bob', 'bob-secret', 'Bob', 'Builder');
$sysop = $createUser('sysop', 'sysop-secret', 'System', 'Operator');
$projectOne = $createProject('Excavation One');
$projectTwo = $createProject('Excavation Two');
$projectThree = $createProject('Unassigned Project');

foreach ([$alice, $bob, $sysop, $projectOne, $projectTwo, $projectThree] as $entity) {
    $entityManager->persist($entity);
}
$entityManager->flush();

foreach ([
    new YLRole($alice, $projectOne, YL_Roles::USER),
    new YLRole($alice, $projectTwo, YL_Roles::GUEST),
    new YLRole($bob, $projectTwo, YL_Roles::ADMIN),
] as $role) {
    $entityManager->persist($role);
}
$entityManager->flush();
$entityManager->clear();

$request = static function (string $path, ?string $username = null, ?string $password = null) use ($kernel): array {
    $server = [
        'REMOTE_ADDR' => '192.0.2.55',
        'HTTPS' => 'on',
    ];
    if ($username !== null && $password !== null) {
        $server['HTTP_AUTHORIZATION'] = 'Basic '.base64_encode($username.':'.$password);
    }
    $httpRequest = Request::create('https://app.example.org'.$path, 'GET', server: $server);
    $response = $kernel->handle($httpRequest);
    $result = [
        'status' => $response->getStatusCode(),
        'contentType' => $response->headers->get('Content-Type'),
        'authentication' => $response->headers->get('X-Yenda-Authentication'),
        'cacheControl' => $response->headers->get('Cache-Control'),
        'body' => $response->getContent(),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$schemaManager = $entityManager->getConnection()->createSchemaManager();
$roleIndexes = [];
foreach ($schemaManager->listTableIndexes('ylrole') as $index) {
    $roleIndexes[] = [
        'columns' => $index->getColumns(),
        'unique' => $index->isUnique(),
        'primary' => $index->isPrimary(),
    ];
}

$responses = [
    'aliceAuthentication' => $request('/api/legacy/authenticate', 'alice', 'alice-secret'),
    'aliceProjects' => $request('/api/legacy/getProjects', 'alice', 'alice-secret'),
    'bobAuthentication' => $request('/api/legacy/authenticate', 'bob', 'bob-secret'),
    'bobProjects' => $request('/api/legacy/getProjects', 'bob', 'bob-secret'),
    'sysopProjects' => $request('/api/legacy/getProjects', 'sysop', 'sysop-secret'),
    'aliceUserRole' => $request('/api/legacy/getCurrentRole/'.$projectOne->getId(), 'alice', 'alice-secret'),
    'aliceGuestRole' => $request('/api/legacy/getCurrentRole/'.$projectTwo->getId(), 'alice', 'alice-secret'),
    'aliceUnassignedRole' => $request('/api/legacy/getCurrentRole/'.$projectThree->getId(), 'alice', 'alice-secret'),
    'wrongPassword' => $request('/api/legacy/authenticate', 'alice', 'wrong-password'),
    'missingCredentials' => $request('/api/legacy/getProjects'),
];

$kernel->shutdown();

echo json_encode([
    'ids' => [
        'alice' => $alice->getId(),
        'projectOne' => $projectOne->getId(),
        'projectTwo' => $projectTwo->getId(),
        'projectThree' => $projectThree->getId(),
    ],
    'roleIndexes' => $roleIndexes,
    'responses' => $responses,
], JSON_THROW_ON_ERROR);
