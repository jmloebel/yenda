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
    name: 'app:legacy-password-hash:audit',
    description: 'Read-only inventory of staged adaptive and legacy password verifiers.',
)]
final class LegacyPasswordHashAuditCommand extends Command
{
    public function __construct(private readonly LegacyPasswordHashManager $passwordHashes)
    {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this->addOption('format', null, InputOption::VALUE_REQUIRED, 'Output format: table or json.', 'table');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        $audit = $this->passwordHashes->audit();
        if ($input->getOption('format') === 'json') {
            $output->writeln(json_encode($audit, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));

            return !$audit['migrationModeValid']
                || $audit['invalidAdaptive'] > 0
                || $audit['invalidRollback'] > 0
                || ($audit['migrationMode'] === LegacyPasswordHashManager::MIGRATION_ON_SUCCESS && !$audit['migrationReady'])
                ? Command::FAILURE
                : Command::SUCCESS;
        }
        if ($input->getOption('format') !== 'table') {
            $io->error('Unsupported output format. Use table or json.');

            return Command::INVALID;
        }
        $io->title('Yenda password-hash migration audit (read-only)');
        $io->table(['Check', 'Value'], [
            ['Migration mode', $audit['migrationMode']],
            ['Migration mode valid', $audit['migrationModeValid'] ? 'yes' : 'no (disabled)'],
            ['Argon2id runtime', $audit['argon2idAvailable'] ? 'available' : 'unavailable'],
            ['Credential table', $audit['tableAvailable'] ? 'available' : 'not installed'],
            ['Rollback key', $audit['rollbackKeyConfigured'] ? 'configured' : 'not configured'],
            ['Migration writes', $audit['migrationReady'] ? 'ready' : 'disabled/unavailable'],
            ['User accounts', (string) $audit['users']],
            ['Adaptive verifiers', (string) $audit['adaptive']],
            ['Pending legacy accounts', (string) $audit['pendingLegacy']],
            ['Legacy verifiers retained', (string) $audit['retainedLegacy']],
            ['Legacy verifiers retired', (string) $audit['retiredLegacy']],
            ['Invalid adaptive rows', (string) $audit['invalidAdaptive']],
            ['Rollback records verified', (string) $audit['rollbackVerified']],
            ['Invalid rollback records', (string) $audit['invalidRollback']],
        ]);

        if (!$audit['migrationModeValid']) {
            $io->error('Unsupported YENDA_PASSWORD_HASH_MIGRATION value; migration was disabled safely.');

            return Command::FAILURE;
        }
        if ($audit['invalidAdaptive'] > 0 || $audit['invalidRollback'] > 0) {
            $io->error('Invalid adaptive or rollback records require review before rollout or verifier retirement.');

            return Command::FAILURE;
        }
        if ($audit['migrationMode'] === LegacyPasswordHashManager::MIGRATION_ON_SUCCESS && !$audit['migrationReady']) {
            $io->error('Migration is enabled but the additive table or rollback key is unavailable.');

            return Command::FAILURE;
        }

        $io->success('Credential inventory completed without exposing verifier material.');

        return Command::SUCCESS;
    }
}
