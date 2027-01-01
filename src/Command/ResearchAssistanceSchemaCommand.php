<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\ResearchAssistanceRegistrySchema;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:research-assistance:schema', description: 'Inspects or explicitly installs the private Research assistance registry.')]
final class ResearchAssistanceSchemaCommand extends Command
{
    private const CONFIRMATION = 'install-yenda-research-assistance-v1';

    public function __construct(private readonly ResearchAssistanceRegistrySchema $schema) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addOption('install', null, InputOption::VALUE_NONE, 'Create the absent exact tables; never alter or replace them.')
            ->addOption('dry-run', null, InputOption::VALUE_NONE, 'Inspect without writing.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact confirmation for --install.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        if ($input->getOption('install') && $input->getOption('dry-run')) { $io->error('Choose either --install or --dry-run.'); return Command::INVALID; }
        $status = $this->schema->status();
        $io->title('Private Research assistance registry');
        $io->table(['Property','Value'], [
            ['Profile', $status['profile']],
            ['Installed', $status['installed'] ? 'yes' : 'no'],
            ['Compatible', $status['compatible'] ? 'yes' : 'no'],
            ['Diagnostics', $status['errors'] === [] ? 'none' : implode(' ', $status['errors'])],
        ]);
        if (!$input->getOption('install')) return !$status['installed'] || $status['compatible'] ? Command::SUCCESS : Command::FAILURE;
        if ((string) $input->getOption('confirm') !== self::CONFIRMATION) { $io->error('Installation requires a verified backup and --confirm='.self::CONFIRMATION.'.'); return Command::INVALID; }
        try { $result = $this->schema->install(); } catch (\Throwable $exception) { $io->error($exception->getMessage()); return Command::FAILURE; }
        $io->success($result['created'] === [] ? 'Compatible registry already existed; no schema write was performed.' : 'The exact additive registry tables were created.');
        return Command::SUCCESS;
    }
}
