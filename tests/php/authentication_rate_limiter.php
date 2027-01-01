<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Security\AuthenticationAttemptLimiter;
use Symfony\Component\RateLimiter\RateLimiterFactory;
use Symfony\Component\RateLimiter\Storage\InMemoryStorage;

$storage = new InMemoryStorage();
$limiter = new AuthenticationAttemptLimiter(
    new RateLimiterFactory([
        'id' => 'test_authentication_client',
        'policy' => 'fixed_window',
        'limit' => 30,
        'interval' => '15 minutes',
    ], $storage),
    new RateLimiterFactory([
        'id' => 'test_authentication_identity',
        'policy' => 'fixed_window',
        'limit' => 5,
        'interval' => '15 minutes',
    ], $storage),
    new RateLimiterFactory([
        'id' => 'test_authentication_credential_burst',
        'policy' => 'fixed_window',
        'limit' => 1,
        'interval' => '2 seconds',
    ], $storage),
);

$firstFiveAllowed = true;
for ($attempt = 0; $attempt < 5; ++$attempt) {
    $firstFiveAllowed = $firstFiveAllowed && $limiter->getRetryAfter('192.0.2.10', 'Alice') === 0;
    $firstFiveAllowed = $firstFiveAllowed && $limiter->registerFailure('192.0.2.10', 'Alice', 'guess-'.$attempt) === 0;
}

$blockedRetryAfter = $limiter->getRetryAfter('192.0.2.10', 'alice');
$differentClientAllowed = $limiter->getRetryAfter('192.0.2.11', 'alice') === 0;
$differentIdentityAllowed = $limiter->getRetryAfter('192.0.2.10', 'bob') === 0;

$limiter->resetAfterSuccess('192.0.2.10', 'ALICE');
$resetAfterSuccess = $limiter->getRetryAfter('192.0.2.10', 'alice') === 0;

$identicalCredentialBurstCoalesced = true;
for ($request = 0; $request < 8; ++$request) {
    $identicalCredentialBurstCoalesced = $identicalCredentialBurstCoalesced
        && $limiter->registerFailure('192.0.2.20', 'Carol', 'same-stale-credential') === 0;
}
for ($guess = 0; $guess < 4; ++$guess) {
    $limiter->registerFailure('192.0.2.20', 'Carol', 'new-guess-'.$guess);
}
$identicalCredentialBurstCoalesced = $identicalCredentialBurstCoalesced
    && $limiter->getRetryAfter('192.0.2.20', 'Carol') > 0;

echo json_encode([
    'firstFiveAllowed' => $firstFiveAllowed,
    // Symfony rounds fixed-window deadlines upwards to whole seconds.
    'blocked' => $blockedRetryAfter > 0 && $blockedRetryAfter <= 901,
    'differentClientAllowed' => $differentClientAllowed,
    'differentIdentityAllowed' => $differentIdentityAllowed,
    'resetAfterSuccess' => $resetAfterSuccess,
    'identicalCredentialBurstCoalesced' => $identicalCredentialBurstCoalesced,
], JSON_THROW_ON_ERROR);
