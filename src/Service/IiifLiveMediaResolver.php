<?php

declare(strict_types=1);

namespace App\Service;

use App\Repository\YendaStorageManager;

/** Resolves only the existing JPEG full derivative recorded for a View. */
final class IiifLiveMediaResolver
{
    public function __construct(private readonly YendaStorageManager $storageManager)
    {
    }

    /**
     * @param array{id:int, projectId:int, hash:string, width:int, height:int} $view
     * @return array{path:string, mediaType:'image/jpeg'}|null
     */
    public function resolve(array $view): ?array
    {
        $path = $this->storageManager->resolveExistingFullDerivative(
            $view['projectId'],
            $view['id'],
            $view['hash'],
        );
        if ($path === null) {
            return null;
        }

        $finfo = new \finfo(FILEINFO_MIME_TYPE);
        $mediaType = $finfo->file($path);
        if ($mediaType !== 'image/jpeg') {
            return null;
        }

        $dimensions = @getimagesize($path);
        if (!is_array($dimensions)
            || ($dimensions[0] ?? null) !== $view['width']
            || ($dimensions[1] ?? null) !== $view['height']
        ) {
            return null;
        }

        return ['path' => $path, 'mediaType' => 'image/jpeg'];
    }
}
