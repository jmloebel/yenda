<?php

namespace App\Command;

use App\Service\OperationalAssuranceEvidenceStore;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;

#[AsCommand(
    name: 'app:record-operational-assurance',
    description: 'Records the result of an independently verified backup, restore drill or media-fixity job; it does not run that job.',
)]
final class RecordOperationalAssuranceCommand extends Command
{
    public function __construct(private readonly OperationalAssuranceEvidenceStore $evidenceStore)
    {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addArgument('type', InputArgument::REQUIRED, 'Evidence type: backup, restoreDrill or mediaFixity.')
            ->addArgument('outcome', InputArgument::REQUIRED, 'Independently verified outcome: success or failure.')
            ->setHelp('Call this command only after the external procedure has finished and verified its result. The command records an allow-listed outcome and never starts a backup, restore, scan, migration or database mutation.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $type = (string) $input->getArgument('type');
        $outcome = (string) $input->getArgument('outcome');
        if (!in_array($type, OperationalAssuranceEvidenceStore::TYPES, true)
            || !in_array($outcome, ['success', 'failure'], true)
        ) {
            $output->writeln('<error>Invalid evidence type or outcome.</error>');

            return Command::INVALID;
        }

        try {
            $this->evidenceStore->record($type, $outcome);
        } catch (\LogicException $exception) {
            $output->writeln('<error>'.$exception->getMessage().'</error>');

            return Command::INVALID;
        } catch (\Throwable) {
            $output->writeln('<error>Operational assurance evidence could not be recorded.</error>');

            return Command::FAILURE;
        }

        $output->writeln('<info>Externally verified operational outcome recorded.</info>');

        return Command::SUCCESS;
    }
}
