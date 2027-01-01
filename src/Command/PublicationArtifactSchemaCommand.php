<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationArtifactRegistrySchema;
use App\Service\PublicationRevisionRegistrySchema;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:publication-artifacts:schema', description: 'Inspects or explicitly installs the private Publication artifact registry.')]
final class PublicationArtifactSchemaCommand extends Command
{
    private const CONFIRMATION = 'install-yenda-publication-artifacts-v1';

    public function __construct(private readonly PublicationArtifactRegistrySchema $schema, private readonly PublicationRevisionRegistrySchema $revisions) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addOption('install', null, InputOption::VALUE_NONE, 'Create the absent exact table; never alter or replace it.')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Inspect without writing.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact confirmation for --install.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        if ($input->getOption('install') && $input->getOption('dry-run')) { $io->error('Choose either --install or --dry-run.'); return Command::INVALID; }
        $status = $this->schema->status();
        $revisions = $this->revisions->status();
        $io->title('Private Publication artifact registry');
        $io->table(['Property', 'Value'], [
            ['Profile', $status['profile']],
            ['Installed', $status['installed'] ? 'yes' : 'no'],
            ['Compatible', $status['compatible'] ? 'yes' : 'no'],
            ['Revision profile', $revisions['compatible'] ? 'compatible' : 'missing/incompatible'],
            ['Diagnostics', $status['errors'] === [] ? 'none' : implode(' ', $status['errors'])],
        ]);
        if (!$revisions['compatible']) { $io->error('Install the exact private Revision registry first.'); return Command::FAILURE; }
        if (!$input->getOption('install')) {
            if ($input->getOption('dry-run')) { $io->note($status['compatible'] ? 'No table would be created.' : 'The absent supported table would be created after backup and explicit confirmation.'); }
            return !$status['installed'] || $status['compatible'] ? Command::SUCCESS : Command::FAILURE;
        }
        if ((string) $input->getOption('confirm') !== self::CONFIRMATION) { $io->error('Installation requires a verified backup and --confirm='.self::CONFIRMATION.'.'); return Command::INVALID; }
        try { $result = $this->schema->install(); } catch (\Throwable $exception) { $io->error($exception->getMessage()); return Command::FAILURE; }
        $io->success($result['created'] === [] ? 'Compatible artifact registry already existed; no schema write was performed.' : 'The exact additive artifact registry table was created.');
        return Command::SUCCESS;
    }
}
