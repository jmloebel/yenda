<?php

namespace App\Security;

use App\Entity\legacy\YLUser;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\HttpFoundation\Request;

final class BrowserMfaChallengeManager
{
    public const CHALLENGE_TTL_SECONDS = 300;
    private const SESSION_KEY = 'yenda.browser_mfa_challenge';
    private const MAX_LOCAL_ATTEMPTS = 5;

    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly BrowserMfaStore $mfa,
        private readonly BrowserSessionRevocationStore $sessionRevocations,
        private readonly BrowserMfaAttemptLimiter $attemptLimiter,
    ) {
    }

    /** @return array{challengeId: string, expiresAt: int} */
    public function issue(Request $request, YLUser $user): array
    {
        if (!$this->mfa->isEnabled($user)) {
            throw new \LogicException('Cannot issue an MFA challenge for an account without MFA.');
        }

        $challengeID = rtrim(strtr(base64_encode(random_bytes(24)), '+/', '-_'), '=');
        $expiresAt = time() + self::CHALLENGE_TTL_SECONDS;
        $request->getSession()->set(self::SESSION_KEY, [
            'schemaVersion' => 1,
            'challengeID' => $challengeID,
            'userID' => $user->getId(),
            'securityVersion' => $this->sessionRevocations->currentVersion($user->getId()),
            'expiresAt' => $expiresAt,
            'attempts' => 0,
        ]);

        return ['challengeId' => $challengeID, 'expiresAt' => $expiresAt];
    }

    /**
     * @return array{status: 'accepted'|'invalid'|'expired'|'limited'|'unavailable', user?: YLUser, method?: string, recoveryCodesRemaining?: int, retryAfter?: int}
     */
    public function complete(Request $request, string $challengeID, string $credential): array
    {
        if (preg_match('/^[A-Za-z0-9_-]{32}$/D', $challengeID) !== 1) {
            return ['status' => 'invalid'];
        }
        $clientIdentifier = $request->getClientIp() ?? 'unknown';
        $retryAfter = $this->attemptLimiter->getChallengeRetryAfter($clientIdentifier, $challengeID);
        if ($retryAfter > 0) {
            return ['status' => 'limited', 'retryAfter' => $retryAfter];
        }

        $session = $request->getSession();
        $record = $session->get(self::SESSION_KEY);
        if (!$this->isValidRecord($record) || !hash_equals($record['challengeID'], $challengeID)) {
            $retryAfter = $this->attemptLimiter->registerChallengeFailure($clientIdentifier, $challengeID);

            return $retryAfter > 0
                ? ['status' => 'limited', 'retryAfter' => $retryAfter]
                : ['status' => 'invalid'];
        }
        if ($record['expiresAt'] <= time()) {
            $session->remove(self::SESSION_KEY);

            return ['status' => 'expired'];
        }
        ++$record['attempts'];
        $exhausted = $record['attempts'] >= self::MAX_LOCAL_ATTEMPTS;
        if ($exhausted) {
            $session->remove(self::SESSION_KEY);
        } else {
            $session->set(self::SESSION_KEY, $record);
        }

        try {
            $user = $this->getEntityManager()->find(YLUser::class, $record['userID']);
            if (!$user instanceof YLUser
                || !hash_equals(
                    $record['securityVersion'],
                    $this->sessionRevocations->currentVersion($user->getId()),
                )
                || !$this->mfa->isEnabled($user)
            ) {
                $session->remove(self::SESSION_KEY);

                return ['status' => 'invalid'];
            }
            $verification = $this->mfa->verify($user, $credential);
        } catch (\Throwable) {
            $session->remove(self::SESSION_KEY);

            return ['status' => 'unavailable'];
        }
        if ($verification === null) {
            $retryAfter = $this->attemptLimiter->registerChallengeFailure($clientIdentifier, $challengeID);
            if ($exhausted) {
                return ['status' => 'expired'];
            }
            if ($retryAfter > 0) {
                return ['status' => 'limited', 'retryAfter' => $retryAfter];
            }

            return ['status' => 'invalid'];
        }

        $session->remove(self::SESSION_KEY);

        return [
            'status' => 'accepted',
            'user' => $user,
            'method' => $verification['method'],
            'recoveryCodesRemaining' => $verification['recoveryCodesRemaining'],
        ];
    }

    public function clear(Request $request): void
    {
        $request->getSession()->remove(self::SESSION_KEY);
    }

    private function isValidRecord(mixed $record): bool
    {
        return is_array($record)
            && ($record['schemaVersion'] ?? null) === 1
            && is_string($record['challengeID'] ?? null)
            && preg_match('/^[A-Za-z0-9_-]{32}$/D', $record['challengeID']) === 1
            && is_int($record['userID'] ?? null)
            && $record['userID'] > 0
            && is_string($record['securityVersion'] ?? null)
            && preg_match('/^(?:initial|[a-f0-9]{64})$/D', $record['securityVersion']) === 1
            && is_int($record['expiresAt'] ?? null)
            && is_int($record['attempts'] ?? null)
            && $record['attempts'] >= 0
            && $record['attempts'] <= self::MAX_LOCAL_ATTEMPTS;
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
