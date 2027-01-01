<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-project-identity-create-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
	'YENDA_PUBLICATION_ENABLED' => '1',
	'YENDA_PUBLIC_IIIF_ENABLED' => '0',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLUser;
use App\Kernel;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\PublicationDraftRegistrySchema;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Ramsey\Uuid\Uuid;
use Symfony\Component\HttpFoundation\Request;

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $entityManager = $kernel->getContainer()->get('doctrine')->getManager();
    if (!$entityManager instanceof EntityManagerInterface) {
        throw new RuntimeException('Doctrine entity manager unavailable.');
    }
    $entityManager->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($entityManager))->createSchema($entityManager->getMetadataFactory()->getAllMetadata());
    $connection = $entityManager->getConnection();
    $services = $kernel->getContainer()->get('test.service_container');
    $schema = $services->get(ProjectIdentityRegistrySchema::class);
    $registry = $services->get(ProjectIdentityRegistry::class);
    if (!$schema instanceof ProjectIdentityRegistrySchema || !$registry instanceof ProjectIdentityRegistry) {
        throw new RuntimeException('Project identity services unavailable.');
    }
    $sysop = new YLUser('System', 'Operator', 'sysop@example.test', 'sysop', 'sysop-secret');
    $admin = new YLUser('Project', 'Admin', 'admin@example.test', 'admin', 'admin-secret');
    $entityManager->persist($sysop);
    $entityManager->persist($admin);
    $entityManager->flush();

    $request = static function (string $method, string $path) use ($kernel): array {
        $httpRequest = Request::create('https://app.example.org'.$path, $method, server: [
            'REMOTE_ADDR' => '2001:db8:44::1',
            'HTTPS' => 'on',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('sysop:sysop-secret'),
        ]);
        $response = $kernel->handle($httpRequest);
        $body = json_decode((string) $response->getContent(), true);
        $result = ['status' => $response->getStatusCode(), 'body' => $body];
        $kernel->terminate($httpRequest, $response);

        return $result;
    };

    $beforeUnavailable = (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject');
    $unavailable = $request('POST', '/api/legacy/sysopCreateProject/admin/language/de');
    $enabledAbsentFailsAtomically = $unavailable['status'] === 500
        && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject') === $beforeUnavailable;
    $schema->install();

    $created = $request('POST', '/api/legacy/sysopCreateProject/admin/language/de');
    $projectId = (int) ($created['body']['id'] ?? 0);
    $identity = $registry->getForLocalProject($projectId);
    $legacyResponseUnchanged = is_array($created['body'])
        && !array_key_exists('projectUuid', $created['body'])
        && !array_key_exists('project_uuid', $created['body']);

    $beforeFailureProjects = (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject');
    $beforeFailureIdentities = (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity');
    $connection->executeStatement(
        "CREATE TRIGGER fail_project_identity BEFORE INSERT ON yenda_project_identity BEGIN SELECT RAISE(ABORT, 'fixture identity failure'); END",
    );
    $failed = $request('POST', '/api/legacy/sysopCreateProject/admin/language/en');
    $connection->executeStatement('DROP TRIGGER fail_project_identity');
    $atomicFailure = $failed['status'] === 500
        && (int) $connection->fetchOne('SELECT COUNT(*) FROM ylproject') === $beforeFailureProjects
        && (int) $connection->fetchOne('SELECT COUNT(*) FROM yenda_project_identity') === $beforeFailureIdentities;

	$services->get(PublicationDraftRegistrySchema::class)->install();
    $deleted = $request('DELETE', '/api/legacy/sysopDeleteProject/'.$projectId);
    $retained = $registry->getByProjectUuid((string) $identity?->projectUuid);

    $results = [
        'enabledAbsentSchemaFailsAtomically' => $enabledAbsentFailsAtomically,
        'enabledCreationIsAtomic' => $created['status'] === 200
            && $projectId > 0
            && $identity?->localProjectId === $projectId
            && Uuid::fromString($identity->projectUuid)->getVersion() === 4,
        'legacyResponseUnchanged' => $legacyResponseUnchanged,
        'identityFailureRollsBackProject' => $atomicFailure,
        'deleteRetainsDetachedIdentity' => $deleted['status'] === 200
            && $retained?->localProjectId === null
            && $retained->lifecycleState === ProjectIdentityRegistry::STATE_DETACHED,
    ];
    $failedAssertions = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
    if ($failedAssertions !== []) {
        fwrite(STDERR, 'Failed creation assertions: '.implode(', ', $failedAssertions).PHP_EOL);
        exit(1);
    }
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
}
