<?php

namespace App\Controller;

use App\Attribute\Secured;
use App\Attribute\SysopRequired;
use App\Entity\legacy\YLUser;
use App\Security\AccountSecurityEventStore;
use App\Security\BrowserMfaStore;
use App\Security\BrowserPasskeyStore;
use App\Security\BrowserSessionRevocationStore;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Secured]
#[Route('/api/legacy/account-security', name: 'legacy_account_security_')]
final class AccountSecurityController extends AbstractController
{
    public function __construct(
        private readonly AccountSecurityEventStore $securityEvents,
        private readonly BrowserMfaStore $mfa,
        private readonly BrowserPasskeyStore $passkeys,
        private readonly BrowserSessionRevocationStore $sessionRevocations,
        private readonly ManagerRegistry $doctrine,
        private readonly LoggerInterface $logger,
    ) {
    }

    #[Route('/events', name: 'events', methods: ['GET'])]
    #[SysopRequired]
    public function events(): JsonResponse
    {
        $response = $this->json($this->securityEvents->readRecent());
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');

        return $response;
    }

    #[Route('/mfa', name: 'mfa', methods: ['GET'])]
    #[SysopRequired]
    public function mfa(): JsonResponse
    {
        $items = [];
        foreach ($this->getEntityManager()->getRepository(YLUser::class)->findAll() as $user) {
            if (!$user instanceof YLUser) {
                continue;
            }
            try {
                $status = $this->mfa->status($user);
                $items[] = [
                    'userID' => $user->getId(),
                    'enabled' => $status['enabled'],
                    'recoveryCodesRemaining' => $status['recoveryCodesRemaining'],
                    'unavailable' => !$status['available'] && $status['enabled'],
                ];
            } catch (\Throwable $exception) {
                // Treat an unreadable record as enrolled. Reporting it as
                // disabled could encourage an operator to overlook a locked account.
                $items[] = [
                    'userID' => $user->getId(),
                    'enabled' => true,
                    'recoveryCodesRemaining' => 0,
                    'unavailable' => true,
                ];
                $this->logger->error('Could not inspect browser MFA state for the sysop overview.', [
                    'userID' => $user->getId(),
                    'exception' => $exception,
                ]);
            }
        }

        return $this->noStoreJson(['available' => $this->mfa->isAvailable(), 'items' => $items]);
    }

    #[Route('/mfa/{userID}', name: 'reset_mfa', requirements: ['userID' => '\\d+'], methods: ['DELETE'])]
    #[SysopRequired]
    public function resetMfa(Request $request, int $userID): JsonResponse
    {
        $actor = $request->attributes->get('yenda.user');
        if ($actor instanceof YLUser && $actor->getId() === $userID) {
            return $this->noStoreJson(['error' => 'self_management_required'], Response::HTTP_CONFLICT);
        }
        $user = $this->getEntityManager()->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->noStoreJson(['error' => 'user_not_found'], Response::HTTP_NOT_FOUND);
        }
        if (strlen($request->getContent()) > 16384) {
            return $this->noStoreJson(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }
        $payload = json_decode($request->getContent(), true, 8);
        $confirmation = is_array($payload) && is_string($payload['confirmation'] ?? null)
            ? trim($payload['confirmation'])
            : '';
        if (!hash_equals($user->getUserName(), $confirmation)) {
            return $this->noStoreJson(['error' => 'confirmation_required'], Response::HTTP_BAD_REQUEST);
        }
        if (!$this->mfa->isAvailable()) {
            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        try {
            $this->sessionRevocations->revokeAllForUser($user->getId());
            if (!$this->mfa->disable($user)) {
                return $this->noStoreJson(['status' => 'not_enabled']);
            }
        } catch (\Throwable $exception) {
            $this->logger->error('Could not reset browser MFA from the sysop interface.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        try {
            $this->securityEvents->record('mfa_sysop_reset', 'sysop', 'success', $user->getId(), $user->getUserName());
        } catch (\Throwable $exception) {
            // The security change already succeeded. Never tell the operator it
            // failed merely because the bounded evidence store is unavailable.
            $this->logger->warning('Browser MFA was reset but its audit entry could not be written.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);
        }

        return $this->noStoreJson(['status' => 'disabled']);
    }

    #[Route('/passkeys', name: 'passkeys', methods: ['GET'])]
    #[SysopRequired]
    public function passkeys(): JsonResponse
    {
        $items = [];
        foreach ($this->getEntityManager()->getRepository(YLUser::class)->findAll() as $user) {
            if (!$user instanceof YLUser) {
                continue;
            }
            try {
                $status = $this->passkeys->status($user);
                $items[] = [
                    'userID' => $user->getId(),
                    'credentialCount' => count($status['credentials']),
                    'unavailable' => false,
                ];
            } catch (\Throwable $exception) {
                $items[] = ['userID' => $user->getId(), 'credentialCount' => 0, 'unavailable' => true];
                $this->logger->error('Could not inspect browser passkey state for the sysop overview.', [
                    'userID' => $user->getId(),
                    'exception' => $exception,
                ]);
            }
        }

        return $this->noStoreJson(['available' => $this->passkeys->isAvailable(), 'items' => $items]);
    }

    #[Route('/passkeys/{userID}', name: 'reset_passkeys', requirements: ['userID' => '\\d+'], methods: ['DELETE'])]
    #[SysopRequired]
    public function resetPasskeys(Request $request, int $userID): JsonResponse
    {
        $actor = $request->attributes->get('yenda.user');
        if ($actor instanceof YLUser && $actor->getId() === $userID) {
            return $this->noStoreJson(['error' => 'self_management_required'], Response::HTTP_CONFLICT);
        }
        $user = $this->getEntityManager()->find(YLUser::class, $userID);
        if (!$user instanceof YLUser) {
            return $this->noStoreJson(['error' => 'user_not_found'], Response::HTTP_NOT_FOUND);
        }
        if (strlen($request->getContent()) > 16384) {
            return $this->noStoreJson(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }
        $payload = json_decode($request->getContent(), true, 8);
        $confirmation = is_array($payload) && is_string($payload['confirmation'] ?? null)
            ? trim($payload['confirmation'])
            : '';
        if (!hash_equals($user->getUserName(), $confirmation)) {
            return $this->noStoreJson(['error' => 'confirmation_required'], Response::HTTP_BAD_REQUEST);
        }
        if (!$this->passkeys->isAvailable()) {
            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        try {
            $removed = $this->passkeys->removeAll($user);
            if ($removed > 0) {
                $this->sessionRevocations->revokeAllForUser($user->getId());
                try {
                    $this->securityEvents->record('passkey_sysop_reset', 'sysop', 'success', $user->getId(), $user->getUserName());
                } catch (\Throwable $auditException) {
                    $this->logger->warning('Browser passkeys were reset but their audit entry could not be written.', [
                        'userID' => $user->getId(),
                        'exception' => $auditException,
                    ]);
                }
            }

            return $this->noStoreJson(['status' => $removed > 0 ? 'removed' : 'not_registered', 'removed' => $removed]);
        } catch (\Throwable $exception) {
            $this->logger->error('Could not reset browser passkeys from the sysop interface.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    private function noStoreJson(array $data, int $status = Response::HTTP_OK): JsonResponse
    {
        $response = $this->json($data, $status);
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
