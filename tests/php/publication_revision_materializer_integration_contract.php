<?php

declare(strict_types=1);

$root = realpath(sys_get_temp_dir()).'/yenda-materializer-integration-'.bin2hex(random_bytes(6));
$publicationStorage = $root.'/publications';
foreach (['live', 'publications/staging', 'publications/validated', 'publications/revisions', 'publications/blobs', 'publications/blobs/sha256'] as $directory) { mkdir($root.'/'.$directory, 0700, true); chmod($root.'/'.$directory, 0700); }
$environment = [
    'APP_ENV' => 'test', 'APP_DEBUG' => '1', 'APP_SECRET' => 'materializer-contract', 'DATABASE_URL' => 'sqlite:///:memory:', 'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $root.'/live', 'YENDA_CANONICAL_ORIGIN' => 'http://127.0.0.1:8098',
	'YENDA_PUBLICATION_ENABLED' => '1', 'YENDA_PUBLIC_IIIF_ENABLED' => '1', 'YENDA_PUBLICATION_ORIGIN' => 'http://127.0.0.1:8098',
    'YENDA_PUBLICATION_STORAGE_DIR' => $publicationStorage, 'YENDA_PUBLICATION_MIN_FREE_BYTES' => '1',
];
foreach ($environment as $name => $value) { $_SERVER[$name] = $_ENV[$name] = $value; putenv($name.'='.$value); }
require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Repository\YendaStorageManager;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use App\Service\PublicationArtifactRegistryReadiness;
use App\Service\PublicationArtifactRegistrySchema;
use App\Service\PublicationDraftRegistry;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationRevisionBuildService;
use App\Service\PublicationRevisionAccessService;
use App\Service\PublicationRevisionException;
use App\Service\PublicationRevisionMaterializer;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\PublicationRevisionSealService;
use App\Service\PublicationRevisionStorage;
use App\Service\PublicationRightsReviewService;
use App\Service\PublicationPreviewJobManager;
use App\Service\PublicationPreviewJobStore;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Ramsey\Uuid\Uuid;
use Psr\Log\NullLogger;
use Symfony\Component\HttpFoundation\Request;

$remove = static function (string $directory) use (&$remove): void {
    if (!is_dir($directory)) { return; } @chmod($directory, 0700);
    foreach (scandir($directory) ?: [] as $entry) { if ($entry === '.' || $entry === '..') { continue; } $path = $directory.'/'.$entry; if (is_dir($path) && !is_link($path)) { $remove($path); } else { @chmod($path, 0600); @unlink($path); } }
    @rmdir($directory);
};
$writeJpeg = static function (string $path, int $red): void {
    if (!is_dir(dirname($path))) { mkdir(dirname($path), 0700, true); }
    $image = imagecreatetruecolor(40, 20); imagefill($image, 0, 0, imagecolorallocate($image, $red, 70, 110)); imagejpeg($image, $path, 90);
};
$kernel = new Kernel('test', true);
try {
    $kernel->boot(); $container = $kernel->getContainer()->get('test.service_container');
    $em = $container->get('doctrine')->getManager(); if (!$em instanceof EntityManagerInterface) { throw new RuntimeException('Entity manager unavailable.'); }
    $em->getConfiguration()->getMetadataCache()?->clear(); (new SchemaTool($em))->createSchema($em->getMetadataFactory()->getAllMetadata());
    $container->get(ProjectIdentityRegistrySchema::class)->install();
    $container->get(PublicationDraftRegistrySchema::class)->install();
    $container->get(PublicationRevisionRegistrySchema::class)->install();
    $container->get(PublicationArtifactRegistrySchema::class)->install();

    $project = new YLProject(); $project->setQuota(1000000); $language = new YLLanguage('de'); $language->setProject($project); $project->getLanguages()->add($language); $project->setDefaultLanguage($language);
    $admin = new YLUser('Ada', 'Admin', 'ada@example.test', 'ada', 'fixture-only-password'); $sysop = new YLUser('System', 'Operator', 'sysop@example.test', 'sysop', 'fixture-only-password');
    $user = new YLUser('Una', 'User', 'user@example.test', 'user', 'fixture-only-password'); $guest = new YLUser('Gus', 'Guest', 'guest@example.test', 'guest', 'fixture-only-password'); $outsider = new YLUser('Otto', 'Outside', 'outside@example.test', 'outside', 'fixture-only-password');
    $em->persist($project); foreach ([$admin, $sysop, $user, $guest, $outsider] as $account) { $em->persist($account); } $em->flush();
    $em->persist(new YLRole($admin, $project, YL_Roles::ADMIN)); $em->persist(new YLRole($user, $project, YL_Roles::USER)); $em->persist(new YLRole($guest, $project, YL_Roles::GUEST)); $em->flush();
    $projectId = $project->getId();
    $identity = $container->get(ProjectIdentityRegistry::class)->adoptExistingProject($projectId, $sysop->getId());
    $object = new YLObject('10101010-1010-4010-8010-101010101010'); $object->setProject($project); $em->persist($object); $em->flush();
    $view = new YLView('source.jpg', 'materializer-media', 'integration', $object, '20202020-2020-4020-8020-202020202020'); $view->setLayers(new ArrayCollection()); $view->setProject($project); $view->setWidth(40); $view->setHeight(20); $em->persist($view); $em->flush(); $object->addView($view); $object->setDefaultView($view); $em->flush();
    $layer = new YLLayer($view, 10, 20, 30, 0.5, '30303030-3030-4030-8030-303030303030', 'R;0.1#0.1;0.8#0.1;0.8#0.8;0.1#0.8'); $layer->setProject($project); $em->persist($layer); $em->flush(); $view->setSortOrder((string) $layer->getId()); $em->flush();
    $unselected = new YLObject('40404040-4040-4040-8040-404040404040'); $unselected->setProject($project); $em->persist($unselected); $em->flush();
    $mediaPath = YendaStorageManager::getHiRes($view); $writeJpeg($mediaPath, 80);

    $drafts = $container->get(PublicationDraftRegistry::class); $rights = $container->get(PublicationRightsReviewService::class);
    $publication = $drafts->createPublication($projectId, $admin->getId()); $publicationUuid = $publication['publicationUuid'];
    $version = $drafts->setLabelAndSummary($publicationUuid, $admin->getId(), 1, ['de' => 'Private Kandidaten'])['version'];
    $version = $drafts->seedObjects($publicationUuid, $admin->getId(), $version, [$object->getUUID()])['version'];
    $version = $rights->setPublicationRights($publicationUuid, $admin->getId(), $version, ['rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null, 'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'], 'provider' => ['reviewState' => 'REVIEWED_ABSENT'], 'homepages' => ['reviewState' => 'REVIEWED_ABSENT']])['version'];
    $preview = $rights->previewBulkViewRights($publicationUuid, $admin->getId()); $version = $rights->bulkConfirmViewRights($publicationUuid, $admin->getId(), $version, $preview['viewUuids'])['version'];

    $materializer = $container->get(PublicationRevisionMaterializer::class); $builder = $container->get(PublicationRevisionBuildService::class); $storage = $container->get(PublicationRevisionStorage::class);
    $access = $container->get(PublicationRevisionAccessService::class); $seals = $container->get(PublicationRevisionSealService::class);
    $results = [];
    $first = $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId()); $firstUuid = $first['revision']['revisionUuid'];
    $results['completeBuildReachesOnlyValidated'] = $first['revision']['state'] === 'VALIDATED' && is_dir($storage->validatedPath($firstUuid)) && !file_exists($storage->sealedPath($firstUuid));
    $results['validatedCandidateIsReadOnlyToNormalOperations'] = (fileperms($storage->validatedPath($firstUuid)) & 0777) === 0500 && (fileperms($storage->validatedPath($firstUuid).'/collection.json') & 0777) === 0400;
    $collisionStaging = $storage->createStaging($firstUuid);
    $results['atomicPromotionNeverReplacesCandidate'] = (static function () use ($storage, $collisionStaging, $firstUuid): bool { try { $storage->promoteToValidated($collisionStaging, $firstUuid); } catch (Throwable) { return true; } return false; })();
    $storage->removeStaging($collisionStaging);
    $results['exactSourcePassAndPerformanceEvidence'] = $first['performance']['sourceImagePassesPerView'] === ['t4d1PreBuild' => 4, 't4d2StagingCopy' => 2, 't4d2FinalRevalidation' => 2, 'total' => 8] && $first['performance']['counts'] === ['objects' => 1, 'views' => 1, 'layers' => 1] && $first['performance']['mediaBytes'] > 0;
    $candidateDigestBefore = hash_file('sha256', $storage->validatedPath($firstUuid).'/collection.json');
    $candidateBytesBefore = file_get_contents($storage->validatedPath($firstUuid).'/collection.json');
    $privateValidated = $access->json($publicationUuid, $firstUuid, $admin->getId(), 'collection.json', 'collection');
    $privateImage = $access->image($publicationUuid, $firstUuid, $guest->getId(), $view->getUUID());
    $validatedSummary = $access->summary($projectId, $publicationUuid, $firstUuid, $admin->getId());
    $dereferenceAll = static function (string $rootPath) use ($access, $publicationUuid, $firstUuid, $admin): array {
        $document = json_decode((string) file_get_contents($rootPath.'/integrity.json'), true, 512, JSON_THROW_ON_ERROR); $digests = [];
        foreach ($document['artifacts'] as $entry) {
            $path = (string) $entry['path'];
            if (($entry['kind'] ?? null) === 'image') {
                if (preg_match('/\Aview\/([0-9a-f-]{36})\/image\/full\.jpg\z/D', $path, $match) !== 1) { return []; }
                $resource = $access->image($publicationUuid, $firstUuid, $admin->getId(), $match[1]); $digests[$path] = hash_file('sha256', $resource['path']);
            } elseif (($entry['kind'] ?? null) === 'research-graph') {
				$resource = $access->graph($publicationUuid, $firstUuid, $admin->getId());
				if ($resource['bytes'] !== file_get_contents($rootPath.'/'.$path)) { return []; }
				$digests[$path] = hash('sha256', $resource['bytes']);
			} else {
                $resource = $access->json($publicationUuid, $firstUuid, $admin->getId(), $path, (string) $entry['kind']);
                if ($resource['bytes'] !== file_get_contents($rootPath.'/'.$path)) { return []; }
                $digests[$path] = hash('sha256', $resource['bytes']);
            }
        }
        ksort($digests); return $digests;
    };
    $validatedResourceDigests = $dereferenceAll($storage->validatedPath($firstUuid));
    $results['validatedRevisionDereferencesExactStoredBytes'] = $privateValidated['bytes'] === $candidateBytesBefore && $validatedSummary['state'] === 'VALIDATED' && $validatedSummary['integrityState'] === 'VERIFIED' && hash_file('sha256', $privateImage['path']) === hash_file('sha256', $mediaPath);
    $results['everyMaterializedResourceDereferencesWhileValidated'] = count($validatedResourceDigests) === $validatedSummary['counts']['artifacts'];
    $results['wrongPublicationAndProjectScopeStayPrivate'] = (static function () use ($access, $publicationUuid, $firstUuid, $admin, $projectId): bool {
        try { $access->json('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', $firstUuid, $admin->getId(), 'collection.json', 'collection'); return false; } catch (PublicationRevisionException $exception) { if ($exception->statusCode !== 404) { return false; } }
        try { $access->summary($projectId + 999, $publicationUuid, $firstUuid, $admin->getId()); return false; } catch (PublicationRevisionException $exception) { return $exception->statusCode === 404; }
    })();
    $liveMediaBeforeSeal = file_get_contents($mediaPath); $candidateMediaDigest = hash_file('sha256', $privateImage['path']);
    $em->getConnection()->update('yllayer', ['polygons' => 'F;0.2#0.2;0.5#0.2;0.4#0.6'], ['id' => $layer->getId()]); $writeJpeg($mediaPath, 190);
    $version = $drafts->setLabelAndSummary($publicationUuid, $admin->getId(), $version, ['de' => 'Nach Kandidatenprüfung geändert'])['version'];
    $results['validatedBytesIgnoreLaterLiveEdits'] = hash_file('sha256', $storage->validatedPath($firstUuid).'/collection.json') === $candidateDigestBefore;
    $sealed = $seals->seal($projectId, $publicationUuid, $firstUuid, $first['integrity']['revisionDigest'], $admin->getId());
    $privateSealed = $access->json($publicationUuid, $firstUuid, $admin->getId(), 'collection.json', 'collection');
    $sealedResourceDigests = $dereferenceAll($storage->sealedPath($firstUuid));
    $results['deliberateSealMovesAndPreservesExactBytes'] = $sealed['state'] === 'SEALED' && !$sealed['alreadySealed'] && !file_exists($storage->validatedPath($firstUuid)) && is_dir($storage->sealedPath($firstUuid)) && file_get_contents($storage->sealedPath($firstUuid).'/collection.json') === $candidateBytesBefore && $privateSealed['bytes'] === $candidateBytesBefore && $sealedResourceDigests === $validatedResourceDigests;
    $results['draftLayerAndMediaDriftDoNotChangeOrBlockExactSeal'] = hash_file('sha256', $privateImage['path']) === $candidateMediaDigest && hash_file('sha256', $mediaPath) !== $candidateMediaDigest;
    $em->getConnection()->update('yllayer', ['polygons' => $layer->getPolygons()], ['id' => $layer->getId()]); file_put_contents($mediaPath, $liveMediaBeforeSeal);
    $retrySeal = $seals->seal($projectId, $publicationUuid, $firstUuid, $first['integrity']['revisionDigest'], $admin->getId());
    $results['exactSealRetryIsBoundedAndIdempotent'] = $retrySeal['alreadySealed'] === true && $builder->getRevision($firstUuid)['state'] === 'SEALED';
    $results['wrongDigestCannotSealOrAlterState'] = (static function () use ($seals, $projectId, $publicationUuid, $firstUuid, $admin, $builder): bool { try { $seals->seal($projectId, $publicationUuid, $firstUuid, str_repeat('0', 64), $admin->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 409 && $builder->getRevision($firstUuid)['state'] === 'SEALED'; } return false; })();
    $sealedCollection = $storage->sealedPath($firstUuid).'/collection.json'; chmod($sealedCollection, 0600); file_put_contents($sealedCollection, $candidateBytesBefore.' ');
    $results['tamperedSealedJsonFailsClosed'] = (static function () use ($access, $publicationUuid, $firstUuid, $admin): bool { try { $access->json($publicationUuid, $firstUuid, $admin->getId(), 'collection.json', 'collection'); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 503; } return false; })();
    file_put_contents($sealedCollection, $candidateBytesBefore); chmod($sealedCollection, 0400);

    foreach (['before_first_json_write', 'mid_json_tree', 'during_media_staging_copy', 'before_cas_install', 'after_cas_install', 'during_integrity_calculation', 'before_final_source_revalidation', 'after_final_source_revalidation', 'before_validated_rename'] as $stage) {
        $failedUuid = null;
        try { $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen) use ($stage): void { if ($seen === $stage) { throw new RuntimeException('injected'); } }); }
        catch (PublicationRevisionException $exception) { $failedUuid = $exception->revisionUuid; }
        $results['failure_'.$stage] = is_string($failedUuid) && $builder->getRevision($failedUuid)['state'] === 'FAILED' && !file_exists($storage->validatedPath($failedUuid)) && !file_exists($storage->sealedPath($failedUuid));
    }

    $renamedUuid = null;
    try { $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen): void { if ($seen === 'after_validated_rename_before_database') { throw new RuntimeException('injected'); } }); }
    catch (PublicationRevisionException $exception) { $renamedUuid = $exception->revisionUuid; }
    $results['renameBeforeDatabaseIsNotTrustedBlindly'] = is_string($renamedUuid) && $builder->getRevision($renamedUuid)['state'] === 'BUILDING' && is_dir($storage->validatedPath($renamedUuid));
    $reconciled = $materializer->reconcile();
    $results['completeRenameCrashReconcilesByIntegrity'] = $reconciled['recovered'] === 1 && $builder->getRevision((string) $renamedUuid)['state'] === 'VALIDATED';

    $sealCrashUuid = (string) $renamedUuid;
    $sealCrashDigest = $access->summary($projectId, $publicationUuid, $sealCrashUuid, $admin->getId())['revisionDigest'];
    try { $seals->seal($projectId, $publicationUuid, $sealCrashUuid, $sealCrashDigest, $admin->getId(), static function (string $stage): void { if ($stage === 'after_seal_rename_before_database') { throw new RuntimeException('injected'); } }); } catch (PublicationRevisionException) {}
    $sealDryRun = $seals->reconcile(100, false); $sealApplied = $seals->reconcile(100, true);
    $results['renameBeforeSealDatabaseRequiresExplicitRecovery'] = $builder->getRevision($sealCrashUuid)['state'] === 'SEALED' && $sealDryRun['recoverable'] >= 1 && $sealDryRun['recovered'] === 0 && $sealApplied['recovered'] >= 1 && is_dir($storage->sealedPath($sealCrashUuid)) && !file_exists($storage->validatedPath($sealCrashUuid));

    $afterDatabaseUuid = null;
    try { $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen): void { if ($seen === 'after_database_validated') { throw new RuntimeException('injected'); } }); }
    catch (PublicationRevisionException $exception) { $afterDatabaseUuid = $exception->revisionUuid; }
    $results['postDatabaseCrashLeavesCompleteValidatedCandidate'] = is_string($afterDatabaseUuid) && $builder->getRevision($afterDatabaseUuid)['state'] === 'VALIDATED' && is_dir($storage->validatedPath($afterDatabaseUuid));

    $afterDatabaseDigest = $access->summary($projectId, $publicationUuid, (string) $afterDatabaseUuid, $admin->getId())['revisionDigest'];
    $targetPath = $storage->sealedPath((string) $afterDatabaseUuid); mkdir($targetPath, 0700);
    $results['existingSealTargetFailsClosed'] = (static function () use ($seals, $projectId, $publicationUuid, $afterDatabaseUuid, $afterDatabaseDigest, $admin): bool { try { $seals->seal($projectId, $publicationUuid, (string) $afterDatabaseUuid, $afterDatabaseDigest, $admin->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 409; } return false; })();
    rmdir($targetPath);
    $results['ordinaryUserCannotSealAtServiceBoundary'] = (static function () use ($seals, $projectId, $publicationUuid, $afterDatabaseUuid, $afterDatabaseDigest, $user): bool { try { $seals->seal($projectId, $publicationUuid, (string) $afterDatabaseUuid, $afterDatabaseDigest, $user->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 403; } return false; })();
    $preSealCrashStates = [];
    foreach (['before_seal_verification', 'after_seal_verification_before_rename'] as $sealStage) {
        try { $seals->seal($projectId, $publicationUuid, (string) $afterDatabaseUuid, $afterDatabaseDigest, $sysop->getId(), static function (string $seen) use ($sealStage): void { if ($seen === $sealStage) { throw new RuntimeException('injected'); } }); } catch (PublicationRevisionException) {}
        $preSealCrashStates[] = $builder->getRevision((string) $afterDatabaseUuid)['state'] === 'VALIDATED' && is_dir($storage->validatedPath((string) $afterDatabaseUuid)) && !file_exists($storage->sealedPath((string) $afterDatabaseUuid));
    }
    try { $seals->seal($projectId, $publicationUuid, (string) $afterDatabaseUuid, $afterDatabaseDigest, $sysop->getId(), static function (string $seen): void { if ($seen === 'before_sealed_database_commit') { throw new RuntimeException('injected'); } }); } catch (PublicationRevisionException) {}
    $preCommitDryRun = $seals->reconcile(100, false); $preCommitRepair = $seals->reconcile(100, true);
    $results['sealVerificationAndPreCommitCrashesFailClosedAndRecover'] = !in_array(false, $preSealCrashStates, true) && $preCommitDryRun['recoverable'] >= 1 && $preCommitRepair['recovered'] >= 1 && $builder->getRevision((string) $afterDatabaseUuid)['state'] === 'SEALED';

    $databaseFailureBuild = $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId()); $databaseFailureUuid = $databaseFailureBuild['revision']['revisionUuid'];
    $em->getConnection()->executeStatement("CREATE TRIGGER fail_seal_transition BEFORE UPDATE OF lifecycle_state ON yenda_publication_revision WHEN NEW.lifecycle_state = 'SEALED' BEGIN SELECT RAISE(FAIL, 'injected seal DB failure'); END");
    try { $seals->seal($projectId, $publicationUuid, $databaseFailureUuid, $databaseFailureBuild['integrity']['revisionDigest'], $admin->getId()); } catch (PublicationRevisionException) {}
    $em->getConnection()->executeStatement('DROP TRIGGER fail_seal_transition');
    $databaseFailureDryRun = $seals->reconcile(100, false); $databaseFailureRepair = $seals->reconcile(100, true);
    $results['databaseSealTransitionFailureRollsBackThenExplicitlyRecovers'] = $databaseFailureDryRun['recoverable'] >= 1 && $databaseFailureRepair['recovered'] >= 1 && $builder->getRevision($databaseFailureUuid)['state'] === 'SEALED';

    $postCommitBuild = $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId()); $postCommitUuid = $postCommitBuild['revision']['revisionUuid'];
    try { $seals->seal($projectId, $publicationUuid, $postCommitUuid, $postCommitBuild['integrity']['revisionDigest'], $admin->getId(), static function (string $seen): void { if ($seen === 'after_sealed_database_commit') { throw new RuntimeException('injected'); } }); } catch (PublicationRevisionException) {}
    $postCommitRetry = $seals->seal($projectId, $publicationUuid, $postCommitUuid, $postCommitBuild['integrity']['revisionDigest'], $admin->getId());
    $results['postCommitCrashIsSealedAndExactRetryIsIdempotent'] = $builder->getRevision($postCommitUuid)['state'] === 'SEALED' && $postCommitRetry['alreadySealed'] === true && is_dir($storage->sealedPath($postCommitUuid));

    $sourceDriftUuid = null;
    try { $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen) use ($em, $layer): void { if ($seen === 'before_final_source_revalidation') { $em->getConnection()->update('yllayer', ['polygons' => 'F;0.2#0.2;0.7#0.2;0.4#0.7'], ['id' => $layer->getId()]); } }); }
    catch (PublicationRevisionException $exception) { $sourceDriftUuid = $exception->revisionUuid; }
    $results['selectedSourceDriftFailsWithoutPatch'] = is_string($sourceDriftUuid) && $builder->getRevision($sourceDriftUuid)['state'] === 'FAILED' && $builder->getRevision($sourceDriftUuid)['failureReason'] === 'SOURCE_CHANGED_DURING_BUILD';
    $em->getConnection()->update('yllayer', ['polygons' => $layer->getPolygons()], ['id' => $layer->getId()]);

    $originalMedia = file_get_contents($mediaPath); $mediaDriftUuid = null;
    try { $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen) use ($writeJpeg, $mediaPath): void { if ($seen === 'before_final_source_revalidation') { $writeJpeg($mediaPath, 180); } }); }
    catch (PublicationRevisionException $exception) { $mediaDriftUuid = $exception->revisionUuid; }
    $results['selectedMediaDriftFailsWithoutPatch'] = is_string($mediaDriftUuid) && $builder->getRevision($mediaDriftUuid)['state'] === 'FAILED' && $builder->getRevision($mediaDriftUuid)['failureReason'] === 'MEDIA_CHANGED_DURING_BUILD';
    file_put_contents($mediaPath, $originalMedia);

    $unselectedBuild = $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen) use ($em, $unselected): void { if ($seen === 'before_final_source_revalidation') { $em->getConnection()->update('ylobject', ['sortorder' => 'unselected-change'], ['id' => $unselected->getId()]); } });
    $results['unselectedLiveEditDoesNotInvalidate'] = $unselectedBuild['revision']['state'] === 'VALIDATED';

    $layerOrder = [$layer->getId()]; $fixtureLayers = [];
    for ($index = 1; $index < 202; ++$index) {
        $fixtureLayer = new YLLayer($view, 30, 70, 110, 0.4, Uuid::uuid4()->toString(), 'F;0.1#0.1;0.3#0.1;0.2#0.3');
        $fixtureLayer->setProject($project); $em->persist($fixtureLayer);
        $fixtureLayers[] = $fixtureLayer;
    }
    $em->flush();
    foreach ($fixtureLayers as $fixtureLayer) { $layerOrder[] = $fixtureLayer->getId(); }
    $em->getConnection()->update('ylview', ['sortorder' => implode(',', $layerOrder)], ['id' => $view->getId()]);
    $largePublication = $drafts->createPublication($projectId, $admin->getId()); $largePublicationUuid = $largePublication['publicationUuid'];
    $largeVersion = $drafts->setLabelAndSummary($largePublicationUuid, $admin->getId(), 1, ['de' => 'Großer Buildvertrag'])['version'];
    $largeVersion = $drafts->seedObjects($largePublicationUuid, $admin->getId(), $largeVersion, [$object->getUUID()])['version'];
    $largeVersion = $rights->setPublicationRights($largePublicationUuid, $admin->getId(), $largeVersion, ['rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null, 'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'], 'provider' => ['reviewState' => 'REVIEWED_ABSENT'], 'homepages' => ['reviewState' => 'REVIEWED_ABSENT']])['version'];
    $largePreview = $rights->previewBulkViewRights($largePublicationUuid, $admin->getId()); $largeVersion = $rights->bulkConfirmViewRights($largePublicationUuid, $admin->getId(), $largeVersion, $largePreview['viewUuids'])['version'];
    $large = $materializer->materialize($projectId, $largePublicationUuid, $largeVersion, $admin->getId());
    $results['representativeLargeBuildIsBoundedAndRecorded'] = $large['revision']['state'] === 'VALIDATED'
        && $large['performance']['counts'] === ['objects' => 1, 'views' => 1, 'layers' => 202]
        && $large['performance']['annotationCount'] === 203 && $large['performance']['jsonArtifactCount'] >= 208
        && $large['performance']['mediaBytes'] > 0 && $large['performance']['sourceQueryCount'] <= 24
        && $large['performance']['incrementalSourceMemory'] < 64 * 1024 * 1024 && $large['performance']['peakMemoryDelta'] < 128 * 1024 * 1024
        && $large['performance']['elapsedMilliseconds'] >= 0 && $large['performance']['sourceImagePassesPerView']['total'] === 8
        && $large['performance']['casReused'] === 1;
	$jobStore = new PublicationPreviewJobStore($root.'/preview-jobs');
	$jobManager = new PublicationPreviewJobManager($jobStore, $materializer, new NullLogger(), dirname(__DIR__, 2), 'test');
	$jobId = str_repeat('a', 32); $now = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format(DATE_ATOM);
	$jobState = ['id' => $jobId, 'projectId' => $projectId, 'publicationUuid' => $largePublicationUuid, 'draftVersion' => $largeVersion, 'ownerUserId' => $admin->getId(), 'status' => 'queued', 'phase' => 'queued', 'progress' => 0, 'completedItems' => 0, 'totalItems' => null, 'cancelRequested' => false, 'revisionUuid' => null, 'revisionDigest' => null, 'failureReason' => null, 'performance' => null, 'createdAt' => $now, 'updatedAt' => $now, 'completedAt' => null];
	$firstExclusiveJob = $jobStore->createIfNoActive($jobId, $largePublicationUuid, $jobState);
	$secondExclusiveJob = $jobStore->createIfNoActive(str_repeat('c', 32), $largePublicationUuid, array_replace($jobState, ['id' => str_repeat('c', 32)]));
	$results['backgroundPreviewCreationIsPublicationExclusive'] = ($firstExclusiveJob['id'] ?? null) === $jobId && $secondExclusiveJob === null;
	$jobManager->run($jobId); $readyJob = $jobManager->get($jobId, $admin->getId());
	$results['backgroundPreviewReportsBoundedProgressAndResult'] = ($readyJob['status'] ?? null) === 'ready' && ($readyJob['progress'] ?? null) === 100
		&& is_string($readyJob['revisionUuid'] ?? null) && (int) ($readyJob['performance']['sourceReadBytes'] ?? 0) > 0;
	$cancelId = str_repeat('b', 32);
	$jobStore->create($cancelId, ['id' => $cancelId, 'projectId' => $projectId, 'publicationUuid' => $largePublicationUuid, 'draftVersion' => $largeVersion, 'ownerUserId' => $admin->getId(), 'status' => 'queued', 'phase' => 'queued', 'progress' => 0, 'completedItems' => 0, 'totalItems' => null, 'cancelRequested' => true, 'revisionUuid' => null, 'revisionDigest' => null, 'failureReason' => null, 'performance' => null, 'createdAt' => $now, 'updatedAt' => $now, 'completedAt' => null]);
	$jobManager->run($cancelId); $cancelledJob = $jobManager->get($cancelId, $admin->getId());
	$results['backgroundPreviewCancellationLeavesNoReadyRevision'] = ($cancelledJob['status'] ?? null) === 'cancelled' && ($cancelledJob['cancellable'] ?? true) === false;
    $results['readinessAndRegistryAgree'] = $container->get(PublicationArtifactRegistryReadiness::class)->check()['ok'] && (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision_integrity') >= 4;
    $corruptCandidateUuid = null;
    try { $materializer->materialize($projectId, $publicationUuid, $version, $admin->getId(), static function (string $seen): void { if ($seen === 'after_validated_rename_before_database') { throw new RuntimeException('injected'); } }); }
    catch (PublicationRevisionException $exception) { $corruptCandidateUuid = $exception->revisionUuid; }
    $corruptCandidate = is_string($corruptCandidateUuid) ? $storage->validatedPath($corruptCandidateUuid) : '';
    if (is_string($corruptCandidateUuid) && is_file($corruptCandidate.'/collection.json')) { chmod($corruptCandidate.'/collection.json', 0600); file_put_contents($corruptCandidate.'/collection.json', '{}'); $em->getConnection()->executeStatement('UPDATE yenda_publication_revision SET lease_expires_at = 1 WHERE lower(hex(revision_uuid)) = :uuid', ['uuid' => str_replace('-', '', $corruptCandidateUuid)]); }
    $failedReconciliation = $materializer->reconcile();
    $results['databaseCandidateMismatchFailsClosed'] = is_string($corruptCandidateUuid) && $failedReconciliation['recovered'] === 0 && $failedReconciliation['failed'] === 1 && $builder->getRevision($corruptCandidateUuid)['state'] === 'FAILED' && !file_exists($storage->sealedPath($corruptCandidateUuid));
    $results['researchAndMediaRemainAuthoritative'] = (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yllayer WHERE id = :id', ['id' => $layer->getId()]) === 1 && hash_file('sha256', $mediaPath) === hash('sha256', $originalMedia);

    $request = static function (string $method, string $path, ?string $cookie = null, ?string $body = null, array $headers = []) use ($kernel): array {
        $server = ['REMOTE_ADDR' => '2001:db8::44', 'CONTENT_TYPE' => 'application/json']; $cookies = [];
        if ($cookie !== null) { [$name, $value] = array_pad(explode('=', $cookie, 2), 2, ''); if ($name !== '') { $cookies[$name] = rawurldecode($value); } }
        foreach ($headers as $name => $value) { if (strtolower($name) === 'content-type') { $server['CONTENT_TYPE'] = $value; } else { $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value; } }
        $httpRequest = Request::create('http://127.0.0.1:8098'.$path, $method, cookies: $cookies, server: $server, content: $body);
        $response = $kernel->handle($httpRequest); $responseCookie = $cookie;
        foreach ($response->headers->getCookies() as $candidate) { $responseCookie = $candidate->getName().'='.rawurlencode((string) $candidate->getValue()); }
        if ($response instanceof Symfony\Component\HttpFoundation\BinaryFileResponse) { ob_start(); $response->sendContent(); $content = ob_get_clean(); }
        else { $content = $response->getContent(); }
        $result = ['status' => $response->getStatusCode(), 'body' => is_string($content) ? $content : '', 'cookie' => $responseCookie, 'contentType' => $response->headers->get('Content-Type'), 'cacheControl' => $response->headers->get('Cache-Control'), 'cors' => $response->headers->get('Access-Control-Allow-Origin'), 'wwwAuthenticate' => $response->headers->get('WWW-Authenticate'), 'etag' => $response->getEtag(), 'vary' => $response->getVary(), 'contentRange' => $response->headers->get('Content-Range'), 'lastModified' => $response->headers->get('Last-Modified')];
        $kernel->terminate($httpRequest, $response); return $result;
    };
    $login = static function (string $username) use ($request): array {
        $bootstrap = $request('GET', '/api/browser/session'); $bootstrapJson = json_decode($bootstrap['body'], true, 32, JSON_THROW_ON_ERROR);
        $authenticated = $request('POST', '/api/browser/session', $bootstrap['cookie'], json_encode(['username' => $username, 'password' => 'fixture-only-password'], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token' => $bootstrapJson['csrfToken']]);
        $json = json_decode($authenticated['body'], true, 32, JSON_THROW_ON_ERROR); return ['cookie' => $authenticated['cookie'], 'csrf' => $json['csrfToken']];
    };
    $sessions = []; foreach (['ada', 'user', 'guest', 'outside', 'sysop'] as $username) { $sessions[$username] = $login($username); }
    $immutableBase = '/iiif/3/publication/'.$publicationUuid.'/revision/'.$firstUuid;
    $anonymousRevision = $request('GET', $immutableBase.'/collection');
	$anonymousGraph = $request('GET', $immutableBase.'/graph', null, null, ['Accept' => 'application/ld+json']);
	$privateGraph = $request('GET', $immutableBase.'/graph', $sessions['ada']['cookie'], null, ['Accept' => 'application/ld+json']);
    $basicRevision = $request('GET', $immutableBase.'/collection', null, null, ['Authorization' => 'Basic '.base64_encode('ada:fixture-only-password')]);
    $roleReads = []; foreach ($sessions as $username => $session) { $roleReads[$username] = $request('GET', $immutableBase.'/collection', $session['cookie'], null, ['Accept' => 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"']); }
    $jsonNegotiated = $request('GET', $immutableBase.'/collection', $sessions['guest']['cookie'], null, ['Accept' => 'application/json']);
    $unsupportedAccept = $request('GET', $immutableBase.'/collection', $sessions['guest']['cookie'], null, ['Accept' => 'text/html']);
    $hostileHost = $request('GET', $immutableBase.'/collection', $sessions['guest']['cookie'], null, ['Host' => 'attacker.example', 'Accept' => 'application/json']);
    $imageHttp = $request('GET', $immutableBase.'/view/'.$view->getUUID().'/image/full.jpg', $sessions['guest']['cookie'], null, ['Accept' => 'image/jpeg']);
    $unknownEntity = $request('GET', $immutableBase.'/object/'.Uuid::uuid4()->toString().'/manifest', $sessions['ada']['cookie']);
    $omittedLink = $request('GET', $immutableBase.'/layer/'.$layer->getUUID().'/annotation/link', $sessions['ada']['cookie']);
    $omittedTag = $request('GET', $immutableBase.'/layer/'.$layer->getUUID().'/annotation/tag/'.Uuid::uuid4()->toString(), $sessions['ada']['cookie']);
    $malformedRevision = $request('GET', '/iiif/3/publication/'.$publicationUuid.'/revision/not-a-uuid/collection', $sessions['ada']['cookie']);
    $unsupportedMethod = $request('POST', $immutableBase.'/collection', $sessions['ada']['cookie'], '{}', ['X-Yenda-CSRF-Token' => $sessions['ada']['csrf']]);
    $sealPath = '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$firstUuid.'/seal';
    $sealBody = json_encode(['expectedRevisionDigest' => $first['integrity']['revisionDigest']], JSON_THROW_ON_ERROR);
    $missingSealCsrf = $request('POST', $sealPath, $sessions['ada']['cookie'], $sealBody);
    $guestSeal = $request('POST', $sealPath, $sessions['guest']['cookie'], $sealBody, ['X-Yenda-CSRF-Token' => $sessions['guest']['csrf']]);
    $userSeal = $request('POST', $sealPath, $sessions['user']['cookie'], $sealBody, ['X-Yenda-CSRF-Token' => $sessions['user']['csrf']]);
    $adminSealRetry = $request('POST', $sealPath, $sessions['ada']['cookie'], $sealBody, ['X-Yenda-CSRF-Token' => $sessions['ada']['csrf']]);
    $sysopSealRetry = $request('POST', '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$afterDatabaseUuid.'/seal', $sessions['sysop']['cookie'], json_encode(['expectedRevisionDigest' => $afterDatabaseDigest], JSON_THROW_ON_ERROR), ['X-Yenda-CSRF-Token' => $sessions['sysop']['csrf']]);
    $summaryHttp = $request('GET', '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$firstUuid, $sessions['user']['cookie']);
	$results['immutableHttpAuthAndRoleMatrix'] = $anonymousRevision['status'] === 404 && $anonymousRevision['body'] === '' && $anonymousRevision['wwwAuthenticate'] === null && $basicRevision['status'] === 404 && $basicRevision['wwwAuthenticate'] === null && $roleReads['ada']['status'] === 200 && $roleReads['user']['status'] === 200 && $roleReads['guest']['status'] === 200 && $roleReads['sysop']['status'] === 200 && $roleReads['outside']['status'] === 404
		&& $anonymousGraph['status'] === 404 && $privateGraph['status'] === 200 && str_starts_with((string) $privateGraph['contentType'], 'application/ld+json;profile=');
    $results['immutableHttpExactBytesNegotiationAndPrivacy'] = $roleReads['guest']['body'] === $candidateBytesBefore && $jsonNegotiated['body'] === $candidateBytesBefore && $hostileHost['body'] === $candidateBytesBefore && str_starts_with((string) $roleReads['guest']['contentType'], 'application/ld+json') && str_starts_with((string) $jsonNegotiated['contentType'], 'application/json') && $unsupportedAccept['status'] === 406 && $imageHttp['status'] === 200 && $imageHttp['contentType'] === 'image/jpeg' && str_contains((string) $roleReads['guest']['cacheControl'], 'no-store') && str_contains((string) $roleReads['guest']['cacheControl'], 'private') && $roleReads['guest']['cors'] === null && $imageHttp['cors'] === null;
    $results['immutableHttpFailurePathsAreBounded'] = $unknownEntity['status'] === 404 && $unknownEntity['body'] === '' && $omittedLink['status'] === 404 && $omittedTag['status'] === 404 && $malformedRevision['status'] === 404 && $malformedRevision['body'] === '' && $unsupportedMethod['status'] === 405 && $unsupportedMethod['body'] === '';
    $adminSealJson = json_decode($adminSealRetry['body'], true, 32, JSON_THROW_ON_ERROR); $sysopSealJson = json_decode($sysopSealRetry['body'], true, 32, JSON_THROW_ON_ERROR); $summaryJson = json_decode($summaryHttp['body'], true, 32, JSON_THROW_ON_ERROR);
    $results['sealHttpCsrfRoleAndSummaryContract'] = $missingSealCsrf['status'] === 403 && $guestSeal['status'] === 403 && $userSeal['status'] === 403 && $adminSealRetry['status'] === 200 && ($adminSealJson['revision']['alreadySealed'] ?? false) === true && $sysopSealRetry['status'] === 200 && ($sysopSealJson['revision']['alreadySealed'] ?? false) === true && $summaryHttp['status'] === 200 && ($summaryJson['integrityState'] ?? null) === 'VERIFIED';

    $identityRowId = (int) $em->getConnection()->fetchOne('SELECT id FROM yenda_project_identity WHERE local_project_id = :project', ['project' => $projectId]);
    $em->getConnection()->update('yenda_project_identity', ['lifecycle_state' => ProjectIdentityRegistry::STATE_DETACHED, 'local_project_id' => null], ['id' => $identityRowId]);
    $results['detachedProjectIdentityFailsPrivateAccessClosed'] = (static function () use ($access, $projectId, $publicationUuid, $firstUuid, $admin): bool { try { $access->summary($projectId, $publicationUuid, $firstUuid, $admin->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 404; } return false; })();
    $em->getConnection()->update('yenda_project_identity', ['lifecycle_state' => ProjectIdentityRegistry::STATE_ACTIVE, 'local_project_id' => $projectId], ['id' => $identityRowId]);

    $publicationRowId = (int) $em->getConnection()->fetchOne('SELECT id FROM '.PublicationDraftRegistrySchema::PUBLICATION.' WHERE lower(hex(publication_uuid)) = :uuid', ['uuid' => str_replace('-', '', $publicationUuid)]);
    $em->getConnection()->update(PublicationDraftRegistrySchema::PUBLICATION, ['lifecycle_state' => 'DISCARDED'], ['id' => $publicationRowId]);
    $inactivePublicationDenied = (static function () use ($access, $projectId, $publicationUuid, $firstUuid, $admin): bool { try { $access->summary($projectId, $publicationUuid, $firstUuid, $admin->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 404; } return false; })();
    $em->getConnection()->update(PublicationDraftRegistrySchema::PUBLICATION, ['lifecycle_state' => 'ACTIVE'], ['id' => $publicationRowId]);
    $revisionRowId = (int) $em->getConnection()->fetchOne('SELECT id FROM '.PublicationRevisionRegistrySchema::REVISION.' WHERE lower(hex(revision_uuid)) = :uuid', ['uuid' => str_replace('-', '', $firstUuid)]);
    $em->getConnection()->update(PublicationRevisionRegistrySchema::REVISION, ['schema_version' => 99], ['id' => $revisionRowId]);
    $schemaMismatchDenied = (static function () use ($access, $projectId, $publicationUuid, $firstUuid, $admin): bool { try { $access->summary($projectId, $publicationUuid, $firstUuid, $admin->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 503; } return false; })();
    $em->getConnection()->update(PublicationRevisionRegistrySchema::REVISION, ['schema_version' => PublicationRevisionRegistrySchema::VERSION], ['id' => $revisionRowId]);
    $results['inactivePublicationAndRegistryProfileMismatchFailClosed'] = $inactivePublicationDenied && $schemaMismatchDenied;

    $remove($storage->sealedPath($postCommitUuid));
    $missingSealedRead = (static function () use ($access, $projectId, $publicationUuid, $postCommitUuid, $admin): bool { try { $access->summary($projectId, $publicationUuid, $postCommitUuid, $admin->getId()); } catch (PublicationRevisionException $exception) { return $exception->statusCode === 503; } return false; })();
    $missingSealedReconcile = $seals->reconcile(1000, false);
    $results['sealedDatabaseWithMissingTreeFailsWithoutRegeneration'] = $missingSealedRead && $missingSealedReconcile['invalid'] >= 1 && !file_exists($storage->validatedPath($postCommitUuid)) && !file_exists($storage->sealedPath($postCommitUuid));

	$publishPath = '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$firstUuid.'/publish';
	$publishBody = json_encode(['expectedRevisionDigest' => $first['integrity']['revisionDigest']], JSON_THROW_ON_ERROR);
	$guestPublish = $request('POST', $publishPath, $sessions['guest']['cookie'], $publishBody, ['X-Yenda-CSRF-Token' => $sessions['guest']['csrf']]);
	$published = $request('POST', $publishPath, $sessions['ada']['cookie'], $publishBody, ['X-Yenda-CSRF-Token' => $sessions['ada']['csrf']]);
	$publicCollection = $request('GET', $immutableBase.'/collection', null, null, ['Accept' => 'application/json']);
	$publicManifest = $request('GET', $immutableBase.'/object/'.$object->getUUID().'/manifest', null, null, ['Accept' => 'application/json']);
	$publicImage = $request('GET', $immutableBase.'/view/'.$view->getUUID().'/image/full.jpg', null, null, ['Accept' => 'image/jpeg']);
	$publicGraph = $request('GET', $immutableBase.'/graph', null, null, ['Accept' => 'application/ld+json']);
	$results['publishIsDeliberateAdminOnlyAndExactBytesBecomePublic'] = $guestPublish['status'] === 403 && $published['status'] === 200
		&& $publicCollection['status'] === 200 && $publicCollection['body'] === $candidateBytesBefore
		&& str_contains((string) $publicCollection['cacheControl'], 'no-cache') && $publicCollection['cors'] === '*'
		&& $publicManifest['status'] === 200 && str_contains((string) $publicManifest['cacheControl'], 'no-cache') && $publicManifest['cors'] === '*'
		&& $publicImage['status'] === 200 && str_contains((string) $publicImage['cacheControl'], 'no-cache') && $publicImage['cors'] === '*'
		&& $publicGraph['status'] === 200 && str_contains((string) $publicGraph['cacheControl'], 'no-cache') && $publicGraph['cors'] === '*'
		&& $publicGraph['body'] === file_get_contents($storage->sealedPath($firstUuid).'/graph.jsonld');

    require_once dirname(__DIR__).'/helpers/PublicationCacheProbe.php';
    $cacheProbe = new PublicationCacheProbe($kernel, $container, $root, $publicationUuid, $firstUuid, $view->getUUID(), $admin->getId(), $outsider->getId());
    $results += $cacheProbe->beforeWithdrawal();
	$secondImmutableBase = '/iiif/3/publication/'.$publicationUuid.'/revision/'.$afterDatabaseUuid;
	$secondCollectionBytes = file_get_contents($storage->sealedPath((string) $afterDatabaseUuid).'/collection.json');
	$secondPublish = $request(
		'POST',
		'/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$afterDatabaseUuid.'/publish',
		$sessions['ada']['cookie'],
		json_encode(['expectedRevisionDigest' => $afterDatabaseDigest], JSON_THROW_ON_ERROR),
		['X-Yenda-CSRF-Token' => $sessions['ada']['csrf']],
	);
	$firstAfterSecondPublish = $request('GET', $immutableBase.'/collection');
	$secondPublicCollection = $request('GET', $secondImmutableBase.'/collection');
	$historyHttp = $request('GET', '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions', $sessions['ada']['cookie']);
	$historyJson = json_decode($historyHttp['body'], true, 32, JSON_THROW_ON_ERROR);
	$publishedHistory = array_values(array_filter($historyJson['items'] ?? [], static fn (array $item): bool => ($item['state'] ?? null) === 'PUBLISHED'));
	$results['successivePublicRevisionsKeepDistinctStableUrisAndHistory'] = $secondPublish['status'] === 200
		&& $secondPublicCollection['status'] === 200 && $secondPublicCollection['body'] === $secondCollectionBytes
		&& $firstAfterSecondPublish['status'] === 200 && $firstAfterSecondPublish['body'] === $candidateBytesBefore
		&& $secondImmutableBase !== $immutableBase && count($publishedHistory) >= 2;
	$withdrawPath = '/api/editor/projects/'.$projectId.'/publications/'.$publicationUuid.'/revisions/'.$firstUuid.'/withdraw';
	$withdrawBody = json_encode(['expectedRevisionDigest' => $first['integrity']['revisionDigest'], 'reasonCategory' => 'EDITORIAL'], JSON_THROW_ON_ERROR);
	$withdrawn = $request('POST', $withdrawPath, $sessions['ada']['cookie'], $withdrawBody, ['X-Yenda-CSRF-Token' => $sessions['ada']['csrf']]);
	$tombstone = $request('GET', $immutableBase.'/collection');
	$graphTombstone = $request('GET', $immutableBase.'/graph', null, null, ['Accept' => 'application/ld+json']);
	$tombstoneJson = json_decode($tombstone['body'], true, 16, JSON_THROW_ON_ERROR);
	$results['withdrawalIsAuditedAndPublicUriBecomesBoundedGone'] = $withdrawn['status'] === 200 && $tombstone['status'] === 410
		&& $tombstone['contentType'] === 'application/problem+json' && $tombstone['cors'] === '*'
		&& ($tombstoneJson['revision'] ?? null) === $firstUuid && ($tombstoneJson['category'] ?? null) === 'editorial'
		&& $graphTombstone['status'] === 410 && $request('GET', $secondImmutableBase.'/collection')['status'] === 200;
    $results += $cacheProbe->afterWithdrawal();
	if (getenv('YENDA_PUBLICATION_PERFORMANCE_REPORT') === '1') {
		fwrite(STDERR, json_encode($large['performance'], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL);
	}

    $failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
    if ($failed !== []) { fwrite(STDERR, 'Failed materializer integration assertions: '.implode(', ', $failed).'; largePerformance='.json_encode($large['performance'] ?? null, JSON_UNESCAPED_SLASHES).'; reconciliation='.json_encode(['uuid' => $corruptCandidateUuid ?? null, 'result' => $failedReconciliation ?? null, 'state' => isset($corruptCandidateUuid) && is_string($corruptCandidateUuid) ? $builder->getRevision($corruptCandidateUuid) : null], JSON_UNESCAPED_SLASHES).PHP_EOL); exit(1); }
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally { $kernel->shutdown(); $remove($root); }
