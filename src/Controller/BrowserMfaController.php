<?php

namespace App\Controller;

use App\Attribute\Secured;
use App\Entity\legacy\YLUser;
use App\Security\AccountSecurityEventStore;
use App\Security\BrowserMfaAttemptLimiter;
use App\Security\BrowserMfaStore;
use App\Security\BrowserSessionManager;
use App\Security\BrowserSessionRevocationStore;
use App\Security\LegacyAuthenticationResult;
use App\Security\LegacyCredentialAuthenticator;
use Endroid\QrCode\Encoding\Encoding;
use Endroid\QrCode\ErrorCorrectionLevel;
use Endroid\QrCode\QrCode;
use Endroid\QrCode\RoundBlockSizeMode;
use Endroid\QrCode\Writer\SvgWriter;
use Psr\Log\LoggerInterface;
use Symfony\Bundle\FrameworkBundle\Controller\AbstractController;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Secured]
#[Route('/api/browser/mfa', name: 'browser_mfa_')]
final class BrowserMfaController extends AbstractController
{
    private const ENROLLMENT_KEY = 'yenda.browser_mfa_enrollment';
    private const ENROLLMENT_TTL_SECONDS = 600;
    private const MAX_BODY_BYTES = 16384;

    public function __construct(
        private readonly BrowserMfaStore $mfa,
        private readonly BrowserMfaAttemptLimiter $attemptLimiter,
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
            return $this->noStoreJson($this->mfa->status($this->currentUser($request)));
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not read browser MFA status.', $request, $exception);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
    }

    #[Route('/enrollment', name: 'begin_enrollment', methods: ['POST'])]
    public function beginEnrollment(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $user = $this->currentUser($request);
        if (!$this->mfa->isAvailable()) {
            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        try {
            if ($this->mfa->isEnabled($user)) {
                return $this->noStoreJson(['error' => 'mfa_already_enabled'], Response::HTTP_CONFLICT);
            }
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not inspect browser MFA enrollment.', $request, $exception);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        $payload = $this->parsePayload($request);
        $password = is_array($payload) && is_string($payload['password'] ?? null) ? $payload['password'] : '';
        $authenticationFailure = $this->verifyCurrentPassword($request, $user, $password);
        if ($authenticationFailure instanceof JsonResponse) {
            return $authenticationFailure;
        }

        $secret = $this->mfa->createSecret();
        $enrollmentID = rtrim(strtr(base64_encode(random_bytes(24)), '+/', '-_'), '=');
        $expiresAt = time() + self::ENROLLMENT_TTL_SECONDS;
        $request->getSession()->set(self::ENROLLMENT_KEY, [
            'schemaVersion' => 1,
            'enrollmentID' => $enrollmentID,
            'userID' => $user->getId(),
            'secret' => $secret,
            'securityVersion' => $this->sessionRevocations->currentVersion($user->getId()),
            'expiresAt' => $expiresAt,
        ]);
        $uri = $this->totpUri($user, $secret);
        $qrCode = new QrCode(
            data: $uri,
            encoding: new Encoding('UTF-8'),
            errorCorrectionLevel: ErrorCorrectionLevel::Medium,
            size: 240,
            margin: 12,
            roundBlockSizeMode: RoundBlockSizeMode::Margin,
        );
        $qrDataUri = (new SvgWriter())->write($qrCode)->getDataUri();

        return $this->noStoreJson([
            'enrollmentId' => $enrollmentID,
            'expiresAt' => $expiresAt,
            'secret' => $secret,
            'otpauthUri' => $uri,
            'qrDataUri' => $qrDataUri,
        ], Response::HTTP_CREATED);
    }

    #[Route('/enrollment/confirm', name: 'confirm_enrollment', methods: ['POST'])]
    public function confirmEnrollment(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $payload = $this->parsePayload($request);
        $enrollmentID = is_array($payload) && is_string($payload['enrollmentId'] ?? null)
            ? $payload['enrollmentId']
            : '';
        $code = is_array($payload) && is_string($payload['code'] ?? null) ? $payload['code'] : '';
        $user = $this->currentUser($request);
        if (($retryAfter = $this->managementRetryAfter($request, $user, false)) > 0) {
            return $this->rateLimited($retryAfter);
        }
        if (!$this->mfa->isAvailable()) {
            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        $pending = $request->getSession()->get(self::ENROLLMENT_KEY);
        try {
            $valid = $this->validEnrollment($pending, $user)
                && hash_equals($pending['enrollmentID'], $enrollmentID)
                && $pending['expiresAt'] > time()
                && hash_equals($pending['securityVersion'], $this->sessionRevocations->currentVersion($user->getId()));
        } catch (\Throwable $exception) {
            $request->getSession()->remove(self::ENROLLMENT_KEY);
            $this->logUnavailable('Could not validate browser MFA enrollment.', $request, $exception);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (!$valid) {
            $request->getSession()->remove(self::ENROLLMENT_KEY);
            if (($retryAfter = $this->managementRetryAfter($request, $user, true)) > 0) {
                return $this->rateLimited($retryAfter);
            }

            return $this->noStoreJson(['error' => 'invalid_enrollment'], Response::HTTP_BAD_REQUEST);
        }
        $counter = $this->mfa->verifyTotpSecret($pending['secret'], $code);
        if ($counter === null) {
            if (($retryAfter = $this->managementRetryAfter($request, $user, true)) > 0) {
                return $this->rateLimited($retryAfter);
            }

            return $this->noStoreJson(['error' => 'invalid_mfa_credential'], Response::HTTP_BAD_REQUEST);
        }

        $enabled = false;
        try {
            // Publish the enrollment before rotating sessions. From this point
            // every concurrent browser login sees the MFA gate; rotating first
            // would leave a narrow password-only session race.
            $recoveryCodes = $this->mfa->enable($user, $pending['secret'], $counter);
            $enabled = true;
            $this->sessionRevocations->revokeAllForUser($user->getId());
            $request->getSession()->remove(self::ENROLLMENT_KEY);
            $session = $this->browserSessions->start($request, $user);
            $this->recordBestEffort('mfa_enabled', 'self', $user);
        } catch (\Throwable $exception) {
            if ($enabled) {
                try {
                    // Recovery codes have not been disclosed yet, so a failed
                    // session rotation must restore the pre-enrollment state.
                    $this->mfa->disable($user);
                } catch (\Throwable $rollbackException) {
                    $this->logger->critical('Browser MFA enrollment rollback failed.', [
                        'userID' => $user->getId(),
                        'exception' => $rollbackException,
                    ]);
                }
            }
            $this->logger->error('Could not complete browser MFA enrollment.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        return $this->noStoreJson([
            'status' => 'enabled',
            'recoveryCodes' => $recoveryCodes,
            'session' => $session,
        ]);
    }

    #[Route('/recovery-codes', name: 'recovery_codes', methods: ['POST'])]
    public function regenerateRecoveryCodes(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $payload = $this->parsePayload($request);
        $user = $this->currentUser($request);
        $password = is_array($payload) && is_string($payload['password'] ?? null) ? $payload['password'] : '';
        $credential = is_array($payload) && is_string($payload['credential'] ?? null) ? $payload['credential'] : '';
        if (!$this->mfa->isAvailable()) {
            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (($retryAfter = $this->managementRetryAfter($request, $user, false)) > 0) {
            return $this->rateLimited($retryAfter);
        }
        if (($failure = $this->verifyCurrentPassword($request, $user, $password)) instanceof JsonResponse) {
            return $failure;
        }
        try {
            $verification = $this->mfa->verify($user, $credential);
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not verify browser MFA for recovery-code rotation.', $request, $exception);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if ($verification === null) {
            if (($retryAfter = $this->managementRetryAfter($request, $user, true)) > 0) {
                return $this->rateLimited($retryAfter);
            }

            return $this->noStoreJson(['error' => 'invalid_mfa_credential'], Response::HTTP_FORBIDDEN);
        }

        try {
            $this->sessionRevocations->revokeAllForUser($user->getId());
            $codes = $this->mfa->regenerateRecoveryCodes($user);
            $session = $this->browserSessions->start($request, $user);
            $this->recordBestEffort('mfa_recovery_codes_regenerated', 'self', $user);
        } catch (\Throwable $exception) {
            $this->logger->error('Could not regenerate browser MFA recovery codes.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        return $this->noStoreJson(['recoveryCodes' => $codes, 'session' => $session]);
    }

    #[Route('', name: 'disable', methods: ['DELETE'])]
    public function disable(Request $request): JsonResponse
    {
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->csrfFailure();
        }
        $payload = $this->parsePayload($request);
        $user = $this->currentUser($request);
        $password = is_array($payload) && is_string($payload['password'] ?? null) ? $payload['password'] : '';
        $credential = is_array($payload) && is_string($payload['credential'] ?? null) ? $payload['credential'] : '';
        if (!$this->mfa->isAvailable()) {
            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (($retryAfter = $this->managementRetryAfter($request, $user, false)) > 0) {
            return $this->rateLimited($retryAfter);
        }
        if (($failure = $this->verifyCurrentPassword($request, $user, $password)) instanceof JsonResponse) {
            return $failure;
        }
        try {
            $verified = $this->mfa->verify($user, $credential) !== null;
        } catch (\Throwable $exception) {
            $this->logUnavailable('Could not verify browser MFA before disabling it.', $request, $exception);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }
        if (!$verified) {
            if (($retryAfter = $this->managementRetryAfter($request, $user, true)) > 0) {
                return $this->rateLimited($retryAfter);
            }

            return $this->noStoreJson(['error' => 'invalid_mfa_credential'], Response::HTTP_FORBIDDEN);
        }

        try {
            $this->sessionRevocations->revokeAllForUser($user->getId());
            if (!$this->mfa->disable($user)) {
                return $this->noStoreJson(['error' => 'mfa_not_enabled'], Response::HTTP_CONFLICT);
            }
            $session = $this->browserSessions->start($request, $user);
            $this->recordBestEffort('mfa_disabled', 'self', $user);
        } catch (\Throwable $exception) {
            $this->logger->error('Could not disable browser MFA.', [
                'userID' => $user->getId(),
                'exception' => $exception,
            ]);

            return $this->noStoreJson(['error' => 'mfa_unavailable'], Response::HTTP_SERVICE_UNAVAILABLE);
        }

        return $this->noStoreJson(['status' => 'disabled', 'session' => $session]);
    }

    private function verifyCurrentPassword(Request $request, YLUser $user, string $password): ?JsonResponse
    {
        $result = $this->credentials->authenticate(
            $user->getUserName(),
            $password,
            $request->getClientIp() ?? 'unknown',
        );
        if (!$result->isAuthenticated() || $result->user?->getId() !== $user->getId()) {
            return $result->isRateLimited()
                ? $this->rateLimited($result->retryAfter)
                : $this->noStoreJson(['error' => 'current_password_invalid'], Response::HTTP_FORBIDDEN);
        }

        return null;
    }

    private function managementRetryAfter(Request $request, YLUser $user, bool $registerFailure): int
    {
        $clientIdentifier = $request->getClientIp() ?? 'unknown';

        return $registerFailure
            ? $this->attemptLimiter->registerManagementFailure($clientIdentifier, $user->getId())
            : $this->attemptLimiter->getManagementRetryAfter($clientIdentifier, $user->getId());
    }

    private function currentUser(Request $request): YLUser
    {
        $user = $request->attributes->get('yenda.user');
        if (!$user instanceof YLUser) {
            throw $this->createAccessDeniedException();
        }

        return $user;
    }

    private function validEnrollment(mixed $record, YLUser $user): bool
    {
        return is_array($record)
            && ($record['schemaVersion'] ?? null) === 1
            && ($record['userID'] ?? null) === $user->getId()
            && is_string($record['enrollmentID'] ?? null)
            && preg_match('/^[A-Za-z0-9_-]{32}$/D', $record['enrollmentID']) === 1
            && is_string($record['secret'] ?? null)
            && preg_match('/^[A-Z2-7]{32}$/D', $record['secret']) === 1
            && is_string($record['securityVersion'] ?? null)
            && preg_match('/^(?:initial|[a-f0-9]{64})$/D', $record['securityVersion']) === 1
            && is_int($record['expiresAt'] ?? null);
    }

    private function totpUri(YLUser $user, string $secret): string
    {
        $issuer = 'Yenda';
        $label = rawurlencode($issuer.':'.$user->getUserName());

        return 'otpauth://totp/'.$label.'?'.http_build_query([
            'secret' => $secret,
            'issuer' => $issuer,
            'algorithm' => 'SHA1',
            'digits' => 6,
            'period' => BrowserMfaStore::TOTP_PERIOD_SECONDS,
        ], '', '&', PHP_QUERY_RFC3986);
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

    private function rateLimited(int $retryAfter): JsonResponse
    {
        return $this->noStoreJson(
            ['error' => 'rate_limited'],
            Response::HTTP_TOO_MANY_REQUESTS,
            [
                'Retry-After' => (string) max(1, $retryAfter),
                'X-Yenda-RateLimit-Policy' => 'browser-mfa',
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

    private function recordBestEffort(string $action, string $actor, YLUser $user): void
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
