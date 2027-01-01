<?php
namespace App\Entity\legacy;

use Brick\Math\BigInteger;
use DateTime;
use Doctrine\Common\Collections\Collection;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\ORM\Mapping\DiscriminatorColumn;
use Doctrine\ORM\Mapping\DiscriminatorMap;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\InheritanceType;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\ManyToOne;
use Symfony\Component\Serializer\Attribute\Ignore;
use Symfony\Component\Serializer\Attribute\SerializedName;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylbase')]
#[InheritanceType('JOINED')]
#[DiscriminatorColumn(name: 'base', type: 'string')]
#[DiscriminatorMap(['YLBase' => YLBase::class,
                    'YLObjectContent' => YLObjectContent::class,
                    'YLGroup' => YLGroup::class,
                    'YLInscription' => YLInscription::class,
                    'YLLayer' => YLLayer::class,
                    'YLLightTable' => YLLightTable::class,
                    'YLObject' => YLObject::class,
                    'YLText' => YLText::class,
                    'YLURL' => YLURL::class,
                    'YLView' => YLView::class ])]
class YLBase {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:'uuid', type: 'string', length: 36, nullable: false, unique: false)]
    #[SerializedName('uuid')]
    protected string $uuid;

    #[Column(name: 'timestamp', type: 'bigint', nullable: false)]
    protected int $timestamp;

    #[Ignore]
    #[ManyToOne(cascade: ["persist"], targetEntity: YLProject::class)]
    #[JoinColumn(name: 'project_id', nullable: false, referencedColumnName: 'id')]
    protected YLProject $project;

    #[OneToMany(mappedBy: "owner", targetEntity: YLFlexMetadataRecord::class, cascade: ["all"], orphanRemoval: true)]
    protected Collection $metadata;

    public string $base = "YLBase";

    #[SerializedName("projectID")]
    protected int $projectID;


    public function __construct() {
        $this->metadata = new ArrayCollection();
    }

	public function getBase():string {
        return $this->base;
	}

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    #[SerializedName('uuid')]
    public function getUUID():string {
        return $this->uuid;
    }

    public function setUUID(string $uuid):void {
        $this->uuid = $uuid;
    }


    public function getProject():YLProject {
        return $this->project;
    }

    public function setProject(YLProject $project) {
        $this->project = $project;
    }

    public function getProjectID():int {
        if ( $this->project != null ) return $this->project->getId();
        return $this->projectID;
    }
    
    public function setProjectID(int $projectID):void {
    	$this->projectID = $projectID;
    }

    public function getTimestamp():int {
        return $this->timestamp;
    }

    public function setTimestamp(int $timestamp):void {
        $this->timestamp = $timestamp;
    }

    public function getMetadata():Collection {
        if (!isset($this->metadata)) {
            $this->metadata = new ArrayCollection();
        }
        return $this->metadata;
    }

    public function setMetadata(array $metadata):self {
        $this->metadata = new ArrayCollection($metadata);
        return $this;
    }

    public function touchTimestamp():void {
        $this->timestamp = (int)(microtime(true)*1000);
    }

}
?>
