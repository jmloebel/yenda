<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\PublicationEditorReadModel;
use App\Service\PublicationDependencyAnalyzer;
use App\Service\PublicationPreviewJobManager;
use App\Service\PublicationRevisionAccessService;
use App\Service\PublicationRevisionException;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Human-facing background preview and immutable Revision history API. */
#[Route('/api/editor/projects/{projectId<\d+>}/publications/{publicationUuid}', name: 'publication_workflow_')]
final class PublicationWorkflowController extends AbstractController
{
    public function __construct(
        private readonly PublicationEditorReadModel $readModel,
        private readonly PublicationDependencyAnalyzer $dependencies,
        private readonly PublicationPreviewJobManager $jobs,
        private readonly PublicationRevisionAccessService $revisions,
        private readonly LoggerInterface $logger,
    ) {}

    #[Route('/preview', name: 'create_preview', methods: ['POST'])]
    public function createPreview(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
            $actor = $this->actor($request);
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $actor);
            $body = $this->body($request, ['expectedDraftVersion']);
            if (!is_int($body['expectedDraftVersion'] ?? null) || $body['expectedDraftVersion'] < 1) {
                throw PublicationRevisionException::malformed('publication_preview_payload_invalid');
            }
            $prepared = $this->dependencies->applyProductDefaults($publicationUuid, $actor, $body['expectedDraftVersion']);
            return ['job' => $this->jobs->create($projectId, $publicationUuid, (int) $prepared['draftVersion'], $actor)];
        }, Response::HTTP_ACCEPTED);
    }

    #[Route('/preview-jobs/{jobId}', name: 'preview_job', methods: ['GET'], requirements: ['jobId' => '[0-9a-f]{32}'])]
    public function job(int $projectId, string $publicationUuid, string $jobId, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $jobId, $request): array {
            $actor = $this->actor($request);
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $actor);
            $job = $this->jobs->get($jobId, $actor, $publicationUuid);
            if ($job === null || !hash_equals($publicationUuid, (string) ($job['publicationUuid'] ?? ''))) { throw PublicationRevisionException::notFound(); }
            return ['job' => $job];
        });
    }

	#[Route('/preview-job', name: 'active_preview_job', methods: ['GET'])]
	public function activeJob(int $projectId, string $publicationUuid, Request $request): JsonResponse
	{
		return $this->execute(function () use ($projectId, $publicationUuid, $request): array {
			$actor = $this->actor($request);
			$this->readModel->assertPublicationScope($projectId, $publicationUuid, $actor);
			return ['job' => $this->jobs->active($publicationUuid, $actor)];
		});
	}

    #[Route('/preview-jobs/{jobId}', name: 'cancel_preview', methods: ['DELETE'], requirements: ['jobId' => '[0-9a-f]{32}'])]
    public function cancel(int $projectId, string $publicationUuid, string $jobId, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $jobId, $request): array {
            $actor = $this->actor($request);
            $this->readModel->assertPublicationScope($projectId, $publicationUuid, $actor);
            $job = $this->jobs->cancel($jobId, $actor, $publicationUuid);
            if ($job === null || !hash_equals($publicationUuid, (string) ($job['publicationUuid'] ?? ''))) { throw PublicationRevisionException::notFound(); }
            return ['job' => $job];
        });
    }

    #[Route('/revisions', name: 'revisions', methods: ['GET'])]
    public function revisions(int $projectId, string $publicationUuid, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->revisions->history($projectId, $publicationUuid, $this->actor($request)));
    }

    /** @param callable():array<string,mixed> $operation */
    private function execute(callable $operation, int $success = Response::HTTP_OK): JsonResponse
    {
        try { return $this->privateJson($operation(), $success); }
        catch (PublicationRevisionException $exception) {
            $payload = ['error' => $exception->reasonCode];
            if ($exception->revisionUuid !== null) { $payload['revisionUuid'] = $exception->revisionUuid; }
            if ($exception->reviewIssues !== []) { $payload['issues'] = $exception->reviewIssues; }
            return $this->privateJson($payload, $exception->statusCode);
        } catch (\Throwable) {
            $this->logger->error('Publication workflow request failed.', ['reason' => 'publication_workflow_unavailable']);
            return $this->privateJson(['error' => 'publication_workflow_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    /** @param list<string> $allowed */
    private function body(Request $request, array $allowed): array
    {
        $content = $request->getContent();
        if (!str_starts_with(strtolower((string) $request->headers->get('Content-Type')), 'application/json') || strlen($content) > 4096) {
            throw PublicationRevisionException::malformed('publication_preview_payload_invalid');
        }
        try { $body = json_decode($content, true, 16, JSON_THROW_ON_ERROR); }
        catch (\JsonException) { throw PublicationRevisionException::malformed('publication_preview_payload_invalid'); }
        if (!is_array($body) || array_is_list($body) || array_diff(array_keys($body), $allowed) !== []) {
            throw PublicationRevisionException::malformed('publication_preview_payload_invalid');
        }
        return $body;
    }

    private function actor(Request $request): int
    {
        $actor = $request->attributes->get('yenda.userID');
        if (!is_numeric($actor) || (int) $actor < 1) { throw PublicationRevisionException::forbidden(); }
        return (int) $actor;
    }

    private function privateJson(array $payload, int $status): JsonResponse
    {
        $response = $this->json($payload, $status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        return $response;
    }
}
