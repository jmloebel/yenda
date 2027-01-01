<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\IiifCanonicalOrigin;

$resolve = static function (string $origin, string $environment): string {
    try {
        return (new IiifCanonicalOrigin($origin, $environment))->get();
    } catch (Throwable) {
        return 'rejected';
    }
};

echo json_encode([
    'productionHttps' => $resolve('https://APP.EXAMPLE.ORG/', 'prod'),
    'productionMissing' => $resolve('', 'prod'),
    'productionHttp' => $resolve('http://app.example.org', 'prod'),
    'productionPath' => $resolve('https://app.example.org/base', 'prod'),
    'credentialed' => $resolve('https://user:fixture-only@app.example.org', 'prod'),
    'query' => $resolve('https://app.example.org?token=fixture-only', 'prod'),
    'developmentLocalhost' => $resolve('http://localhost:8000/', 'dev'),
    'testLoopback' => $resolve('http://127.0.0.1:8099', 'test'),
    'developmentLanHttp' => $resolve('http://192.0.2.1:8000', 'dev'),
], JSON_THROW_ON_ERROR);
