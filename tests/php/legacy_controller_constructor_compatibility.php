<?php

declare(strict_types=1);

$environment = [
    'APP_ENV' => 'test',
    'APP_DEBUG' => '0',
    'DATABASE_URL' => 'sqlite:///:memory:',
    'LOCK_DSN' => 'flock',
    'YENDA_STORAGE_DIR' => sys_get_temp_dir().'/yenda-constructor-compatibility-storage',
];
foreach ($environment as $name => $value) {
    $_SERVER[$name] = $_ENV[$name] = $value;
    putenv($name.'='.$value);
}

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Controller\LegacyController;
use App\Kernel;
use App\Notification\LegacyNotificationService;
use App\Service\LegacyExportJobManager;
use App\Service\LegacyLayerThumbnailRenderer;
use App\Service\LegacyProjectLanguageLifecycle;
use App\Service\LegacyProjectUpgrade;
use App\Service\LegacyPublicationReadModel;
use App\Service\LegacyTemplateLifecycle;

$kernel = new Kernel('test', false);
try {
    $kernel->boot();
    $services = $kernel->getContainer()->get('test.service_container');
    $baseDependencies = [
        $services->get('doctrine'),
        $services->get('logger'),
        $services->get('request_stack'),
        $services->get(LegacyNotificationService::class),
        $services->get(LegacyExportJobManager::class),
        $services->get(LegacyLayerThumbnailRenderer::class),
        $services->get(LegacyPublicationReadModel::class),
    ];
    $languageLifecycle = $services->get(LegacyProjectLanguageLifecycle::class);
    $templateLifecycle = $services->get(LegacyTemplateLifecycle::class);
    $projectUpgrade = $services->get(LegacyProjectUpgrade::class);

    $layouts = [
        [...$baseDependencies, $projectUpgrade],
        [...$baseDependencies, $languageLifecycle, $projectUpgrade],
        [...$baseDependencies, $languageLifecycle, $templateLifecycle, $projectUpgrade],
    ];
    foreach ($layouts as $dependencies) {
        new LegacyController(...$dependencies);
    }

    echo json_encode([
        'layouts' => array_map('count', $layouts),
        'serviceVersion' => LegacyController::getServiceVersion(),
    ], JSON_THROW_ON_ERROR).PHP_EOL;
} finally {
    $kernel->shutdown();
}
