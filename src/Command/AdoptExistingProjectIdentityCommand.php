<?php

namespace App\Command;

use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\DBAL\Connection;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(
    name: 'app:project-identity:adopt-existing',
    description: 'Deliberately mints portable identities for existing local Projects.',
)]
final class AdoptExistingProjectIdentityCommand extends Command
{
    private const CONFIRMATION = 'adopt-existing-project-identities';

    public function __construct(
        private readonly Connection $connection,
        private readonly ProjectIdentityRegistrySchema $schema,
        private readonly ProjectIdentityRegistry $registry,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addOption('project-id', null, InputOption::VALUE_REQUIRED, 'Adopt one numeric local Project ID.')
            ->addOption('all', null, InputOption::VALUE_NONE, 'Adopt every eligible local Project.')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Perform writes. Without this flag the command is a dry run.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact backup confirmation for --apply.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $projectOption = $input->getOption('project-id');
        $all = (bool) $input->getOption('all');
        if (($projectOption === null) === !$all) {
            $io->error('Choose exactly one of --project-id=ID or --all.');

            return Command::INVALID;
        }
        if ($projectOption !== null && (filter_var($projectOption, FILTER_VALIDATE_INT) === false || (int) $projectOption < 1)) {
            $io->error('--project-id must be a positive integer.');

            return Command::INVALID;
        }
        $status = $this->schema->status();
        if (!$status['compatible']) {
            $io->error(implode(' ', $status['errors']));

            return Command::FAILURE;
        }

        $projectIds = $all
            ? array_map('intval', $this->connection->fetchFirstColumn('SELECT id FROM ylproject ORDER BY id'))
            : [(int) $projectOption];
        if (!$all && (int) $this->connection->fetchOne('SELECT COUNT(*) FROM ylproject WHERE id = :id', ['id' => $projectIds[0]]) !== 1) {
            $io->error('Local Project does not exist.');

            return Command::FAILURE;
        }
        $apply = (bool) $input->getOption('apply');
        if ($apply && (string) $input->getOption('confirm') !== self::CONFIRMATION) {
            $io->error('Writes require a verified coordinated backup and --confirm='.self::CONFIRMATION.'.');

            return Command::INVALID;
        }

        $counts = ['adopted' => 0, 'already adopted' => 0, 'failed' => 0];
        foreach ($projectIds as $projectId) {
            try {
                if ($this->registry->getForLocalProject($projectId) !== null) {
                    $counts['already adopted']++;
                } elseif (!$apply) {
                    $counts['adopted']++;
                } else {
                    $this->registry->adoptExistingProject($projectId);
                    $counts['adopted']++;
                }
            } catch (\Throwable) {
                $counts['failed']++;
            }
        }

        $io->title($apply ? 'Existing Project identity adoption' : 'Existing Project identity adoption (dry run)');
        $io->table(['Result', 'Count'], array_map(
            static fn (string $name, int $count): array => [$name, (string) $count],
            array_keys($counts),
            array_values($counts),
        ));
        if (!$apply) {
            $io->note('Dry run only: "adopted" is the number eligible for adoption; no registry rows were written.');
        }

        return $counts['failed'] === 0 ? Command::SUCCESS : Command::FAILURE;
    }
}
