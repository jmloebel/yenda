<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\DockerInstallationStateStore;
use App\Service\DockerRuntimeReadiness;
use App\Service\DockerSetupRequestStore;
use App\Service\LegacyBaseSchemaInstaller;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:docker-setup-reset', description: 'Resets only a failed and provably empty Docker first-run attempt.')]
final class DockerSetupResetCommand extends Command
{
    private const CONFIRMATION = 'RESET EMPTY INSTALLATION';

    public function __construct(
        private readonly DockerRuntimeReadiness $readiness,
        private readonly DockerInstallationStateStore $installation,
        private readonly DockerSetupRequestStore $requests,
        private readonly LegacyBaseSchemaInstaller $schema,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact safety confirmation.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        if (!$this->readiness->isDockerMode()) {
            $io->error('This recovery command is available only in Docker mode.');
            return Command::FAILURE;
        }
        if ($input->getOption('confirm') !== self::CONFIRMATION) {
            $io->error('Refused. Pass --confirm="'.self::CONFIRMATION.'" after reviewing setup diagnostics.');
            return Command::INVALID;
        }

        try {
            $this->installation->locked(function (): void {
                $state = (string) ($this->installation->read()['state'] ?? DockerInstallationStateStore::INCOMPATIBLE);
                if (!in_array($state, [DockerInstallationStateStore::RECOVERY_REQUIRED, DockerInstallationStateStore::INCOMPATIBLE], true)) {
                    throw new \DomainException('Only a failed setup state can be reset.');
                }
                $inspection = $this->schema->inspect();
                $empty = $inspection['state'] === 'empty' || $this->schema->cleanupEmptyAttempt();
                if (!$empty || $this->schema->inspect()['state'] !== 'empty') {
                    throw new \DomainException('The database is not provably empty; no state was changed.');
                }
                $this->requests->remove();
                $this->installation->write([
                    'profile' => DockerInstallationStateStore::PROFILE,
                    'state' => DockerInstallationStateStore::UNPROVISIONED,
                    'phase' => 'operator_reset',
                ]);
            });
        } catch (\DomainException $exception) {
            $io->error($exception->getMessage());
            return Command::FAILURE;
        } catch (\Throwable) {
            $io->error('Reset could not be verified safely. No automatic repair was attempted.');
            return Command::FAILURE;
        }

        $io->success('The failed empty setup attempt was reset. The setup coordinator can make it claimable again.');
        return Command::SUCCESS;
    }
}
