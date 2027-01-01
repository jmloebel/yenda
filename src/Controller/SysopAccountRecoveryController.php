<?php

namespace App\Controller;

use App\Attribute\Secured;
use App\Attribute\SysopRequired;
use App\Entity\legacy\YLUser;
use App\Security\AccountRecoveryAttemptLimiter;
use App\Security\AccountRecoveryService;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

/** Sysop facade for the existing browser account-recovery workflow. */
#[Secured]
#[Route('/api/legacy/account-security/recovery', name: 'legacy_sysop_account_recovery_')]
final class SysopAccountRecoveryController extends AbstractController
{
    public function __construct(
        private readonly AccountRecoveryService $accountRecovery,
        private readonly AccountRecoveryAttemptLimiter $recoveryAttemptLimiter,
        private readonly ManagerRegistry $doctrine,
    ) {
    }

    #[Route('', name: 'status', methods: ['GET'])]
    #[SysopRequired]
    public function status(): JsonResponse
    {
        return $this->noStoreJson($this->accountRecovery->statusForUsers(
            $this->getEntityManager()->getRepository(YLUser::class)->findAll(),
        ));
    }

    #[Route('/{userID}', name: 'request', requirements: ['userID' => '\\d+'], methods: ['POST'])]
    #[SysopRequired]
    public function request(int $userID): JsonResponse
    {
        $user = $this->getEntityManager()->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->noStoreJson(['error' => 'user_not_found'], Response::HTTP_NOT_FOUND);
        }
        if (!$this->accountRecovery->isAvailable()) {
            return $this->noStoreJson(['error' => 'recovery_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (filter_var($user->getEmail(), FILTER_VALIDATE_EMAIL) === false) {
            return $this->noStoreJson(['error' => 'email_unavailable'], Response::HTTP_CONFLICT);
        }

        $retryAfter = $this->recoveryAttemptLimiter->registerSysopRequest($userID, $user->getUserName());
        if ($retryAfter > 0) {
            return $this->noStoreJson(
                ['error' => 'rate_limited'],
                Response::HTTP_TOO_MANY_REQUESTS,
                ['Retry-After' => (string) $retryAfter, 'X-Yenda-RateLimit-Policy' => 'account-recovery-sysop'],
            );
        }

        $result = $this->accountRecovery->requestForUser($user);
        if (($result['status'] ?? null) !== 'delivered') {
            $status = ($result['status'] ?? null) === 'invalid_email'
                ? Response::HTTP_CONFLICT
                : Response::HTTP_SERVICE_UNAVAILABLE;

            return $this->noStoreJson(['error' => $result['status'] ?? 'delivery_failed'], $status);
        }

        return $this->noStoreJson([
            'status' => 'delivered',
            'expiresAt' => gmdate(DATE_ATOM, (int) $result['expiresAt']),
        ]);
    }

    private function noStoreJson(array $data, int $status = Response::HTTP_OK, array $headers = []): JsonResponse
    {
        $response = $this->json($data, $status, $headers);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('Vary', 'Cookie');

        return $response;
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $manager = $this->doctrine->getManager();
        if (!$manager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $manager;
    }
}
