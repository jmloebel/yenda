<?php

declare(strict_types=1);

require dirname(__DIR__, 2).'/vendor/autoload.php';

use App\Service\PublicationMediaCas;
use App\Service\PublicationRevisionStorage;

if ($argc !== 9) { fwrite(STDERR, "invalid worker arguments\n"); exit(2); }
[$script, $root, $source, $digest, $length, $width, $height, $barrier, $viewUuid] = $argv;
$deadline = microtime(true) + 10.0;
while (!is_file($barrier) && microtime(true) < $deadline) { usleep(1000); }
if (!is_file($barrier)) { fwrite(STDERR, "barrier timeout\n"); exit(3); }
try {
    $result = (new PublicationMediaCas(new PublicationRevisionStorage($root)))->install($source, [
        'viewUuid' => $viewUuid,
        'sha256' => $digest,
        'byteLength' => (int) $length,
        'mediaType' => 'image/jpeg',
        'width' => (int) $width,
        'height' => (int) $height,
    ]);
    echo json_encode($result, JSON_THROW_ON_ERROR);
} catch (Throwable $exception) {
    fwrite(STDERR, $exception::class.": ".$exception->getMessage()."\n");
    exit(1);
}
