<?php

namespace App\Model\legacy\publication;

use App\Entity\legacy\YLObjectContent;

class YLPubObjectContent
{
    public int $id;
    public string $uuid;
    public array $metadata;

    public function __construct(YLObjectContent $content, array $metadata = [])
    {
        $this->id = $content->getId();
        $this->uuid = $content->getUUID();
        $this->metadata = array_values($metadata);
    }
}

?>
