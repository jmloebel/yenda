<?php

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Command\RecordOperationalAssuranceCommand;
use App\Service\OperationalAssuranceEvidenceStore;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Tester\CommandTester;

$root = sys_get_temp_dir().'/yenda-assurance-contract-'.bin2hex(random_bytes(6));
$now = new DateTimeImmutable('2026-07-29T12:00:00+00:00');
$store = new OperationalAssuranceEvidenceStore(
    $root,
    'restic-production',
    'quarterly-restore',
    'sha256-media',
);

$initial = $store->checks($now);
$successRecord = $store->record('backup', 'success', $now->modify('-2 hours'));
$fresh = $store->check('backup', $now);
$path = $root.'/backup.json';
$beforeRead = hash_file('sha256', $path);
$store->check('backup', $now);
$afterRead = hash_file('sha256', $path);
$failureRecord = $store->record('backup', 'failure', $now->modify('-1 hour'));
$failed = $store->check('backup', $now);
$store->record('restoreDrill', 'success', $now->modify('-121 days'));
$stale = $store->check('restoreDrill', $now);

$tampered = json_decode((string) file_get_contents($path), true, flags: JSON_THROW_ON_ERROR);
$tampered['source'] = 'unconfigured-source';
file_put_contents($path, json_encode($tampered, JSON_THROW_ON_ERROR));
$invalid = $store->check('backup', $now);

$futureStore = new OperationalAssuranceEvidenceStore($root.'/future', 'future-source', '', '');
$futureStore->record('backup', 'success', $now->modify('+10 minutes'));
$future = $futureStore->check('backup', $now);

$invalidConfiguration = new OperationalAssuranceEvidenceStore($root.'/invalid', '../secret', '', '');
$unconfigured = new OperationalAssuranceEvidenceStore($root.'/unconfigured', '', '', '');
$unconfiguredRecordRejected = false;
try {
    $unconfigured->record('backup', 'success', $now);
} catch (LogicException) {
    $unconfiguredRecordRejected = true;
}

$commandRoot = $root.'/command';
$commandStore = new OperationalAssuranceEvidenceStore($commandRoot, 'borg-primary', '', '');
$command = new RecordOperationalAssuranceCommand($commandStore);
$tester = new CommandTester($command);
$commandStatus = $tester->execute(['type' => 'backup', 'outcome' => 'success']);
$invalidCommandStatus = $tester->execute(['type' => 'restore', 'outcome' => 'success']);
$commandDescription = $command->getDescription().' '.$command->getHelp();

$find = static function (array $checks, string $id): ?array {
    foreach ($checks as $check) {
        if (($check['id'] ?? null) === $id) {
            return $check;
        }
    }

    return null;
};

$encoded = json_encode([
    $initial,
    $fresh,
    $failed,
    $stale,
    $invalid,
    $future,
    $successRecord,
    $failureRecord,
], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);

echo json_encode([
    'initialBackup' => $find($initial, 'backupEvidence'),
    'initialFixity' => $find($initial, 'mediaFixityEvidence'),
    'fresh' => $fresh,
    'failed' => $failed,
    'stale' => $stale,
    'invalid' => $invalid,
    'future' => $future,
    'invalidConfiguration' => $invalidConfiguration->check('backup', $now),
    'successRetained' => $failed['observedAt'] === $successRecord['lastSuccessAt']
        && $failureRecord['lastSuccessAt'] === $successRecord['lastSuccessAt'],
    'readOnly' => $beforeRead === $afterRead,
    'fileExistenceIsNotSuccess' => is_file($path) && $invalid['state'] !== 'healthy',
    'unconfiguredRecordRejected' => $unconfiguredRecordRejected,
    'commandStatus' => $commandStatus,
    'invalidCommandStatus' => $invalidCommandStatus,
    'commandRecordHealthy' => $commandStore->check('backup')['state'] === 'healthy',
    'commandIsRecorderOnly' => str_contains($commandDescription, 'does not run')
        && str_contains($commandDescription, 'never starts'),
    'redacted' => !str_contains($encoded, $root)
        && !str_contains($encoded, '../secret')
        && !str_contains($encoded, 'password')
        && !str_contains($encoded, 'token'),
], JSON_THROW_ON_ERROR);

$remove = static function (string $directory) use (&$remove): void {
    if (!is_dir($directory)) {
        return;
    }
    foreach (array_diff(scandir($directory) ?: [], ['.', '..']) as $entry) {
        $path = $directory.'/'.$entry;
        is_dir($path) ? $remove($path) : unlink($path);
    }
    rmdir($directory);
};
$remove($root);
