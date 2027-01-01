<?php
declare(strict_types=1);

require __DIR__.'/application.php';
if (PHP_SAPI !== 'cli') { throw new RuntimeException('CLI-only fixture preparation.'); }
[$kernel, $root, $data] = nativeHttpQualification($argv[1] ?? '');
$kernel->boot();
$em = $kernel->getContainer()->get('doctrine')->getManager();
$phase = $argv[2] ?? '';
if ($phase === 'prepare') {
    if ($em->getConnection()->createSchemaManager()->listTableNames() !== []) { throw new RuntimeException('Refusing an already seeded fixture.'); }
    (new Doctrine\ORM\Tools\SchemaTool($em))->createSchema($em->getMetadataFactory()->getAllMetadata());
    $user = new App\Entity\legacy\YLUser('Test', 'Researcher', 'native-http@example.test', 'native_http', $data['password']);
    $em->persist($user);
    foreach (['Project A', 'Project B', 'Not a member'] as $i => $title) {
        $project = new App\Entity\legacy\YLProject(); $project->setQuota(1048576);
        $language = new App\Entity\legacy\YLLanguage('de'); $language->setProject($project);
        $project->getLanguages()->add($language); $project->setDefaultLanguage($language);
        $project->getMetadata()->add(new App\Entity\legacy\YLProjectMetadata('de', $title, $project));
        // Model an already initialized project. getProjects intentionally fills
        // missing compatibility preferences; that legacy behavior is unchanged.
        foreach ((new App\Service\LegacyProjectUpgrade())->createMissingPreferences($project) as $preference) { $em->persist($preference); }
        $em->persist($project); $em->flush();
        if ($i < 2) { $em->persist(new App\Entity\legacy\YLRole($user, $project, App\Entity\legacy\YL_Roles::ADMIN)); }
        foreach ([App\Entity\legacy\GroupTypes::HIGROUP_IMPORT, App\Entity\legacy\GroupTypes::HIGROUP_TRASH] as $type) {
            $group = new App\Entity\legacy\YLGroup($type); $group->setProject($project); $em->persist($group);
        }
    }
    $em->flush();
    echo json_encode(['prepared' => true, 'userId' => $user->getId()]).PHP_EOL;
} elseif ($phase === 'warm') {
    (new Symfony\Bundle\FrameworkBundle\Console\Application($kernel))->run(
        new Symfony\Component\Console\Input\ArrayInput(['command' => 'cache:warmup', '--no-interaction' => true])
    );
} elseif ($phase === 'verify') {
    $sessionFiles = glob($root.'/shared/sessions/sess_*') ?: [];
    $content = implode('', array_map('file_get_contents', $sessionFiles));
    echo json_encode(['nativeSessions' => count($sessionFiles), 'hasAuthenticationRecord' => str_contains($content, 'yenda.browser.authentication'),
        'tokenFiles' => count(glob($root.'/shared/var/browser-notification-tokens/*') ?: [])], JSON_THROW_ON_ERROR).PHP_EOL;
} elseif (in_array($phase, ['token', 'renewable', 'expired', 'revoke'], true)) {
    $probe = json_decode(file_get_contents($root.'/probe.json'), true, 8, JSON_THROW_ON_ERROR);
    if (!preg_match('/^YENDASESSID=([a-zA-Z0-9,-]{16,256})$/D', $probe['cookie'] ?? '', $match)
        || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $probe['notificationToken'] ?? '')) {
        throw new RuntimeException('Invalid private session probe.');
    }
    $revocations = new App\Security\BrowserSessionRevocationStore($data['secret'], $kernel->getProjectDir());
    $tokens = new App\Security\BrowserNotificationTokenStore($kernel->getContainer()->get('doctrine'), $data['secret'], $kernel->getProjectDir());
    $tokens->setSessionRevocationStore($revocations);
    if ($phase === 'token') {
        echo json_encode(['valid' => $tokens->resolve($probe['notificationToken']) !== null]).PHP_EOL;
    } elseif ($phase === 'revoke') {
        $user = $em->getRepository(App\Entity\legacy\YLUser::class)->findOneBy(['userName' => 'native_http']);
        $revocations->revokeAllForUser($user->getId());
        echo json_encode(['revoked' => true]).PHP_EOL;
    } else {
        if (!is_file($root.'/shared/sessions/sess_'.$match[1])) { throw new RuntimeException('Existing owned native session required.'); }
        $session = new Symfony\Component\HttpFoundation\Session\Session(new Symfony\Component\HttpFoundation\Session\Storage\NativeSessionStorage([
            'name' => 'YENDASESSID', 'use_cookies' => false, 'use_strict_mode' => true, 'gc_probability' => 0,
        ], new Symfony\Component\HttpFoundation\Session\Storage\Handler\NativeFileSessionHandler($root.'/shared/sessions')));
        $session->setId($match[1]);
        $record = $session->get('yenda.browser.authentication');
        if (!is_array($record)) { throw new RuntimeException('Authenticated fixture session required.'); }
        $record[$phase === 'renewable' ? 'issuedAt' : 'lastSeenAt'] = time() - ($phase === 'renewable' ? 86401 : 604801);
        $session->set('yenda.browser.authentication', $record); $session->save();
        echo json_encode(['aged' => true]).PHP_EOL;
    }
} else { throw new RuntimeException('Unsupported native HTTP fixture phase.'); }
$kernel->shutdown();
