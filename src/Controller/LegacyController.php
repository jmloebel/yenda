<?php

namespace App\Controller;

use App\Attribute\PublicationTokenRequired;
use App\Attribute\PublicEndpoint;
use App\Attribute\AnyProjectAdminRequired;
use App\Attribute\ProjectAdminRequired;
use App\Attribute\ProjectAccessRequired;
use App\Attribute\ProjectPayloadAccessRequired;
use App\Attribute\SelfOrSysopRequired;
use App\Attribute\Secured;
use App\Attribute\SysopRequired;
use App\Notification\LegacyNotificationService;
use App\YendaApplication;
use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLBase;
use App\Entity\legacy\YLFlexMetadataName;
use App\Entity\legacy\YLFlexMetadataTemplate;
use App\Entity\legacy\YLFlexMetadataSet;
use App\Entity\legacy\YLFlexMetadataRecord;
use App\Entity\legacy\YLKeyValue;
use App\Entity\legacy\YL_Roles;
use App\Entity\legacy\YLLanguage;
use App\Entity\legacy\YLGroup;
use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLLightTable;          
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLObjectContent;
use App\Entity\legacy\YLPreference;
use App\Entity\legacy\YLProject;
use App\Entity\legacy\YLProjectMetadata;
use App\Entity\legacy\YLQuickInfo;
use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLText;
use App\Entity\legacy\YLURL;
use App\Entity\legacy\YLUser;
use App\Entity\legacy\YLView;
use App\Entity\legacy\YL_BaseTypes;                        
use App\Model\legacy\publication\PublicationData;
use App\Model\legacy\publication\PublicationExportRequest;
use App\Model\legacy\publication\PublicationSettings;
use App\Model\legacy\publication\YLPubGroup;
use App\Model\legacy\publication\YLPubObject;
use App\Repository\YendaStorageManager;
use App\Security\LegacyProjectResource;
use App\Security\LegacyPasswordHashManager;
use App\Security\AccountPasswordManager;
use App\Security\BrowserMfaStore;
use App\Security\BrowserPasskeyStore;
use App\Security\BrowserSessionManager;
use App\Service\LegacyExportJobManager;
use App\Service\LegacyLayerThumbnailRenderer;
use App\Service\LegacyPublicationReadModel;
use App\Service\LegacyPublicationEntryPoint;
use App\Service\LegacyPublicationSelection;
use App\Service\LegacyProjectLanguageLifecycle;
use App\Service\LegacyProjectUpgrade;
use App\Service\LegacyResearchSearchIndex;
use App\Service\LegacyTemplateLifecycle;
use App\Service\ProjectIdentityRegistry;
use App\Service\PublicationDraftRegistry;
use App\Service\ResearchAssistanceException;
use App\Service\ResearchAssistanceRegistry;
use App\util\MetadataHelper;
use ArrayObject;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\DBAL\ArrayParameterType;
use Doctrine\ORM\NonUniqueResultException;
use Doctrine\ORM\NoResultException;
use Doctrine\Persistence\ObjectManager;
use Doctrine\ORM\EntityManager;
use Doctrine\Persistence\ManagerRegistry;
use Exception;
use Ramsey\Uuid\Uuid;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\File\Exception\FileException;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\RequestStack;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Component\Serializer\Normalizer\DenormalizerInterface;
use Symfony\Component\Serializer\SerializerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Contracts\Service\Attribute\Required;
use Psr\Log\LoggerInterface;


enum HI_ImageSizes: string {
    case HI_THUMBNAIL = 'HI_THUMBNAIL';
    case HI_PREVIEW = 'HI_PREVIEW';
    case HI_FULL = 'HI_FULL';
    case HI_ORIGINAL = 'HI_ORIGINAL';
    case HI_NAV = 'HI_NAV';
}

#[Secured]
#[Route('/api/legacy', name:'legacy_api')]
class LegacyController extends AbstractController
{
    private const SERVICE_VERSION = "0.6";
    private const MINOR_REV = "0";
    private const MIN_CLIENT_VERSION = "3.1.9";

    #[Autowire]
    private ManagerRegistry $doctrine;

    #[Autowire]
    private LoggerInterface $logger;

    #[Autowire]
    private RequestStack $requestStack;

    private ?BrowserMfaStore $browserMfaStore = null;
    private ?BrowserPasskeyStore $browserPasskeyStore = null;

    private ?LegacyPasswordHashManager $legacyPasswordHashes = null;
    private ?AccountPasswordManager $accountPasswords = null;

    private LegacyNotificationService $legacyNotificationService;
    private LegacyExportJobManager $legacyExportJobManager;
    private LegacyLayerThumbnailRenderer $legacyLayerThumbnailRenderer;
    private LegacyPublicationReadModel $legacyPublicationReadModel;
    private ?LegacyProjectLanguageLifecycle $legacyProjectLanguageLifecycle = null;
    private ?LegacyResearchSearchIndex $legacyResearchSearchIndex = null;
    private ?ProjectIdentityRegistry $projectIdentityRegistry = null;
    private ?PublicationDraftRegistry $publicationDraftRegistry = null;
    private ?ResearchAssistanceRegistry $researchAssistanceRegistry = null;

    private ?LegacyTemplateLifecycle $legacyTemplateLifecycle = null;
    private LegacyProjectUpgrade $legacyProjectUpgrade;

    #[Required]
    public function setBrowserMfaStore(BrowserMfaStore $browserMfaStore): void
    {
        $this->browserMfaStore = $browserMfaStore;
    }

    #[Required]
    public function setBrowserPasskeyStore(BrowserPasskeyStore $browserPasskeyStore): void
    {
        $this->browserPasskeyStore = $browserPasskeyStore;
    }


    public function __construct(
        ManagerRegistry $doctrine,
        LoggerInterface $logger,
        RequestStack $requestStack,
        LegacyNotificationService $legacyNotificationService,
        LegacyExportJobManager $legacyExportJobManager,
        LegacyLayerThumbnailRenderer $legacyLayerThumbnailRenderer,
        LegacyPublicationReadModel $legacyPublicationReadModel,
        LegacyProjectUpgrade|LegacyProjectLanguageLifecycle $legacyProjectUpgradeOrLanguage,
        LegacyProjectUpgrade|LegacyTemplateLifecycle ...$legacyProjectUpgradeOrTemplates
    )
    {
        $this->doctrine = $doctrine;
        $this->logger = $logger;
        $this->requestStack = $requestStack;
        $this->legacyNotificationService = $legacyNotificationService;
        $this->legacyExportJobManager = $legacyExportJobManager;
        $this->legacyLayerThumbnailRenderer = $legacyLayerThumbnailRenderer;
        $this->legacyPublicationReadModel = $legacyPublicationReadModel;

        // Keep the positional constructor ABI compatible with containers
        // compiled before either lifecycle helper was extracted:
        //   8 args: LegacyProjectUpgrade
        //   9 args: LegacyProjectLanguageLifecycle, LegacyProjectUpgrade
        //  10 args: LegacyProjectLanguageLifecycle, LegacyTemplateLifecycle, LegacyProjectUpgrade
        if ($legacyProjectUpgradeOrLanguage instanceof LegacyProjectUpgrade) {
            $this->legacyProjectUpgrade = $legacyProjectUpgradeOrLanguage;

            return;
        }

        $this->legacyProjectLanguageLifecycle = $legacyProjectUpgradeOrLanguage;
        foreach ($legacyProjectUpgradeOrTemplates as $dependency) {
            if ($dependency instanceof LegacyTemplateLifecycle) {
                $this->legacyTemplateLifecycle = $dependency;
            } elseif ($dependency instanceof LegacyProjectUpgrade) {
                $this->legacyProjectUpgrade = $dependency;
            }
        }

        if (!isset($this->legacyProjectUpgrade)) {
            throw new \LogicException('Unsupported LegacyController dependency layout.');
        }
    }

    #[Required]
    public function setLegacyLifecycleServices(
        LegacyProjectLanguageLifecycle $legacyProjectLanguageLifecycle,
        LegacyTemplateLifecycle $legacyTemplateLifecycle
    ): void {
        $this->legacyProjectLanguageLifecycle = $legacyProjectLanguageLifecycle;
        $this->legacyTemplateLifecycle = $legacyTemplateLifecycle;
    }

    #[Required]
    public function setLegacyPasswordHashManager(LegacyPasswordHashManager $legacyPasswordHashes): void
    {
        $this->legacyPasswordHashes = $legacyPasswordHashes;
    }

    #[Required]
    public function setAccountPasswordManager(AccountPasswordManager $accountPasswords): void
    {
        $this->accountPasswords = $accountPasswords;
    }

    #[Required]
    public function setProjectIdentityRegistry(ProjectIdentityRegistry $projectIdentityRegistry): void
    {
        $this->projectIdentityRegistry = $projectIdentityRegistry;
    }

    #[Required]
    public function setPublicationDraftRegistry(PublicationDraftRegistry $publicationDraftRegistry): void
    {
        $this->publicationDraftRegistry = $publicationDraftRegistry;
    }

    #[Required]
    public function setResearchAssistanceRegistry(ResearchAssistanceRegistry $researchAssistanceRegistry): void
    {
        $this->researchAssistanceRegistry = $researchAssistanceRegistry;
    }

    /**
     * Lifecycle helpers are setter-injected so their addition does not alter
     * the controller's positional constructor ABI. The fallback keeps an
     * already compiled container usable until Symfony replaces its cache.
     */
    private function getLegacyProjectLanguageLifecycle(): LegacyProjectLanguageLifecycle
    {
        return $this->legacyProjectLanguageLifecycle ??= new LegacyProjectLanguageLifecycle();
    }

    private function getLegacyPasswordHashManager(): LegacyPasswordHashManager
    {
        if (!$this->legacyPasswordHashes instanceof LegacyPasswordHashManager) {
            throw new \LogicException('Legacy password hash manager was not injected.');
        }

        return $this->legacyPasswordHashes;
    }

    private function getAccountPasswordManager(): AccountPasswordManager
    {
        if (!$this->accountPasswords instanceof AccountPasswordManager) {
            throw new \LogicException('Account password manager was not injected.');
        }

        return $this->accountPasswords;
    }

    private function getLegacyTemplateLifecycle(): LegacyTemplateLifecycle
    {
        return $this->legacyTemplateLifecycle ??= new LegacyTemplateLifecycle();
    }

    public static function getServiceVersion():string {
        return LegacyController::SERVICE_VERSION.".".LegacyController::MINOR_REV;
    }

    /***************************************************************
     *  LEGACY API SECTION
     ***************************************************************/
    
    /**
     * provides an easy way for ReST clients to test if user is authenticated against web service
     * @return <code>true</code> if user credentials match, HTTP 401 (handled by auth filter) otherwise
     */

//    @Secured
    #[Route('/authenticate', methods:['GET'])]
    public function isAuthenticated(): JsonResponse {
        $this->sanityCheck(); // verify that user passed auth filter

        $curUser = $this->getAuthenticatedUser();
        if ($curUser === null) {
            return $this->json('Yenda::API:Assert Error', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $projectCount = (int) $this->getEntityManager()
            ->createQuery('SELECT COUNT(r.id) FROM App\\Entity\\legacy\\YLRole r WHERE r.user = :user')
            ->setParameter('user', $curUser)
            ->getSingleScalarResult();

        return $this->json([
            'user' => [
                'id' => $curUser->getId(),
                'firstName' => $curUser->getFirstName(),
                'lastName' => $curUser->getLastName(),
                'userName' => $curUser->getUserName(),
                'passwordHash' => '#',
                'email' => $curUser->getEmail(),
            ],
            'projects' => $projectCount,
        ]);
    }

    // ------------------------------------------------------------------------------------------
    // Legacy Functions
    // ------------------------------------------------------------------------------------------

    #[PublicEndpoint]
    #[Route('/getVersionID', methods:['GET'])]
    public function getVersionID(): Response
    {
        $textResponse = new Response($this->getServiceVersion() , 200);
        $textResponse->headers->set('Content-Type', 'text/plain');

        return $textResponse;
    }

    #[PublicEndpoint]
    #[Route('/getClientVersionID', methods:['GET'])]
    public function getClientVersion():Response {
        $textResponse = new Response(LegacyController::MIN_CLIENT_VERSION , 200);
        $textResponse->headers->set('Content-Type', 'text/plain');

        return $textResponse;
    }

    #[PublicEndpoint]
    #[Route('/publication/{id}/yendapub.settings.json', methods:['GET'])]
    public function getPublicationSettings(int $id, Request $request): Response
    {
        $versionPreference = $this->legacyPublicationReadModel->findPreference($id, 'system.project.version');
        if ($versionPreference === null) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        $version = $versionPreference['value'] ?? '1.0';
        $basePath = rtrim($request->getBaseUrl(), '/');
        $publicationPath = $basePath . '/api/legacy/publication/' . $id;

        $settings = new PublicationSettings();
        $settings->datafile = $publicationPath . '/projectdata.json';
        $settings->base = $publicationPath . '/img/';
        $settings->projectVersion = $version;

        return $this->json($settings, Response::HTTP_OK, [], ['skip_null_values' => true]);
    }

    #[PublicationTokenRequired]
    #[Route('/publication/{id}/projectdata.json', methods:['GET'])]
    public function getPublicationData(int $id): Response
    {
        $em = $this->getEntityManager();
        $projectContext = $this->legacyPublicationReadModel->findProjectContext($id);
        if ($projectContext === null) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        if (!isset($projectContext['preferences']['admin.publication.token'])) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        $publicationData = $this->buildPublicationData($id, $projectContext, $em);
        // PublicationData now owns scalar/DTO copies only. Releasing the
        // identity map before JSON normalization keeps large previews below
        // the request memory limit without changing their payload.
        $em->clear();

        return $this->json($publicationData, Response::HTTP_OK, [], ['skip_null_values' => true]);
    }

    #[Route('/publication/{id}/export', methods:['POST'])]
    public function publicationExport(int $id, Request $request, SerializerInterface $serializer): Response
    {
        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $id);
        if (!$project instanceof YLProject) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }
        if (!$this->canCurrentUserExportProject($project)) {
            return new Response('', Response::HTTP_FORBIDDEN);
        }

        if (!class_exists(\ZipArchive::class)) {
            $this->logger->error('Failed to build legacy publication export because ZipArchive is unavailable.', ['projectId' => $id]);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->allowLongRunningArchiveExport();

        try {
            $exportRequest = $this->createPublicationExportRequest($this->parseJsonRequest($request));
            $publicationData = $this->buildPublicationExportData($project, $exportRequest, $em);
        } catch (\InvalidArgumentException $exception) {
            return $this->json(['message' => $exception->getMessage()], Response::HTTP_BAD_REQUEST);
        }

        $tempBasePath = tempnam(sys_get_temp_dir(), 'yenda-publication-');
        if ($tempBasePath === false) {
            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $zipPath = $tempBasePath . '.zip';
        if (!@rename($tempBasePath, $zipPath)) {
            $zipPath = $tempBasePath;
        }

        $zip = new \ZipArchive();
        if ($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
            @unlink($zipPath);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $entryPoint = null;
        $archiveComplete = false;
        try {
            $projectJson = $serializer->serialize($publicationData, 'json', ['skip_null_values' => true]);
            if ($zip->addFromString('projectdata.json', $projectJson) === false) {
                throw new \RuntimeException('Could not add projectdata.json to publication export.');
            }

            $settings = new PublicationSettings();
            $settings->datafile = '../../../projectdata.json';
            $settings->base = 'img/';
            $settings->groupmenu = $exportRequest->groups;
            $settings->textmenu = $exportRequest->texts;
            $settings->lighttablemenu = $exportRequest->lightTables;

            $settingsJson = $serializer->serialize($settings, 'json', ['skip_null_values' => true]);
            if ($zip->addFromString('yendapub.settings.json', $settingsJson) === false) {
                throw new \RuntimeException('Could not add yendapub.settings.json to publication export.');
            }

            $assetsDirectory = $this->getPublicationAssetsDirectory();
            if ($assetsDirectory === null) {
                throw new \RuntimeException('Publication viewer assets are unavailable.');
            }
            $this->addDirectoryToZip($zip, $assetsDirectory);
            $entryPoint = LegacyPublicationEntryPoint::fromJson($assetsDirectory.'/offline.html', $projectJson, $settingsJson);
            if (!$zip->addFile($entryPoint, 'offline.html')) {
                throw new \RuntimeException('Could not add local publication entry point.');
            }
            unset($projectJson, $settingsJson);

            foreach ($this->publicationExportViewIds($project, $publicationData, $exportRequest, $em) as $viewId) {
                $view = $em->find(YLView::class, $viewId);
                if (!$view instanceof YLView) {
                    continue;
                }

                $viewUuid = $view->getUUID();
                if (!is_string($viewUuid) || $viewUuid === '') {
                    continue;
                }

                $this->addFileToZip($zip, YendaStorageManager::getHiRes($view), 'img/' . $viewUuid . '.jpg');
                $this->addFileToZip($zip, YendaStorageManager::getPreview($view), 'img/' . $viewUuid . '_prev.jpg');
                $this->addFileToZip($zip, YendaStorageManager::getThumbnail($view), 'img/' . $viewUuid . '_thumb.jpg');

                foreach ($view->getLayers() as $layer) {
                    if (!$layer instanceof YLLayer) {
                        continue;
                    }

                    $layerUuid = $layer->getUUID();
                    if (!is_string($layerUuid) || $layerUuid === '') {
                        continue;
                    }

                    $layerThumbnail = $this->renderLayer($layer);
                    if ($layerThumbnail !== null) {
                        $zip->addFromString('img/' . $layerUuid . '_thumb.jpg', $layerThumbnail);
                    }
                }
            }
            $archiveComplete = true;
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to build legacy publication export.', [
                'exception' => $exception,
                'projectId' => $id,
            ]);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        } finally {
            try {
                $closed = $zip->close();
            } finally {
                if ($entryPoint !== null) {
                    @unlink($entryPoint);
                }
                if (!$archiveComplete || !($closed ?? false)) {
                    @unlink($zipPath);
                }
            }
        }
        if (!$closed) {
            $this->logger->error('Could not finish legacy publication archive.', ['projectId' => $id]);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $response = new BinaryFileResponse($zipPath);
        $response->headers->set('Content-Type', 'application/zip');
        $response->setContentDisposition(ResponseHeaderBag::DISPOSITION_ATTACHMENT, 'HI-Export-' . $id . '.zip');
        $response->deleteFileAfterSend(true);

        return $response;
    }

    #[Route('/project/{id}/petalExport', methods:['POST'])]
    public function petalProjectExport(int $id, Request $request): Response
    {
        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $id);
        if (!$project instanceof YLProject) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }
        if (!$this->canCurrentUserExportProject($project)) {
            return new Response('', Response::HTTP_FORBIDDEN);
        }

        if (!class_exists(\ZipArchive::class)) {
            $this->logger->error('Failed to build PeTAL project export because ZipArchive is unavailable.', ['projectId' => $id]);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->allowLongRunningArchiveExport();

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return new Response('', Response::HTTP_BAD_REQUEST);
        }

        $projectXML = $this->extractArrayStringValue($payload, 'projectXML');
        if ($projectXML === null || trim($projectXML) === '') {
            return new Response('', Response::HTTP_BAD_REQUEST);
        }

        $imageAssets = $this->normalizePeTALExportImagePayload($payload['images'] ?? null);

        $tempBasePath = tempnam(sys_get_temp_dir(), 'yenda-petal-');
        if ($tempBasePath === false) {
            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $zipPath = $tempBasePath . '.zip';
        if (!@rename($tempBasePath, $zipPath)) {
            $zipPath = $tempBasePath;
        }

        $zip = new \ZipArchive();
        if ($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
            @unlink($zipPath);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        try {
            if ($zip->addFromString('project.xml', $projectXML) === false) {
                throw new \RuntimeException('Could not add project.xml to PeTAL project export.');
            }

            foreach ($imageAssets as $asset) {
                $view = $em->find(YLView::class, $asset['baseID']);
                if (!$view instanceof YLView) {
                    continue;
                }

                $assetProject = $view->getProject();
                if (!$assetProject instanceof YLProject || $assetProject->getId() !== $project->getId()) {
                    continue;
                }

                $sourcePath = YendaStorageManager::getOriginal($view);
                if (!is_file($sourcePath)) {
                    throw new \RuntimeException('Missing original media file for exported view ' . $view->getId() . '.');
                }

                if ($zip->addFile($sourcePath, $asset['path']) === false) {
                    throw new \RuntimeException('Could not add media file ' . $asset['path'] . ' to PeTAL project export.');
                }
            }
        } catch (\Throwable $exception) {
            @unlink($zipPath);
            $this->logger->error('Failed to build PeTAL project export.', [
                'exception' => $exception,
                'projectId' => $id,
            ]);

            return new Response('', Response::HTTP_INTERNAL_SERVER_ERROR);
        } finally {
            $zip->close();
        }

        $response = new BinaryFileResponse($zipPath);
        $response->headers->set('Content-Type', 'application/zip');
        $response->setContentDisposition(ResponseHeaderBag::DISPOSITION_ATTACHMENT, 'HI-PeTAL-' . $id . '.zip');
        $response->deleteFileAfterSend(true);

        return $response;
    }

    #[Route('/export-jobs/project/{id}/publication', methods: ['POST'])]
    public function createPublicationExportJob(int $id, Request $request, SerializerInterface $serializer): Response
    {
        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $id);
        if (!$project instanceof YLProject) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }
        if (!$this->canCurrentUserExportProject($project)) {
            return new Response('', Response::HTTP_FORBIDDEN);
        }

        try {
            $exportRequest = $this->createPublicationExportRequest($this->parseJsonRequest($request));
            $publicationData = $this->buildPublicationExportData($project, $exportRequest, $em);

            $settings = new PublicationSettings();
            $settings->datafile = '../../../projectdata.json';
            $settings->base = 'img/';
            $settings->groupmenu = $exportRequest->groups;
            $settings->textmenu = $exportRequest->texts;
            $settings->lighttablemenu = $exportRequest->lightTables;

            $viewIds = $this->publicationExportViewIds($project, $publicationData, $exportRequest, $em);
            $job = $this->legacyExportJobManager->createPublicationJob(
                $project,
                (int) $this->getAuthenticatedUserId(),
                $serializer->serialize($publicationData, 'json', ['skip_null_values' => true]),
                $serializer->serialize($settings, 'json', ['skip_null_values' => true]),
                $viewIds,
                $this->getPublicationAssetsDirectory(),
            );
            $this->legacyExportJobManager->launchWorker($job['id']);
            $job = $this->legacyExportJobManager->getJob($job['id'], (int) $this->getAuthenticatedUserId()) ?? $job;

            return $this->exportJobJson($job, Response::HTTP_ACCEPTED);
        } catch (\InvalidArgumentException $exception) {
            return $this->json(['message' => $exception->getMessage()], Response::HTTP_BAD_REQUEST);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to create asynchronous publication export job.', [
                'exception' => $exception,
                'projectId' => $id,
            ]);

            return $this->json(['message' => 'Der Exportauftrag konnte nicht angelegt werden.'], Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }

    #[Route('/export-jobs/project/{id}/petal', methods: ['POST'])]
    public function createPeTALExportJob(int $id, Request $request): Response
    {
        $project = $this->getEntityManager()->find(YLProject::class, $id);
        if (!$project instanceof YLProject) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }
        if (!$this->canCurrentUserExportProject($project)) {
            return new Response('', Response::HTTP_FORBIDDEN);
        }

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return new Response('', Response::HTTP_BAD_REQUEST);
        }
        $projectXML = $this->extractArrayStringValue($payload, 'projectXML');
        if ($projectXML === null || trim($projectXML) === '') {
            return new Response('', Response::HTTP_BAD_REQUEST);
        }

        try {
            $job = $this->legacyExportJobManager->createPeTALJob(
                $project,
                (int) $this->getAuthenticatedUserId(),
                $projectXML,
                $this->normalizePeTALExportImagePayload($payload['images'] ?? null),
            );
            $this->legacyExportJobManager->launchWorker($job['id']);
            $job = $this->legacyExportJobManager->getJob($job['id'], (int) $this->getAuthenticatedUserId()) ?? $job;

            return $this->exportJobJson($job, Response::HTTP_ACCEPTED);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to create asynchronous PeTAL export job.', [
                'exception' => $exception,
                'projectId' => $id,
            ]);

            return $this->json(['message' => 'Der PeTAL-Exportauftrag konnte nicht angelegt werden.'], Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }

    #[Route('/export-jobs/project/{id}', methods: ['GET'])]
    public function listExportJobs(int $id): Response
    {
        $project = $this->getEntityManager()->find(YLProject::class, $id);
        if (!$project instanceof YLProject) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }
        if (!$this->canCurrentUserExportProject($project)) {
            return new Response('', Response::HTTP_FORBIDDEN);
        }

        return $this->exportJobJson($this->legacyExportJobManager->listJobs($id, (int) $this->getAuthenticatedUserId()));
    }

    #[Route('/export-jobs/{jobId}', methods: ['GET'], requirements: ['jobId' => '[0-9a-f]{32}'])]
    public function getExportJob(string $jobId): Response
    {
        $job = $this->legacyExportJobManager->getJob($jobId, (int) $this->getAuthenticatedUserId());

        return $job === null
            ? new Response('', Response::HTTP_NOT_FOUND)
            : $this->exportJobJson($job);
    }

    #[Route('/export-jobs/{jobId}/advance', methods: ['POST'], requirements: ['jobId' => '[0-9a-f]{32}'])]
    public function advanceExportJob(string $jobId): Response
    {
        $job = $this->legacyExportJobManager->advance($jobId, (int) $this->getAuthenticatedUserId());

        return $job === null
            ? new Response('', Response::HTTP_NOT_FOUND)
            : $this->exportJobJson($job);
    }

    #[Route('/export-jobs/{jobId}/cancel', methods: ['POST'], requirements: ['jobId' => '[0-9a-f]{32}'])]
    public function cancelExportJob(string $jobId): Response
    {
        $job = $this->legacyExportJobManager->cancel($jobId, (int) $this->getAuthenticatedUserId());

        return $job === null
            ? new Response('', Response::HTTP_NOT_FOUND)
            : $this->exportJobJson($job);
    }

    #[Route('/export-jobs/{jobId}/download', methods: ['GET'], requirements: ['jobId' => '[0-9a-f]{32}'])]
    public function downloadExportJob(string $jobId): Response
    {
        $download = $this->legacyExportJobManager->getDownload($jobId, (int) $this->getAuthenticatedUserId());
        if ($download === null) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }
        if (!is_string($download['path'] ?? null)) {
            return $this->exportJobJson($download['job'], Response::HTTP_CONFLICT);
        }

        $response = new BinaryFileResponse($download['path']);
        $response->headers->set('Content-Type', 'application/zip');
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->setContentDisposition(
            ResponseHeaderBag::DISPOSITION_ATTACHMENT,
            (string) ($download['job']['filename'] ?? 'export.zip')
        );

        return $response;
    }

    #[PublicationTokenRequired]
    #[Route(
        '/publication/{id}/img/{uuid}_{size}.jpg',
        methods: ['GET'],
        requirements: [
            'uuid' => '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
            'size' => 'thumb|prev|nav|full',
        ],
        priority: 10
    )]
    public function getPublicationImageWithSize(int $id, string $uuid, string $size): Response
    {
        $em = $this->getEntityManager();
        $tokenPreference = $this->legacyPublicationReadModel->findPreference($id, 'admin.publication.token');
        if ($tokenPreference === null) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        if ($tokenPreference['value'] === null) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        try {
            $base = $this->getBaseElementByUUIDInternal($id, $uuid, $em);
        } catch (\Exception) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        if ($base->getProject()->getId() !== $id) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        return match ($size) {
            'thumb' => $this->getImage($base->getId(), HI_ImageSizes::HI_THUMBNAIL),
            'prev' => $this->getImage($base->getId(), HI_ImageSizes::HI_PREVIEW),
            'nav' => $this->getImage($base->getId(), HI_ImageSizes::HI_NAV),
            'full' => $this->getImage($base->getId(), HI_ImageSizes::HI_ORIGINAL),
            default => new Response('', Response::HTTP_NOT_FOUND),
        };
    }

    #[PublicationTokenRequired]
    #[Route(
        '/publication/{id}/img/{uuid}.jpg',
        methods: ['GET'],
        requirements: [
            'uuid' => '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
        ]
    )]
    public function getPublicationImage(int $id, string $uuid): Response
    {
        return $this->getPublicationImageWithSize($id, $uuid, 'full');
    }

    /**
     * @param array{
     *     projectId: int,
     *     startObjectId: int,
     *     defaultLanguage: ?string,
     *     languages: list<string>,
     *     titles: array<string, string>,
     *     preferences: array<string, string>
     * } $projectContext
     */
    private function buildPublicationData(int $projectId, array $projectContext, EntityManager $em): PublicationData
    {
        $items = $em->createQuery(
            'SELECT b FROM App\\Entity\\legacy\\YLBase b'
            . ' WHERE b.project = :projectId'
            . ' AND NOT (b INSTANCE OF App\\Entity\\legacy\\YLGroup)'
            . ' AND NOT (b INSTANCE OF App\\Entity\\legacy\\YLInscription)'
            . ' AND NOT (b INSTANCE OF App\\Entity\\legacy\\YLView)'
            . ' AND NOT (b INSTANCE OF App\\Entity\\legacy\\YLLayer)'
        )
            ->setParameter('projectId', $projectId)
            ->getResult();

        $groups = $em->createQuery('SELECT g FROM App\\Entity\\legacy\\YLGroup g WHERE g.project = :projectId AND g.type != :type')
            ->setParameter('projectId', $projectId)
            ->setParameter('type', GroupTypes::HIGROUP_TAG)
            ->getResult();

        $tags = $em->createQuery('SELECT g FROM App\\Entity\\legacy\\YLGroup g WHERE g.project = :projectId AND g.type = :type')
            ->setParameter('projectId', $projectId)
            ->setParameter('type', GroupTypes::HIGROUP_TAG)
            ->getResult();

        $templates = $em->createQuery('SELECT t FROM App\\Entity\\legacy\\YLFlexMetadataTemplate t WHERE t.project = :projectId')
            ->setParameter('projectId', $projectId)
            ->getResult();

        $publicationGroups = array_values(array_filter(
            array_merge($groups, $tags),
            static fn (mixed $group): bool => $group instanceof YLGroup
        ));
        $groupContentIds = $this->legacyPublicationReadModel->findGroupContentIds(array_map(
            static fn (YLGroup $group): int => $group->getId(),
            $publicationGroups
        ));
        $metadataByOwner = $this->legacyPublicationReadModel->findMetadataByOwner($projectId);

        $publicationData = new PublicationData(count($projectContext['languages']));
        $publicationData->objectTitleKey = $projectContext['preferences']['admin.preview.objectTitleField'] ?? null;

        $sortedGroups = $this->sortPublicationEntitiesByPreference(
            array_values(array_filter($groups, static fn (mixed $group): bool => $group instanceof YLGroup)),
            $projectContext['preferences']['groupSortOrder'] ?? ''
        );

        $sortedTemplates = $this->sortPublicationEntitiesByPreference(
            array_values(array_filter($templates, static fn (mixed $template): bool => $template instanceof YLFlexMetadataTemplate)),
            $projectContext['preferences']['templateSortOrder'] ?? ''
        );

        foreach ($items as $item) {
            if (!$item instanceof YLBase) {
                continue;
            }

            if ($item instanceof YLObject) {
                $publicationData->items[$item->getUUID()] = new YLPubObject($item, $metadataByOwner, $projectId);
                continue;
            }

            $publicationData->items[$item->getUUID()] = $this->buildPublicationItem(
                $item,
                $projectId,
                $metadataByOwner[$item->getId()] ?? []
            );
        }

        foreach ($sortedGroups as $group) {
            if (!$group instanceof YLGroup || $group->getType() === GroupTypes::HIGROUP_TRASH) {
                continue;
            }

            $publicationGroup = new YLPubGroup($group, $metadataByOwner[$group->getId()] ?? []);
            $publicationGroup->setContents($groupContentIds[$group->getId()] ?? []);
            $publicationData->groups[] = $publicationGroup;
        }

        foreach ($tags as $tag) {
            if (!$tag instanceof YLGroup) {
                continue;
            }

            $publicationTag = new YLPubGroup($tag, $metadataByOwner[$tag->getId()] ?? []);
            $publicationTag->setContents($groupContentIds[$tag->getId()] ?? []);
            $publicationData->tags[$tag->getUUID()] = $publicationTag;
        }

        $publicationData->titles = $projectContext['titles'];

        foreach ($sortedTemplates as $template) {
            $publicationData->templates[$template->getNamespacePrefix()] = $this->buildPublicationTemplate($template);
        }

        $publicationData->lang = $projectContext['defaultLanguage'];
        $publicationData->languages = $projectContext['languages'];
        $publicationData->start = $projectContext['startObjectId'];

        return $publicationData;
    }

    private function buildPublicationItem(YLBase $item, int $projectId, array $metadata): array
    {
        $base = [
            'base' => $item->getBase(),
            'id' => $item->getId(),
            'uuid' => $item->getUUID(),
            'timestamp' => $item->getTimestamp(),
            'metadata' => array_values($metadata),
            'projectID' => $projectId,
        ];

        if ($item instanceof YLURL) {
            return [
                'url' => $item->getUrl(),
                'title' => $item->getTitle(),
                'lastAccess' => $item->getLastAccess(),
                ...$base,
            ];
        }

        if ($item instanceof YLLightTable) {
            return [
                'title' => $item->getTitle(),
                'xml' => $item->getXml(),
                ...$base,
            ];
        }

        return $base;
    }

    private function buildPublicationTemplate(YLFlexMetadataTemplate $template): array
    {
        $entries = [];
        foreach ($template->getEntries() as $entry) {
            if (!$entry instanceof YLFlexMetadataSet) {
                continue;
            }

            $displayNames = [];
            foreach ($entry->getDisplayNames() as $displayName) {
                if (!$displayName instanceof YLFlexMetadataName) {
                    continue;
                }

                $displayNames[] = [
                    'id' => $displayName->getId(),
                    'displayName' => $displayName->getDisplayName(),
                    'language' => $displayName->getLanguage(),
                ];
            }

            $entries[] = [
                'id' => $entry->getId(),
                'richText' => $entry->isRichText(),
                'tagname' => $entry->getTagname(),
                'displayNames' => $displayNames,
            ];
        }

        return [
            'id' => $template->getId(),
            'namespacePrefix' => $template->getNamespacePrefix(),
            'namespaceURI' => $template->getNamespaceURI(),
            'namespaceURL' => $template->getNamespaceURL(),
            'entries' => $entries,
            'sortOrder' => $template->getSortOrder(),
        ];
    }

    private function buildPublicationExportData(
        YLProject $project,
        PublicationExportRequest $exportRequest,
        EntityManager $em
    ): PublicationData
    {
        $projectContext = $this->legacyPublicationReadModel->findProjectContext($project->getId());
        if ($projectContext === null) {
            throw new \RuntimeException('Publication project context is unavailable.');
        }

        $publicationData = $this->buildPublicationData($project->getId(), $projectContext, $em);

        if ($exportRequest->contentScope === 'selection') {
            return LegacyPublicationSelection::apply($publicationData, $exportRequest, $this->legacyPublicationReadModel->findTrashedContentIds($project->getId()));
        }
        if ($exportRequest->contentScope === 'project') return $publicationData;

        if ($exportRequest->groups !== []) {
            $filteredGroups = [];
            foreach ($publicationData->groups as $group) {
                if ($group instanceof YLPubGroup && in_array($group->uuid, $exportRequest->groups, true)) {
                    $filteredGroups[] = $group;
                }
            }

            $publicationData->groups = $filteredGroups;
        }

        if ($exportRequest->texts !== [] || $exportRequest->lightTables !== []) {
            foreach ($publicationData->groups as $group) {
                if (!$group instanceof YLPubGroup) {
                    continue;
                }

                $filteredContents = [];
                foreach ($group->contents as $contentId) {
                    $content = $em->find(YLBase::class, (int) $contentId);
                    if (!$content instanceof YLBase) {
                        $filteredContents[] = (int) $contentId;
                        continue;
                    }

                    if ($content instanceof YLText) {
                        if ($exportRequest->texts === [] || in_array($content->getUUID(), $exportRequest->texts, true)) {
                            $filteredContents[] = (int) $contentId;
                        }
                        continue;
                    }

                    if ($content instanceof YLLightTable) {
                        if ($exportRequest->lightTables === [] || in_array($content->getUUID(), $exportRequest->lightTables, true)) {
                            $filteredContents[] = (int) $contentId;
                        }
                        continue;
                    }

                    $filteredContents[] = (int) $contentId;
                }

                $group->setContents($filteredContents);
            }
        }

        foreach (array_keys($publicationData->items) as $uuid) {
            $item = $publicationData->items[$uuid] ?? null;

            $itemType = is_array($item) ? ($item['base'] ?? null) : null;
            if ($itemType === 'YLText' && !in_array($uuid, $exportRequest->texts, true)) {
                unset($publicationData->items[$uuid]);
                continue;
            }

            if ($itemType === 'YLLightTable' && !in_array($uuid, $exportRequest->lightTables, true)) {
                unset($publicationData->items[$uuid]);
            }
        }

        return $publicationData;
    }

    private function createPublicationExportRequest(mixed $payload): PublicationExportRequest
    {
        $request = new PublicationExportRequest();
        if (!is_array($payload)) {
            return $request;
        }

        if (array_key_exists('contentScope', $payload)) {
            if (!in_array($payload['contentScope'], ['selection', 'project'], true)) {
                throw new \InvalidArgumentException('Unknown publication content scope.');
            }
            $request->contentScope = $payload['contentScope'];
        }

        $request->metadata = $this->normalizeRequestStringList($payload['metadata'] ?? []);
        $request->groups = $this->normalizeRequestStringList($payload['groups'] ?? []);
        $request->texts = $this->normalizeRequestStringList($payload['texts'] ?? []);
        $request->lightTables = $this->normalizeRequestStringList($payload['lightTables'] ?? []);

        return $request;
    }

    /** @return list<int> */
    private function publicationExportViewIds(YLProject $project, PublicationData $data, PublicationExportRequest $request, EntityManager $em): array
    {
        if ($request->contentScope === 'selection') return LegacyPublicationSelection::viewIds($data);

        return array_map(
            static fn (array $row): int => (int) $row['id'],
            $em->createQuery('SELECT v.id AS id FROM App\\Entity\\legacy\\YLView v WHERE v.project = :project ORDER BY v.id ASC')
                ->setParameter('project', $project)->getArrayResult()
        );
    }

    private function findProjectPreferenceValue(YLProject $project, string $key, ?string $default = null): ?string
    {
        $preference = MetadataHelper::findPreference($project, $key);

        return $preference?->getValue() ?? $default;
    }

    private function sortPublicationEntitiesByPreference(array $entities, string $sortOrder): array
    {
        $positions = [];
        $position = 0;
        foreach (explode(',', $sortOrder) as $entityId) {
            $entityId = trim($entityId);
            if ($entityId === '' || !ctype_digit($entityId)) {
                continue;
            }

            $positions[(int) $entityId] = $position;
            $position++;
        }

        $indexedEntities = [];
        foreach ($entities as $index => $entity) {
            if (!is_object($entity) || !method_exists($entity, 'getId')) {
                continue;
            }

            $indexedEntities[] = [
                'entity' => $entity,
                'position' => $positions[$entity->getId()] ?? -1,
                'index' => $index,
            ];
        }

        usort(
            $indexedEntities,
            static function (array $left, array $right): int {
                $positionComparison = $left['position'] <=> $right['position'];
                if ($positionComparison !== 0) {
                    return $positionComparison;
                }

                return $left['index'] <=> $right['index'];
            }
        );

        return array_map(static fn (array $item): object => $item['entity'], $indexedEntities);
    }

    private function normalizeRequestStringList(mixed $value): array
    {
        if (!is_array($value)) {
            return [];
        }

        $normalized = [];
        foreach ($value as $item) {
            if (is_scalar($item)) {
                $normalized[] = (string) $item;
            }
        }

        return $normalized;
    }

    private function getPublicationAssetsDirectory(): ?string
    {
        // Ship the reviewed viewer from this release, never an unversioned sibling checkout.
        $directory = (string) $this->getParameter('kernel.project_dir') . '/public/app/previewer';

        $resolved = realpath($directory);

        return is_string($resolved) && is_dir($resolved) ? $resolved : null;
    }

    private function allowLongRunningArchiveExport(): void
    {
        // Large legacy projects routinely need more than PHP's common
        // 30-second request budget to assemble their media ZIP. The Java
        // service had no comparable per-request deadline. Web-server or proxy
        // limits remain deployment concerns and are intentionally unaffected.
        if (function_exists('set_time_limit')) {
            @set_time_limit(0);
        }
    }

    private function addDirectoryToZip(\ZipArchive $zip, string $directory, string $basePath = ''): void
    {
        $iterator = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($directory, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::SELF_FIRST
        );

        $prefix = $basePath !== '' ? trim(str_replace('\\', '/', $basePath), '/') . '/' : '';
        $directoryLength = strlen(rtrim($directory, DIRECTORY_SEPARATOR)) + 1;

        foreach ($iterator as $fileInfo) {
            $pathName = $fileInfo->getPathname();
            $relativePath = substr($pathName, $directoryLength);
            if (!is_string($relativePath) || $relativePath === false || $relativePath === '') {
                continue;
            }

            $zipPath = $prefix . str_replace(DIRECTORY_SEPARATOR, '/', $relativePath);
            if ($fileInfo->isDir()) {
                $zip->addEmptyDir(rtrim($zipPath, '/'));
                continue;
            }

            $zip->addFile($pathName, $zipPath);
        }
        if (is_file($directory . '/offline.html') && !$zip->addFile($directory . '/offline.html', $prefix . 'index.html')) {
            throw new \RuntimeException('Could not add publication entry point.');
        }
    }

    private function addFileToZip(\ZipArchive $zip, string $sourcePath, string $zipPath): void
    {
        if (is_file($sourcePath)) {
            $zip->addFile($sourcePath, str_replace(DIRECTORY_SEPARATOR, '/', $zipPath));
        }
    }

    private function renderLayer(YLLayer $layer): ?string
    {
        return $this->legacyLayerThumbnailRenderer->render($layer);
    }
    

/*

    
    //-------------------------
    // User Methods
    //-------------------------
    /**
     * WebService method: Returns the role for the current user in the current
     * project. If no project is selected <code>null</code> is returned.
     *
     * @return role of current user in current project or <code>null</code> if
     * no project is selected.
     */

//    @Secured
    #[Route('/getCurrentRole/{projectID}', methods:['GET'])]
    public function getCurrentRole(int $projectID ):JsonResponse {
        $this->sanityCheck();

        if ($this->isSysop()) {
            return $this->json(YL_Roles::ADMIN->name);
        }
        
        $em = $this->getEntityManager();

        $currentUserId = $this->getAuthenticatedUserId();
        if ($currentUserId === null) {
            return $this->json('', Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    	
    	$curRole = null;
    	try {
            $curRole = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE IDENTITY(r.project) = :projectID AND IDENTITY(r.user) = :userID')
    			->setParameter("projectID", $projectID)
            ->setParameter("userID", $currentUserId)
    			->getSingleResult();
    	} catch (NoResultException $e) {
            return $this->json("", Response::HTTP_NOT_FOUND);
    	}

        return $this->json($curRole->getType()->name);
    }

    /**
     * WebService method: Returns the role for a given user ID in a given
     * project ID. A project admin may only call this function with the current
     * project ID (where he or she is the admin). A regular user or guest cannot
     * invoke this function. The sysop user may use any registered user and
     * project ID.
     *
     * param $userID user ID for role lookup
     * param $projectID project ID for role lookup
     * return $role for given user in given project
     * throws $HIServiceException thrown if no project is selected (when invoked
     * by admin) or the given user does not belong to the given project
     * throws $HIPrivilegeException thrown if invoked by admin with different
     * project ID than the current project or if invoked by regular user or
     * guest.
     * throws $HIEntityNotFoundException thrown if user ID or project ID could
     * not be found
     * thrown if HIEditor WebService is in
     * maintenance mode
     */

//    @Secured
    #[Route('/adminGetRoleInProject/user/{userID}/project/{projectID}', methods:['GET'])]
    #[ProjectAdminRequired]
    public function adminGetRoleInProject (int $userID, int $projectID):Response {
    	
        $em = $this->doctrine->getManager();

        $role = $this->getRole($userID, $projectID, $em);
        if ($role == null) return new Response(null,Response::HTTP_NOT_FOUND);

        return new Response($role->getType()->name);
    }

    public static function findPreferenceValue(array $prefs, string $key):string {
        foreach ($prefs as $pref) {
            if ( strcmp($pref->getKey(), $key ) == 0) return $pref->getValue();
        }
        return null;
    }

    private function checkAndPerformUpgradeInternal(YLProject $project, ObjectManager $em): void
    {
        $createdPreferences = $this->legacyProjectUpgrade->createMissingPreferences($project);
        if ($createdPreferences === []) {
            return;
        }

        try {
            foreach ($createdPreferences as $preference) {
                $em->persist($preference);
            }
            $em->persist($project);
            $em->flush();
        } catch (\Throwable $exception) {
            foreach ($createdPreferences as $preference) {
                $project->getPreferences()->removeElement($preference);
            }
            $this->logger->error('Failed to create legacy project compatibility preferences.', [
                'exception' => $exception,
                'projectId' => $project->getId(),
            ]);
        }
    }
    
    // -- SYSOP METHOD, a user gets a list of all his projects, the sysop gets all projects in the database --
//	@Secured
    #[Route('/getProjects', methods:['GET'])]
    public function getProjects():JsonResponse {
        $this->sanityCheck();

//        List<YLProject> projects;
        $projects = null;

        $query = 'SELECT DISTINCT p FROM App\\Entity\\legacy\\YLProject p JOIN App\\Entity\\legacy\\YLRole r ON r.project = p WHERE IDENTITY(r.user) = :userID';
        // the sysop user gets all projects currently in db
        $em = $this->getEntityManager();
        $currentUserId = $this->getAuthenticatedUserId();
        if ($this->isSysop()) {
            $query = "SELECT p FROM App\Entity\legacy\YLProject p";
            $projects = $em->createQuery($query)->getResult();
        } elseif ($currentUserId !== null) {
            $projects = $em->createQuery($query)
                    ->setParameter("userID", $currentUserId)
                    ->getResult();
        } else {
            return $this->json([], Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        foreach ($projects as $project) {
            $project->setUsed(YendaApplication::getStorageManager()->getUsedSpaceProject($project));

            if ($project->getStartObject() != null) {
                $project->setStartObjectInfo($this->createContentQuickInfo($project->getStartObject()));
            }
            $this->checkAndPerformUpgradeInternal($project, $em);
        }
        return $this->json($projects);
    }

    // -- SYSOP METHOD --
    //     @Secured
    #[Route('/sysopCreateUser', methods:['POST'])]
    #[SysopRequired]
    public function sysopCreateUser(Request $request): JsonResponse 
    {
        if (!$this->isSysop()) {
            return $this->json("You need to be sysop for this method.", Response::HTTP_FORBIDDEN);
        }

        $em = $this->getEntityManager();
        $data = $this->parseJsonRequest($request);
        if (!is_array($data)) {
            return $this->json("Invalid request data", Response::HTTP_BAD_REQUEST);
        }

        if (
            !array_key_exists('firstName', $data)
            || !array_key_exists('lastName', $data)
            || !array_key_exists('userName', $data)
            || !array_key_exists('email', $data)
        ) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $firstName = (string) $data['firstName'];
        $lastName = (string) $data['lastName'];
        $userName = (string) $data['userName'];
        $passwordHash = isset($data['passwordHash']) && is_scalar($data['passwordHash'])
            ? (string) $data['passwordHash']
            : '';
        $email = (string) $data['email'];
        $password = isset($data['password']) && is_scalar($data['password']) ? (string) $data['password'] : '';

        if ($lastName === '' || $userName === '' || ($password === '' && $passwordHash === '')) {
            return $this->json('A required parameter was empty!', Response::HTTP_NOT_ACCEPTABLE);
        }
        if ($password !== '' && mb_strlen($password) < 6) {
            return $this->json('Password must contain at least 6 characters.', Response::HTTP_NOT_ACCEPTABLE);
        }

        try {
            $existingUser = $em->createQuery("SELECT u FROM App\Entity\legacy\YLUser u WHERE u.userName = :userName")
                ->setParameter('userName', $userName)
                ->getSingleResult();

            if ($existingUser instanceof YLUser) {
                return $this->json('Username already taken!', Response::HTTP_NOT_ACCEPTABLE);
            }
        } catch (NoResultException) {
        }

        $user = new YLUser($firstName, $lastName, $email, $userName, $password);
        // New browser clients send the clear password over the authenticated
        // HTTPS session so the server generates the salt and hash. Preserve the
        // historical pre-hashed payload for old Java clients that do not send it.
        if ($password === '') {
            $user->setPasswordHash($passwordHash);
        }

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($user);
            $em->flush();
            if ($password !== '') {
                $this->getLegacyPasswordHashManager()->setPassword($user, $password);
                $em->persist($user);
                $em->flush();
            }
            $em->getConnection()->commit();
        } catch (\Throwable $exception) {
            if ($em->getConnection()->isTransactionActive()) {
                $em->getConnection()->rollBack();
            }
            $this->logger->error('Failed to create legacy user.', ['exception' => $exception]);
            return $this->json('Error creating user', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->json($user);
    }

    // -- ADMIN METHOD --
    //     @Secured
    #[Route('/adminGetUserByID/{userID}', methods:['GET'])]
    #[AnyProjectAdminRequired]
    public function adminGetUserByID(int $userID): JsonResponse
    {
        $em = $this->doctrine->getManager();
        
        $user = $em->find(YLUser::class, $userID);
        if (!$user) {
            return $this->json("User not found!", Response::HTTP_NOT_FOUND);
        }
        return $this->json($user);
    }

    // -- ADMIN METHOD --
//    @Secured
    #[Route('/adminGetUserByUserName/{userName}', methods:['GET'])]
    #[AnyProjectAdminRequired]
    public function adminGetUserByUserName(string $userName):JsonResponse {

        $user = null;
        /*
        try {
			checkParam(userName, false);
		} catch (Exception ex) {
        	return Response.status(Status.NOT_ACCEPTABLE).entity(new YendaServiceError(ex.getMessage())).build();
		}
        */
        // retrieve user record
        $em = $this->doctrine->getManager();
        try {
            $user = $em->createQuery("SELECT u FROM App\Entity\legacy\YLUser u WHERE u.userName = :userName")
                    ->setParameter("userName", $userName)->getSingleResult();
        } catch (NoResultException $e) {
            return $this->json("User not found!", Response::HTTP_NOT_FOUND);
//            Response.status(Status.NOT_FOUND).entity(new YendaServiceError("User not found!")).build();
        }
        return $this->json($user);
//        return Response.ok().entity(user).build();
    }

    // -- SYSOP METHOD, however a user may edit his own profile --
    #[Route('/updateUser', methods:['PATCH'])]
    #[SelfOrSysopRequired(payloadField: 'id')]
    public function updateUser(Request $request): Response
    {
        $this->sanityCheck();

        $data = $this->parseJsonRequest($request);
        if (!is_array($data) || !isset($data['id'])) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        if (!array_key_exists('firstName', $data) || !array_key_exists('lastName', $data) || !array_key_exists('email', $data)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $lastName = (string) $data['lastName'];
        if ($lastName === '') {
            return $this->json('A required parameter was empty!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, (int) $data['id']);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $currentUserId = $this->getAuthenticatedUserId();
        if ($currentUserId === null) {
            return $this->json('Yenda::API:Assert Error', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        if ($user->getId() !== $currentUserId && !$this->isSysop()) {
            return $this->json("You can't edit another user's profile!", Response::HTTP_FORBIDDEN);
        }

        $user->setFirstName((string) $data['firstName']);
        $user->setLastName($lastName);
        $user->setEmail((string) $data['email']);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($user);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception) {
            $em->getConnection()->rollBack();
            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->textBooleanResponse(true);
    }

    // -- SYSOP METHOD, however a user may edit his own profile --
    #[Route('/updateUserPassword/{userID}', methods:['PATCH'])]
    #[SelfOrSysopRequired(routeParameter: 'userID')]
    public function updateUserPassword(int $userID, Request $request): Response
    {
        $this->sanityCheck();

        $password = $this->extractStringRequestValue($request, 'password');
        if ($password === null || mb_strlen($password) < 6) {
            return $this->json('A required parameter was empty!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $currentUserId = $this->getAuthenticatedUserId();
        if ($currentUserId === null) {
            return $this->json('Yenda::API:Assert Error', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        if ($user->getId() !== $currentUserId && !$this->isSysop()) {
            return $this->json("You can't edit another user's profile!", Response::HTTP_FORBIDDEN);
        }

        try {
            $actor = $user->getId() === $currentUserId ? 'self' : 'sysop';
            $this->getAccountPasswordManager()->changePassword($user, $password, $actor);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to update a legacy user password: '.$exception->getMessage(), [
                'userID' => $userID,
                'exception' => $exception,
            ]);

            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->textBooleanResponse(true);
    }

    // -- SYSOP METHOD --
    #[Route('/sysopDeleteUser/{userID}', methods:['DELETE'])]
    #[SysopRequired]
    public function sysopDeleteUser(int $userID): Response
    {
        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        if (strcasecmp($user->getUserName(), 'sysop') === 0) {
            return $this->json("can't delete the sysop user!", Response::HTTP_FORBIDDEN);
        }

        $currentUserId = $this->getAuthenticatedUserId();
        if ($currentUserId !== null && $currentUserId === $userID) {
            return $this->json("can't delete current (logged in) user!", Response::HTTP_FORBIDDEN);
        }

        $roles = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE r.user = :user')
            ->setParameter('user', $user)
            ->getResult();

        $em->getConnection()->beginTransaction();
        try {
            foreach ($roles as $role) {
                $em->remove($role);
            }
            $em->remove($user);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception) {
            $em->getConnection()->rollBack();
            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        // The database deletion is authoritative. Clean additive browser-only
        // security state afterward so an encrypted orphan cannot bind a future
        // reused ID. A cleanup outage is logged for operations without falsely
        // reporting that the already committed account deletion rolled back.
        foreach ([
            'browser MFA' => $this->browserMfaStore,
            'browser passkeys' => $this->browserPasskeyStore,
        ] as $stateName => $store) {
            if ($store === null) {
                continue;
            }

            try {
                $store->purgeAfterUserDeletion($userID);
            } catch (\Throwable $exception) {
                $this->logger->error('Failed to purge '.$stateName.' state for a deleted legacy user: '.$exception->getMessage(), [
                    'userID' => $userID,
                    'exception' => $exception,
                ]);
            }
        }

        return $this->textBooleanResponse(true);
    }

    // -- SYSOP METHOD --
    #[Route('/sysopGetProjectsForUser/{userID}', methods:['GET'])]
    #[SysopRequired]
    public function sysopGetProjectsForUser(int $userID): JsonResponse
    {
        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $projects = $em->createQuery('SELECT DISTINCT p FROM App\\Entity\\legacy\\YLProject p JOIN App\\Entity\\legacy\\YLRole r ON r.project = p WHERE r.user = :user')
            ->setParameter('user', $user)
            ->getResult();

        foreach ($projects as $project) {
            if ($project instanceof YLProject && $project->getStartObject() != null) {
                $project->setStartObjectInfo($this->createContentQuickInfo($project->getStartObject()));
            }
        }

        return $this->json($projects);
    }

     // -- ADMIN METHOD --
     #[Route('/adminSetProjectRole/project/{projectID}/user/{userID}/role/{role}', methods:['PATCH'])]
     #[ProjectAdminRequired]
        public function adminSetProjectRole(int $projectID, int $userID, string $role): Response
    {
        $this->sanityCheck();

		$resolvedRole = $this->resolveLegacyRole($role);
		if (!$resolvedRole instanceof YL_Roles) {
			return $this->json('Invalid role!', Response::HTTP_NOT_ACCEPTABLE);
		}

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $currentUserId = $this->getAuthenticatedUserId();
        if ($currentUserId !== null && $currentUserId === $userID) {
            return $this->json("You can't take away your admin status!", Response::HTTP_FORBIDDEN);
        }

        try {
            $projectRole = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE r.user = :user AND IDENTITY(r.project) = :projectID')
                ->setParameter('user', $user)
                ->setParameter('projectID', $projectID)
                ->getSingleResult();
        } catch (NoResultException) {
            return $this->json('User does not belong to project!', Response::HTTP_FORBIDDEN);
        }

        if (!$projectRole instanceof YLRole) {
            return $this->json('User does not belong to project!', Response::HTTP_FORBIDDEN);
        }

        $projectRole->setType($resolvedRole);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($projectRole);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception) {
            $em->getConnection()->rollBack();
            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->textBooleanResponse(true);
    }

    // -- ADMIN METHOD --
    #[Route('/adminRemoveUserFromProject/project/{projectID}/user/{userID}', methods:['DELETE'])]
    #[ProjectAdminRequired]
    public function adminRemoveUserFromProject(int $projectID, int $userID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $currentUserId = $this->getAuthenticatedUserId();
        if ($currentUserId !== null && $currentUserId === $userID && !$this->isSysop()) {
            return $this->json("You can't modify the current user!", Response::HTTP_FORBIDDEN);
        }

        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        try {
            $projectRole = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE r.user = :user AND r.project = :project')
                ->setParameter('user', $user)
                ->setParameter('project', $project)
                ->getSingleResult();
        } catch (NoResultException) {
            return $this->json('User does not belong to current project!', Response::HTTP_NOT_FOUND);
        }

        if (!$projectRole instanceof YLRole) {
            return $this->json('User does not belong to current project!', Response::HTTP_NOT_FOUND);
        }

        $em->getConnection()->beginTransaction();
        try {
            $em->remove($projectRole);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception) {
            $em->getConnection()->rollBack();
            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->textBooleanResponse(true);
    }

    // -- SYSOP METHOD, sysops can add/remove users to/from any project --
    #[Route('/sysopAddUserToProject/project/{projectID}/user/{userID}/role/{role}', methods:['POST'])]
    #[SysopRequired]
        public function sysopAddUserToProject(int $projectID, int $userID, string $role): Response
    {
        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

		$resolvedRole = $this->resolveLegacyRole($role);
		if (!$resolvedRole instanceof YL_Roles) {
			return $this->json('Invalid role!', Response::HTTP_NOT_ACCEPTABLE);
		}

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        try {
			$this->setRole($user, $project, $resolvedRole, $em);
        } catch (Exception) {
            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->textBooleanResponse(true);
    }

    // -- SYSOP METHOD --
    #[Route('/sysopRemoveUserFromProject/project/{projectID}/user/{userID}', methods:['DELETE'])]
    #[SysopRequired]
    public function sysopRemoveUserFromProject(int $projectID, int $userID): Response
    {
        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

        $em = $this->getEntityManager();
        $user = $em->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->json('User not found!', Response::HTTP_NOT_FOUND);
        }

        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        try {
            $projectRole = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE r.user = :user AND r.project = :project')
                ->setParameter('user', $user)
                ->setParameter('project', $project)
                ->getSingleResult();
        } catch (NoResultException) {
            return $this->json('User does not belong to project!', Response::HTTP_NOT_FOUND);
        }

        if (!$projectRole instanceof YLRole) {
            return $this->json('User does not belong to project!', Response::HTTP_NOT_FOUND);
        }

        $em->getConnection()->beginTransaction();
        try {
            $em->remove($projectRole);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception) {
            $em->getConnection()->rollBack();
            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->textBooleanResponse(true);
    }

    // -- SYSOP METHOD --
    #[Route('/sysopGetUsers', methods:['GET'])]
    #[SysopRequired]
    public function sysopGetUsers(): JsonResponse
    {
        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

        $users = $this->getEntityManager()
            ->createQuery('SELECT u FROM App\\Entity\\legacy\\YLUser u ORDER BY u.lastName')
            ->getResult();

        return $this->json($users);
    }

    #[Route('/adminGetUsers', methods:['GET'])]
    #[AnyProjectAdminRequired]
    public function adminGetUsers(): JsonResponse
    {
        $this->sanityCheck();

        $users = $this->getEntityManager()
            ->createQuery('SELECT u FROM App\\Entity\\legacy\\YLUser u ORDER BY u.lastName')
            ->getResult();

        return $this->json($users);
    }

    // -- SYSOP METHOD --
    #[Route('/sysopGetUsersForProject/{projectID}', methods:['GET'])]
    #[SysopRequired]
    public function sysopGetUsersForProject(int $projectID): JsonResponse
    {
        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $users = $em->createQuery('SELECT DISTINCT u FROM App\\Entity\\legacy\\YLUser u JOIN App\\Entity\\legacy\\YLRole r ON r.user = u WHERE r.project = :project ORDER BY u.lastName, u.firstName, u.userName')
            ->setParameter('project', $project)
            ->getResult();

        return $this->json($users);
    }

    #[Route('/adminGetProjectUsers/{projectID}', methods:['GET'])]
    #[ProjectAdminRequired]
    public function adminGetProjectUsers(int $projectID): JsonResponse
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $users = $em->createQuery('SELECT DISTINCT u FROM App\\Entity\\legacy\\YLUser u JOIN App\\Entity\\legacy\\YLRole r ON r.user = u WHERE r.project = :project ORDER BY u.lastName, u.firstName, u.userName')
            ->setParameter('project', $project)
            ->getResult();

        return $this->json($users);
    }

    // -- ADMIN METHOD, admins may add/remove users to/from the current project --
    #[Route('/adminAddUserToProject/project/{projectID}/user/{userID}/role/{role}', methods:['POST'])]
    #[ProjectAdminRequired]
//    @Secured
    public function adminAddUserToProject(
        int $projectID,
        int $userID,
        string $role
    ): JsonResponse {
		$resolvedRole = $this->resolveLegacyRole($role);
		if (!$resolvedRole instanceof YL_Roles) {
			return $this->json('Invalid role!', Response::HTTP_NOT_ACCEPTABLE);
		}

        $em = $this->doctrine->getManager();

        // retrieve user record
        $user = $em->find(YLUser::class, $userID);
        if (!$user) {
            return $this->json("User not found!", Response::HTTP_NOT_FOUND);
        }

        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        // check if user is already in project
        $projectRole = null;
        try {
            $projectRole = $em->createQuery("SELECT r FROM App\Entity\legacy\YLRole r WHERE r.user = :user AND r.project = :project")
                ->setParameter("user", $user)
                ->setParameter("project", $curProject)
                ->getSingleResult();
        } catch (NoResultException $e) {
            // User is not in the project yet, which is fine.
        }

        try {
            $em->getConnection()->beginTransaction();
            if ($projectRole === null) {
                // add user to project
                $projectRole = new YLRole($user, $curProject, $resolvedRole);
                $em->persist($projectRole);
            } else {
                $currentUserId = $this->getAuthenticatedUserId();
                if ($currentUserId !== null
                    && $currentUserId === $userID
                    && !$this->isSysop()
                    && $resolvedRole !== YL_Roles::ADMIN
                ) {
                    $em->getConnection()->rollBack();
                    return $this->json("You can't take away your admin status!", Response::HTTP_FORBIDDEN);
                }
                // user already in project, just change role privileges
                $projectRole->setType($resolvedRole);
                $em->persist($projectRole);
            }
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            // Log the exception $ex->getMessage()
            return $this->json(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('add-user', $curProject->getId(), $user);

        return $this->json(true);
    }

 
    //-------------------------
    // Project Methods
    //-------------------------

    // -- SYSOP METHOD --
    //    @Secured
    #[Route('/sysopCreateProject/{adminUsername}/language/{defaultLanguage}', methods:['POST'])]
    #[SysopRequired]
    public function sysopCreateProject(
        string $adminUsername,
        string $defaultLanguage
    ): JsonResponse {
        if (!$this->isSysop()) {
            return $this->json(
                "You need to be sysop for this method.",
                Response::HTTP_FORBIDDEN
            );
        }

        $adminUsernameError = $this->validateStringInput($adminUsername, false);
        $defaultLanguageError = $this->validateStringInput($defaultLanguage, false);
        if ($adminUsernameError !== null || $defaultLanguageError !== null) {
            return $this->json($adminUsernameError ?? $defaultLanguageError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        
        try {
            $projectAdmin = $em->createQuery(
                "SELECT u FROM App\Entity\legacy\YLUser u WHERE u.userName = :username"
            )
            ->setParameter("username", $adminUsername)
            ->getSingleResult();
        } catch (NoResultException $e) {
            return $this->json("User not found!", Response::HTTP_NOT_FOUND);
        }

        $importGroup = new YLGroup(GroupTypes::HIGROUP_IMPORT, false);
        $trashGroup = new YLGroup(GroupTypes::HIGROUP_TRASH, false);

        $project = new YLProject();
        $defLang = new YLLanguage($defaultLanguage);
        $defLang->setProject($project);
        $project->setDefaultLanguage($defLang);
        $project->getLanguages()->add($defLang);
        $importGroup->setProject($project);
        $trashGroup->setProject($project);

        $projMetadata = new YLProjectMetadata($defLang->getLanguageId(), '', $project);
        $project->getMetadata()->add($projMetadata);
        $groupSortOrder = new YLPreference('groupSortOrder', '', $project);
        $projectAdminRole = new YLRole($projectAdmin, $project, YL_Roles::ADMIN);

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();
            $em->persist($project);
            $em->persist($importGroup);
            $em->persist($trashGroup);
            $em->persist($projMetadata);
            $em->persist($groupSortOrder);
            $em->persist($projectAdminRole);
            $this->addSystemTemplates($project, $em);
            $em->flush();
            if ($this->getProjectIdentityRegistry()->isEnabled()) {
                $this->getProjectIdentityRegistry()->createForNewProject($project->getId(), $this->getAuthenticatedUserId());
            }
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $em->clear();
            $this->logger->error('Failed to create complete legacy project.', ['exception' => $exception]);

            return $this->json('Error creating project', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        return $this->json($project);
    }
    #[Route('/adminAddLanguageToProject/project/{projectID}/language/{language}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN)]
    public function adminAddLanguageToProject(int $projectID, string $language): Response
    {
        $this->sanityCheck();

        $languageError = $this->validateStringInput($language, false);
        if ($languageError !== null) {
            return $this->json($languageError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        foreach ($project->getLanguages() as $projectLanguage) {
            if ($projectLanguage instanceof YLLanguage && strcasecmp($projectLanguage->getLanguageId(), $language) === 0) {
                return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
            }
        }

        try {
            $newLanguage = $this->getLegacyProjectLanguageLifecycle()->addLanguage($em, $project, $language);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to add a language to a legacy project.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('add-language', $project->getId(), $newLanguage);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminRemoveLanguageFromProject/project/{projectID}/language/{language}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN)]
    public function adminRemoveLanguageFromProject(int $projectID, string $language): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $projectLanguage = $this->findProjectLanguage($project, $language);
        if (!$projectLanguage instanceof YLLanguage) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        if (strcasecmp($project->getDefaultLanguage()->getLanguageId(), $language) === 0) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        if ($project->getLanguages()->count() <= 1) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        try {
            $this->getLegacyProjectLanguageLifecycle()->removeLanguage($em, $project, $projectLanguage);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to remove a language from a legacy project.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('remove-language', $project->getId(), $projectLanguage);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminAddTemplateToProject/project/{projectID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN)]
    public function adminAddTemplateToProject(int $projectID, Request $request): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('Required parameter template missing!', Response::HTTP_BAD_REQUEST);
        }

        $entriesPayload = $payload['entries'] ?? null;
        if (!is_array($entriesPayload)) {
            return $this->json('Required parameter template.entries missing!', Response::HTTP_BAD_REQUEST);
        }

        $template = new YLFlexMetadataTemplate();
        $template->setNamespacePrefix($this->extractArrayStringValue($payload, 'namespacePrefix') ?? '');
        $template->setNamespaceURI($this->extractArrayStringValue($payload, 'namespaceURI') ?? '');
        $template->setNamespaceURL($this->extractArrayStringValue($payload, 'namespaceURL') ?? '');
        $template->setProject($project);
        $template->setEntries(new ArrayCollection());

        foreach ($project->getTemplates() as $projectTemplate) {
            if ($projectTemplate instanceof YLFlexMetadataTemplate
                && strcasecmp($projectTemplate->getNamespacePrefix(), $template->getNamespacePrefix()) === 0) {
                return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
            }
        }

        $entries = [];
        $tags = [];
        foreach ($entriesPayload as $entryPayload) {
            if (!is_array($entryPayload)) {
                return $this->json('Required parameter tag name missing!', Response::HTTP_BAD_REQUEST);
            }

            $tagName = $this->extractArrayStringValue($entryPayload, 'tagname');
            if ($tagName === null) {
                return $this->json('Required parameter tag name missing!', Response::HTTP_BAD_REQUEST);
            }

            foreach ($tags as $existingTag) {
                if ($existingTag === $tagName) {
                    return $this->json('Duplicate tag name not allowed!', Response::HTTP_BAD_REQUEST);
                }
            }
            $tags[] = $tagName;

            $set = new YLFlexMetadataSet(
                $tagName,
                $template,
                $this->extractArrayBoolValue($entryPayload, 'richText', $this->extractArrayBoolValue($entryPayload, 'richtext'))
            );

            foreach ($this->normalizeDisplayNamePayloads($entryPayload['displayNames'] ?? null) as $displayNamePayload) {
                $language = $this->extractArrayStringValue($displayNamePayload, 'language');
                $displayName = $this->extractArrayStringValue($displayNamePayload, 'displayName');
                if ($language === null || $displayName === null) {
                    continue;
                }

                $set->getDisplayNames()->add(new YLFlexMetadataName($language, $displayName, $set));
            }

            $entries[] = $set;
        }

        try {
            $this->getLegacyTemplateLifecycle()->addTemplate($em, $project, $template, $entries);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to add legacy template to project.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('add-template', $project->getId(), $template);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminUpdateTemplate/template/{templateID}/templateURI/{templateURI}/templateURL/{templateURL}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::TEMPLATE, resourceIdParameter: 'templateID')]
    public function adminUpdateTemplate(int $templateID, string $templateURI, string $templateURL): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $template = $em->find(YLFlexMetadataTemplate::class, $templateID);
        if (!$template instanceof YLFlexMetadataTemplate) {
            return $this->json('Template not found!', Response::HTTP_NOT_FOUND);
        }

        $template->setNamespaceURI($templateURI);
        $template->setNamespaceURL($templateURL);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($template);
            $em->persist($template->getProject());
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to update legacy template.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-template', $template->getProject()->getId(), $template);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminUpdateTemplate/{templateID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::TEMPLATE, resourceIdParameter: 'templateID')]
    public function adminUpdateTemplatePatch(int $templateID, Request $request): Response
    {
        $this->sanityCheck();

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $namespaceURI = $this->extractArrayStringValue($payload, 'namespaceURI') ?? '';
        $namespaceURL = $this->extractArrayStringValue($payload, 'namespaceURL') ?? '';

        $em = $this->getEntityManager();
        $template = $em->find(YLFlexMetadataTemplate::class, $templateID);
        if (!$template instanceof YLFlexMetadataTemplate) {
            return $this->json('Template not found!', Response::HTTP_NOT_FOUND);
        }

        $template->setNamespaceURI($namespaceURI);
        $template->setNamespaceURL($namespaceURL);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($template);
            $em->persist($template->getProject());
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to update legacy template.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-template', $template->getProject()->getId(), $template);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminUpdateTemplateSortOrder/{templateID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::TEMPLATE, resourceIdParameter: 'templateID')]
    public function adminUpdateTemplateSortOrder(int $templateID, Request $request): Response
    {
        $this->sanityCheck();

        $sortOrder = $this->extractStringRequestValue($request, 'sortOrder');
        $sortOrderError = $this->validateStringInput($sortOrder, true);
        if ($sortOrderError !== null) {
            return $this->json($sortOrderError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $template = $em->find(YLFlexMetadataTemplate::class, $templateID);
        if (!$template instanceof YLFlexMetadataTemplate) {
            return $this->json('Template not found!', Response::HTTP_NOT_FOUND);
        }

        $template->setSortOrder($sortOrder);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($template);
            $em->persist($template->getProject());
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to update legacy template sort order.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-template', $template->getProject()->getId(), $template);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminRemoveTemplateFromProject/{templateID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::TEMPLATE, resourceIdParameter: 'templateID')]
    public function adminRemoveTemplateFromProject(int $templateID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $template = $em->find(YLFlexMetadataTemplate::class, $templateID);
        if (!$template instanceof YLFlexMetadataTemplate) {
            return $this->json('Template not found!', Response::HTTP_NOT_FOUND);
        }

        $project = $template->getProject();
        try {
            $this->getLegacyTemplateLifecycle()->removeTemplate($em, $project, $template);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to remove legacy template from project.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('remove-template', $project->getId(), $template);

        return $this->textBooleanResponse(true);
    }

    #[Route('/adminAddSetToTemplate/template/{templateID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::TEMPLATE, resourceIdParameter: 'templateID')]
    public function adminAddSetToTemplate(int $templateID, Request $request): JsonResponse
    {
        $this->sanityCheck();

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $tagName = $this->extractArrayStringValue($payload, 'tagname');
        $tagNameError = $this->validateStringInput($tagName, false);
        if ($tagNameError !== null) {
            return $this->json($tagNameError, Response::HTTP_NOT_ACCEPTABLE);
        }

        if (!preg_match('/^[a-zA-Z][a-zA-Z0-9_]*$/', $tagName)) {
            return $this->json('Tag name must conform to regular expression: "[a-zA-Z][a-zA-Z0-9_]*"!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $template = $em->find(YLFlexMetadataTemplate::class, $templateID);
        if (!$template instanceof YLFlexMetadataTemplate) {
            return $this->json('Template not found!', Response::HTTP_NOT_FOUND);
        }

        $project = $template->getProject();
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        foreach ($template->getEntries() as $set) {
            if ($set instanceof YLFlexMetadataSet && strcmp($set->getTagname(), $tagName) === 0) {
                return $this->json('Key tag name already exists in template!', Response::HTTP_CONFLICT);
            }
        }

        $newSet = new YLFlexMetadataSet($tagName, $template, $this->extractArrayBoolValue($payload, 'richText', $this->extractArrayBoolValue($payload, 'richtext')));

        try {
            $this->getLegacyTemplateLifecycle()->addSet($em, $project, $template, $newSet);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to add metadata set to legacy template.', ['exception' => $exception]);

            return $this->json('Error updating template!', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-template', $project->getId(), $template);

        return $this->json($newSet);
    }

    #[Route('/adminCreateSetDisplayName/set/{setID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::METADATA_SET, resourceIdParameter: 'setID')]
    public function adminCreateSetDisplayName(int $setID, Request $request): JsonResponse
    {
        $this->sanityCheck();

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $language = $this->extractArrayStringValue($payload, 'language');
        $languageError = $this->validateStringInput($language, false);
        if ($languageError !== null) {
            return $this->json($languageError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $displayName = $this->extractArrayStringValue($payload, 'displayName');
        $displayNameError = $this->validateStringInput($displayName, true);
        if ($displayNameError !== null) {
            return $this->json($displayNameError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $set = $em->find(YLFlexMetadataSet::class, $setID);
        if (!$set instanceof YLFlexMetadataSet) {
            return $this->json('Set not found!', Response::HTTP_NOT_FOUND);
        }

        $project = $set->getTemplate()->getProject();
        $name = $this->findSetDisplayName($set, $language);

        $em->getConnection()->beginTransaction();
        try {
            if (!$name instanceof YLFlexMetadataName) {
                $name = new YLFlexMetadataName($language, $displayName, $set);
                $set->getDisplayNames()->add($name);
            } else {
                $name->setDisplayName($displayName);
            }

            $em->persist($name);
            $em->persist($set);
            $em->persist($set->getTemplate());
            $em->persist($project);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to create legacy set display name.', ['exception' => $exception]);

            return $this->json('Error updating template!', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-template', $project->getId(), $set->getTagname());

        return $this->json($name);
    }

    #[Route('/adminUpdateSetDisplayName/set/{setID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::METADATA_SET, resourceIdParameter: 'setID')]
    public function adminUpdateSetDisplayName(int $setID, Request $request): JsonResponse
    {
        $this->sanityCheck();

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $language = $this->extractArrayStringValue($payload, 'language');
        $languageError = $this->validateStringInput($language, false);
        if ($languageError !== null) {
            return $this->json($languageError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $displayName = $this->extractArrayStringValue($payload, 'displayName');
        $displayNameError = $this->validateStringInput($displayName, true);
        if ($displayNameError !== null) {
            return $this->json($displayNameError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $set = $em->find(YLFlexMetadataSet::class, $setID);
        if (!$set instanceof YLFlexMetadataSet) {
            return $this->json('Set not found!', Response::HTTP_NOT_FOUND);
        }

        $name = $this->findSetDisplayName($set, $language);
        if (!$name instanceof YLFlexMetadataName) {
            return $this->json('Display name not found in specified set!', Response::HTTP_NOT_FOUND);
        }

        $name->setDisplayName($displayName);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($name);
            $em->persist($set);
            $em->persist($set->getTemplate());
            $em->persist($set->getTemplate()->getProject());
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to update legacy set display name.', ['exception' => $exception]);

            return $this->json('Error updating template!', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-template', $set->getTemplate()->getProject()->getId(), $set->getTemplate());

        return $this->json($name);
    }

    #[Route('/adminRemoveSetFromTemplate/{setID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::ADMIN, resource: LegacyProjectResource::METADATA_SET, resourceIdParameter: 'setID')]
    public function adminRemoveSetFromTemplate(int $setID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $set = $em->find(YLFlexMetadataSet::class, $setID);
        if (!$set instanceof YLFlexMetadataSet) {
            return $this->json('Set not found!', Response::HTTP_NOT_FOUND);
        }

        $template = $set->getTemplate();
        $project = $template->getProject();
        try {
            $this->getLegacyTemplateLifecycle()->removeSet($em, $project, $template, $set);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to remove metadata set from legacy template.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-template', $project->getId(), $template);

        return $this->textBooleanResponse(true);
    }

    //    @Secured
    #[Route('/getProject/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getProject(int $projectID): JsonResponse
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        
        // Retrieve project
        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }
        
        // Set start object info if it exists
        if ($curProject->getStartObject() !== null) {
            $curProject->setStartObjectInfo($this->createContentQuickInfo($curProject->getStartObject()));
        }
        
        // Set used space
        $curProject->setUsed(YendaApplication::getStorageManager()->getUsedSpaceProject($curProject));
        
        return $this->json($curProject);
    }

    #[Route('/updateProjectMetadata/{projectID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function updateProjectMetadata(int $projectID, Request $request): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $languageId = $this->extractArrayStringValue($payload, 'languageID') ?? $this->extractArrayStringValue($payload, 'lang');
        $languageError = $this->validateStringInput($languageId, false);
        if ($languageError !== null) {
            return $this->json($languageError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $metadata = $this->findProjectMetadataByLanguage($project, $languageId);
        if (!$metadata instanceof YLProjectMetadata) {
            $metadata = new YLProjectMetadata();
            $metadata->setLanguageID($languageId);
            $metadata->setProject($project);
            $project->getMetadata()->add($metadata);
        }

        $metadata->setTitle($this->extractArrayStringValue($payload, 'title') ?? '');

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();
            $em->persist($metadata);
            $em->persist($project);
            $em->flush();
            $connection->commit();
        } catch (Exception $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to update legacy project metadata.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-project', $project->getId(), $project);

        return $this->textBooleanResponse(true);
    }

    #[Route('/updateProjectStartElement/project/{projectID}/base/{baseID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function updateProjectStartElement(int $projectID, int $baseID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $base = $em->find(YLBase::class, $baseID);
        if (!$base instanceof YLBase) {
            return $this->json('Element not found!', Response::HTTP_NOT_FOUND);
        }

        if ($base->getProject()->getId() !== $projectID) {
            return $this->json('Element does not belong to project!', Response::HTTP_NOT_FOUND);
        }

        $base->getProject()->setStartObject($base);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($base->getProject());
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to update legacy project start element.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-project-start', $base->getProject()->getId(), $base);

        return $this->textBooleanResponse(true);
    }

    #[Route('/updateProjectDefaultLanguage/project/{projectID}/language/{language}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function updateProjectDefaultLanguage(int $projectID, string $language): Response
    {
        $this->sanityCheck();

        $languageError = $this->validateStringInput($language, false);
        if ($languageError !== null) {
            return $this->json($languageError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        if (strcasecmp($language, $project->getDefaultLanguage()->getLanguageId()) === 0) {
            return $this->textBooleanResponse(true);
        }

        $newLanguage = $this->findProjectLanguage($project, $language);
        if (!$newLanguage instanceof YLLanguage) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $project->setDefaultLanguage($newLanguage);

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();
            $em->persist($project);
            $em->flush();
            $connection->commit();
        } catch (Exception $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to update legacy project default language.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-project-language', $project->getId(), $newLanguage);

        return $this->textBooleanResponse(true);
    }

    #[Route('/createPreference/project/{projectID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createPreference(int $projectID, Request $request): JsonResponse
    {
        $this->sanityCheck();

        $payload = $this->parseJsonRequest($request);
        if (!is_array($payload)) {
            return $this->json('A required parameter was missing!', Response::HTTP_NOT_ACCEPTABLE);
        }

        $key = $this->extractArrayStringValue($payload, 'key');
        $keyError = $this->validateStringInput($key, false);
        if ($keyError !== null) {
            return $this->json($keyError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $value = $this->extractArrayStringValue($payload, 'value');
        $valueError = $this->validateStringInput($value, true);
        if ($valueError !== null) {
            return $this->json($valueError, Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $preference = MetadataHelper::findPreference($project, $key);
        if ($preference instanceof YLPreference) {
            // The Java service treats create as an idempotent ensure operation,
            // but still notifies open clients so they can refresh their project.
            $this->notifyUserAction('create-project-preference', $project->getId(), $preference);

            return $this->json($preference);
        }

        $preference = new YLPreference($key, $value, $project);

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();
            $em->persist($preference);
            $em->persist($project);
            $em->flush();
            $connection->commit();
        } catch (Exception $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to create legacy project preference.', ['exception' => $exception]);

            return $this->json('Error creating preference!', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('create-project-preference', $project->getId(), $preference);

        return $this->json($preference);
    }

    //    @Secured
    #[Route('/updatePreference/pref/{prefID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::PREFERENCE, resourceIdParameter: 'prefID')]
    public function updatePreference(
        int $prefID,
        Request $request
    ): Response {
        $this->sanityCheck();

        $value = $request->getContent();

        $em = $this->getEntityManager();
        $pref = $em->find(YLPreference::class, $prefID);
        if (!$pref) {
            return $this->json("Preference not found!", Response::HTTP_NOT_FOUND);
        }

        $pref->setValue($value);
        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();

            $em->persist($pref);
            $em->persist($pref->getProject());
            $em->flush();
            $connection->commit();

        } catch (Exception $ex) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to update legacy project preference.', ['exception' => $ex]);

            return $this->json("Error updating preference", Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-project-preference', $pref->getProject()->getId(), $pref);

        $response = new Response('true');
        $response->headers->set('Content-Type', 'text/plain');
        return $response;
    }

    #[Route('/deletePreference/{prefID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::PREFERENCE, resourceIdParameter: 'prefID')]
    public function deletePreference(int $prefID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $preference = $em->find(YLPreference::class, $prefID);
        if (!$preference instanceof YLPreference) {
            return $this->json('Preference not found!', Response::HTTP_NOT_FOUND);
        }

        if (strcmp($preference->getKey(), 'groupSortOrder') === 0) {
            return $this->json('Cannot delete group sort order property!', Response::HTTP_FORBIDDEN);
        }

        $project = $preference->getProject();
        $project->getPreferences()->removeElement($preference);

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();
            $em->remove($preference);
            $em->persist($project);
            $em->flush();
            $connection->commit();
        } catch (Exception $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to delete legacy project preference.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('delete-project-preference', $project->getId(), $preference);

        return $this->textBooleanResponse(true);
    }

//    @Secured
    #[Route('/getImportGroup/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getImportGroup(int $projectID):JsonResponse {

        // retrieve project
        $em = $this->doctrine->getManager();
        $curProject = $em->find(YLProject::class, $projectID);
        if ( $curProject == null ) {
            // 				new YendaServiceError("Project not found!")
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        $importGroup = null;
        try {
        	$importGroup = $em->createQuery("SELECT g from App\Entity\legacy\YLGroup g WHERE g.project=:projectID AND g.type=:type")
        		->setParameter("projectID", $projectID)
        		->setParameter("type", GroupTypes::HIGROUP_IMPORT)
        		->getSingleResult();
        } catch (NoResultException $ex) {
                /*
        	try {
                $em->getTransaction().begin();
                importGroup = new YLGroup(YLGroup.GroupTypes.HIGROUP_IMPORT, false);
                importGroup.setProject(curProject);
                $em->persist(importGroup);
                $em->flush();
                $em->getConnection()->commit();
                
            } catch (RollbackException | SecurityException | IllegalStateException e) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, e);
                return Response.status(Status.CONFLICT).entity(false).build();
            }
            */
        }
        // legacy update: generate UUID for element if missing
        /*
        if (importGroup.getUUID() == null) {
            try {
                $em->getConnection()->beginTransaction();
                
                importGroup.setUUID(UUID.randomUUID().toString());
                $em->persist(importGroup);
                $em->flush();
                $em->getConnection()->commit();
            } catch (Exception $ex) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
            }
        }
    */
        return $this->json($importGroup);
    }

//    @Secured
    #[Route('/getTrashGroup/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getTrashGroup(int $projectID):JsonResponse {
        
        // retrieve project
        $em = $this->doctrine->getManager();
        $curProject = $em->find(YLProject::class, $projectID);
        if ( $curProject == null ) {
            // 				new YendaServiceError("Project not found!")
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        $trashGroup = null;
        try {
        	$trashGroup = $em->createQuery("SELECT g from App\Entity\legacy\YLGroup g WHERE g.project=:projectID AND g.type=:type")
        		->setParameter("projectID", $projectID)
        		->setParameter("type", GroupTypes::HIGROUP_TRASH)
        		->getSingleResult();
        } catch (NoResultException $ex) {
            /*
            try {
                $em->getConnection()->beginTransaction();
                trashGroup = new YLGroup(YLGroup.GroupTypes.HIGROUP_TRASH, false);
                trashGroup.setProject(curProject);
                $em->persist(trashGroup);
                $em->flush();
                $em->getConnection()->commit();
            } catch (RollbackException | SecurityException | IllegalStateException e) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, e);
                return Response.status(Status.CONFLICT).entity(false).build();
            }
            */
        }

        if (!$trashGroup instanceof YLGroup) {
            return $this->json(null);
        }

        // legacy update: generate UUID for element if missing
        if ($trashGroup->getUUID() == null) {
            /*
            try {
                $em->getConnection()->beginTransaction();
                
                trashGroup.setUUID(UUID.randomUUID().toString());
                $em->persist(trashGroup);
                $em->flush();
                $em->getConnection()->commit();

            } catch (Exception $ex) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
            }
            */
        }
        
        return $this->json($trashGroup);
    }
    #[Route('/deleteFromProject/project/{projectID}/base/{baseID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function deleteFromProject(int $projectID, int $baseID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $connection = $em->getConnection();
        $projectExists = (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylproject WHERE id = :project',
            ['project' => $projectID],
        );
        if ($projectExists !== 1) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        $trashGroupIDs = array_map('intval', $connection->fetchFirstColumn(
            'SELECT g.id FROM ylgroup g JOIN ylbase b ON b.id = g.id '
            .'WHERE b.project_id = :project AND g.type = :type',
            ['project' => $projectID, 'type' => GroupTypes::HIGROUP_TRASH->value],
        ));
        if (count($trashGroupIDs) !== 1) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $baseRow = $connection->fetchAssociative(
            'SELECT id, uuid, base, project_id FROM ylbase WHERE id = :base',
            ['base' => $baseID],
        );
        if (!is_array($baseRow)) {
            return $this->json('Element not found!', Response::HTTP_NOT_FOUND);
        }

        if ((int) $baseRow['project_id'] !== $projectID) {
            return $this->json('Element does not belong to project!', Response::HTTP_NOT_FOUND);
        }

        $inTrash = (int) $connection->fetchOne(
            'SELECT COUNT(*) FROM ylgroup_ylbase WHERE YLGroup_id = :group AND contents_id = :base',
            ['group' => $trashGroupIDs[0], 'base' => $baseID],
        );
        if ($inTrash !== 1) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $notificationData = [
            '_type' => 'legacy-entity',
            'schemaVersion' => 1,
            'id' => $baseID,
            'uuid' => (string) $baseRow['uuid'],
            'base' => (string) $baseRow['base'],
            'projectID' => $projectID,
            'label' => (string) $baseRow['uuid'],
        ];
        $base = $em->find(YLBase::class, $baseID);
        if ($base instanceof YLBase) {
            $notificationData = $this->legacyNotificationService->describeEntity($base);
        }

        $contentIDs = [];
        $viewIDs = [];
        if ($baseRow['base'] === 'YLObject') {
            $contentIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM ylobjectcontent WHERE OBJECT_id = :object',
                ['object' => $baseID],
            ));
            if ($contentIDs !== []) {
                $viewIDs = array_map('intval', $connection->fetchFirstColumn(
                    'SELECT id FROM ylview WHERE id IN (:ids)',
                    ['ids' => $contentIDs],
                    ['ids' => ArrayParameterType::INTEGER],
                ));
            }
        } elseif ($baseRow['base'] === 'YLView') {
            $contentIDs = [$baseID];
            $viewIDs = [$baseID];
            $ownerID = $connection->fetchOne(
                'SELECT OBJECT_id FROM ylobjectcontent WHERE id = :content',
                ['content' => $baseID],
            );
            if ($ownerID !== false) {
                $notificationData['relatedID'] = (int) $ownerID;
            }
        } elseif ($baseRow['base'] === 'YLInscription') {
            $contentIDs = [$baseID];
            $ownerID = $connection->fetchOne(
                'SELECT OBJECT_id FROM ylobjectcontent WHERE id = :content',
                ['content' => $baseID],
            );
            if ($ownerID !== false) {
                $notificationData['relatedID'] = (int) $ownerID;
            }
        }

        $layerIDs = [];
        if ($viewIDs !== []) {
            $layerIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM yllayer WHERE VIEW_id IN (:views)',
                ['views' => $viewIDs],
                ['views' => ArrayParameterType::INTEGER],
            ));
        }
        if ($baseRow['base'] === 'YLLayer') {
            $layerIDs = [$baseID];
            $relatedID = $connection->fetchOne('SELECT VIEW_id FROM yllayer WHERE id = :layer', ['layer' => $baseID]);
            if ($relatedID !== false) {
                $notificationData['relatedID'] = (int) $relatedID;
            }
        }

        $affectedIDs = array_values(array_unique(array_merge([$baseID], $contentIDs, $layerIDs)));
        $storedViewFiles = [];
        if ($viewIDs !== []) {
            $viewRows = $connection->fetchAllAssociative(
                'SELECT id, hash FROM ylview WHERE id IN (:views)',
                ['views' => $viewIDs],
                ['views' => ArrayParameterType::INTEGER],
            );
            foreach ($viewRows as $viewRow) {
                $storedViewFiles[] = $this->getStoredViewFileSetFromValues(
                    $projectID,
                    (int) $viewRow['id'],
                    (string) $viewRow['hash'],
                );
            }
        }

        $connection->beginTransaction();
        try {
            $timestamp = (int) floor(microtime(true) * 1000);
            $groupRows = $connection->fetchAllAssociative(
                'SELECT g.id, g.sortorder FROM ylgroup g JOIN ylbase b ON b.id = g.id WHERE b.project_id = :project',
                ['project' => $projectID],
            );
            $affectedSet = array_fill_keys($affectedIDs, true);
            foreach ($groupRows as $groupRow) {
                $oldOrder = (string) $groupRow['sortorder'];
                $newOrder = $this->removeIDsFromLegacySortOrder($oldOrder, $affectedSet);
                if ($newOrder !== $oldOrder) {
                    $connection->update('ylgroup', ['sortorder' => $newOrder], ['id' => (int) $groupRow['id']]);
                }
            }
            $memberGroupIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT DISTINCT YLGroup_id FROM ylgroup_ylbase WHERE contents_id IN (:ids)',
                ['ids' => $affectedIDs],
                ['ids' => ArrayParameterType::INTEGER],
            ));
            $connection->executeStatement(
                'DELETE FROM ylgroup_ylbase WHERE contents_id IN (:ids)',
                ['ids' => $affectedIDs],
                ['ids' => ArrayParameterType::INTEGER],
            );
            if ($memberGroupIDs !== []) {
                $connection->executeStatement(
                    'UPDATE ylbase SET timestamp = :timestamp WHERE id IN (:ids)',
                    ['timestamp' => $timestamp, 'ids' => $memberGroupIDs],
                    ['ids' => ArrayParameterType::INTEGER],
                );
            }

            $connection->executeStatement(
                'UPDATE ylproject SET STARTOBJECT_id = NULL WHERE STARTOBJECT_id IN (:ids)',
                ['ids' => $affectedIDs],
                ['ids' => ArrayParameterType::INTEGER],
            );

            $linkedLayerIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM yllayer WHERE LINK_id IN (:ids)',
                ['ids' => $affectedIDs],
                ['ids' => ArrayParameterType::INTEGER],
            ));
            $connection->executeStatement(
                'UPDATE yllayer SET LINK_id = NULL WHERE LINK_id IN (:ids)',
                ['ids' => $affectedIDs],
                ['ids' => ArrayParameterType::INTEGER],
            );
            if ($linkedLayerIDs !== []) {
                $connection->executeStatement(
                    'UPDATE ylbase SET timestamp = :timestamp WHERE id IN (:ids)',
                    ['timestamp' => $timestamp, 'ids' => $linkedLayerIDs],
                    ['ids' => ArrayParameterType::INTEGER],
                );
            }

            if ($contentIDs !== []) {
                $defaultOwnerIDs = array_map('intval', $connection->fetchFirstColumn(
                    'SELECT id FROM ylobject WHERE DEFAULTVIEW_id IN (:ids)',
                    ['ids' => $contentIDs],
                    ['ids' => ArrayParameterType::INTEGER],
                ));
                $connection->executeStatement(
                    'UPDATE ylobject SET DEFAULTVIEW_id = NULL WHERE DEFAULTVIEW_id IN (:ids)',
                    ['ids' => $contentIDs],
                    ['ids' => ArrayParameterType::INTEGER],
                );
                if ($defaultOwnerIDs !== []) {
                    $connection->executeStatement(
                        'UPDATE ylbase SET timestamp = :timestamp WHERE id IN (:ids)',
                        ['timestamp' => $timestamp, 'ids' => $defaultOwnerIDs],
                        ['ids' => ArrayParameterType::INTEGER],
                    );
                }
            }

            if (in_array((string) $baseRow['base'], ['YLView', 'YLInscription'], true)) {
                $ownerRow = $connection->fetchAssociative(
                    'SELECT o.id, o.sortorder FROM ylobject o JOIN ylobjectcontent c ON c.OBJECT_id = o.id WHERE c.id = :content',
                    ['content' => $baseID],
                );
                if (is_array($ownerRow)) {
                    $connection->update('ylobject', [
                        'sortorder' => $this->removeIDsFromLegacySortOrder(
                            (string) $ownerRow['sortorder'],
                            [$baseID => true],
                        ),
                    ], ['id' => (int) $ownerRow['id']]);
                    $connection->update('ylbase', ['timestamp' => $timestamp], ['id' => (int) $ownerRow['id']]);
                }
            }

            $metadataRecordIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM ylflexmetadatarecord WHERE OWNER_id IN (:ids)',
                ['ids' => $affectedIDs],
                ['ids' => ArrayParameterType::INTEGER],
            ));
            if ($metadataRecordIDs !== []) {
                $connection->executeStatement(
                    'DELETE FROM keyvaluepair WHERE PARENT_id IN (:records)',
                    ['records' => $metadataRecordIDs],
                    ['records' => ArrayParameterType::INTEGER],
                );
                $connection->executeStatement(
                    'DELETE FROM ylflexmetadatarecord WHERE id IN (:records)',
                    ['records' => $metadataRecordIDs],
                    ['records' => ArrayParameterType::INTEGER],
                );
            }

            $deleteOrder = array_values(array_unique(array_merge($layerIDs, $contentIDs, [$baseID])));

            // Doctrine's current schema uses ON DELETE CASCADE for JOINED
            // inheritance, while historical Java/EclipseLink installations do
            // not consistently have those clauses. Production databases are
            // intentionally never migrated automatically, so remove every
            // concrete subtype row explicitly in dependency order. This is a
            // no-op for IDs of another subtype and remains compatible with both
            // schema variants.
            foreach (['yllayer', 'ylview', 'ylinscription', 'ylobjectcontent', 'ylobject', 'yltext', 'ylurl', 'yllighttable'] as $subtypeTable) {
                $connection->executeStatement(
                    sprintf('DELETE FROM %s WHERE id IN (:ids)', $subtypeTable),
                    ['ids' => $deleteOrder],
                    ['ids' => ArrayParameterType::INTEGER],
                );
            }
            foreach ($deleteOrder as $deleteID) {
                $connection->delete('ylbase', ['id' => $deleteID]);
            }
            $connection->commit();
            $em->clear();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to hard-delete legacy project element: '.$exception->getMessage(), [
                'baseID' => $baseID,
                'projectID' => $projectID,
                'exception' => $exception,
            ]);

            if ($em instanceof EntityManager && !$em->isOpen()) {
                $this->doctrine->resetManager();
            } else {
                $em->clear();
            }

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        // Media cannot participate in the database transaction. Delete it only
        // after commit so a failed database write never turns a recoverable
        // trash item into an object with permanently missing image files.
        $failedMediaCleanup = 0;
        foreach ($storedViewFiles as $fileSet) {
            if (!$this->removeStoredViewFileSet($fileSet)) {
                $failedMediaCleanup++;
            }
        }
        if ($failedMediaCleanup > 0) {
            $this->logger->warning('Legacy element was deleted but some orphaned media could not be removed.', [
                'baseID' => $baseID,
                'projectID' => $projectID,
                'failedViewDirectories' => $failedMediaCleanup,
            ]);
        }

        $this->notifyUserAction('delete-element', $projectID, $notificationData);

        return $this->textBooleanResponse(true);
    }
    // -- SYSOP METHOD --
    // @Secured
    #[Route('/sysopUpdateProjectQuota/project/{projectID}/quota/{quota}', methods:['POST'])]
    #[SysopRequired]
    public function sysopUpdateProjectQuota(
        int $projectID,
        int $quota
    ): JsonResponse {
        if (!$this->isSysop()) {
            return $this->json(
                "You need to be sysop for this method.",
                Response::HTTP_FORBIDDEN
            );
        }

        $quota = abs($quota); // Don't allow negative quota
        
        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        
        if (!$project) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }
        
        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();
            $project->setQuota($quota);
            $em->persist($project);
            $em->flush();
            $connection->commit();

            return $this->json(null, Response::HTTP_OK);
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Failed to update legacy project quota.', ['exception' => $exception]);

            return $this->json('Error updating quota', Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }
    #[Route('/sysopDeleteProject/{projectID}', methods:['DELETE'])]
    #[SysopRequired]
    public function sysopDeleteProject(int $projectID): Response
    {
        $this->sanityCheck();

        if (!$this->isSysop()) {
            return $this->json('You need to be sysop for this method.', Response::HTTP_FORBIDDEN);
        }

        $em = $this->getEntityManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project instanceof YLProject) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        }

        try {
            $this->getPublicationDraftRegistry()->assertProjectDeletionAllowed($projectID);
        } catch (\App\Service\PublicationDraftException $exception) {
            if ($exception->reasonCode === 'active_publication_blocks_project_deletion') {
                return $this->json($exception->reasonCode, Response::HTTP_CONFLICT);
            }
            $this->logger->error('Publication draft deletion guard is unavailable.', ['exception' => $exception]);

            return $this->json('publication_draft_registry_unavailable', Response::HTTP_CONFLICT);
        }

        $storedViewFiles = [];
        $views = $em->createQuery('SELECT v FROM App\\Entity\\legacy\\YLView v WHERE v.project = :project')
            ->setParameter('project', $project)
            ->getResult();
        foreach ($views as $view) {
            if ($view instanceof YLView) {
                $storedViewFiles[] = $this->getStoredViewFileSet($view);
            }
        }

        $connection = $em->getConnection();
        $connection->beginTransaction();
        try {
            // Repeat the fast guard while holding the Project identity row.
            // Publication creation takes the same lock, so neither operation
            // can pass a check and then race the other's commit.
            $this->getPublicationDraftRegistry()->assertProjectDeletionAllowed($projectID);
            // Nullable references can legally originate outside the project in
            // old or manually repaired databases. Remove those references before
            // deleting their targets, without touching the referencing content.
            $connection->executeStatement(
                'UPDATE ylproject SET STARTOBJECT_id = NULL WHERE STARTOBJECT_id IN (SELECT id FROM ylbase WHERE project_id = :projectID)',
                ['projectID' => $projectID],
            );
            $connection->executeStatement(
                'UPDATE ylproject SET DEFAULTLANGUAGE_id = NULL WHERE id = :projectID',
                ['projectID' => $projectID],
            );
            $connection->executeStatement(
                'UPDATE ylobject SET DEFAULTVIEW_id = NULL WHERE DEFAULTVIEW_id IN (SELECT id FROM ylbase WHERE project_id = :projectID)',
                ['projectID' => $projectID],
            );
            $connection->executeStatement(
                'UPDATE yllayer SET LINK_id = NULL WHERE LINK_id IN (SELECT id FROM ylbase WHERE project_id = :projectID)',
                ['projectID' => $projectID],
            );
            $connection->executeStatement(
                'DELETE FROM ylgroup_ylbase WHERE contents_id IN (SELECT id FROM ylbase WHERE project_id = :projectID) OR YLGroup_id IN (SELECT id FROM ylbase WHERE project_id = :projectID)',
                ['projectID' => $projectID],
            );

            // Discard stale associations changed by the bulk statements and
            // continue the destructive operation from authoritative DB state.
            $em->clear();
            $project = $em->find(YLProject::class, $projectID);
            if (!$project instanceof YLProject) {
                throw new \RuntimeException('Project disappeared during deletion.');
            }

            $groups = $em->createQuery('SELECT g FROM App\\Entity\\legacy\\YLGroup g WHERE g.project = :project')
                ->setParameter('project', $project)
                ->getResult();
            foreach ($groups as $group) {
                if (!$group instanceof YLGroup) {
                    continue;
                }

                $em->remove($group);
            }
            $em->flush();

            $elements = $em->createQuery('SELECT b FROM App\\Entity\\legacy\\YLBase b WHERE b.project = :project')
                ->setParameter('project', $project)
                ->getResult();
            usort($elements, static function (mixed $left, mixed $right): int {
                $rank = static fn (mixed $base): int => match (true) {
                    $base instanceof YLLayer => 0,
                    $base instanceof YLObjectContent => 1,
                    default => 2,
                };

                return $rank($left) <=> $rank($right);
            });
            foreach ($elements as $base) {
                if (!$base instanceof YLBase) {
                    continue;
                }
                $em->remove($base);
            }
            $em->flush();

            $roles = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE r.project = :project')
                ->setParameter('project', $project)
                ->getResult();
            foreach ($roles as $role) {
                if (!$role instanceof YLRole) {
                    continue;
                }

                $em->remove($role);
            }

            $this->getProjectIdentityRegistry()->detachForDeletedProject($projectID);
            $this->getResearchAssistanceRegistry()->purgeProject($projectID);
            $em->remove($project);
            $em->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $em->clear();
            if ($exception instanceof \App\Service\PublicationDraftException) {
                $reason = $exception->reasonCode === 'active_publication_blocks_project_deletion'
                    ? $exception->reasonCode
                    : 'publication_draft_registry_unavailable';

                return $this->json($reason, Response::HTTP_CONFLICT);
            }
            $this->logger->error('Failed to hard-delete legacy project.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $failedMediaCleanup = 0;
        foreach ($storedViewFiles as $fileSet) {
            if (!$this->removeStoredViewFileSet($fileSet)) {
                $failedMediaCleanup++;
            }
        }
        if ($failedMediaCleanup > 0) {
            $this->logger->warning('Legacy project was deleted but some orphaned media could not be removed.', [
                'projectId' => $projectID,
                'failedViewDirectories' => $failedMediaCleanup,
            ]);
        }
        if ($this->legacyResearchSearchIndex instanceof LegacyResearchSearchIndex) {
            $this->legacyResearchSearchIndex->purgeProject($projectID);
        }

        return $this->textBooleanResponse(true);
    }
    //-------------------------
    // Element Retrieval
    //-------------------------
    
    // @Secured
    #[Route('/getProjectTextElements/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getProjectTextElements(int $projectID): JsonResponse 
    {
        $em = $this->doctrine->getManager();
        
        // Projekt abrufen
        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        $texts = $em->createQuery(
            "SELECT t FROM App\Entity\legacy\YLText t WHERE t.project = :project"
        )
        ->setParameter("project", $curProject)
        ->getResult();        

        return $this->json($texts);
    }

    // @Secured
    #[Route('/getProjectLightTableElements/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getProjectLightTableElements(int $projectID): JsonResponse 
    {
        $em = $this->doctrine->getManager();
        
        // Projekt abrufen
        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        $lightTables = $em->createQuery(
            "SELECT l FROM App\Entity\legacy\YLLightTable l WHERE l.project = :project"
        )
        ->setParameter("project", $curProject)
        ->getResult();        

        return $this->json($lightTables);
    }

    private function getBaseElementByUUIDInternal(int $projectID, string $uuid, ObjectManager $em): YLBase
    {
        if (empty($uuid)) {
            throw new \Exception("Missing required UUID parameter!");
        }

        if (!$this->isValidUUID($uuid)) {
            throw new \Exception("Invalid UUID format!");
        }
            
        try {
            $base = $em->createQuery(
                "SELECT b FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :projectID AND b.uuid = :uuid"
            )
            ->setParameter("projectID", $projectID)
            ->setParameter("uuid", $uuid)
            ->getSingleResult();
        } catch (NoResultException $e) {
            throw new \Exception("Element not found!");
        }

        $em->refresh($base);
        
        // TODO: Check project role

        // Attach layer quick info
        if ($base instanceof YLLayer) {
            if ($base->getLink() !== null) {
                $base->setLinkInfo($this->createContentQuickInfo($base->getLink()));
            }
        } else if ($base instanceof YLView) {
            foreach ($base->getLayers() as $layer) {
                if ($layer->getLink() !== null) {
                    $layer->setLinkInfo($this->createContentQuickInfo($layer->getLink()));
                }
            }
        } else if ($base instanceof YLObject) {
            foreach ($base->getViews() as $content) {
                if ($content instanceof YLView) {
                    foreach ($content->getLayers() as $layer) {
                        if ($layer->getLink() !== null) {
                            $layer->setLinkInfo($this->createContentQuickInfo($layer->getLink()));
                        }
                    }
                }
            }
        }

        /*
        // bugfix for multiple metadata records per language
        if (base instanceof YLObject && base.getMetadata().size() > base.getProject().getLanguages().size()) {
            Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.INFO, "Fixing erroneously created additional metadata records for Object ID" + base.getId());
            YLObject object = (YLObject) base;
            Vector<YLFlexMetadataRecord> extraRecords = new Vector<YLFlexMetadataRecord>();
            try {
                $em->getConnection()->beginTransaction();
                
                // remove erroneously created additional metadata records
                for (YLLanguage lang : base.getProject().getLanguages()) {
                    YLFlexMetadataRecord rec = MetadataHelper.getDefaultMetadataRecord(base, lang);
                    for (YLFlexMetadataRecord extraRecord : object.getMetadata()) {
                        if (extraRecord.getLanguage().compareTo(lang.getLanguageId()) == 0 && extraRecord.getId() != rec.getId()) {
                            extraRecords.addElement(extraRecord); // add to vector for later deletion

                            // merge metadata with default record
                            for (YLKeyValue extraKV : extraRecord.getContents()) {
                                YLKeyValue foundKV = null;
                                for (YLKeyValue kv : rec.getContents()) {
                                    if (kv.getKey().compareTo(extraKV.getKey()) == 0) {
                                        foundKV = kv;
                                    }
                                }

                                if (foundKV != null) {
                                    // merge info
                                    if (extraKV.getValue().length() > 0) {
                                        foundKV.setValue(foundKV.getValue() + " " + extraKV.getValue());
                                        $em->persist(foundKV);
                                        $em->persist(rec);
                                        $em->persist(object);
                                        $em->flush();
                                    }
                                } else {
                                    // add info
                                    rec.addEntry(new YLKeyValue(extraKV.getKey(), extraKV.getValue()));
                                    $em->persist(rec);
                                    $em->persist(object);
                                    $em->flush();
                                }
                            }
                        }
                    }
                }
                // remove extra metadata records if any
                for (YLFlexMetadataRecord extraRecord : extraRecords) {
                    object.getMetadata().remove(extraRecord);
                    $em->remove(extraRecord);
                    $em->persist(object);
                    $em->flush();
                }
                $em->getConnection()->commit();
            } catch (Exception $ex) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
            }

            // update lucene index
            indexer.storeElement(base, base.getProject());
        }
        */

        return $base;
    }

    // @Secured
    #[Route('/getBaseElementByUUID/project/{projectID}/uuid/{uuid}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getBaseElementByUUID(
        int $projectID,
        string $uuid
    ): JsonResponse {
        try {
            $em = $this->doctrine->getManager();
            $base = $this->getBaseElementByUUIDInternal($projectID, $uuid, $em);
            return $this->json($base);
        } catch (\Exception $ex) {
            return $this->json($ex->getMessage(), Response::HTTP_NOT_FOUND);
        }
    }

    private function getBaseElementInternal(int $baseID,ObjectManager $em):YLBase {
        
        $base = $em->find(YLBase::class, $baseID);
        if ( $base == null ) {
            throw new Exception("Element not found!");
        }
//        $em->refresh(base);
        
        // legacy update: generate UUID for element if missing
/*
        $needsUUIDUpgrade = false;
        if ( base.getUUID() == null ) needsUUIDUpgrade = true;
        if ( base instanceof YLObject ) {
            for (YLObjectContent content : ((YLObject)base).getViews() ) {
                if ( content.getUUID() == null ) needsUUIDUpgrade = true;
                if ( content instanceof YLView) {
                    for (YLLayer layer : ((YLView)content).getLayers())
                        if ( layer.getUUID() == null ) needsUUIDUpgrade = true;
                }
            }
        }
        if ( base instanceof YLView ) {
            for (YLLayer layer : ((YLView)base).getLayers())
                if ( layer.getUUID() == null ) needsUUIDUpgrade = true;
        }
        if ( needsUUIDUpgrade ) {
            try {
                $em->getConnection()->beginTransaction();
                
                if ( base instanceof YLView) {
                    if ( base.getUUID() == null ) base.setUUID(UUID.nameUUIDFromBytes(YendaApplication.storageManager.getOriginal((YLView)base)).toString());
                    for ( YLLayer layer: ((YLView)base).getLayers() ) {
                        if ( layer.getUUID() == null ) layer.setUUID(UUID.randomUUID().toString());
                    }
                } else if ( base instanceof YLObject ) {
                    if ( base.getUUID() == null ) base.setUUID(UUID.randomUUID().toString());
                    for (YLObjectContent content : ((YLObject)base).getViews()) {
                        if ( content instanceof YLView) {
                        if ( content.getUUID() == null ) content.setUUID(UUID.nameUUIDFromBytes(YendaApplication.storageManager.getOriginal((YLView)content)).toString());
                            for ( YLLayer layer: ((YLView)content).getLayers() ) {
                            if ( layer.getUUID() == null ) layer.setUUID(UUID.randomUUID().toString());
                            }
                        } else if ( content.getUUID() == null ) content.setUUID(UUID.randomUUID().toString());
                    }
                } else if ( base.getUUID() == null ) base.setUUID(UUID.randomUUID().toString());

                $em->persist(base);
                $em->flush();
                $em->getConnection()->commit();
            } catch (Exception $ex) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
            }
        }
*/
        // attach layer quick info
        if ($base instanceof YLLayer) {
            if ($base->getLink() != null) {
                $base->setLinkInfo($this->createContentQuickInfo($base->getLink()));
            }
        } else if ($base instanceof YLView) {
            foreach ($base->getLayers() as $layer) {
                if ($layer->getLink() != null) {
                    $layer->setLinkInfo($this->createContentQuickInfo($layer->getLink()));
                }
            }
        } else if ($base instanceof YLObject) {
            foreach ( $base->getViews() as $content) {
                if ($content instanceof YLView) {
                    foreach ( $content->getLayers() as $layer) {
                        if ($layer->getLink() != null) {
                            $layer->setLinkInfo($this->createContentQuickInfo($layer->getLink()));
                        }
                    }
                }
            }
        }
/*
        // bugfix for multiple metadata records per language
        if (base instanceof YLObject && base.getMetadata().size() > base.getProject().getLanguages().size()) {
            Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.INFO, "Fixing erroneously created additional metadata records for Object ID" + base.getId());
            YLObject object = (YLObject) base;
            Vector<YLFlexMetadataRecord> extraRecords = new Vector<YLFlexMetadataRecord>();
            try {
                $em->getConnection()->beginTransaction();
                
                // remove erroneously created additional metadata records
                for (YLLanguage lang : base.getProject().getLanguages()) {
                    YLFlexMetadataRecord rec = MetadataHelper.getDefaultMetadataRecord(base, lang);
                    for (YLFlexMetadataRecord extraRecord : object.getMetadata()) {
                        if (extraRecord.getLanguage().compareTo(lang.getLanguageId()) == 0 && extraRecord.getId() != rec.getId()) {
                            extraRecords.addElement(extraRecord); // add to vector for later deletion

                            // merge metadata with default record
                            for (YLKeyValue extraKV : extraRecord.getContents()) {
                                YLKeyValue foundKV = null;
                                for (YLKeyValue kv : rec.getContents()) {
                                    if (kv.getKey().compareTo(extraKV.getKey()) == 0) {
                                        foundKV = kv;
                                    }
                                }

                                if (foundKV != null) {
                                    // merge info
                                    if (extraKV.getValue().length() > 0) {
                                        foundKV.setValue(foundKV.getValue() + " " + extraKV.getValue());
                                        $em->persist(foundKV);
                                        $em->persist(rec);
                                        $em->persist(object);
                                        $em->flush();
                                    }
                                } else {
                                    // add info
                                    rec.addEntry(new YLKeyValue(extraKV.getKey(), extraKV.getValue()));
                                    $em->persist(rec);
                                    $em->persist(object);
                                    $em->flush();
                                }
                            }
                        }
                    }
                }
                // remove extra metadata records if any
                for (YLFlexMetadataRecord extraRecord : extraRecords) {
                    object.getMetadata().remove(extraRecord);
                    $em->remove(extraRecord);
                    $em->persist(object);
                    $em->flush();
                }
                $em->getConnection()->commit();
            } catch (Exception $ex) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
            }

            // update lucene index
            indexer.storeElement(base, base.getProject());
        }
*/
        return $base;
    }

//  @Secured
    #[Route('/getBaseElement/{baseID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function getBaseElement (int $baseID):JsonResponse {

        $em = $this->doctrine->getManager();
    	$base = null;
    	try {
    		$base = $this->getBaseElementInternal($baseID,$em);
    	} catch (Exception $ex) {
            //  new YendaServiceError(new YendaServiceError(ex.getMessage())
            return $this->json($ex, Response::HTTP_BAD_REQUEST);
    	}
        if ( $base == null ) 
            // new YendaServiceError("Element not found!")
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);

    	return $this->json($base);
    }

    //-------------------------
    // Object Methods
    //-------------------------

    //    @Secured
    #[Route('/createObject/project/{projectID}/uuid/{uuid}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createObject(
        int $projectID,
        ?string $uuid
    ): JsonResponse {
        if ($uuid !== null && !$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        $object = new YLObject($uuid);
        
        $em = $this->doctrine->getManager();
        $project = $em->find(YLProject::class, $projectID);
        
        if (!$project) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        // Check if UUID already exists in project
        if ($uuid !== null) {
            $existingCount = $em->createQuery(
                "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :project AND b.uuid = :uuid"
            )
            ->setParameter("project", $project)
            ->setParameter("uuid", $uuid)
            ->getSingleScalarResult();

            if ($existingCount > 0) {
                return $this->json(
                    "Element with UUID already exists in project!",
                    Response::HTTP_CONFLICT
                );
            }
        }

        $object->setProject($project);

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($object);
            $em->flush();
            
            // Attach metadata records
            $this->attachMetadataRecords($object);
            
            $em->persist($object);
            $em->flush();
            $em->getConnection()->commit();

            // Add to import group
            $this->addToImportGroup($object);

            // TODO: Update Lucene index
            // indexer.storeElement($object, $project);

            $this->notifyUserAction('create-element', $project->getId(), $object);

            return $this->json($object);

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            return $this->json("Error creating object", Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }

    //    @Secured
    #[Route('/updateObjectSortOrder/object/{objectID}/sortorder', defaults: ['sortOrder' => ''], methods:['PATCH'])]
    #[Route('/updateObjectSortOrder/object/{objectID}/sortorder/', defaults: ['sortOrder' => ''], methods:['PATCH'])]
    #[Route('/updateObjectSortOrder/object/{objectID}/sortorder/{sortOrder}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'objectID')]
    public function updateObjectSortOrder(
        int $objectID,
        string $sortOrder = ''
    ): Response {
        $em = $this->doctrine->getManager();
        $object = $em->find(YLObject::class, $objectID);

        if ($object === null) {
            return $this->json("Object not found!", Response::HTTP_NOT_FOUND);
        }

        // Update sort order
        $object->setSortOrder($sortOrder);
        $object->touchTimestamp();

        try {
            $em->getConnection()->beginTransaction();
            
            $em->persist($object);
            $em->flush();
            $em->getConnection()->commit();

            $this->notifyUserAction('update-element', $object->getProject()->getId(), $object);

            $response = new Response('true');
            $response->headers->set('Content-Type', 'text/plain');
            return $response;

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            $this->logger->error("Error updating object sort order: " . $ex->getMessage());
            return $this->json("Error updating object sort order", Response::HTTP_CONFLICT);
        }
    }

    //-------------------------
    // View Methods
    //-------------------------

    //  @Secured
    #[Route('/createView/object/{objectID}/filename/{filename}/repository/{repositoryIDString}/uuid/{uuid}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'objectID')]
    public function createView(
        int $objectID,
        string $filename, 
        string $repositoryIDString,
        ?string $uuid,
        Request $request
    ): JsonResponse {
        if ($uuid !== null && !$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        if (empty($filename)) {
            return $this->json("Missing required filename parameter", Response::HTTP_NOT_ACCEPTABLE);
        }

        // Modern browsers send the exact repository provenance in the
        // multipart body because nested PeTAL companion paths cannot safely be
        // represented by the historical Apache route segment. Old clients
        // continue to use the unchanged path parameter.
        $multipartRepositoryID = $request->request->has('repositoryIDString')
            ? ($request->request->all()['repositoryIDString'] ?? null)
            : null;
        if ($multipartRepositoryID !== null) {
            if (!is_string($multipartRepositoryID)
                || trim($multipartRepositoryID) === ''
                || strlen($multipartRepositoryID) > 255
                || preg_match('/[\x00-\x1F\x7F]/', $multipartRepositoryID) === 1
            ) {
                return $this->json("Invalid repository parameter", Response::HTTP_NOT_ACCEPTABLE);
            }
            $repositoryIDString = $multipartRepositoryID;
        }

        if (empty($repositoryIDString)) {
            return $this->json("Missing required repository parameter", Response::HTTP_NOT_ACCEPTABLE); 
        }

        $uploadedFile = $request->files->get('file');
        if (!$uploadedFile) {
            return $this->json("No file uploaded", Response::HTTP_BAD_REQUEST);
        }

        $em = $this->doctrine->getManager();
        
        $object = $em->find(YLObject::class, $objectID);
        if (!$object) {
            return $this->json("Object not found!", Response::HTTP_NOT_FOUND);
        }

        $curProject = $object->getProject();
        $discardEmptyObjectOnFailure = $request->query->getBoolean('discardEmptyObjectOnFailure');
        $storageManager = YendaApplication::getStorageManager();

        // A newly-created project's P<id> directory does not exist yet. Fail
        // before doing expensive upload or image work when the effective PHP
        // user cannot create it. Direct browser imports opt into guarded cleanup
        // of their otherwise orphaned empty wrapper object; legacy createView
        // callers retain their original behavior.
        if (!$storageManager->canStoreProject($curProject)) {
            $discarded = $discardEmptyObjectOnFailure
                && $this->discardFailedImportObject($objectID, $curProject->getId());
            $this->logger->error('Media storage is unavailable for legacy view creation.', [
                'objectID' => $objectID,
                'projectID' => $curProject->getId(),
                'emptyImportObjectDiscarded' => $discarded,
            ]);

            $response = $this->json('Media storage is unavailable.', Response::HTTP_SERVICE_UNAVAILABLE);
            $response->headers->set('X-Yenda-Error-Code', 'media-storage-unavailable');

            return $response;
        }
        
        // Check project quota
        $curProject->setUsed($storageManager->getUsedSpaceProject($curProject));
        if ($curProject->getQuota() > 0 && 
            ($curProject->getUsed() + $uploadedFile->getSize()) > $curProject->getQuota()) {
            return $this->json(
                "Quota exceeded for project! Max storage: " . $curProject->getQuota() . 
                " - Used: " . $curProject->getUsed(),
                Response::HTTP_FORBIDDEN
            );
        }

        // Create temp file
        $tempFile = tempnam(sys_get_temp_dir(), 'upload');
        $uploadedFile->move(dirname($tempFile), basename($tempFile));

        // Calculate hash and check for duplicates
        $hash = $this->getHashString($tempFile);
        $count = $em->createQuery(
                "SELECT COUNT(v) FROM App\Entity\legacy\YLView v 
                WHERE v.hash = :hash AND v.project = :project"
            )
            ->setParameter("hash", $hash)
            ->setParameter("project", $curProject)
            ->getSingleScalarResult();

        if ($count > 0) {
            unlink($tempFile);
            return $this->json("View already in project!", Response::HTTP_CONFLICT);
        }

        // Check if UUID exists in project
        if ($uuid !== null) {
            $existingCount = $em->createQuery(
                "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :project AND b.uuid = :uuid"
            )
            ->setParameter("project", $curProject)
            ->setParameter("uuid", $uuid)
            ->getSingleScalarResult();

            if ($existingCount > 0) {
                unlink($tempFile);
                return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
            }
        }

        // Create new view
        $uuid = $uuid ?? Uuid::uuid4()->toString();
        $view = new YLView($filename, $hash, $repositoryIDString, $object, $uuid);
        $view->setProject($curProject);

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();

            $em->persist($view);
            $em->flush();

            $object->addView($view);
            $object->touchTimestamp();
            $em->persist($object);
            $em->flush();

            $this->attachMetadataRecords($view);
            $em->persist($view);
            $em->flush();

            // Keep the database graph and media files in one logical operation.
            // The storage manager may return false after creating only part of a
            // derivative set; neither that state nor a view without its original
            // bitstream may become visible as a successful import.
            if (!$storageManager->storeView($view, $tempFile)) {
                throw new \RuntimeException('Could not store uploaded view media.');
            }

            // TODO: Update lucene index
            // indexer.storeElement($view, $curProject);

            // Persist dimensions detected while storing the media before the
            // transaction becomes visible to other requests.
            $em->persist($view);
            $em->flush();
            $connection->commit();

        } catch (\Throwable $ex) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->removeStoredViewFiles($view);
            if ($em instanceof EntityManager && !$em->isOpen()) {
                $this->doctrine->resetManager();
            } else {
                $em->clear();
            }
            $discarded = $discardEmptyObjectOnFailure
                && $this->discardFailedImportObject($objectID, $curProject->getId());
            $this->logger->error("Error creating view: " . $ex->getMessage(). " " . $ex->getTraceAsString());
            if ($discardEmptyObjectOnFailure && !$discarded) {
                $this->logger->warning('Failed view import could not discard its empty wrapper object.', [
                    'objectID' => $objectID,
                    'projectID' => $curProject->getId(),
                ]);
            }
            if (file_exists($tempFile)) {
                unlink($tempFile);
            }
            return $this->json("Error creating view", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('create-element', $curProject->getId(), $view);

        // Storage publishes a verified copy; remove the request temp file only
        // after both the media and database transaction succeeded.
        if (file_exists($tempFile)) {
            unlink($tempFile);
        }

        return $this->json($view);
    }

    #[Route('/setDefaultView/object/{objectID}/content/{contentID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'objectID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'contentID')]
    public function setDefaultView(int $objectID, int $contentID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $object = $em->find(YLObject::class, $objectID);
        if (!$object instanceof YLObject) {
            return $this->json('Object not found!', Response::HTTP_NOT_FOUND);
        }

        $content = $em->find(YLObjectContent::class, $contentID);
        if (!$content instanceof YLObjectContent) {
            return $this->json('Content not found!', Response::HTTP_NOT_FOUND);
        }

        if ($content->getProject()->getId() !== $object->getProject()->getId()) {
            return $this->json('Content and object not in same project!', Response::HTTP_BAD_REQUEST);
        }

        $found = false;
        foreach ($object->getViews() as $objectContent) {
            if ($objectContent instanceof YLObjectContent && $objectContent->getId() === $content->getId()) {
                $content = $objectContent;
                $found = true;
                break;
            }
        }

        if (!$found) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $object->setDefaultView($content);
        $object->touchTimestamp();

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($object);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to set legacy default view.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-element', $object->getProject()->getId(), $object);

        return $this->textBooleanResponse(true);
    }

    #[Route('/updateContentOwner/object/{objectID}/content/{contentID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'objectID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'contentID')]
    public function updateContentOwner(int $objectID, int $contentID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $object = $em->find(YLObject::class, $objectID);
        if (!$object instanceof YLObject) {
            return $this->json('Object not found!', Response::HTTP_NOT_FOUND);
        }

        $content = $em->find(YLObjectContent::class, $contentID);
        if (!$content instanceof YLObjectContent) {
            return $this->json('Content not found!', Response::HTTP_NOT_FOUND);
        }

        if ($content->getProject()->getId() !== $object->getProject()->getId()) {
            return $this->json('Content and object not in same project!', Response::HTTP_BAD_REQUEST);
        }

        foreach ($object->getViews() as $objectContent) {
            if ($objectContent instanceof YLObjectContent && $objectContent->getId() === $content->getId()) {
                return $this->textBooleanResponse(false);
            }
        }

        $previousObject = $em->find(YLObject::class, $content->getObject()->getId());
        if (!$previousObject instanceof YLObject) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $em->getConnection()->beginTransaction();
        try {
            $previousObject->removeView($content);
            $em->persist($previousObject);
            $em->flush();

            $object->addView($content);
            $em->persist($content);
            $em->flush();

            $content->setObject($object);
            $em->persist($object);
            $em->flush();

            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to move legacy object content.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('add-content', $content->getProject()->getId(), $object);

        return $this->textBooleanResponse(true);
    }

    #[Route('/removeDefaultView/object/{objectID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'objectID')]
    public function removeDefaultView(int $objectID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $object = $em->find(YLObject::class, $objectID);
        if (!$object instanceof YLObject) {
            return $this->json('Object not found!', Response::HTTP_NOT_FOUND);
        }

        $em->getConnection()->beginTransaction();
        try {
            $object->setDefaultView(null);
            $em->persist($object);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to remove legacy default view.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-element', $object->getProject()->getId(), $object);

        return new Response('', Response::HTTP_OK);
    }

    //    @Secured
    #[Route('/updateViewSortOrder/view/{viewID}/sortorder', defaults: ['sortOrder' => ''], methods:['PATCH'])]
    #[Route('/updateViewSortOrder/view/{viewID}/sortorder/', defaults: ['sortOrder' => ''], methods:['PATCH'])]
    #[Route('/updateViewSortOrder/view/{viewID}/sortorder/{sortOrder}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'viewID')]
    public function updateViewSortOrder(
        int $viewID,
        string $sortOrder = ''
    ): Response {
        $em = $this->doctrine->getManager();
        $view = $em->find(YLView::class, $viewID);
        
        if ($view === null) {
            return $this->json("View not found!", Response::HTTP_NOT_FOUND);
        }

        try {
            // Update sort order
            $view->setSortOrder($sortOrder);
            $view->touchTimestamp();
            $em->persist($view);
            $em->flush();
        } catch (\Exception $ex) {
            return $this->json("Error updating view sort order: " . $ex->getMessage(), Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-element', $view->getProject()->getId(), $view);

        return new Response('', Response::HTTP_OK);
    }

    //-------------------------
    // Bitstream Methods
    //-------------------------

//    @Secured
//	@Produces("image/jpeg")
    #[Route('/getImage/{baseID}/{size}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function getImage(int $baseID, HI_ImageSizes $size): Response
    {
        $em = $this->doctrine->getManager();

        if ($baseID < 1) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        $base = $em->find(YLBase::class, $baseID);
        if (!$base instanceof YLBase) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        $view = $this->resolveImageView($base);
        if (!$view instanceof YLView) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        if ($size == HI_ImageSizes::HI_THUMBNAIL) {
            if ($base instanceof YLLayer) {
                if (!$this->legacyLayerThumbnailRenderer->hasRequiredMedia($base)) {
                    return new Response('', Response::HTTP_NOT_FOUND);
                }
                $bitstream = $this->renderLayer($base);
                if (!is_string($bitstream)) {
                    return new Response('[External Image Tool Operation failed!]', Response::HTTP_INTERNAL_SERVER_ERROR);
                }

                return new Response($bitstream, Response::HTTP_OK, ['Content-Type' => 'image/jpeg']);
            }

            return $this->imageFileResponse(YendaStorageManager::getThumbnail($view));
        }

        if ($size == HI_ImageSizes::HI_PREVIEW) {
            return $this->imageFileResponse(YendaStorageManager::getPreview($view));
        } else if ($size == HI_ImageSizes::HI_FULL) {
            return $this->imageFileResponse(YendaStorageManager::getHiRes($view));
        } else if ($size == HI_ImageSizes::HI_ORIGINAL) {
            return $this->imageFileResponse(YendaStorageManager::getOriginal($view));
        } else if ($size == HI_ImageSizes::HI_NAV) {
            return $this->imageFileResponse(YendaStorageManager::getNav($view));
        }

        return new Response('', Response::HTTP_NOT_FOUND);
    }
    
    /*
     *   Returns image scaled to custom resolution. 
     *   This image is generated on-the-fly and not stored in HIStore.
     */
    #[Route('/getScaledImage/{baseID}/{scale}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function getScaledImage(int $baseID, float $scale): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $base = $em->find(YLBase::class, $baseID);
        if (!$base instanceof YLBase) {
            return $this->json('Element not found!', Response::HTTP_NOT_FOUND);
        }

        $view = $this->resolveImageView($base);
        if (!$view instanceof YLView) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        $sourcePath = YendaStorageManager::getHiRes($view);
        if (!is_file($sourcePath) || !is_readable($sourcePath)) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        try {
            $image = new \Imagick($sourcePath);
            $image->setImageFormat('jpeg');
            $image->setImageCompressionQuality(80);

            $sourceWidth = $view->getWidth() > 0 ? $view->getWidth() : $image->getImageWidth();
            $sourceHeight = $view->getHeight() > 0 ? $view->getHeight() : $image->getImageHeight();
            if ($sourceWidth < 1 || $sourceHeight < 1) {
                $image->destroy();
                return $this->json('', Response::HTTP_NOT_FOUND);
            }

            $scale = min(1.0, $scale);
            $minScale = max(128.0 / $sourceWidth, 128.0 / $sourceHeight);
            $scale = max($scale, $minScale);

            $targetWidth = max(1, (int) round($sourceWidth * $scale));
            $targetHeight = max(1, (int) round($sourceHeight * $scale));

            $image->resizeImage($targetWidth, $targetHeight, \Imagick::FILTER_LANCZOS, 1);
            $bitstream = $image->getImageBlob();
            $image->destroy();

            return new Response($bitstream, Response::HTTP_OK, ['Content-Type' => 'image/jpeg']);
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to create scaled legacy image.', ['exception' => $exception]);

            return new Response('[External Image Tool Operation failed!]', Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }

    private function resolveImageView(YLBase $base): ?YLView
    {
        $view = null;
        if ($base instanceof YLView) {
            $view = $base;
        } elseif ($base instanceof YLObject) {
            $defaultView = $base->getDefaultView();
            if ($defaultView instanceof YLView) {
                $view = $defaultView;
            } elseif ($base->getViews()->count() > 0) {
                $candidate = $base->getViews()->get(0);
                if ($candidate instanceof YLView) {
                    $view = $candidate;
                }
            }
        } elseif ($base instanceof YLLayer) {
            $view = $base->getView();
        }

        if (!$view instanceof YLView || $view->getProject()->getId() !== $base->getProject()->getId()) {
            return null;
        }

        return $view;
    }

    private function imageFileResponse(string $path): Response
    {
        if (!is_file($path) || !is_readable($path)) {
            return new Response('', Response::HTTP_NOT_FOUND);
        }

        try {
            return new BinaryFileResponse($path, public: false);
        } catch (FileException) {
            // The file may disappear or become unreadable between validation and
            // response creation. Media availability is not a controller error.
            return new Response('', Response::HTTP_NOT_FOUND);
        }
    }

    
    #[Route('/createInscription/object/{objectID}/uuid/{uuid}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'objectID')]
    public function createInscription(int $objectID, string $uuid): JsonResponse
    {
        $this->sanityCheck();

        if (!$this->isValidUUID($uuid)) {
            return $this->json('Invalid UUID format!', Response::HTTP_BAD_REQUEST);
        }

        $em = $this->getEntityManager();
        $object = $em->find(YLObject::class, $objectID);
        if (!$object instanceof YLObject) {
            return $this->json('Object not found!', Response::HTTP_NOT_FOUND);
        }

        $existingCount = (int) $em->createQuery(
            'SELECT COUNT(b) FROM App\\Entity\\legacy\\YLBase b WHERE b.project = :project AND b.uuid = :uuid'
        )
            ->setParameter('project', $object->getProject())
            ->setParameter('uuid', $uuid)
            ->getSingleScalarResult();

        if ($existingCount > 0) {
            return $this->json('Element with UUID already exists in project!', Response::HTTP_CONFLICT);
        }

        $inscription = new YLInscription($object, $uuid);
        $inscription->setProject($object->getProject());

        $em->getConnection()->beginTransaction();
        try {
            $em->persist($inscription);
            $em->flush();

            $object->addView($inscription);
            $object->touchTimestamp();
            $em->persist($object);
            $em->flush();

            $this->attachMetadataRecords($inscription);
            $em->persist($inscription);
            $em->flush();

            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to create legacy inscription.', ['exception' => $exception]);

            return $this->json('Error creating inscription', Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('create-element', $inscription->getProject()->getId(), $inscription);

        return $this->json($inscription);
    }

    //-------------------------
    // Layer Methods
    //-------------------------

    //    @Secured
    #[Route('/createLayer/{viewID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'viewID')]
    public function createLayer(
        int $viewID,
        Request $request
    ): JsonResponse {
        try {
            // Decode JSON as array instead of deserializing directly to YLLayer
            // to avoid constructor issues with null view
            $data = json_decode($request->getContent(), true);

            $em = $this->doctrine->getManager();

            // Fetch the view first
            $view = $em->find(YLView::class, $viewID);
            if ($view === null) {
                return $this->json("View not found!", Response::HTTP_NOT_FOUND);
            }

            // Validate UUID if provided
            $uuid = $data['uuid'] ?? null;
            if ($uuid !== null && !$this->isValidUUID($uuid)) {
                return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
            }

            // Check if UUID already exists in project
            if ($uuid !== null) {
                $existingCount = $em->createQuery(
                    "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b WHERE b.project = :project AND b.uuid = :uuid"
                )
                ->setParameter("project", $view->getProject())
                ->setParameter("uuid", $uuid)
                ->getSingleScalarResult();

                if ($existingCount > 0) {
                    return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
                }
            }

            // Create layer with view and values from JSON
            $layer = new YLLayer(
                $view,
                $data['red'] ?? 0,
                $data['green'] ?? 0,
                $data['blue'] ?? 0,
                $data['opacity'] ?? 1.0,
                $uuid
            );
            $layer->setProject($view->getProject());

            $em->getConnection()->beginTransaction();
            try {
                $em->persist($layer);
                $em->flush();

                $this->attachMetadataRecords($layer);

                $em->persist($layer);
                $view->touchTimestamp();
                $em->persist($view);
                $em->flush();
                $em->getConnection()->commit();
            } catch (\Exception $ex) {
                $em->getConnection()->rollBack();
                return $this->json("Error creating layer: " . $ex->getMessage(), Response::HTTP_INTERNAL_SERVER_ERROR);
            }

            // TODO: Update lucene index
            // indexer.storeElement(layer, layer.getProject());

            $this->notifyUserAction('create-element', $layer->getProject()->getId(), $layer);

            return $this->json($layer);

        } catch (\Exception $e) {
            return $this->json("Invalid request data: " . $e->getMessage(), Response::HTTP_BAD_REQUEST);
        }
    }

    //    @Secured
    #[Route('/updateLayerProperties', methods:['PATCH'])]
    #[ProjectPayloadAccessRequired(YL_Roles::USER, LegacyProjectResource::BASE)]
    public function updateLayerProperties(
        Request $request
    ): Response {
        try {
            $data = json_decode($request->getContent(), true);
            
            if (!isset($data['id'])) {
                return $this->json("Layer ID is required", Response::HTTP_NOT_ACCEPTABLE);
            }

            $em = $this->doctrine->getManager();
            $layer = $em->find(YLLayer::class, $data['id']);

            if ($layer === null) {
                return $this->json("Layer not found!", Response::HTTP_NOT_FOUND);
            }

            try {
                $em->getConnection()->beginTransaction();

                $adoptionToken = trim((string) $request->headers->get(ResearchAssistanceRegistry::ADOPTION_HEADER, ''));
                if ($adoptionToken !== '') {
                    // A Legacy Basic caller cannot claim provenance. Presence
                    // of the CSRF header causes the authentication listener to
                    // require a real browser session before reaching here.
                    if (!$request->headers->has(BrowserSessionManager::CSRF_HEADER)
                        || !isset($data['polygons'])
                        || !is_string($data['polygons'])
                    ) {
                        throw ResearchAssistanceException::forbidden();
                    }
                    $actor = $this->getAuthenticatedUserId();
                    if (!is_int($actor)) {
                        throw ResearchAssistanceException::forbidden();
                    }
                    $this->getResearchAssistanceRegistry()->finalizePolygonWrite(
                        $adoptionToken,
                        $layer->getProject()->getId(),
                        $actor,
                        $layer->getId(),
                        $data['polygons'],
                    );
                }

                // The authoritative legacy mutation remains byte-for-byte the
                // same and begins only after an optional adoption was checked.
                if (isset($data['red'])) $layer->setRed($data['red']);
                if (isset($data['green'])) $layer->setGreen($data['green']);
                if (isset($data['blue'])) $layer->setBlue($data['blue']);
                if (isset($data['opacity'])) $layer->setOpacity($data['opacity']);
                if (isset($data['polygons'])) $layer->setPolygons($data['polygons']);
                $layer->touchTimestamp();
                
                $em->persist($layer);
                $em->flush();
                $em->getConnection()->commit();

                $this->notifyUserAction('update-element', $layer->getProject()->getId(), $layer);

                $response = new Response('true');
                $response->headers->set('Content-Type', 'text/plain');
                return $response;

            } catch (\Throwable $ex) {
                if ($em->getConnection()->isTransactionActive()) {
                    // STALE/EXPIRED are durable terminal review outcomes and
                    // no Legacy mutation has begun when they are raised.
                    if ($ex instanceof ResearchAssistanceException
                        && in_array($ex->reasonCode, ['research_assistance_suggestion_stale', 'research_assistance_adoption_expired'], true)
                    ) $em->getConnection()->commit();
                    else $em->getConnection()->rollBack();
                }
                $this->logger->error("Error updating layer properties: " . $ex->getMessage());
                return $this->json("Error updating layer properties", Response::HTTP_CONFLICT);
            }

        } catch (Exception $ex) {
            return $this->json("Invalid request data: " . $ex->getMessage(), Response::HTTP_BAD_REQUEST);
        }
    }
    #[Route('/removeLayer/{layerID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'layerID')]
    public function removeLayer(int $layerID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $layer = $em->find(YLLayer::class, $layerID);
        if (!$layer instanceof YLLayer) {
            return $this->json('Layer not found!', Response::HTTP_NOT_FOUND);
        }

        foreach ($this->getGroupsInternal($layer->getProject(), $em) as $group) {
            if (!$group instanceof YLGroup) {
                continue;
            }

            try {
                $this->removeFromGroupInternal($layer->getId(), $group->getId(), false);
            } catch (Exception) {
            }
        }

        $this->removeLinks($layer);

        $view = $layer->getView();
        $projectID = $layer->getProject()->getId();
        $notificationData = $this->legacyNotificationService->describeEntity($layer);
        $view->getLayers()->removeElement($layer);

        try {
            $em->getConnection()->beginTransaction();

            $view->touchTimestamp();
            $em->persist($view);
            $em->remove($layer);
            $em->flush();
            $em->getConnection()->commit();
        } catch (Exception $exception) {
            $em->getConnection()->rollBack();
            $this->logger->error('Failed to remove legacy layer.', ['exception' => $exception]);

            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('delete-element', $projectID, $notificationData);

        return $this->textBooleanResponse(true);
    }

    //    @Secured
    #[Route('/setLayerLink/layer/{layerID}/link/{linkID}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'layerID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'linkID')]
    public function setLayerLink(
        int $layerID,
        int $linkID
    ): Response {
        $em = $this->doctrine->getManager();

        $layer = $em->find(YLLayer::class, $layerID);
        if ($layer === null) {
            return $this->json("Layer not found!", Response::HTTP_NOT_FOUND);
        }

        $base = $em->find(YLBase::class, $linkID);
        if ($base === null) {
            return $this->json("Link element not found!", Response::HTTP_NOT_FOUND);
        }
        
        if ($base->getProject()->getId() !== $layer->getProject()->getId()) {
            return $this->json("Layer and Link must belong to the same project", Response::HTTP_CONFLICT);
        }
        
        // Check if link element is in trash --> can't link to things in the trash
        $trashGroup = null;
        try {
            $trashGroup = $em->createQuery(
                "SELECT g FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :project AND g.type = :type"
            )
            ->setParameter("project", $layer->getProject())
            ->setParameter("type", GroupTypes::HIGROUP_TRASH)
            ->getSingleResult();
        } catch (NoResultException $ex) {
            return $this->json("Mandatory project groups not found!", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        if ($trashGroup->contains($base)) {
            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // Can't link to import or trash group
        $importGroup = null;
        try {
            $importGroup = $em->createQuery(
                "SELECT g FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :project AND g.type = :type"
            )
            ->setParameter("project", $layer->getProject())
            ->setParameter("type", GroupTypes::HIGROUP_IMPORT)
            ->getSingleResult();
        } catch (NoResultException $ex) {
            return $this->json("Mandatory project groups not found!", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        if ($base->getId() === $importGroup->getId() || $base->getId() === $trashGroup->getId()) {
            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // Set link
        $layer->setLink($base);
        try {
            $em->getConnection()->beginTransaction();
            
            $em->persist($layer);
            $em->flush();
            $em->getConnection()->commit();

            $this->notifyUserAction('update-element', $layer->getProject()->getId(), $layer);
            
            $response = new Response('true');
            $response->headers->set('Content-Type', 'text/plain');
            return $response;

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            $this->logger->error("Error setting layer link: " . $ex->getMessage());
            return $this->json(false, Response::HTTP_CONFLICT);
        }
    }
    //    @Secured
    #[Route('/removeLayerLink/{layerID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'layerID')]
    public function removeLayerLink(int $layerID): Response {
        $em = $this->doctrine->getManager();

        $layer = $em->find(YLLayer::class, $layerID);
        if ($layer === null) {
            return $this->json("Layer not found!", Response::HTTP_NOT_FOUND);
        }

        // Remove link
        $layer->setLink(null);
        try {
            $em->getConnection()->beginTransaction();
            
            $em->persist($layer);
            $em->flush();
            $em->getConnection()->commit();

            $this->notifyUserAction('update-element', $layer->getProject()->getId(), $layer);
            
            $response = new Response('true');
            $response->headers->set('Content-Type', 'text/plain');
            return $response;

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            $this->logger->error("Error removing layer link: " . $ex->getMessage());
            return $this->json(false, Response::HTTP_CONFLICT);
        }
    }
    //-------------------------
    // URL Methods
    //-------------------------

    //    @Secured
    #[Route('/createURL/{projectID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createURL(
        int $projectID, 
        Request $request, 
        SerializerInterface $serializer
    ): JsonResponse {
        $em = $this->doctrine->getManager();
        
        try {
            $this->logger->alert($request->getContent());
            $userURL = $serializer->deserialize($request->getContent(), YLURL::class, 'json');
            
            /*
            // Validate required fields
            if ($userURL->getUrl() == null ||
                $userURL->getTitle() == null ||
                $userURL->getLastAccess() == null) {
                return $this->json("Missing required fields", Response::HTTP_NOT_ACCEPTABLE);
            }
            */

            // UUID validation
            if ($userURL->getUUID() !== null && !$this->isValidUUID($userURL->getUUID())) {
                return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
            }

            // Get project
            $project = $em->find(YLProject::class, $projectID);
            if (!$project) {
                return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
            }

            // Check if UUID already exists in project
            if ($userURL->getUUID() !== null) {
                $existingBase = $em->createQuery(
                    "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b 
                    WHERE b.project = :project AND b.uuid = :uuid"
                )
                ->setParameter("project", $project)
                ->setParameter("uuid", $userURL->getUUID())
                ->getSingleScalarResult();

                if ($existingBase > 0) {
                    return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
                }
            }

            // Create new URL
            $YLURL = new YLURL(
                $userURL->getUrl(),
                $userURL->getTitle(),
                $userURL->getLastAccess(),
                $userURL->getUUID()
            );
            $YLURL->setProject($project);

            $em->getConnection()->beginTransaction();
            try {
                $em->persist($YLURL);
                $em->flush();
                $em->getConnection()->commit();

                // Add to import group
                $this->addToImportGroup($YLURL);

                // TODO: Update Lucene index
                // indexer.storeElement($YLURL, $project);

                $this->notifyUserAction('create-element', $project->getId(), $YLURL);

                return $this->json($YLURL);

            } catch (Exception $ex) {
                $em->getConnection()->rollBack();
                return $this->json("Error creating URL", Response::HTTP_INTERNAL_SERVER_ERROR);
            }

        } catch (\Throwable $e) {
            return $this->json("Invalid request data", Response::HTTP_BAD_REQUEST);
        }
    }

//    @Secured
    #[Route('/updateURL', methods:['PATCH'])]
    #[ProjectPayloadAccessRequired(YL_Roles::USER, LegacyProjectResource::BASE)]
    public function updateURL(Request $request, SerializerInterface $serializer):Response {
        
        $em = $this->doctrine->getManager();
        try {
            $json = json_decode($request->getContent());
            if (!is_object($json)) {
                throw new \UnexpectedValueException('Invalid URL payload.');
            }
            if (!isset($json->base)) {
                $json->base = "YLURL";
            }
            $YLURL = $serializer->deserialize(json_encode($json), 'App\Entity\legacy\YLURL', 'json',[DenormalizerInterface::COLLECT_DENORMALIZATION_ERRORS => true]);
        } catch (\Throwable $e) {
            $this->logger->warning('Invalid URL update payload.', ['exception' => $e]);
            return $this->json("Invalid request data", Response::HTTP_BAD_REQUEST);
        }
        /*
        try {
            checkParam(YLURL);
    	} catch (Exception ex) {
    		return Response.status(Status.NOT_ACCEPTABLE).entity(new YendaServiceError(ex.getMessage())).build();
    	}
        */

        $systemURL = $em->find(YLURL::class, $YLURL->getId());
        if ( $systemURL == null ) 
//          new YendaServiceError("External URL not found!")
        	return new Response('External URL not found!',Response::HTTP_NOT_FOUND);
        
        // update URL
        try {
            $systemURL->setLastAccess($YLURL->getLastAccess());
            $systemURL->setUrl($YLURL->getUrl());
            $systemURL->setTitle($YLURL->getTitle());
            $em->getConnection()->beginTransaction();
            
            $systemURL->touchTimestamp();
            $em->persist($systemURL);
            $em->flush();
            $em->getConnection()->commit();

//            indexer.storeElement(systemURL, systemURL.getProject()); // update lucene index

        } catch (Exception $e) {
            if ($em->getConnection()->isTransactionActive()) {
                $em->getConnection()->rollBack();
            }
            return new Response(false, Response::HTTP_CONFLICT);
        }

        $this->notifyUserAction('update-element', $systemURL->getProject()->getId(), $systemURL);
        $response = new Response('true', Response::HTTP_OK);
        $response->headers->set('Content-Type', 'text/plain');
        return $response;
    }
 

    //-------------------------
    // Text Methods
    //-------------------------

    //    @Secured
    #[Route('/createText/project/{projectID}/uuid/{uuid}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createText(
        int $projectID, 
        ?string $uuid
    ): JsonResponse {
        if ($uuid !== null && !$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        $text = new YLText($uuid);
        
        $em = $this->doctrine->getManager();
        $project = $em->find(YLProject::class, $projectID);
        
        if (!$project) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        // Check if UUID already exists in project 
        if ($uuid !== null) {
            $existingCount = $em->createQuery(
                "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :project AND b.uuid = :uuid"
            )
            ->setParameter("project", $project)
            ->setParameter("uuid", $uuid)
            ->getSingleScalarResult();

            if ($existingCount > 0) {
                return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
            }
        }

        $text->setProject($project);

        try {
            $em->getConnection()->beginTransaction();
            $em->persist($text);
            $em->flush();
            $em->getConnection()->commit();

            // Attach metadata records
            $this->attachMetadataRecords($text);
            
            $em->getConnection()->beginTransaction();
            $em->persist($text);
            $em->flush();
            $em->getConnection()->commit();

            // Add to import group
            $this->addToImportGroup($text);

            // TODO: Update Lucene index
            // indexer.storeElement($text, $project);

            $this->notifyUserAction('create-element', $text->getProject()->getId(), $text);

            return $this->json($text);

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            return $this->json("Error creating text", Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }


    //-------------------------
    // Light Table Methods
    //-------------------------

    //    @Secured
    #[Route('/createLightTable/{projectID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createLightTable(
        int $projectID,
        Request $request,
        SerializerInterface $serializer
    ): JsonResponse {
        $em = $this->doctrine->getManager();
        
        try {
            $this->logger->alert($request->getContent());
            $json = json_decode($request->getContent());
            if (!isset($json->base)) $json->base = "YLLightTable";
            $userLT = $serializer->deserialize(json_encode($json), YLLightTable::class, 'json');
            
            /*
            // Validate required fields
            if (empty($userLT->getTitle()) || 
                empty($userLT->getXml())) {
                return $this->json("Missing required fields", Response::HTTP_NOT_ACCEPTABLE);
            }
            */

            if ($userLT->getUUID() !== null && !$this->isValidUUID($userLT->getUUID())) {
                return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
            }

            $project = $em->find(YLProject::class, $projectID);
            if (!$project) {
                return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
            }

            // Check if UUID already exists
            if ($userLT->getUUID() !== null) {
                $existingCount = $em->createQuery(
                    "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b 
                    WHERE b.project = :project AND b.uuid = :uuid"
                )
                ->setParameter("project", $project)
                ->setParameter("uuid", $userLT->getUUID())
                ->getSingleScalarResult();

                if ($existingCount > 0) {
                    return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
                }
            }

            $lightTable = new YLLightTable(
                $userLT->getTitle(),
                $userLT->getXml(),
                $userLT->getUUID()
            );
            if ($userLT->getTimestamp() > 0) {
                $lightTable->setTimestamp($userLT->getTimestamp());
            }
            $lightTable->setProject($project);

            $em->getConnection()->beginTransaction();
            try {
                $em->persist($lightTable);
                $em->flush();
                
                $this->attachMetadataRecords($lightTable);
                
                $em->persist($lightTable);
                $em->flush();
                $em->getConnection()->commit();

                // Add to import group
                $this->addToImportGroup($lightTable);

                // TODO: Update Lucene index
                // indexer.storeElement($lightTable, $project);

                $this->notifyUserAction('create-element', $project->getId(), $lightTable);

                return $this->json($lightTable);

            } catch (Exception $ex) {
                $em->getConnection()->rollBack();
                return $this->json("Error creating light table", Response::HTTP_INTERNAL_SERVER_ERROR);
            }

        } catch (\Throwable $e) {
            $this->logger->error('Error creating light table: '.$e->getTraceAsString() );   
            return $this->json("Invalid request data", Response::HTTP_BAD_REQUEST);
        }
    }

    //    @Secured
    #[Route('/updateLightTable', methods:['PATCH'])]
    #[ProjectPayloadAccessRequired(YL_Roles::USER, LegacyProjectResource::BASE)]
    public function updateLightTable(
        Request $request,
        SerializerInterface $serializer
    ): JsonResponse {
        $em = $this->doctrine->getManager();

        try {
            $userLT = $serializer->deserialize($request->getContent(), YLLightTable::class, 'json');
            
            $systemLT = $em->find(YLLightTable::class, $userLT->getId());
            if (!$systemLT) {
                return $this->json("Light Table not found!", Response::HTTP_NOT_FOUND);
            }

            $em->getConnection()->beginTransaction();
            try {
                $systemLT->setTitle($userLT->getTitle());
                $systemLT->setXml($userLT->getXml());
                if ($userLT->getTimestamp() > 0) {
                    $systemLT->setTimestamp($userLT->getTimestamp());
                } else {
                    $systemLT->touchTimestamp();
                }
                
                $em->persist($systemLT);
                $em->flush();
                $em->getConnection()->commit();

                // TODO: Update Lucene index
                // indexer.storeElement($systemLT, $systemLT->getProject());

                $this->notifyUserAction('update-element', $systemLT->getProject()->getId(), $systemLT);

                return $this->json(true);

            } catch (Exception $ex) {
                $em->getConnection()->rollBack();
                return $this->json(false, Response::HTTP_CONFLICT);
            }

        } catch (\Throwable $e) {
            return $this->json("Invalid request data", Response::HTTP_BAD_REQUEST);
        }
    }

    //-------------------------
    // Tag Methods
    //-------------------------

//    @Secured
    #[Route('/getTagGroups/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getTagGroups(int $projectID):JsonResponse {
        
        $em = $this->doctrine->getManager();

        $tagGroups = $em->createQuery("SELECT g FROM App\Entity\legacy\YLGroup g WHERE g.project=:projectID AND g.type=:type")
                ->setParameter("projectID", $projectID)
                ->setParameter("type", GroupTypes::HIGROUP_TAG)
                ->getResult();
        
        // legacy update: generate UUID for element if missing
/*
        foreach ($tagGroups as $group) {
            if ($group->getUUID() == null) {
                try {
                    $em->getConnection()->beginTransaction();
                    
                    group.setUUID(UUID.randomUUID().toString());
                    $em->persist(group);
                    $em->flush();
                    $em->getConnection()->commit();
                } catch (Exception $ex) {
                    Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
                }
            }
        }
*/
       return $this->json($tagGroups);
    }

    //    @Secured
    #[Route('/deleteTagGroup/{baseID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function deleteTagGroup(int $baseID): JsonResponse 
    {
        $em = $this->doctrine->getManager();
        assert($em instanceof EntityManager);
        
        $tagGroup = $em->find(YLGroup::class, $baseID);
        if (!$tagGroup || $tagGroup->getType() !== GroupTypes::HIGROUP_TAG) {
            return $this->json("Tag not found!", Response::HTTP_NOT_FOUND);
        }

        $projectID = $tagGroup->getProject()->getId();
        $notificationData = $this->legacyNotificationService->describeEntity($tagGroup);
                
        // TODO: Update lucene index
        // indexer.removeElement($tagGroup, $tagGroup->getProject());
        
        try {
            $this->deleteLegacyGroupRecord($baseID, $projectID);
        } catch (\Throwable $exception) {
            // TODO: Update lucene index
            // indexer.storeElement($tagGroup, $tagGroup->getProject());
            $this->recoverEntityManagerAfterDirectWrite($em);
            $this->logger->error('Failed to delete legacy tag group: '.$exception->getMessage(), [
                'groupID' => $baseID,
                'projectID' => $projectID,
                'exception' => $exception,
            ]);

            return $this->json("Error deleting tag group", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('delete-element', $projectID, $notificationData);

        return $this->json(true);
    }

    // @Secured
    #[Route('/createTagGroup/project/{projectID}/uuid/{uuid}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createTagGroup(
        int $projectID,
        ?string $uuid
    ): JsonResponse {
        if ($uuid !== null && !$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        $tagGroup = new YLGroup(GroupTypes::HIGROUP_TAG, true, $uuid);

        $em = $this->doctrine->getManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        // Check if UUID already exists in project
        if ($uuid !== null) {
            $existingCount = $em->createQuery(
                "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :project AND b.uuid = :uuid"
            )
            ->setParameter("project", $project)
            ->setParameter("uuid", $uuid)
            ->getSingleScalarResult();

            if ($existingCount > 0) {
                return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
            }
        }
        
        try {
            $em->getConnection()->beginTransaction();
            
            $tagGroup->setProject($project);
            $em->persist($tagGroup);
            $em->flush();
            $em->getConnection()->commit();

            $this->attachMetadataRecords($tagGroup);

            $em->getConnection()->beginTransaction();
            $em->persist($tagGroup);
            $em->flush();
            $em->getConnection()->commit();

            // TODO: Update lucene index
            // indexer.storeElement($tagGroup, $project);

        } catch (Exception $ex) {
            return $this->json("Error creating tag group", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $tagGroup = $em->find(YLGroup::class, $tagGroup->getId());
        
        $this->notifyUserAction('create-element', $tagGroup->getProject()->getId(), $tagGroup);
        
        return $this->json($tagGroup);
    }
    /*    
    @SuppressWarnings("unchecked")
	private List<Long> getTagIDsForBaseInternal(long baseID) throws Exception {
        List<Long> tagIDList;
        YLBase base = getBaseElementInternal(baseID); // check if base exists

        $em = $this->doctrine->getManager();
        tagIDList = $em->createQuery(
                "SELECT DISTINCT g.id FROM YLGroup g WHERE g.project=:project AND g.type=:type AND g.contents=:base")
                .setParameter("project", base.getProject())
                .setParameter("type", YLGroup.GroupTypes.HIGROUP_TAG)
                .setParameter("base", base)
                .getResultList();
        
        
        return tagIDList;

    }
*/
    //    @Secured
    #[Route('/getTagIDsForBase/{baseID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function getTagIDsForBase(int $baseID): JsonResponse 
    {
        $tagIDList = [];
        $em = $this->doctrine->getManager();
        
        try {
            $base = $this->getBaseElementInternal($baseID, $em); // check if base exists

            $tagIDList = $em->createQuery(
                "SELECT DISTINCT g.id FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :project AND g.type = :type AND :base MEMBER OF g.contents"
            )
            ->setParameter("project", $base->getProject())
            ->setParameter("type", GroupTypes::HIGROUP_TAG)
            ->setParameter("base", $base)
            ->getResult();

            return $this->json($tagIDList);

        } catch (Exception $ex) {
            return $this->json("Element not found!", Response::HTTP_BAD_REQUEST);
        }
    }

    //    @Secured
    #[Route('/getTagIDsForBaseUUID/project/{projectID}/uuid/{uuid}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getTagIDsForBaseUUID(
        int $projectID,
        string $uuid
    ): JsonResponse {
        if (!$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        try {
            $em = $this->doctrine->getManager();
            $base = $em->createQuery(
                "SELECT b FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :projectID AND b.uuid = :uuid"
            )
            ->setParameter("projectID", $projectID)
            ->setParameter("uuid", $uuid)
            ->getSingleResult();

            return $this->getTagIDsForBase($base->getId());
            
        } catch (Exception $ex) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);
        }
    }
    
    //    @Secured
    #[Route('/getTagCountForBase/{baseID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function getTagCountForBase(int $baseID):Response {
        
    	$base = null;
        $em = $this->doctrine->getManager();
    	try {
    		$base = $this->getBaseElementInternal($baseID, $em); // check if base exists
    	} catch (Exception $ex) {
            // new YendaServiceError("Element not found!")
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);
    	}
        
        $count = $em->createQuery(
                "SELECT DISTINCT COUNT (g.id) FROM App\Entity\legacy\YLGroup g WHERE g.project=:project AND g.type=:type AND :base MEMBER OF g.contents" )
                ->setParameter("project", $base->getProject())
                ->setParameter("type", GroupTypes::HIGROUP_TAG)
                ->setParameter("base", $base)
                ->getSingleScalarResult();
        
                $textResponse = new Response($count , 200);
                $textResponse->headers->set('Content-Type', 'text/plain');
                return $textResponse;
                
    }

    // @Secured
    #[Route('/getTagCountForBaseUUID/project/{projectID}/uuid/{uuid}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getTagCountForBaseUUID(
        int $projectID,
        string $uuid
    ): Response {
        if (!$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        try {
            $em = $this->doctrine->getManager();
            $base = $em->createQuery(
                "SELECT b FROM App\Entity\legacy\YLBase b 
                WHERE b.project = :projectID AND b.uuid = :uuid"
            )
            ->setParameter("projectID", $projectID)
            ->setParameter("uuid", $uuid)
            ->getSingleResult();

            return $this->getTagCountForBase($base->getId());
            
        } catch (Exception $ex) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);
        }
    }

    private function getGroupsInternal(YLProject $curProject, ObjectManager $em):Collection {        
        $groups = $em->createQuery("SELECT g FROM App\Entity\legacy\YLGroup g WHERE g.project=:project AND g.type=:type")
                ->setParameter("project", $curProject)
                ->setParameter("type", GroupTypes::HIGROUP_REGULAR)
                ->getResult();
        
        // legacy update: generate UUID for element if missing
        /*
        for (YLGroup group : groups) {
            if (group.getUUID() == null) {
                try {
                    $em->getConnection()->beginTransaction();
                    
                    group.setUUID(UUID.randomUUID().toString());
                    $em->persist(group);
                    $em->flush();
                    $em->getConnection()->commit();
                } catch (Exception $ex) {
                    Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
                }
            }
        }
        */
        if ( $groups == null ) return new ArrayCollection();

        return new ArrayCollection($groups);

    }


    //-------------------------
    // Group Methods
    //-------------------------

//    @Secured
    #[Route('/getGroups/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function getGroups(int $projectID):JsonResponse {
        
        // retrieve project
        $em = $this->doctrine->getManager();
        $project = $em->find(YLProject::class, $projectID);
        if ( $project == null ) {
            // new YendaServiceError("Project not found!")
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }
        
        $groups = new ArrayCollection();

        try {
        	$groups = $this->getGroupsInternal($project, $em);
        } catch (Exception $ex) {
            return $this->json("ERROR", 400);
//        	return Response.status(Status.BAD_REQUEST).entity(new YendaServiceError(ex.getMessage())).build();
        }
        
        return $this->json($groups);
    }
    
    //    @Secured
    #[Route('/createGroup/project/{projectID}/uuid/{uuid}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function createGroup(
        int $projectID,
        ?string $uuid
    ): JsonResponse {
        if ($uuid !== null && !$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        $group = new YLGroup(GroupTypes::HIGROUP_REGULAR, true, $uuid);

        $em = $this->doctrine->getManager();
        $project = $em->find(YLProject::class, $projectID);
        if (!$project) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        // Check if UUID already exists in project
        if ($uuid !== null) {
            $existingCount = $em->createQuery(
                "SELECT COUNT(b) FROM App\Entity\legacy\YLBase b WHERE b.project = :projectID AND b.uuid = :uuid"
            )
            ->setParameter("projectID", $projectID)
            ->setParameter("uuid", $uuid)
            ->getSingleScalarResult();

            if ($existingCount > 0) {
                return $this->json("Element with UUID already exists in project!", Response::HTTP_CONFLICT);
            }
        }

        try {
            $em->getConnection()->beginTransaction();
            $group->setProject($project);
            $em->persist($group);
            $em->flush();
            $em->getConnection()->commit();

            $this->attachMetadataRecords($group);

            $em->getConnection()->beginTransaction();
            $em->persist($group);
            $em->flush();
            $em->getConnection()->commit();

            // TODO: Update lucene index
            // indexer.storeElement($group, $group->getProject());

            // Set initial sort order
            $groupSortOrder = MetadataHelper::findPreferenceValue($project, "groupSortOrder");
            if ($groupSortOrder === null) {
                $groupSortOrder = "";
            }
            $groupSortOrder = $groupSortOrder . "," . $group->getId();
            if (str_starts_with($groupSortOrder, ",")) {
                $groupSortOrder = substr($groupSortOrder, 1);
            }

            MetadataHelper::setPreferenceValue($project, "groupSortOrder", $groupSortOrder);
            $em->getConnection()->beginTransaction();

            $preference = MetadataHelper::findPreference($project, "groupSortOrder");
            if ($preference !== null) {
                $em->persist($preference);
            }
            $em->persist($project);
            $em->flush();
            $em->getConnection()->commit();

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            $this->logger->error("Error creating group: " . $ex->getMessage());
            return $this->json("Error creating group", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $group = $em->find(YLGroup::class, $group->getId());

        $this->notifyUserAction('create-element', $group->getProject()->getId(), $group);

        return $this->json($group);
    }

    //    @Secured
    #[Route('/updateGroupSortOrder/group/{groupID}/sortorder', defaults: ['sortOrder' => ''], methods:['PATCH'])]
    #[Route('/updateGroupSortOrder/group/{groupID}/sortorder/', defaults: ['sortOrder' => ''], methods:['PATCH'])]
    #[Route('/updateGroupSortOrder/group/{groupID}/sortorder/{sortOrder}', methods:['PATCH'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'groupID')]
    public function updateGroupSortOrder(
        int $groupID,
        string $sortOrder = ''
    ): Response {
        $em = $this->doctrine->getManager();
        $group = $em->find(YLGroup::class, $groupID);
        if (!$group) {
            return $this->json("Group not found!", Response::HTTP_NOT_FOUND);
        }

        // Only allow updating sort order for regular groups
        if ($group->getType() !== GroupTypes::HIGROUP_REGULAR) {
            return $this->json("You may only specify the sort order for regular groups!", Response::HTTP_NOT_ACCEPTABLE);
        }

        // Update sort order
        $group->setSortOrder($sortOrder);
        try {
            $em->getConnection()->beginTransaction();

            $em->persist($group);
            $em->flush();
            $em->getConnection()->commit();

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            return $this->json("Error updating group sort order", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->notifyUserAction('update-element', $group->getProject()->getId(), $group);

        return new Response('', status: Response::HTTP_OK);
    }


//    @Secured
    #[Route('/deleteGroup/{groupID}', methods:['DELETE'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'groupID')]
    public function deleteGroup(int $groupID): Response 
    {
        $em = $this->doctrine->getManager();
        assert($em instanceof EntityManager);

        $group = $em->find(YLGroup::class, $groupID);
        if (!$group) {
            return $this->json("Group not found!", Response::HTTP_NOT_FOUND);
        }
        
        // can't delete import or trash group
        if ($group->getType() === GroupTypes::HIGROUP_IMPORT ||
            $group->getType() === GroupTypes::HIGROUP_TRASH) {
            return $this->json("Cannot delete import or trash group!", Response::HTTP_CONFLICT);
        }

        // TODO: Update lucene index
        // indexer.removeElement($group, $group->getProject());

        $projectID = $group->getProject()->getId();
        $notificationData = $this->legacyNotificationService->describeEntity($group);
        
        try {
            $this->deleteLegacyGroupRecord($groupID, $projectID, true);
        } catch (\Throwable $exception) {
            $this->recoverEntityManagerAfterDirectWrite($em);
            $this->logger->error('Failed to delete legacy group: '.$exception->getMessage(), [
                'groupID' => $groupID,
                'projectID' => $projectID,
                'groupType' => $group->getType()->value,
                'exception' => $exception,
            ]);

            return $this->json("Error deleting group", Response::HTTP_INTERNAL_SERVER_ERROR);
        }
        
        $this->notifyUserAction('delete-element', $projectID, $notificationData);
        
        $response = new Response('true');
        $response->headers->set('Content-Type', 'text/plain');
        return $response;
    }

//    @Secured
    #[Route('/getGroupContentQuickInfo/{groupID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'groupID')]
    public function getGroupContentQuickInfo(int $groupID):JsonResponse {
        
        $previews = new ArrayCollection();

        $em = $this->doctrine->getManager();

        $group = null;
        $group = $em->find(YLGroup::class, $groupID);
        if ( $group == null ) {
            // new YendaServiceError("Group not found!")
            return $this->json("Group not found!", Response::HTTP_NOT_FOUND);
        }
        
//        group.getContents().size();
//        $em->refresh(group);

        foreach ($group->getContents() as $content) {
            // legacy update: generate UUID for element if missing
        /*
            if (content.getUUID() == null) {
                try {
                    $em->getConnection()->beginTransaction();
                    
                    if (!(content instanceof YLView)) content.setUUID(UUID.randomUUID().toString());
                    else content.setUUID(UUID.nameUUIDFromBytes(YendaApplication.storageManager.getOriginal((YLView) content)).toString());
                    $em->persist(content);
                    $em->flush();
                    $em->getConnection()->commit();
                } catch (Exception $ex) {
                    Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
                }
            }
    */
            $info = $this->createContentQuickInfo($content);
            $previews->add($info);
        }
        return $this->json($previews);
    }


    #[Route('/getBaseQuickInfo/{baseID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
//  @Secured
    public function getBaseQuickInfo(int $baseID):JsonResponse {

        $em = $this->doctrine->getManager();

        $base = null;
        $base = $em->find(YLBase::class, $baseID);
        if ( $base == null ) 
            // new YendaServiceError("Element not found!")
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);

        // legacy update: generate UUID for element if missing
/*
        if ($base.getUUID() == null) {
            try {
                $em->getConnection()->beginTransaction();
                
                if ( !(base instanceof YLView) ) base.setUUID(UUID.randomUUID().toString());
                else base.setUUID(UUID.nameUUIDFromBytes(YendaApplication.storageManager.getOriginal((YLView)base)).toString());
                $em->persist(base);
                $em->flush();
                $em->getConnection()->commit();
            } catch (Exception $ex) {
                Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
            }
        }
*/      
        $info = $this->createContentQuickInfo($base);
        return $this->json($info);
    }

    #[Route('/getBaseQuickInfoByUUID/project/{projectID}/uuid/{uuid}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    //  @Secured
    public function getBaseQuickInfoByUUID(int $projectID, string $uuid):JsonResponse {

        if (!$this->isValidUUID($uuid)) {
            return $this->json("Invalid UUID format!", Response::HTTP_BAD_REQUEST);
        }

        $em = $this->doctrine->getManager();

        try {
            $base = $em->createQuery(
                "SELECT base FROM App\Entity\legacy\YLBase base WHERE base.project.id=:projectID AND base.uuid=:uuid"
            )
            ->setParameter("projectID", $projectID)
            ->setParameter("uuid", $uuid)
            ->getSingleResult();
        } catch (NoResultException $e) {
            return $this->json("Element not found!", status: Response::HTTP_NOT_FOUND);
        }

        $info = $this->createContentQuickInfo($base);
        return $this->json($info);
    }

    public function createContentQuickInfo(YLBase $content):YLQuickInfo {
        $info = new YLQuickInfo($content,"", "",null);

        $em = $this->doctrine->getManager();

        if (!($content instanceof YLURL) && !($content instanceof YLLightTable)) {
            // extract title
            $record = MetadataHelper::getDefaultMetadataRecord($content, $content->getProject()->getDefaultLanguage());

            // add title to quick info
			$curProject = $em->find(YLProject::class, $content->getProject()->getId());
            if ($record != null) {
                $title = $record->findValue("HIBase", "title");
                // for objects respect user wishes --> fall back to HIClassic title if no pref exists
                $fieldPref = null;
                if ($content instanceof YLObject) {
					$fieldPref = MetadataHelper::findPreference($content->getProject(), "admin.preview.objectTitleField");
/*
					// TODO refactor to upgrade project routine
					if (fieldPref == null) {
						fieldPref = new YLPreference("admin.preview.objectTitleField", "dc.title", curProject);
						try {
							$em->getConnection()->beginTransaction();
							$em->persist(fieldPref);
//							$em->persist(curProject);
							$em->flush();
							$em->getConnection()->commit();
						} catch ( RollbackException | SecurityException | IllegalStateException ex) {
							Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
						}
					} else if (fieldPref.getValue().indexOf(".") < 0) {
						fieldPref.setValue("dc.title");
						try {
							$em->getConnection()->beginTransaction();
							
							$em->persist(fieldPref);
							$em->persist(curProject);
							$em->flush();
							$em->getConnection()->commit();
						} catch ( RollbackException | SecurityException | IllegalStateException ex) {
							Logger.getLogger(YendaLegacyREST::class.getName()).log(Level.SEVERE, null, ex);
						}
                    }
*/
                    if ($fieldPref != null ) {
                        $title = $record->findValue( explode('.',$fieldPref->getValue())[0], explode('.',$fieldPref->getValue())[1]);
                    }
                    // fallback to dc.title
                    if ( $title == null ) $title = $record->findValue("dc", "title");
                    // fallback to view title of default view (if instanceof YLView and available)
                    if ( $title == null ) {
                        $titleRecord = null;
                        $object = $content;
                        if ( $object->getViews()->count() > 0 ) {
                            $defView = null;
                           if ( $object->getDefaultView() != null && $object->getDefaultView() instanceof YLView ) $defView = $object->getDefaultView();
                           if ( $defView == null && $object->getViews()->get(0) instanceof YLView ) $defView = $object->getViews()->get(0);
                           if ( $defView != null && $curProject != null ) 
                               $titleRecord = MetadataHelper::getDefaultMetadataRecord($defView, $curProject->getDefaultLanguage());
                        }
                       
                        if ( $titleRecord != null ) $title =  $titleRecord->findValue("HIBase", "title");
                    }
                }

                if ($title != null) {
                    $info->setTitle($title);
                }

                $needsPreviewText = false;
                if (($content instanceof YLInscription) || ($content instanceof YLText)) {
                    $needsPreviewText = true;
                }

                if ($content instanceof YLObject) {
                    if ($content->getDefaultView() != null) {
                        if ($content->getDefaultView() instanceof YLInscription) {
                            if ($curProject != null) {
                                $record = MetadataHelper::getDefaultMetadataRecord($content->getDefaultView(), $curProject->getDefaultLanguage());
                            } else {
                                $record = MetadataHelper::getDefaultMetadataRecord($content->getDefaultView(), $content->getProject()->getDefaultLanguage());
                            }
                            $needsPreviewText = true;
                        }
                    } else {
                        if ($content->getViews()->count() > 0) {
                            if ($content->getSortedViews()->get(0) instanceof YLInscription) {
                                if ($curProject != null) {
                                    $record = MetadataHelper::getDefaultMetadataRecord($content->getViews()->get(0), $curProject->getDefaultLanguage());
                                } else {
                                    $record = MetadataHelper::getDefaultMetadataRecord($content->getViews()->get(0), $content->getProject()->getDefaultLanguage());
                                }
                                $needsPreviewText = true;
                            }
                        }
                    }
                }

                if ($needsPreviewText) {
                    $preview = $record->findValue("HIBase", "content");
                    if ( $preview == null ) $preview = "";
                    if (strlen($preview) > 160) {
                        $preview = substr($preview, 0, 160)."...";
                    }
                    $info->setPreview($preview);
                }
            }
        } else if ($content instanceof YLURL) {
            // process external URLs directly, since they don�t have metadata
            if ($content->getTitle() != null && strlen($content->getTitle()) > 0) {
                $info->setTitle($content->getTitle());
            } else {
                $info->setTitle($content->getUrl());
            }
            $info->setPreview($content->getUrl());
        } else {
            // process light tables
            $info->setTitle($content->getTitle());
        }

        // get additional size/count info for base object if applicable
        // set parent/child ID if applicable
        if ($info->getContentType() == YL_BaseTypes::HIGroup) {
            $info->setCount($content->getContents()->count());
        }

        if ($info->getContentType() == YL_BaseTypes::HIObject) {
            $object = $content;
            $info->setCount($object->getViews()->count());

            if ($object->getViews()->count() > 0) {
                if ($object->getDefaultView() != null) {
                    $info->setRelatedID($object->getDefaultView()->getId());
                } else {
                    $info->setRelatedID($object->getSortedViews()->get(0)->getId());
                }
            }
        }

        if ($info->getContentType() == YL_BaseTypes::HIView) {
            $info->setCount($content->getLayers()->count());
            $info->setRelatedID($content->getObject()->getId());
        }

        if ($info->getContentType() == YL_BaseTypes::HIInscription) {
            $info->setRelatedID($content->getObject()->getId());
        }

        if ($info->getContentType() == YL_BaseTypes::HILayer) {
            if ($content instanceof YLLayer && $content->hasView()) {
                $info->setRelatedID($content->getView()->getId());
            }
        }

        return $info;
    }

    //    @Secured
    #[Route('/moveToGroup/{baseID}/from/{fromGroupID}/to/{toGroupID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'fromGroupID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'toGroupID')]
    public function moveToGroup(
        int $baseID,
        int $fromGroupID, 
        int $toGroupID
    ): JsonResponse {
        $em = $this->doctrine->getManager();
        
        $base = $em->find(YLBase::class, $baseID);
        if (!$base) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND); 
        }

        // Get import and trash groups
        try {
            $importGroup = $em->createQuery(
                "SELECT g FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :projectID AND g.type = :type"
            )
            ->setParameter("projectID", $base->getProject()->getId())
            ->setParameter("type", GroupTypes::HIGROUP_IMPORT)
            ->getSingleResult();

            $trashGroup = $em->createQuery(
                "SELECT g FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :projectID AND g.type = :type"
            )
            ->setParameter("projectID", $base->getProject()->getId())
            ->setParameter("type", GroupTypes::HIGROUP_TRASH)
            ->getSingleResult();

        } catch (NoResultException $ex) {
            return $this->json(
                "Mandatory project groups not found!", 
                Response::HTTP_INTERNAL_SERVER_ERROR
            );
        }

        // Can't move to import or trash group
        if ($toGroupID === $importGroup->getId() || $toGroupID === $trashGroup->getId()) {
            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // Check if groups and elements exist and belong to current project
        try {
            $fromGroup = $em->find(YLGroup::class, $fromGroupID);
            if (!$fromGroup || $fromGroup->getProject()->getId() !== $base->getProject()->getId()) {
                return $this->json(false, Response::HTTP_CONFLICT);
            }

            $toGroup = $em->find(YLGroup::class, $toGroupID);
            if (!$toGroup || $toGroup->getProject()->getId() !== $base->getProject()->getId()) {
                return $this->json(false, Response::HTTP_CONFLICT);
            }

            if (
                $toGroup->getType() === GroupTypes::HIGROUP_TAG
                && $base instanceof YLGroup
                && $base->getType() === GroupTypes::HIGROUP_TAG
            ) {
                return $this->json(false, Response::HTTP_CONFLICT);
            }

        } catch (Exception $e) {
            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // Refresh contents
        $fromGroup->getContents()->count();
        $em->refresh($fromGroup);
        $toGroup->getContents()->count();
        $em->refresh($toGroup);

        if (!$fromGroup->getContents()->contains($base)) {
            return $this->json(false, Response::HTTP_CONFLICT); 
        }

        $em->getConnection()->beginTransaction();
        try {
            $fromGroup->removeContent($base);
            if (!$toGroup->getContents()->contains($base)) {
                $toGroup->addContent($base);
            }

            if ($fromGroup->getId() !== $importGroup->getId()) {
				$this->removeFromGroupInternal($base->getId(), $fromGroup->getId(), false);
                $em->persist($base);
            }

            $fromGroup->touchTimestamp();
            $em->persist($fromGroup);
            
            $toGroup->touchTimestamp(); 
            $em->persist($toGroup);
            
            $em->flush();
            $em->getConnection()->commit();

            $this->notifyUserAction('remove-group', $fromGroup->getProject()->getId(), $fromGroup);
            $this->notifyUserAction('add-group', $toGroup->getProject()->getId(), $toGroup);

            return $this->json(true);

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            return $this->json(false, Response::HTTP_CONFLICT);
        }
    }

    // @Secured
    #[Route('/copyToGroup/{baseID}/to/{groupID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'groupID')]
    public function copyToGroup(
        int $baseID,
        int $groupID
    ): JsonResponse {
        $em = $this->doctrine->getManager();

        // Check parameters
        $group = $em->find(YLGroup::class, $groupID);
        if (!$group) {
            return $this->json("Group not found!", Response::HTTP_NOT_FOUND);
        }

        $base = $em->find(YLBase::class, $baseID);
        if (!$base) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND); 
        }

        // Get import and trash groups
        try {
            $importGroup = $em->createQuery(
                "SELECT g FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :project AND g.type = :type"
            )
            ->setParameter("project", $base->getProject())
            ->setParameter("type", GroupTypes::HIGROUP_IMPORT)
            ->getSingleResult();
            
            $trashGroup = $em->createQuery(
                "SELECT g FROM App\Entity\legacy\YLGroup g 
                WHERE g.project = :project AND g.type = :type"
            )
            ->setParameter("project", $base->getProject())
            ->setParameter("type", GroupTypes::HIGROUP_TRASH)
            ->getSingleResult();

        } catch (NoResultException $e) {
            return $this->json("Could not find required project groups", Response::HTTP_INTERNAL_SERVER_ERROR);
        }

        // Check permissions (does group belong to current project?)
        if ($group->getProject()->getId() !== $base->getProject()->getId()) {
            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // The Tag Explorer intentionally supports regular groups and layers as
        // linked content, but never permits tags to contain other tags.
        if (
            $group->getType() === GroupTypes::HIGROUP_TAG
            && $base instanceof YLGroup
            && $base->getType() === GroupTypes::HIGROUP_TAG
        ) {
            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // User can't copy objects to the import or trash group
        if ($group->getId() === $importGroup->getId() || $group->getId() === $trashGroup->getId()) {
            return $this->json(false);
        }

        // Add content to target group
        $result = $this->addToGroup($base, $group);
        if (!$result) {
            $this->logger->warning('Legacy copyToGroup failed.', [
                'baseID' => $baseID,
                'groupID' => $groupID,
                'projectID' => $base->getProject()->getId(),
            ]);
            return $this->json(false);
        }

        $this->notifyUserAction('add-group', $group->getProject()->getId(), $group);

        return $this->json(true);
    }
    
    // @Secured
    #[Route('/moveToTrash/{baseID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function moveToTrash(int $baseID): JsonResponse {
        $em = $this->doctrine->getManager();
        $base = $em->find(YLBase::class, $baseID);
        
        if (!$base) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);
        }

        $project = $base->getProject();
        $importGroup = $this->findProjectGroupByType($project, GroupTypes::HIGROUP_IMPORT);
        $trashGroup = $this->findProjectGroupByType($project, GroupTypes::HIGROUP_TRASH);

        // Legacy projects normally always have both system groups. Treat a
        // damaged project graph as a conflict before changing any membership,
        // instead of dereferencing null after part of the cascade has committed.
        if (!$importGroup instanceof YLGroup || !$trashGroup instanceof YLGroup) {
            $this->logger->error('Legacy moveToTrash requires unique import and trash groups.', [
                'baseID' => $baseID,
                'projectID' => $project->getId(),
                'hasImportGroup' => $importGroup instanceof YLGroup,
                'hasTrashGroup' => $trashGroup instanceof YLGroup,
            ]);

            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // Don't put groups or layers into the trash
        if ($base instanceof YLGroup || $base instanceof YLLayer) {
            return $this->json(false);
        }

        // Object contents live in the trash through an otherwise empty wrapper
        // object. Recognise both representations so repeated requests remain
        // idempotent and cannot create chains of wrapper objects.
        if (
            $trashGroup->contains($base)
            || ($base instanceof YLObjectContent && $trashGroup->contains($base->getObject()))
        ) {
            return $this->json(false);
        }

        // Capture the user-facing identity and original parent before a view
        // or inscription is re-parented into its legacy trash wrapper.
        $notificationData = $this->legacyNotificationService->describeEntity($base);

        $affectedBases = [$base->getId() => $base];
        if ($base instanceof YLObject) {
            foreach ($base->getViews() as $objectContent) {
                $affectedBases[$objectContent->getId()] = $objectContent;
                if ($objectContent instanceof YLView) {
                    foreach ($objectContent->getLayers() as $layer) {
                        $affectedBases[$layer->getId()] = $layer;
                    }
                }
            }
        } elseif ($base instanceof YLView) {
            foreach ($base->getLayers() as $layer) {
                $affectedBases[$layer->getId()] = $layer;
            }
        }

        $connection = $em->getConnection();
        try {
            $connection->beginTransaction();

            // The direct element leaves the import group; every affected
            // object-content descendant leaves regular groups and tags. This
            // mirrors the Java cascade while keeping group sort indexes valid.
            if ($importGroup->contains($base)) {
                $importGroup->removeContent($base);
                $importGroup->touchTimestamp();
            }

            foreach ($affectedBases as $affectedBase) {
                $groups = $em->createQuery(
                    'SELECT g FROM App\Entity\legacy\YLGroup g '
                    .'WHERE g.project = :project AND :base MEMBER OF g.contents'
                )
                    ->setParameter('project', $project)
                    ->setParameter('base', $affectedBase)
                    ->getResult();

                foreach ($groups as $group) {
                    if (
                        !$group instanceof YLGroup
                        || !in_array($group->getType(), [GroupTypes::HIGROUP_REGULAR, GroupTypes::HIGROUP_TAG], true)
                    ) {
                        continue;
                    }
                    if ($group->removeContent($affectedBase)) {
                        $group->touchTimestamp();
                    }
                }

                if ($this->projectStartsWithBase($project, $affectedBase)) {
                    $this->clearProjectStartObject($project);
                    $em->persist($project);
                }

                $linkedLayers = $em->createQuery(
                    'SELECT l FROM App\Entity\legacy\YLLayer l WHERE l.link = :base'
                )
                    ->setParameter('base', $affectedBase)
                    ->getResult();
                foreach ($linkedLayers as $linkedLayer) {
                    if (!$linkedLayer instanceof YLLayer) {
                        continue;
                    }
                    $linkedLayer->setLink(null);
                    $linkedLayer->touchTimestamp();
                    $em->persist($linkedLayer);
                }
            }

            $trashEntry = $base;
            if ($base instanceof YLObjectContent) {
                $sourceObject = $base->getObject();
                $sourceObject->removeView($base);
                $sourceObject->touchTimestamp();
                $em->persist($sourceObject);

                // A standalone view or inscription is represented in the
                // legacy data model by a new object wrapper in the trash.
                $trashEntry = new YLObject();
                $trashEntry->setProject($project);
                $em->persist($trashEntry);
                $em->flush();
                $this->attachMetadataRecords($trashEntry);

                $base->setObject($trashEntry);
                $trashEntry->addView($base);
                $em->persist($base);
                $em->persist($trashEntry);
            }

            if (!$trashGroup->addContent($trashEntry)) {
                throw new \RuntimeException('Trash group rejected the element.');
            }
            $trashGroup->touchTimestamp();

            $em->persist($importGroup);
            $em->persist($trashGroup);
            $em->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            $this->logger->error('Legacy moveToTrash transaction failed.', [
                'baseID' => $baseID,
                'projectID' => $project->getId(),
                'exception' => $exception,
            ]);

            // A failed flush closes Doctrine's EntityManager. Reset it so the
            // next request is not poisoned by this recoverable operation.
            if ($em instanceof EntityManager && !$em->isOpen()) {
                $this->doctrine->resetManager();
            } else {
                $em->clear();
            }

            return $this->json(false, Response::HTTP_CONFLICT);
        }

        // Realtime peers must never observe a move that subsequently rolls
        // back, so the legacy notification is intentionally post-commit.
        $this->notifyUserAction('add-trash', $project->getId(), $notificationData);

        return $this->json(true);
    }

    private function removeFromGroupInternal(
        int $baseID, 
        int $groupID, 
        bool $force
    ): bool {

        $em = $this->doctrine->getManager();
        
        $group = $em->find(YLGroup::class, $groupID);
        $base = $em->find(YLBase::class, $baseID);

        if (!$group || !$base) {
            throw new Exception("Object not found!");
        }

        // Cannot remove elements from import or trash group
        if (!$force && 
            $group->getType() !== GroupTypes::HIGROUP_REGULAR && 
            $group->getType() !== GroupTypes::HIGROUP_TAG) {
            return false;
        }

        // try to remove element
        if ($this->removeBaseFromGroup($base, $group) == false) {
            return false;
        }
        // check if element is in another group, if not add to import group
        if (!($base instanceof YLGroup) && $this->countGroups($base) < 1 && !$force) {
            $this->addToImportGroup($base);
        }
        return true;
    }

    #[Route('/removeFromGroup/{baseID}/group/{groupID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'groupID')]
    public function removeFromGroup(int $baseID, int $groupID): Response
    {
        $this->sanityCheck();

        $em = $this->getEntityManager();
        $group = $em->find(YLGroup::class, $groupID);
        $base = $em->find(YLBase::class, $baseID);

        if (!$group instanceof YLGroup) {
            return new Response('Group not found!', Response::HTTP_NOT_FOUND, ['Content-Type' => 'text/plain']);
        }

        if (!$base instanceof YLBase) {
            return new Response('Element not found!', Response::HTTP_NOT_FOUND, ['Content-Type' => 'text/plain']);
        }

        if ($group->getProject()->getId() !== $base->getProject()->getId()) {
            return new Response('Group does not belong to project!', Response::HTTP_NOT_ACCEPTABLE, ['Content-Type' => 'text/plain']);
        }

        if (
            $group->getType() !== GroupTypes::HIGROUP_REGULAR
            && $group->getType() !== GroupTypes::HIGROUP_TAG
        ) {
            return $this->textBooleanResponse(false, Response::HTTP_CONFLICT);
        }

        try {
            if (!$this->removeFromGroupInternal($base->getId(), $group->getId(), false)) {
                return $this->textBooleanResponse(false);
            }
        } catch (Exception $exception) {
            $this->logger->error('Failed to remove element from legacy group.', ['exception' => $exception]);
        }

        if (!($base instanceof YLGroup) && $this->countGroups($base) < 1) {
            $this->addToImportGroup($base);
        }

        // Receivers need the affected container to refresh the right content
        // list. The Java service labelled this event "remove-group" but sent
        // the removed element, which made targeted synchronization impossible.
        $this->notifyUserAction('remove-group', $base->getProject()->getId(), $group);

        return $this->textBooleanResponse(true);
    }

    private function countGroups(YLBase $base): int {
        $em = $this->doctrine->getManager();
        
        $size = (int) $em->createQuery(
            "SELECT COUNT(g) FROM App\Entity\legacy\YLGroup g 
             WHERE :base MEMBER OF g.contents AND g.type = :type"
        )
        ->setParameter("base", $base)
        ->setParameter("type", GroupTypes::HIGROUP_REGULAR)
        ->getSingleScalarResult();

        return $size;
    }
/*
    private  List<YLGroup> findGroups(EntityManager em, YLBase base) {
        List<YLGroup> groups = new ArrayList<YLGroup>();

        YLProject curProject = $em->find(YLProject::class, base.getProject().getId());
        base = $em->find(YLBase::class, base.getId());

        List<YLGroup> projectGroups = getGroupsInternal(curProject);

        for (YLGroup group : projectGroups) {
            group = $em->find(YLGroup::class, group.getId());
            if (group.contains(base)) {
                groups.add(group);
            }
        }

        return groups;
    }
*/
private function addToImportGroup(YLBase $base): bool {
    if (($base instanceof YLLayer)
            || ($base instanceof YLView)
            || ($base instanceof YLInscription)) {
        return false;
    }
    
    $em = $this->doctrine->getManager();
    $importGroup = null;
    try {
        $importGroup = $em->createQuery("SELECT g FROM App\Entity\legacy\YLGroup g WHERE g.project = :project AND g.type = :type")
            ->setParameter("project", $base->getProject())
            ->setParameter("type", GroupTypes::HIGROUP_IMPORT)
            ->getSingleResult();
    } catch (NoResultException $ex) {
        // can't happen
        return false;
    }
    return $this->addToGroup($base, $importGroup);
}
private function addToGroup(YLBase $base, YLGroup $group): bool {
    $em = $this->doctrine->getManager();
    
    // Sync objects with entity manager
    $group = $em->find(YLGroup::class, $group->getId());
    
    try {
        $importGroup = $em->createQuery(
            "SELECT g FROM App\Entity\legacy\YLGroup g 
            WHERE g.project = :project AND g.type = :type"
        )
        ->setParameter("project", $base->getProject())
        ->setParameter("type", GroupTypes::HIGROUP_IMPORT)
        ->getSingleResult();
    } catch (NoResultException $ex) {
        // Can't happen
        return false;
    }

    try {
        $trashGroup = $em->createQuery(
            "SELECT g FROM App\Entity\legacy\YLGroup g 
            WHERE g.project = :project AND g.type = :type"
        )
        ->setParameter("project", $base->getProject())
        ->setParameter("type", GroupTypes::HIGROUP_TRASH)
        ->getSingleResult();
    } catch (NoResultException $ex) {
        // Can't happen
        return false;
    }

    $base = $em->find(YLBase::class, $base->getId());

    // Can't add a group to itself
    if ($base instanceof YLGroup && $base->getId() === $group->getId()) {
        return false;
    }

    // Refresh group contents
    $group->getContents()->count();
    $em->refresh($group);

    // Don't add an object that's already in the group
    if ($group->getContents()->contains($base)) {
        return true;
    }

    try {
        // Add content to target group
        $group->addContent($base);
        
        $em->getConnection()->beginTransaction();
        $group->touchTimestamp();
        $em->persist($group);
        $em->flush();
        $em->getConnection()->commit();

        // Remove content from import group
        if ($group->getId() !== $importGroup->getId() && 
            $group->getType() !== GroupTypes::HIGROUP_TAG) {
            if (!($base instanceof YLGroup)) {
                $this->removeFromGroupInternal($base->getId(), $importGroup->getId(), true);
            }
        }

        // Remove content from trash
        if ($group->getId() !== $trashGroup->getId()) {
            $this->removeFromGroupInternal($base->getId(), $trashGroup->getId(), true);
        }

        return true;

    } catch (Exception $e) {
        if ($em->getConnection()->isTransactionActive()) {
            $em->getConnection()->rollBack();
        }
        $this->logger->error('Legacy addToGroup failed.', [
            'baseID' => $base->getId(),
            'groupID' => $group->getId(),
            'projectID' => $base->getProject()->getId(),
            'exception' => $e,
        ]);
        return false;
    }
}

private function removeBaseFromGroup(YLBase $base, YLGroup $group): bool {
    $em = $this->doctrine->getManager();
    
    $base = $em->find(YLBase::class, $base->getId());
    $group = $em->find(YLGroup::class, $group->getId());

    // refresh group contents
    $group->getContents()->count();
    $em->refresh($group);

    if ($group->getContents()->contains($base)) {
        $group->removeContent($base);
        try {
            $em->getConnection()->beginTransaction();
            
            $group->touchTimestamp();
            $em->persist($group);
            $em->flush();
            $em->getConnection()->commit();

        } catch (Exception $ex) {
            if ($em->getConnection()->isTransactionActive()) {
                $em->getConnection()->rollBack();
            }
            return false;
        }
    } else {
        return false;
    }

    return true;
}
    private function removeLinks(YLBase $base): void {
        $em = $this->doctrine->getManager();
        $base = $em->find(YLBase::class, $base->getId());
        if (!$base) return;
        
        $curProject = $base->getProject();
        
        // Remove all tags
        try {
            $tagIDList = $em->createQuery(
                "SELECT g.id FROM App\Entity\legacy\YLGroup g 
                 WHERE g.project = :project AND g.type = :type AND :base MEMBER OF g.contents"
            )
            ->setParameter("project", $curProject)
            ->setParameter("type", GroupTypes::HIGROUP_TAG)
            ->setParameter("base", $base)
            ->getResult();
            
            if (!empty($tagIDList)) {
                $em->getConnection()->beginTransaction();
                
                foreach ($tagIDList as $tagData) {
                    $tag = $em->find(YLGroup::class, $tagData['id']);
                    if ($tag && $tag->getContents()->contains($base)) {
                        $tag->getContents()->removeElement($base);
                        $em->persist($tag);
                    }
                }
                
                $em->flush();
                $em->getConnection()->commit();
            }
            $base = $em->find(YLBase::class, $base->getId());
        } catch (Exception $ex) {
            if ($em->getConnection()->isTransactionActive()) {
                $em->getConnection()->rollBack();
            }
        }

        // Check if element is start element of project
        if ($curProject->getStartObject() && 
            $curProject->getStartObject()->getId() === $base->getId()) {
            try {
                $em->getConnection()->beginTransaction();

                $this->clearProjectStartObject($curProject);

                $em->persist($curProject);
                $em->flush();
                $em->getConnection()->commit();
                $base = $em->find(YLBase::class, $base->getId());
            } catch (Exception $ex) {
                if ($em->getConnection()->isTransactionActive()) {
                    $em->getConnection()->rollBack();
                }
            }
        }

        // Remove layer links
        try {
            $layers = $em->createQuery(
                "SELECT l FROM App\Entity\legacy\YLLayer l WHERE l.link = :base"
            )
            ->setParameter("base", $base)
            ->getResult();

            foreach ($layers as $layer) {
                $layer->setLink(null);
                $layer->touchTimestamp();
                $em->persist($layer);
            }
            
            if (!empty($layers)) {
                $em->getConnection()->beginTransaction();
                $em->flush();
                $em->getConnection()->commit();
            }
        } catch (Exception $ex) {
            if ($em->getConnection()->isTransactionActive()) {
                $em->getConnection()->rollBack();
            }
        }
    }

    //-------------------------
    // Search Methods
    //-------------------------
    // DEBUG

    //  @Secured
    #[Route('/simpleSearch/project/{projectID}/text/{text}/language/{language}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function simpleSearch(
        int $projectID, 
        string $text,
        string $language
    ): JsonResponse {
        $em = $this->doctrine->getManager();
        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        $query = trim($text);
        if ($query === '') {
            return $this->json([]);
        }

        $results = $this->collectSearchResults(
            $curProject,
            fn (YLBase $base): bool => $this->matchesSimpleSearch($base, $query, $language)
        );

        return $this->json($results);
    }

    // @Secured
    // Exact Java alias: its {text} placeholder is unused; fields/contents remain query parameters and share the same validation path.
    #[Route('/fieldSearch/project/{projectID}/fields/{text}/language/{language}', methods:['GET'])]
    #[Route('/fieldSearch/project/{projectID}/language/{language}', methods:['GET', 'POST'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function fieldSearch(
        int $projectID,
        string $language,
        Request $request
    ): JsonResponse {
        $em = $this->doctrine->getManager();
        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        $payload = null;
        if ($request->isMethod('GET')) {
            $payload = [
                'fields' => $request->query->all('fields'),
                'contents' => $request->query->all('contents'),
            ];
        } else {
            $payload = json_decode($request->getContent(), true);
        }

        if (!is_array($payload)) {
            return $this->json(
                "Invalid or missing parameters for fields and/or contents!",
                Response::HTTP_BAD_REQUEST
            );
        }

        $fields = $this->normalizeRequestStringList($payload['fields'] ?? []);
        $contents = $this->normalizeRequestStringList($payload['contents'] ?? []);
        if (!$fields || !$contents || count($fields) !== count($contents)) {
            return $this->json(
                "Invalid or missing parameters for fields and/or contents!",
                Response::HTTP_BAD_REQUEST
            );
        }

        $criteria = [];
        for ($index = 0; $index < count($fields); $index++) {
            $field = trim($fields[$index]);
            $content = trim($contents[$index]);
            if ($field === '' || $content === '') {
                continue;
            }
            $criteria[] = [$field, $content];
        }

        if (count($criteria) === 0) {
            return $this->json([]);
        }

        $results = $this->collectSearchResults(
            $curProject,
            fn (YLBase $base): bool => $this->matchesFieldSearch($base, $criteria, $language)
        );

        return $this->json($results);
    }

    private function collectSearchResults(YLProject $project, callable $matcher): array
    {
        $em = $this->doctrine->getManager();
        $resultsById = [];
        foreach ($this->getSearchableBaseClasses() as $className) {
            $bases = $em->getRepository($className)->findBy(['project' => $project]);
            foreach ($bases as $base) {
                if (!$base instanceof YLBase) {
                    continue;
                }

                try {
                    if (!$matcher($base)) {
                        continue;
                    }

                    $resultsById[$base->getId()] = $this->createContentQuickInfo($base);
                } catch (\Throwable $exception) {
                    $this->logger->warning('Skipping malformed legacy search candidate.', [
                        'class' => $className,
                        'baseID' => $base->getId(),
                        'exception' => $exception,
                    ]);
                }
            }
        }

        uasort($resultsById, function (YLQuickInfo $left, YLQuickInfo $right): int {
            $titleCompare = strcmp(
                $this->normalizeSearchText($left->getTitle()),
                $this->normalizeSearchText($right->getTitle())
            );
            if ($titleCompare !== 0) {
                return $titleCompare;
            }

            return $left->getBaseID() <=> $right->getBaseID();
        });

        return array_values($resultsById);
    }

    private function getSearchableBaseClasses(): array
    {
        return [
            YLGroup::class,
            YLObject::class,
            YLView::class,
            YLInscription::class,
            YLLayer::class,
            YLText::class,
            YLURL::class,
            YLLightTable::class,
        ];
    }

    private function matchesSimpleSearch(YLBase $base, string $query, string $language): bool
    {
        $needle = $this->normalizeSearchText($query);
        if ($needle === '') {
            return false;
        }

        if ($this->matchesSearchValue((string) $base->getId(), $needle)) {
            return true;
        }
        if ($this->matchesSearchValue($base->getUUID(), $needle)) {
            return true;
        }

        foreach ($this->getDirectSearchValues($base) as $value) {
            if ($this->matchesSearchValue($value, $needle)) {
                return true;
            }
        }

        foreach ($this->getSearchMetadataValues($base, $language) as $value) {
            if ($this->matchesSearchValue($value, $needle)) {
                return true;
            }
        }

        $info = $this->createContentQuickInfo($base);
        return $this->matchesSearchValue($info->getTitle(), $needle)
            || $this->matchesSearchValue($info->getPreview(), $needle);
    }

    private function matchesFieldSearch(YLBase $base, array $criteria, string $language): bool
    {
        foreach ($criteria as $criterion) {
            if (!is_array($criterion) || count($criterion) !== 2) {
                continue;
            }

            [$field, $content] = $criterion;
            if (!$this->matchesFieldSearchCriterion($base, (string) $field, (string) $content, $language)) {
                return false;
            }
        }

        return true;
    }

    private function matchesFieldSearchCriterion(YLBase $base, string $field, string $content, string $language): bool
    {
        $needle = $this->normalizeSearchText($content);
        if ($needle === '') {
            return true;
        }

        if (strcasecmp($field, 'id') === 0) {
            return $this->matchesSearchValue((string) $base->getId(), $needle)
                || $this->matchesSearchValue($base->getUUID(), $needle);
        }

        foreach ($this->getDirectSearchFieldValues($base, $field) as $value) {
            if ($this->matchesSearchValue($value, $needle)) {
                return true;
            }
        }

        if (!str_contains($field, '.')) {
            return false;
        }

        [$template, $key] = explode('.', $field, 2);
        foreach ($this->getSearchMetadataRecords($base, $language) as $record) {
            if ($this->matchesSearchValue(MetadataHelper::findValue($template, $key, $record), $needle)) {
                return true;
            }
        }

        return false;
    }

    /**
     * The legacy index stores URL and light-table fields directly instead of as Flex metadata.
     * URL titles are included as the intended SearchView contract, even though the Java indexer
     * accidentally omitted that one field while advertising URL support for title searches.
     *
     * @return list<string>
     */
    private function getDirectSearchValues(YLBase $base): array
    {
        if ($base instanceof YLURL) {
            return [$base->getTitle(), $base->getUrl(), $base->getLastAccess()];
        }

        if ($base instanceof YLLightTable) {
            return [$base->getTitle(), $base->getXml()];
        }

        return [];
    }

    #[Required]
    public function setLegacyResearchSearchIndex(LegacyResearchSearchIndex $legacyResearchSearchIndex): void
    {
        $this->legacyResearchSearchIndex = $legacyResearchSearchIndex;
    }

    /**
     * @return list<string>
     */
    private function getDirectSearchFieldValues(YLBase $base, string $field): array
    {
        $normalizedField = mb_strtolower(trim($field));
        $isTitleField = in_array($normalizedField, ['title', 'hibase.title', 'ylbase.title'], true);

        if ($base instanceof YLURL) {
            if ($isTitleField) {
                return [$base->getTitle()];
            }
            if (in_array($normalizedField, ['url', 'hibase.url', 'ylbase.url'], true)) {
                return [$base->getUrl()];
            }
            if (in_array($normalizedField, ['lastaccess', 'hibase.lastaccess', 'ylbase.lastaccess'], true)) {
                return [$base->getLastAccess()];
            }
        }

        if ($base instanceof YLLightTable) {
            if ($isTitleField) {
                return [$base->getTitle()];
            }
            if (in_array($normalizedField, ['lastaccess', 'xml', 'hibase.xml', 'ylbase.xml'], true)) {
                return [$base->getXml()];
            }
        }

        return [];
    }

    private function getSearchMetadataRecords(YLBase $base, string $language): array
    {
        $records = MetadataHelper::resolveMetadataRecords($base)->toArray();
        $normalizedLanguage = trim($language);

        return array_values(array_filter($records, static function (mixed $record) use ($normalizedLanguage): bool {
            if (!$record instanceof YLFlexMetadataRecord) {
                return false;
            }
            if ($normalizedLanguage === '' || strcasecmp($normalizedLanguage, 'all') === 0) {
                return true;
            }

            return strcmp($record->getLanguage(), $normalizedLanguage) === 0;
        }));
    }

    private function getSearchMetadataValues(YLBase $base, string $language): array
    {
        $values = [];

        foreach ($this->getSearchMetadataRecords($base, $language) as $record) {
            foreach ($record->getContents() as $entry) {
                if (!$entry instanceof YLKeyValue) {
                    continue;
                }
                $values[] = $entry->getValue();
            }
        }

        return $values;
    }

    private function matchesSearchValue(?string $value, string $needle): bool
    {
        if ($needle === '') {
            return false;
        }

        return str_contains($this->normalizeSearchText($value), $needle);
    }

    private function normalizeSearchText(?string $value): string
    {
        if (!is_string($value)) {
            return '';
        }

        $normalized = str_replace('{#}', ' ', $value);
        $normalized = html_entity_decode(strip_tags($normalized), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $normalized = preg_replace('/\s+/u', ' ', $normalized);
        if (!is_string($normalized)) {
            return '';
        }

        return mb_strtolower(trim($normalized));
    }

    /**
     * Modern, bounded research search used by the browser client. The two Java
     * search routes above intentionally remain unchanged compatibility facades.
     */
    #[Route('/researchSearch/project/{projectID}', methods:['POST'])]
    #[ProjectAccessRequired(YL_Roles::GUEST)]
    public function researchSearch(int $projectID, Request $request): JsonResponse
    {
        if (!$this->legacyResearchSearchIndex instanceof LegacyResearchSearchIndex) {
            return $this->json('Research search is unavailable.', Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (strlen($request->getContent()) > 32_768) {
            return $this->json('Search request is too large.', Response::HTTP_REQUEST_ENTITY_TOO_LARGE);
        }

        try {
            $criteria = json_decode($request->getContent(), true, 64, JSON_THROW_ON_ERROR);
            if (!is_array($criteria) || array_is_list($criteria)) {
                throw new \InvalidArgumentException('Search request must be a JSON object.');
            }
            $search = $this->legacyResearchSearchIndex->search($projectID, $criteria);
        } catch (\JsonException | \InvalidArgumentException $exception) {
            return $this->json($exception->getMessage(), Response::HTTP_BAD_REQUEST);
        } catch (\OutOfBoundsException) {
            return $this->json('Project not found!', Response::HTTP_NOT_FOUND);
        } catch (\Throwable $exception) {
            $this->logger->error('Research search failed.', [
                'projectId' => $projectID,
                'exception' => $exception,
            ]);

            return $this->json('Research search is temporarily unavailable.', Response::HTTP_SERVICE_UNAVAILABLE);
        }

        $results = [];
        $em = $this->doctrine->getManager();
        foreach ($search['resultIDs'] as $baseID) {
            try {
                $base = $em->find(YLBase::class, $baseID);
                if (!$base instanceof YLBase || $base->getProject()->getId() !== $projectID) {
                    continue;
                }
                $info = $this->createContentQuickInfo($base);
                $results[] = [
                    'baseID' => $info->getBaseID(),
                    'type' => $info->getContentType()?->value,
                    'title' => $info->getTitle(),
                    'preview' => $info->getPreview(),
                    'relatedID' => $info->getRelatedID(),
                    'count' => $info->getCount(),
                    'uuid' => $info->getUUID(),
                    'match' => $search['matches'][(string) $baseID] ?? null,
                ];
            } catch (\Throwable $exception) {
                $this->logger->warning('Skipping malformed indexed search result.', [
                    'projectId' => $projectID,
                    'baseId' => $baseID,
                    'exception' => $exception,
                ]);
            }
        }
        unset($search['resultIDs'], $search['matches']);
        $search['results'] = $results;

        $response = $this->json($search);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');

        return $response;
    }

    // Java-compatible maintenance endpoint, now backed by the same disposable index.
    #[Route('/rebuildSearchIndex/project/{projectID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::USER)]
    public function rebuildSearchIndex(int $projectID): JsonResponse
    {
        $em = $this->doctrine->getManager();
        $curProject = $em->find(YLProject::class, $projectID);
        if (!$curProject) {
            return $this->json("Project not found!", Response::HTTP_NOT_FOUND);
        }

        if (!$this->legacyResearchSearchIndex instanceof LegacyResearchSearchIndex) {
            return $this->json('Search index is unavailable.', Response::HTTP_SERVICE_UNAVAILABLE);
        }

        try {
            $this->legacyResearchSearchIndex->rebuild($projectID);
        } catch (\Throwable $exception) {
            $this->logger->error('Could not rebuild the legacy-compatible search index.', [
                'projectId' => $projectID,
                'exception' => $exception,
            ]);

            return $this->json('Search index rebuild failed.', Response::HTTP_SERVICE_UNAVAILABLE);
        }

        // Preserve the Java service's null JSON response contract.
        return $this->json(null, Response::HTTP_OK);
    }
    //-------------------------
    // Metadata Methods
    //-------------------------

    //    @Secured
    #[Route('/createFlexMetadataRecord/{baseID}/language/{language}', methods:['POST'])] 
    #[ProjectAccessRequired(YL_Roles::USER, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function createFlexMetadataRecord(
        int $baseID,
        string $language
    ): JsonResponse {
        if (empty($language)) {
            return $this->json("Language parameter required", Response::HTTP_NOT_ACCEPTABLE);
        }

        $em = $this->doctrine->getManager();
        $base = $em->find(YLBase::class, $baseID);
        
        if (!$base) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);
        }

        // Check if language exists in project
        $langFound = false;
        foreach ($base->getProject()->getLanguages() as $lang) {
            if ($lang->getLanguageId() === $language) {
                $langFound = true;
                break;
            }
        }

        if (!$langFound) {
            return $this->json("Desired language not in project languages!", Response::HTTP_NOT_FOUND);
        }

        try {
            $em->getConnection()->beginTransaction();
            $rec = $this->createFlexMetadataRecordInternal($base, $language, $base->getProject());
            $em->getConnection()->commit();

            $this->notifyUserAction('update-element', $base->getProject()->getId(), $base);

            return $this->json($rec);

        } catch (Exception $ex) {
            $em->getConnection()->rollBack();
            return $this->json("Error creating metadata record", Response::HTTP_INTERNAL_SERVER_ERROR);
        }
    }    

    // internal method
    private function createFlexMetadataRecordInternal(
        YLBase $base, 
        string $language,
        YLProject $project
    ): ?YLFlexMetadataRecord {

        // URLs and Light Tables don't have multilingual metadata
        if ($base instanceof YLURL || $base instanceof YLLightTable) {
            return null;
        }

        $records = MetadataHelper::resolveMetadataRecords($base);

        // Check if record already exists
        foreach ($records as $rec) {
            if ($rec->getLanguage() === $language) {
                return $rec;
            }
        }

        // Create new record
        $record = new YLFlexMetadataRecord($language, $base);

        if ($base instanceof YLGroup || $base instanceof YLLayer) {
            $record->addEntry(new YLKeyValue("HIBase.title", ""));
            $record->addEntry(new YLKeyValue("HIBase.comment", "")); 

        } else if ($base instanceof YLInscription || 
                $base instanceof YLLightTable ||
                $base instanceof YLText) {
            $record->addEntry(new YLKeyValue("HIBase.title", ""));
            $record->addEntry(new YLKeyValue("HIBase.content", ""));

        } else if ($base instanceof YLView) {
            $record->addEntry(new YLKeyValue("HIBase.title", ""));
            $record->addEntry(new YLKeyValue("HIBase.source", ""));
            $record->addEntry(new YLKeyValue("HIBase.comment", ""));

        } else if ($base instanceof YLObject) {
            foreach ($project->getTemplates() as $template) {
                if ($template->getNamespacePrefix() !== "HIBase") {
                    foreach ($template->getEntries() as $set) {
                        $record->addEntry(new YLKeyValue(
                            $template->getNamespacePrefix() . "." . $set->getTagname(),
                            ""
                        ));
                    }
                }
            }
        }

        $this->addFlexMetadataRecord($record, $base);

        $em = $this->doctrine->getManager();

        try {
            $em->persist($base);
            $em->flush();
        } catch (Exception $ex) {
            throw $ex;
        }

        // TODO: Update search index
        // indexer->storeElement($base, $project);

        return $record;
    }
 
    //  @Secured
    #[Route('/getFlexMetadataRecords/{baseID}', methods:['GET'])]
    #[ProjectAccessRequired(YL_Roles::GUEST, resource: LegacyProjectResource::BASE, resourceIdParameter: 'baseID')]
    public function getFlexMetadataRecords(int $baseID): JsonResponse
    {
        $em = $this->doctrine->getManager();
        $base = $em->find(YLBase::class, $baseID);

        if (!$base) {
            return $this->json("Element not found!", Response::HTTP_NOT_FOUND);
        }

        return $this->json($base->getMetadata());
    }

    //    @Secured
    #[Route('/updateFlexMetadataRecords', methods:['PATCH'])]
    #[ProjectPayloadAccessRequired(YL_Roles::USER, LegacyProjectResource::METADATA_RECORD, collection: true)]
    public function updateFlexMetadataRecords(Request $request, SerializerInterface $serializer):Response {

        $em = $this->doctrine->getManager();
        try {
            $records = $serializer->deserialize($request->getContent(), 'App\Entity\legacy\YLFlexMetadataRecord[]', 'json',[DenormalizerInterface::COLLECT_DENORMALIZATION_ERRORS => true]);
        } catch (\Throwable $e) {
            $response = new Response('false', Response::HTTP_BAD_REQUEST);
            $response->headers->set('Content-Type', 'text/plain');
            return $response;
        }
        $base = null;
        $updates = [];
        try {
            foreach ($records as $record) {
                if (!$record instanceof YLFlexMetadataRecord) {
                    $response = new Response('false', Response::HTTP_BAD_REQUEST);
                    $response->headers->set('Content-Type', 'text/plain');
                    return $response;
                }
                $update = $this->prepareFlexMetadataRecordUpdate($record, $em);
                if ($update === null) {
                    $response = new Response('false', Response::HTTP_CONFLICT);
                    $response->headers->set('Content-Type', 'text/plain');
                    return $response;
                }
                $updates[] = $update;
                $base = $update['owner'];
            }
        } catch (\Throwable) {
            $response = new Response('false', Response::HTTP_BAD_REQUEST);
            $response->headers->set('Content-Type', 'text/plain');
            return $response;
        }

        $connection = $em->getConnection();
        try {
            // A metadata editor saves all language records together. Keep that
            // operation atomic so a database error cannot leave only some
            // languages updated.
            $connection->beginTransaction();
            $adoptionToken = trim((string) $request->headers->get(ResearchAssistanceRegistry::ADOPTION_HEADER, ''));
            if ($adoptionToken !== '') {
                if (!$request->headers->has(BrowserSessionManager::CSRF_HEADER)) {
                    throw ResearchAssistanceException::forbidden();
                }
                $actor = $this->getAuthenticatedUserId();
                if (!is_int($actor) || !$base instanceof YLBase) {
                    throw ResearchAssistanceException::forbidden();
                }
                $submittedRecords = [];
                foreach ($updates as $update) {
                    $recordId = $update['record']->getId();
                    if (is_int($recordId)) $submittedRecords[$recordId] = [
                        'projectId'=>$update['owner']->getProject()->getId(),
                        'values'=>$update['values'],
                    ];
                }
                $this->getResearchAssistanceRegistry()->finalizeMetadataAssistanceBatch(
                    $adoptionToken,
                    $actor,
                    $submittedRecords,
                );
            }
            foreach ($updates as $update) {
                $this->applyFlexMetadataRecordUpdate($update, $em);
            }
            $em->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                if ($exception instanceof ResearchAssistanceException
                    && in_array($exception->reasonCode, ['research_assistance_suggestion_stale', 'research_assistance_adoption_expired'], true)
                ) $connection->commit();
                else $connection->rollBack();
            }
            $em->clear();
            $this->logger->warning('Failed to update legacy flex metadata records atomically.', [
                'recordIds' => array_values(array_filter(array_map(
                    static fn (YLFlexMetadataRecord $record): ?int => $record->getId(),
                    $records,
                ))),
                'exception' => $exception->getMessage(),
            ]);

            $response = new Response('false', Response::HTTP_CONFLICT);
            $response->headers->set('Content-Type', 'text/plain');
            return $response;
        }

        if ($base instanceof YLBase) {
            $this->notifyUserAction('update-element', $base->getProject()->getId(), $base);
        }
        $response = new Response('true');
        $response->headers->set('Content-Type', 'text/plain');
        return $response;
    }


    /**
     * @return array{record: YLFlexMetadataRecord, owner: YLBase, values: array<string, string>}|null
     */
    private function prepareFlexMetadataRecordUpdate(YLFlexMetadataRecord $record, ObjectManager $em): ?array
    {
        $recordId = $record->getId();
        if ($recordId === null) {
            return null;
        }

        $dbRecord = $em->find(YLFlexMetadataRecord::class, $recordId);
        if ($dbRecord == null) return null;

        // The Java service matches entries by their exact key and ignores
        // unknown entries. Preserve that behavior, including last-value-wins
        // for duplicate keys and the ability to intentionally clear a field
        // with an empty string.
        $submittedValues = [];
        foreach ($record->getContents() as $userKV) {
            if (!$userKV instanceof YLKeyValue) {
                return null;
            }
            $submittedValues[$userKV->getKey()] = $userKV->getValue();
        }

        return [
            'record' => $dbRecord,
            'owner' => $dbRecord->getOwner(),
            'values' => $submittedValues,
        ];
    }

    /** @param array{record: YLFlexMetadataRecord, owner: YLBase, values: array<string, string>} $update */
    private function applyFlexMetadataRecordUpdate(array $update, ObjectManager $em): void
    {
        foreach ($update['record']->getContents() as $kv) {
            if (array_key_exists($kv->getKey(), $update['values'])) {
                $kv->setValue($update['values'][$kv->getKey()]);
                $em->persist($kv);
            }
        }

        $update['owner']->touchTimestamp();
        $em->persist($update['record']);
        $em->persist($update['owner']);

        // TODO: update the search index when the server-side index is restored.
    }

    #[Route('/updateFlexMetadataRecord', methods:['PATCH'])]
    #[ProjectPayloadAccessRequired(YL_Roles::USER, LegacyProjectResource::METADATA_RECORD)]
    public function updateFlexMetadataRecord(
        Request $request, 
        SerializerInterface $serializer
    ): JsonResponse {
        $em = $this->doctrine->getManager();
        
        try {
            $record = $serializer->deserialize(
                $request->getContent(), 
                YLFlexMetadataRecord::class, 
                'json'
            );

            $update = $this->prepareFlexMetadataRecordUpdate($record, $em);

            if ($update === null) {
                return $this->json(false, Response::HTTP_CONFLICT);
            }

            $connection = $em->getConnection();
            try {
                $connection->beginTransaction();
                $this->applyFlexMetadataRecordUpdate($update, $em);
                $em->flush();
                $connection->commit();
            } catch (\Throwable $exception) {
                if ($connection->isTransactionActive()) {
                    $connection->rollBack();
                }
                $em->clear();
                $this->logger->warning('Failed to update legacy flex metadata record.', [
                    'recordId' => $record->getId(),
                    'exception' => $exception->getMessage(),
                ]);

                return $this->json(false, Response::HTTP_CONFLICT);
            }

            $result = $update['owner'];
            $this->notifyUserAction('update-element', $result->getProject()->getId(), $result);
            
            return $this->json(true);
        } catch (\Throwable $e) {
            if (isset($connection) && $connection->isTransactionActive()) {
                $connection->rollBack();
            }
            return $this->json("Invalid record data", Response::HTTP_BAD_REQUEST);
        }
    }    

    private function attachMetadataRecords(YLBase $base): void {
        if (!$base) return;

        $em = $this->doctrine->getManager();

        $curProject = $base->getProject();
        $base = $em->find(YLBase::class, $base->getId());
        if (!$base) return;

        foreach ($curProject->getLanguages() as $lang) {
            $this->createFlexMetadataRecordInternal($base, $lang->getLanguageId(), $base->getProject());
        }
    }



    // -----------------------------------------------------------------------

    public function isSysop():bool {
        $username = $this->getCurrentUsername();
        return $username !== null && strcasecmp($username, 'sysop') === 0;
    }

    private function canCurrentUserExportProject(YLProject $project): bool
    {
        $userId = $this->getAuthenticatedUserId();
        if ($userId === null) {
            return false;
        }
        if ($this->isSysop()) {
            return true;
        }

        $role = $this->getRole($userId, $project->getId(), $this->getEntityManager());

        return $role instanceof YLRole && $role->getType() !== YL_Roles::GUEST;
    }

    private function exportJobJson(array $payload, int $status = Response::HTTP_OK): JsonResponse
    {
        $response = $this->json($payload, $status);
        $response->headers->set('Cache-Control', 'no-store, private');

        return $response;
    }
/*
    public String getCurrentUser() {
        return (String) msgContext.getProperty("yenda.username");
    }

    // -------------------------------------------------------------------
*/
    private function getRole(int $userID, int $projectID, ObjectManager $em):YLRole|null {
        $role = null;

        try {
                $role = $em->createQuery('SELECT r FROM App\\Entity\\legacy\\YLRole r WHERE IDENTITY(r.user) = :userID AND IDENTITY(r.project) = :projectID')
                    ->setParameter("userID", $userID)
                    ->setParameter("projectID", $projectID)
                    ->getSingleResult();
        } catch (NoResultException | NonUniqueResultException $e) {
        	return null;
        };

        return $role;
    }

    private function getCurrentRequest(): ?Request
    {
        return $this->requestStack->getCurrentRequest();
    }

    private function getEntityManager(): EntityManager
    {
        $em = $this->doctrine->getManager();

        if (!$em instanceof EntityManager) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $em;
    }

    private function getAuthenticatedUserId(): ?int
    {
        $userId = $this->getCurrentRequest()?->attributes->get('yenda.userID');

        return is_numeric($userId) ? (int) $userId : null;
    }

    private function getProjectIdentityRegistry(): ProjectIdentityRegistry
    {
        if (!$this->projectIdentityRegistry instanceof ProjectIdentityRegistry) {
            throw new \LogicException('Project identity registry was not injected.');
        }

        return $this->projectIdentityRegistry;
    }

    private function getPublicationDraftRegistry(): PublicationDraftRegistry
    {
        if (!$this->publicationDraftRegistry instanceof PublicationDraftRegistry) {
            throw new \LogicException('Publication draft registry was not injected.');
        }

        return $this->publicationDraftRegistry;
    }

    private function getResearchAssistanceRegistry(): ResearchAssistanceRegistry
    {
        if (!$this->researchAssistanceRegistry instanceof ResearchAssistanceRegistry) {
            throw new \LogicException('Research assistance registry was not injected.');
        }

        return $this->researchAssistanceRegistry;
    }

    private function getAuthenticatedUser(): ?YLUser
    {
        $user = $this->getCurrentRequest()?->attributes->get('yenda.user');

        return $user instanceof YLUser ? $user : null;
    }

    private function getCurrentUsername(): ?string
    {
        $username = $this->getCurrentRequest()?->attributes->get('yenda.username');

        return is_string($username) && $username !== '' ? $username : null;
    }

    private function notifyUserAction(string $action, int $projectId, mixed $data = null): void
    {
        if ($this->legacyResearchSearchIndex instanceof LegacyResearchSearchIndex) {
            try {
                $this->legacyResearchSearchIndex->synchronizeAfterMutation($projectId, $action, $data);
            } catch (\Throwable $exception) {
                // Search is a disposable read model. A committed user write
                // must stay successful; its changed fingerprint will rebuild
                // the index on the next search if maintenance was unavailable.
                $this->logger->warning('Incremental research-search maintenance failed.', [
                    'action' => $action,
                    'projectID' => $projectId,
                    'exception' => $exception->getMessage(),
                ]);
            }
        }

        $user = $this->getAuthenticatedUser();
        if (!$user instanceof YLUser) {
            return;
        }

        try {
            $this->legacyNotificationService->notifyUserAction($user, $action, $projectId, $data);
        } catch (\Throwable $exception) {
            $this->logger->warning('Legacy notification dispatch failed.', [
                'action' => $action,
                'projectID' => $projectId,
                'exception' => $exception->getMessage(),
            ]);
        }
    }

    private function parseJsonRequest(Request $request): mixed
    {
        $content = trim($request->getContent());
        if ($content === '') {
            return null;
        }

        $decoded = json_decode($content, true);

        return json_last_error() === JSON_ERROR_NONE ? $decoded : null;
    }

    private function extractStringRequestValue(Request $request, string $fieldName): ?string
    {
        $raw = trim($request->getContent());
        if ($raw === '') {
            return null;
        }

        $decoded = json_decode($raw, true);
        $validJson = json_last_error() === JSON_ERROR_NONE;
        if (is_string($decoded)) {
            return $decoded;
        }

        if (is_array($decoded) && array_key_exists($fieldName, $decoded) && is_scalar($decoded[$fieldName])) {
            return (string) $decoded[$fieldName];
        }

        return $validJson ? null : $raw;
    }

    private function extractArrayStringValue(array $payload, string $fieldName): ?string
    {
        if (!array_key_exists($fieldName, $payload) || $payload[$fieldName] === null || !is_scalar($payload[$fieldName])) {
            return null;
        }

        return (string) $payload[$fieldName];
    }

    private function normalizePeTALExportImagePayload(mixed $payload): array
    {
        if (!is_array($payload)) {
            return [];
        }

        $normalized = [];
        $seen = [];
        foreach ($payload as $entry) {
            if (!is_array($entry)) {
                continue;
            }

            $baseID = array_key_exists('baseID', $entry) && is_numeric($entry['baseID'])
                ? (int) $entry['baseID']
                : 0;
            $path = $this->normalizeZipRelativePath($this->extractArrayStringValue($entry, 'path'));
            if ($baseID <= 0 || $path === null || !str_starts_with($path, 'img/')) {
                continue;
            }

            $dedupeKey = $baseID . '::' . $path;
            if (array_key_exists($dedupeKey, $seen)) {
                continue;
            }

            $seen[$dedupeKey] = true;
            $normalized[] = [
                'baseID' => $baseID,
                'path' => $path,
            ];
        }

        return $normalized;
    }

    private function normalizeZipRelativePath(?string $path): ?string
    {
        if ($path === null) {
            return null;
        }

        $normalized = trim(str_replace('\\', '/', $path));
        $normalized = ltrim($normalized, '/');
        if ($normalized === '') {
            return null;
        }

        $segments = [];
        foreach (explode('/', $normalized) as $segment) {
            $segment = trim($segment);
            if ($segment === '' || $segment === '.') {
                continue;
            }
            if ($segment === '..') {
                return null;
            }

            $segments[] = $segment;
        }

        return $segments === [] ? null : implode('/', $segments);
    }

    private function extractArrayBoolValue(array $payload, string $fieldName, bool $default = false): bool
    {
        if (!array_key_exists($fieldName, $payload)) {
            return $default;
        }

        $value = $payload[$fieldName];
        if (is_bool($value)) {
            return $value;
        }

        if (is_int($value)) {
            return $value !== 0;
        }

        if (is_string($value)) {
            $normalized = filter_var($value, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);

            return $normalized ?? $default;
        }

        return $default;
    }

    private function validateStringInput(?string $value, bool $mayBeEmpty): ?string
    {
        if ($value === null) {
            return 'A required parameter was missing!';
        }

        if (!$mayBeEmpty && $value === '') {
            return 'A required parameter was empty!';
        }

        return null;
    }

    private function normalizeDisplayNamePayloads(mixed $payload): array
    {
        if (!is_array($payload)) {
            return [];
        }

        if (array_is_list($payload)) {
            return array_values(array_filter($payload, static fn (mixed $entry): bool => is_array($entry)));
        }

        $normalized = [];
        foreach ($payload as $language => $displayName) {
            if (!is_string($language) || !is_scalar($displayName)) {
                continue;
            }

            $normalized[] = [
                'language' => $language,
                'displayName' => (string) $displayName,
            ];
        }

        return $normalized;
    }

    private function textBooleanResponse(bool $success, int $status = Response::HTTP_OK): Response
    {
        return new Response($success ? 'true' : 'false', $status, ['Content-Type' => 'text/plain']);
    }

    private function projectStartsWithBase(YLProject $project, YLBase $base): bool
    {
        $startObject = $project->getStartObject();

        return $startObject instanceof YLBase && $startObject->getId() === $base->getId();
    }

    private function clearProjectStartObject(YLProject $project): void
    {
        $project->setStartObject(null);
        $project->setStartObjectInfo(null);
    }

    private function findProjectGroupByType(YLProject $project, GroupTypes $type): ?YLGroup
    {
        try {
            $group = $this->getEntityManager()
                ->createQuery('SELECT g FROM App\\Entity\\legacy\\YLGroup g WHERE g.project = :project AND g.type = :type')
                ->setParameter('project', $project)
                ->setParameter('type', $type)
                ->getSingleResult();
        } catch (NoResultException | NonUniqueResultException) {
            return null;
        }

        return $group instanceof YLGroup ? $group : null;
    }

    /**
     * Compensate a failed direct file import without ever deleting an object
     * that may have become meaningful meanwhile. The browser opts into this
     * only for the wrapper it created immediately before createView.
     */
    private function discardFailedImportObject(int $objectID, int $projectID): bool
    {
        $em = $this->getEntityManager();
        $connection = $em->getConnection();

        try {
            $connection->beginTransaction();
            $baseRow = $connection->fetchAssociative(
                'SELECT id, uuid, base, project_id FROM ylbase WHERE id = :id',
                ['id' => $objectID],
            );
            if (
                !is_array($baseRow)
                || (string) $baseRow['base'] !== 'YLObject'
                || (int) $baseRow['project_id'] !== $projectID
            ) {
                $connection->rollBack();

                return false;
            }

            $contentCount = (int) $connection->fetchOne(
                'SELECT COUNT(*) FROM ylobjectcontent WHERE OBJECT_id = :object',
                ['object' => $objectID],
            );
            $defaultViewID = $connection->fetchOne(
                'SELECT DEFAULTVIEW_id FROM ylobject WHERE id = :object',
                ['object' => $objectID],
            );
            $incomingLinks = (int) $connection->fetchOne(
                'SELECT COUNT(*) FROM yllayer WHERE LINK_id = :object',
                ['object' => $objectID],
            );
            $projectStarts = (int) $connection->fetchOne(
                'SELECT COUNT(*) FROM ylproject WHERE STARTOBJECT_id = :object',
                ['object' => $objectID],
            );
            $memberships = $connection->fetchAllAssociative(
                'SELECT g.id, g.type, g.sortorder FROM ylgroup_ylbase membership '
                .'JOIN ylgroup g ON g.id = membership.YLGroup_id '
                .'JOIN ylbase group_base ON group_base.id = g.id '
                .'WHERE membership.contents_id = :object AND group_base.project_id = :project',
                ['object' => $objectID, 'project' => $projectID],
            );
            if (
                $contentCount !== 0
                || $defaultViewID !== null
                || $incomingLinks !== 0
                || $projectStarts !== 0
                || count($memberships) !== 1
                || (int) $memberships[0]['type'] !== GroupTypes::HIGROUP_IMPORT->value
            ) {
                $connection->rollBack();

                return false;
            }

            $metadataRecordIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM ylflexmetadatarecord WHERE OWNER_id = :object',
                ['object' => $objectID],
            ));
            if ($metadataRecordIDs !== []) {
                $connection->executeStatement(
                    'DELETE FROM keyvaluepair WHERE PARENT_id IN (:records)',
                    ['records' => $metadataRecordIDs],
                    ['records' => ArrayParameterType::INTEGER],
                );
                $connection->executeStatement(
                    'DELETE FROM ylflexmetadatarecord WHERE id IN (:records)',
                    ['records' => $metadataRecordIDs],
                    ['records' => ArrayParameterType::INTEGER],
                );
            }

            $importGroupID = (int) $memberships[0]['id'];
            $connection->delete('ylgroup_ylbase', [
                'YLGroup_id' => $importGroupID,
                'contents_id' => $objectID,
            ]);
            $connection->update('ylgroup', [
                'sortorder' => $this->removeIDsFromLegacySortOrder(
                    (string) $memberships[0]['sortorder'],
                    [$objectID => true],
                ),
            ], ['id' => $importGroupID]);
            $connection->update('ylbase', [
                'timestamp' => (int) floor(microtime(true) * 1000),
            ], ['id' => $importGroupID]);

            // Explicit subtype removal supports legacy schemas without the
            // modern Doctrine ON DELETE CASCADE clause.
            $connection->delete('ylobject', ['id' => $objectID]);
            $connection->delete('ylbase', ['id' => $objectID]);
            $connection->commit();
            $em->clear();

            $this->notifyUserAction('delete-element', $projectID, [
                '_type' => 'legacy-entity',
                'schemaVersion' => 1,
                'id' => $objectID,
                'uuid' => (string) $baseRow['uuid'],
                'base' => 'YLObject',
                'projectID' => $projectID,
                'label' => (string) $baseRow['uuid'],
            ]);

            return true;
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }
            if ($em instanceof EntityManager && !$em->isOpen()) {
                $this->doctrine->resetManager();
            } else {
                $em->clear();
            }
            $this->logger->warning('Failed to discard an empty direct-import object: '.$exception->getMessage(), [
                'objectID' => $objectID,
                'projectID' => $projectID,
                'exception' => $exception,
            ]);

            return false;
        }
    }

    /**
     * @return array{files: list<string>, directory: string}
     */
    private function getStoredViewFileSet(YLView $view): array
    {
        $files = [
            YendaStorageManager::getOriginal($view),
            YendaStorageManager::getThumbnail($view),
            YendaStorageManager::getNav($view),
            YendaStorageManager::getPreview($view),
            YendaStorageManager::getHiRes($view),
        ];

        return [
            'files' => $files,
            'directory' => dirname(YendaStorageManager::getOriginal($view)),
        ];
    }

    /**
     * @return array{files: list<string>, directory: string}
     */
    private function getStoredViewFileSetFromValues(int $projectID, int $viewID, string $hash): array
    {
        $directory = rtrim(YendaStorageManager::getRepositoryLocation(), DIRECTORY_SEPARATOR)
            .DIRECTORY_SEPARATOR.'P'.$projectID.DIRECTORY_SEPARATOR.'V'.$viewID;
        $safeHash = basename($hash);
        $prefix = $directory.DIRECTORY_SEPARATOR.$safeHash;

        return [
            'files' => [
                $prefix.'.original',
                $prefix.'_thumb.jpg',
                $prefix.'_nav.jpg',
                $prefix.'_preview.jpg',
                $prefix.'_full.jpg',
            ],
            'directory' => $directory,
        ];
    }

    /**
     * Delete a group without relying on JOINED-inheritance or association
     * cascades. The Java-era production schema deliberately has neither, so
     * an ORM remove can leave ylgroup/metadata rows behind and fail when it
     * finally deletes ylbase.
     *
     * Regular-group deletion keeps the legacy safety net: standalone content
     * is returned to the project's import group. Tag-group deletion only
     * removes the tag and its memberships.
     */
    private function deleteLegacyGroupRecord(
        int $groupID,
        int $projectID,
        bool $preserveOrphanedContent = false,
    ): void {
        $em = $this->getEntityManager();
        $connection = $em->getConnection();
        $timestamp = (int) floor(microtime(true) * 1000);

        $connection->beginTransaction();
        try {
            $groupRow = $connection->fetchAssociative(
                'SELECT g.id, g.type, g.sortorder FROM ylgroup g '
                .'JOIN ylbase b ON b.id = g.id '
                .'WHERE g.id = :group AND b.project_id = :project',
                ['group' => $groupID, 'project' => $projectID],
            );
            if (!is_array($groupRow)) {
                throw new \RuntimeException('The group disappeared before it could be deleted.');
            }

            $touchedGroupIDs = [];
            if ($preserveOrphanedContent) {
                $importRows = $connection->fetchAllAssociative(
                    'SELECT g.id, g.sortorder FROM ylgroup g '
                    .'JOIN ylbase b ON b.id = g.id '
                    .'WHERE b.project_id = :project AND g.type = :type',
                    ['project' => $projectID, 'type' => GroupTypes::HIGROUP_IMPORT->value],
                );
                if (count($importRows) !== 1) {
                    throw new \RuntimeException(sprintf(
                        'Expected one import group for project %d, found %d.',
                        $projectID,
                        count($importRows),
                    ));
                }

                $importGroupID = (int) $importRows[0]['id'];
                $orphanedIDs = [];
                $contentRows = $connection->fetchAllAssociative(
                    'SELECT b.id, b.base FROM ylgroup_ylbase membership '
                    .'JOIN ylbase b ON b.id = membership.contents_id '
                    .'WHERE membership.YLGroup_id = :group AND b.project_id = :project',
                    ['group' => $groupID, 'project' => $projectID],
                );
                foreach ($contentRows as $contentRow) {
                    if (in_array((string) $contentRow['base'], ['YLGroup', 'YLView', 'YLInscription', 'YLLayer'], true)) {
                        continue;
                    }

                    $contentID = (int) $contentRow['id'];
                    $regularGroupCount = (int) $connection->fetchOne(
                        'SELECT COUNT(*) FROM ylgroup_ylbase membership '
                        .'JOIN ylgroup g ON g.id = membership.YLGroup_id '
                        .'JOIN ylbase group_base ON group_base.id = g.id '
                        .'WHERE membership.contents_id = :content '
                        .'AND group_base.project_id = :project AND g.type = :type',
                        [
                            'content' => $contentID,
                            'project' => $projectID,
                            'type' => GroupTypes::HIGROUP_REGULAR->value,
                        ],
                    );
                    if ($regularGroupCount <= 1) {
                        $orphanedIDs[] = $contentID;
                    }
                }

                foreach ($orphanedIDs as $contentID) {
                    $alreadyImported = (int) $connection->fetchOne(
                        'SELECT COUNT(*) FROM ylgroup_ylbase '
                        .'WHERE YLGroup_id = :group AND contents_id = :content',
                        ['group' => $importGroupID, 'content' => $contentID],
                    );
                    if ($alreadyImported === 0) {
                        $connection->insert('ylgroup_ylbase', [
                            'YLGroup_id' => $importGroupID,
                            'contents_id' => $contentID,
                        ]);
                    }
                }

                if ($orphanedIDs !== []) {
                    $connection->update('ylgroup', [
                        'sortorder' => $this->appendIDsToLegacySortOrder(
                            (string) $importRows[0]['sortorder'],
                            $orphanedIDs,
                        ),
                    ], ['id' => $importGroupID]);
                    $touchedGroupIDs[$importGroupID] = true;
                }
            }

            // A group can itself be contained in regular groups or tag groups.
            // Repair those container sort orders before removing memberships.
            $parentRows = $connection->fetchAllAssociative(
                'SELECT DISTINCT g.id, g.sortorder FROM ylgroup_ylbase membership '
                .'JOIN ylgroup g ON g.id = membership.YLGroup_id '
                .'WHERE membership.contents_id = :group',
                ['group' => $groupID],
            );
            foreach ($parentRows as $parentRow) {
                $parentID = (int) $parentRow['id'];
                $connection->update('ylgroup', [
                    'sortorder' => $this->removeIDsFromLegacySortOrder(
                        (string) $parentRow['sortorder'],
                        [$groupID => true],
                    ),
                ], ['id' => $parentID]);
                $touchedGroupIDs[$parentID] = true;
            }

            $connection->executeStatement(
                'DELETE FROM ylgroup_ylbase WHERE YLGroup_id = :group OR contents_id = :group',
                ['group' => $groupID],
            );

            $connection->update('ylproject', ['STARTOBJECT_id' => null], ['STARTOBJECT_id' => $groupID]);

            $linkedLayerIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM yllayer WHERE LINK_id = :group',
                ['group' => $groupID],
            ));
            $connection->update('yllayer', ['LINK_id' => null], ['LINK_id' => $groupID]);

            // The legacy schema types DEFAULTVIEW_id as a generic ylbase FK.
            // Clear malformed historical references as part of link cleanup.
            $defaultViewOwnerIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM ylobject WHERE DEFAULTVIEW_id = :group',
                ['group' => $groupID],
            ));
            $connection->update('ylobject', ['DEFAULTVIEW_id' => null], ['DEFAULTVIEW_id' => $groupID]);

            $touchedBaseIDs = array_values(array_unique(array_merge(
                array_map('intval', array_keys($touchedGroupIDs)),
                $linkedLayerIDs,
                $defaultViewOwnerIDs,
            )));
            if ($touchedBaseIDs !== []) {
                $connection->executeStatement(
                    'UPDATE ylbase SET timestamp = :timestamp WHERE id IN (:ids)',
                    ['timestamp' => $timestamp, 'ids' => $touchedBaseIDs],
                    ['ids' => ArrayParameterType::INTEGER],
                );
            }

            $metadataRecordIDs = array_map('intval', $connection->fetchFirstColumn(
                'SELECT id FROM ylflexmetadatarecord WHERE OWNER_id = :group',
                ['group' => $groupID],
            ));
            if ($metadataRecordIDs !== []) {
                $connection->executeStatement(
                    'DELETE FROM keyvaluepair WHERE PARENT_id IN (:records)',
                    ['records' => $metadataRecordIDs],
                    ['records' => ArrayParameterType::INTEGER],
                );
                $connection->executeStatement(
                    'DELETE FROM ylflexmetadatarecord WHERE id IN (:records)',
                    ['records' => $metadataRecordIDs],
                    ['records' => ArrayParameterType::INTEGER],
                );
            }

            if ($preserveOrphanedContent) {
                $preferenceRows = $connection->fetchAllAssociative(
                    'SELECT id, value FROM ylpreference '
                    .'WHERE PROJECT_id = :project AND keyname = :key',
                    ['project' => $projectID, 'key' => 'groupSortOrder'],
                );
                foreach ($preferenceRows as $preferenceRow) {
                    $connection->update('ylpreference', [
                        'value' => $this->removeIDsFromLegacySortOrder(
                            (string) $preferenceRow['value'],
                            [$groupID => true],
                        ),
                    ], ['id' => (int) $preferenceRow['id']]);
                }
            }

            // Explicit subtype-first removal is required by the production
            // schema and remains valid with newer ON DELETE CASCADE schemas.
            $connection->delete('ylgroup', ['id' => $groupID]);
            $connection->delete('ylbase', ['id' => $groupID]);
            $connection->commit();
            $em->clear();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }

            throw $exception;
        }
    }

    /**
     * @param list<int> $addedIDs
     */
    private function appendIDsToLegacySortOrder(string $sortOrder, array $addedIDs): string
    {
        $existingIDs = [];
        foreach (explode(',', $sortOrder) as $candidate) {
            $candidate = trim($candidate);
            if ($candidate !== '' && ctype_digit($candidate)) {
                $existingIDs[(int) $candidate] = true;
            }
        }

        $newOrder = $sortOrder;
        foreach ($addedIDs as $id) {
            if ($id <= 0 || isset($existingIDs[$id])) {
                continue;
            }
            $newOrder = rtrim($newOrder, ',');
            $newOrder .= ($newOrder === '' ? '' : ',').$id;
            $existingIDs[$id] = true;
        }

        return $newOrder;
    }

    private function recoverEntityManagerAfterDirectWrite(EntityManager $em): void
    {
        if ($em->getConnection()->isTransactionActive()) {
            $em->getConnection()->rollBack();
        }
        if (!$em->isOpen()) {
            $this->doctrine->resetManager();

            return;
        }
        $em->clear();
    }

    /**
     * @param array<int, bool> $removedIDs
     */
    private function removeIDsFromLegacySortOrder(string $sortOrder, array $removedIDs): string
    {
        $remaining = [];
        $removed = false;
        foreach (explode(',', $sortOrder) as $candidate) {
            $candidate = trim($candidate);
            if ($candidate === '' || !ctype_digit($candidate)) {
                continue;
            }
            $id = (int) $candidate;
            if (isset($removedIDs[$id])) {
                $removed = true;
                continue;
            }
            if ($id <= 0 || in_array((string) $id, $remaining, true)) {
                continue;
            }
            $remaining[] = (string) $id;
        }

        // Do not opportunistically normalize unrelated historical sort orders while
        // deleting one entity. Only groups that actually reference the graph change.
        return $removed ? implode(',', $remaining) : $sortOrder;
    }

    private function removeStoredViewFiles(YLView $view): bool
    {
        return $this->removeStoredViewFileSet($this->getStoredViewFileSet($view));
    }

    /**
     * @param array{files: list<string>, directory: string} $fileSet
     */
    private function removeStoredViewFileSet(array $fileSet): bool
    {
        $success = true;
        foreach ($fileSet['files'] as $file) {
            if (is_file($file) && !@unlink($file)) {
                $success = false;
            }
        }

        $dir = $fileSet['directory'];
        if (is_dir($dir) && !@rmdir($dir)) {
            $remainingEntries = array_diff(scandir($dir) ?: [], ['.', '..']);
            if ($remainingEntries !== []) {
                $success = false;
            }
        }

        return $success;
    }

    private function findProjectLanguage(YLProject $project, string $language): ?YLLanguage
    {
        foreach ($project->getLanguages() as $projectLanguage) {
            if ($projectLanguage instanceof YLLanguage && strcasecmp($projectLanguage->getLanguageId(), $language) === 0) {
                return $projectLanguage;
            }
        }

        return null;
    }

    private function findProjectMetadataByLanguage(YLProject $project, string $language): ?YLProjectMetadata
    {
        foreach ($project->getMetadata() as $projectMetadata) {
            if ($projectMetadata instanceof YLProjectMetadata && strcmp($projectMetadata->getLanguageID(), $language) === 0) {
                return $projectMetadata;
            }
        }

        return null;
    }

    private function findSetDisplayName(YLFlexMetadataSet $set, string $language): ?YLFlexMetadataName
    {
        foreach ($set->getDisplayNames() as $displayName) {
            if ($displayName instanceof YLFlexMetadataName && strcmp($displayName->getLanguage(), $language) === 0) {
                return $displayName;
            }
        }

        return null;
    }

    private function resolveLegacyRole(string|int|YL_Roles|null $roleValue): ?YL_Roles
    {
        if ($roleValue instanceof YL_Roles) {
            return $roleValue;
        }

        if (is_int($roleValue)) {
            return YL_Roles::tryFrom($roleValue);
        }

        if (!is_string($roleValue)) {
            return null;
        }

        $normalizedRole = strtoupper(trim($roleValue));
        if ($normalizedRole === '') {
            return null;
        }

        if (ctype_digit($normalizedRole)) {
            return YL_Roles::tryFrom((int) $normalizedRole);
        }

        foreach (YL_Roles::cases() as $candidate) {
            if ($candidate->name === $normalizedRole) {
                return $candidate;
            }
        }

        return null;
    }

    private function setRole(
        YLUser $user,
        YLProject $project,
        YL_Roles $type,
        EntityManager $em
    ): void {
        $role = $this->getRole($user->getId(), $project->getId(), $em);
        $connection = $em->getConnection();

        try {
            $connection->beginTransaction();
            if ($role instanceof YLRole) {
                $role->setType($type);
            } else {
                $role = new YLRole($user, $project, $type);
            }

            $em->persist($role);
            $em->flush();
            $connection->commit();
        } catch (\Throwable $exception) {
            if ($connection->isTransactionActive()) {
                $connection->rollBack();
            }

            throw $exception;
        }
    }

    //-------------------------
    // Metadata Methods
    //-------------------------

    private function addSystemTemplates(YLProject $project, ObjectManager $em): void
    {
        $baseTemplate = new YLFlexMetadataTemplate();
        $baseTemplate->setNamespacePrefix("HIInternal");
        $baseTemplate->setNamespaceURI("http://hyperimage.ws/PeTAL/HIInternal/2.0");
        $baseTemplate->setNamespaceURL("http://hyperimage.ws/dev/schema/hiinternal_schema_v2.xsd");
        $baseTemplate->setProject($project);

        $project->getTemplates()->add($baseTemplate);
        $baseTemplate->getEntries()->add(new YLFlexMetadataSet('note', $baseTemplate, true));
        $baseTemplate->getEntries()->add(new YLFlexMetadataSet('catchall', $baseTemplate, true));

        $viewTemplate = new YLFlexMetadataTemplate();
        $viewTemplate->setNamespacePrefix('HIBase');
        $viewTemplate->setNamespaceURI('http://hyperimage.ws/PeTAL/HIBase/2.0');
        $viewTemplate->setNamespaceURL('http://hyperimage.ws/dev/schema/HIBase_schema_v2.xsd');
        $viewTemplate->setProject($project);
        $viewTemplate->getEntries()->add(new YLFlexMetadataSet('title', $viewTemplate, false));
        $viewTemplate->getEntries()->add(new YLFlexMetadataSet('source', $viewTemplate, false));
        $viewTemplate->getEntries()->add(new YLFlexMetadataSet('comment', $viewTemplate, true));
        $viewTemplate->getEntries()->add(new YLFlexMetadataSet('content', $viewTemplate, true));

        $project->getTemplates()->add($viewTemplate);
        $em->persist($baseTemplate);
        $em->persist($viewTemplate);
    }

    private function addFlexMetadataRecord(YLFlexMetadataRecord $record, YLBase $base): void {
        $record->setOwner($base);

        if (!($base instanceof YLURL) && !($base instanceof YLLightTable)) {
            $base->getMetadata()->add($record);
        }
    }

    private function getFileChecksum(string $filePath): string 
    {
        $handle = fopen($filePath, 'rb');
        if (!$handle) {
            throw new \RuntimeException("Could not open file for checksum calculation");
        }

        $hash = hash_init('sha256');
        
        while (!feof($handle)) {
            $buffer = fread($handle, 1024);
            hash_update($hash, $buffer);
        }
        
        fclose($handle);
        return hash_final($hash);
    }

    private function getHashString(string $inputFile, string $digestAlgorithm = 'sha256'): string
    {
        if (!in_array($digestAlgorithm, hash_algos())) {
            throw new \RuntimeException("Digest algorithm $digestAlgorithm not supported!");
        }

        try {
            return $this->getFileChecksum($inputFile);
        } catch (\Exception $e) {
            throw new \RuntimeException("Error generating Hash from Input file: " . $e->getMessage());
        }
    }

    private function isValidUUID(string $uuid): bool {
        return (bool)preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $uuid);
    }
/*    
    public static void checkParam(String input, boolean mayBeEmpty) throws Exception {

        if (input == null) {
            throw new Exception("A required parameter was missing!");
        }
        if (!mayBeEmpty && input.length() == 0) {
            throw new Exception("A required parameter was empty!");
        }
    }

    private void checkParam(YLProject project) throws Exception {
        if (project == null) {
            throw new Exception("A required parameter (YLProject) was missing!");
        }
    }

    private void checkParam(YLBase base) throws Exception {
        if (base == null) {
            throw new Exception("A required parameter (YLBase) was missing!");
        }
    }

    private void checkParam(YLFlexMetadataRecord record) throws Exception {
        if (record == null) {
            throw new Exception("A required parameter (YLFlexMetadataRecord) was missing!");
        }
    }

    private void checkParam(Object object) throws Exception {
        if (object == null) {
            throw new Exception("A required parameter was missing!");
        }
    }

*/
    // ------------------------------------------------------------------------------------------

    private function sanityCheck():void {
        if ($this->getCurrentRequest() === null || $this->getAuthenticatedUserId() === null) {
            throw new \RuntimeException('Yenda::API:Internal assert failed.');
        }
    }

}
