<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\Table;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'keyvaluepair')]
class YLKeyValue {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name: "keyname", type:'string', nullable : false)]
    protected string $key;

    #[Column(name:"value", type:'text', length: 128000, nullable: true)]
    protected string $value;

    #[Ignore]
    #[JoinColumn(name: 'PARENT_id', nullable: false)]
    #[ManyToOne(targetEntity: YLFlexMetadataRecord::class, cascade:['persist'], inversedBy: 'contents')]
    protected YLFlexMetadataRecord $parent;

    public function __construct(?string $key=null, ?string $value=null) {
        $this->key = $key;
        $this->value = $value;
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getKey():string {
        return $this->key;
    }

    public function setKey(string $key):void {
        $this->key = $key;
    }

    public function getValue():string {
        return $this->value;
    }

    public function setValue(string $value):void {
        $this->value = $value;
    }

    public function getParent():YLFlexMetadataRecord {
        return $this->parent;
    }

    public function setParent(YLFlexMetadataRecord $parent):void {
        $this->parent = $parent;
    }

}
?>
