<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\PublicationRevisionException;
use App\Service\PublicationRevisionMaterializer;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:publication-revisions:materialize', description: 'Builds one private immutable VALIDATED candidate; it never publishes or seals.')]
final class PublicationRevisionMaterializeCommand extends Command
{
    public function __construct(private readonly PublicationRevisionMaterializer $materializer) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addArgument('project-id', InputArgument::REQUIRED, 'Local Project ID.')
            ->addArgument('publication-uuid', InputArgument::REQUIRED, 'Publication UUID.')
            ->addArgument('draft-version', InputArgument::REQUIRED, 'Exact reviewed draft version.')
            ->addArgument('actor-user-id', InputArgument::REQUIRED, 'Exact Project Admin or Sysop user ID.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        foreach (['project-id', 'draft-version', 'actor-user-id'] as $argument) {
            if (!ctype_digit((string) $input->getArgument($argument)) || (int) $input->getArgument($argument) < 1) { $io->error($argument.' must be a positive integer.'); return Command::INVALID; }
        }
        try {
            $result = $this->materializer->materialize((int) $input->getArgument('project-id'), (string) $input->getArgument('publication-uuid'), (int) $input->getArgument('draft-version'), (int) $input->getArgument('actor-user-id'));
        } catch (PublicationRevisionException $exception) {
            $io->error('Private materialization failed closed: '.$exception->reasonCode.'.'); return Command::FAILURE;
        }
        $io->success('Private immutable candidate reached VALIDATED. No HTTP route, SEALED state or public access was created.');
        $io->table(['Property', 'Value'], [['Revision UUID', $result['revision']['revisionUuid']], ['State', $result['revision']['state']], ['Integrity profile', $result['integrity']['profile']], ['Revision digest', $result['integrity']['revisionDigest']], ['Artifacts', $result['integrity']['artifactCount']], ['Media', $result['integrity']['mediaCount']]]);
        return Command::SUCCESS;
    }
}
