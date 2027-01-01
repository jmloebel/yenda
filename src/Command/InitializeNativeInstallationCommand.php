<?php

declare(strict_types=1);

namespace App\Command;

use App\Service\NativeInstallationInitializer;
use Psr\Log\LoggerInterface;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Question\Question;
use Symfony\Component\Console\Style\SymfonyStyle;

#[AsCommand(name: 'app:installation:initialize', description: 'Inspects or explicitly initializes a new, completely empty native database. Never upgrades or resets an installation.')]
final class InitializeNativeInstallationCommand extends Command
{
    public function __construct(private readonly NativeInstallationInitializer $initializer, private readonly LoggerInterface $logger) { parent::__construct(); }

    protected function configure(): void
    {
        $this->addOption('apply', null, InputOption::VALUE_NONE, 'Explicitly install the schema and first Sysop/Project after empty-database verification.')
            ->addOption('database', null, InputOption::VALUE_REQUIRED, 'Exact existing, empty database name.')
            ->addOption('confirm', null, InputOption::VALUE_REQUIRED, 'INITIALIZE EMPTY DATABASE <name>')
            ->addOption('first-name', null, InputOption::VALUE_REQUIRED)
            ->addOption('last-name', null, InputOption::VALUE_REQUIRED)
            ->addOption('email', null, InputOption::VALUE_REQUIRED)
            ->addOption('project-title', null, InputOption::VALUE_REQUIRED)
            ->addOption('language', null, InputOption::VALUE_REQUIRED, 'Default Project language code.', 'en')
            ->addOption('additional-language', null, InputOption::VALUE_REQUIRED | InputOption::VALUE_IS_ARRAY, 'Additional Project language codes.')
            ->addOption('password-stdin', null, InputOption::VALUE_NONE, 'Read one password line from stdin; never put a password in an argument or environment variable.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);
        try {
            $inspection = $this->initializer->inspect();
            $io->writeln('Database: '.$inspection['database']);
            $io->writeln('Empty: '.($inspection['empty'] ? 'yes' : 'no'));
            if (!$input->getOption('apply')) {
                $io->note('Read-only inspection. No schema, data, account or Project was changed.');
                return $inspection['empty'] ? Command::SUCCESS : Command::FAILURE;
            }
            if (!$inspection['empty'] || $input->getOption('database') !== $inspection['database']
                || $input->getOption('confirm') !== 'INITIALIZE EMPTY DATABASE '.$inspection['database']) {
                throw new \DomainException('An empty database, --database and exact --confirm are required.');
            }
            if ($input->getOption('password-stdin')) {
                $line = fgets(STDIN, 1027);
                if (!is_string($line)) throw new \DomainException('Password stdin is unavailable.');
                $password = rtrim($line, "\r\n");
            } elseif ($input->isInteractive()) {
                $question = (new Question('Choose the Sysop password (12+ bytes): '))->setHidden(true)->setHiddenFallback(false);
                $password = $this->getHelper('question')->ask($input, $output, $question);
                $confirmation = $this->getHelper('question')->ask($input, $output, (new Question('Repeat password: '))->setHidden(true)->setHiddenFallback(false));
                if (!is_string($password) || $password !== $confirmation) throw new \DomainException('Passwords did not match.');
            } else throw new \DomainException('Use an interactive terminal or --password-stdin. No default password exists.');
            $result = $this->initializer->initialize((string) $input->getOption('database'), (string) $input->getOption('confirm'), [
                'firstName' => $input->getOption('first-name'), 'lastName' => $input->getOption('last-name'),
                'email' => $input->getOption('email'), 'projectTitle' => $input->getOption('project-title'),
                'defaultLanguage' => $input->getOption('language'), 'additionalLanguages' => $input->getOption('additional-language'),
            ], (string) $password);
            unset($password, $confirmation);
            $io->success('Created the new installation, sysop account and first Project ('.$result['projectId'].'). Switch to the documented data-only database account before serving requests.');
            return Command::SUCCESS;
        } catch (\DomainException $exception) {
            $io->error($exception->getMessage());
            return Command::INVALID;
        } catch (\Throwable $exception) {
            $reference = bin2hex(random_bytes(8));
            $this->logger->error('Native initialization failed. Reference {reference}; exception {exceptionClass}.', ['reference' => $reference, 'exceptionClass' => $exception::class]);
            $io->error('Initialization stopped. Reference '.$reference.'. Preserve the database and inspect it; DDL may be partial. Nothing was automatically erased.');
            return Command::FAILURE;
        }
    }
}
