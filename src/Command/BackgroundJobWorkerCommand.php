<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\LegacyExportJobManager;
use App\Service\LegacyExportJobStore;
use App\Service\OperationalHeartbeatStore;
use App\Service\PublicationPreviewJobManager;
use App\Service\PublicationPreviewJobStore;
use App\Service\PublicationRevisionMaterializer;
use Psr\Log\LoggerInterface;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:background-job-worker', description: 'Runs the persistent container-safe Yenda background queue.')]
final class BackgroundJobWorkerCommand extends Command
{
    private bool $stopRequested = false;

    public function __construct(
        private readonly LegacyExportJobStore $exports,
        private readonly LegacyExportJobManager $exportManager,
        private readonly PublicationPreviewJobStore $previews,
        private readonly PublicationPreviewJobManager $previewManager,
        private readonly PublicationRevisionMaterializer $materializer,
        private readonly LoggerInterface $logger,
        private readonly ?OperationalHeartbeatStore $heartbeats = null,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addOption('once', null, InputOption::VALUE_NONE, 'Inspect the queue once and exit.')
            ->addOption('poll-interval', null, InputOption::VALUE_REQUIRED, 'Idle polling interval in seconds (1-30).', '2')
            ->addOption('limit', null, InputOption::VALUE_REQUIRED, 'Maximum jobs processed per queue pass (1-100).', '10');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $interval = filter_var($input->getOption('poll-interval'), FILTER_VALIDATE_INT);
        $limit = filter_var($input->getOption('limit'), FILTER_VALIDATE_INT);
        if (!is_int($interval) || $interval < 1 || $interval > 30 || !is_int($limit) || $limit < 1 || $limit > 100) {
            $io->error('Polling interval must be 1-30 seconds and limit must be 1-100.');
            return Command::INVALID;
        }

        $lock = @fopen($this->exports->dispatcherLockPath(), 'c+');
        if (!is_resource($lock) || !flock($lock, LOCK_EX | LOCK_NB)) {
            if (is_resource($lock)) { fclose($lock); }
            $io->error('Another Yenda background dispatcher already owns the persistent queue.');
            return Command::FAILURE;
        }
        @chmod($this->exports->dispatcherLockPath(), 0600);

        $this->installSignalHandlers();
        $this->reconcileInterruptedPreviews($limit);
        $this->writeHeartbeat('running', ['idle' => true]);
        $lastHeartbeat = 0;

        try {
            do {
                $processed = $this->processPass($limit);
                $now = time();
                if ($now - $lastHeartbeat >= 5) {
                    $this->writeHeartbeat('running', ['idle' => $processed === 0]);
                    $lastHeartbeat = $now;
                }
                if ((bool) $input->getOption('once') || $this->stopRequested) { break; }
                // A nonblocking job lock may belong to a native worker during a
                // deployment transition. Do not spin when such work is skipped.
                usleep($processed === 0 ? $interval * 1_000_000 : 100_000);
            } while (!$this->stopRequested);
        } finally {
            $this->writeHeartbeat('stopped');
            flock($lock, LOCK_UN);
            fclose($lock);
        }

        return Command::SUCCESS;
    }

    private function processPass(int $limit): int
    {
        $processed = 0;
        foreach ($this->previews->runnableIds($limit) as $jobId) {
            if ($this->stopRequested) { break; }
            try {
                if (!$this->previewManager->run($jobId)) {
                    $this->logger->warning('A queued Publication preview did not complete.', ['component' => 'background-jobs']);
                }
            } catch (\Throwable $exception) {
                $this->logger->error('A queued Publication preview raised an unexpected worker error.', [
                    'component' => 'background-jobs', 'exception' => $exception::class,
                ]);
            }
            if (++$processed >= $limit) { return $processed; }
        }
        foreach ($this->exports->runnableIds($limit - $processed) as $jobId) {
            if ($this->stopRequested) { break; }
            try {
                if (!$this->exportManager->runToCompletion($jobId)) {
                    $this->logger->warning('A queued legacy export did not complete.', ['component' => 'background-jobs']);
                }
            } catch (\Throwable $exception) {
                $this->logger->error('A queued legacy export raised an unexpected worker error.', [
                    'component' => 'background-jobs', 'exception' => $exception::class,
                ]);
            }
            if (++$processed >= $limit) { break; }
        }
        return $processed;
    }

    private function reconcileInterruptedPreviews(int $limit): void
    {
        $ids = $this->previews->interruptedIds($limit);
        if ($ids === []) { return; }
        try {
            $this->materializer->reconcile($limit);
        } catch (\Throwable $exception) {
            $this->logger->warning('Interrupted Publication preview reconciliation was unavailable.', [
                'component' => 'background-jobs', 'exception' => $exception::class,
            ]);
        }
        $now = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format(DATE_ATOM);
        foreach ($ids as $jobId) { $this->previewManager->recoverInterrupted($jobId, $now); }
    }

    private function installSignalHandlers(): void
    {
        if (!function_exists('pcntl_async_signals') || !function_exists('pcntl_signal')) { return; }
        pcntl_async_signals(true);
        pcntl_signal(SIGTERM, function (): void { $this->stopRequested = true; });
        pcntl_signal(SIGINT, function (): void { $this->stopRequested = true; });
    }

    private function writeHeartbeat(string $state, array $metrics = []): void
    {
        try { $this->heartbeats?->write('background-jobs', $state, $metrics); }
        catch (\Throwable) { /* Optional status evidence never owns the queue outcome. */ }
    }
}
