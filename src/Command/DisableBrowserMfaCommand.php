<?php

namespace App\Command;

use App\Entity\legacy\YLUser;
use App\Security\AccountSecurityEventStore;
use App\Security\BrowserMfaStore;
use App\Security\BrowserSessionRevocationStore;
use Doctrine\ORM\EntityManagerInterface;
use Doctrine\Persistence\ManagerRegistry;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

#[AsCommand(
    name: 'app:browser-mfa:disable',
    description: 'Emergency-disable browser MFA for one exact username and revoke all browser sessions.',
)]
final class DisableBrowserMfaCommand extends Command
{
    public function __construct(
        private readonly ManagerRegistry $doctrine,
        private readonly BrowserMfaStore $mfa,
        private readonly BrowserSessionRevocationStore $sessionRevocations,
        private readonly AccountSecurityEventStore $securityEvents,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addArgument('username', InputArgument::REQUIRED, 'Exact Yenda username')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'Must exactly equal disable-browser-mfa:USERNAME');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $username = trim((string) $input->getArgument('username'));
        if ($username === '' || !hash_equals('disable-browser-mfa:'.$username, (string) $input->getOption('confirm'))) {
            $output->writeln('<error>Refusing: pass --confirm=disable-browser-mfa:USERNAME exactly.</error>');

            return Command::FAILURE;
        }
        if (!$this->mfa->isAvailable()) {
            $output->writeln('<error>Browser MFA storage is unavailable; no state was changed.</error>');

            return Command::FAILURE;
        }
        $user = $this->getEntityManager()->getRepository(YLUser::class)->findOneBy(['userName' => $username]);
        if (!$user instanceof YLUser || !hash_equals($user->getUserName(), $username)) {
            $output->writeln('<error>No account has that exact username.</error>');

            return Command::FAILURE;
        }
        try {
            $this->sessionRevocations->revokeAllForUser($user->getId());
            if (!$this->mfa->disable($user)) {
                $output->writeln('<info>Browser MFA is not enabled for this account; nothing changed.</info>');

                return Command::SUCCESS;
            }
        } catch (\Throwable $exception) {
            $output->writeln('<error>Browser MFA could not be disabled; no successful reset is reported.</error>');

            return Command::FAILURE;
        }
        try {
            $this->securityEvents->record('mfa_sysop_reset', 'sysop', 'success', $user->getId(), $user->getUserName());
        } catch (\Throwable) {
            $output->writeln('<comment>Browser MFA was disabled, but its audit entry could not be written.</comment>');
        }
        $output->writeln('<info>Browser MFA disabled and every browser session revoked.</info>');

        return Command::SUCCESS;
    }

    private function getEntityManager(): EntityManagerInterface
    {
        $manager = $this->doctrine->getManager();
        if (!$manager instanceof EntityManagerInterface) {
            throw new \RuntimeException('Doctrine entity manager unavailable.');
        }

        return $manager;
    }
}
