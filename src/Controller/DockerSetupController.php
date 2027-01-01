<?php

declare(strict_types=1);

namespace App\Controller;

use App\Entity\legacy\YLUser;
use App\Security\BrowserMfaStore;
use App\Security\BrowserPasskeyStore;
use App\Security\BrowserSessionManager;
use App\Security\DockerSetupAccessGate;
use App\Security\DockerSetupAttemptLimiter;
use App\Service\DockerInstallationStateStore;
use App\Service\DockerRuntimeReadiness;
use App\Service\DockerSetupInputValidator;
use App\Service\DockerSetupRequestStore;
use App\Service\YendaReleaseVersion;
use Psr\Log\LoggerInterface;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Routing\Attribute\Route;

#[Route('/api/setup', name: 'docker_setup_')]
final class DockerSetupController
{
    private const MAX_BODY_BYTES = 16_384;

    public function __construct(
        private readonly DockerRuntimeReadiness $readiness,
        private readonly DockerInstallationStateStore $installation,
        private readonly DockerSetupRequestStore $requests,
        private readonly DockerSetupInputValidator $validator,
        private readonly DockerSetupAccessGate $access,
        private readonly DockerSetupAttemptLimiter $limiter,
        private readonly BrowserSessionManager $browserSessions,
        private readonly BrowserMfaStore $browserMfa,
        private readonly BrowserPasskeyStore $browserPasskeys,
        private readonly LoggerInterface $logger,
    ) {}

    #[Route('', name: 'status', methods: ['GET'])]
    public function status(Request $request): JsonResponse
    {
        if (!$this->readiness->isDockerMode()) {
            return $this->response(['error' => 'not_found'], Response::HTTP_NOT_FOUND);
        }
        $state = $this->installation->read();
        $name = (string) ($state['state'] ?? DockerInstallationStateStore::INCOMPATIBLE);
        $available = in_array($name, [
            DockerInstallationStateStore::UNPROVISIONED,
            DockerInstallationStateStore::CLAIMABLE,
            DockerInstallationStateStore::PROVISIONING,
        ], true);
        $payload = [
            'profile' => 'yenda-docker-setup-http-v1',
            'available' => $available,
            'state' => strtolower($name),
            'phase' => is_string($state['phase'] ?? null) ? $state['phase'] : null,
            'proofRequired' => $this->access->proofRequired($request),
            'csrfToken' => $available ? $this->browserSessions->getOrCreateCsrfToken($request) : null,
            'passwordPolicy' => [
                'minimumLength' => DockerSetupInputValidator::MIN_PASSWORD_LENGTH,
                'maximumBytes' => DockerSetupInputValidator::MAX_PASSWORD_BYTES,
            ],
            'accountSecurity' => [
                'mfaAvailable' => $this->browserMfa->isAvailable(),
                'passkeysAvailable' => $this->browserPasskeys->isAvailable(),
            ],
            'maximumLanguages' => DockerSetupInputValidator::MAX_LANGUAGES,
            'version' => YendaReleaseVersion::VERSION,
            'build' => YendaReleaseVersion::BUILD,
        ];
        if (in_array($name, [DockerInstallationStateStore::CLAIMABLE, DockerInstallationStateStore::RECOVERY_REQUIRED], true)
            && is_string($state['failureCode'] ?? null)
        ) {
            $payload['failureCode'] = $state['failureCode'];
            $payload['correlationId'] = is_string($state['correlationId'] ?? null) ? $state['correlationId'] : null;
        }

        return $this->response($payload);
    }

    #[Route('', name: 'complete', methods: ['POST'])]
    public function complete(Request $request): JsonResponse
    {
        if (!$this->readiness->isDockerMode()) {
            return $this->response(['error' => 'not_found'], Response::HTTP_NOT_FOUND);
        }
        if (!$this->browserSessions->isCsrfTokenValid($request)) {
            return $this->response(['error' => 'csrf_validation_failed'], Response::HTTP_FORBIDDEN);
        }
        if (($this->installation->read()['state'] ?? null) !== DockerInstallationStateStore::CLAIMABLE) {
            return $this->stateConflict();
        }
        if (strlen($request->getContent()) > self::MAX_BODY_BYTES) {
            return $this->response(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }
        $retryAfter = $this->limiter->register($request->getClientIp() ?? 'unknown');
        if ($retryAfter > 0) {
            return $this->response(['error' => 'rate_limited'], Response::HTTP_TOO_MANY_REQUESTS, [
                'Retry-After' => (string) $retryAfter,
                'X-Yenda-RateLimit-Policy' => 'docker-setup',
            ]);
        }
        try {
            $payload = json_decode($request->getContent(), true, 16, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            $payload = null;
        }
        if (!is_array($payload) || array_is_list($payload)) {
            return $this->response(['error' => 'invalid_request'], Response::HTTP_BAD_REQUEST);
        }
        $authorization = $this->access->authorize($request, $payload['setupProof'] ?? null);
        if (!$authorization['allowed']) {
            return $this->response(['error' => $authorization['error']], Response::HTTP_FORBIDDEN);
        }
        $validation = $this->validator->validate($payload);
        if (!$validation['valid'] || !isset($validation['values'])) {
            return $this->response(['error' => 'validation_failed', 'fields' => $validation['errors']], Response::HTTP_UNPROCESSABLE_ENTITY);
        }
        $values = $validation['values'];
        $preparedUser = new YLUser($values['firstName'], $values['lastName'], $values['email'], 'sysop', $values['password']);
        $requestPayload = [
            'firstName' => $values['firstName'],
            'lastName' => $values['lastName'],
            'email' => $values['email'],
            'passwordSalt' => $preparedUser->getSalt(),
            'passwordHash' => $preparedUser->getPasswordHash(),
            'projectTitle' => $values['projectTitle'],
            'defaultLanguage' => $values['defaultLanguage'],
            'additionalLanguages' => $values['additionalLanguages'],
        ];
        unset($values['password'], $preparedUser);

        try {
            $requestID = $this->installation->locked(function () use ($requestPayload): string {
                $state = $this->installation->read();
                if (($state['state'] ?? null) !== DockerInstallationStateStore::CLAIMABLE) {
                    throw new \DomainException('not_claimable');
                }
                $probe = $this->readiness->probe();
                if (($probe['state'] ?? null) !== 'claimable' && ($probe['state'] ?? null) !== 'unclaimed') {
                    throw new \DomainException('not_claimable');
                }
                $requestID = $this->requests->create($requestPayload);
                $this->installation->write([
                    'profile' => DockerInstallationStateStore::PROFILE,
                    'state' => DockerInstallationStateStore::CLAIMABLE,
                    'phase' => 'queued',
                    'requestId' => $requestID,
                ]);

                return $requestID;
            });
        } catch (\DomainException) {
            return $this->stateConflict();
        } catch (\Throwable $exception) {
            $correlationID = bin2hex(random_bytes(16));
            $this->logger->error('Docker first-run request could not be queued.', [
                'correlationID' => $correlationID,
                'exception' => $exception,
            ]);
            return $this->response(
                ['error' => 'setup_unavailable', 'correlationId' => $correlationID],
                Response::HTTP_SERVICE_UNAVAILABLE,
            );
        }

        return $this->response(['status' => 'accepted', 'requestId' => $requestID], Response::HTTP_ACCEPTED);
    }

    private function stateConflict(): JsonResponse
    {
        $state = (string) ($this->installation->read()['state'] ?? DockerInstallationStateStore::INCOMPATIBLE);
        $status = $state === DockerInstallationStateStore::UNPROVISIONED
            ? Response::HTTP_SERVICE_UNAVAILABLE
            : Response::HTTP_CONFLICT;

        return $this->response(['error' => 'setup_not_claimable', 'state' => strtolower($state)], $status, ['Retry-After' => '2']);
    }

    /** @param array<string, mixed> $payload @param array<string, string> $headers */
    private function response(array $payload, int $status = 200, array $headers = []): JsonResponse
    {
        $response = new JsonResponse($payload, $status, $headers);
        $response->headers->set('Cache-Control', 'no-store, private, max-age=0');
        $response->headers->set('Pragma', 'no-cache');
        $response->headers->set('X-Content-Type-Options', 'nosniff');

        return $response;
    }
}
