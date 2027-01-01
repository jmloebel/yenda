<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\ManyToOne;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylflexmetadatatemplate')]
class YLFlexMetadataTemplate {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:"namespaceprefix", type:'string')]
    protected string $namespacePrefix;

    #[Column(name:"namespaceuri", type:'string')]
    protected string $namespaceURI;

    #[Column(name:"namespaceurl", type:'string')]
    protected string $namespaceURL;

    #[OneToMany(cascade:['all'], mappedBy: "template", targetEntity: YLFlexMetadataSet::class)]
    protected Collection $entries;

    // sort property is interpreted and maintained by client
    #[Column(name:"sortorder", type:'text', length: 128000, nullable: false)]
    protected string $sortOrder;

    #[Ignore]
    #[ManyToOne(cascade: ['persist'], targetEntity: YLProject::class, inversedBy: 'templates')]
    #[JoinColumn(name: 'PROJECT_id', nullable: false)]
    protected YLProject $project;

    public function __construct() {
        $this->entries = new ArrayCollection();
        $this->sortOrder = "";
    }


    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getNamespacePrefix():string {
        return $this->namespacePrefix;
    }

    public function setNamespacePrefix(string $namespacePrefix):void {
        $this->namespacePrefix = $namespacePrefix;
    }

    public function getNamespaceURI():string {
        return $this->namespaceURI;
    }

    public function setNamespaceURI(string $namespaceURI):void {
        $this->namespaceURI = $namespaceURI;
    }

    public function getNamespaceURL():string {
        return $this->namespaceURL;
    }

    public function setNamespaceURL(string $namespaceURL):void {
        $this->namespaceURL = $namespaceURL;
    }

    public function getSortOrder():string {
        return $this->sortOrder;
    }

    public function setSortOrder(string $sortOrder):void {
        $this->sortOrder = $sortOrder;
    }

    public function getEntries():Collection {
        return $this->entries;
    }

    public function setEntries(Collection $entries):void {
        $this->entries = $entries;
    }

    
    #[Ignore]
    public function getProject():YLProject {
        return $this->project;
    }

    #[Ignore]
    public function setProject(YLProject $project):void {
        $this->project = $project;
    }

    public function addEntry(YLFlexMetadataSet $set): void {
        if ($set === null) {
            return;
        }

        // Check if entry already exists by ID
        foreach ($this->getEntries() as $entry) {
            if ($entry->getId() === $set->getId()) {
                return;
            }
        }

        $this->getEntries()->add($set);

        // set initial sort order
        $this->sortOrder = $this->sortOrder . "," . $set->getId();
        if (str_starts_with($this->sortOrder, ",")) {
            $this->sortOrder = substr($this->sortOrder, 1);
        }
        $this->setSortOrder($this->sortOrder);
    }

    public function removeEntry(YLFlexMetadataSet $set): void {
        if ($set === null) {
            return;
        }

        // Check if entry exists and get it
        $entryToRemove = null;
        foreach ($this->getEntries() as $entry) {
            if ($entry->getId() === $set->getId()) {
                $entryToRemove = $entry;
                break;
            }
        }

        if ($entryToRemove === null) {
            return;
        }

        $this->getEntries()->removeElement($entryToRemove);

        // update sort order
        if ($this->sortOrder !== null && strlen($this->sortOrder) > 0) {
            try {
                $newOrder = "";
                foreach (explode(",", $this->sortOrder) as $sortId) {
                    if ((int)$sortId !== $set->getId()) {
                        $newOrder = $newOrder . "," . $sortId;
                    }
                }
                $this->sortOrder = $newOrder;
                if (str_starts_with($this->sortOrder, ",")) {
                    $this->sortOrder = substr($this->sortOrder, 1);
                }

                $this->setSortOrder($this->sortOrder);
            } catch (\Exception $e) {
                // invalid sort order format
            }
        }
    }
}
?>
