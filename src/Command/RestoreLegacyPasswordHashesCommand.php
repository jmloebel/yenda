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
    name: 'app:legacy-password-hash:restore',
    description: 'Restore current Java-era verifiers before rolling back to a pre-adaptive release.',
)]
final class RestoreLegacyPasswordHashesCommand extends Command
{
    private const CONFIRMATION = 'restore-legacy-password-verifiers';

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
            $io->error('No verifiers changed. Supply the exact --confirm value only immediately before rollback.');

            return Command::INVALID;
        }

        try {
            $restored = $this->passwordHashes->restoreLegacyVerifiers();
        } catch (\Throwable $exception) {
            $io->error('Legacy verifier restoration failed atomically: '.$exception->getMessage());

            return Command::FAILURE;
        }

        $io->success(sprintf('%d current legacy verifier(s) restored for application rollback.', $restored));
        $io->warning('Disable YENDA_PASSWORD_HASH_MIGRATION before activating the older release.');

        return Command::SUCCESS;
    }
}
