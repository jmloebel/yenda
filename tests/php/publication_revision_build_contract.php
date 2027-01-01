<?php

declare(strict_types=1);

$root = sys_get_temp_dir().'/yenda-publication-revision-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test', 'APP_DEBUG' => '1', 'APP_SECRET' => 'revision-contract',
    'DATABASE_URL' => 'sqlite:///:memory:', 'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $root.'/storage', 'YENDA_CANONICAL_ORIGIN' => 'http://127.0.0.1:8099',
	'YENDA_PUBLICATION_ENABLED' => '1', 'YENDA_PUBLIC_IIIF_ENABLED' => '0',
];
foreach ($environment as $name => $value) { $_SERVER[$name] = $_ENV[$name] = $value; putenv($name.'='.$value); }

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Entity\legacy\GroupTypes;
use App\Kernel;
use App\Repository\YendaStorageManager;
use App\Service\PublicationDraftException;
use App\Service\PublicationDraftRegistry;
use App\Service\PublicationDependencyAnalyzer;
use App\Service\PublicationMediaFingerprintException;
use App\Service\PublicationMediaFingerprintReader;
use App\Service\PublicationRevisionBuildService;
use App\Service\PublicationRevisionException;
use App\Service\PublicationRevisionRegistryReadiness;
use App\Service\PublicationRevisionRegistrySchema;
use App\Service\PublicationRevisionSourceSnapshotReader;
use App\Service\PublicationRightsReviewService;
use App\Service\PublicationSourceFingerprint;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Ramsey\Uuid\Uuid;

$remove = static function (string $directory) use (&$remove): void {
    if (!is_dir($directory)) { return; }
    foreach (scandir($directory) ?: [] as $entry) { if ($entry === '.' || $entry === '..') { continue; } $path = $directory.'/'.$entry; is_dir($path) ? $remove($path) : @unlink($path); }
    @rmdir($directory);
};
$writeJpeg = static function (string $path, int $red, int $green, int $blue): void {
    if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0755, true) && !is_dir(dirname($path))) { throw new RuntimeException('fixture directory unavailable'); }
    $image = imagecreatetruecolor(20, 10);
    imagefill($image, 0, 0, imagecolorallocate($image, $red, $green, $blue));
    imagejpeg($image, $path, 90);
};

$kernel = new Kernel('test', true);
try {
    $kernel->boot();
    $container = $kernel->getContainer()->get('test.service_container');
    $em = $container->get('doctrine')->getManager();
    if (!$em instanceof EntityManagerInterface) { throw new RuntimeException('Entity manager unavailable.'); }
    $em->getConfiguration()->getMetadataCache()?->clear();
    (new SchemaTool($em))->createSchema($em->getMetadataFactory()->getAllMetadata());
    $container->get(ProjectIdentityRegistrySchema::class)->install();
    $container->get(\App\Service\PublicationDraftRegistrySchema::class)->install();
    $container->get(PublicationRevisionRegistrySchema::class)->install();

    $project = new YLProject();
    $project->setQuota(100000000);
    foreach (['de', 'en'] as $code) { $language = new YLLanguage($code); $language->setProject($project); $project->getLanguages()->add($language); if ($code === 'de') { $project->setDefaultLanguage($language); } }
    $foreignProject = new YLProject();
    $foreignLanguage = new YLLanguage('de'); $foreignLanguage->setProject($foreignProject); $foreignProject->getLanguages()->add($foreignLanguage); $foreignProject->setDefaultLanguage($foreignLanguage);
    $users = [];
    foreach (['admin', 'user', 'guest', 'foreign-admin', 'sysop'] as $name) { $users[$name] = new YLUser(ucfirst($name), 'Researcher', $name.'@example.test', $name, 'fixture-only-password'); $em->persist($users[$name]); }
    $em->persist($project); $em->persist($foreignProject); $em->flush();
    foreach ([['admin', $project, YL_Roles::ADMIN], ['user', $project, YL_Roles::USER], ['guest', $project, YL_Roles::GUEST], ['foreign-admin', $foreignProject, YL_Roles::ADMIN]] as [$name, $roleProject, $role]) { $em->persist(new YLRole($users[$name], $roleProject, $role)); }
    $em->flush();
    $identityRegistry = $container->get(ProjectIdentityRegistry::class);
    $identity = $identityRegistry->adoptExistingProject($project->getId(), $users['sysop']->getId());
    $identityRegistry->adoptExistingProject($foreignProject->getId(), $users['sysop']->getId());

    $object = new YLObject('10000000-0000-4000-8000-000000000001'); $object->setProject($project); $em->persist($object); $em->flush();
    $unselectedObject = new YLObject('20000000-0000-4000-8000-000000000001'); $unselectedObject->setProject($project); $em->persist($unselectedObject); $em->flush();
    $view = new YLView('source.jpg', 'revision-source', 'revision-test', $object, '10000000-0000-4000-8000-000000000011');
    $view->setLayers(new ArrayCollection()); $view->setProject($project); $view->setWidth(20); $view->setHeight(10); $em->persist($view); $em->flush(); $object->addView($view); $object->setDefaultView($view); $em->flush();
    $layerOne = new YLLayer($view, 10, 20, 30, 0.5, '10000000-0000-4000-8000-000000000021', 'R;0.1#0.1;0.8#0.1;0.8#0.8;0.1#0.8'); $layerOne->setProject($project); $em->persist($layerOne);
    $layerTwo = new YLLayer($view, 40, 50, 60, 0.75, '10000000-0000-4000-8000-000000000022', 'R;0.2#0.2;0.7#0.2;0.7#0.7;0.2#0.7'); $layerTwo->setProject($project); $em->persist($layerTwo); $em->flush();
    $layerOrder = [$layerOne->getId(), $layerTwo->getId()];
    for ($index = 1; $index <= 200; ++$index) {
        $layer = new YLLayer($view, 5, 10, 15, 0.25, sprintf('10000000-0000-4000-9%03x-%012d', $index, $index + 100), 'R;0.1#0.1;0.4#0.1;0.4#0.4;0.1#0.4');
        $layer->setProject($project); $em->persist($layer); $em->flush(); $layerOrder[] = $layer->getId();
    }
    $view->setSortOrder(implode(',', $layerOrder)); $em->flush();
    $mediaPath = YendaStorageManager::getHiRes($view); $writeJpeg($mediaPath, 80, 120, 160);

    $drafts = $container->get(PublicationDraftRegistry::class);
    $rights = $container->get(PublicationRightsReviewService::class);
    $publication = $drafts->createPublication($project->getId(), $users['admin']->getId());
    $publicationUuid = $publication['publicationUuid'];
    $version = $drafts->setLabelAndSummary($publicationUuid, $users['admin']->getId(), 1, ['de' => 'Auswahl'])['version'];
    $version = $drafts->seedObjects($publicationUuid, $users['admin']->getId(), $version, [$object->getUUID()])['version'];
    $version = $rights->setPublicationRights($publicationUuid, $users['admin']->getId(), $version, [
        'rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null,
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'],
        'provider' => ['reviewState' => 'REVIEWED_ABSENT'],
        'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ])['version'];
    $preview = $rights->previewBulkViewRights($publicationUuid, $users['admin']->getId());
    $version = $rights->bulkConfirmViewRights($publicationUuid, $users['admin']->getId(), $version, $preview['viewUuids'])['version'];

    $builder = $container->get(PublicationRevisionBuildService::class);
    $sourceReader = $container->get(PublicationRevisionSourceSnapshotReader::class);
    $results = [];
    $results['nonAdminsAndForeignAdminDenied'] = (static function () use ($builder, $project, $publicationUuid, $version, $users): bool {
        foreach (['user', 'guest', 'foreign-admin'] as $name) {
            try { $builder->startBuild($project->getId(), $publicationUuid, $version, $users[$name]->getId()); return false; }
            catch (PublicationDraftException|PublicationRevisionException $exception) { if (!in_array($exception->getCode(), [0], true)) { return false; } }
        }
        return true;
    })();
    $results['staleDraftVersionDeniedBeforeUuid'] = (static function () use ($builder, $project, $publicationUuid, $version, $users, $em): bool {
        $before = (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision');
        try { $builder->startBuild($project->getId(), $publicationUuid, $version - 1, $users['admin']->getId()); }
        catch (PublicationRevisionException $exception) { return $exception->reasonCode === 'publication_revision_draft_version_conflict' && (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision') === $before; }
        return false;
    })();
    $incomplete = $drafts->createPublication($project->getId(), $users['admin']->getId());
    $beforeIncomplete = (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision');
    $incompleteDenied = false;
    try { $builder->startBuild($project->getId(), $incomplete['publicationUuid'], 1, $users['admin']->getId()); }
    catch (PublicationRevisionException $exception) { $incompleteDenied = $exception->reasonCode === 'publication_revision_source_not_ready'; }
    $discardVersion = $drafts->discardPublication($incomplete['publicationUuid'], $users['admin']->getId(), 1)['version'];
    $discardedDenied = false;
    try { $builder->startBuild($project->getId(), $incomplete['publicationUuid'], $discardVersion, $users['admin']->getId()); }
    catch (PublicationDraftException $exception) { $discardedDenied = $exception->reasonCode === 'publication_discarded'; }
    $results['notReadyAndDiscardedDeniedBeforeUuid'] = $incompleteDenied && $discardedDenied
        && (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision') === $beforeIncomplete;

    $em->getConnection()->update('yenda_project_identity', ['lifecycle_state' => ProjectIdentityRegistry::STATE_DETACHED], ['id' => $identity->registryId]);
    $detachedDenied = false;
    try { $builder->startBuild($project->getId(), $publicationUuid, $version, $users['admin']->getId()); }
    catch (PublicationRevisionException $exception) { $detachedDenied = $exception->reasonCode === 'publication_revision_source_changed'; }
    finally { $em->getConnection()->update('yenda_project_identity', ['lifecycle_state' => ProjectIdentityRegistry::STATE_ACTIVE], ['id' => $identity->registryId]); }
    $results['detachedProjectDeniedBeforeUuid'] = $detachedDenied
        && (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision') === $beforeIncomplete;

    $tag = new YLGroup(GroupTypes::HIGROUP_TAG, true, '30000000-0000-4000-8000-000000000001');
    $tag->setProject($project); $em->persist($tag); $em->flush(); $tag->addContent($layerOne); $em->flush();
    $staleDependencyDenied = false;
    try { $builder->startBuild($project->getId(), $publicationUuid, $version, $users['admin']->getId()); }
    catch (PublicationRevisionException $exception) { $staleDependencyDenied = $exception->reasonCode === 'publication_revision_source_not_ready'; }
    $tag->removeContent($layerOne); $em->flush();
    $rightsScope = $em->getConnection()->fetchAssociative('SELECT id, rights_review_state FROM yenda_publication_rights_scope WHERE publication_id = (SELECT id FROM yenda_publication WHERE publication_uuid = :uuid) AND scope_type = :scope', ['uuid' => Uuid::fromString($publicationUuid)->getBytes(), 'scope' => 'PUBLICATION'], ['uuid' => \Doctrine\DBAL\ParameterType::BINARY]);
    if (!is_array($rightsScope)) { throw new RuntimeException('Publication rights fixture is unavailable.'); }
    $em->getConnection()->update('yenda_publication_rights_scope', ['rights_review_state' => 'UNREVIEWED'], ['id' => (int) $rightsScope['id']]);
    $changedRightsDenied = false;
    try { $builder->startBuild($project->getId(), $publicationUuid, $version, $users['admin']->getId()); }
    catch (PublicationRevisionException $exception) { $changedRightsDenied = $exception->reasonCode === 'publication_revision_source_not_ready'; }
    finally { $em->getConnection()->update('yenda_publication_rights_scope', ['rights_review_state' => (string) $rightsScope['rights_review_state']], ['id' => (int) $rightsScope['id']]); }
    $results['staleDependencyAndChangedRightsDeniedBeforeUuid'] = $staleDependencyDenied && $changedRightsDenied
        && (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision') === $beforeIncomplete;

    $captureOne = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $em->getConnection()->update('yllayer', ['polygons' => 'R;0.3#0.3;0.6#0.3;0.6#0.6;0.3#0.6'], ['id' => $layerOne->getId()]);
    $capturePolygon = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $em->getConnection()->update('yllayer', ['polygons' => $layerOne->getPolygons()], ['id' => $layerOne->getId()]);
    $em->getConnection()->update('ylobject', ['sortorder' => 'unrelated-change'], ['id' => $unselectedObject->getId()]);
    $captureUnselected = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $em->getConnection()->update('ylview', ['sortorder' => $layerTwo->getId().','.$layerOne->getId()], ['id' => $view->getId()]);
    $captureOrder = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $em->getConnection()->update('ylview', ['sortorder' => $view->getSortOrder()], ['id' => $view->getId()]);
    $results['selectedGeometryAndOrderChangeFingerprint'] = $captureOne['fingerprint'] !== $capturePolygon['fingerprint'] && $captureOne['fingerprint'] !== $captureOrder['fingerprint'];
    $results['unselectedResearchChangeDoesNotInvalidate'] = $captureOne['fingerprint'] === $captureUnselected['fingerprint'];
    $results['sourceCaptureIsBoundedScalarAndComplete'] = $captureOne['counts'] === ['objects' => 1, 'views' => 1, 'layers' => 202] && $captureOne['queryCount'] <= PublicationRevisionSourceSnapshotReader::MAX_QUERY_COUNT && $captureOne['incrementalMemory'] < 64 * 1024 * 1024;

    $record = new YLFlexMetadataRecord('de', $layerOne); $record->addEntry(new YLKeyValue('dc.description', 'Ausgrabungsnotiz')); $layerOne->getMetadata()->add($record); $em->persist($record); $em->flush();
    $captureMetadata = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $em->remove($record); $em->flush();
    $layerOne->setLink($layerTwo); $em->flush();
    $captureLink = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $layerOne->setLink(null); $em->flush();
    $tag->addContent($layerOne); $em->flush();
    $captureTag = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $tag->removeContent($layerOne); $em->flush();
    $french = new YLLanguage('fr'); $french->setProject($project); $em->persist($french); $em->flush();
    $captureLanguage = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $em->remove($french); $em->flush();
    $results['selectedMetadataLinkTagAndLanguageChangeFingerprint'] = $captureOne['fingerprint'] !== $captureMetadata['fingerprint']
        && $captureOne['fingerprint'] !== $captureLink['fingerprint']
        && $captureOne['fingerprint'] !== $captureTag['fingerprint']
        && $captureOne['fingerprint'] !== $captureLanguage['fingerprint'];

    $missingPublication = $drafts->createPublication($project->getId(), $users['admin']->getId());
    $missingVersion = $drafts->setLabelAndSummary($missingPublication['publicationUuid'], $users['admin']->getId(), 1, ['de' => 'Fehlendes Medium'])['version'];
    $missingVersion = $drafts->seedObjects($missingPublication['publicationUuid'], $users['admin']->getId(), $missingVersion, [$object->getUUID()])['version'];
    $missingVersion = $rights->setPublicationRights($missingPublication['publicationUuid'], $users['admin']->getId(), $missingVersion, [
        'rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS', 'rightsUri' => null,
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'], 'provider' => ['reviewState' => 'REVIEWED_ABSENT'], 'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ])['version'];
    $missingPreview = $rights->previewBulkViewRights($missingPublication['publicationUuid'], $users['admin']->getId());
    $missingVersion = $rights->bulkConfirmViewRights($missingPublication['publicationUuid'], $users['admin']->getId(), $missingVersion, $missingPreview['viewUuids'])['version'];
    $beforeMissing = (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision');
    $missingBackup = $mediaPath.'.missing-test';
    rename($mediaPath, $missingBackup);
    $missingRevisionUuid = null;
    $missingFailureReason = null;
    $missingFailureIssues = [];
    try { $builder->startBuild($project->getId(), $missingPublication['publicationUuid'], $missingVersion, $users['admin']->getId()); }
    catch (PublicationRevisionException $exception) { $missingFailureReason = $exception->reasonCode; $missingRevisionUuid = $exception->revisionUuid; $missingFailureIssues = $exception->reviewIssues; }
    finally { rename($missingBackup, $mediaPath); }
    $results['missingMediaDeniedByInitialValidationBeforeUuid'] = $missingFailureReason === 'publication_revision_source_not_ready'
        && $missingRevisionUuid === null
        && in_array('VIEW_MEDIA_UNAVAILABLE', array_column($missingFailureIssues, 'code'), true)
        && (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision') === $beforeMissing;

    $handle = $builder->startBuild($project->getId(), $publicationUuid, $version, $users['admin']->getId());
    $revisionUuid = $handle['revision']['revisionUuid'];
    $results['adminBuildBindsOpaqueRevisionIdentity'] = Uuid::fromString($revisionUuid)->getVersion() === 4 && $handle['revision']['publicationUuid'] === $publicationUuid && $handle['revision']['projectUuid'] === $identity->projectUuid && $handle['revision']['sourceDraftVersion'] === $version && $handle['revision']['state'] === 'BUILDING';
    $results['fingerprintsPersistWithoutPathOrArtifact'] = strlen((string) $handle['revision']['sourceFingerprint']) === 64 && strlen((string) $handle['revision']['mediaFingerprint']) === 64 && !array_key_exists('path', $handle['mediaEvidence'][0]) && !$em->getConnection()->createSchemaManager()->tablesExist(['yenda_publication_artifact', 'yenda_publication_media_cas']);
    $results['competingBuilderIsRejected'] = (static function () use ($builder, $project, $publicationUuid, $version, $users): bool {
        try { $builder->startBuild($project->getId(), $publicationUuid, $version, $users['sysop']->getId()); }
        catch (PublicationRevisionException $exception) { return $exception->reasonCode === 'publication_revision_build_already_active'; }
        return false;
    })();

    $original = (string) file_get_contents($mediaPath);
    $writeJpeg($mediaPath, 160, 80, 40);
    $results['sameSourceEndVerificationDetectsMediaChange'] = (static function () use ($builder, $handle, $users): bool {
        try { $builder->verifyCurrentSource($handle['revision']['revisionUuid'], $handle['leaseToken'], $users['admin']->getId()); }
        catch (PublicationRevisionException $exception) { return $exception->reasonCode === 'media_changed_during_build'; }
        return false;
    })() && $builder->getRevision($revisionUuid)['state'] === 'FAILED';
    file_put_contents($mediaPath, $original);
    $retry = $builder->startBuild($project->getId(), $publicationUuid, $version, $users['sysop']->getId());
    $results['failedUuidNeverReusedAndSysopMayRetry'] = $retry['revision']['revisionUuid'] !== $revisionUuid && $retry['revision']['state'] === 'BUILDING';
    $em->getConnection()->update('yenda_publication_revision', ['lease_expires_at' => 0], ['revision_uuid' => Uuid::fromString($retry['revision']['revisionUuid'])->getBytes()], ['revision_uuid' => \Doctrine\DBAL\ParameterType::BINARY]);
    $mainPublicationRevisionCount = (int) $em->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_revision r INNER JOIN yenda_publication p ON p.id = r.publication_id WHERE p.publication_uuid = :uuid', ['uuid' => Uuid::fromString($publicationUuid)->getBytes()], ['uuid' => \Doctrine\DBAL\ParameterType::BINARY]);
	// Under the unified Publication gate, artifact-aware reconciliation owns
	// BUILDING attempts. The lower-level failure primitive remains bounded and
	// is exercised directly here; the materializer contract covers recovery.
	$results['expiredCrashLeaseReconcilesOnlyToFailed'] = $builder->reconcileExpired() === 0
		&& $builder->failExpiredReconciled($retry['revision']['revisionUuid'])
		&& $builder->getRevision($retry['revision']['revisionUuid'])['state'] === 'FAILED'
		&& $mainPublicationRevisionCount === 2;
    $third = $builder->startBuild($project->getId(), $publicationUuid, $version, $users['admin']->getId());
    $results['deliberatePostCrashRetryMintsNewUuid'] = !in_array($third['revision']['revisionUuid'], [$revisionUuid, $retry['revision']['revisionUuid']], true);
    $results['registryReadinessAcceptsBoundedEvidence'] = $container->get(PublicationRevisionRegistryReadiness::class)->check()['ok'];

    $fingerprint = new PublicationSourceFingerprint();
    $vector = ['z' => [true, null, 'ä'], 'a' => ['n' => 7, 's' => 'value']];
    $results['fixedCanonicalFingerprintVector'] = $fingerprint->canonicalJson($vector) === '{"a":{"n":7,"s":"value"},"z":[true,null,"ä"]}' && $fingerprint->digest($vector) === '3d6e3be40df996ac8dcd25b56e2915de0eb20a27c3c78ddf8d7daff092cd5f37';

    $draftBaseline = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $version = $drafts->setLayerDecision($publicationUuid, $users['admin']->getId(), $version, $layerTwo->getUUID(), false, 'RESEARCHER_OMISSION')['version'];
    $selectionCapture = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $version = $rights->setPublicationRights($publicationUuid, $users['admin']->getId(), $version, [
        'rightsReviewState' => 'REVIEWED_WITH_RIGHTS', 'rightsUri' => 'http://creativecommons.org/licenses/by/4.0/',
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'], 'provider' => ['reviewState' => 'REVIEWED_ABSENT'], 'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ])['version'];
    $rightsCapture = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $tag->addContent($layerOne); $em->flush();
    $dependencyAnalyzer = $container->get(PublicationDependencyAnalyzer::class);
    $tagDependency = array_values(array_filter($dependencyAnalyzer->analyzeDependencies($publicationUuid, $users['admin']->getId())['dependencies'], static fn (array $dependency): bool => $dependency['kind'] === 'TAG'))[0];
    $version = $dependencyAnalyzer->resolveDependency($publicationUuid, $users['admin']->getId(), $version, $tagDependency['key'], 'INCLUDE')['version'];
    $dependencyCapture = $sourceReader->capture($project->getId(), $publicationUuid, $users['admin']->getId(), $version);
    $results['draftSelectionRightsAndDependencyChangesFingerprint'] = $draftBaseline['fingerprint'] !== $selectionCapture['fingerprint']
        && $selectionCapture['fingerprint'] !== $rightsCapture['fingerprint']
        && $rightsCapture['fingerprint'] !== $dependencyCapture['fingerprint'];

    $mediaReader = $container->get(PublicationMediaFingerprintReader::class);
    $mediaSource = ['viewUuid' => $view->getUUID(), 'projectId' => $project->getId(), 'viewId' => $view->getId(), 'hash' => $view->getHash(), 'width' => 20, 'height' => 10];
    $stable = $mediaReader->fingerprint($mediaSource);
    touch($mediaPath, time() + 10);
    $touched = $mediaReader->fingerprint($mediaSource);
    $results['metadataOnlyFileChangeDoesNotAlterIdentity'] = $stable['sha256'] === $touched['sha256'];
    $replacement = $root.'/replacement.jpg'; $writeJpeg($replacement, 30, 200, 90);
    $replacementBytes = (string) file_get_contents($replacement);
    if (strlen($replacementBytes) < strlen($original)) { $replacementBytes .= str_repeat("\0", strlen($original) - strlen($replacementBytes)); }
    else { $original .= str_repeat("\0", strlen($replacementBytes) - strlen($original)); file_put_contents($mediaPath, $original); $stable = $mediaReader->fingerprint($mediaSource); }
    file_put_contents($replacement, $replacementBytes);
    $atomic = $mediaReader->fingerprint($mediaSource, static function (int $bytes) use ($replacement, $mediaPath): void { static $done = false; if (!$done && $bytes > 0) { $done = true; rename($replacement, $mediaPath); } });
    $afterAtomic = $mediaReader->fingerprint($mediaSource);
    $results['atomicSameLengthReplacementDetectedByEndEvidence'] = $atomic['byteLength'] === $afterAtomic['byteLength'] && $atomic['sha256'] !== $afterAtomic['sha256'];
    $deleteFixture = $root.'/delete.jpg'; file_put_contents($deleteFixture, (string) file_get_contents($mediaPath)); rename($deleteFixture, $mediaPath);
    $results['deletionDuringAcquisitionFailsClosed'] = (static function () use ($mediaReader, $mediaSource, $mediaPath): bool {
        try { $mediaReader->fingerprint($mediaSource, static function (int $bytes) use ($mediaPath): void { static $done = false; if (!$done && $bytes > 0) { $done = true; unlink($mediaPath); } }); }
        catch (PublicationMediaFingerprintException $exception) { return $exception->reasonCode === 'MEDIA_SOURCE_DISAPPEARED'; }
        return false;
    })();
    file_put_contents($mediaPath, 'not a jpeg');
    $results['corruptReplacementFailsClosed'] = (static function () use ($mediaReader, $mediaSource): bool { try { $mediaReader->fingerprint($mediaSource); } catch (PublicationMediaFingerprintException) { return true; } return false; })();
    $wrongSize = imagecreatetruecolor(21, 10); imagefill($wrongSize, 0, 0, imagecolorallocate($wrongSize, 10, 20, 30)); imagejpeg($wrongSize, $mediaPath, 90);
    $results['dimensionMismatchFailsClosed'] = (static function () use ($mediaReader, $mediaSource): bool { try { $mediaReader->fingerprint($mediaSource); } catch (PublicationMediaFingerprintException) { return true; } return false; })();

    $failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
    if ($failed !== []) { fwrite(STDERR, 'Failed Publication Revision build assertions: '.implode(', ', $failed).PHP_EOL); exit(1); }
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
    $remove($root);
}
