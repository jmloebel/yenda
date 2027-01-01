<?php

declare(strict_types=1);

use Symfony\Component\Yaml\Yaml;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$root = dirname(__DIR__, 2);
$compose = Yaml::parseFile($root.'/compose.yaml');
$services = is_array($compose['services'] ?? null) ? $compose['services'] : [];
$serialized = json_encode($compose, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
$appServices = ['web', 'notifications', 'jobs'];

$hardened = true;
$persistent = true;
foreach ($appServices as $name) {
    $service = $services[$name] ?? [];
    $hardened = $hardened
        && ($service['user'] ?? null) === '10001:10001'
        && ($service['read_only'] ?? null) === true
        && ($service['cap_drop'] ?? null) === ['ALL']
        && in_array('no-new-privileges:true', $service['security_opt'] ?? [], true);
    $mounts = implode("\n", $service['volumes'] ?? []);
    foreach (['/srv/yenda/media', '/srv/yenda/publications', '/app/var/sessions', '/app/var/legacy-export-jobs', '/app/var/publication-preview-jobs', '/run/yenda-secrets:ro'] as $target) {
        $persistent = $persistent && str_contains($mounts, $target);
    }
}
$assistance=$services['assistance']??[];
$assistanceMounts=implode("\n",$assistance['volumes']??[]);
$assistanceHardened=($assistance['user']??null)==='10001:10001' && ($assistance['read_only']??null)===true
    && ($assistance['cap_drop']??null)===['ALL'] && in_array('no-new-privileges:true',$assistance['security_opt']??[],true)
    && str_contains($assistanceMounts,'/srv/yenda/media:ro') && str_contains($assistanceMounts,'/run/yenda-secrets:ro');

$webPorts = $services['web']['ports'] ?? [];
$results = [
    'Compose defines the runtime plus automatic schema and separate custody operations services' => array_keys($services) === ['bootstrap', 'database', 'setup', 'migrations', 'web', 'notifications', 'jobs', 'assistance', 'operations', 'yenda-ops']
        && ($services['operations']['profiles'] ?? null) === ['operations']
        && ($services['yenda-ops']['profiles'] ?? null) === ['operations']
        && !isset($services['migrations']['profiles']),
    'application image is built once through bootstrap and reused by runtime roles' => isset($services['bootstrap']['build'])
        && !isset($services['setup']['build']) && !isset($services['migrations']['build']) && !isset($services['web']['build'])
        && !isset($services['notifications']['build']) && !isset($services['jobs']['build'])
        && !isset($services['assistance']['build'])
        && !isset($services['operations']['build']) && !isset($services['yenda-ops']['build']),
    'only loopback HTTP is published' => $webPorts === ['${YENDA_HTTP_BIND:-127.0.0.1}:${YENDA_HTTP_PORT:-8080}:8080']
        && !isset($services['database']['ports']) && !isset($services['notifications']['ports']) && !isset($services['jobs']['ports']) && !isset($services['assistance']['ports']),
    'database and notification traffic remain on the internal backend' => ($compose['networks']['backend']['internal'] ?? null) === true
        && in_array('backend', $services['database']['networks'] ?? [], true)
        && in_array('backend', $services['notifications']['networks'] ?? [], true)
        && in_array('backend', $services['assistance']['networks'] ?? [], true),
    'web notification job and assistance processes are non-root read-only and capability dropped' => $hardened && $assistanceHardened,
    'authoritative and continuity stores are explicit bind mounts' => $persistent,
    'runtime waits for the automatic schema gate' => ($services['web']['depends_on']['bootstrap']['condition'] ?? null) === 'service_completed_successfully'
        && ($services['web']['depends_on']['database']['condition'] ?? null) === 'service_healthy'
        && ($services['web']['depends_on']['migrations']['condition'] ?? null) === 'service_completed_successfully'
        && ($services['notifications']['depends_on']['migrations']['condition'] ?? null) === 'service_completed_successfully'
        && ($services['jobs']['depends_on']['migrations']['condition'] ?? null) === 'service_completed_successfully'
        && ($services['assistance']['depends_on']['migrations']['condition'] ?? null) === 'service_completed_successfully',
    'normal services use safe feature defaults' => ($services['web']['environment']['YENDA_PUBLIC_IIIF_ENABLED'] ?? null) === '0'
        && ($services['web']['environment']['YENDA_BACKGROUND_WORKER_MODE'] ?? null) === 'queue'
        && ($services['web']['environment']['YENDA_DEBUG_AUTOLOGIN_USERNAME'] ?? null) === '',
    'Docker socket and privileged mode are absent' => !str_contains($serialized, '/var/run/docker.sock') && !str_contains($serialized, '"privileged":true'),
    'database runtime has no host port and runs at the fixed identity' => ($services['database']['user'] ?? null) === '10002:10002'
        && ($services['database']['read_only'] ?? null) === true
        && ($services['database']['cap_drop'] ?? null) === ['ALL'],
    'temporary setup secrets are absent from ordinary workers' => !str_contains(implode("\n", $services['notifications']['volumes'] ?? []), '/run/yenda-setup')
        && !str_contains(implode("\n", $services['jobs']['volumes'] ?? []), '/run/yenda-setup')
        && !str_contains($assistanceMounts, '/run/yenda-setup')
        && str_contains(implode("\n", $services['web']['volumes'] ?? []), '/run/yenda-setup-web:ro')
        && !str_contains(implode("\n", $services['web']['volumes'] ?? []), '/run/yenda-setup-database')
        && str_contains(implode("\n", $services['setup']['volumes'] ?? []), '/run/yenda-setup-database')
        && str_contains(implode("\n", $services['database']['volumes'] ?? []), '/run/yenda-setup-database:ro'),
    'maintenance authority is isolated to automatic migrations and explicit operations' => str_contains(implode("\n", $services['operations']['volumes'] ?? []), '/run/yenda-operations-secrets:ro')
        && str_contains(implode("\n", $services['migrations']['volumes'] ?? []), '/run/yenda-operations-secrets:ro')
        && ($services['migrations']['entrypoint'] ?? null) === ['/bin/sh', '-c']
        && str_contains((string) ($services['migrations']['command'][0] ?? ''), 'DockerSchemaExtensionsCommand.php')
        && str_contains((string) ($services['migrations']['command'][0] ?? ''), 'yenda-entrypoint migrations')
        && !str_contains(implode("\n", $services['web']['volumes'] ?? []), '/run/yenda-operations-secrets')
        && !str_contains(implode("\n", $services['setup']['volumes'] ?? []), '/run/yenda-operations-secrets'),
    'coordinated custody operations are explicit high-authority offline jobs without Docker socket access' => ($services['yenda-ops']['user'] ?? null) === '0:0'
        && ($services['yenda-ops']['entrypoint'] ?? null) === ['/usr/local/bin/yenda-ops']
        && in_array('${YENDA_DATA_DIR:-./yenda-data}:/data', $services['yenda-ops']['volumes'] ?? [], true)
        && ($services['yenda-ops']['cap_drop'] ?? null) === ['ALL']
        && ($services['yenda-ops']['cap_add'] ?? null) === ['CHOWN', 'DAC_OVERRIDE', 'FOWNER']
        && !str_contains(implode("\n", $services['yenda-ops']['volumes'] ?? []), '/var/run/docker.sock'),
    'setup and explicit recovery are not deadlocked by fail-closed database health' => ($services['setup']['depends_on']['database']['condition'] ?? null) === 'service_started'
        && ($services['operations']['depends_on']['database']['condition'] ?? null) === 'service_started',
];

echo json_encode($results, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES).PHP_EOL;
