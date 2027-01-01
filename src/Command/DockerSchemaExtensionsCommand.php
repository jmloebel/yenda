<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\DockerSchemaExtensionInstaller;
use App\Service\DockerDoctrineMigrationRunner;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:docker:schema-extensions', description: 'Verifies or installs every reviewed additive schema profile required by the Docker image.')]
final class DockerSchemaExtensionsCommand extends Command
{
    public function __construct(
        private readonly DockerSchemaExtensionInstaller $installer,
        private readonly DockerDoctrineMigrationRunner $migrations,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this->addOption('install', null, InputOption::VALUE_NONE, 'Idempotently install every missing exact additive registry.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        try {
            if ((bool) $input->getOption('install')) {
                $result = $this->installer->installAll();
                $migration = $this->migrations->migrate();
                $io->success(sprintf(
                    'Docker schema is compatible (%d extension table(s) created; %d Doctrine migration(s) executed; current %s).',
                    $result['created'],
                    $migration['executed'],
                    $migration['current'],
                ));
                return Command::SUCCESS;
            }

            $status = $this->installer->status();
            $migration = $this->migrations->status();
            $io->table(['Profile', 'Installed', 'Compatible', 'Diagnostics'], array_map(
                static fn (array $extension): array => [
                    $extension['profile'],
                    $extension['installed'] ? 'yes' : 'no',
                    $extension['compatible'] ? 'yes' : 'no',
                    $extension['errors'] === [] ? 'none' : implode(' ', $extension['errors']),
                ],
                $status['extensions'],
            ));
            $io->table(['Doctrine latest', 'Current', 'Pending', 'Compatible'], [[
                $migration['latest'] ?: 'unknown',
                $migration['current'],
                (string) $migration['pending'],
                $migration['compatible'] ? 'yes' : 'no',
            ]]);
            if (!$status['complete'] || !$migration['complete']) {
                $io->error('One or more required Docker schema extensions or migrations are absent or incompatible.');
                return Command::FAILURE;
            }
            $io->success('All Docker schema extensions and migrations are installed and compatible.');
            return Command::SUCCESS;
        } catch (\LogicException $exception) {
            $io->error($exception->getMessage());
            return Command::INVALID;
        } catch (\Throwable $exception) {
            $io->error('Docker schema extension reconciliation failed safely: '.$exception->getMessage());
            return Command::FAILURE;
        }
    }
}
