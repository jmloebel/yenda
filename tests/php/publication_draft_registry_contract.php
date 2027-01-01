<?php

declare(strict_types=1);

$testRoot = sys_get_temp_dir().'/yenda-publication-draft-'.bin2hex(random_bytes(6));
$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '1',
    'APP_SECRET' => 'publication-draft-contract',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => $testRoot.'/storage',
    'YENDA_CANONICAL_ORIGIN' => 'http://127.0.0.1:8099',
	'YENDA_PUBLICATION_ENABLED' => '1',
	'YENDA_PUBLIC_IIIF_ENABLED' => '0',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_Roles;
use App\Kernel;
use App\Repository\YendaStorageManager;
use App\Service\PublicationDependencyAnalyzer;
use App\Service\PublicationDraftAuthorization;
use App\Service\PublicationDraftException;
use App\Service\PublicationDraftRegistry;
use App\Service\PublicationDraftRegistryReadiness;
use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationDraftSourceReadModel;
use App\Service\PublicationDraftStore;
use App\Service\PublicationDraftValidator;
use App\Service\PublicationRightsPolicy;
use App\Service\PublicationRightsReviewService;
use App\Service\PublicationUuidGenerator;
use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\ORM\Tools\SchemaTool;
use Ramsey\Uuid\Uuid;

$removeDirectory = static function (string $directory) use (&$removeDirectory): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (scandir($directory) ?: [] as $entry) {
        if ($entry === '.' || $entry === '..') {
            continue;
        }
        $path = $directory.'/'.$entry;
        is_dir($path) ? $removeDirectory($path) : @unlink($path);
    }
    @rmdir($directory);
};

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
    $identitySchema = $container->get(ProjectIdentityRegistrySchema::class);
    $draftSchema = $container->get(PublicationDraftRegistrySchema::class);
    $identitySchema->install();
    $draftSchema->install();
    $registry = $container->get(PublicationDraftRegistry::class);
    $identityRegistry = $container->get(ProjectIdentityRegistry::class);
    $dependencies = $container->get(PublicationDependencyAnalyzer::class);
    $rights = $container->get(PublicationRightsReviewService::class);
    $validator = $container->get(PublicationDraftValidator::class);
    $readiness = $container->get(PublicationDraftRegistryReadiness::class);

    $project = new YLProject();
    $project->setQuota(100000000);
    foreach (['de', 'en'] as $languageId) {
        $language = new YLLanguage($languageId);
        $language->setProject($project);
        $project->getLanguages()->add($language);
        if ($languageId === 'de') {
            $project->setDefaultLanguage($language);
        }
    }
    $foreignProject = new YLProject();
    $foreignProject->setQuota(100000000);
    $foreignLanguage = new YLLanguage('de');
    $foreignLanguage->setProject($foreignProject);
    $foreignProject->getLanguages()->add($foreignLanguage);
    $foreignProject->setDefaultLanguage($foreignLanguage);
    $users = [];
    foreach (['admin', 'user', 'guest', 'foreign-admin', 'sysop'] as $username) {
        $users[$username] = new YLUser(ucfirst($username), 'Researcher', $username.'@example.test', $username, $username.'-secret');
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
    $projectId = $project->getId();
    $identity = $identityRegistry->adoptExistingProject($projectId, $users['sysop']->getId());
    $identityRegistry->adoptExistingProject($foreignProject->getId(), $users['sysop']->getId());

    $createObject = static function (string $uuid) use ($entityManager, $project): YLObject {
        $object = new YLObject($uuid);
        $object->setProject($project);
        $entityManager->persist($object);
        $entityManager->flush();

        return $object;
    };
    $createView = static function (YLObject $object, string $uuid, string $hash) use ($entityManager, $project): YLView {
        $view = new YLView($hash.'.jpg', $hash, 'publication-contract', $object, $uuid);
        $view->setLayers(new ArrayCollection());
        $view->setProject($project);
        $view->setWidth(20);
        $view->setHeight(10);
        $entityManager->persist($view);
        $entityManager->flush();
        $object->addView($view);
        $entityManager->flush();
        $path = YendaStorageManager::getHiRes($view);
        if (!is_dir(dirname($path)) && !mkdir(dirname($path), 0755, true) && !is_dir(dirname($path))) {
            throw new RuntimeException('Unable to create media fixture directory.');
        }
        $image = imagecreatetruecolor(20, 10);
        imagefill($image, 0, 0, imagecolorallocate($image, 80, 120, 160));
        imagejpeg($image, $path, 90);

        return $view;
    };
    $createLayer = static function (YLView $view, string $uuid) use ($entityManager, $project): YLLayer {
        $layer = new YLLayer($view, 40, 80, 120, 0.5, $uuid, 'R;0.1#0.1;0.8#0.1;0.8#0.8;0.1#0.8');
        $layer->setProject($project);
        $entityManager->persist($layer);
        $entityManager->flush();
        $view->setSortOrder(trim($view->getSortOrder().','.$layer->getId(), ','));
        $entityManager->flush();

        return $layer;
    };

    $objectA = $createObject('a0000000-0000-4000-8000-000000000001');
    $viewA = $createView($objectA, 'a0000000-0000-4000-8000-000000000011', 'publication-a');
    $layerA = $createLayer($viewA, 'a0000000-0000-4000-8000-000000000021');
    $objectB = $createObject('b0000000-0000-4000-8000-000000000001');
    $viewB = $createView($objectB, 'b0000000-0000-4000-8000-000000000011', 'publication-b');
    $layerB = $createLayer($viewB, 'b0000000-0000-4000-8000-000000000021');
    $objectC = $createObject('d0000000-0000-4000-8000-000000000001');
    $viewC = $createView($objectC, 'd0000000-0000-4000-8000-000000000011', 'publication-c');
    $layerC = $createLayer($viewC, 'd0000000-0000-4000-8000-000000000021');
    $layerViewLink = $createLayer($viewA, 'a0000000-0000-4000-8000-000000000023');
    $layerObjectLink = $createLayer($viewA, 'a0000000-0000-4000-8000-000000000024');
    $layerUnsupportedLink = $createLayer($viewA, 'a0000000-0000-4000-8000-000000000025');
    $layerCrossProjectLink = $createLayer($viewA, 'a0000000-0000-4000-8000-000000000026');
    $foreignObject = new YLObject('f0000000-0000-4000-8000-000000000001');
    $foreignObject->setProject($foreignProject);
    $entityManager->persist($foreignObject);
    $groupOne = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, 'c0000000-0000-4000-8000-000000000001');
    $groupTwo = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, 'c0000000-0000-4000-8000-000000000002');
    $import = new YLGroup(GroupTypes::HIGROUP_IMPORT, true, 'c0000000-0000-4000-8000-000000000003');
    $tag = new YLGroup(GroupTypes::HIGROUP_TAG, true, 'c0000000-0000-4000-8000-000000000004');
    foreach ([$groupOne, $groupTwo, $import, $tag] as $group) {
        $group->setProject($project);
        $entityManager->persist($group);
    }
    $entityManager->flush();
    $groupOne->addContent($objectA);
    $groupTwo->addContent($objectA);
    $groupTwo->addContent($objectB);
    $import->addContent($objectA);
    $tag->addContent($layerA);
    $layerA->setLink($layerB);
    $layerB->setLink($layerC);
    $layerC->setLink($layerA);
    $layerViewLink->setLink($viewC);
    $layerObjectLink->setLink($objectC);
    $layerUnsupportedLink->setLink($groupOne);
    $layerCrossProjectLink->setLink($foreignObject);
    $entityManager->flush();

    $adminId = $users['admin']->getId();
    $publication = $registry->createPublication($projectId, $adminId);
    $publicationUuid = $publication['publicationUuid'];
    $second = $registry->createPublication($projectId, $adminId);
    $results = [];
    $results['schemaAndGateHealthy'] = $draftSchema->status()['compatible'] && $readiness->check()['ok'];
    $results['multipleOpaquePublicationsPerProject'] = $publicationUuid !== $second['publicationUuid']
        && Uuid::fromString($publicationUuid)->getVersion() === 4
        && $publication['projectUuid'] === $identity->projectUuid;
    $collisionRegistry = new PublicationDraftRegistry(
        $entityManager->getConnection(),
        $container->get(PublicationDraftStore::class),
        $identityRegistry,
        $container->get(PublicationDraftAuthorization::class),
        $container->get(PublicationDraftSourceReadModel::class),
        new class($publicationUuid) extends PublicationUuidGenerator {
            public function __construct(private readonly string $fixedUuid)
            {
            }

            public function generate(): string
            {
                return $this->fixedUuid;
            }
        },
    );
    $results['publicationUuidCollisionFailsAfterBoundedRetries'] = (static function () use ($collisionRegistry, $projectId, $users, $registry): bool {
        try {
            $collisionRegistry->createPublication($projectId, $users['admin']->getId());
        } catch (RuntimeException $exception) {
            return str_contains($exception->getMessage(), 'bounded retries')
                && count($registry->listPublicationsForProject($projectId, $users['admin']->getId())) === 2;
        }

        return false;
    })();
    $results['nonAdminsCannotCreate'] = (static function () use ($registry, $projectId, $users): bool {
        foreach (['user', 'guest', 'foreign-admin'] as $username) {
            try {
                $registry->createPublication($projectId, $users[$username]->getId());
                return false;
            } catch (PublicationDraftException $exception) {
                if ($exception->reasonCode !== 'publication_editor_forbidden') {
                    return false;
                }
            }
        }

        return true;
    })();
    $version = 1;
    $text = $registry->setLabelAndSummary($publicationUuid, $adminId, $version, ['de' => 'Archäologische Auswahl'], ['en' => 'Reviewed corpus']);
    $version = $text['version'];
    $results['independentMultilingualPublicationText'] = $registry->getPublication($publicationUuid, $adminId)['text']['labels']['de'] === 'Archäologische Auswahl';
    $seed = $registry->seedGroup($publicationUuid, $adminId, $version, $groupOne->getUUID());
    $version = $seed['version'];
    $selection = $registry->getPublication($publicationUuid, $adminId)['selection'];
    $results['groupSeedFreezesExplicitObjectViewLayer'] = count($selection) === 1
        && $selection[0]['uuid'] === $objectA->getUUID()
        && count($selection[0]['views']) === 1
        && count($selection[0]['views'][0]['layers']) === 5;
    $overlap = $registry->seedGroup($publicationUuid, $adminId, $version, $groupTwo->getUUID());
    $version = $overlap['version'];
    $selection = $registry->getPublication($publicationUuid, $adminId)['selection'];
    $results['overlappingSeedsDeduplicateAndPreserveFirstOrder'] = count($selection) === 2
        && array_column($selection, 'uuid') === [$objectA->getUUID(), $objectB->getUUID()];
    $results['workflowGroupsCannotSeed'] = (static function () use ($registry, $publicationUuid, $adminId, $version, $import): bool {
        try {
            $registry->seedGroup($publicationUuid, $adminId, $version, $import->getUUID());
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'group_not_a_regular_seed';
        }

        return false;
    })();
    $laterView = $createView($objectA, 'a0000000-0000-4000-8000-000000000012', 'publication-later');
    $laterLayer = $createLayer($laterView, 'a0000000-0000-4000-8000-000000000022');
    $results['laterViewsAndLayersDoNotEnterAutomatically'] = count($registry->getPublication($publicationUuid, $adminId)['selection'][0]['views']) === 1;
    $analysis = $dependencies->analyzeDependencies($publicationUuid, $adminId);
    $links = [];
    foreach ($analysis['dependencies'] as $dependency) {
        if ($dependency['kind'] === 'LINK') {
            $links[$dependency['targetUuid'] ?? ''] = $dependency;
        }
    }
    $selectedLink = $links[$layerB->getUUID()];
    $unselectedLink = $links[$layerC->getUUID()];
    $unselectedViewLink = $links[$viewC->getUUID()];
    $unselectedObjectLink = $links[$objectC->getUUID()];
    $unsupportedLink = $links[$groupOne->getUUID()];
    $crossProjectLink = $links[''];
    $tagDependency = array_values(array_filter($analysis['dependencies'], static fn (array $dependency): bool => $dependency['kind'] === 'TAG'))[0];
    $results['dependencyAnalysisIsBoundedLocalAndExplicit'] = $analysis['networkFetches'] === 0
        && $selectedLink['targetType'] === 'LAYER'
        && $selectedLink['state'] === 'UNRESOLVED'
        && $selectedLink['allowedDecisions'] === ['INCLUDE', 'OMIT']
        && $unselectedLink['state'] === 'UNRESOLVED'
        && $unselectedLink['allowedDecisions'] === ['ADD_DESTINATION', 'OMIT']
        && $unselectedViewLink['targetType'] === 'VIEW'
        && $unselectedViewLink['requiredAddition']['requiredViewUuid'] === $viewC->getUUID()
        && $unselectedObjectLink['targetType'] === 'OBJECT'
        && $unselectedObjectLink['requiredAddition']['paintingViewUuids'] === [$viewC->getUUID()]
        && $unsupportedLink['allowedDecisions'] === ['OMIT']
        && $crossProjectLink['reason'] === 'link_destination_missing_or_unsupported'
        && $crossProjectLink['allowedDecisions'] === ['OMIT']
        && $tagDependency['state'] === 'UNRESOLVED';
    $linkResult = $dependencies->resolveDependency($publicationUuid, $adminId, $version, $selectedLink['key'], 'INCLUDE');
    $version = $linkResult['version'];
    $results['selectedLinkRequiresPersistedConfirmation'] = array_values(array_filter(
        $dependencies->analyzeDependencies($publicationUuid, $adminId)['dependencies'],
        static fn (array $dependency): bool => $dependency['targetUuid'] === $layerB->getUUID(),
    ))[0]['state'] === 'RESOLVED_CONFIRMED';
    $omittedUnsupported = $dependencies->resolveDependency($publicationUuid, $adminId, $version, $unsupportedLink['key'], 'OMIT');
    $version = $omittedUnsupported['version'];
    $results['unsupportedLinkCanOnlyBeExplicitlyOmitted'] = array_values(array_filter(
        $dependencies->analyzeDependencies($publicationUuid, $adminId)['dependencies'],
        static fn (array $dependency): bool => $dependency['targetUuid'] === $groupOne->getUUID(),
    ))[0]['state'] === 'RESOLVED_OMIT';
    $omittedCrossProject = $dependencies->resolveDependency($publicationUuid, $adminId, $version, $crossProjectLink['key'], 'OMIT');
    $version = $omittedCrossProject['version'];
    $results['crossProjectLinkNeverEnlargesSelection'] = count($registry->getPublication($publicationUuid, $adminId)['selection']) === 2;
    $additionPreview = $dependencies->previewAddDestination($publicationUuid, $adminId, $unselectedLink['key']);
    $results['dependencyAdditionPreviewIsMinimumExactContext'] = $additionPreview['addition']['objectUuid'] === $objectC->getUUID()
        && $additionPreview['addition']['requiredViewUuid'] === $viewC->getUUID()
        && $additionPreview['addition']['requiredLayerUuid'] === $layerC->getUUID()
        && $additionPreview['addition']['paintingViewUuids'] === [$viewC->getUUID()];
    $results['tamperedDependencyAdditionTokenCannotMutate'] = (static function () use ($dependencies, $publicationUuid, $adminId, $version, $unselectedLink, $registry): bool {
        try {
            $dependencies->confirmAddDestination(
                $publicationUuid,
                $adminId,
                $version,
                $unselectedLink['key'],
                str_repeat('0', 64),
                $registry,
            );
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'publication_draft_version_conflict'
                && $registry->getPublication($publicationUuid, $adminId)['draftVersion'] === $version;
        }

        return false;
    })();
    $addition = $dependencies->confirmAddDestination(
        $publicationUuid,
        $adminId,
        $version,
        $unselectedLink['key'],
        $additionPreview['confirmationToken'],
        $registry,
    );
    $version = $addition['version'];
    $afterAddition = $dependencies->analyzeDependencies($publicationUuid, $adminId);
    $linksConfirmedAfterAddition = 0;
    foreach ($afterAddition['dependencies'] as $dependency) {
        if ($dependency['kind'] !== 'LINK' || $dependency['state'] !== 'UNRESOLVED' || !in_array('INCLUDE', $dependency['allowedDecisions'], true)) {
            continue;
        }
        $confirmedLink = $dependencies->resolveDependency($publicationUuid, $adminId, $version, $dependency['key'], 'INCLUDE');
        $version = $confirmedLink['version'];
        ++$linksConfirmedAfterAddition;
    }
    $results['confirmedDependencyAddsOnlyExactContext'] = count($registry->getPublication($publicationUuid, $adminId)['selection']) === 3
        && $linksConfirmedAfterAddition === 4;
    $tagResult = $dependencies->bulkConfirmTags($publicationUuid, $adminId, $version, [$tagDependency['key']], 'INCLUDE');
    $version = $tagResult['version'];
    $results['directTagsRequirePersistedPerTagDecision'] = $dependencies->analyzeDependencies($publicationUuid, $adminId)['unresolvedCount'] === 0;
    $results['arbitraryRightsUriRejected'] = (static function () use ($rights, $publicationUuid, $adminId, $version): bool {
        try {
            $rights->setPublicationRights($publicationUuid, $adminId, $version, [
                'rightsReviewState' => 'REVIEWED_WITH_RIGHTS',
                'rightsUri' => 'https://example.org/rights/arbitrary',
            ]);
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'rights_uri_not_allowed';
        }

        return false;
    })();
    $rightsResult = $rights->setPublicationRights($publicationUuid, $adminId, $version, [
        'rightsReviewState' => 'REVIEWED_WITH_RIGHTS',
        'rightsUri' => 'http://creativecommons.org/licenses/by/4.0/',
        'requiredStatement' => [
            'reviewState' => 'REVIEWED_PRESENT',
            'label' => ['de' => 'Namensnennung', 'en' => 'Attribution'],
            'value' => ['de' => 'Institut für Archäologie', 'en' => 'Institute of Archaeology'],
        ],
        'provider' => [
            'reviewState' => 'REVIEWED_PRESENT',
            'id' => 'https://example.org/institute',
            'label' => ['de' => 'Institut', 'en' => 'Institute'],
            'homepages' => [['url' => 'https://example.org/', 'label' => ['de' => 'Startseite', 'en' => 'Homepage']]],
        ],
        'homepages' => ['reviewState' => 'REVIEWED_ABSENT', 'items' => []],
    ]);
    $version = $rightsResult['version'];
    $objectRights = $rights->setObjectRightsOverride($publicationUuid, $adminId, $version, $objectB->getUUID(), [
        'inheritanceMode' => 'OVERRIDE',
        'rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS',
        'rightsUri' => null,
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'],
        'provider' => ['reviewState' => 'REVIEWED_ABSENT'],
        'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ]);
    $version = $objectRights['version'];
    $viewRights = $rights->setViewRightsOverride($publicationUuid, $adminId, $version, $viewC->getUUID(), [
        'inheritanceMode' => 'OVERRIDE',
        'rightsReviewState' => 'REVIEWED_WITH_RIGHTS',
        'rightsUri' => 'http://creativecommons.org/publicdomain/zero/1.0/',
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'],
        'provider' => ['reviewState' => 'REVIEWED_ABSENT'],
        'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ]);
    $version = $viewRights['version'];
    $publicationId = (int) $entityManager->getConnection()->fetchOne(
        'SELECT id FROM yenda_publication WHERE publication_uuid = :uuid',
        ['uuid' => Uuid::fromString($publicationUuid)->getBytes()],
        ['uuid' => \Doctrine\DBAL\ParameterType::BINARY],
    );
    $effectiveA = $rights->effectiveConfiguration($publicationId, $objectA->getUUID(), $viewA->getUUID());
    $effectiveB = $rights->effectiveConfiguration($publicationId, $objectB->getUUID(), $viewB->getUUID());
    $effectiveC = $rights->effectiveConfiguration($publicationId, $objectC->getUUID(), $viewC->getUUID());
    $results['publicationObjectAndViewRightsInheritanceIsDeterministic'] = $effectiveA['scopeType'] === 'PUBLICATION'
        && $effectiveB['scopeType'] === 'OBJECT'
        && $effectiveC['scopeType'] === 'VIEW'
        && $effectiveC['configuration']['rightsUri'] === 'http://creativecommons.org/publicdomain/zero/1.0/';
    $viewPreview = $rights->previewBulkViewRights($publicationUuid, $adminId);
    $confirmed = $rights->bulkConfirmViewRights($publicationUuid, $adminId, $version, $viewPreview['viewUuids']);
    $version = $confirmed['version'];
    $reviewSummary = $rights->getDraftReviewSummary($publicationUuid, $adminId);
    $results['effectiveRightsBulkReviewCoversExactViews'] = $reviewSummary['totalViews'] === 3
        && $reviewSummary['confirmedViews'] === 3;
    $validation = $validator->validateDraft($publicationUuid, $adminId);
    $results['readyMeansMutableIntentAndRequiresT4dRevalidation'] = $validation['readyForCandidate']
        && $validation['workflowState'] === 'READY_FOR_CANDIDATE'
        && $validation['sourceIsMutable']
        && $validation['requiresT4dRevalidation'];
    $changedRights = $rights->setPublicationRights($publicationUuid, $adminId, $version, [
        'rightsReviewState' => 'REVIEWED_WITHOUT_RIGHTS',
        'rightsUri' => null,
        'requiredStatement' => ['reviewState' => 'REVIEWED_ABSENT'],
        'provider' => ['reviewState' => 'REVIEWED_ABSENT'],
        'homepages' => ['reviewState' => 'REVIEWED_ABSENT'],
    ]);
    $version = $changedRights['version'];
    $results['defaultChangeInvalidatesViewEvidence'] = $rights->getDraftReviewSummary($publicationUuid, $adminId)['confirmedViews'] === 0;
    $results['staleWriterConflictsWithoutOverwrite'] = (static function () use ($registry, $publicationUuid, $adminId, $version): bool {
        try {
            $registry->setLabelAndSummary($publicationUuid, $adminId, $version - 1, ['de' => 'Stale overwrite']);
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'publication_draft_version_conflict'
                && $registry->getPublication($publicationUuid, $adminId)['text']['labels']['de'] === 'Archäologische Auswahl';
        }

        return false;
    })();
    $secondVersion = 1;
    $manual = $registry->seedObjects($second['publicationUuid'], $adminId, $secondVersion, [$objectB->getUUID(), $objectA->getUUID()]);
    $secondVersion = $manual['version'];
    $results['manualSelectionPreservesExplicitOrder'] = array_column(
        $registry->getPublication($second['publicationUuid'], $adminId)['selection'],
        'uuid',
    ) === [$objectB->getUUID(), $objectA->getUUID()];
    $reordered = $registry->reorderObjects(
        $second['publicationUuid'],
        $adminId,
        $secondVersion,
        [$objectA->getUUID(), $objectB->getUUID()],
    );
    $secondVersion = $reordered['version'];
    $viewExcluded = $registry->setViewDecision($second['publicationUuid'], $adminId, $secondVersion, $viewB->getUUID(), false, 'EDITOR_OMISSION');
    $secondVersion = $viewExcluded['version'];
    $layerExcluded = $registry->setLayerDecision($second['publicationUuid'], $adminId, $secondVersion, $layerA->getUUID(), false, 'EDITOR_OMISSION');
    $secondVersion = $layerExcluded['version'];
    $secondSelection = $registry->getPublication($second['publicationUuid'], $adminId)['selection'];
    $results['viewAndLayerExclusionsRemainExplicitRows'] = !$secondSelection[0]['views'][0]['layers'][0]['included']
        && !$secondSelection[1]['views'][0]['included'];
    $results['serviceAuthorizationRejectsUserMutation'] = (static function () use ($registry, $second, $users, $secondVersion): bool {
        try {
            $registry->setLabelAndSummary($second['publicationUuid'], $users['user']->getId(), $secondVersion, ['de' => 'Nicht erlaubt']);
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'publication_editor_forbidden';
        }

        return false;
    })();
    $whole = $registry->seedWholeProject($second['publicationUuid'], $adminId, $secondVersion);
    $secondVersion = $whole['version'];
    $wholeSelection = $registry->getPublication($second['publicationUuid'], $adminId)['selection'];
    $results['wholeProjectSeedFreezesCurrentExplicitRows'] = array_column($wholeSelection, 'uuid') === [
        $objectA->getUUID(),
        $objectB->getUUID(),
        $objectC->getUUID(),
    ] && count($wholeSelection[0]['views']) === 2;
    $concurrentVersion = $secondVersion;
    $firstWriter = $registry->seedGroup($second['publicationUuid'], $adminId, $concurrentVersion, $groupOne->getUUID());
    $secondVersion = $firstWriter['version'];
    $results['concurrentSeedUsesCasAndCannotDuplicate'] = (static function () use ($registry, $second, $adminId, $concurrentVersion, $groupOne): bool {
        try {
            $registry->seedGroup($second['publicationUuid'], $adminId, $concurrentVersion, $groupOne->getUUID());
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'publication_draft_version_conflict';
        }

        return false;
    })() && count($registry->getPublication($second['publicationUuid'], $adminId)['selection']) === 3;
    $sysopEdit = $registry->setLabelAndSummary($second['publicationUuid'], $users['sysop']->getId(), $secondVersion, ['de' => 'Sysop-Prüfung']);
    $secondVersion = $sysopEdit['version'];
    $results['sysopMayEditPrivateDraft'] = $registry->getPublication($second['publicationUuid'], $users['sysop']->getId())['text']['labels']['de'] === 'Sysop-Prüfung';
    $identityRegistry->detachForDeletedProject($foreignProject->getId());
    $results['detachedProjectCannotCreateDraft'] = (static function () use ($registry, $foreignProject, $users): bool {
        try {
            $registry->createPublication($foreignProject->getId(), $users['sysop']->getId());
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'publication_project_detached';
        }

        return false;
    })();
    $reseedPreview = $registry->previewReseedDiff($publicationUuid, $adminId, 'GROUP', $groupOne->getUUID());
    $results['tamperedReseedTokenCannotMutate'] = (static function () use ($registry, $publicationUuid, $adminId, $version, $groupOne): bool {
        try {
            $registry->applyReseedDiff($publicationUuid, $adminId, $version, 'GROUP', $groupOne->getUUID(), str_repeat('0', 64));
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'publication_draft_version_conflict'
                && $registry->getPublication($publicationUuid, $adminId)['draftVersion'] === $version;
        }

        return false;
    })();
    $reseed = $registry->applyReseedDiff(
        $publicationUuid,
        $adminId,
        $version,
        'GROUP',
        $groupOne->getUUID(),
        $reseedPreview['confirmationToken'],
    );
    $version = $reseed['version'];
    $reseedSelection = $registry->getPublication($publicationUuid, $adminId)['selection'];
    $reseedByUuid = array_column($reseedSelection, null, 'uuid');
    $results['reseedAppliesExactViewLayerAdditionsAndRemovalsAtomically'] = $reseedPreview['diff']['add']['views'] === [$laterView->getUUID()]
        && in_array($viewB->getUUID(), $reseedPreview['diff']['remove']['views'], true)
        && in_array($layerC->getUUID(), $reseedPreview['diff']['remove']['layers'], true)
        && $reseedByUuid[$objectA->getUUID()]['included']
        && count($reseedByUuid[$objectA->getUUID()]['views']) === 2
        && !$reseedByUuid[$objectB->getUUID()]['included']
        && !$reseedByUuid[$objectC->getUUID()]['included'];
    $entityManager->getConnection()->delete('yllayer', ['id' => $laterLayer->getId()]);
    $removedValidation = $validator->validateDraft($publicationUuid, $adminId);
    $results['removedSelectedEntityRemainsAValidationIssue'] = count(array_filter(
        $removedValidation['issues'],
        static fn (array $issue): bool => $issue['code'] === 'LAYER_MISSING_OR_AMBIGUOUS',
    )) >= 1;
    $memoryBeforeHighFixture = memory_get_usage(true);
    $highObject = $createObject('e0000000-0000-4000-8000-000000000001');
    $highView = $createView($highObject, 'e0000000-0000-4000-8000-000000000011', 'publication-high');
    for ($index = 1; $index <= 200; ++$index) {
        $createLayer($highView, sprintf('e0000000-0000-4000-8%03d-%012d', $index, $index));
    }
    $highPublication = $registry->createPublication($projectId, $adminId);
    $highSeed = $registry->seedObjects($highPublication['publicationUuid'], $adminId, 1, [$highObject->getUUID()]);
    $highAnalysis = $dependencies->analyzeDependencies($highPublication['publicationUuid'], $adminId);
    $highSelection = $registry->getPublication($highPublication['publicationUuid'], $adminId)['selection'];
    $results['highCountDraftStaysCompleteBoundedAndLocal'] = count($highSelection[0]['views'][0]['layers']) === 200
        && $highAnalysis['queryCount'] <= PublicationDraftSourceReadModel::SNAPSHOT_MAX_QUERY_COUNT
        && $highAnalysis['networkFetches'] === 0
        && memory_get_usage(true) - $memoryBeforeHighFixture < 64 * 1024 * 1024
        && memory_get_peak_usage(true) < 128 * 1024 * 1024;
    $dependencyRow = $entityManager->getConnection()->fetchAssociative('SELECT id, decision FROM yenda_publication_dependency ORDER BY id LIMIT 1');
    if (!is_array($dependencyRow)) {
        throw new RuntimeException('Dependency fixture is unavailable for readiness corruption testing.');
    }
    $entityManager->getConnection()->update('yenda_publication_dependency', ['decision' => 'INVALID'], ['id' => (int) $dependencyRow['id']]);
    $readinessRejectedCorruption = !$readiness->check()['ok'];
    $entityManager->getConnection()->update('yenda_publication_dependency', ['decision' => (string) $dependencyRow['decision']], ['id' => (int) $dependencyRow['id']]);
    $results['enabledPreflightRejectsInvalidRegistryState'] = $readinessRejectedCorruption && $readiness->check()['ok'];
    $results['activePublicationBlocksProjectDeletion'] = (static function () use ($registry, $projectId): bool {
        try {
            $registry->assertProjectDeletionAllowed($projectId);
        } catch (PublicationDraftException $exception) {
            return $exception->reasonCode === 'active_publication_blocks_project_deletion';
        }

        return false;
    })();
    $discarded = $registry->discardPublication($publicationUuid, $adminId, $version);
    $registry->discardPublication($second['publicationUuid'], $adminId, $secondVersion);
    $registry->discardPublication($highPublication['publicationUuid'], $adminId, $highSeed['version']);
    $results['discardRetainsUuidAndAuditButStopsEditing'] = $discarded['result']['lifecycleState'] === 'DISCARDED'
        && $registry->getPublication($publicationUuid, $adminId)['publicationUuid'] === $publicationUuid
        && (int) $entityManager->getConnection()->fetchOne('SELECT COUNT(*) FROM yenda_publication_audit WHERE publication_id = (SELECT id FROM yenda_publication WHERE publication_uuid = :uuid)', ['uuid' => Uuid::fromString($publicationUuid)->getBytes()], ['uuid' => \Doctrine\DBAL\ParameterType::BINARY]) > 1;
    $results['discardedOnlyPolicyAllowsExistingDetachFlow'] = (static function () use ($registry, $projectId): bool {
        $registry->assertProjectDeletionAllowed($projectId);

        return true;
    })();
    $results['sourceReadsStayBoundedForFixture'] = $container->get(\App\Service\PublicationDraftSourceReadModel::class)->lastQueryCount() <= \App\Service\PublicationDraftSourceReadModel::SNAPSHOT_MAX_QUERY_COUNT;
    $results['noRevisionOrArtifactTablesExist'] = !$entityManager->getConnection()->createSchemaManager()->tablesExist(['yenda_publication_revision', 'yenda_publication_artifact']);

    $failed = array_keys(array_filter($results, static fn (bool $passed): bool => !$passed));
    if ($failed !== []) {
        fwrite(STDERR, 'Failed publication draft assertions: '.implode(', ', $failed).PHP_EOL);
        exit(1);
    }
    echo json_encode($results, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
} finally {
    $kernel->shutdown();
    $removeDirectory($testRoot);
}
