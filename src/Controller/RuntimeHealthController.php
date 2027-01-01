<?php

declare(strict_types=1);

namespace App\Controller;

use App\Service\DockerRuntimeReadiness;
use App\Service\YendaReleaseVersion;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\Routing\Attribute\Route;

#[Route('/health', name: 'runtime_health_')]
final class RuntimeHealthController
{
    public function __construct(private readonly DockerRuntimeReadiness $readiness) {}

    #[Route('/live', name: 'live', methods: ['GET'])]
    public function live(): JsonResponse
    {
        return $this->response([
            'profile' => 'yenda-runtime-health-v1',
            'status' => 'alive',
            'version' => YendaReleaseVersion::VERSION,
            'build' => YendaReleaseVersion::BUILD,
        ]);
    }

    #[Route('/ready', name: 'ready', methods: ['GET'])]
    public function ready(): JsonResponse
    {
        $probe = $this->readiness->probe();
        $response = $this->response([
            'profile' => 'yenda-runtime-readiness-v1',
            'status' => $probe['state'],
            'database' => $probe['database'],
            'setupRequired' => $probe['setupRequired'],
            'version' => YendaReleaseVersion::VERSION,
            'build' => YendaReleaseVersion::BUILD,
        ], $probe['ready'] ? 200 : 503);
        if (!$probe['ready']) { $response->headers->set('Retry-After', '5'); }
        return $response;
    }

    private function response(array $payload, int $status = 200): JsonResponse
    {
        $response = new JsonResponse($payload, $status);
        $response->headers->set('Cache-Control', 'no-store, max-age=0');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        return $response;
    }
}
