<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationRevisionSealService;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:publication-revisions:reconcile-seals', description: 'Verifies private VALIDATED/SEALED trees and explicitly recovers rename-before-DB seal crashes.')]
final class PublicationRevisionSealReconcileCommand extends Command
{
    private const CONFIRMATION = 'reconcile-yenda-publication-revision-seals';
    public function __construct(private readonly PublicationRevisionSealService $seals) { parent::__construct(); }
    protected function configure(): void
    {
        $this->addOption('limit', null, InputOption::VALUE_REQUIRED, 'Maximum VALIDATED/SEALED rows.', '100')
            ->addOption('apply', null, InputOption::VALUE_NONE, 'Apply fully verified rename-before-DB recovery.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Required exact confirmation when --apply is used.');
    }
    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output); $limit = filter_var($input->getOption('limit'), FILTER_VALIDATE_INT); $apply = (bool) $input->getOption('apply');
        if (!is_int($limit) || $limit < 1 || $limit > 1000) { $io->error('--limit must be between 1 and 1000.'); return Command::INVALID; }
        if ($apply && $input->getOption('confirm') !== self::CONFIRMATION) { $io->error('--apply requires --confirm='.self::CONFIRMATION); return Command::INVALID; }
        try { $result = $this->seals->reconcile($limit, $apply); }
        catch (\Throwable) { $io->error('Revision seal verification failed closed.'); return Command::FAILURE; }
        $io->table(['Inspected', 'Valid', 'Recoverable', 'Recovered', 'Busy', 'Invalid'], [[$result['inspected'], $result['valid'], $result['recoverable'], $result['recovered'], $result['busy'], $result['invalid']]]);
        if ($result['invalid'] > 0) { $io->error('One or more immutable Revision trees are missing, ambiguous or corrupt.'); return Command::FAILURE; }
        if (!$apply && $result['recoverable'] > 0) { $io->warning('Verified rename-before-DB state found. Re-run with the explicit --apply confirmation to repair registry state.'); }
        if ($result['busy'] > 0) { $io->warning('One or more Revisions are currently seal-locked and were not inspected; retry after the active operation finishes.'); }
        $io->success($apply ? 'Explicit seal reconciliation complete.' : 'Read-only seal verification complete.');
        return Command::SUCCESS;
    }
}
