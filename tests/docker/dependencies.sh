#!/bin/sh
set -eu

# No host data mounts, database or application setup. Every byte is synthetic.
docker run --rm -i --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --pids-limit 64 --memory 256m \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m,mode=0700,uid=10001,gid=10001 \
    --env OMP_THREAD_LIMIT=1 --env XDG_CACHE_HOME=/tmp --entrypoint php yenda-self-hosted:local <<'PHP'
<?php
require '/app/vendor/autoload.php';
$path = '/tmp/synthetic-ocr.png';
try {
    $image = new Imagick();
    $image->newImage(800, 140, 'white', 'png');
    $text = new ImagickDraw();
    $text->setFont('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf');
    $text->setFontSize(42);
    $text->setFillColor('black');
    $image->annotateImage($text, 25, 85, 0, 'YENDA RESEARCH 2026');
    $image->writeImage($path);
    $process = proc_open(['/usr/bin/tesseract', $path, 'stdout', '-l', 'deu+eng', '--psm', '6'], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($process)) throw new RuntimeException('OCR did not start.');
    fclose($pipes[0]);
    $output = stream_get_contents($pipes[1]); fclose($pipes[1]);
    stream_get_contents($pipes[2]); fclose($pipes[2]);
    $status = proc_close($process);
    $image->thumbnailImage(400, 70);
    $checks = [
        'updated_php' => PHP_VERSION === '8.5.12',
        'opcache_built_in' => extension_loaded('Zend OPcache'),
        'updated_imagick' => phpversion('imagick') === '3.8.1',
        'updated_symfony' => Symfony\Component\HttpKernel\Kernel::VERSION === '8.1.11',
        'updated_orm' => Composer\InstalledVersions::getPrettyVersion('doctrine/orm') === '3.7.6',
        'updated_dbal' => Composer\InstalledVersions::getPrettyVersion('doctrine/dbal') === '4.5.0',
        'image_resize' => $image->getImageWidth() === 400 && $image->getImageHeight() === 70,
        'real_de_en_ocr' => $status === 0 && str_contains((string) $output, 'YENDA RESEARCH 2026'),
        'no_runtime_composer_or_node' => !file_exists('/usr/local/bin/composer') && !file_exists('/usr/local/bin/node'),
    ];
    echo json_encode($checks, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT).PHP_EOL;
    $passed = !in_array(false, $checks, true);
} finally { if (is_file($path)) unlink($path); }
exit($passed ? 0 : 1);
PHP
