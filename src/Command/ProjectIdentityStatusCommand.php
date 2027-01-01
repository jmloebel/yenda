<?php

namespace App\Command;

use App\Service\ProjectIdentityRegistry;
use App\Service\ProjectIdentityRegistrySchema;
use Doctrine\DBAL\Connection;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(
    name: 'app:project-identity:status',
    description: 'Read-only inventory of portable Project identity bindings.',
)]
final class ProjectIdentityStatusCommand extends Command
{
    public function __construct(
        private readonly Connection $connection,
        private readonly ProjectIdentityRegistrySchema $schema,
        private readonly ProjectIdentityRegistry $registry,
    ) {
        parent::__construct();
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $status = $this->schema->status();
        $io->title('Portable Project identity status (read-only)');
        $io->text('Automatic creation: '.($this->registry->isEnabled() ? 'enabled' : 'disabled'));
        if (!$status['compatible']) {
            $io->error(implode(' ', $status['errors']));

            return Command::FAILURE;
        }

        $identitiesByProject = [];
        $detached = 0;
        foreach ($this->registry->listIdentities() as $identity) {
            if ($identity->localProjectId === null) {
                $detached++;
            } else {
                $identitiesByProject[$identity->localProjectId] = $identity;
            }
        }
        $rows = [];
        $projectIds = $this->connection->fetchFirstColumn('SELECT id FROM ylproject ORDER BY id');
        foreach ($projectIds as $projectId) {
            $identity = $identitiesByProject[(int) $projectId] ?? null;
            $rows[] = $identity === null
                ? [(string) $projectId, 'not adopted', '-', '-', '-']
                : [(string) $projectId, 'registered', $identity->projectUuid, $identity->provenance, $identity->lifecycleState];
        }
        $io->table(['Local Project ID', 'Status', 'Project UUID', 'Provenance', 'State'], $rows);
        $io->text(sprintf('%d local Project(s); %d retained detached identity record(s).', count($projectIds), $detached));

        return Command::SUCCESS;
    }
}
