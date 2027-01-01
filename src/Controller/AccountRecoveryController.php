<?php

namespace App\Controller;

use App\Security\AccountRecoveryAttemptLimiter;
use App\Security\AccountRecoveryService;
use App\Security\AccountRecoveryTokenStore;
use App\Security\BrowserSessionManager;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Route('/api/browser/account-recovery', name: 'browser_account_recovery_')]
final class AccountRecoveryController extends AbstractController
{
    private const MAX_BODY_BYTES = 16384;
    private const MAX_PASSWORD_LENGTH = 1024;

    public function __construct(
        private readonly BrowserSessionManager $browserSessions,
        private readonly AccountRecoveryAttemptLimiter $attemptLimiter,
        private readonly AccountRecoveryService $recovery,
        private readonly LoggerInterface $logger,
    ) {
    }

    #[Route('', name: 'capability', methods: ['GET'])]
    public function capability(Request $request): JsonResponse
    {
        return $this->noStoreJson([
            'available' => $this->recovery->isAvailable(),
            'expiresInSeconds' => AccountRecoveryTokenStore::TOKEN_TTL_SECONDS,
            'minimumPasswordLength' => 6,
            'csrfToken' => $this->browserSessions->getOrCreateCsrfToken($request),
        ]);
    }

    #[Route('/request', name: 'request', methods: ['POST'])]
    public function requestRecovery(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $payload = $this->parsePayload($request);
        if ($payload === null || !is_string($payload['identifier'] ?? null)) {
            return $this->noStoreJson(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }

        $identifier = trim($payload['identifier']);
        $allowed = $this->attemptLimiter->registerRequest(
            $request->getClientIp() ?? 'unknown',
            $identifier,
        );
        if ($allowed) {
            try {
                $this->recovery->request($identifier);
            } catch (\Throwable $exception) {
                // A public recovery request never reveals whether delivery,
                // account lookup, or local security storage failed.
                $this->logger->error('Yenda account recovery request failed.', ['exception' => $exception]);
            }
        }

        return $this->noStoreJson(['status' => 'accepted'], Response::HTTP_ACCEPTED);
    }

    #[Route('/reset', name: 'reset', methods: ['POST'])]
    public function resetPassword(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $payload = $this->parsePayload($request);
        $token = is_array($payload) && is_string($payload['token'] ?? null) ? $payload['token'] : '';
        $password = is_array($payload) && is_string($payload['password'] ?? null) ? $payload['password'] : '';
        if (preg_match('/^[A-Za-z0-9_-]{43}$/D', $token) !== 1
            || mb_strlen($password) < 6
            || mb_strlen($password) > self::MAX_PASSWORD_LENGTH
        ) {
            return $this->noStoreJson(['error' => 'invalid_or_expired_token'], Response::HTTP_BAD_REQUEST);
        }
        if (!$this->recovery->isAvailable()) {
            return $this->noStoreJson(['error' => 'recovery_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        $retryAfter = $this->attemptLimiter->registerReset($request->getClientIp() ?? 'unknown', $token);
        if ($retryAfter > 0) {
            return $this->noStoreJson(
                ['error' => 'rate_limited'],
                Response::HTTP_TOO_MANY_REQUESTS,
                ['Retry-After' => (string) $retryAfter, 'X-Yenda-RateLimit-Policy' => 'account-recovery'],
            );
        }

        try {
            $changed = $this->recovery->reset($token, $password);
        } catch (\Throwable $exception) {
            $this->logger->error('Yenda account recovery reset failed.', ['exception' => $exception]);

            return $this->noStoreJson(['error' => 'recovery_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (!$changed) {
            return $this->noStoreJson(['error' => 'invalid_or_expired_token'], Response::HTTP_BAD_REQUEST);
        }

        return $this->noStoreJson(['status' => 'password_changed']);
    }

    private function parsePayload(Request $request): ?array
    {
        if (strlen($request->getContent()) > self::MAX_BODY_BYTES) {
            return null;
        }
        try {
            $payload = json_decode($request->getContent(), true, 8, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        return is_array($payload) && !array_is_list($payload) ? $payload : null;
    }

    private function csrfFailure(): JsonResponse
    {
        return $this->noStoreJson(
            ['error' => 'csrf_validation_failed'],
            Response::HTTP_FORBIDDEN,
            ['X-Yenda-CSRF' => 'invalid'],
        );
    }

    private function noStoreJson(array $data, int $status = Response::HTTP_OK, array $headers = []): JsonResponse
    {
        $response = new JsonResponse($data, $status, $headers);
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('Vary', 'Cookie');

        return $response;
    }
}
