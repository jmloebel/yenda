<?php

namespace App\Controller;

use App\Attribute\Secured;
use App\Attribute\SysopRequired;
use App\Service\OperationalStatusService;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\Routing\Attribute\Route;

#[Secured]
#[Route('/api/legacy/operations', name: 'legacy_operations_')]
final class OperationalStatusController extends AbstractController
{
    public function __construct(private readonly OperationalStatusService $statusService)
    {
    }

    #[Route('/status', name: 'system_status', methods: ['GET'])]
    #[SysopRequired]
    public function systemStatus(): JsonResponse
    {
        return $this->statusResponse($this->statusService->getSystemStatus());
    }

    #[Route('/status/project/{projectID<\d+>}', name: 'project_status', methods: ['GET'])]
    #[SysopRequired]
    public function projectStatus(int $projectID): JsonResponse
    {
        return $this->statusResponse($this->statusService->getProjectStatus($projectID));
    }

    private function statusResponse(array $status): JsonResponse
    {
        $response = $this->json($status);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');

        return $response;
    }
}
