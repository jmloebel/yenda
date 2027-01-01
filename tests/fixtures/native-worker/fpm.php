<?php
declare(strict_types=1);
require __DIR__.'/app.php';
$root = (string) getenv('YENDA_NATIVE_WORKER_TEST_ROOT');
$fixture = nativeWorkerFixture($root, !is_file($root.'/fixture.json'));
$data = json_decode(file_get_contents($root.'/fixture.json'), true, 32, JSON_THROW_ON_ERROR);
$project = $fixture['em']->find(App\Entity\legacy\YLProject::class, $data['projectId']);
$wrongRuntime = new App\Service\NativeBackgroundWorker(__DIR__, 'test', PHP_BINARY);
$unavailablePreview = new App\Service\PublicationPreviewJobManager($fixture['previews'], $fixture['container']->get(App\Service\PublicationRevisionMaterializer::class),
    new Psr\Log\NullLogger(), __DIR__, 'test', 'detached', $wrongRuntime);
$failureReason = null;
try { $unavailablePreview->create($data['projectId'], $data['publicationUuid'], $data['draftVersion'], $data['ownerUserId']); }
catch (App\Service\PublicationRevisionException $exception) { $failureReason = $exception->reasonCode; }
$export = $fixture['exportManager']->createPeTALJob($project, $data['ownerUserId'], '<petal>FPM fixture</petal>', []);
$exportStarted = $fixture['exportManager']->launchWorker($export['id']);
$preview = $fixture['previewManager']->create($data['projectId'], $data['publicationUuid'], $data['draftVersion'], $data['ownerUserId']);
header('Content-Type: application/json');
echo json_encode(['sapi' => PHP_SAPI, 'binary' => PHP_BINARY, 'cli' => $fixture['runtime']->cliBinary(),
    'wrongFpmBinaryRejected' => $wrongRuntime->cliBinary() === null, 'failedPreviewReason' => $failureReason,
    'exportStarted' => $exportStarted, 'exportId' => $export['id'], 'previewId' => $preview['id']], JSON_THROW_ON_ERROR);
