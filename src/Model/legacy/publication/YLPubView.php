<?php

namespace App\Model\legacy\publication;

use App\Entity\legacy\YLLayer;
use App\Entity\legacy\YLView;

final class YLPubView extends YLPubObjectContent
{
    public string $base = 'YLView';
    public array $layers = [];
    public string $sortOrder;
    public int $width = 0;
    public int $height = 0;

    public function __construct(YLView $view, array $metadataByOwner = [], ?int $projectId = null)
    {
        $projectId ??= $view->getProject()->getId();
        parent::__construct($view, $metadataByOwner[$view->getId()] ?? []);

        $this->width = $view->getWidth();
        $this->height = $view->getHeight();
        $this->sortOrder = $view->getSortOrder();

        foreach ($view->getLayers() as $layer) {
            if ($layer instanceof YLLayer && $layer->getProject()->getId() === $projectId) {
                $this->layers[] = new YLPubLayer($layer, $metadataByOwner[$layer->getId()] ?? [], $projectId);
            }
        }
    }
}

?>
