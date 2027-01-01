<?php

namespace App\Controller;

use App\Attribute\Secured;
use App\Entity\legacy\YLUser;
use App\Security\AccountSecurityEventStore;
use App\Security\BrowserPasskeyAttemptLimiter;
use App\Security\BrowserPasskeyStore;
use App\Security\BrowserSessionManager;
use App\Security\BrowserSessionRevocationStore;
use App\Security\LegacyCredentialAuthenticator;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Secured]
#[Route('/api/browser/passkeys', name: 'browser_passkey_')]
final class BrowserPasskeyController extends AbstractController
{
    private const REGISTRATION_KEY = 'yenda.browser_passkey_registration';
    private const MAX_BODY_BYTES = 65_536;

    public function __construct(
        private readonly BrowserPasskeyStore $passkeys,
        private readonly BrowserPasskeyAttemptLimiter $attemptLimiter,
        private readonly LegacyCredentialAuthenticator $credentials,
        private readonly BrowserSessionRevocationStore $sessionRevocations,
        private readonly BrowserSessionManager $browserSessions,
        private readonly AccountSecurityEventStore $securityEvents,
        private readonly LoggerInterface $logger,
    ) {
    }

    #[Route('', name: 'status', methods: ['GET'])]
    public function status(Request $request): JsonResponse
    {
        try {
            return $this->noStoreJson($this->passkeys->status($this->currentUser($request)));
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not read browser passkey status.', $request, $exception);

            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    #[Route('/registration/options', name: 'registration_options', methods: ['POST'])]
    public function registrationOptions(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $user = $this->currentUser($request);
        if (!$this->passkeys->isAvailable()) {
            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (($retryAfter = $this->attemptLimiter->managementRetryAfter($request->getClientIp() ?? 'unknown', $user->getId())) > 0) {
            return $this->rateLimited($retryAfter);
        }
        $payload = $this->parsePayload($request);
        $password = is_array($payload) && is_string($payload['password'] ?? null) ? $payload['password'] : '';
        $name = is_array($payload) && is_string($payload['name'] ?? null) ? trim($payload['name']) : '';
        if ($name === '' || mb_strlen($name) > 80) {
            return $this->noStoreJson(['error' => 'invalid_name'], Response::HTTP_BAD_REQUEST);
        }
        if (($failure = $this->verifyCurrentPassword($request, $user, $password)) instanceof JsonResponse) {
            return $failure;
        }

        try {
            $options = $this->passkeys->createRegistrationOptions($user);
            $optionsJSON = $this->passkeys->serializeOptions($options);
            $ceremonyID = $this->opaqueID();
            $expiresAt = time() + BrowserPasskeyStore::CEREMONY_TTL_SECONDS;
            $request->getSession()->set(self::REGISTRATION_KEY, [
                'schemaVersion' => 1,
                'ceremonyID' => $ceremonyID,
                'userID' => $user->getId(),
                'name' => $name,
                'options' => $optionsJSON,
                'securityVersion' => $this->sessionRevocations->currentVersion($user->getId()),
                'expiresAt' => $expiresAt,
            ]);

            return $this->noStoreJson([
                'ceremonyId' => $ceremonyID,
                'expiresAt' => $expiresAt,
                'publicKey' => json_decode($optionsJSON, true, 32, JSON_THROW_ON_ERROR),
            ], Response::HTTP_CREATED);
        } catch (\OverflowException) {
            return $this->noStoreJson(['error' => 'passkey_limit_reached'], Response::HTTP_CONFLICT);
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not begin browser passkey registration.', $request, $exception);

            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    #[Route('/registration', name: 'registration', methods: ['POST'])]
    public function register(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $user = $this->currentUser($request);
        if (($retryAfter = $this->attemptLimiter->managementRetryAfter($request->getClientIp() ?? 'unknown', $user->getId())) > 0) {
            return $this->rateLimited($retryAfter);
        }
        $payload = $this->parsePayload($request);
        $ceremonyID = is_array($payload) && is_string($payload['ceremonyId'] ?? null) ? $payload['ceremonyId'] : '';
        $credential = is_array($payload) && is_array($payload['credential'] ?? null) ? $payload['credential'] : null;
        $pending = $request->getSession()->remove(self::REGISTRATION_KEY);
        try {
            $valid = $this->validRegistration($pending, $user)
                && hash_equals($pending['ceremonyID'], $ceremonyID)
                && $pending['expiresAt'] > time()
                && hash_equals($pending['securityVersion'], $this->sessionRevocations->currentVersion($user->getId()));
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not validate browser passkey registration.', $request, $exception);

            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (!$valid || $credential === null) {
            return $this->registrationFailure($request, $user, 'invalid_ceremony');
        }

        $addedCredentialID = null;
        try {
            $options = $this->passkeys->deserializeCreationOptions($pending['options']);
            $credentialRecord = $this->passkeys->verifyRegistration(
                json_encode($credential, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES),
                $options,
            );
            $credentialID = $this->passkeys->addCredential($user, $credentialRecord, $pending['name']);
            $addedCredentialID = $credentialID;
            $this->sessionRevocations->revokeAllForUser($user->getId());
            $session = $this->browserSessions->start($request, $user);
            $this->recordBestEffort('passkey_registered', 'self', $user);

            return $this->noStoreJson(['status' => 'registered', 'credentialId' => $credentialID, 'session' => $session]);
        } catch (\OverflowException) {
            return $this->noStoreJson(['error' => 'passkey_limit_reached'], Response::HTTP_CONFLICT);
        } catch (\Throwable $exception) {
            if (is_string($addedCredentialID)) {
                try {
                    $this->passkeys->removeCredential($user, $addedCredentialID);
                } catch (\Throwable $rollbackException) {
                    $this->logger->critical('Browser passkey registration rollback failed.', [
                        'userID' => $user->getId(),
                        'exception' => $rollbackException,
                    ]);
                }
            }
            $this->logger->warning('Browser passkey registration response was rejected.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return $this->registrationFailure($request, $user, 'invalid_passkey');
        }
    }

    #[Route('/credential', name: 'remove', methods: ['DELETE'])]
    public function remove(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $user = $this->currentUser($request);
        if (($retryAfter = $this->attemptLimiter->managementRetryAfter($request->getClientIp() ?? 'unknown', $user->getId())) > 0) {
            return $this->rateLimited($retryAfter);
        }
        $payload = $this->parsePayload($request);
        $password = is_array($payload) && is_string($payload['password'] ?? null) ? $payload['password'] : '';
        $credentialID = is_array($payload) && is_string($payload['credentialId'] ?? null) ? $payload['credentialId'] : '';
        if (($failure = $this->verifyCurrentPassword($request, $user, $password)) instanceof JsonResponse) {
            return $failure;
        }

        try {
            if (!$this->passkeys->removeCredential($user, $credentialID)) {
                return $this->noStoreJson(['error' => 'credential_not_found'], Response::HTTP_NOT_FOUND);
            }
            $this->sessionRevocations->revokeAllForUser($user->getId());
            $session = $this->browserSessions->start($request, $user);
            $this->recordBestEffort('passkey_removed', 'self', $user);

            return $this->noStoreJson(['status' => 'removed', 'session' => $session]);
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not remove browser passkey.', $request, $exception);

            return $this->noStoreJson(['error' => 'passkeys_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    private function verifyCurrentPassword(Request $request, YLUser $user, string $password): ?JsonResponse
    {
        $result = $this->credentials->authenticate($user->getUserName(), $password, $request->getClientIp() ?? 'unknown');
        if (!$result->isAuthenticated() || $result->user?->getId() !== $user->getId()) {
            if ($result->isRateLimited()) {
                return $this->rateLimited($result->retryAfter);
            }
            $retryAfter = $this->attemptLimiter->managementRetryAfter(
                $request->getClientIp() ?? 'unknown',
                $user->getId(),
                true,
            );

            return $retryAfter > 0
                ? $this->rateLimited($retryAfter)
                : $this->noStoreJson(['error' => 'current_password_invalid'], Response::HTTP_FORBIDDEN);
        }

        return null;
    }

    private function registrationFailure(Request $request, YLUser $user, string $error): JsonResponse
    {
        $retryAfter = $this->attemptLimiter->managementRetryAfter(
            $request->getClientIp() ?? 'unknown',
            $user->getId(),
            true,
        );

        return $retryAfter > 0
            ? $this->rateLimited($retryAfter)
            : $this->noStoreJson(['error' => $error], Response::HTTP_BAD_REQUEST);
    }

    private function validRegistration(mixed $pending, YLUser $user): bool
    {
        return is_array($pending)
            && ($pending['schemaVersion'] ?? null) === 1
            && ($pending['userID'] ?? null) === $user->getId()
            && is_string($pending['ceremonyID'] ?? null)
            && preg_match('/^[A-Za-z0-9_-]{43}$/D', $pending['ceremonyID']) === 1
            && is_string($pending['name'] ?? null) && trim($pending['name']) !== ''
            && is_string($pending['options'] ?? null)
            && is_string($pending['securityVersion'] ?? null)
            && is_int($pending['expiresAt'] ?? null);
    }

    private function currentUser(Request $request): YLUser
    {
        $user = $request->attributes->get('yenda.user');
        if (!$user instanceof YLUser) {
            throw $this->createAccessDeniedException();
        }

        return $user;
    }

    private function parsePayload(Request $request): ?array
    {
        if (strlen($request->getContent()) > self::MAX_BODY_BYTES) {
            return null;
        }
        try {
            $payload = json_decode($request->getContent(), true, 32, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        return is_array($payload) && !array_is_list($payload) ? $payload : null;
    }

    private function opaqueID(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }

    private function rateLimited(int $retryAfter): JsonResponse
    {
        return $this->noStoreJson(
            ['error' => 'rate_limited'],
            Response::HTTP_TOO_MANY_REQUESTS,
            ['Retry-After' => (string) max(1, $retryAfter), 'X-Yenda-RateLimit-Policy' => 'browser-passkey'],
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

    private function recordBestEffort(string $action, string $actor, YLUser $user): void
    {
        try {
            $this->securityEvents->record($action, $actor, 'success', $user->getId(), $user->getUserName());
        } catch (\Throwable $exception) {
            $this->logger->warning('Could not record browser passkey security evidence.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);
        }
    }

    private function logUnavailable(string $message, Request $request, \Throwable $exception): void
    {
        $user = $request->attributes->get('yenda.user');
        $this->logger->error($message, [
            'userID' => $user instanceof YLUser ? $user->getId() : null,
            'exception' => $exception,
        ]);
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
