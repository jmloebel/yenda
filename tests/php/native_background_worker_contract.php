<?php
declare(strict_types=1);

require dirname(__DIR__).'/fixtures/native-worker/app.php';
$root = realpath(sys_get_temp_dir()).'/yenda-native-worker-'.bin2hex(random_bytes(8)); mkdir($root, 0700);
$holders = [];
$wait = static function (callable $ready, int $seconds = 15): bool {
    $deadline = microtime(true) + $seconds;
    do { clearstatcache(); if ($ready()) { return true; } usleep(25_000); } while (microtime(true) < $deadline);
    return false;
};
$hold = static function (string $directory) use (&$holders, $wait): mixed {
    $process = proc_open([PHP_BINARY, dirname(__DIR__).'/fixtures/native-worker/hold-lock.php', $directory],
        [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'a'], 2 => ['file', '/dev/null', 'a']], $pipes);
    if (!is_resource($process)) { throw new RuntimeException('Lock holder could not start.'); }
    $holders[] = $process;
    if (!$wait(static fn () => is_file($directory.'/holder-ready'))) { throw new RuntimeException('Lock holder startup timed out.'); }
    return $process;
};
try {
    $fixture = nativeWorkerFixture($root, true);
    extract($fixture);
    $data = json_decode(file_get_contents($root.'/fixture.json'), true, 32, JSON_THROW_ON_ERROR);
    $project = $em->find(App\Entity\legacy\YLProject::class, $data['projectId']); $owner = $data['ownerUserId'];
    $results = ['actual CLI SAPI is validated' => $runtime->cliBinary() === PHP_BINARY];
    $badRuntime = new App\Service\NativeBackgroundWorker(dirname(__DIR__).'/fixtures/native-worker', 'test', '/bin/false');
    $results['explicit invalid executable never silently falls back'] = $badRuntime->cliBinary() === null;
    $results['unsupported commands and traversal identifiers fail closed'] = !$runtime->launch('app:arbitrary', str_repeat('a', 32), $root)
        && !$runtime->launch('app:legacy-export-worker', '../bad', $root);

    $job = $exportManager->createPeTALJob($project, $owner, '<petal>native contract</petal>', []);
    $results['real Symfony export command acknowledges startup'] = $exportManager->launchWorker($job['id']);
    $results['detached export completes without browser advancement'] = $wait(fn () => $exports->read($job['id'])['status'] === 'complete');
    $zip = new ZipArchive(); $opened = $zip->open($exports->archivePath($job['id'])) === true;
    $results['export preserves exact original XML'] = $opened && $zip->getFromName('project.xml') === '<petal>native contract</petal>';
    if ($opened) { $zip->close(); }
    $results['worker evidence is private and absent from user payload'] = (fileperms($exports->jobDirectory($job['id']).'/worker.log') & 0777) === 0600
        && (fileperms($exports->jobDirectory($job['id']).'/worker-started') & 0777) === 0600
        && !str_contains(json_encode($exportManager->getJob($job['id'], $owner)), $root);

    $badManager = new App\Service\LegacyExportJobManager($container->get('doctrine'), $exports, new App\Service\LegacyLayerThumbnailRenderer(new Psr\Log\NullLogger()),
        new Psr\Log\NullLogger(), dirname(__DIR__).'/fixtures/native-worker', 'test', null, 'detached', $badRuntime);
    $failed = $badManager->createPeTALJob($project, $owner, '<petal/>', []);
    $results['failed native export launch leaves a terminal job'] = !$badManager->launchWorker($failed['id']) && $exports->read($failed['id'])['status'] === 'failed';
    $cancelExport = $badManager->createPeTALJob($project, $owner, '<petal/>', []);
    $exportManager->cancel($cancelExport['id'], $owner);
    $results['failed launch does not revive a cancelled job'] = !$badManager->launchWorker($cancelExport['id']) && $exports->read($cancelExport['id'])['status'] === 'cancelled';

    // Exit zero before boot, with a stale acknowledgement, must not look successful.
    touch($root.'/refuse-worker-boot');
    $noBoot = $exportManager->createPeTALJob($project, $owner, '<petal/>', []);
    file_put_contents($exports->jobDirectory($noBoot['id']).'/worker-started', str_repeat('f', 32));
    $startedAt = microtime(true);
    $results['fresh nonce rejects stale acknowledgement and shell exit zero'] = !$exportManager->launchWorker($noBoot['id'])
        && $exports->read($noBoot['id'])['status'] === 'failed' && microtime(true) - $startedAt < 8;
    unlink($root.'/refuse-worker-boot');

    $preview = $previewManager->create($data['projectId'], $data['publicationUuid'], $data['draftVersion'], $owner);
    $results['real Symfony preview materializes private immutable artifacts'] = $wait(fn () => $previews->read($preview['id'])['status'] === 'ready')
        && is_file($root.'/publications/validated/'.$previews->read($preview['id'])['revisionUuid'].'/integrity.json');
    $ready = $previews->read($preview['id']);
    $results['duplicate dispatch never reruns a terminal preview'] = !$previewManager->run($preview['id']) && $ready === $previews->read($preview['id']);

    $base = array_replace($ready, ['id' => str_repeat('b', 32), 'status' => 'running', 'phase' => 'preparing', 'progress' => 1,
        'createdAt' => '2020-01-01T00:00:00+00:00', 'updatedAt' => '2020-01-01T00:00:00+00:00', 'completedAt' => null,
        'revisionUuid' => null, 'cancelRequested' => false, 'failureReason' => null]);
    $previews->create($base['id'], $base);
    $results['pre-upgrade running job without liveness evidence is not guessed dead'] = $previewManager->get($base['id'], $owner)['status'] === 'running';
    $holder = $hold($previews->jobDirectory($base['id']));
    $results['old progress alone never fails an actually running worker'] = $previewManager->get($base['id'], $owner)['status'] === 'running'
        && !$previewManager->recoverInterrupted($base['id'], date(DATE_ATOM)) && !$previewManager->run($base['id']);
    $results['foreign owner cannot inspect or recover private work'] = $previewManager->get($base['id'], $owner + 100) === null
        && $previews->read($base['id'])['status'] === 'running';
    proc_terminate($holder, 9); proc_close($holder);
    $wrongPublication = '00000000-0000-4000-8000-000000000000';
    $results['wrong publication cannot recover or cancel an owned job'] = $previewManager->get($base['id'], $owner, $wrongPublication) === null
        && $previewManager->cancel($base['id'], $owner, $wrongPublication) === null && $previews->read($base['id'])['status'] === 'running';
    $stopped = $previewManager->get($base['id'], $owner);
    $results['SIGKILL releases lifetime lock and next read reports retryable interruption'] = $stopped['status'] === 'failed'
        && $stopped['failureReason'] === 'publication_preview_worker_interrupted' && !$stopped['cancellable'];
    $retry = $previewManager->create($data['projectId'], $data['publicationUuid'], $data['draftVersion'], $owner);
    $results['interrupted preview permits a deliberate new private build'] = $retry['id'] !== $base['id'] && $wait(fn () => $previews->read($retry['id'])['status'] === 'ready');

    $queued = array_replace($base, ['id' => str_repeat('c', 32), 'status' => 'queued', 'phase' => 'queued', 'createdAt' => date(DATE_ATOM)]);
    $previews->create($queued['id'], $queued);
    $results['fresh queued launch has a startup grace period'] = $previewManager->get($queued['id'], $owner)['status'] === 'queued';
    $previews->update($queued['id'], $owner, static fn ($state) => array_replace($state, ['createdAt' => '2020-01-01T00:00:00+00:00']));
    $results['old never-started native preview cannot block publication forever'] = $previewManager->get($queued['id'], $owner)['failureReason'] === 'publication_preview_worker_unavailable';
    $cancelledId = str_repeat('d', 32); $previews->create($cancelledId, array_replace($base, ['id' => $cancelledId, 'cancelRequested' => true]));
    $holder = $hold($previews->jobDirectory($cancelledId)); proc_terminate($holder, 15); proc_close($holder);
    $results['cancellation survives worker termination'] = $previewManager->get($cancelledId, $owner)['status'] === 'cancelled';

    $images = array_map(static fn ($index) => ['baseID' => $data['viewId'], 'path' => 'img/copy-'.$index.'.jpg'], range(1, 7));
    $resume = $exportManager->createPeTALJob($project, $owner, '<petal>resume</petal>', $images);
    $firstBatch = $exportManager->advance($resume['id'], $owner);
    $results['export stores a resumable batch checkpoint'] = $firstBatch['status'] === 'running' && $exports->read($resume['id'])['cursor'] === 5;
    $holder = $hold($exports->jobDirectory($resume['id'])); $start = microtime(true);
    $results['browser advancement is nonblocking while native export owns job'] = $exportManager->advance($resume['id'], $owner)['status'] === 'running' && microtime(true) - $start < 1;
    proc_terminate($holder, 9); proc_close($holder);
    $results['interrupted export resumes through existing advancement contract'] = $exportManager->advance($resume['id'], $owner)['status'] === 'complete';
    $zip = new ZipArchive(); $opened = $zip->open($exports->archivePath($resume['id'])) === true;
    $results['resumed archive retains earlier batches and completes remaining media'] = $opened && $zip->numFiles === 8
        && $zip->getFromName('img/copy-1.jpg') === $zip->getFromName('img/copy-7.jpg') && $zip->getFromName('project.xml') === '<petal>resume</petal>';
    if ($opened) { $zip->close(); }

    $queue = new App\Service\PublicationPreviewJobManager($previews, $container->get(App\Service\PublicationRevisionMaterializer::class), new Psr\Log\NullLogger(), __DIR__, 'test', 'queue', $badRuntime);
    $queued = $queue->create($data['projectId'], $data['publicationUuid'], $data['draftVersion'], $owner);
    $previews->update($queued['id'], $owner, static fn ($state) => array_replace($state, ['createdAt' => '2020-01-01T00:00:00+00:00']));
    $results['Docker queue never launches CLI or applies native startup timeout'] = $queue->get($queued['id'], $owner)['status'] === 'queued';
    $queue->cancel($queued['id'], $owner);
    $unavailable = new App\Service\PublicationPreviewJobManager($previews, $container->get(App\Service\PublicationRevisionMaterializer::class), new Psr\Log\NullLogger(), __DIR__, 'test', 'detached', $badRuntime);
    $refused = false;
    try { $unavailable->create($data['projectId'], $data['publicationUuid'], $data['draftVersion'], $owner); }
    catch (App\Service\PublicationRevisionException $error) { $refused = $error->statusCode === 503 && $error->reasonCode === 'publication_preview_worker_unavailable'; }
    $results['unavailable native preview launch refuses success and releases publication exclusivity'] = $refused && $previews->findActive($data['publicationUuid']) === null;
    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR).PHP_EOL;
} finally {
    foreach ($holders as $process) { if (is_resource($process)) { proc_terminate($process, 9); proc_close($process); } }
    if (isset($kernel)) { $kernel->shutdown(); }
    $remove = static function ($path) use (&$remove) { if (!is_dir($path) || is_link($path)) { @unlink($path); return; } chmod($path, 0700); foreach (new FilesystemIterator($path) as $entry) { $remove($entry->getPathname()); } rmdir($path); };
    $remove($root);
}
