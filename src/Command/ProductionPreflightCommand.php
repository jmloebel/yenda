<?php

namespace App\Command;

use App\Service\ProductionReadinessChecker;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(
    name: 'app:production:preflight',
    description: 'Checks production configuration, the persistent media path, and the existing database without writing to them.',
)]
final class ProductionPreflightCommand extends Command
{
    public function __construct(private readonly ProductionReadinessChecker $readinessChecker)
    {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this->addOption(
            'require-project-data',
            null,
            InputOption::VALUE_NONE,
            'Fail unless the existing ylproject table contains at least one row.',
        );
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $checks = $this->readinessChecker->check((bool) $input->getOption('require-project-data'));

        $io->title('Yenda production preflight (read-only)');
        $io->table(
            ['Check', 'Result', 'Details'],
            array_map(
                static fn (array $check): array => [
                    $check['name'],
                    $check['ok'] ? 'OK' : 'FAIL',
                    $check['message'],
                ],
                $checks,
            ),
        );

        if (!$this->readinessChecker->isReady($checks)) {
            $io->error('Production preflight failed. No release was activated.');

            return Command::FAILURE;
        }

        $io->success('Production configuration and existing data passed every read-only check.');

        return Command::SUCCESS;
    }
}
