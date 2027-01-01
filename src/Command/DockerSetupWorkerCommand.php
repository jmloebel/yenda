<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\DockerFirstRunProvisioner;
use App\Service\DockerInstallationStateStore;
use App\Service\OperationalHeartbeatStore;
use Psr\Log\LoggerInterface;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:docker-setup-worker', description: 'Coordinates the explicit, one-time Docker installation claim.')]
final class DockerSetupWorkerCommand extends Command
{
    private bool $stopRequested = false;

    public function __construct(
        private readonly DockerFirstRunProvisioner $provisioner,
        private readonly OperationalHeartbeatStore $heartbeats,
        private readonly LoggerInterface $logger,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addOption('once', null, InputOption::VALUE_NONE, 'Run one state reconciliation pass and exit.')
            ->addOption('poll-interval', null, InputOption::VALUE_REQUIRED, 'Idle polling interval in seconds (1-10).', '2');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $interval = filter_var($input->getOption('poll-interval'), FILTER_VALIDATE_INT);
        if (!is_int($interval) || $interval < 1 || $interval > 10) {
            $io->error('Polling interval must be between 1 and 10 seconds.');
            return Command::INVALID;
        }
        $this->installSignalHandlers();
        $lastHeartbeat = 0;
        try {
            do {
                $state = $this->provisioner->tick();
                $now = time();
                if ($now - $lastHeartbeat >= 5) {
                    $this->writeHeartbeat('running', ['state' => strtolower($state)]);
                    $lastHeartbeat = $now;
                }
                $terminal = in_array($state, [
                    DockerInstallationStateStore::READY,
                    DockerInstallationStateStore::RECOVERY_REQUIRED,
                    DockerInstallationStateStore::INCOMPATIBLE,
                ], true);
                if ($terminal) {
                    $this->writeHeartbeat($state === DockerInstallationStateStore::READY ? 'succeeded' : 'failed');
                }
                if ((bool) $input->getOption('once')) {
                    return $terminal && $state !== DockerInstallationStateStore::READY
                        ? Command::FAILURE
                        : Command::SUCCESS;
                }
                if ($this->stopRequested) { break; }
                sleep($interval);
            } while (!$this->stopRequested);
        } catch (\Throwable $exception) {
            $this->logger->error('Docker setup coordinator stopped unexpectedly. Exception {exceptionClass}; code {exceptionCode}.', [
                'exceptionClass' => $exception::class, 'exceptionCode' => $exception->getCode(), 'exception' => $exception,
            ]);
            $this->writeHeartbeat('failed');
            $io->error('First-run setup is temporarily unavailable. Review the bounded setup service log.');
            return Command::FAILURE;
        }
        $this->writeHeartbeat('stopped');

        return Command::SUCCESS;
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
        try { $this->heartbeats->write('docker-setup', $state, $metrics); }
        catch (\Throwable) {}
    }
}
