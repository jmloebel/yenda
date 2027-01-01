<?php
namespace App\Entity\legacy;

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
#[Table(name: 'yllanguage')]
class YLLanguage {

    #[Id]
    #[Column(type: 'bigint')]
    #[GeneratedValue]
    protected int|null $id = null;

    #[Column(name:"languageid", type:'string', nullable: false)]
    protected string $languageId;

    #[Ignore]
    #[ManyToOne(cascade:['persist'], targetEntity: YLProject::class, inversedBy: 'languages')]
    #[JoinColumn(name: 'project_id', nullable: false)]
    protected YLProject $project;

    public function __construct(?string $languageId=null) {
        $this->languageId = $languageId;
    }

    public function getId():int {
        return $this->id;
    }

    public function setId(int $id):void {
        $this->id = $id;
    }

    public function getLanguageId():string {
        return $this->languageId;
    }

    public function setLanguageId(string $languageId):void {
        $this->languageId = $languageId;
    }

    public function getProject():YLProject {
        return $this->project;
    }

    public function setProject(YLProject $project):void {
        $this->project = $project;
    }

}
?>
