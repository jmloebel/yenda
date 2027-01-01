<?php

declare(strict_types=1);

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-research-search-storage',
    'YENDA_RESEARCH_SEARCH_DIR' => sys_get_temp_dir().'/yenda-research-search-'.getmypid(),
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLKeyValue;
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

$project = new YLProject();
$project->setQuota(10_000_000);
$de = new YLLanguage('de');
$de->setProject($project);
$en = new YLLanguage('en');
$en->setProject($project);
$project->getLanguages()->add($de);
$project->getLanguages()->add($en);
$project->setDefaultLanguage($de);
$project->getMetadata()->add(new YLProjectMetadata('de', 'Indexed excavation', $project));

$guest = new YLUser('Ada', 'Researcher', 'ada@example.test', 'researcher', 'researcher-secret');
$entityManager->persist($project);
$entityManager->persist($guest);
$entityManager->flush();
$entityManager->persist(new YLRole($guest, $project, YL_Roles::USER));

$metadata = static function (object $base, string $title): void {
    $record = new YLFlexMetadataRecord('de', $base);
    $record->addEntry(new YLKeyValue('HIBase.title', $title));
    $base->getMetadata()->add($record);
};
$group = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, '71000000-0000-4000-8000-000000000001');
$group->setProject($project);
$metadata($group, 'Catalogue group');
$tag = new YLGroup(GroupTypes::HIGROUP_TAG, true, '71000000-0000-4000-8000-000000000002');
$tag->setProject($project);
$metadata($tag, 'Ceramics');
$trash = new YLGroup(GroupTypes::HIGROUP_TRASH, false, '71000000-0000-4000-8000-000000000003');
$trash->setProject($project);
$metadata($trash, 'Trash');
foreach ([$group, $tag, $trash] as $entity) {
    $entityManager->persist($entity);
}

$urls = [];
for ($index = 1; $index <= 45; $index++) {
    $url = new YLURL(
        'https://example.test/catalogue/'.$index,
        sprintf('Catalogue amphora %02d', $index),
        '2026-08-09',
        sprintf('72%06d-0000-4000-8000-000000000000', $index),
    );
    $url->setProject($project);
    $url->getMetadata();
    $urls[] = $url;
    $entityManager->persist($url);
}
$discarded = new YLURL(
    'https://example.test/discarded',
    'Forbidden discarded amphora',
    '2026-08-09',
    '73000000-0000-4000-8000-000000000001',
);
$discarded->setProject($project);
$discarded->getMetadata();
$entityManager->persist($discarded);
$entityManager->flush();
foreach ($urls as $index => $url) {
    $group->addContent($url);
    if ($index < 3) {
        $tag->addContent($url);
    }
}
$trash->addContent($discarded);
$entityManager->flush();

$projectID = $project->getId();
$groupID = $group->getId();
$tagID = $tag->getId();
$firstURLID = $urls[0]->getId();
$indexPath = $environment['YENDA_RESEARCH_SEARCH_DIR'].'/project-'.$projectID.'.json';
@unlink($indexPath);

$request = static function (array $payload) use ($kernel, $projectID): array {
    $httpRequest = Request::create(
        'https://app.example.org/api/legacy/researchSearch/project/'.$projectID,
        'POST',
        server: [
            'REMOTE_ADDR' => '192.0.2.91',
            'HTTPS' => 'on',
            'CONTENT_TYPE' => 'application/json',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('researcher:researcher-secret'),
        ],
        content: json_encode($payload, JSON_THROW_ON_ERROR),
    );
    $response = $kernel->handle($httpRequest);
    $result = [
        'status' => $response->getStatusCode(),
        'cacheControl' => $response->headers->get('Cache-Control'),
        'body' => json_decode((string) $response->getContent(), true, 512, JSON_THROW_ON_ERROR),
    ];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$mutationRequest = static function (string $method, string $path, ?array $payload = null) use ($kernel): array {
    $httpRequest = Request::create(
        'https://app.example.org'.$path,
        $method,
        server: [
            'REMOTE_ADDR' => '192.0.2.91',
            'HTTPS' => 'on',
            'CONTENT_TYPE' => 'application/json',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('researcher:researcher-secret'),
        ],
        content: $payload === null ? '' : json_encode($payload, JSON_THROW_ON_ERROR),
    );
    $response = $kernel->handle($httpRequest);
    $result = ['status' => $response->getStatusCode(), 'body' => trim((string) $response->getContent())];
    $kernel->terminate($httpRequest, $response);

    return $result;
};

$firstPage = $request(['q' => 'amphora', 'language' => 'all', 'page' => 1, 'pageSize' => 20]);
$secondPage = $request(['q' => 'amphora', 'language' => 'all', 'page' => 2, 'pageSize' => 20]);
$groupFilter = $request(['q' => '', 'language' => 'all', 'groups' => [$groupID], 'pageSize' => 80]);
$tagFilter = $request(['q' => '', 'language' => 'all', 'tags' => [$tagID], 'pageSize' => 80]);
$fieldSearch = $request(['q' => 'Catalogue amphora 01', 'field' => 'HIBase.title', 'language' => 'de']);
$trashSearch = $request(['q' => 'Forbidden', 'language' => 'all']);

// A damaged disposable index must be healed without user-visible failure.
file_put_contents($indexPath, '{damaged');
$recovered = $request(['q' => 'Catalogue amphora 01', 'language' => 'all']);

// A stable post-commit mutation event reloads only the changed document and
// publishes the updated index before the next user search.
$indexBeforeMaintenance = json_decode((string) file_get_contents($indexPath), true, 512, JSON_THROW_ON_ERROR);
$firstURL = $entityManager->find(YLURL::class, $firstURLID);
if (!$firstURL instanceof YLURL) {
    throw new RuntimeException('Search fixture URL disappeared.');
}
$contentMutation = $mutationRequest('PATCH', '/api/legacy/updateURL', [
    'id' => $firstURLID,
    'base' => 'YLURL',
    'url' => 'https://example.test/catalogue/1',
    'title' => 'Incrementally indexed kylix',
    'lastAccess' => '2026-08-09',
]);
$indexAfterMaintenance = json_decode((string) file_get_contents($indexPath), true, 512, JSON_THROW_ON_ERROR);
$incrementallyRefreshed = $request(['q' => 'Incrementally indexed kylix', 'field' => 'HIBase.title', 'language' => 'all']);

// Membership changes update facet assignments without reloading every
// document's metadata payload.
$connection = $entityManager->getConnection();
$membershipMutation = $mutationRequest('GET', '/api/legacy/removeFromGroup/'.$firstURLID.'/group/'.$groupID);
$indexAfterMembership = json_decode((string) file_get_contents($indexPath), true, 512, JSON_THROW_ON_ERROR);
$groupFilterAfterMembership = $request(['q' => '', 'language' => 'all', 'groups' => [$groupID], 'pageSize' => 80]);

// The fingerprint remains the final safety net for writes which bypass the
// stable mutation hook entirely.
$connection->update('ylurl', ['title' => 'Fingerprint healed oinochoe'], ['id' => $firstURLID]);
$connection->update('ylbase', ['timestamp' => (int) $connection->fetchOne('SELECT timestamp FROM ylbase WHERE id = :id', ['id' => $firstURLID]) + 1000], ['id' => $firstURLID]);
$selfHealed = $request(['q' => 'Fingerprint healed oinochoe', 'field' => 'HIBase.title', 'language' => 'all']);

$indexCreated = is_file($indexPath);
@unlink($indexPath);
@unlink(dirname($indexPath).'/project-'.$projectID.'.lock');
@rmdir(dirname($indexPath));
$kernel->shutdown();

echo json_encode([
    'ids' => compact('projectID', 'groupID', 'tagID', 'firstURLID'),
    'indexCreated' => $indexCreated,
    'maintenance' => [
        'contentMutation' => $contentMutation,
        'membershipMutation' => $membershipMutation,
        'content' => $indexAfterMaintenance['maintenance'] ?? null,
        'membership' => $indexAfterMembership['maintenance'] ?? null,
        'builtAtPreserved' => $indexBeforeMaintenance['builtAt'] === $indexAfterMaintenance['builtAt'],
        'updatedAtAdvanced' => $indexBeforeMaintenance['updatedAt'] !== $indexAfterMaintenance['updatedAt'],
        'storedMode' => $indexAfterMaintenance['maintenance']['mode'] ?? null,
    ],
    'responses' => compact('firstPage', 'secondPage', 'groupFilter', 'tagFilter', 'fieldSearch', 'trashSearch', 'recovered', 'incrementallyRefreshed', 'groupFilterAfterMembership', 'selfHealed'),
], JSON_THROW_ON_ERROR);
