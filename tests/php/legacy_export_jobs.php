<?php

declare(strict_types=1);

use App\Entity\legacy\YLProject;
use App\Service\LegacyExportJobManager;
use App\Service\LegacyExportJobStore;
use App\Service\LegacyLayerThumbnailRenderer;
use App\Service\OperationalIncidentStore;
use Doctrine\Persistence\ManagerRegistry;
use Doctrine\Persistence\ObjectManager;
use Doctrine\Persistence\ObjectRepository;
use Psr\Log\NullLogger;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$rootDirectory = sys_get_temp_dir().'/yenda-export-job-test-'.bin2hex(random_bytes(6));
$store = new LegacyExportJobStore($rootDirectory);
$registry = new class implements ManagerRegistry {
    public function getDefaultConnectionName(): string { return 'default'; }
    public function getConnection(?string $name = null): object { return new \stdClass(); }
    public function getConnections(): array { return []; }
    public function getConnectionNames(): array { return []; }
    public function getDefaultManagerName(): string { return 'default'; }
    public function getManager(?string $name = null): ObjectManager { throw new \LogicException('No object manager expected.'); }
    public function getManagers(): array { return []; }
    public function resetManager(?string $name = null): ObjectManager { throw new \LogicException('No object manager expected.'); }
    public function getManagerNames(): array { return []; }
    public function getRepository(string $persistentObject, ?string $persistentManagerName = null): ObjectRepository { throw new \LogicException('No repository expected.'); }
    public function getManagerForClass(string $class): ?ObjectManager { return null; }
};
$logger = new NullLogger();
$incidentStore = new OperationalIncidentStore($rootDirectory.'/incidents');
$manager = new LegacyExportJobManager(
    $registry,
    $store,
    new LegacyLayerThumbnailRenderer($logger),
    $logger,
    dirname(__DIR__, 2),
    'test',
    $incidentStore,
);

$project = new YLProject();
$project->setId(17);

try {
    $job = $manager->createPeTALJob($project, 7, '<petal xmlns="http://hyperimage.ws/PeTAL/3.0"/>', []);
    $queuedStateIsPrivate = $manager->getJob($job['id'], 8) === null;
    $completed = $manager->advance($job['id'], 7);
    $download = $manager->getDownload($job['id'], 7);
    $archiveContainsXML = false;
    if (is_string($download['path'] ?? null)) {
        $zip = new ZipArchive();
        if ($zip->open($download['path']) === true) {
            $archiveContainsXML = $zip->getFromName('project.xml') === '<petal xmlns="http://hyperimage.ws/PeTAL/3.0"/>';
            $zip->close();
        }
    }

    $cancelJob = $manager->createPublicationJob($project, 7, '{}', '{}', [], null);
    $cancelled = $manager->cancel($cancelJob['id'], 7);
    $cancelDownload = $manager->getDownload($cancelJob['id'], 7);

    $failedJob = $manager->createPublicationJob($project, 7, '{}', '{}', [999], null);
    $failed = $manager->advance($failedJob['id'], 7);
    $incidents = $incidentStore->readRecent(17);

    $publicationJob = $manager->createPublicationJob($project, 7, '{"fixture":true}', '{}', [], null);
    $publication = $manager->advance($publicationJob['id'], 7);
    $publicationDownload = $manager->getDownload($publicationJob['id'], 7);
    $publicationContainsSafeViewer = false;
    $zip = new ZipArchive();
    if (is_string($publicationDownload['path'] ?? null) && $zip->open($publicationDownload['path']) === true) {
        $publicationContainsSafeViewer = str_contains((string) $zip->getFromName('index.html'), 'yendapub/js/yenda.pub.init.js')
            && $zip->getFromName('yendapub/js/yenda.pub.safety.js') === file_get_contents(dirname(__DIR__, 2).'/public/app/previewer/yendapub/js/yenda.pub.safety.js')
            && $zip->getFromName('yendapub/js/libs/purify.min.js') !== false
            && $zip->getFromName('yendapub/js/libs/dompurify.LICENSE.txt') !== false
            && $zip->getFromName('projectdata.json') === '{"fixture":true}'
            && $zip->getFromName('yendapub.settings.json') === '{}'
            && !str_contains((string) $zip->getFromName('index.html'), 'yendapub-embedded-projectdata')
            && str_contains((string) $zip->getFromName('offline.html'), 'id="yendapub-embedded-projectdata">{"fixture":true}</script>')
            && str_contains((string) $zip->getFromName('offline.html'), 'id="yendapub-embedded-search-worker"');
        $zip->close();
    }

    $results = [
        'publication exports include the current safe standalone viewer without a sibling checkout' => $publicationContainsSafeViewer,
        'new job starts queued and cancellable' => $job['status'] === 'queued' && $job['canCancel'] === true,
        'job ownership is enforced' => $queuedStateIsPrivate,
        'zero-media PeTAL job completes in one bounded advance' => $completed !== null
            && $completed['status'] === 'complete'
            && $completed['progress'] === 100
            && $completed['canDownload'] === true,
        'completed archive contains the original project XML' => $archiveContainsXML,
        'completed download remains resumable' => is_string($download['path'] ?? null) && is_file($download['path']),
        'queued jobs can be cancelled' => $cancelled !== null
            && $cancelled['status'] === 'cancelled'
            && $cancelled['canCancel'] === false,
        'cancellation removes partial download artifacts' => ($cancelDownload['path'] ?? null) === null,
        'project job list contains all terminal states' => count($manager->listJobs(17, 7)) === 4,
        'failed background export has a safe support reference' => $failed !== null
            && $failed['status'] === 'failed'
            && OperationalIncidentStore::isCorrelationId($failed['correlationId'] ?? null),
        'failed background export writes scoped incident evidence' => ($incidents['total'] ?? null) === 1
            && ($incidents['items'][0]['category'] ?? null) === 'exportPublication'
            && ($incidents['items'][0]['projectId'] ?? null) === 17,
    ];

    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE).PHP_EOL;
} finally {
    removeTestDirectory($rootDirectory);
}

function removeTestDirectory(string $directory): void
{
    if (!is_dir($directory)) {
        return;
    }
    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($directory, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($iterator as $entry) {
        $entry->isDir() ? @rmdir($entry->getPathname()) : @unlink($entry->getPathname());
    }
    @rmdir($directory);
}
