<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\DockerReleaseContract;
use App\Service\DockerUpdateLifecycle;
use App\Service\DockerUpdatePreflight;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:docker:update', description: 'Runs explicit, recoverable Docker release preflight and activation phases.')]
final class DockerUpdateCommand extends Command
{
    public function __construct(
        private readonly DockerUpdatePreflight $preflight,
        private readonly DockerUpdateLifecycle $lifecycle,
        private readonly DockerReleaseContract $release,
    ) { parent::__construct(); }

    protected function configure(): void
    {
        $this
            ->addOption('phase', null, InputOption::VALUE_REQUIRED, 'preflight, prepare, commit, abort, recover, rollback-plan, rollback-prepare, rollback-commit, rollback-abort or upgrade-plan')
            ->addOption('update-id', null, InputOption::VALUE_REQUIRED)
            ->addOption('backup-id', null, InputOption::VALUE_REQUIRED)
            ->addOption('source-version', null, InputOption::VALUE_REQUIRED)
            ->addOption('source-build', null, InputOption::VALUE_REQUIRED)
            ->addOption('source-app-image', null, InputOption::VALUE_REQUIRED)
            ->addOption('source-database-image', null, InputOption::VALUE_REQUIRED)
            ->addOption('target-app-image', null, InputOption::VALUE_REQUIRED)
            ->addOption('target-database-image', null, InputOption::VALUE_REQUIRED)
            ->addOption('reason', null, InputOption::VALUE_REQUIRED, 'Bounded non-secret failure code.', 'ACTIVATION_FAILED')
            ->addOption('allow-update-id', null, InputOption::VALUE_REQUIRED, 'Allow only this prepared update during postflight.')
            ->addOption('format', null, InputOption::VALUE_REQUIRED, 'human or ids', 'human');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $phase = (string) $input->getOption('phase');
        try {
            return match ($phase) {
                'preflight' => $this->runPreflight($input, $io),
                'prepare' => $this->finishPhase($io, $this->lifecycle->prepareUpdate(
                    $this->required($input, 'update-id'),
                    $this->required($input, 'backup-id'),
                    $this->required($input, 'source-app-image'),
                    $this->required($input, 'source-database-image'),
                    $this->required($input, 'target-app-image'),
                    $this->required($input, 'target-database-image'),
                ), 'Update activation prepared.'),
                'commit' => $this->finishPhase($io, $this->lifecycle->commitUpdate($this->required($input, 'update-id')), 'Update activation recorded.'),
                'abort' => $this->finishPhase($io, $this->lifecycle->abortUpdate($this->required($input, 'update-id'), (string) $input->getOption('reason')), 'Failed activation recorded; installed release remains unchanged.'),
                'recover' => $this->finishPhase($io, $this->lifecycle->recover($this->required($input, 'update-id')), 'Interrupted release operation reconciled.'),
                'rollback-plan' => $this->rollbackPlan($input, $output, $io),
                'rollback-prepare' => $this->finishPhase($io, $this->lifecycle->prepareRollback($this->required($input, 'update-id'), $this->required($input, 'backup-id')), 'Exact-image rollback prepared.'),
                'rollback-commit' => $this->finishPhase($io, $this->lifecycle->commitRollback($this->required($input, 'update-id')), 'Exact-image rollback recorded.'),
                'rollback-abort' => $this->finishPhase($io, $this->lifecycle->abortRollback($this->required($input, 'update-id'), (string) $input->getOption('reason')), 'Failed rollback attempt recorded; installed release remains unchanged.'),
                'upgrade-plan' => $this->upgradePlan($io),
                default => throw new \InvalidArgumentException('A recognized --phase is required.'),
            };
        } catch (\InvalidArgumentException|\DomainException $exception) {
            $io->error('Release operation refused: '.$exception->getMessage());
            return Command::INVALID;
        } catch (\Throwable $exception) {
            $io->error('Release operation failed safely. Persistent research data was not modified.');
            return Command::FAILURE;
        }
    }

    private function runPreflight(InputInterface $input, SymfonyStyle $io): int
    {
        $sourceBuild = filter_var($this->required($input, 'source-build'), FILTER_VALIDATE_INT);
        if (!is_int($sourceBuild) || $sourceBuild < 1) { throw new \InvalidArgumentException('Source build must be a positive integer.'); }
        $checks = $this->preflight->check(
            $this->required($input, 'source-version'),
            $sourceBuild,
            $this->required($input, 'source-app-image'),
            $this->required($input, 'source-database-image'),
            $this->required($input, 'target-app-image'),
            $this->required($input, 'target-database-image'),
            trim((string) $input->getOption('allow-update-id')) ?: null,
        );
        $io->title('Yenda Docker update preflight (read-only)');
        $io->table(['Check', 'Result', 'Details'], array_map(static fn (array $check): array => [$check['name'], $check['ok'] ? 'OK' : 'FAIL', $check['message']], $checks));
        if (!$this->preflight->passes($checks)) {
            $io->error('Candidate activation refused. No persistent state was changed.');
            return Command::FAILURE;
        }
        $io->success('Candidate release, existing data and rollback boundary are compatible.');
        return Command::SUCCESS;
    }

    private function rollbackPlan(InputInterface $input, OutputInterface $output, SymfonyStyle $io): int
    {
        $plan = $this->lifecycle->rollbackPlan($this->required($input, 'update-id'));
        if ($input->getOption('format') === 'ids') {
            $output->writeln($plan['applicationImage'].' '.$plan['databaseImage']);
            return Command::SUCCESS;
        }
        $io->table(['Release', 'Version', 'Build'], [
            ['Current', $plan['targetVersion'], (string) $plan['targetBuild']],
            ['Rollback target', $plan['sourceVersion'], (string) $plan['sourceBuild']],
        ]);
        $io->success('The recorded source images remain within the explicit rollback floor.');
        return Command::SUCCESS;
    }

    private function upgradePlan(SymfonyStyle $io): int
    {
        if (!$this->release->needsPersistentUpgrade()) {
            $automatic = $this->release->automaticSchema();
            $io->success(sprintf(
                'No destructive or rollback-incompatible persistent upgrade is required. The isolated startup gate reconciles %s through %s.',
                $automatic['profile'],
                $automatic['doctrineLatest'],
            ));
            return Command::SUCCESS;
        }
        $io->error('This release declares a persistent upgrade, but no matching reviewed upgrade implementation is present.');
        return Command::FAILURE;
    }

    /** @param array<string, mixed> $record */
    private function finishPhase(SymfonyStyle $io, array $record, string $message): int
    {
        $io->success($message.' Audit ID: '.(string) ($record['updateId'] ?? 'unknown'));
        return Command::SUCCESS;
    }

    private function required(InputInterface $input, string $name): string
    {
        $value = trim((string) $input->getOption($name));
        if ($value === '') { throw new \InvalidArgumentException('Missing --'.$name.'.'); }
        return $value;
    }
}
