<?php

namespace App\Model\legacy\publication;

use App\Entity\legacy\YLLayer;

final class YLPubLayer
{
    public string $base = 'YLLayer';
    public int $id;
    public string $uuid;
    public array $metadata;
    public int $red;
    public int $green;
    public int $blue;
    public float $opacity;
    public int $link = 0;
    public string $polygons;

    public function __construct(YLLayer $layer, array $metadata = [], ?int $projectId = null)
    {
        $projectId ??= $layer->getProject()->getId();
        $this->id = $layer->getId();
        $this->uuid = $layer->getUUID();
        $this->metadata = array_values($metadata);
        $this->red = $layer->getRed();
        $this->green = $layer->getGreen();
        $this->blue = $layer->getBlue();
        $this->opacity = $layer->getOpacity();
        $this->polygons = $layer->getPolygons();

        if (
            $layer->getLink() instanceof \App\Entity\legacy\YLBase
            && $layer->getLink()->getProject()->getId() === $projectId
        ) {
            $this->link = $layer->getLink()->getId();
        }
    }
}

?>
