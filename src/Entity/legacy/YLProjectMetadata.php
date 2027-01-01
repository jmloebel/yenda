<?php
namespace App\Entity\legacy;

use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\ORM\Mapping\Entity;
use Doctrine\ORM\Mapping\Id;
use Doctrine\ORM\Mapping\GeneratedValue;
use Doctrine\ORM\Mapping\Table;
use Doctrine\ORM\Mapping\Column;
use Doctrine\ORM\Mapping\JoinColumn;
use Doctrine\ORM\Mapping\OneToOne;
use Doctrine\ORM\Mapping\OneToMany;
use Doctrine\ORM\Mapping\ManyToOne;
use Doctrine\ORM\Mapping\Transient;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Serializer\Attribute\Ignore;
use Symfony\Component\Serializer\Attribute\SerializedName;

/**
 * @author Jens-Martin Loebel
 */
#[Entity]
#[Table(name: 'ylprojectmetadata')]
class YLProjectMetadata {

    #[Ignore]
    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Ignore]
    #[ManyToOne(cascade:['persist'], targetEntity: YLProject::class, inversedBy: 'metadata')]
    #[JoinColumn(name: 'PROJECT_id', nullable: false)]
    protected YLProject $project;

    #[Column(name:"languageid", type:'string', nullable: false)]
    #[SerializedName('lang')]
    protected string $languageID;

    #[Column(name:"title", type:'string', nullable: false)]
    protected string $title;

    public function __construct(?string $languageID=null, ?string $title=null, ?YLProject $project=null) {
        if ($languageID !== null) {
            $this->languageID = $languageID;
        }
        if ($title !== null) {
            $this->title = $title;
        }
        if ($project !== null) {
            $this->project = $project;
        }
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    #[Ignore]
    public function getProject():YLProject {
        return $this->project;
    }

    public function setProject(YLProject $project):void {
        $this->project = $project;
    }

    public function getLanguageID():string {
        return $this->languageID;
    }

    public function setLanguageID(string $languageID):void {
        $this->languageID = $languageID;
    }

    public function getTitle():string {
        return $this->title;
    }

    public function setTitle(string $title):void {
        $this->title = $title;
    }

}
?>
