<?php

namespace App\Command;

use App\Security\LegacyPasswordHashManager;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(
    name: 'app:legacy-password-hash:retire',
    description: 'Retire validated Java-era verifiers after adaptive rollout while retaining encrypted rollback material.',
)]
final class RetireLegacyPasswordHashesCommand extends Command
{
    private const CONFIRMATION = 'retire-legacy-password-verifiers';

    public function __construct(private readonly LegacyPasswordHashManager $passwordHashes)
    {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this->addOption(
            'confirm',
            null,
            InputOption::VALUE_REQUIRED,
            'Required exact acknowledgement: '.self::CONFIRMATION,
        );
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        if ($input->getOption('confirm') !== self::CONFIRMATION) {
            $io->error('No verifiers changed. Run the read-only audit and supply the exact --confirm value.');

            return Command::INVALID;
        }

        try {
            $retired = $this->passwordHashes->retireLegacyVerifiers();
        } catch (\Throwable $exception) {
            $io->error('Legacy verifier retirement failed atomically: '.$exception->getMessage());

            return Command::FAILURE;
        }

        $io->success(sprintf(
            '%d validated legacy verifier(s) retired. Java clients continue through the adaptive server authenticator.',
            $retired,
        ));
        $io->note('Run app:legacy-password-hash:restore before activating a pre-adaptive application release.');

        return Command::SUCCESS;
    }
}
