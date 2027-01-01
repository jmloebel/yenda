<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\PublicationRevisionAccessService;
use App\Service\PublicationRevisionException;
use App\Service\PublicationRevisionSealService;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Authenticated immutable Revision status, seal, publish and withdrawal API. */
#[Route('/api/editor/projects/{projectId<\d+>}/publications/{publicationUuid}/revisions/{revisionUuid}', name: 'publication_revision_editor_')]
final class PublicationRevisionEditorController extends AbstractController
{
    public function __construct(
        private readonly PublicationRevisionAccessService $access,
        private readonly PublicationRevisionSealService $seals,
        private readonly LoggerInterface $logger,
    ) {}

    #[Route('', name: 'summary', methods: ['GET'])]
    public function summary(int $projectId, string $publicationUuid, string $revisionUuid, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->access->summary($projectId, $publicationUuid, $revisionUuid, $this->actor($request)));
    }

    #[Route('/seal', name: 'seal', methods: ['POST'])]
    public function seal(int $projectId, string $publicationUuid, string $revisionUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $revisionUuid, $request): array {
            $contentType = strtolower((string) $request->headers->get('Content-Type'));
            $content = $request->getContent();
            if (!str_starts_with($contentType, 'application/json') || strlen($content) > 4096) {
                throw PublicationRevisionException::malformed('publication_revision_seal_payload_invalid');
            }
            try { $body = json_decode($content, true, 16, JSON_THROW_ON_ERROR); }
            catch (\JsonException) { throw PublicationRevisionException::malformed('publication_revision_seal_payload_invalid'); }
            if (!is_array($body) || array_is_list($body) || array_keys($body) !== ['expectedRevisionDigest'] || !is_string($body['expectedRevisionDigest'])) {
                throw PublicationRevisionException::malformed('publication_revision_seal_payload_invalid');
            }
            return ['revision' => $this->seals->seal($projectId, $publicationUuid, $revisionUuid, $body['expectedRevisionDigest'], $this->actor($request))];
        });
    }

    #[Route('/publish', name: 'publish', methods: ['POST'])]
    public function publish(int $projectId, string $publicationUuid, string $revisionUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $revisionUuid, $request): array {
            $body = $this->lifecycleBody($request, ['expectedRevisionDigest']);
            return ['revision' => $this->seals->publish($projectId, $publicationUuid, $revisionUuid, $body['expectedRevisionDigest'], $this->actor($request))];
        });
    }

    #[Route('/withdraw', name: 'withdraw', methods: ['POST'])]
    public function withdraw(int $projectId, string $publicationUuid, string $revisionUuid, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $publicationUuid, $revisionUuid, $request): array {
            $body = $this->lifecycleBody($request, ['expectedRevisionDigest', 'reasonCategory']);
            if (!is_string($body['reasonCategory'] ?? null)) { throw PublicationRevisionException::malformed('publication_withdrawal_payload_invalid'); }
            return ['revision' => $this->seals->withdraw($projectId, $publicationUuid, $revisionUuid, $body['expectedRevisionDigest'], $body['reasonCategory'], $this->actor($request))];
        });
    }

    /** @param callable():array<string,mixed> $operation */
    private function execute(callable $operation): JsonResponse
    {
        try { return $this->privateJson($operation(), Response::HTTP_OK); }
        catch (PublicationRevisionException $exception) { return $this->privateJson(['error' => $exception->reasonCode], $exception->statusCode); }
        catch (\Throwable) {
            $this->logger->error('Private Publication Revision editor operation failed.', ['reason' => 'publication_revision_editor_unavailable']);
            return $this->privateJson(['error' => 'publication_revision_editor_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    private function actor(Request $request): int
    {
        $actor = $request->attributes->get('yenda.userID');
        if (!is_numeric($actor) || (int) $actor < 1) { throw PublicationRevisionException::forbidden(); }
        return (int) $actor;
    }

    /** @param list<string> $keys */
    private function lifecycleBody(Request $request, array $keys): array
    {
        $content = $request->getContent();
        if (!str_starts_with(strtolower((string) $request->headers->get('Content-Type')), 'application/json') || strlen($content) > 4096) {
            throw PublicationRevisionException::malformed('publication_revision_lifecycle_payload_invalid');
        }
        try { $body = json_decode($content, true, 16, JSON_THROW_ON_ERROR); }
        catch (\JsonException) { throw PublicationRevisionException::malformed('publication_revision_lifecycle_payload_invalid'); }
        if (!is_array($body) || array_is_list($body) || count($body) !== count($keys) || array_diff(array_keys($body), $keys) !== [] || !is_string($body['expectedRevisionDigest'] ?? null)) {
            throw PublicationRevisionException::malformed('publication_revision_lifecycle_payload_invalid');
        }
        return $body;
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
