<?php

declare(strict_types=1);

$identity = 'project-users-'.bin2hex(random_bytes(8));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'APP_SECRET' => 'project-user-contract-'.$identity,
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'MAILER_DSN' => 'null://null',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-project-user-storage-'.$identity,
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
(new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());

$createUser = static fn (string $firstName, string $lastName, string $username): YLUser => new YLUser(
    $firstName,
    $lastName,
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

$alice = $createUser('Alice', 'Administrator', 'alice-'.$identity);
$editor = $createUser('Edgar', 'Editor', 'editor-'.$identity);
$guest = $createUser('Greta', 'Guest', 'guest-'.$identity);
$candidate = $createUser('Clara', 'Curator', 'curator-'.$identity);
$otherAdmin = $createUser('Otto', 'Other', 'other-'.$identity);
$sysop = $createUser('System', 'Operator', 'sysop');
$project = $createProject('Member Contract');
$otherProject = $createProject('Other Project');
foreach ([$alice, $editor, $guest, $candidate, $otherAdmin, $sysop, $project, $otherProject] as $entity) {
    $entityManager->persist($entity);
}
$entityManager->flush();
foreach ([
    new YLRole($alice, $project, YL_Roles::ADMIN),
    new YLRole($editor, $project, YL_Roles::USER),
    new YLRole($guest, $project, YL_Roles::GUEST),
    new YLRole($otherAdmin, $otherProject, YL_Roles::ADMIN),
] as $role) {
    $entityManager->persist($role);
}
$entityManager->flush();

$projectID = $project->getId();
$otherProjectID = $otherProject->getId();
$aliceID = $alice->getId();
$guestID = $guest->getId();
$candidateID = $candidate->getId();
$candidateEmail = $candidate->getEmail();
$credentials = [
    'alice' => [$alice->getUserName(), $alice->getUserName().'-secret'],
    'editor' => [$editor->getUserName(), $editor->getUserName().'-secret'],
    'other' => [$otherAdmin->getUserName(), $otherAdmin->getUserName().'-secret'],
];
$entityManager->clear();

$request = static function (string $method, string $path, array $credential) use ($kernel): array {
    [$username, $password] = $credential;
    $httpRequest = Request::create(
        'https://app.example.org'.$path,
        $method,
        server: [
            'REMOTE_ADDR' => '192.0.2.81',
            'HTTPS' => 'on',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
        ],
    );
    $response = $kernel->handle($httpRequest);
    $body = $response->getContent();
    $decoded = is_string($body) && $body !== '' ? json_decode($body, true, 32, JSON_THROW_ON_ERROR) : null;
    $result = [
        'status' => $response->getStatusCode(),
        'body' => $decoded,
        'cacheControl' => $response->headers->get('Cache-Control'),
        'retryAfter' => $response->headers->get('Retry-After'),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$members = $request('GET', '/api/legacy/project-users/'.$projectID, $credentials['alice']);
$shortSearch = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q=cu', $credentials['alice']);
$candidateSearch = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q=cur', $credentials['alice']);
$candidateEmailSearch = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q='.rawurlencode($candidateEmail), $credentials['alice']);
$wildcardSearch = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q=%25%25%25', $credentials['alice']);
$memberSearch = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q=gue', $credentials['alice']);
$editorDenied = $request('GET', '/api/legacy/project-users/'.$projectID, $credentials['editor']);
$crossProjectDenied = $request('GET', '/api/legacy/project-users/'.$projectID, $credentials['other']);
$legacyDirectory = $request('GET', '/api/legacy/adminGetUsers', $credentials['alice']);
$selfDemotePatch = $request('PATCH', '/api/legacy/adminSetProjectRole/project/'.$projectID.'/user/'.$aliceID.'/role/GUEST', $credentials['alice']);
$selfDemoteLegacyPost = $request('POST', '/api/legacy/adminAddUserToProject/project/'.$projectID.'/user/'.$aliceID.'/role/GUEST', $credentials['alice']);
$selfRemove = $request('DELETE', '/api/legacy/adminRemoveUserFromProject/project/'.$projectID.'/user/'.$aliceID, $credentials['alice']);
$changeGuest = $request('PATCH', '/api/legacy/adminSetProjectRole/project/'.$projectID.'/user/'.$guestID.'/role/USER', $credentials['alice']);
$addCandidate = $request('POST', '/api/legacy/adminAddUserToProject/project/'.$projectID.'/user/'.$candidateID.'/role/GUEST', $credentials['alice']);
$membersAfter = $request('GET', '/api/legacy/project-users/'.$projectID, $credentials['alice']);
$candidateAfter = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q=cur', $credentials['alice']);
$limitedStatuses = [];
$limitedRetryAfter = null;
for ($attempt = 0; $attempt < 56; $attempt++) {
    $limited = $request('GET', '/api/legacy/project-users/'.$projectID.'/candidates?q=zzzz', $credentials['alice']);
    if ($attempt >= 53) {
        $limitedStatuses[] = $limited['status'];
    }
    if ($limited['status'] === 429) {
        $limitedRetryAfter = $limited['retryAfter'];
    }
}

$containsSensitiveMemberData = false;
foreach (($members['body']['members'] ?? []) as $member) {
    foreach (['email', 'password', 'passwordHash', 'salt'] as $field) {
        $containsSensitiveMemberData = $containsSensitiveMemberData || array_key_exists($field, $member);
    }
}
$containsSensitiveCandidateData = false;
foreach (($candidateSearch['body']['candidates'] ?? []) as $entry) {
    foreach (['email', 'password', 'passwordHash', 'salt', 'role'] as $field) {
        $containsSensitiveCandidateData = $containsSensitiveCandidateData || array_key_exists($field, $entry);
    }
}

echo json_encode([
    'members' => [
        'status' => $members['status'],
        'noStore' => str_contains((string) $members['cacheControl'], 'no-store'),
        'roles' => array_column($members['body']['members'] ?? [], 'role', 'id'),
        'currentUsers' => array_values(array_column(array_filter(
            $members['body']['members'] ?? [],
            static fn (array $member): bool => ($member['currentUser'] ?? false) === true,
        ), 'id')),
        'containsSensitiveData' => $containsSensitiveMemberData,
    ],
    'search' => [
        'short' => $shortSearch['body'],
        'candidateStatus' => $candidateSearch['status'],
        'candidateIDs' => array_column($candidateSearch['body']['candidates'] ?? [], 'id'),
        'emailCandidateIDs' => array_column($candidateEmailSearch['body']['candidates'] ?? [], 'id'),
        'wildcardIDs' => array_column($wildcardSearch['body']['candidates'] ?? [], 'id'),
        'memberIDs' => array_column($memberSearch['body']['candidates'] ?? [], 'id'),
        'containsSensitiveData' => $containsSensitiveCandidateData,
        'limitedStatuses' => $limitedStatuses,
        'limitedRetryAfter' => $limitedRetryAfter,
    ],
    'authorization' => [
        'editor' => $editorDenied['status'],
        'crossProject' => $crossProjectDenied['status'],
        'legacyDirectory' => $legacyDirectory['status'],
        'legacyDirectoryCount' => is_array($legacyDirectory['body']) ? count($legacyDirectory['body']) : 0,
    ],
    'selfProtection' => [$selfDemotePatch['status'], $selfDemoteLegacyPost['status'], $selfRemove['status']],
    'mutation' => [
        'changeGuest' => $changeGuest['status'],
        'addCandidate' => $addCandidate['status'],
        'roles' => array_column($membersAfter['body']['members'] ?? [], 'role', 'id'),
        'candidateIDsAfter' => array_column($candidateAfter['body']['candidates'] ?? [], 'id'),
    ],
], JSON_THROW_ON_ERROR);

$kernel->shutdown();
