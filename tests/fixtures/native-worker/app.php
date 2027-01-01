<?php

declare(strict_types=1);

require_once __DIR__.'/database.php';

/** Disposable SQLite or runner-owned socket-only MariaDB. Never an installation database. */
function nativeWorkerFixture(string $root, bool $seed = false): array
{
    if (!str_starts_with($root, realpath(sys_get_temp_dir()).'/yenda-native-worker-') || !is_dir($root) || is_link($root)) {
        throw new RuntimeException('A disposable native-worker fixture directory is required.');
    }
    foreach (['live', 'publications/staging', 'publications/validated', 'publications/revisions', 'publications/blobs/sha256'] as $path) {
        if (!is_dir($root.'/'.$path)) { mkdir($root.'/'.$path, 0700, true); }
    }
    foreach ([
        'APP_ENV' => 'test', 'APP_DEBUG' => '1', 'APP_SECRET' => 'disposable-native-worker-contract',
        'DATABASE_URL' => nativeWorkerDatabaseUrl($root), 'LOCK_DSN' => 'flock', 'TEST_TOKEN' => '',
        'YENDA_STORAGE_DIR' => $root.'/live', 'YENDA_CANONICAL_ORIGIN' => 'http://127.0.0.1:8098',
        'YENDA_PUBLICATION_ENABLED' => '1', 'YENDA_PUBLICATION_ORIGIN' => 'http://127.0.0.1:8098',
        'YENDA_PUBLICATION_STORAGE_DIR' => $root.'/publications', 'YENDA_PUBLICATION_MIN_FREE_BYTES' => '1',
        'YENDA_NATIVE_WORKER_TEST_ROOT' => $root, 'YENDA_RESEARCH_ASSISTANCE_ENABLED' => '0',
        'YENDA_DOCKER_MODE' => '0', 'YENDA_PUBLIC_IIIF_ENABLED' => '0', 'YENDA_PASSWORD_HASH_MIGRATION' => 'off',
    ] as $key => $value) { $_SERVER[$key] = $_ENV[$key] = $value; putenv($key.'='.$value); }
    require_once dirname(__DIR__, 3).'/vendor/autoload.php';
    $kernel = new App\Kernel('test', true); $kernel->boot();
    $container = $kernel->getContainer()->get('test.service_container');
    $em = $container->get('doctrine')->getManager();
    if ($seed) {
        if ($em->getConnection()->createSchemaManager()->listTableNames() !== []) { throw new RuntimeException('Fixture already seeded.'); }
        (new Doctrine\ORM\Tools\SchemaTool($em))->createSchema($em->getMetadataFactory()->getAllMetadata());
        foreach ([App\Service\ProjectIdentityRegistrySchema::class, App\Service\PublicationDraftRegistrySchema::class,
            App\Service\PublicationRevisionRegistrySchema::class, App\Service\PublicationArtifactRegistrySchema::class] as $schema) { $container->get($schema)->install(); }
        $project = new App\Entity\legacy\YLProject(); $project->setQuota(1000000);
        $language = new App\Entity\legacy\YLLanguage('de'); $language->setProject($project); $project->getLanguages()->add($language); $project->setDefaultLanguage($language);
        $user = new App\Entity\legacy\YLUser('Test', 'Operator', 'worker@example.test', 'sysop', 'fixture-only');
        $em->persist($project); $em->persist($user); $em->flush();
        $em->persist(new App\Entity\legacy\YLRole($user, $project, App\Entity\legacy\YL_Roles::ADMIN)); $em->flush();
        $container->get(App\Service\ProjectIdentityRegistry::class)->adoptExistingProject($project->getId(), $user->getId());
        $object = new App\Entity\legacy\YLObject(); $object->setProject($project); $em->persist($object); $em->flush();
        $view = new App\Entity\legacy\YLView('fixture.jpg', 'native-worker-media', 'fixture', $object);
        $view->setProject($project); $view->setLayers(new Doctrine\Common\Collections\ArrayCollection()); $view->setWidth(40); $view->setHeight(20); $em->persist($view); $em->flush();
        $object->addView($view); $object->setDefaultView($view); $em->flush();
        if (nativeWorkerDatabase($root) !== null) {
            $layer = new App\Entity\legacy\YLLayer($view, 20, 40, 60, 0.5, null, 'R;0.1000#0.2000;0.6000#0.2000;0.6000#0.7000;0.1000#0.7000');
            $layer->setProject($project);
            $record = new App\Entity\legacy\YLFlexMetadataRecord('de', $layer);
            $record->addEntry(new App\Entity\legacy\YLKeyValue('default.title', "{#}literal{#}<p>Ägypten — 𓀀<br>  unverändert</p>\n"));
            $layer->getMetadata()->add($record);
            $em->persist($layer); $em->persist($record); $em->flush();
        }
        $path = App\Repository\YendaStorageManager::getHiRes($view); mkdir(dirname($path), 0700, true);
        $image = imagecreatetruecolor(40, 20); imagefill($image, 0, 0, imagecolorallocate($image, 80, 70, 110)); imagejpeg($image, $path, 90);
        copy($path, App\Repository\YendaStorageManager::getOriginal($view));
        $drafts = $container->get(App\Service\PublicationDraftRegistry::class); $rights = $container->get(App\Service\PublicationRightsReviewService::class);
        $publication = $drafts->createPublication($project->getId(), $user->getId()); $uuid = $publication['publicationUuid'];
        $version = $drafts->setLabelAndSummary($uuid, $user->getId(), 1, ['de' => 'Privater Worker-Test'])['version'];
        $version = $drafts->seedObjects($uuid, $user->getId(), $version, [$object->getUUID()])['version'];
        $version = $rights->setPublicationRights($uuid, $user->getId(), $version, ['rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null,
            'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'], 'provider' => ['reviewState' => 'REVIEWED_ABSENT'], 'homepages' => ['reviewState' => 'REVIEWED_ABSENT']])['version'];
        $review = $rights->previewBulkViewRights($uuid, $user->getId()); $version = $rights->bulkConfirmViewRights($uuid, $user->getId(), $version, $review['viewUuids'])['version'];
        file_put_contents($root.'/fixture.json', json_encode(['projectId' => $project->getId(), 'ownerUserId' => $user->getId(), 'viewId' => $view->getId(), 'publicationUuid' => $uuid, 'draftVersion' => $version], JSON_THROW_ON_ERROR));
    }
    $runtime = new App\Service\NativeBackgroundWorker(__DIR__, 'test');
    $exports = new App\Service\LegacyExportJobStore($root.'/exports'); $previews = new App\Service\PublicationPreviewJobStore($root.'/previews');
    $logger = new Psr\Log\NullLogger();
    $exportManager = new App\Service\LegacyExportJobManager($container->get('doctrine'), $exports,
        new App\Service\LegacyLayerThumbnailRenderer($logger), $logger, __DIR__, 'test', null, 'detached', $runtime);
    $previewManager = new App\Service\PublicationPreviewJobManager($previews, $container->get(App\Service\PublicationRevisionMaterializer::class), $logger, __DIR__, 'test', 'detached', $runtime);
    return compact('kernel', 'container', 'em', 'runtime', 'exports', 'previews', 'exportManager', 'previewManager');
}
