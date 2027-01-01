<?php

namespace App\Model\legacy\publication;

use App\Entity\legacy\GroupTypes;
use App\Entity\legacy\YLGroup;

final class YLPubGroup
{
    public string $base = 'YLGroup';
    public int $id;
    public string $sortOrder;
    public ?string $uuid;
    public array $metadata;
    public string $type;
    public array $contents = [];

    public function __construct(YLGroup $group, array $metadata = [])
    {
        $this->id = $group->getId();
        $this->type = self::mapType($group->getType());
        $this->uuid = $group->getUUID();
        $this->metadata = array_values($metadata);
        $this->sortOrder = $group->getSortOrder() ?? '';
    }

    public function setContents(array $contents): void
    {
        $normalized = [];
        foreach ($contents as $contentId) {
            $normalized[] = (int) $contentId;
        }

        $this->contents = $normalized;

        $order = [];
        $position = 0;
        foreach (explode(',', $this->sortOrder) as $contentId) {
            $contentId = trim($contentId);
            if ($contentId === '' || !ctype_digit($contentId)) {
                continue;
            }

            $order[(int) $contentId] = $position;
            $position++;
        }

        $indexedContents = [];
        foreach ($this->contents as $index => $contentId) {
            $indexedContents[] = [
                'id' => $contentId,
                'position' => $order[$contentId] ?? -1,
                'index' => $index,
            ];
        }

        usort(
            $indexedContents,
            static function (array $left, array $right): int {
                $positionComparison = $left['position'] <=> $right['position'];
                if ($positionComparison !== 0) {
                    return $positionComparison;
                }

                return $left['index'] <=> $right['index'];
            }
        );

        $this->contents = array_map(
            static fn (array $item): int => $item['id'],
            $indexedContents
        );
    }

    private static function mapType(GroupTypes $type): string
    {
        return match ($type) {
            GroupTypes::HIGROUP_REGULAR => 'regular',
            GroupTypes::HIGROUP_IMPORT => 'import',
            GroupTypes::HIGROUP_TRASH => 'trash',
            GroupTypes::HIGROUP_TAG => 'tag',
        };
    }
}

?>
