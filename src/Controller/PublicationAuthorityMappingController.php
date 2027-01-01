<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\PublicationAuthorityMappingException;
use App\Service\PublicationAuthorityMappingStore;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Session/CSRF protected Project-Admin review of tag authority fields. */
#[Route('/api/editor/projects/{projectId<\d+>}/authority-mappings', name: 'publication_authority_mappings_')]
final class PublicationAuthorityMappingController extends AbstractController
{
    public function __construct(private readonly PublicationAuthorityMappingStore $store, private readonly LoggerInterface $logger) {}

    #[Route('', name: 'get', methods: ['GET'])]
    public function getMappings(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(fn (): array => $this->store->get($projectId, $this->actor($request)));
    }

    #[Route('', name: 'put', methods: ['PUT'])]
    public function putMappings(int $projectId, Request $request): JsonResponse
    {
        return $this->execute(function () use ($projectId, $request): array {
            $raw = $request->getContent();
            if (!str_starts_with(strtolower((string) $request->headers->get('Content-Type')), 'application/json') || strlen($raw) > 32768) {
                throw PublicationAuthorityMappingException::malformed();
            }
            try { $body = json_decode($raw, true, 16, JSON_THROW_ON_ERROR); }
            catch (\JsonException) { throw PublicationAuthorityMappingException::malformed(); }
            if (!is_array($body) || array_is_list($body) || array_diff(array_keys($body), ['expectedVersion', 'mappings']) !== []
                || !is_string($body['expectedVersion'] ?? null) || !array_key_exists('mappings', $body)) {
                throw PublicationAuthorityMappingException::malformed();
            }
            return $this->store->update($projectId, $this->actor($request), $body['expectedVersion'], $body['mappings']);
        });
    }

    /** @param callable():array<string,mixed> $operation */
    private function execute(callable $operation): JsonResponse
    {
        try { return $this->privateJson($operation(), Response::HTTP_OK); }
        catch (PublicationAuthorityMappingException $exception) {
            $payload = ['error' => $exception->reasonCode];
            if ($exception->currentVersion !== null) { $payload['currentVersion'] = $exception->currentVersion; }
            return $this->privateJson($payload, $exception->statusCode);
        } catch (\Throwable) {
            $this->logger->error('Authority mapping request failed.', ['reason' => 'authority_mappings_unavailable']);
            return $this->privateJson(['error' => 'authority_mappings_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    private function actor(Request $request): int
    {
        $actor = $request->attributes->get('yenda.userID');
        if (!is_numeric($actor) || (int) $actor < 1) { throw PublicationAuthorityMappingException::forbidden(); }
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
