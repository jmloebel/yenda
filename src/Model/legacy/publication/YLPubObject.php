<?php

namespace App\Model\legacy\publication;

use App\Entity\legacy\YLInscription;
use App\Entity\legacy\YLObject;
use App\Entity\legacy\YLView;

final class YLPubObject
{
    public string $base = 'YLObject';
    public int $id;
    public string $uuid;
    public int $timestamp;
    public array $metadata;
    public array $views = [];
    public int $def = 0;
    public string $sortOrder;

    public function __construct(YLObject $object, array $metadataByOwner = [], ?int $projectId = null)
    {
        $projectId ??= $object->getProject()->getId();
        $this->id = $object->getId();
        $this->uuid = $object->getUUID();
        $this->timestamp = $object->getTimestamp();
        $this->metadata = array_values($metadataByOwner[$object->getId()] ?? []);
        $this->sortOrder = $object->getSortOrder();

        $defaultView = $object->getDefaultView();
        if ($defaultView !== null && $defaultView->getProject()->getId() === $projectId) {
            $this->def = $defaultView->getId();
        }

        foreach ($object->getViews() as $content) {
            if ($content->getProject()->getId() !== $projectId) {
                continue;
            }
            if ($content instanceof YLView) {
                $this->views[] = new YLPubView($content, $metadataByOwner, $projectId);
            } elseif ($content instanceof YLInscription) {
                $this->views[] = new YLPubInscription($content, $metadataByOwner[$content->getId()] ?? []);
            }
        }
    }
}

?>
