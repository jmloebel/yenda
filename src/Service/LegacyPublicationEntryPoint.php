<?php

declare(strict_types=1);

namespace App\Service;

/** Adds a local-file bootstrap without changing either authoritative JSON payload. */
final class LegacyPublicationEntryPoint
{
    private const MARKER = '<!-- YENDA_PUBLICATION_DATA -->';

    /** The caller must keep this private temporary file until ZipArchive::close(). */
    public static function fromJson(string $templatePath, string $projectData, string $settings): string
    {
        return self::create($templatePath, self::stringChunks($projectData), self::stringChunks($settings));
    }

    public static function fromFiles(string $templatePath, string $projectDataPath, string $settingsPath): string
    {
        return self::create($templatePath, self::fileChunks($projectDataPath), self::fileChunks($settingsPath));
    }

    private static function create(string $templatePath, iterable $projectData, iterable $settings): string
    {
        $template = @file_get_contents($templatePath);
        if ($template === false || substr_count($template, self::MARKER) !== 1) {
            throw new \RuntimeException('Publication entry point template is missing or invalid.');
        }
        [$before, $after] = explode(self::MARKER, $template, 2);
        $path = tempnam(sys_get_temp_dir(), 'yenda-publication-entry-');
        if ($path === false) {
            throw new \RuntimeException('Could not stage publication entry point.');
        }
        $output = null;
        try {
            $output = @fopen($path, 'wb');
            if ($output === false) {
                throw new \RuntimeException('Could not write publication entry point.');
            }
            self::write($output, $before);
            foreach (['settings' => $settings, 'projectdata' => $projectData] as $name => $chunks) {
                self::write($output, '<script type="application/json" id="yendapub-embedded-'.$name.'">');
                foreach ($chunks as $chunk) {
                    // Escape at the HTML raw-text boundary, not with HTML entities.
                    // This is lossless JSON (including literal HTML and </script>),
                    // never executable JS. Chunking bounds the extra export memory.
                    self::write($output, str_replace(['<', '>', '&'], ['\\u003c', '\\u003e', '\\u0026'], $chunk));
                }
                self::write($output, "</script>\n");
            }
            // file:// also blocks loading a Worker script by URL. Bundle only
            // these two trusted release assets; research data is never code.
            $workerSource = '';
            foreach (['yendapub/js/libs/elasticlunr.min.js', 'yendapub/js/yenda.pub.search.js'] as $asset) {
                $source = @file_get_contents(dirname($templatePath).'/'.$asset);
                if ($source === false) {
                    throw new \RuntimeException('Publication search worker asset is unavailable.');
                }
                $workerSource .= $source."\n;\n";
            }
            self::write($output, '<script type="application/json" id="yendapub-embedded-search-worker">'
                .json_encode($workerSource, JSON_THROW_ON_ERROR | JSON_HEX_TAG | JSON_HEX_AMP)
                ."</script>\n");
            self::write($output, $after);
            if (!fflush($output)) {
                throw new \RuntimeException('Could not finish publication entry point.');
            }
        } catch (\Throwable $error) {
            @unlink($path);
            throw $error;
        } finally {
            if (is_resource($output)) {
                fclose($output);
            }
        }

        return $path;
    }

    private static function stringChunks(string $json): iterable
    {
        for ($offset = 0, $length = strlen($json); $offset < $length; $offset += 65536) {
            yield substr($json, $offset, 65536);
        }
    }

    private static function fileChunks(string $path): iterable
    {
        $input = @fopen($path, 'rb');
        if ($input === false) {
            throw new \RuntimeException('Could not read publication bootstrap payload.');
        }
        try {
            while (!feof($input)) {
                $chunk = fread($input, 65536);
                if ($chunk === false) {
                    throw new \RuntimeException('Could not read publication bootstrap payload.');
                }
                yield $chunk;
            }
        } finally {
            fclose($input);
        }
    }

    /** @param resource $output */
    private static function write($output, string $text): void
    {
        while ($text !== '') {
            $written = fwrite($output, $text);
            if ($written === false || $written === 0) {
                throw new \RuntimeException('Could not write publication entry point.');
            }
            $text = substr($text, $written);
        }
    }
}
