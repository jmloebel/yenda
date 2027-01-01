<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationDraftRegistrySchema;
use App\Service\PublicationRevisionRegistrySchema;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:publication-revisions:schema', description: 'Inspects or explicitly installs the private Publication Revision registry.')]
final class PublicationRevisionSchemaCommand extends Command
{
    private const CONFIRMATION = 'install-yenda-publication-revisions-v1';

    public function __construct(private readonly PublicationRevisionRegistrySchema $schema, private readonly PublicationDraftRegistrySchema $draftSchema) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addOption('install', null, InputOption::VALUE_NONE, 'Create absent supported tables; never alter or replace existing tables.')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Show whether installation would be required without writing.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact confirmation for --install.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $status = $this->schema->status();
        $draft = $this->draftSchema->status();
        if ($input->getOption('install') && $input->getOption('dry-run')) { $io->error('Choose either --install or --dry-run.'); return Command::INVALID; }
        $io->title('Private Publication Revision registry');
        $io->table(['Property', 'Value'], [['Profile', $status['profile']], ['Installed', $status['installed'] ? 'yes' : 'no'], ['Compatible', $status['compatible'] ? 'yes' : 'no'], ['Draft profile', $draft['compatible'] ? 'compatible' : 'missing/incompatible'], ['Diagnostics', $status['errors'] === [] ? 'none' : implode(' ', $status['errors'])]]);
        if (!$draft['compatible']) { $io->error('Install the exact private Publication draft registry first.'); return Command::FAILURE; }
        if (!$input->getOption('install')) { if ($input->getOption('dry-run')) { $io->note($status['compatible'] ? 'No table would be created.' : 'Absent supported tables would be created after backup and explicit confirmation.'); return !$status['installed'] || $status['compatible'] ? Command::SUCCESS : Command::FAILURE; } return $status['compatible'] ? Command::SUCCESS : Command::FAILURE; }
        if ((string) $input->getOption('confirm') !== self::CONFIRMATION) { $io->error('Installation requires a verified backup and --confirm='.self::CONFIRMATION.'.'); return Command::INVALID; }
        try { $result = $this->schema->install(); } catch (\Throwable $exception) { $io->error($exception->getMessage()); return Command::FAILURE; }
        $io->success($result['created'] === [] ? 'Compatible Revision registry already existed; no schema write was performed.' : sprintf('%d supported Revision table(s) created.', count($result['created'])));
        return Command::SUCCESS;
    }
}
