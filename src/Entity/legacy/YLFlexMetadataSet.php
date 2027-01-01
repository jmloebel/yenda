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
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\Table;
use Symfony\Component\Serializer\Attribute\Ignore;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylflexmetadataset')]
class YLFlexMetadataSet {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:"richtext", type:'boolean')]
    protected bool $richText;

    #[Column(name:"tagname", type:'string')]
    protected string $tagname;

    #[Ignore]
    #[ManyToOne(cascade: ['persist'], targetEntity: YLFlexMetadataTemplate::class, inversedBy: 'entries')]
    #[JoinColumn(name: 'TEMPLATE_id', nullable: false)]
    protected YLFlexMetadataTemplate $template;

    #[OneToMany(cascade: ['all'], mappedBy: "set", targetEntity: YLFlexMetadataName::class)]
    protected Collection $displayNames;

    public function __construct(?string $tagname=null, ?YLFlexMetadataTemplate $template=null, ?bool $richText=false) {
        $this->tagname = $tagname;
        $this->template = $template;
        $this->richText = $richText;
        $this->displayNames = new ArrayCollection();
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getTagname():string {
        return $this->tagname;
    }

    public function setTagname(string $tagname):void {
        $this->tagname = $tagname;
    }

    #[Ignore]
    public function getTemplate(): YLFlexMetadataTemplate {
        return $this->template;
    }

    public function setTemplate(YLFlexMetadataTemplate $template): void {
        $this->template = $template;
    }

    public function getDisplayNames():Collection {
        return $this->displayNames;
    }

    public function setDisplayNames(Collection $displayNames):void {
        $this->displayNames = $displayNames;
    }

    public function isRichText():bool {
        return $this->richText;
    }

    public function setRichText(bool $richText):void {
        $this->richText = $richText;
    }

}
?>
