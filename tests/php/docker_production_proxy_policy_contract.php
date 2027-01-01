<?php

declare(strict_types=1);

use App\Service\DockerProductionProxyPolicy;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$local = (new DockerProductionProxyPolicy(
    'http://localhost:8080',
    'http://localhost:8080',
    '127.0.0.1',
    '127.0.0.1',
))->check();
$production = (new DockerProductionProxyPolicy(
    'https://research.example.org',
    'https://research.example.org/',
    '127.0.0.1',
    '127.0.0.1,REMOTE_ADDR',
))->check();
$publicBind = (new DockerProductionProxyPolicy(
    'https://research.example.org',
    'https://research.example.org',
    '0.0.0.0',
    'REMOTE_ADDR',
))->check();
$untrusted = (new DockerProductionProxyPolicy(
    'https://research.example.org',
    'https://research.example.org',
    '127.0.0.1',
    '127.0.0.1',
))->check();
$splitOrigin = (new DockerProductionProxyPolicy(
    'https://research.example.org',
    'https://publication.example.org',
    '127.0.0.1',
    'REMOTE_ADDR',
))->check();

$results = [
    'loopback HTTP evaluation needs no forwarded-header trust' => $local['ok'] && str_contains($local['message'], 'not required'),
    'supported HTTPS shape trusts only its loopback-reached immediate proxy' => $production['ok'] && str_contains($production['message'], 'explicit immediate-proxy trust'),
    'public application bind fails closed even behind HTTPS' => !$publicBind['ok'],
    'HTTPS without immediate proxy trust fails closed' => !$untrusted['ok'],
    'canonical and Publication origins cannot diverge in the supported production shape' => !$splitOrigin['ok'],
];

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
if (in_array(false, $results, true)) { exit(1); }
