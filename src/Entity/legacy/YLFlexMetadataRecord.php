<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Symfony\Component\PropertyInfo\Type;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylflexmetadatarecord')]
class YLFlexMetadataRecord {

    #[Id]
    #[Column(type: 'integer')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name: 'language', type: 'string', nullable: false)]
    protected string $language;

    #[OneToMany(targetEntity: YLKeyValue::class, mappedBy: "parent", cascade: ["all"], orphanRemoval: true)]
    protected $contents;

    #[Ignore]
    #[ManyToOne(targetEntity: YLBase::class, cascade: ["persist"], inversedBy:'metadata')]
    #[JoinColumn(name: 'OWNER_id', nullable: false)]
    protected YLBase|null $owner;

    public function __construct(?string $language=null, ?YLBase $owner=null) {
        $this->language = $language;
        $this->contents = new ArrayCollection();
        $this->owner = $owner;
    }

    public function getId(): ?int {
        return $this->id;
    }

    public function setId(?int $id):self {
        $this->id = $id;
        return $this;
    }

    public function getLanguage():string {
        return $this->language;
    }

    public function setLanguage(string $language):self {
        $this->language = $language;
        return $this;
    }

    public function getContents():Collection {
        return $this->contents;
    }

    public function setContents(array $contents):self {
        $this->contents = new ArrayCollection($contents);
        return $this;
    }

    public function getOwner(): ?YLBase {
        return $this->owner;
    }

    public function setOwner(YLBase $owner):self {
        $this->owner = $owner;
        return $this;
    }

    public function addEntry(YLKeyValue $entry):void {
        $entry->setParent($this);
        $this->contents->add($entry);
    }

    public function findValue(string $template, string $key) {
        $value = null;

        foreach ($this->contents as $kvPair) {
            if (strcmp($kvPair->getKey(), $template.".".$key) == 0) {
                $value = $kvPair->getValue();
            }
        }

        return $value;
    }

}
?>
