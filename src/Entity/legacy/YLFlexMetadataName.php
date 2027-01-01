<?php
namespace App\Entity\legacy;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\Table;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */

#[Entity]
#[Table(name: 'ylflexmetadataname')]
class YLFlexMetadataName {
    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:'displayname', type: 'string')]
    protected string $displayName;

    #[Column(name:'language', type: 'string')]
    protected string $language;

    #[Ignore]
    #[ManyToOne(cascade:["persist"], targetEntity: YLFlexMetadataSet::class, inversedBy: 'displayNames')]
    protected YLFlexMetadataSet $set;

    public function __construct(?string $language=null, ?string $displayName=null, ?YLFlexMetadataSet $set=null) {
        $this->language = $language;
        $this->displayName = $displayName;
        $this->set = $set;
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getDisplayName():string {
        return $this->displayName;
    }

    public function setDisplayName(string $displayName):void {
        $this->displayName = $displayName;
    }

    public function getLanguage():string {
        return $this->language;
    }

    public function setLanguage(string $language):void {
        $this->language = $language;
    }

    public function getSet():YLFlexMetadataSet {
        return $this->set;
    }

    public function setSet(YLFlexMetadataSet $set):void {
        $this->set = $set;
    }

}
?>
