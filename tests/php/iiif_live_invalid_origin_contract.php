<?php

declare(strict_types=1);

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'iiif-invalid-origin-secret',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-iiif-invalid-origin-storage',
    'YENDA_CANONICAL_ORIGIN' => 'https://app.example.org/not-an-origin',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLUser;
use App\Kernel;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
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

    $project = new YLProject();
    $project->setQuota(1024);
    $language = new YLLanguage('de');
    $language->setProject($project);
    $project->getLanguages()->add($language);
    $project->setDefaultLanguage($language);
    $sysop = new YLUser('System', 'Operator', 'sysop@example.test', 'sysop', 'sysop-secret');
    $entityManager->persist($project);
    $entityManager->persist($sysop);
    $entityManager->flush();

    $request = Request::create(
        'https://attacker.invalid/api/iiif/3/live/project/'.$project->getId().'/collection',
        'GET',
        server: [
            'REMOTE_ADDR' => '2001:db8::99',
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('sysop:sysop-secret'),
            'HTTP_ACCEPT' => 'application/ld+json',
        ],
    );
    $response = $kernel->handle($request);
    echo json_encode([
        'status' => $response->getStatusCode(),
        'body' => json_decode((string) $response->getContent(), true),
        'cacheControl' => $response->headers->get('Cache-Control'),
    ], JSON_THROW_ON_ERROR);
    $kernel->terminate($request, $response);
} finally {
    $kernel->shutdown();
}
