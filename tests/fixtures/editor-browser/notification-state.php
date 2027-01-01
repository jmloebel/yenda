<?php
declare(strict_types=1);
require __DIR__.'/application.php';
if (PHP_SAPI !== 'cli' || count($argv) !== 3) throw new RuntimeException('CLI-only owned fixture helper.');
[$kernel, $data] = editorBrowserFixture($argv[1]);
$kernel->boot();
$registry = $kernel->getContainer()->get('doctrine');
$em = $registry->getManager();
$db = $em->getConnection();
switch ($argv[2]) {
    case 'revoke-guest':
        $db->executeStatement("DELETE FROM ylrole WHERE project_id = 1 AND user_id = (SELECT id FROM yluser WHERE username = 'browser_guest')");
        break;
    case 'rotate-password':
        $user = $em->getRepository(App\Entity\legacy\YLUser::class)->findOneBy(['userName' => 'browser_user']);
        $user->setPassword($data['password'].'-changed'); $em->flush();
        break;
    case 'expired-token':
        $tokens = new App\Security\BrowserNotificationTokenStore($registry, $data['secret'], $kernel->getProjectDir());
        echo json_encode($tokens->issue($em->getRepository(App\Entity\legacy\YLUser::class)->findOneBy(['userName' => 'browser_admin']), time() - 1), JSON_THROW_ON_ERROR);
        break;
    case 'break-access-store':
        $db->executeStatement('ALTER TABLE ylrole RENAME TO qualification_unavailable_role');
        break;
    default: throw new RuntimeException('Unsupported notification fixture phase.');
}
$kernel->shutdown();
