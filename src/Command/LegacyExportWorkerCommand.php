<?php

namespace App\Command;

use App\Service\LegacyExportJobManager;
use App\Service\OperationalHeartbeatStore;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

#[AsCommand(
    name: 'app:legacy-export-worker',
    description: 'Processes one persistent asynchronous legacy export job.',
)]
final class LegacyExportWorkerCommand extends Command
{
    public function __construct(
        private readonly LegacyExportJobManager $exportJobManager,
        private readonly ?OperationalHeartbeatStore $heartbeatStore = null,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this->addArgument('job-id', InputArgument::REQUIRED, 'The 32-character export job identifier.');
        $this->addOption('startup-token', null, InputOption::VALUE_REQUIRED, 'Internal native-launch acknowledgement nonce.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $jobId = (string) $input->getArgument('job-id');
        if (preg_match('/^[0-9a-f]{32}$/', $jobId) !== 1) {
            $output->writeln('<error>Invalid export job identifier.</error>');

            return Command::INVALID;
        }

        $this->writeHeartbeat('running');
        try {
            $completed = $this->exportJobManager->runToCompletion($jobId, $input->getOption('startup-token'));
        } catch (\Throwable $exception) {
            $this->writeHeartbeat('failed');
            throw $exception;
        }

        if (!$completed) {
            $this->writeHeartbeat('failed');
            $output->writeln('<error>Export job did not complete successfully.</error>');

            return Command::FAILURE;
        }

        $this->writeHeartbeat('succeeded');
        $output->writeln('<info>Export job completed.</info>');

        return Command::SUCCESS;
    }

    private function writeHeartbeat(string $state): void
    {
        if ($this->heartbeatStore === null) {
            return;
        }
        try {
            $this->heartbeatStore->write('export-worker', $state);
        } catch (\Throwable) {
            // Status instrumentation must never stop an export job.
        }
    }
}
