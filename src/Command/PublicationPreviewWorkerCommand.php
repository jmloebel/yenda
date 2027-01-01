<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationPreviewJobManager;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

#[AsCommand(name: 'app:publication-preview-worker', description: 'Builds one private immutable Publication preview in the background.')]
final class PublicationPreviewWorkerCommand extends Command
{
    public function __construct(private readonly PublicationPreviewJobManager $jobs) { parent::__construct(); }
    protected function configure(): void
    {
        $this->addArgument('job-id', InputArgument::REQUIRED)
            ->addOption('startup-token', null, InputOption::VALUE_REQUIRED, 'Internal native-launch acknowledgement nonce.');
    }
    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $id = (string) $input->getArgument('job-id');
        if (preg_match('/\A[0-9a-f]{32}\z/D', $id) !== 1) { return Command::INVALID; }
        return $this->jobs->run($id, $input->getOption('startup-token')) ? Command::SUCCESS : Command::FAILURE;
    }
}
