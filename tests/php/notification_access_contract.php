<?php
declare(strict_types=1);
require dirname(__DIR__).'/fixtures/editor-browser/application.php';

use App\Notification\LegacyNotificationServer;
use App\Notification\NotificationConnectionInterface;
use App\Security\BrowserNotificationTokenStore;
use App\Security\BrowserSessionRevocationStore;
use App\Entity\legacy\YLUser;
use Psr\Log\NullLogger;

final class NotificationAccessProbe implements NotificationConnectionInterface
{
    public array $messages = [];
    public ?int $closed = null;
    public function __construct(private int $id) {}
    public function getId(): int { return $this->id; }
    public function getClientIdentifier(): string { return 'fixture-'.$this->id; }
    public function send(string $payload): void { $this->messages[] = json_decode($payload, true, 32, JSON_THROW_ON_ERROR); }
    public function close(int $code = 1000, string $reason = ''): void { $this->closed = $code; }
}
$root = realpath(sys_get_temp_dir()).'/yenda-editor-browser-'.bin2hex(random_bytes(8));
$repo = dirname(__DIR__, 2);
$kernel = null;
$remove = static function (string $path) use (&$remove): void {
    if (is_link($path) || !is_dir($path)) { unlink($path); return; }
    foreach (scandir($path) as $entry) if ($entry !== '.' && $entry !== '..') $remove($path.'/'.$entry);
    rmdir($path);
};
try {
    foreach (['', '/app', '/app/var', '/app/var/log', '/media', '/sessions'] as $directory) mkdir($root.$directory, 0700);
    foreach (['config', 'src', 'vendor', 'migrations', 'resources', 'composer.json'] as $entry) symlink($repo.'/'.$entry, $root.'/app/'.$entry);
    $secret = bin2hex(random_bytes(32)); $password = bin2hex(random_bytes(16));
    file_put_contents($root.'/runtime.json', json_encode(['profile' => 'yenda-editor-browser-v1', 'origin' => 'http://127.0.0.1:18099', 'secret' => $secret, 'password' => $password]));
    chmod($root.'/runtime.json', 0600);
    // Preparation has the same path/ownership/configuration guards as the browser harness.
    $process = proc_open([PHP_BINARY, $repo.'/tests/fixtures/editor-browser/state.php', $root, 'prepare'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $output = stream_get_contents($pipes[1]).stream_get_contents($pipes[2]); fclose($pipes[1]); fclose($pipes[2]);
    if (proc_close($process) !== 0) throw new RuntimeException($output);
    [$kernel] = editorBrowserFixture($root); $kernel->boot();
    $app = new Symfony\Bundle\FrameworkBundle\Console\Application($kernel);
    $command = $app->find('app:legacy-notification-server');
    if ($command instanceof Symfony\Component\Console\Command\LazyCommand) $command = $command->getCommand();
    $server = (new ReflectionProperty($command, 'notificationServer'))->getValue($command);
    $service = (new ReflectionProperty($server, 'notificationService'))->getValue($server);
    $authorization = (new ReflectionProperty($server, 'authorization'))->getValue($server);
    $processMessage = new ReflectionMethod($server, 'processMessage');
    $registry = $kernel->getContainer()->get('doctrine'); $em = $registry->getManager(); $db = $em->getConnection();
    $revocations = new BrowserSessionRevocationStore($secret, $root.'/app');
    $tokens = new BrowserNotificationTokenStore($registry, $secret, $root.'/app'); $tokens->setSessionRevocationStore($revocations);
    $user = static fn (string $name) => $em->getRepository(YLUser::class)->findOneBy(['userName' => $name]);
    $subscribe = static function (int $id, string $credentials, int $project = 1) use ($processMessage, $server): NotificationAccessProbe {
        $connection = new NotificationAccessProbe($id);
        $processMessage->invoke($server, $connection, json_encode(['request' => 'subscribe-project', 'credentials' => $credentials, 'projectID' => $project]));
        return $connection;
    };
    $results = [];
    $outsider = $subscribe(1, 'browser_outsider:'.$password);
    $results['authenticated nonmember denied before presence disclosure'] = $outsider->closed === 1008 && $outsider->messages === [];
    $guest = $subscribe(2, 'browser_guest:'.$password);
    $admin = $subscribe(3, 'browser_admin:'.$password);
    $results['Guest and Admin receive authorized presence'] = $guest->closed === null && ($guest->messages[0]['message'] ?? '') === 'subscribe-project' && ($admin->messages[0]['message'] ?? '') === 'project-subscribers';
    $sysop = $subscribe(4, 'sysop:'.$password);
    $results['sysop without explicit membership allowed'] = $sysop->closed === null && $sysop->messages !== [];
    $results['nonexistent project denied even for sysop'] = $subscribe(5, 'sysop:'.$password, 999999)->closed === 1008;
    $grant = $authorization->authorize('browser_admin:'.$password, 'grant-probe', 1);
    $results['grant stores no plaintext password'] = $grant !== null && !str_contains(json_encode($grant), $password);
    $results['unsubscribe project zero allowed'] = $authorization->authorize('browser_admin:'.$password, 'grant-probe', 0) !== null;
    $db->executeStatement("UPDATE ylrole SET type = 0 WHERE project_id = 1 AND user_id = (SELECT id FROM yluser WHERE username = 'browser_admin')");
    $results['demotion to Guest retains read notifications'] = $authorization->isCurrent($grant);
    $db->executeStatement("DELETE FROM ylrole WHERE project_id = 1 AND user_id = (SELECT id FROM yluser WHERE username = 'browser_guest')");
    $late = $subscribe(12, 'browser_user:'.$password);
    $presence = array_values(array_filter($late->messages, static fn (array $message): bool => $message['message'] === 'project-subscribers'));
    $results['presence excludes revoked peers before next poll'] = $presence !== []
        && !in_array('browser_guest', array_column($presence[0]['data'], 'username'), true);
    $server->flushQueuedNotifications();
    $results['idle revocation closes existing Guest connection'] = $guest->closed === 1008;
    $readerUser = $user('browser_user'); $readerId = $readerUser->getId();
    $token = $tokens->issue($readerUser, time() + 120)['token'];
    $browser = $subscribe(6, 'session:'.$token);
    $tokens->revoke($token); $server->flushQueuedNotifications();
    $results['logout token deletion closes already-subscribed socket'] = $browser->closed === 1008;
    $token = $tokens->issue($user('browser_user'), time() + 120)['token'];
    $browser = $subscribe(7, 'session:'.$token);
    $revocations->revokeAllForUser($readerId); $server->flushQueuedNotifications();
    $results['global account revocation closes subscribed socket'] = $browser->closed === 1008;
    $legacy = $subscribe(8, 'browser_user:'.$password);
    $readerUser = $user('browser_user'); $readerUser->setPassword($password.'-new'); $em->flush();
    $server->flushQueuedNotifications();
    $results['legacy password rotation closes subscribed socket'] = $legacy->closed === 1008;
    $results['old password cannot reuse worker identity map'] = $subscribe(9, 'browser_user:'.$password)->closed === 1008;
    $fresh = $subscribe(10, 'browser_user:'.$password.'-new');
    $results['new password works without worker restart'] = $fresh->closed === null;
    $db->executeStatement("DELETE FROM ylrole WHERE user_id = ?", [$readerId]);
    $db->executeStatement('DELETE FROM yluser WHERE id = ?', [$readerId]);
    $server->flushQueuedNotifications();
    $results['deleted account denied despite worker cache'] = $fresh->closed === 1008;
    // Omit the new dependency as a stale compiled container would: never allow access.
    $stale = new LegacyNotificationServer($service, new NullLogger()); $connection = new NotificationAccessProbe(11);
    $processMessage->invoke($stale, $connection, json_encode(['request' => 'subscribe-project', 'credentials' => 'sysop:'.$password, 'projectID' => 1]));
    $results['missing authorization dependency fails closed'] = $connection->closed === 1008 && $connection->messages === [];
    $db->executeStatement('ALTER TABLE ylrole RENAME TO qualification_unavailable_role');
    $server->flushQueuedNotifications();
    $results['authorization storage failure closes rather than using stale access'] = $admin->closed === 1008;
    echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR).PHP_EOL;
    if (in_array(false, $results, true)) exit(1);
} finally {
    $kernel?->shutdown();
    if (is_dir($root)) $remove($root);
}
