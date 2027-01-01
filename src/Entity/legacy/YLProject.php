<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\InverseJoinColumn;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\Transient;
use Symfony\Component\Serializer\Attribute\Ignore;
use Symfony\Component\Serializer\Attribute\SerializedName;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylproject')]
class YLProject {

    #[Id]
    #[Column(type: 'integer')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(nullable:false, name:"quota", type:'integer')]
    protected int $quota = 0;

    #[Transient]
    protected int $used = 0;
    
    #[Transient]
    protected int $views = -1;
    
    #[Transient]
   protected int $lastChanged = -1;

    #[OneToOne(targetEntity:YLLanguage::class)]
    #[JoinColumn(name: 'DEFAULTLANGUAGE_id', referencedColumnName: 'id', nullable: true)]
    #[SerializedName('defLang')]
    protected YLLanguage $defaultLanguage;

    #[OneToMany(cascade:['all'], mappedBy: "project", targetEntity: YLLanguage::class, fetch:"EAGER")]
    protected Collection $languages;

    #[Ignore]
    #[OneToOne(targetEntity:YLBase::class)]
    #[JoinColumn(name: 'STARTOBJECT_id', referencedColumnName: 'id', nullable: true)]
    protected ?YLBase $startObject = null;

    #[OneToMany(cascade:['all'], mappedBy: "project", targetEntity: YLFlexMetadataTemplate::class)]
    protected Collection $templates;

    #[OneToMany(mappedBy: "project", cascade:['all'], targetEntity: YLPreference::class)]
    protected Collection $preferences;

    #[OneToMany(mappedBy: "project", targetEntity: YLProjectMetadata::class, cascade:['all'])]
    protected Collection $metadata;

    #[Transient]
    protected ?YLQuickInfo $startObjectInfo = null; // link info property for client

    public function __construct() {
        $this->languages = new ArrayCollection();
        $this->templates = new ArrayCollection();
        $this->preferences = new ArrayCollection();
        $this->metadata = new ArrayCollection();
    }

    public function getId():int {
        return $this->id;
    }
    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getQuota():int {
        return $this->quota;
    }

    public function setQuota(int $quota):void {
        $this->quota = $quota;
    }

    public function getUsed():int {
        return $this->used;
    }

    public function setUsed(int $used):void {
        $this->used = $used;
    }
    
    public function getViews():int {
		return $this->views;
	}

	public function setViews(int $views):void {
		$this->views = $views;
	}

	public function getLastChanged():int {
		return $this->lastChanged;
	}

	public function setLastChanged(int $lastChanged):void {
		$this->lastChanged = $lastChanged;
	}

    public function getDefaultLanguage():YLLanguage {
        return $this->defaultLanguage;
    }

    public function setDefaultLanguage(YLLanguage $defaultLanguage):void {
        $this->defaultLanguage = $defaultLanguage;
        $this->defaultLanguage->setProject($this);
    }

    public function getLanguages():Collection {
        return $this->languages;
    }

    public function setLanguages(Collection $languages):void {
        $this->languages = $languages;
    }

    public function getStartObject():?YLBase {
        return $this->startObject;
    }

    public function setStartObject(?YLBase $startObject):void {
        $this->startObject = $startObject;
    }

    public function getTemplates():Collection {
        return $this->templates;
    }

    public function setTemplates(Collection $templates):void {
        $this->templates = $templates;
    }

    public function getPreferences():Collection {
        return $this->preferences;
    }

    public function setPreferences(Collection $preferences):void {
        $this->preferences = $preferences;
    }

    public function getMetadata():Collection {
        return $this->metadata;
    }
    
    public function setMetadata(Collection $metadata):void {
        $this->metadata = $metadata;
    }

    public function getStartObjectInfo():?YLQuickInfo {
        return $this->startObjectInfo;
    }

    public function setStartObjectInfo(?YLQuickInfo $startObjectInfo):void {
        $this->startObjectInfo = $startObjectInfo;
    }

}
?>
