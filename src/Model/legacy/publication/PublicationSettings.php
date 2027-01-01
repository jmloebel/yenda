<?php

namespace App\Model\legacy\publication;

final class PublicationSettings
{
    public ?string $datafile = null;
    public ?string $base = null;
    public string $logo = 'yendapub/img/home.png';
    public ?array $groupmenu = null;
    public ?array $textmenu = null;
    public ?array $lighttablemenu = null;
    public string $projectVersion = '1.0';
}

?>