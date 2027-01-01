<?php

declare(strict_types=1);

namespace App\Service;

use Ramsey\Uuid\Uuid;
use Symfony\Component\DependencyInjection\Attribute\Exclude;

/** Closed revision-scoped identity family. */
#[Exclude]
final class PublicationRevisionIds
{
    private string $base;
    private string $origin;
    private string $publicationUuid;

    public function __construct(string $origin, string $publicationUuid, string $revisionUuid)
    {
        $publicationUuid = $this->uuid($publicationUuid);
        $revisionUuid = $this->uuid($revisionUuid);
        $this->origin = rtrim($origin, '/');
        $this->publicationUuid = $publicationUuid;
        $this->base = $this->origin.'/iiif/3/publication/'.$publicationUuid.'/revision/'.$revisionUuid;
    }

    public function base(): string { return $this->base; }
    public function collection(): string { return $this->base.'/collection'; }
    public function manifest(string $objectUuid): string { return $this->base.'/object/'.$this->uuid($objectUuid).'/manifest'; }
    public function canvas(string $viewUuid): string { return $this->base.'/view/'.$this->uuid($viewUuid).'/canvas'; }
    public function paintingPage(string $viewUuid): string { return $this->base.'/view/'.$this->uuid($viewUuid).'/annotation-page/painting'; }
    public function layerPage(string $viewUuid): string { return $this->base.'/view/'.$this->uuid($viewUuid).'/annotation-page/layers'; }
    public function painting(string $viewUuid): string { return $this->paintingPage($viewUuid).'/annotation'; }
    public function layer(string $layerUuid): string { return $this->base.'/layer/'.$this->uuid($layerUuid).'/annotation'; }
    public function link(string $layerUuid): string { return $this->layer($layerUuid).'/link'; }
    public function tag(string $layerUuid, string $tagUuid): string { return $this->layer($layerUuid).'/tag/'.$this->uuid($tagUuid); }
    public function image(string $viewUuid): string { return $this->base.'/view/'.$this->uuid($viewUuid).'/image/full.jpg'; }
    public function graph(): string { return $this->base.'/graph'; }
    public function projectIdentity(string $projectUuid): string { return $this->origin.'/id/project/'.$this->uuid($projectUuid); }
    public function publicationIdentity(): string { return $this->origin.'/id/publication/'.$this->publicationUuid; }
    public function entity(string $projectUuid, string $type, string $entityUuid): string
    {
        if (!in_array($type, ['object', 'view', 'layer', 'tag'], true)) { throw new \InvalidArgumentException('Unsupported Yenda graph entity type.'); }
        return $this->projectIdentity($projectUuid).'/entity/'.$type.'/'.$this->uuid($entityUuid);
    }
    public function metadataRecord(string $projectUuid, int $recordId): string
    {
        if ($recordId < 1) { throw new \InvalidArgumentException('Metadata record identity is invalid.'); }
        return $this->projectIdentity($projectUuid).'/metadata-record/'.$recordId;
    }
    public function metadataEntry(string $projectUuid, int $entryId): string
    {
        if ($entryId < 1) { throw new \InvalidArgumentException('Metadata entry identity is invalid.'); }
        return $this->projectIdentity($projectUuid).'/metadata-entry/'.$entryId;
    }
    public function metadataTemplate(string $projectUuid, int $templateId): string
    {
        if ($templateId < 1) { throw new \InvalidArgumentException('Metadata template identity is invalid.'); }
        return $this->projectIdentity($projectUuid).'/metadata-template/'.$templateId;
    }
    public function metadataField(string $projectUuid, int $fieldId): string
    {
        if ($fieldId < 1) { throw new \InvalidArgumentException('Metadata field identity is invalid.'); }
        return $this->projectIdentity($projectUuid).'/metadata-field/'.$fieldId;
    }

    private function uuid(string $uuid): string
    {
        $uuid = strtolower(trim($uuid));
        if (!Uuid::isValid($uuid) || Uuid::fromString($uuid)->toString() !== $uuid) {
            throw new \InvalidArgumentException('Publication Revision identifiers require canonical UUIDs.');
        }
        return $uuid;
    }
}
