<?php
declare(strict_types=1);

namespace App\Command;

use App\Service\DockerFirstRunProvisioner;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:docker-setup-recover', description: 'Inspects a failed completed Docker setup; explicitly finishes only a verified untouched seed.')]
final class DockerSetupRecoverCommand extends Command
{
    public function __construct(private readonly DockerFirstRunProvisioner $provisioner) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addOption('reference', null, InputOption::VALUE_REQUIRED, 'Exact reference displayed by the failed wizard.');
        $this->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'FINISH VERIFIED SETUP <reference>. Omit for read-only inspection.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $reference = $input->getOption('reference');
        $confirmation = $input->getOption('confirm');
        if (!is_string($reference) || preg_match('/^[a-f0-9]{32}$/D', $reference) !== 1
            || ($confirmation !== null && $confirmation !== 'FINISH VERIFIED SETUP '.$reference)) {
            $io->error('An exact --reference is required; completion additionally requires --confirm="FINISH VERIFIED SETUP <reference>".');
            return Command::INVALID;
        }
        try {
            $result = $this->provisioner->recoverCompletedSeed($reference, $confirmation !== null);
            $io->success($result['completed'] ? 'Verified first-run setup is complete. Original credentials and Project data were preserved.'
                : 'Eligible: schema, migration and untouched initial account/Project verify. No state was changed. Rerun with the exact confirmation to finish.');
            return Command::SUCCESS;
        } catch (\DomainException $exception) {
            $io->error($exception->getMessage());
        } catch (\Throwable) {
            $io->error('Recovery could not be fully verified/completed. Inspect setup state and logs; do not delete data or force READY.');
        }
        return Command::FAILURE;
    }
}
