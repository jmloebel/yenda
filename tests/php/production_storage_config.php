<?php

declare(strict_types=1);

use App\Repository\YendaStorageManager;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$configuredPath = (string) ($argv[1] ?? '');
$_SERVER['YENDA_STORAGE_DIR'] = $configuredPath;
$_ENV['YENDA_STORAGE_DIR'] = $configuredPath;
putenv('YENDA_STORAGE_DIR='.$configuredPath);

try {
    new YendaStorageManager();
    echo json_encode([
        'valid' => true,
        'repositoryLocation' => YendaStorageManager::getRepositoryLocation(),
    ], JSON_THROW_ON_ERROR);
} catch (Throwable $exception) {
    echo json_encode([
        'valid' => false,
        'message' => $exception->getMessage(),
    ], JSON_THROW_ON_ERROR);
}
