<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationRevisionMaterializer;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:publication-revisions:reconcile', description: 'Verifies and reconciles bounded private BUILDING candidates.')]
final class PublicationRevisionReconcileCommand extends Command
{
    public function __construct(private readonly PublicationRevisionMaterializer $materializer) { parent::__construct(); }
    protected function configure(): void { $this->addOption('limit', null, InputOption::VALUE_REQUIRED, 'Maximum BUILDING attempts.', '100'); }
    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output); $limit = filter_var($input->getOption('limit'), FILTER_VALIDATE_INT);
        if (!is_int($limit) || $limit < 1 || $limit > 1000) { $io->error('--limit must be between 1 and 1000.'); return Command::INVALID; }
        try { $result = $this->materializer->reconcile($limit); } catch (\Throwable) { $io->error('Private Revision reconciliation failed closed.'); return Command::FAILURE; }
        $io->table(['Recovered VALIDATED', 'Failed expired', 'Still pending'], [[$result['recovered'], $result['failed'], $result['pending']]]);
        $io->success('Reconciliation inspected complete integrity evidence; directory presence alone was not accepted.'); return Command::SUCCESS;
    }
}
