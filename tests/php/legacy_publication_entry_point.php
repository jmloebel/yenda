<?php
declare(strict_types=1);
require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\LegacyPublicationEntryPoint;

$template = dirname(__DIR__, 2).'/public/app/previewer/offline.html';
$hostile = "{#}literal{#}</script><script>globalThis.injected=true</script><!-- <script> & <b>Ägypten</b>\n\"'\\\u{2028}\u{2029}";
$data = json_encode(['items' => new stdClass(), 'label' => $hostile, 'padding' => str_repeat('Ω<&>', 40000)], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
$settings = '{"datafile":"../../../projectdata.json","base":"img/","groupmenu":[17],"imprint":{"de":"</ScRiPt><p>© &</p>"}}';
$files = [];
try {
    $files[] = $dataPath = tempnam(sys_get_temp_dir(), 'yenda-entry-data-');
    $files[] = $settingsPath = tempnam(sys_get_temp_dir(), 'yenda-entry-settings-');
    file_put_contents($dataPath, $data); file_put_contents($settingsPath, $settings);
    $files[] = $fromJson = LegacyPublicationEntryPoint::fromJson($template, $data, $settings);
    $files[] = $fromFiles = LegacyPublicationEntryPoint::fromFiles($template, $dataPath, $settingsPath);
    $html = file_get_contents($fromJson);
    $before = glob(sys_get_temp_dir().'/yenda-publication-entry-*');
    $missingRefused = $templateRefused = false;
    try { LegacyPublicationEntryPoint::fromFiles($template, $dataPath.'.missing', $settingsPath); }
    catch (RuntimeException) { $missingRefused = true; }
    try { LegacyPublicationEntryPoint::fromJson($dataPath, $data, $settings); }
    catch (RuntimeException) { $templateRefused = true; }
    $checks = [
        'string and streaming builders produce identical offline entries' => $html === file_get_contents($fromFiles),
        'original JSON files remain byte identical' => file_get_contents($dataPath) === $data && file_get_contents($settingsPath) === $settings,
        'staging is private' => (fileperms($fromJson) & 0777) === 0600,
        'missing payload and template fail closed without leaked staging files' => $missingRefused && $templateRefused && $before === glob(sys_get_temp_dir().'/yenda-publication-entry-*'),
    ];
    echo json_encode(['checks' => $checks, 'html' => $html, 'data' => $data, 'settings' => $settings], JSON_THROW_ON_ERROR);
} finally {
    foreach ($files as $file) @unlink($file);
}
