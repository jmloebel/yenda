<?php

namespace App\Service;

use App\Entity\legacy\YLLayer;
use App\Repository\YendaStorageManager;
use Psr\Log\LoggerInterface;

final class LegacyLayerThumbnailRenderer
{
    public function __construct(private readonly LoggerInterface $logger)
    {
    }

    public function hasRequiredMedia(YLLayer $layer): bool
    {
        $previewPath = YendaStorageManager::getPreview($layer->getView());
        if (!is_file($previewPath) || !is_readable($previewPath)) {
            return false;
        }

        if ($this->parsePolygons($layer->getPolygons(), 1000, 1000) !== []) {
            return true;
        }

        $thumbnailPath = YendaStorageManager::getThumbnail($layer->getView());

        return is_file($thumbnailPath) && is_readable($thumbnailPath);
    }

    public function render(YLLayer $layer): ?string
    {
        $previewPath = YendaStorageManager::getPreview($layer->getView());
        if (!is_file($previewPath) || !is_readable($previewPath)) {
            return null;
        }

        $previewImage = @imagecreatefromjpeg($previewPath);
        if ($previewImage === false) {
            return null;
        }

        try {
            $width = imagesx($previewImage);
            $height = imagesy($previewImage);
            $polygons = $this->parsePolygons($layer->getPolygons(), $width, $height);
            if ($polygons === []) {
                $thumbnailPath = YendaStorageManager::getThumbnail($layer->getView());
                if (!is_file($thumbnailPath) || !is_readable($thumbnailPath)) {
                    return null;
                }

                $bitstream = @file_get_contents($thumbnailPath);

                return is_string($bitstream) ? $bitstream : null;
            }

            $minX = $width;
            $minY = $height;
            $maxX = 0;
            $maxY = 0;
            $fillColor = imagecolorallocatealpha(
                $previewImage,
                $layer->getRed(),
                $layer->getGreen(),
                $layer->getBlue(),
                51
            );

            foreach ($polygons as $polygon) {
                if (count($polygon) < 2) {
                    continue;
                }

                $flatPoints = [];
                foreach ($polygon as $point) {
                    $minX = min($minX, $point['x']);
                    $minY = min($minY, $point['y']);
                    $maxX = max($maxX, $point['x']);
                    $maxY = max($maxY, $point['y']);
                    $flatPoints[] = $point['x'];
                    $flatPoints[] = $point['y'];
                }

                imagefilledpolygon($previewImage, $flatPoints, $fillColor);
            }

            if ($maxX <= $minX || $maxY <= $minY) {
                return null;
            }

            $this->drawOutlines($previewImage, $polygons);

            $x = max(0, $minX - 5);
            $y = max(0, $minY - 5);
            $cropWidth = min($width - $x, ($maxX - $minX) + 10);
            $cropHeight = min($height - $y, ($maxY - $minY) + 10);
            if ($cropWidth < 1 || $cropHeight < 1) {
                return null;
            }

            $croppedImage = imagecrop($previewImage, [
                'x' => $x,
                'y' => $y,
                'width' => $cropWidth,
                'height' => $cropHeight,
            ]);
            if ($croppedImage === false) {
                return null;
            }

            $scale = min(128 / max(1, imagesx($croppedImage)), 128 / max(1, imagesy($croppedImage)));
            $targetWidth = max(1, (int) round(imagesx($croppedImage) * $scale));
            $targetHeight = max(1, (int) round(imagesy($croppedImage) * $scale));
            $thumbnailImage = imagecreatetruecolor($targetWidth, $targetHeight);
            if ($thumbnailImage === false) {
                return null;
            }

            imagecopyresampled(
                $thumbnailImage,
                $croppedImage,
                0,
                0,
                0,
                0,
                $targetWidth,
                $targetHeight,
                imagesx($croppedImage),
                imagesy($croppedImage)
            );

            ob_start();
            imagejpeg($thumbnailImage, null, 85);
            $bitstream = ob_get_clean();

            return is_string($bitstream) ? $bitstream : null;
        } catch (\Throwable $exception) {
            $this->logger->error('Failed to render legacy layer thumbnail.', [
                'exception' => $exception,
                'layerId' => $layer->getId(),
            ]);

            return null;
        }
    }

    private function parsePolygons(string $serializedPolygons, int $scaleX, int $scaleY): array
    {
        $polygons = [];
        foreach (explode('|', $serializedPolygons) as $polygonModel) {
            $polygonModel = trim($polygonModel);
            if ($polygonModel === '') {
                continue;
            }

            $parts = explode(';', $polygonModel, 2);
            $vertices = $parts[1] ?? '0.0#0.0';
            $polygon = [];
            foreach (explode(';', $vertices) as $coordinatePair) {
                $coordinates = explode('#', trim($coordinatePair), 2);
                if (count($coordinates) !== 2 || !is_numeric($coordinates[0]) || !is_numeric($coordinates[1])) {
                    continue;
                }

                $polygon[] = [
                    'x' => (int) (((float) $coordinates[0]) * $scaleX),
                    'y' => (int) (((float) $coordinates[1]) * $scaleY),
                ];
            }

            if ($polygon !== []) {
                $polygons[] = $polygon;
            }
        }

        return $polygons;
    }

    private function drawOutlines(\GdImage $image, array $polygons): void
    {
        $transparent = imagecolorallocatealpha($image, 0, 0, 0, 127);
        $white = imagecolorallocate($image, 255, 255, 255);
        $black = imagecolorallocate($image, 0, 0, 0);

        $this->drawStyledOutlines(
            $image,
            $polygons,
            [$white, $white, $white, $white, $transparent, $transparent, $transparent, $transparent]
        );
        $this->drawStyledOutlines(
            $image,
            $polygons,
            [$transparent, $transparent, $transparent, $transparent, $black, $black, $black, $black]
        );
    }

    private function drawStyledOutlines(\GdImage $image, array $polygons, array $style): void
    {
        imagesetthickness($image, 1);
        imagesetstyle($image, $style);

        foreach ($polygons as $polygon) {
            $pointCount = count($polygon);
            if ($pointCount < 2) {
                continue;
            }

            for ($index = 0; $index < $pointCount; $index++) {
                $nextIndex = ($index + 1) % $pointCount;
                imageline(
                    $image,
                    $polygon[$index]['x'],
                    $polygon[$index]['y'],
                    $polygon[$nextIndex]['x'],
                    $polygon[$nextIndex]['y'],
                    IMG_COLOR_STYLED
                );
            }
        }
    }
}
