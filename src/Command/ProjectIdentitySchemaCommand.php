<?php

namespace App\Command;

use App\Service\ProjectIdentityRegistrySchema;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(
    name: 'app:project-identity:schema',
    description: 'Inspects or explicitly installs the additive portable Project identity registry.',
)]
final class ProjectIdentitySchemaCommand extends Command
{
    private const CONFIRMATION = 'install-yenda-project-identity-v1';

    public function __construct(private readonly ProjectIdentityRegistrySchema $schema)
    {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addOption('install', null, InputOption::VALUE_NONE, 'Create the table when absent; never alters or replaces an existing table.')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Show whether installation would be required without writing.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact confirmation for --install.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $status = $this->schema->status();
        $install = (bool) $input->getOption('install');
        $dryRun = (bool) $input->getOption('dry-run');
        if ($install && $dryRun) {
            $io->error('Choose either --install or --dry-run.');

            return Command::INVALID;
        }

        $io->title('Portable Project identity registry');
        $io->table(['Property', 'Value'], [
            ['Profile', $status['profile']],
            ['Installed', $status['installed'] ? 'yes' : 'no'],
            ['Compatible', $status['compatible'] ? 'yes' : 'no'],
            ['Diagnostics', $status['errors'] === [] ? 'none' : implode(' ', $status['errors'])],
        ]);

        if (!$install) {
            if ($dryRun) {
                $io->note($status['installed'] ? 'No table would be created.' : 'The supported v1 table would be created after backup and explicit confirmation.');

                return !$status['installed'] || $status['compatible'] ? Command::SUCCESS : Command::FAILURE;
            }

            return $status['compatible'] ? Command::SUCCESS : Command::FAILURE;
        }
        if ((string) $input->getOption('confirm') !== self::CONFIRMATION) {
            $io->error('Installation requires a verified backup and --confirm='.self::CONFIRMATION.'.');

            return Command::INVALID;
        }

        try {
            $result = $this->schema->install();
        } catch (\Throwable $exception) {
            $io->error($exception->getMessage());

            return Command::FAILURE;
        }
        $io->success($result['created'] ? 'Registry profile v1 was created.' : 'Compatible registry already existed; no schema write was performed.');

        return Command::SUCCESS;
    }
}
