<?php

namespace App\Model\legacy\publication;

final class PublicationExportRequest
{
    // Omission preserves the historical Java/API project-wide payload/media.
    public string $contentScope = 'legacy';
    public array $metadata = [];
    public array $groups = [];
    public array $texts = [];
    public array $lightTables = [];
}

?>
