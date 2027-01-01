<?php

declare(strict_types=1);

use App\Security\DockerSetupAccessGate;
use App\Service\DockerInstallationStateStore;
use App\Service\DockerSetupInputValidator;
use App\Service\DockerSetupRequestStore;
use Symfony\Component\HttpFoundation\Request;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$root = sys_get_temp_dir().'/yenda-f5t2-'.bin2hex(random_bytes(8));
if (!mkdir($root, 0700, true) && !is_dir($root)) {
    throw new RuntimeException('Could not create the isolated first-run test directory.');
}

$removeTree = static function (string $path) use (&$removeTree): void {
    if (!is_dir($path)) {
        if (is_file($path) || is_link($path)) { @unlink($path); }
        return;
    }
    foreach (new FilesystemIterator($path) as $item) {
        $removeTree($item->getPathname());
    }
    @rmdir($path);
};

try {
    $key = $root.'/signing-key';
    $proof = $root.'/remote-proof';
    file_put_contents($key, str_repeat('a', 64));
    file_put_contents($proof, str_repeat('b', 64));
    chmod($key, 0400);
    chmod($proof, 0400);

    $state = new DockerInstallationStateStore($root);
    $state->write([
        'profile' => DockerInstallationStateStore::PROFILE,
        'state' => DockerInstallationStateStore::CLAIMABLE,
        'phase' => 'awaiting_setup',
    ]);
    $claimable = $state->read();

    $secretStateRejected = false;
    try {
        $state->write([
            'profile' => DockerInstallationStateStore::PROFILE,
            'state' => DockerInstallationStateStore::CLAIMABLE,
            'password' => 'must-not-persist',
        ]);
    } catch (InvalidArgumentException) {
        $secretStateRejected = true;
    }

    $requests = new DockerSetupRequestStore($state, $key);
    $requestID = $requests->create([
        'firstName' => 'Ada',
        'lastName' => 'Lovelace',
        'email' => 'ada@example.test',
        'passwordSalt' => str_repeat('A', 32),
        'passwordHash' => hash('sha256', str_repeat('A', 32).'correct horse'),
        'projectTitle' => 'First Project',
        'defaultLanguage' => 'en',
        'additionalLanguages' => ['de'],
    ]);
    $authenticatedRequest = $requests->read();
    $requestBytes = (string) file_get_contents($state->requestPath());
    $tampered = json_decode($requestBytes, true, flags: JSON_THROW_ON_ERROR);
    $tampered['payload']['projectTitle'] = 'Seized Project';
    file_put_contents($state->requestPath(), json_encode($tampered, JSON_THROW_ON_ERROR));
    $tamperRejected = false;
    try { $requests->read(); } catch (RuntimeException) { $tamperRejected = true; }
    $requests->remove();

    $validator = new DockerSetupInputValidator();
    $valid = $validator->validate([
        'firstName' => ' Ada ',
        'lastName' => ' Lovelace ',
        'email' => 'ada@example.test',
        'password' => 'correct horse',
        'passwordConfirmation' => 'correct horse',
        'projectTitle' => ' First Project ',
        'defaultLanguage' => 'EN',
        'additionalLanguages' => ['de', 'de', 'en'],
    ]);
    $invalid = $validator->validate([
        'firstName' => '',
        'lastName' => 'User',
        'email' => 'not-an-email',
        'password' => 'short',
        'passwordConfirmation' => 'different',
        'projectTitle' => 'Project',
        'defaultLanguage' => '../de',
        'additionalLanguages' => array_fill(0, 9, 'fr'),
    ]);

    $localRequest = Request::create('http://localhost:8080/api/setup', 'POST', server: [
        'HTTP_ORIGIN' => 'http://localhost:8080',
        'REMOTE_ADDR' => '127.0.0.1',
    ]);
    $localGate = new DockerSetupAccessGate('http://localhost:8080', '127.0.0.1', '');
    $localAuthorization = $localGate->authorize($localRequest, null);

    $remoteRequest = Request::create('https://research.example/api/setup', 'POST', server: [
        'HTTP_ORIGIN' => 'https://research.example',
        'REMOTE_ADDR' => '203.0.113.10',
    ]);
    $remoteGate = new DockerSetupAccessGate('https://research.example', '0.0.0.0', $proof);
    $remoteAuthorization = $remoteGate->authorize($remoteRequest, str_repeat('b', 64));
    $wrongProof = $remoteGate->authorize($remoteRequest, str_repeat('c', 64));
    $insecureRemoteGate = new DockerSetupAccessGate('http://research.example', '0.0.0.0', $proof);
    $insecureRequest = Request::create('http://research.example/api/setup', 'POST', server: [
        'HTTP_ORIGIN' => 'http://research.example',
        'REMOTE_ADDR' => '203.0.113.10',
    ]);
    $insecureRemote = $insecureRemoteGate->authorize($insecureRequest, str_repeat('b', 64));

    $results = [
        'authoritative state is atomic, typed and secret free' => ($claimable['state'] ?? null) === DockerInstallationStateStore::CLAIMABLE
            && is_string($claimable['updatedAt'] ?? null) && $secretStateRejected,
        'setup handoff is authenticated without a plaintext password' => $authenticatedRequest['requestId'] === $requestID
            && !str_contains($requestBytes, 'correct horse') && !str_contains($requestBytes, 'password":"'),
        'tampered setup handoff fails closed' => $tamperRejected,
        'bilingual wizard input normalizes bounded project languages' => $valid['valid'] === true
            && ($valid['values']['firstName'] ?? null) === 'Ada'
            && ($valid['values']['defaultLanguage'] ?? null) === 'en'
            && ($valid['values']['additionalLanguages'] ?? null) === ['de'],
        'invalid identity, password and language input is rejected' => $invalid['valid'] === false
            && in_array('email_invalid', $invalid['errors'], true)
            && in_array('password_invalid', $invalid['errors'], true)
            && in_array('password_confirmation_mismatch', $invalid['errors'], true)
            && in_array('default_language_invalid', $invalid['errors'], true),
        'loopback setup requires the exact configured origin but no operator proof' => $localAuthorization === [
            'allowed' => true, 'proofRequired' => false, 'error' => null,
        ],
        'remote setup requires HTTPS and the exact one-time proof' => $remoteAuthorization === [
            'allowed' => true, 'proofRequired' => true, 'error' => null,
        ] && $wrongProof['allowed'] === false && $wrongProof['error'] === 'setup_proof_invalid'
            && $insecureRemote['allowed'] === false && $insecureRemote['error'] === 'https_required',
    ];

    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
} finally {
    $removeTree($root);
}
