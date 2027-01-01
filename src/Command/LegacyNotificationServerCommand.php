<?php

namespace App\Command;

use App\Notification\LegacyNotificationServer;
use App\Notification\LegacyNotificationService;
use App\Service\OperationalHeartbeatStore;
use Amp\Http\Server\DefaultErrorHandler;
use Amp\Http\Server\Router;
use Amp\Http\Server\SocketHttpServer;
use Amp\Socket\InternetAddress;
use Amp\Socket\SocketException;
use Amp\Websocket\Server\Rfc6455Acceptor;
use Amp\Websocket\Server\Websocket;
use Psr\Log\LoggerInterface;
use Revolt\EventLoop;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Style\SymfonyStyle;

use function Amp\trapSignal;

#[AsCommand(name: 'app:legacy-notification-server', description: 'Runs the legacy websocket notification server.')]
final class LegacyNotificationServerCommand extends Command
{
    private bool $heartbeatWarningLogged = false;

    public function __construct(
        private readonly LegacyNotificationServer $notificationServer,
        private readonly LegacyNotificationService $notificationService,
        private readonly LoggerInterface $logger,
        private readonly ?OperationalHeartbeatStore $heartbeatStore = null,
    ) {
        parent::__construct();
    }

    protected function configure(): void
    {
        $this
            ->addOption('host', null, InputOption::VALUE_REQUIRED, 'Public websocket host name.', '127.0.0.1')
            ->addOption('bind', null, InputOption::VALUE_REQUIRED, 'Bind address for the websocket server.', '127.0.0.1')
            ->addOption('port', null, InputOption::VALUE_REQUIRED, 'Websocket port.', '8081')
            ->addOption('path', null, InputOption::VALUE_REQUIRED, 'Legacy websocket route path.', '/api/legacy/notification');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $io = new SymfonyStyle($input, $output);

        $host = (string) $input->getOption('host');
        $bind = (string) $input->getOption('bind');
        $path = (string) $input->getOption('path');
        $port = (int) $input->getOption('port');

        if ($port <= 0 || $port > 65535) {
            $io->error('The websocket port must be between 1 and 65535.');

            return Command::INVALID;
        }

        $path = '/'.ltrim($path, '/');
        if ($path === '/') {
            $io->error('The websocket path must not be empty.');

            return Command::INVALID;
        }

        try {
            $address = new InternetAddress($bind, $port);
        } catch (SocketException $exception) {
            $io->error(sprintf('Invalid websocket bind address: %s', $exception->getMessage()));

            return Command::INVALID;
        }

        $this->notificationServer->boot();

        $errorHandler = new DefaultErrorHandler();
        $server = SocketHttpServer::createForDirectAccess(
            logger: $this->logger,
            enableCompression: false,
            allowedMethods: ['GET'],
        );
        $server->expose($address);

        $websocket = new Websocket(
            $server,
            $this->logger,
            new Rfc6455Acceptor($errorHandler),
            $this->notificationServer,
        );
        $router = new Router($server, $this->logger, $errorHandler);
        $router->addRoute('GET', $path, $websocket);

        $server->start($router, $errorHandler);
        $this->writeHeartbeat('running');

        $flushTimer = EventLoop::repeat(1.0, function (): void {
            $this->notificationServer->flushQueuedNotifications();
        });
        $heartbeatTimer = EventLoop::repeat(5.0, function (): void {
            $this->writeHeartbeat('running');
        });
        $cleanupTimer = EventLoop::repeat(60.0, function (): void {
            $this->notificationService->cleanupOutbox();
        });

        $io->writeln(sprintf('Legacy notification websocket listening on ws://%s:%d%s', $host, $port, $path));
        $io->writeln(sprintf('Notification outbox: %s', $this->notificationService->getOutboxDirectory()));

        try {
            trapSignal([\SIGINT, \SIGTERM]);
        } finally {
            EventLoop::cancel($flushTimer);
            EventLoop::cancel($heartbeatTimer);
            EventLoop::cancel($cleanupTimer);
            $server->stop();
            $this->writeHeartbeat('stopped');
        }

        return Command::SUCCESS;
    }

    private function writeHeartbeat(string $state): void
    {
        if ($this->heartbeatStore === null) {
            return;
        }
        try {
            $this->heartbeatStore->write('notification-server', $state);
            $this->heartbeatWarningLogged = false;
        } catch (\Throwable $exception) {
            // The collaboration channel remains available even if its optional
            // status evidence cannot be written.
            if (!$this->heartbeatWarningLogged) {
                $this->logger->warning('Could not update notification status heartbeat.', [
                    'exception' => $exception::class,
                ]);
                $this->heartbeatWarningLogged = true;
            }
        }
    }
}
