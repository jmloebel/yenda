<?php

namespace App\Model\legacy\publication;

final class PublicationData
{
    public array $items = [];
    public array $groups = [];
    public array $tags = [];
    public array $languages;
    public ?string $lang = null;
    public array $titles = [];
    public array $templates = [];
    public ?int $start = null;
    public ?string $objectTitleKey = null;

    public function __construct(int $numLangs)
    {
        $this->languages = array_fill(0, max(0, $numLangs), null);
    }
}

?>