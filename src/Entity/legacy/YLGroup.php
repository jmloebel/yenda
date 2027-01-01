<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\InverseJoinColumn;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\JoinTable;
use Doctrine\ORM\Mapping\ManyToMany;
use Doctrine\ORM\Mapping\Table;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylgroup')]
class YLGroup extends YLBase {

    #[Ignore]
    #[Column(name: "visible", type:'boolean')]
    protected bool $visible;

    #[Column(name:"type", type:'integer', enumType: GroupTypes::class)]
    protected GroupTypes $type;

    // sort property is interpreted and maintained by client
    #[Column(name: "sortorder", type:'text', length: 128000, nullable: false)]
    protected string $sortOrder;

    #[Ignore]
    #[ManyToMany(cascade:['persist', 'refresh'], targetEntity: YLBase::class)]
    #[JoinTable(name: "ylgroup_ylbase")]
    #[JoinColumn(name: "YLGroup_id", referencedColumnName:'id')]
    #[InverseJoinColumn(name: "contents_id", referencedColumnName:'id')]
    protected Collection $contents;

    public string $base = "YLGroup";

    public function __construct(?GroupTypes $type=null, ?bool $visible=false, ?string $uuid=null) {
        $this->type = $type;
        $this->visible = $visible;
        $this->contents = new ArrayCollection();
        $this->metadata = new ArrayCollection();
        $this->sortOrder = "";
        if ($uuid == null) {
            $this->uuid = Uuid::uuid4()->toString();
        } else {
            $this->uuid = $uuid;
        }
        $this->touchTimestamp();
    }

    public function getSortOrder():string {
        return $this->sortOrder;
    }

    public function setSortOrder(string $sortOrder):void {
        $this->sortOrder = $sortOrder;
    }
    
    #[Ignore]
    public function isVisible(): bool {
        return $this->visible;
    }

    public function setVisible(bool $visible): void {
        $this->visible = $visible;
    }

    public function getType():GroupTypes {
        return $this->type;
    }

    public function setType(GroupTypes $type):void {
        $this->type = $type;
    }

    #[Ignore]
    public function getContents():Collection {
        return $this->contents;
    }

    public function setContents(Collection $contents):void {
        $this->contents = $contents;
    }

    public function findContentPosition(YLBase $content): int {
        $pos = -1;
        $index = 0;

        foreach ($this->contents as $item) {
            if ($item->getId() === $content->getId()) {
                $pos = $index;
                break;
            }
            $index++;
        }

        return $pos;
    }

    public function contains(YLBase $base): bool {
        if ($base === null) {
            return false;
        }
        foreach ($this->contents as $groupBase) {
            if ($groupBase->getId() === $base->getId()) {
                return true;
            }
        }

        return false;
    }

    public function addContent(YLBase $content): bool {
        if ($content === null) {
            return false;
        }

        if ($this->contains($content)) {
            return false;
        }

        $this->contents->add($content);

        // set initial sort order
        $this->sortOrder = $this->sortOrder . "," . $content->getId();
        if (str_starts_with($this->sortOrder, ",")) {
            $this->sortOrder = substr($this->sortOrder, 1);
        }
        $this->setSortOrder($this->sortOrder);

        return true;
    }

    public function removeContent(YLBase $base): bool {
        $removed = false;
        $pos = $this->findContentPosition($base);
        if ($pos >= 0) {
            // Remove by position from Doctrine collection
            $index = 0;
            foreach ($this->contents as $key => $item) {
                if ($index === $pos) {
                    $this->contents->removeElement($item);
                    break;
                }
                $index++;
            }
            $removed = true;

            // remove content from sort order index if possible
            $newOrder = "";
            $sortPositions = explode(",", $this->getSortOrder());
            foreach ($sortPositions as $sortPos) {
                $sortPos = str_replace(",", "", $sortPos);
                try {
                    $sortId = (int) $sortPos;
                    if ($sortId !== $base->getId()) {
                        $newOrder = $newOrder . "," . $sortPos;
                    }
                } catch (\Exception $e) {
                    // Skip non-numeric values
                }
            }
            if (str_starts_with($newOrder, ",")) {
                $newOrder = substr($newOrder, 1);
            }
            if (str_ends_with($newOrder, ",")) {
                $newOrder = substr($newOrder, 0, strlen($newOrder) - 1);
            }

            $this->setSortOrder($newOrder);
        }

        return $removed;
    }

    public function equals(?object $object): bool {
        if ($object !== null) {
            if ($object instanceof YLGroup) {
                if ($object->getId() === $this->id) {
                    return true;
                }
            }
        }

        return false;
    }


}
?>
