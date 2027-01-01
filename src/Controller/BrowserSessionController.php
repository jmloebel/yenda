<?php

namespace App\Controller;

use App\Entity\legacy\YLRole;
use App\Entity\legacy\YLUser;
use App\Security\BrowserSessionManager;
use App\Security\BrowserMfaChallengeManager;
use App\Security\BrowserMfaStore;
use App\Security\BrowserPasskeyAttemptLimiter;
use App\Security\BrowserPasskeyStore;
use App\Security\AccountSecurityEventStore;
use App\Security\LegacyAuthenticationResult;
use App\Security\LegacyCredentialAuthenticator;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;
use Psr\Log\LoggerInterface;

#[Route('/api/browser/session', name: 'browser_session_')]
final class BrowserSessionController extends AbstractController
{
    private const MAX_LOGIN_BODY_BYTES = 8192;
    private const MAX_PASSKEY_BODY_BYTES = 65_536;
    private const PASSKEY_AUTHENTICATION_KEY = 'yenda.browser_passkey_authentication';

    public function __construct(
        private readonly BrowserSessionManager $browserSessions,
        private readonly LegacyCredentialAuthenticator $credentialAuthenticator,
        private readonly ManagerRegistry $doctrine,
        private readonly BrowserMfaStore $mfa,
        private readonly BrowserMfaChallengeManager $mfaChallenges,
        private readonly BrowserPasskeyStore $passkeys,
        private readonly BrowserPasskeyAttemptLimiter $passkeyAttemptLimiter,
        private readonly AccountSecurityEventStore $securityEvents,
        private readonly LoggerInterface $logger,
    ) {
    }

    #[Route('', name: 'status', methods: ['GET'])]
    public function status(Request $request): JsonResponse
    {
        $user = $this->browserSessions->resolveUser($request, true);
        if (!$user instanceof YLUser) {
            return $this->noStoreJson([
                'authenticated' => false,
                'csrfToken' => $this->browserSessions->getOrCreateCsrfToken($request),
                'passkeysAvailable' => $this->passkeys->isAvailable(),
            ]);
        }

        $session = $this->browserSessions->describe($request);
        if ($session === null) {
            return $this->noStoreJson(['authenticated' => false], Response::HTTP_UNAUTHORIZED);
        }

        return $this->authenticatedResponse($user, $session);
    }

    #[Route('', name: 'login', methods: ['POST'])]
    public function login(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        if (strlen($request->getContent()) > self::MAX_LOGIN_BODY_BYTES) {
            return $this->noStoreJson(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }

        $payload = $this->parsePayload($request);
        if (!is_array($payload)
            || array_is_list($payload)
            || !is_string($payload['username'] ?? null)
            || !is_string($payload['password'] ?? null)
        ) {
            return $this->noStoreJson(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }

        $result = $this->credentialAuthenticator->authenticate(
            $payload['username'],
            $payload['password'],
            $request->getClientIp() ?? 'unknown',
        );
        if (!$result->isAuthenticated()) {
            return $this->authenticationFailure($result);
        }

        try {
            if ($this->mfa->isEnabled($result->user)) {
                $this->browserSessions->clearAuthentication($request);
                $challenge = $this->mfaChallenges->issue($request, $result->user);

                return $this->noStoreJson([
                    'authenticated' => false,
                    'mfaRequired' => true,
                    'challengeId' => $challenge['challengeId'],
                    'expiresAt' => $challenge['expiresAt'],
                    'csrfToken' => $this->browserSessions->getOrCreateCsrfToken($request),
                    'methods' => ['totp', 'recovery_code'],
                ], Response::HTTP_ACCEPTED, ['X-Yenda-Authentication-Mode' => 'mfa-challenge']);
            }
        } catch (\Throwable $exception) {
            $this->logger->error('Browser MFA state prevented secure login completion.', [
                'userID' => $result->user->getId(),
                'exception' => $exception,
            ]);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        $this->mfaChallenges->clear($request);
        $session = $this->browserSessions->start($request, $result->user);

        return $this->authenticatedResponse($result->user, $session);
    }

    #[Route('/passkey/options', name: 'passkey_options', methods: ['POST'])]
    public function passkeyOptions(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        if (!$this->passkeys->isAvailable()) {
            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        $clientIdentifier = $request->getClientIp() ?? 'unknown';
        if (($retryAfter = $this->passkeyAttemptLimiter->authenticationRetryAfter($clientIdentifier)) > 0) {
            return $this->passkeyRateLimited($retryAfter);
        }

        try {
            $options = $this->passkeys->createAuthenticationOptions();
            $optionsJSON = $this->passkeys->serializeOptions($options);
            $ceremonyID = rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
            $expiresAt = time() + BrowserPasskeyStore::CEREMONY_TTL_SECONDS;
            $request->getSession()->set(self::PASSKEY_AUTHENTICATION_KEY, [
                'schemaVersion' => 1,
                'ceremonyID' => $ceremonyID,
                'options' => $optionsJSON,
                'expiresAt' => $expiresAt,
            ]);

            return $this->noStoreJson([
                'ceremonyId' => $ceremonyID,
                'expiresAt' => $expiresAt,
                'publicKey' => json_decode($optionsJSON, true, 32, JSON_THROW_ON_ERROR),
            ], Response::HTTP_CREATED);
        } catch (\Throwable $exception) {
            $this->logger->error('Could not begin browser passkey authentication.', ['exception' => $exception]);

            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    #[Route('/passkey', name: 'passkey', methods: ['POST'])]
    public function completePasskey(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $clientIdentifier = $request->getClientIp() ?? 'unknown';
        if (($retryAfter = $this->passkeyAttemptLimiter->authenticationRetryAfter($clientIdentifier)) > 0) {
            return $this->passkeyRateLimited($retryAfter);
        }
        if (!$this->passkeys->isAvailable()) {
            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        $payload = $this->parsePasskeyPayload($request);
        $ceremonyID = is_array($payload) && is_string($payload['ceremonyId'] ?? null) ? $payload['ceremonyId'] : '';
        $credential = is_array($payload) && is_array($payload['credential'] ?? null) ? $payload['credential'] : null;
        $pending = $request->getSession()->remove(self::PASSKEY_AUTHENTICATION_KEY);

        try {
            if (!is_array($pending)
                || ($pending['schemaVersion'] ?? null) !== 1
                || !is_string($pending['ceremonyID'] ?? null)
                || !hash_equals($pending['ceremonyID'], $ceremonyID)
                || !is_string($pending['options'] ?? null)
                || !is_int($pending['expiresAt'] ?? null)
                || $pending['expiresAt'] <= time()
                || $credential === null
                || !is_string($credential['rawId'] ?? null)
            ) {
                return $this->passkeyAuthenticationFailure($clientIdentifier);
            }
            $rawCredentialID = $this->passkeys->decodeCredentialPublicID($credential['rawId']);
            $stored = $this->passkeys->findCredential($rawCredentialID);
            if ($stored === null) {
                return $this->passkeyAuthenticationFailure($clientIdentifier);
            }
            $user = $this->getEntityManager()->find(YLUser::class, $stored['userID']);
            if (!$user instanceof YLUser) {
                return $this->passkeyAuthenticationFailure($clientIdentifier);
            }
            $options = $this->passkeys->deserializeRequestOptions($pending['options']);
            $this->passkeys->verifyAndUpdateAuthentication(
                $user,
                $rawCredentialID,
                json_encode($credential, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES),
                $options,
            );
            $this->mfaChallenges->clear($request);
            $session = $this->browserSessions->start($request, $user);
            $this->recordSecurityEventBestEffort('passkey_used', 'self', $user);

            return $this->authenticatedResponse($user, $session);
        } catch (\Throwable $exception) {
            $this->logger->warning('Browser passkey authentication response was rejected.', ['exception' => $exception]);

            return $this->passkeyAuthenticationFailure($clientIdentifier);
        }
    }

    #[Route('/mfa', name: 'mfa', methods: ['POST'])]
    public function completeMfa(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $payload = $this->parsePayload($request);
        $challengeID = is_array($payload) && is_string($payload['challengeId'] ?? null)
            ? $payload['challengeId']
            : '';
        $credential = is_array($payload) && is_string($payload['credential'] ?? null)
            ? $payload['credential']
            : '';
        if (strlen($credential) > 64) {
            return $this->noStoreJson(['error' => 'invalid_mfa_credential'], Response::HTTP_BAD_REQUEST);
        }

        $result = $this->mfaChallenges->complete($request, $challengeID, $credential);
        if ($result['status'] === 'limited') {
            return $this->noStoreJson(
                ['error' => 'rate_limited'],
                Response::HTTP_TOO_MANY_REQUESTS,
                [
                    'Retry-After' => (string) $result['retryAfter'],
                    'X-Yenda-RateLimit-Policy' => 'browser-mfa',
                ],
            );
        }
        if ($result['status'] === 'unavailable') {
            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if ($result['status'] === 'expired') {
            return $this->noStoreJson(['error' => 'mfa_challenge_expired'], Response::HTTP_UNAUTHORIZED);
        }
        if ($result['status'] !== 'accepted' || !($result['user'] ?? null) instanceof YLUser) {
            return $this->noStoreJson(['error' => 'invalid_mfa_credential'], Response::HTTP_UNAUTHORIZED);
        }

        $user = $result['user'];
        $session = $this->browserSessions->start($request, $user);
        if (($result['method'] ?? null) === 'recovery_code') {
            $this->recordSecurityEventBestEffort('mfa_recovery_code_used', 'self', $user);
        }

        return $this->authenticatedResponse($user, $session);
    }

    #[Route('', name: 'logout', methods: ['DELETE'])]
    public function logout(Request $request): Response
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }

        $this->browserSessions->logout($request);
        $response = new Response('', Response::HTTP_NO_CONTENT);
        $this->applyNoStoreHeaders($response);

        return $response;
    }

    private function parsePayload(Request $request): ?array
    {
        if (strlen($request->getContent()) > self::MAX_LOGIN_BODY_BYTES) {
            return null;
        }
        try {
            $payload = json_decode($request->getContent(), true, 8, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        return is_array($payload) && !array_is_list($payload) ? $payload : null;
    }

    private function recordSecurityEventBestEffort(string $action, string $actor, YLUser $user): void
    {
        try {
            $this->securityEvents->record($action, $actor, 'success', $user->getId(), $user->getUserName());
        } catch (\Throwable $exception) {
            $this->logger->warning('Could not record browser MFA security evidence.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);
        }
    }

    /** @param array{csrfToken: string, notificationToken: string, expiresAt: int} $session */
    private function authenticatedResponse(YLUser $user, array $session): JsonResponse
    {
        $projectCount = (int) $this->getEntityManager()
            ->createQuery('SELECT COUNT(r.id) FROM '.YLRole::class.' r WHERE r.user = :user')
            ->setParameter('user', $user)
            ->getSingleScalarResult();

        return $this->noStoreJson([
            'authenticated' => true,
            'user' => [
                'id' => $user->getId(),
                'firstName' => $user->getFirstName(),
                'lastName' => $user->getLastName(),
                'userName' => $user->getUserName(),
                'passwordHash' => '#',
                'email' => $user->getEmail(),
            ],
            'projects' => $projectCount,
            'passkeysAvailable' => $this->passkeys->isAvailable(),
            'csrfToken' => $session['csrfToken'],
            'notificationToken' => $session['notificationToken'],
            'expiresAt' => $session['expiresAt'],
        ], headers: ['X-Yenda-Authentication-Mode' => 'session']);
    }

    private function authenticationFailure(LegacyAuthenticationResult $result): JsonResponse
    {
        $status = $result->isRateLimited() ? Response::HTTP_TOO_MANY_REQUESTS : Response::HTTP_UNAUTHORIZED;
        $headers = ['X-Yenda-Authentication' => 'required'];
        if ($result->isRateLimited()) {
            $headers['Retry-After'] = (string) $result->retryAfter;
            $headers['X-Yenda-RateLimit-Policy'] = 'authentication';
        }

        return $this->noStoreJson([], $status, $headers);
    }

    private function parsePasskeyPayload(Request $request): ?array
    {
        if (strlen($request->getContent()) > self::MAX_PASSKEY_BODY_BYTES) {
            return null;
        }
        try {
            $payload = json_decode($request->getContent(), true, 32, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        return is_array($payload) && !array_is_list($payload) ? $payload : null;
    }

    private function passkeyAuthenticationFailure(string $clientIdentifier): JsonResponse
    {
        $retryAfter = $this->passkeyAttemptLimiter->authenticationRetryAfter($clientIdentifier, true);
        if ($retryAfter > 0) {
            return $this->passkeyRateLimited($retryAfter);
        }

        return $this->noStoreJson(['error' => 'passkey_authentication_failed'], Response::HTTP_UNAUTHORIZED);
    }

    private function passkeyRateLimited(int $retryAfter): JsonResponse
    {
        return $this->noStoreJson(
            ['error' => 'rate_limited'],
            Response::HTTP_TOO_MANY_REQUESTS,
            [
                'Retry-After' => (string) max(1, $retryAfter),
                'X-Yenda-RateLimit-Policy' => 'browser-passkey',
            ],
        );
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
        $this->applyNoStoreHeaders($response);

        return $response;
    }

    private function applyNoStoreHeaders(Response $response): void
    {
        $response->headers->set('Cache-Control', 'no-store, private');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('Vary', 'Cookie');
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $entityManager = $this->doctrine->getManager();
        if (!$entityManager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $entityManager;
    }
}
